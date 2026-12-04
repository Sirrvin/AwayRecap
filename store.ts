/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { Logger } from "@utils/Logger";
import { PluginNative } from "@utils/types";
import { findStoreLazy } from "@webpack";
import { MediaEngineStore, NavigationRouter, SelectedChannelStore, useEffect, UserStore, useState, VoiceStateStore } from "@webpack/common";

import { AUDIO_ONLY, QUALITY, settings } from "./settings";
import type { Attachment, ChannelInfo, ChatEvent, EmbedPreview, MemberState, MessageScope, Person, RoomSnapshot, Session, SessionSummary, SpeechSegment, TimelineEvent, VoiceAction, VoiceEvent } from "./types";
import { channelPath, describeChannel, describeUser, humanDuration, isMessage, plural, summarize, uid } from "./utils";

export const logger = new Logger("AwayRecap");
export const Native = VencordNative.pluginHelpers.AwayRecap as PluginNative<typeof import("./native")>;

const BUFFER_MS = 30 * 60_000;
const SAVE_EVERY_MS = 5_000;
const indexKey = (account: string) => `AwayRecap:index:${account}`;
const liveKey = (account: string) => `AwayRecap:live:${account}`;
const sessionKey = (id: string) => `AwayRecap:session:${id}`;

/* ───────────────────────────── public state ───────────────────────────── */

export interface AwayState {
    running: boolean;
    away: boolean;
    accountId?: string;
    live?: Session;
    summaries: SessionSummary[];
    recordingBytes?: number;
    inVoice: boolean;
    /** Bumped on every change so React can cheaply re-render */
    version: number;
}

export const state: AwayState = { running: false, away: false, summaries: [], inVoice: false, version: 0 };
const listeners = new Set<() => void>();

export function emit() {
    state.version++;
    for (const listener of listeners) listener();
}

export function useAwayState() {
    const [, setVersion] = useState(0);
    useEffect(() => {
        const listener = () => setVersion(state.version);
        listeners.add(listener);
        return () => void listeners.delete(listener);
    }, []);
    return state;
}

/** Set by index.tsx so this file doesn't have to import the UI. */
export const hooks = { openRecap: (_id?: string) => { } };

/* ───────────────────────────── live tracking ───────────────────────────── */

interface Collector {
    snapshots: RoomSnapshot[];
    events: TimelineEvent[];
    speech: SpeechSegment[];
    people: Record<string, Person>;
    channels: Record<string, ChannelInfo>;
}

/** Rolling record of the last 30 minutes, so a recap can start from the moment you actually stopped using your PC. */
let buffer: Collector = emptyCollector();
let room: RoomSnapshot = { at: 0, channelId: null, members: {} };
const speaking = new Map<string, number>();
let openChannelId: string | null = null;

function emptyCollector(): Collector {
    return { snapshots: [], events: [], speech: [], people: {}, channels: {} };
}

function target(): Collector {
    return state.live ?? buffer;
}

function rememberPerson(into: Collector, id: string, guildId?: string | null, raw?: any) {
    if (!into.people[id] || raw) into.people[id] = describeUser(id, guildId, raw);
}

function rememberChannel(into: Collector, id: string | null | undefined) {
    if (!id || into.channels[id]) return;
    const info = describeChannel(id);
    if (info) into.channels[id] = info;
}

function readMembers(channelId: string | null) {
    const members: Record<string, MemberState> = {};
    if (!channelId) return members;
    const states = VoiceStateStore.getVoiceStatesForChannel(channelId) ?? {};
    for (const vs of Object.values(states) as any[]) {
        if (vs.channelId && vs.channelId !== channelId) continue;
        members[vs.userId] = {
            mute: !!vs.selfMute,
            deaf: !!vs.selfDeaf,
            serverMute: !!vs.mute,
            serverDeaf: !!vs.deaf,
            stream: !!vs.selfStream,
            video: !!vs.selfVideo,
        };
    }
    return members;
}

const muted = (m: MemberState) => m.mute || m.serverMute || m.deaf || m.serverDeaf;
const deafened = (m: MemberState) => m.deaf || m.serverDeaf;

function pushVoice(into: Collector, at: number, userId: string, action: VoiceAction, channelId: string | null) {
    into.events.push({ kind: "voice", id: uid(), at, userId, action, channelId });
}

function closeSpeech(into: Collector, userId: string, at: number) {
    const start = speaking.get(userId);
    if (start == null) return;
    speaking.delete(userId);
    if (at - start >= 120) into.speech.push({ userId, start, end: at });
}

let micMuted = true;

/** Your mic only goes into the recording while the others could actually hear you. */
function selfMuted() {
    const me = UserStore.getCurrentUser()?.id;
    const mine = me ? room.members[me] : undefined;
    return !mine || mine.mute || mine.serverMute || mine.deaf || mine.serverDeaf;
}

function discordMic() {
    try {
        const id = MediaEngineStore.getInputDeviceId();
        const name = MediaEngineStore.getInputDevices()?.[id]?.name;
        return !id || id === "default" || !name ? "default" : name;
    } catch {
        return "default";
    }
}

export function checkRoom() {
    if (!state.running) return;
    const at = Date.now();
    const channelId = SelectedChannelStore.getVoiceChannelId() ?? null;
    const members = readMembers(channelId);
    const into = target();
    const me = UserStore.getCurrentUser()?.id;
    const guildId = describeChannel(channelId ?? "")?.guildId;
    let changed = false;

    if (channelId !== room.channelId) {
        changed = true;
        for (const id of [...speaking.keys()]) closeSpeech(into, id, at);
        if (me && room.channelId && channelId) pushVoice(into, at, me, "self-move", channelId);
        else if (me && room.channelId && !channelId) pushVoice(into, at, me, "self-disconnect", room.channelId);
        rememberChannel(into, channelId);
    } else {
        const ids = new Set([...Object.keys(room.members), ...Object.keys(members)]);
        for (const id of ids) {
            const before = room.members[id];
            const after = members[id];
            if (before && after && JSON.stringify(before) === JSON.stringify(after)) continue;
            changed = true;
            if (!before) pushVoice(into, at, id, "join", channelId);
            else if (!after) {
                pushVoice(into, at, id, "leave", channelId);
                closeSpeech(into, id, at);
            } else {
                if (deafened(before) !== deafened(after)) pushVoice(into, at, id, deafened(after) ? "deafen" : "undeafen", channelId);
                else if (muted(before) !== muted(after)) pushVoice(into, at, id, muted(after) ? "mute" : "unmute", channelId);
                if (before.stream !== after.stream) pushVoice(into, at, id, after.stream ? "stream-start" : "stream-stop", channelId);
                if (before.video !== after.video) pushVoice(into, at, id, after.video ? "video-start" : "video-stop", channelId);
            }
        }
    }

    for (const id of Object.keys(members)) rememberPerson(into, id, guildId);
    state.inVoice = !!channelId;
    if (recordingFor && selfMuted() !== micMuted) {
        micMuted = selfMuted();
        void Native.setMicMuted(micMuted);
    }

    if (changed || !into.snapshots.length) {
        room = { at, channelId, members };
        into.snapshots.push(room);
        if (state.live) {
            if (!state.live.room && channelId) state.live.room = describeChannel(channelId);
            void syncRecording();
            scheduleSave();
        }
        trimBuffer();
        emit();
    }
}

const SpeakingStore = findStoreLazy("SpeakingStore");

/** Reads who is talking straight from Discord's speaking store, in case the SPEAKING event shape changes. */
function syncSpeakingFromStore() {
    if (!state.running || !room.channelId) return;
    const into = target();
    const now = Date.now();
    for (const id of Object.keys(room.members)) {
        let talking = false;
        try {
            talking = !!SpeakingStore.isSpeaking(id);
        } catch {
            return;
        }
        if (talking && !speaking.has(id)) speaking.set(id, now);
        else if (!talking && speaking.has(id)) closeSpeech(into, id, now);
    }
}

export function onSpeaking(userId: string, flags: number) {
    if (!state.running || !room.channelId || !room.members[userId]) return;
    const into = target();
    if (flags) {
        if (!speaking.has(userId)) speaking.set(userId, Date.now());
    } else closeSpeech(into, userId, Date.now());
}

/* ───────────────────────────── messages ───────────────────────────── */

/** Only a direct @you (or a reply that pings you). @everyone, @here and role pings don't count. */
function mentionsMe(message: any, me: string) {
    return !!message.mentions?.some((u: any) => (u?.id ?? u) === me);
}

function scopeOf(message: any, me: string): { scope: MessageScope; mentioned: boolean; } | null {
    const channel = describeChannel(message.channel_id);
    const mentioned = mentionsMe(message, me);
    if (message.channel_id === room.channelId) return { scope: "voice", mentioned };
    const type = channel?.kind;
    if ((type === "dm" || type === "group") && settings.store.logDms) return { scope: "dm", mentioned };
    if (mentioned && settings.store.logMentions) return { scope: "mention", mentioned };
    const open = state.live ? openChannelId : SelectedChannelStore.getChannelId();
    if (message.channel_id === open && settings.store.logOpenChannel) return { scope: "channel", mentioned };
    return null;
}

interface Remembered {
    event: ChatEvent;
    people: Person[];
    channel?: ChannelInfo;
}

/** Every logged message from the last while, kept even after a recap starts, so a later delete can still be shown. */
const recent = new Map<string, Remembered>();

function remember(event: ChatEvent, into: Collector) {
    const people = [into.people[event.authorId], event.reply?.authorId ? into.people[event.reply.authorId] : undefined].filter(Boolean) as Person[];
    recent.set(event.id, { event, people, channel: into.channels[event.channelId] });
    if (recent.size > 2000) recent.delete(recent.keys().next().value!);
}

function attachmentsOf(message: any): Attachment[] {
    return (message.attachments ?? []).map((a: any) => ({
        id: a.id,
        filename: a.filename,
        url: a.url,
        proxyUrl: a.proxy_url,
        contentType: a.content_type,
        width: a.width,
        height: a.height,
        size: a.size,
    }));
}

function embedsOf(message: any): EmbedPreview[] {
    return (message.embeds ?? []).slice(0, 4).map((e: any) => ({
        type: e.type,
        title: e.title ?? e.rawTitle,
        description: e.description ?? e.rawDescription,
        url: e.url,
        image: e.thumbnail?.proxy_url ?? e.thumbnail?.proxyURL ?? e.image?.proxy_url ?? e.image?.proxyURL ?? e.thumbnail?.url ?? e.image?.url,
        color: typeof e.color === "number" ? e.color : undefined,
        provider: e.provider?.name,
    }));
}

export function onMessageCreate(message: any) {
    if (!state.running || !message?.channel_id || !message.author) return;
    const me = UserStore.getCurrentUser()?.id;
    if (!me) return;
    const scope = scopeOf(message, me);
    if (!scope) return;

    const into = target();
    if (into.events.some(e => e.kind === "message" && e.id === message.id)) return;
    rememberChannel(into, message.channel_id);
    const guildId = into.channels[message.channel_id]?.guildId ?? message.guild_id;
    rememberPerson(into, message.author.id, guildId, message.author);

    let reply: ChatEvent["reply"];
    const ref = message.referenced_message;
    if (ref?.author) {
        rememberPerson(into, ref.author.id, guildId, ref.author);
        reply = { authorId: ref.author.id, content: String(ref.content ?? "").slice(0, 200) };
    }

    const at = Date.parse(message.timestamp) || Date.now();
    const event: ChatEvent = {
        kind: "message",
        id: message.id,
        at: Math.min(at, Date.now()),
        channelId: message.channel_id,
        authorId: message.author.id,
        content: message.content ?? "",
        scope: scope.scope,
        mentioned: scope.mentioned,
        attachments: attachmentsOf(message),
        embeds: embedsOf(message),
        stickers: (message.sticker_items ?? message.stickers ?? []).map((s: any) => ({ id: s.id, name: s.name })),
        reply,
    };
    into.events.push(event);
    remember(event, into);
    trimBuffer();
    if (state.live) {
        scheduleSave();
        emit();
    }
}

function findMessage(id: string) {
    for (const into of state.live ? [state.live, buffer] : [buffer]) {
        const found = into.events.find((e): e is ChatEvent => e.kind === "message" && e.id === id);
        if (found) return found;
    }
}

export function onMessageUpdate(message: any) {
    if (!state.running || !message?.id) return;
    const found = findMessage(message.id);
    if (!found) return;
    if (typeof message.content === "string" && message.content !== found.content) {
        (found.previousContent ??= []).push(found.content);
        found.content = message.content;
        found.editedAt = Date.parse(message.edited_timestamp) || Date.now();
    }
    if (message.embeds) found.embeds = embedsOf(message);
    if (message.attachments) found.attachments = attachmentsOf(message);
    if (state.live) {
        scheduleSave();
        emit();
    }
}

export function onMessageDelete(ids: string[]) {
    if (!state.running) return;
    let changed = false;
    const now = Date.now();
    for (const id of ids) {
        const found = findMessage(id);
        if (found) {
            if (!found.deletedAt) {
                found.deletedAt = now;
                changed = true;
            }
            continue;
        }
        // Sent before you left, deleted while you were gone: bring it into the recap so you still see it.
        const old = recent.get(id);
        if (old && state.live) {
            old.event.deletedAt = now;
            state.live.events.push({ ...old.event });
            for (const p of old.people) state.live.people[p.id] ??= p;
            if (old.channel) state.live.channels[old.channel.id] ??= old.channel;
            changed = true;
        }
    }
    if (changed && state.live) {
        // Deletes are saved right away so they survive a Discord restart.
        void saveSession(state.live);
        emit();
    }
}

function trimBuffer() {
    if (state.live) return;
    const cutoff = Date.now() - BUFFER_MS;
    const keepFrom = buffer.snapshots.findLastIndex(s => s.at <= cutoff);
    if (keepFrom > 0) buffer.snapshots = buffer.snapshots.slice(keepFrom);
    buffer.events = buffer.events.filter(e => e.at >= cutoff).slice(-1000);
    buffer.speech = buffer.speech.filter(s => s.end >= cutoff);
}

/* ───────────────────────────── away detection ───────────────────────────── */

let ticking = false;
const MANUAL_GRACE_MS = 5000;
let returnPath: string | null = null;
let callPath: string | null = null;

export async function tick() {
    if (!state.running || ticking) return;
    ticking = true;
    try {
        const idle = await Native.getIdle();
        if (!state.running) return;
        if (!state.away) {
            const threshold = settings.store.awayAfter * 60;
            if (idle.seconds >= threshold || (settings.store.lockIsAway && idle.locked)) {
                beginAway(Date.now() - idle.seconds * 1000, false);
            }
        } else if (state.live?.manual && Date.now() - state.live.detectedAt < MANUAL_GRACE_MS) {
            // Give you a moment to actually walk away after pressing the button.
        } else if (idle.seconds < 2 && !idle.locked) {
            await endAway();
        }
    } catch (error) {
        logger.error("Idle check failed", error);
    } finally {
        ticking = false;
    }
}

export function startAwayNow() {
    if (state.away || !state.running) return;
    beginAway(Date.now(), true);
}

function beginAway(startedAt: number, manual: boolean) {
    const me = UserStore.getCurrentUser()?.id;
    if (!me || state.away) return;
    checkRoom();

    openChannelId = SelectedChannelStore.getChannelId() ?? null;
    const base = buffer.snapshots.findLast(s => s.at <= startedAt) ?? room;
    const voiceId = room.channelId ?? base.channelId;

    const session: Session = {
        version: 1,
        id: uid(),
        accountId: me,
        startedAt,
        detectedAt: Date.now(),
        manual: manual || undefined,
        room: voiceId ? describeChannel(voiceId) : undefined,
        snapshots: [{ ...base, at: startedAt }, ...buffer.snapshots.filter(s => s.at > startedAt)],
        events: buffer.events.filter(e => e.at >= startedAt && (e.kind !== "message" || e.scope !== "channel" || e.channelId === openChannelId)),
        speech: buffer.speech.filter(s => s.end >= startedAt).map(s => ({ ...s, start: Math.max(s.start, startedAt) })),
        people: { ...buffer.people },
        channels: { ...buffer.channels },
    };
    for (const [id, start] of speaking) speaking.set(id, Math.max(start, startedAt));

    buffer = emptyCollector();
    buffer.snapshots.push(room);
    state.away = true;
    state.live = session;
    void DataStore.set(liveKey(me), session.id);
    emit();
    void syncRecording();
    scheduleSave();
}

async function endAway() {
    const session = state.live;
    if (!session) return;
    const at = Date.now();

    for (const id of [...speaking.keys()]) {
        closeSpeech(session, id, at);
        speaking.set(id, at);
    }
    session.endedAt = at;
    state.away = false;
    state.live = undefined;
    buffer = emptyCollector();
    buffer.snapshots.push({ ...room, at });
    emit();

    await stopRecording(session, at);
    restoreView();

    const meaningful = session.events.length > 0 || session.speech.length > 0 || !!session.recording;
    await DataStore.del(liveKey(session.accountId));
    if (!meaningful) return void DataStore.del(sessionKey(session.id));

    await saveSession(session);
    addSummary(summarize(session, false));
    await persistIndex();
    announce(session);
}

/* ───────────────────────────── recording ───────────────────────────── */

let recordingBusy: Promise<void> = Promise.resolve();
let recordingFor: string | null = null;
let statusTimer: number | undefined;

/** Starts or stops recording so it matches whether you're away in a voice channel. */
function syncRecording() {
    recordingBusy = recordingBusy.then(async () => {
        const session = state.live;
        const want = !!session && !!room.channelId && settings.store.record !== "off";
        if (want && !recordingFor) await beginRecording(session!);
        else if (!want && recordingFor) {
            const owner = recordingFor;
            const done = await Native.stopRecording().catch(() => null);
            recordingFor = null;
            stopStatus();
            if (session?.id === owner && session.recording && !session.recording.endedAt) {
                session.recording.endedAt = Date.now();
                if (done) session.recording.bytes = done.bytes;
            }
        }
    }).catch(error => logger.error("Recording sync failed", error));
    return recordingBusy;
}

async function beginRecording(session: Session) {
    const video = settings.store.record === "video";
    if (video && settings.store.showCallView && room.channelId) {
        const info = describeChannel(room.channelId);
        if (info && location.pathname !== channelPath(info)) {
            returnPath = location.pathname;
            callPath = channelPath(info);
            NavigationRouter.transitionTo(callPath);
            await new Promise(r => setTimeout(r, 700));
        }
    }
    if (state.live !== session) return;

    try {
        const started = await Native.startRecording(video
            ? { video: true, ...(QUALITY[settings.store.quality] ?? QUALITY.saver) }
            : { video: false, ...AUDIO_ONLY, mic: settings.store.recordMic ? discordMic() : undefined, micMuted: selfMuted() });
        micMuted = selfMuted();
        if (state.live !== session) {
            await Native.stopRecording().catch(() => null);
            await Native.deleteFile(started.file).catch(() => { });
            return;
        }
        recordingFor = session.id;
        session.recordingError = undefined;
        if (session.recording && session.recording.file !== started.file) {
            // You got moved between calls; the older piece stays on disk next to the new one.
            logger.info("Started a new recording segment", started.file);
        }
        session.recording = {
            file: started.file,
            kind: started.kind,
            mime: started.mime,
            hasAudio: started.hasAudio,
            mic: started.micDevice,
            micError: started.micError,
            startedAt: Date.now(),
        };
        startStatus();
        scheduleSave();
        emit();
    } catch (error) {
        session.recordingError = error instanceof Error ? error.message : String(error);
        logger.error("Could not start recording", error);
        emit();
    }
}

async function stopRecording(session: Session, at: number) {
    await recordingBusy;
    if (recordingFor !== session.id) return;
    recordingFor = null;
    stopStatus();
    const done = await Native.stopRecording().catch(error => {
        logger.error("Could not stop recording", error);
        return null;
    });
    if (!session.recording) return;
    session.recording.endedAt = at;
    if (done) {
        session.recording.bytes = done.bytes;
        session.recording.mime = done.mime;
        if (done.failure) session.recording.error = done.failure;
    } else if (!(await Native.fileSize(session.recording.file))) {
        session.recordingError = "The recording came out empty.";
        session.recording = undefined;
    }
}

function startStatus() {
    stopStatus();
    statusTimer = window.setInterval(async () => {
        const status = await Native.recordingStatus().catch(() => null);
        state.recordingBytes = status?.bytes;
        emit();
    }, 3000);
}

function stopStatus() {
    window.clearInterval(statusTimer);
    statusTimer = undefined;
    state.recordingBytes = undefined;
}

function restoreView() {
    const back = returnPath;
    const call = callPath;
    returnPath = callPath = null;
    if (back && call && location.pathname === call) NavigationRouter.transitionTo(back);
}

/* ───────────────────────────── persistence ───────────────────────────── */

let saveTimer: number | undefined;
let writes: Promise<unknown> = Promise.resolve();

function scheduleSave() {
    if (saveTimer != null) return;
    saveTimer = window.setTimeout(() => {
        saveTimer = undefined;
        if (state.live) void saveSession(state.live);
    }, SAVE_EVERY_MS);
}

function saveSession(session: Session) {
    session.savedAt = Date.now();
    const copy = structuredClone(session);
    writes = writes.then(() => DataStore.set(sessionKey(session.id), copy)).catch(error => logger.error("Could not save recap", error));
    return writes;
}

function addSummary(summary: SessionSummary) {
    state.summaries = [summary, ...state.summaries.filter(s => s.id !== summary.id)]
        .sort((a, b) => b.startedAt - a.startedAt);
}

async function persistIndex() {
    const account = state.accountId;
    if (!account) return;
    const { keep } = settings.store;
    const removed = state.summaries.slice(keep);
    state.summaries = state.summaries.slice(0, keep);
    for (const old of removed) await deleteStored(old.id);
    await DataStore.set(indexKey(account), state.summaries);
    emit();
}

async function deleteStored(id: string) {
    const session = await DataStore.get<Session>(sessionKey(id)).catch(() => undefined);
    if (session?.recording?.file) await Native.deleteFile(session.recording.file).catch(() => { });
    await DataStore.del(sessionKey(id));
}

export async function loadAccount() {
    const me = UserStore.getCurrentUser()?.id;
    if (!me || me === state.accountId) return;
    if (state.away) await endAway();
    state.accountId = me;
    state.summaries = (await DataStore.get<SessionSummary[]>(indexKey(me)).catch(() => undefined)) ?? [];

    // Discord closed or crashed while you were away: keep what was captured.
    const liveId = await DataStore.get<string>(liveKey(me)).catch(() => undefined);
    if (liveId) {
        const crashed = await DataStore.get<Session>(sessionKey(liveId)).catch(() => undefined);
        if (crashed && !crashed.endedAt) {
            crashed.endedAt = crashed.savedAt ?? crashed.detectedAt;
            crashed.interrupted = true;
            if (crashed.recording && !crashed.recording.endedAt) {
                crashed.recording.endedAt = crashed.endedAt;
                crashed.recording.bytes = (await Native.fileSize(crashed.recording.file)) ?? undefined;
                if (!crashed.recording.bytes) crashed.recording = undefined;
            }
            await saveSession(crashed);
            addSummary(summarize(crashed, false));
        }
        await DataStore.del(liveKey(me));
        await persistIndex();
    }
    emit();
}

export async function loadSession(id: string) {
    if (state.live?.id === id) return state.live;
    await writes;
    return DataStore.get<Session>(sessionKey(id));
}

export async function markSeen(id: string) {
    const summary = state.summaries.find(s => s.id === id);
    if (!summary || summary.seen) return;
    summary.seen = true;
    await persistIndex();
}

export async function markAllSeen() {
    if (!state.summaries.some(s => !s.seen)) return;
    for (const s of state.summaries) s.seen = true;
    await persistIndex();
}

export async function deleteSession(id: string) {
    state.summaries = state.summaries.filter(s => s.id !== id);
    await deleteStored(id);
    await persistIndex();
}

export async function deleteAll() {
    for (const s of state.summaries) await deleteStored(s.id);
    state.summaries = [];
    await persistIndex();
}

/* ───────────────────────────── notifications ───────────────────────────── */

export function describeSession(session: Session) {
    const joined = new Set(session.events.filter((e): e is VoiceEvent => e.kind === "voice" && e.action === "join" && e.userId !== session.accountId).map(e => e.userId)).size;
    const messages = session.events.filter(isMessage);
    const mentions = messages.filter(m => m.mentioned).length;
    const parts: string[] = [];
    if (joined) parts.push(`${plural(joined, "person", "people")} joined`);
    if (messages.length) parts.push(plural(messages.length, "new message"));
    if (mentions) parts.push(plural(mentions, "mention"));
    if (session.recording) parts.push(`${humanDuration((session.recording.endedAt ?? Date.now()) - session.recording.startedAt)} recorded`);
    return parts.join(" · ") || "Nothing happened while you were gone.";
}

function announce(session: Session) {
    const mode = settings.store.onReturn;
    if (mode === "open") return hooks.openRecap(session.id);
    if (mode !== "notify") return;
    const first = session.events.find((e): e is VoiceEvent => e.kind === "voice" && e.action === "join" && e.userId !== session.accountId);
    void showNotification({
        title: `While you were away${session.room ? ` in ${session.room.name}` : ""}`,
        body: `${humanDuration(session.endedAt! - session.startedAt)} away · ${describeSession(session)}`,
        icon: session.room?.guildIcon ?? (first ? session.people[first.userId]?.avatar : undefined),
        onClick: () => hooks.openRecap(session.id),
    });
}

/* ───────────────────────────── lifecycle ───────────────────────────── */

let interval: number | undefined;

export function start() {
    state.running = true;
    buffer = emptyCollector();
    room = { at: 0, channelId: null, members: {} };
    speaking.clear();
    void loadAccount().then(checkRoom);
    interval = window.setInterval(() => void tick(), 1000);
    try {
        SpeakingStore.addChangeListener(syncSpeakingFromStore);
    } catch (error) {
        logger.warn("Speaking store not available", error);
    }
}

export async function stop() {
    window.clearInterval(interval);
    interval = undefined;
    try {
        SpeakingStore.removeChangeListener(syncSpeakingFromStore);
    } catch { }
    if (state.away) await endAway();
    state.running = false;
    state.accountId = undefined;
    state.summaries = [];
    emit();
}
