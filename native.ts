/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChildProcess, execFile, spawn } from "child_process";
import { createHash } from "crypto";
import { app, BrowserWindow, IpcMainInvokeEvent, powerMonitor, shell } from "electron";
import captureSource from "file://audioCapture.cs";
import { existsSync } from "fs";
import { mkdir, open, rename, rm, stat, writeFile } from "fs/promises";
import { basename, dirname, join, resolve, sep } from "path";

export interface RecordOptions {
    video: boolean;
    fps: number;
    maxWidth: number;
    maxHeight: number;
    videoBitsPerSecond: number;
    audioBitsPerSecond: number;
    /** Discord's microphone name ("default" for Windows' default), mixed into audio-only recordings */
    mic?: string;
    micMuted?: boolean;
}

export interface RecordStarted {
    file: string;
    mime: string;
    kind: "video" | "audio";
    hasAudio: boolean;
    micDevice?: string;
    micError?: string;
}

type ActiveRecording =
    | { type: "window"; window: BrowserWindow; file: string; }
    | { type: "process"; capture: ChildProcess; encoder: ChildProcess; file: string; finished: Promise<void>; micDevice?: string; micError?: string; };

let active: ActiveRecording | undefined;

function folder() {
    return join(app.getPath("videos"), "Discord Away Recaps");
}

/** Only ever touch files inside our own recordings folder. */
function safePath(file: string) {
    const root = resolve(folder());
    const full = resolve(file);
    if (!full.startsWith(root + sep) || dirname(full) !== root) throw new Error("Path is outside the Away Recap folder");
    return full;
}

function stamp(date = new Date()) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}.${p(date.getMinutes())}.${p(date.getSeconds())}`;
}

export function getIdle(_: IpcMainInvokeEvent) {
    return {
        seconds: powerMonitor.getSystemIdleTime(),
        locked: powerMonitor.getSystemIdleState(1) === "locked",
    };
}

export function getFolder(_: IpcMainInvokeEvent) {
    return folder();
}

// Gives the hidden recorder page exactly three file operations and nothing else.
const PRELOAD = `const { contextBridge } = require("electron");
const fs = require("fs");
contextBridge.exposeInMainWorld("awayRecapFs", {
    open: file => fs.openSync(file, "w"),
    write: (fd, data) => fs.writeSync(fd, Buffer.from(data)),
    close: fd => fs.closeSync(fd),
});
`;

// A real file page is a secure context, so camera/screen/audio capture APIs exist there (data: pages don't get them).
async function recorderPage() {
    const path = join(app.getPath("userData"), "vc-away-recap-recorder.html");
    await writeFile(path, "<!doctype html><meta charset=\"utf-8\"><title>Away Recap recorder</title>");
    return path;
}

async function preloadPath() {
    const path = join(app.getPath("userData"), "vc-away-recap-preload.js");
    await writeFile(path, PRELOAD);
    return path;
}

// Runs inside a hidden, isolated window. It never loads remote content, only this script.
const recorderScript = (file: string, options: RecordOptions, sourceId: string) => `(async () => {
    const fs = window.awayRecapFs;
    if (!fs) throw new Error("The recorder could not access the disk");
    if (!navigator.mediaDevices) throw new Error("Screen and audio capture is not available in this Discord version");
    const options = ${JSON.stringify(options)};
    const file = ${JSON.stringify(file)};
    let stream;
    try {
        stream = await navigator.mediaDevices.getDisplayMedia({
            audio: true,
            video: { frameRate: { ideal: options.fps, max: options.fps }, width: { max: options.maxWidth }, height: { max: options.maxHeight } },
        });
    } catch (displayError) {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: { mandatory: { chromeMediaSource: "desktop" } },
            video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: ${JSON.stringify(sourceId)}, maxFrameRate: options.fps, maxWidth: options.maxWidth, maxHeight: options.maxHeight } },
        });
    }

    const audio = stream.getAudioTracks();
    const video = stream.getVideoTracks();
    if (!options.video) video.forEach(track => track.stop());
    if (!options.video && !audio.length) {
        stream.getTracks().forEach(track => track.stop());
        throw new Error("Windows did not provide a system audio track");
    }

    const tracks = options.video ? [...video, ...audio] : audio;
    const candidates = options.video
        ? ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
        : ["audio/webm;codecs=opus", "audio/webm"];
    const mime = candidates.find(type => MediaRecorder.isTypeSupported(type)) || "";
    const fd = fs.open(file);
    const recorder = new MediaRecorder(new MediaStream(tracks), {
        mimeType: mime,
        videoBitsPerSecond: options.videoBitsPerSecond,
        audioBitsPerSecond: options.audioBitsPerSecond,
    });

    let bytes = 0;
    let writing = Promise.resolve();
    let failure = "";
    recorder.ondataavailable = event => {
        if (!event.data.size) return;
        writing = writing.then(async () => {
            const chunk = new Uint8Array(await event.data.arrayBuffer());
            fs.write(fd, chunk);
            bytes += chunk.byteLength;
        }).catch(error => { failure = String(error && error.message || error); });
    };

    let stopping;
    window.__awayRecap = {
        status: () => ({ bytes, state: recorder.state, failure }),
        stop: () => stopping ??= new Promise(done => {
            const finish = () => writing.then(() => {
                try { fs.close(fd); } catch {}
                stream.getTracks().forEach(track => track.stop());
                done({ bytes, mime: (mime || recorder.mimeType).split(";")[0], failure });
            });
            if (recorder.state === "inactive") return finish();
            recorder.onstop = finish;
            recorder.stop();
        }),
    };

    recorder.start(1000);
    return { mime: (mime || recorder.mimeType).split(";")[0], hasAudio: audio.length > 0 };
})()`;

// Compiled once per helper version with the C# compiler that ships with Windows.
async function captureExe() {
    const version = createHash("sha1").update(captureSource).digest("hex").slice(0, 10);
    const dir = app.getPath("userData");
    const exe = join(dir, `vc-away-recap-audio-${version}.exe`);
    if (existsSync(exe)) return exe;

    const source = join(dir, "vc-away-recap-audio.cs");
    await writeFile(source, captureSource);
    const csc = join(process.env.WINDIR ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    await new Promise<void>((done, fail) => execFile(csc, ["-nologo", "-optimize", "-platform:x64", `-out:${exe}`, source],
        { windowsHide: true, timeout: 60_000 },
        (error, stdout) => error ? fail(new Error("Could not build the audio recorder: " + (stdout || error.message))) : done()));
    return exe;
}

// Records only Discord's own sound (every process Discord started), so it works no matter which
// output device or mixer (Voicemeeter etc.) the audio goes to, and nothing else on the PC leaks in.
async function startProcessAudio(file: string, bitrate: number, mic?: string, micMuted?: boolean): Promise<Extract<ActiveRecording, { type: "process"; }>> {
    const exe = await captureExe();
    const encoder = spawn("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", "pipe:0",
        "-c:a", "libopus", "-b:a", String(Math.round(bitrate / 1000)) + "k", file], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
    const args = [String(process.pid)];
    if (mic) args.push("--mic", mic);
    if (micMuted) args.push("--muted");
    const capture = spawn(exe, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let micDevice: string | undefined;
    let micError: string | undefined;

    const exited = (child: ChildProcess) => new Promise<void>(done => {
        if (child.exitCode != null) return done();
        child.once("exit", () => done());
        child.once("error", () => done());
    });

    try {
        await new Promise<void>((done, fail) => {
            let errors = "";
            const timer = setTimeout(() => fail(new Error("The audio recorder did not start")), 8000);
            capture.stderr!.on("data", chunk => {
                const text = String(chunk);
                micDevice ??= /^mic: (.+)$/m.exec(text)?.[1]?.trim();
                micError ??= /^mic unavailable: (.+)$/m.exec(text)?.[1]?.trim();
                if (text.includes("ready")) {
                    clearTimeout(timer);
                    done();
                } else errors += text;
            });
            capture.once("error", e => { clearTimeout(timer); fail(e); });
            capture.once("exit", () => { clearTimeout(timer); fail(new Error(errors.trim() || "The audio recorder stopped")); });
            encoder.once("error", () => { clearTimeout(timer); fail(new Error("ffmpeg is needed to save the audio")); });
        });
    } catch (error) {
        capture.kill();
        encoder.kill();
        await rm(file, { force: true }).catch(() => { });
        throw error;
    }

    capture.stdout!.pipe(encoder.stdin!);
    return { type: "process", capture, encoder, file, micDevice, micError, finished: Promise.all([exited(capture), exited(encoder)]).then(() => { }) };
}

async function stopProcessAudio(rec: Extract<ActiveRecording, { type: "process"; }>) {
    rec.capture.stdin?.end();
    const timeout = new Promise<void>(done => setTimeout(done, 20_000));
    await Promise.race([rec.finished, timeout]);
    if (rec.capture.exitCode == null) rec.capture.kill();
    if (rec.encoder.exitCode == null) rec.encoder.kill();
}

export async function startRecording(event: IpcMainInvokeEvent, options: RecordOptions): Promise<RecordStarted> {
    await stopRecording(event).catch(() => null);

    const discord = BrowserWindow.fromWebContents(event.sender);
    if (!discord) throw new Error("Could not find the Discord window");
    const sourceId = discord.getMediaSourceId();

    await mkdir(folder(), { recursive: true });
    const file = join(folder(), `Away ${stamp()}.webm`);

    if (!options.video) {
        try {
            const rec = await startProcessAudio(file, options.audioBitsPerSecond, options.mic, options.micMuted);
            active = rec;
            return { file, mime: "audio/webm", kind: "audio", hasAudio: true, micDevice: rec.micDevice, micError: rec.micError };
        } catch (error) {
            console.warn("[AwayRecap] Discord-only audio recording failed, falling back to system audio", error);
        }
    }

    const window = new BrowserWindow({
        show: false,
        width: 320,
        height: 240,
        skipTaskbar: true,
        focusable: false,
        webPreferences: {
            partition: "vc-away-recap-recorder",
            preload: await preloadPath(),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
            backgroundThrottling: false,
            spellcheck: false,
        },
    });

    const { session } = window.webContents;
    session.setPermissionRequestHandler((_, permission, callback) => callback(permission === "media" || permission === "display-capture"));
    session.setPermissionCheckHandler((_, permission) => permission === "media");
    session.setDisplayMediaRequestHandler((_, callback) => {
        callback({ video: { id: sourceId, name: "Discord" }, audio: "loopback" });
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", e => e.preventDefault());

    try {
        await window.loadFile(await recorderPage());
        const result = await window.webContents.executeJavaScript(recorderScript(file, options, sourceId), true);
        active = { type: "window", window, file };
        window.on("closed", () => {
            if (active?.type === "window" && active.window === window) active = undefined;
        });
        return { file, mime: result.mime, kind: options.video ? "video" : "audio", hasAudio: result.hasAudio };
    } catch (error) {
        if (!window.isDestroyed()) window.destroy();
        await rm(file, { force: true }).catch(() => { });
        throw error instanceof Error ? error : new Error(String(error));
    }
}

export function setMicMuted(_: IpcMainInvokeEvent, muted: boolean) {
    if (active?.type === "process") active.capture.stdin?.write(muted ? "mic off\n" : "mic on\n");
}

export async function recordingStatus(_: IpcMainInvokeEvent) {
    if (!active) return null;
    if (active.type === "process") {
        const size = await stat(active.file).then(s => s.size, () => 0);
        return { bytes: size, state: "recording", failure: "" };
    }
    if (active.window.isDestroyed()) return null;
    try {
        return await active.window.webContents.executeJavaScript("window.__awayRecap?.status()") as { bytes: number; state: string; failure: string; };
    } catch {
        return null;
    }
}

function remux(file: string) {
    const temp = file.replace(/\.webm$/, ".remux.webm");
    return new Promise<boolean>(done => {
        execFile("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", file, "-c", "copy", temp],
            { windowsHide: true, timeout: 10 * 60_000 },
            async error => {
                if (error) {
                    await rm(temp, { force: true }).catch(() => { });
                    return done(false);
                }
                try {
                    await rename(temp, file);
                    done(true);
                } catch {
                    await rm(temp, { force: true }).catch(() => { });
                    done(false);
                }
            });
    });
}

export async function stopRecording(_: IpcMainInvokeEvent) {
    const current = active;
    if (!current) return null;
    active = undefined;

    if (current.type === "process") {
        await stopProcessAudio(current);
        const size = await stat(current.file).then(s => s.size, () => 0);
        if (!size) {
            await rm(current.file, { force: true });
            return null;
        }
        return { file: current.file, bytes: size, mime: "audio/webm", indexed: true, failure: undefined };
    }

    let result: { bytes: number; mime: string; failure: string; } | null = null;
    try {
        if (!current.window.isDestroyed()) {
            result = await Promise.race([
                current.window.webContents.executeJavaScript("window.__awayRecap?.stop()"),
                new Promise<null>(done => setTimeout(() => done(null), 15_000)),
            ]);
        }
    } finally {
        if (!current.window.isDestroyed()) current.window.destroy();
    }

    if (!existsSync(current.file)) return null;
    const { size } = await stat(current.file);
    if (size === 0) {
        await rm(current.file, { force: true });
        return null;
    }

    // MediaRecorder files have no seek index. ffmpeg (if installed) rewrites the container so seeking is instant.
    const indexed = await remux(current.file);
    return {
        file: current.file,
        bytes: (await stat(current.file)).size,
        mime: result?.mime ?? "video/webm",
        indexed,
        failure: result?.failure || undefined,
    };
}

export async function fileSize(_: IpcMainInvokeEvent, file: string) {
    try {
        return (await stat(safePath(file))).size;
    } catch {
        return null;
    }
}

const CHUNK_LIMIT = 32 * 1024 * 1024;

export async function readChunk(_: IpcMainInvokeEvent, file: string, offset: number, length: number) {
    const handle = await open(safePath(file), "r");
    try {
        const buffer = Buffer.alloc(Math.min(length, CHUNK_LIMIT));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
    } finally {
        await handle.close();
    }
}

export async function deleteFile(_: IpcMainInvokeEvent, file: string) {
    if (active?.file === resolve(file)) return;
    await rm(safePath(file), { force: true });
}

export function showInFolder(_: IpcMainInvokeEvent, file: string) {
    shell.showItemInFolder(safePath(file));
}

export async function openFile(_: IpcMainInvokeEvent, file: string) {
    const error = await shell.openPath(safePath(file));
    if (error) throw new Error(error);
}

export async function openFolder(_: IpcMainInvokeEvent) {
    await mkdir(folder(), { recursive: true });
    await shell.openPath(folder());
}

export function fileName(_: IpcMainInvokeEvent, file: string) {
    return basename(file);
}
