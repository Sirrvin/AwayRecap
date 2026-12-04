/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "@webpack/common";

import { Native } from "../store";
import type { MemberState, Person, Session } from "../types";
import { clock, formatTimeSeconds, humanDuration, profileClick, talkBursts, talkTime } from "../utils";
import { Icon, SoundBars } from "./icons";

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/* ───────────────────────────── recording file ───────────────────────────── */

export function useRecordingUrl(session: Session) {
    const rec = session.recording;
    const live = !session.endedAt;
    const [url, setUrl] = useState<string>();
    const [progress, setProgress] = useState(0);
    const [error, setError] = useState<string>();

    useEffect(() => {
        setUrl(undefined);
        setProgress(0);
        setError(undefined);
        if (!rec || live) return;

        let cancelled = false;
        let objectUrl: string | undefined;
        (async () => {
            const size = await Native.fileSize(rec.file);
            if (!size) throw new Error("The recording file is missing. It may have been moved or deleted.");
            const parts: BlobPart[] = [];
            let offset = 0;
            while (offset < size) {
                const chunk = await Native.readChunk(rec.file, offset, 16 * 1024 * 1024);
                if (cancelled) return;
                if (!chunk.byteLength) break;
                parts.push(chunk as BlobPart);
                offset += chunk.byteLength;
                setProgress(offset / size);
            }
            objectUrl = URL.createObjectURL(new Blob(parts, { type: rec.mime || "video/webm" }));
            setUrl(objectUrl);
        })().catch(e => !cancelled && setError(e instanceof Error ? e.message : String(e)));

        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [rec?.file, live]);

    return { url, progress, error };
}

/* ───────────────────────────── playback clock ───────────────────────────── */

export interface Player {
    pos: number;
    length: number;
    playing: boolean;
    rate: number;
    offset: number;
    mediaLength: number;
    inMedia(pos: number): boolean;
    seek(pos: number): void;
    toggle(): void;
    setRate(rate: number): void;
    attach(el: HTMLMediaElement | null): void;
}

/**
 * One clock for the whole recap. Inside the recorded part it follows the media element,
 * outside it (before recording started, or when nothing was recorded) it runs on its own.
 */
export function usePlayer(session: Session, hasMedia: boolean): Player {
    const end = session.endedAt ?? Date.now();
    const length = Math.max(1000, end - session.startedAt);
    const rec = session.recording;
    const offset = rec ? Math.max(0, rec.startedAt - session.startedAt) : 0;
    const [measured, setMeasured] = useState<number>();
    const mediaLength = measured ?? (rec ? (rec.endedAt ?? end) - rec.startedAt : 0);

    const media = useRef<HTMLMediaElement | null>(null);
    const posRef = useRef(0);
    const [pos, setPos] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [rate, setRateState] = useState(1);

    const inMedia = useCallback((p: number) => hasMedia && p >= offset && p < offset + mediaLength - 60, [hasMedia, offset, mediaLength]);

    useEffect(() => {
        posRef.current = 0;
        setPos(0);
        setPlaying(false);
        setMeasured(undefined);
    }, [session.id]);

    const seek = useCallback((p: number) => {
        p = clamp(p, 0, length);
        posRef.current = p;
        setPos(p);
        const m = media.current;
        if (!m) return;
        if (inMedia(p)) m.currentTime = (p - offset) / 1000;
        else if (!m.paused) m.pause();
    }, [length, inMedia, offset]);

    useEffect(() => {
        const m = media.current;
        if (!playing) {
            m?.pause();
            return;
        }
        let raf = 0;
        let last = performance.now();
        const frame = (now: number) => {
            const dt = Math.min(250, now - last);
            last = now;
            let p = posRef.current;
            const el = media.current;
            if (el && inMedia(p) && !el.ended) {
                if (el.paused) {
                    if (Math.abs(el.currentTime * 1000 - (p - offset)) > 300) el.currentTime = (p - offset) / 1000;
                    el.playbackRate = rate;
                    void el.play().catch(() => { });
                    p += dt * rate;
                } else p = offset + el.currentTime * 1000;
            } else {
                if (el && !el.paused) el.pause();
                p += dt * rate;
            }
            if (p >= length) {
                p = length;
                setPlaying(false);
            }
            posRef.current = p;
            setPos(p);
            if (p < length) raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(raf);
    }, [playing, rate, length, inMedia, offset]);

    const attach = useCallback((el: HTMLMediaElement | null) => {
        media.current = el;
        if (!el) return;
        el.onloadedmetadata = () => {
            if (Number.isFinite(el.duration) && el.duration > 0) setMeasured(el.duration * 1000);
        };
    }, []);

    return {
        pos, length, playing, rate, offset, mediaLength, inMedia, seek, attach,
        toggle() {
            if (playing) return setPlaying(false);
            if (posRef.current >= length - 200) seek(0);
            setPlaying(true);
        },
        setRate(r: number) {
            setRateState(r);
            if (media.current) media.current.playbackRate = r;
        },
    };
}

/* ───────────────────────────── room view ───────────────────────────── */

export function roomAt(session: Session, at: number) {
    let index = 0;
    for (let i = 0; i < session.snapshots.length; i++) {
        if (session.snapshots[i].at <= at) index = i;
        else break;
    }
    return { snap: session.snapshots[index], previous: index > 0 ? session.snapshots[index - 1] : undefined };
}

export function speakingAt(session: Session, at: number) {
    const ids = new Set<string>();
    for (const s of session.speech) if (s.start <= at && s.end > at) ids.add(s.userId);
    return ids;
}

function person(session: Session, id: string): Person {
    return session.people[id] ?? { id, name: "Unknown user", avatar: "https://cdn.discordapp.com/embed/avatars/0.png" };
}

function StateIcons({ state }: { state: MemberState; }) {
    const deaf = state.deaf || state.serverDeaf;
    const mute = state.mute || state.serverMute || deaf;
    return (
        <span className="vc-ar-vrow-icons">
            {state.video && <Icon name="camera" size={16} />}
            {state.stream && <span className="vc-ar-live">LIVE</span>}
            {mute && <Icon name="micOff" size={16} className={state.serverMute ? "vc-ar-red" : undefined} />}
            {deaf && <Icon name="headsetOff" size={16} className={state.serverDeaf ? "vc-ar-red" : undefined} />}
        </span>
    );
}

const LEAVE_FADE_MS = 2500;

/** "reo is talking · 0:07" under the room, so it's obvious on screen who is making sound right now. */
function TalkingNow({ session, at, ids }: { session: Session; at: number; ids: string[]; }) {
    if (!ids.length) return <div className="vc-ar-now" data-quiet="true"><Icon name="mic" size={14} />Nobody is talking</div>;
    const bursts = talkBursts(session, 1500, 0);
    const names = ids.map(id => {
        const b = bursts.find(x => x.userId === id && x.start <= at && x.end > at);
        return { id, name: person(session, id).name, for: b ? at - b.start : 0 };
    });
    return (
        <div className="vc-ar-now">
            <SoundBars />
            {names.map((n, i) => (
                <span key={n.id}>
                    {i > 0 && ", "}
                    <strong className="vc-ar-link" dir="auto" onClick={profileClick(session, n.id)}>{n.name}</strong>
                    <span className="vc-ar-now-time"> {clock(n.for)}</span>
                </span>
            ))}
            <span>{names.length === 1 ? " is talking" : " are talking"}</span>
        </div>
    );
}

/** The voice channel exactly as Discord's channel list showed it at that moment. */
export function VoiceRoom({ session, at, compact }: { session: Session; at: number; compact?: boolean; }) {
    const { snap, previous } = roomAt(session, at);
    const speaking = speakingAt(session, at);

    if (!snap?.channelId) {
        return (
            <div className="vc-ar-room-empty">
                <Icon name="moon" size={36} />
                <div>Not in a voice channel</div>
                <small>Messages from this time are still in the activity log.</small>
            </div>
        );
    }

    const channel = session.channels[snap.channelId] ?? (session.room?.id === snap.channelId ? session.room : undefined);
    const members = Object.entries(snap.members);
    const leaving = previous && previous.channelId === snap.channelId && at - snap.at < LEAVE_FADE_MS
        ? Object.entries(previous.members).filter(([id]) => !snap.members[id])
        : [];
    const anyoneTalking = members.some(([id]) => speaking.has(id));

    const row = (id: string, state: MemberState, gone = false) => {
        const p = person(session, id);
        const talking = !gone && speaking.has(id);
        return (
            <div key={id} className="vc-ar-vrow" data-speaking={talking} data-leaving={gone} onClick={profileClick(session, id, snap.channelId)} title="View profile">
                <span className="vc-ar-vrow-avatar"><img src={p.avatar} alt="" /></span>
                <span className="vc-ar-vrow-name" dir="auto">{p.name}</span>
                {talking && <SoundBars />}
                {id === session.accountId && <span className="vc-ar-vrow-afk" title="You, while away"><Icon name="moon" size={12} />AFK</span>}
                <StateIcons state={state} />
            </div>
        );
    };

    return (
        <div className="vc-ar-vroom" data-compact={compact}>
            <div className="vc-ar-vroom-head" data-live={anyoneTalking}>
                <Icon name="speaker" size={20} />
                <span className="vc-ar-vroom-name" dir="auto">{channel?.name ?? "Voice channel"}</span>
                <span className="vc-ar-vroom-count">{members.length}</span>
            </div>
            {channel?.guildName && !compact && <div className="vc-ar-vroom-guild" dir="auto">{channel.guildName}</div>}
            <div className="vc-ar-vroom-list">
                {members.length
                    ? members.map(([id, state]) => row(id, state))
                    : <div className="vc-ar-vroom-nobody">Nobody's here</div>}
                {leaving.map(([id, state]) => row(id, state, true))}
            </div>
            <TalkingNow session={session} at={at} ids={members.map(([id]) => id).filter(id => speaking.has(id))} />
        </div>
    );
}

/* ───────────────────────────── scrubber ───────────────────────────── */

export interface Marker {
    at: number;
    kind: "join" | "leave" | "message" | "mention";
}

const MARKER_TEXT: Record<Marker["kind"], [string, string]> = {
    join: ["joined", "joined"],
    leave: ["left", "left"],
    message: ["message", "messages"],
    mention: ["mention or DM", "mentions or DMs"],
};

function nearby(markers: Marker[], at: number, length: number) {
    const range = length * 0.012;
    const hits = markers.filter(m => Math.abs(m.at - at) <= range);
    if (!hits.length) return null;
    const counts = new Map<Marker["kind"], number>();
    for (const m of hits) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
    return [...counts].map(([kind, n]) => `${n} ${MARKER_TEXT[kind][n === 1 ? 0 : 1]}`).join(" · ");
}

export function Scrubber({ player, session, markers }: { player: Player; session: Session; markers: Marker[]; }) {
    const track = useRef<HTMLDivElement>(null);
    const [hover, setHover] = useState<number | null>(null);
    const { length, pos } = player;

    const toPos = (clientX: number) => {
        const rect = track.current!.getBoundingClientRect();
        return clamp((clientX - rect.left) / rect.width, 0, 1) * length;
    };

    const talk = useMemo(() => {
        // Anyone talking, merged into one band so the bar shows when the room had sound.
        const spans: [number, number][] = [];
        for (const b of talkBursts(session, 800, 0).sort((a, b) => a.start - b.start)) {
            const from = b.start - session.startedAt;
            const to = b.end - session.startedAt;
            const last = spans.at(-1);
            if (last && from <= last[1]) last[1] = Math.max(last[1], to);
            else spans.push([from, to]);
        }
        return spans;
    }, [session, session.speech.length]);

    const rec = session.recording;
    const recLeft = rec ? (player.offset / length) * 100 : 0;
    const recWidth = rec ? Math.min(100 - recLeft, (player.mediaLength / length) * 100) : 0;

    return (
        <div
            className="vc-ar-scrub"
            ref={track}
            onPointerDown={e => {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                player.seek(toPos(e.clientX));
            }}
            onPointerMove={e => {
                setHover(toPos(e.clientX));
                if (e.buttons & 1) player.seek(toPos(e.clientX));
            }}
            onPointerLeave={() => setHover(null)}
            role="slider"
            aria-label="Playback position"
            aria-valuemin={0}
            aria-valuemax={Math.round(length / 1000)}
            aria-valuenow={Math.round(pos / 1000)}
        >
            <div className="vc-ar-scrub-rail">
                {rec && <div className="vc-ar-scrub-rec" style={{ left: `${recLeft}%`, width: `${recWidth}%` }} />}
                <div className="vc-ar-scrub-fill" style={{ width: `${(pos / length) * 100}%` }} />
                {talk.map(([a, b], i) => (
                    <div key={i} className="vc-ar-scrub-talk" style={{ left: `${(a / length) * 100}%`, width: `max(2px, ${((b - a) / length) * 100}%)` }} />
                ))}
            </div>
            <div className="vc-ar-markers">
                {markers.map((m, i) => (
                    <span key={i} className="vc-ar-marker" data-kind={m.kind} style={{ left: `${(m.at / length) * 100}%` }} />
                ))}
            </div>
            <div className="vc-ar-scrub-thumb" style={{ left: `${(pos / length) * 100}%` }} />
            {hover != null && (
                <div className="vc-ar-scrub-tip" style={{ left: `${(hover / length) * 100}%` }}>
                    {clock(hover)}
                    <small>{formatTimeSeconds(session.startedAt + hover)}</small>
                    {nearby(markers, hover, length) && <small className="vc-ar-scrub-tip-events">{nearby(markers, hover, length)}</small>}
                </div>
            )}
        </div>
    );
}

/* ───────────────────────────── who talked ───────────────────────────── */

interface Lane {
    person: Person;
    presence: [number, number][];
    speech: [number, number][];
    talk: number;
}

function buildLanes(session: Session): Lane[] {
    const end = session.endedAt ?? Date.now();
    const t0 = session.startedAt;
    const presence = new Map<string, [number, number][]>();
    session.snapshots.forEach((snap, i) => {
        const from = Math.max(snap.at, t0) - t0;
        const to = (session.snapshots[i + 1]?.at ?? end) - t0;
        if (to <= from) return;
        for (const id of Object.keys(snap.members)) {
            const list = presence.get(id) ?? [];
            const last = list.at(-1);
            if (last && Math.abs(last[1] - from) < 5) last[1] = to;
            else list.push([from, to]);
            presence.set(id, list);
        }
    });

    const ids = new Set([...presence.keys(), ...session.speech.map(s => s.userId)]);
    return [...ids]
        .map(id => ({
            person: person(session, id),
            presence: presence.get(id) ?? [],
            speech: session.speech.filter(s => s.userId === id).map(s => [s.start - t0, s.end - t0] as [number, number]),
            talk: talkTime(session, id),
        }))
        .sort((a, b) => b.talk - a.talk || a.person.name.localeCompare(b.person.name));
}

export function Lanes({ session, player }: { session: Session; player: Player; }) {
    const lanes = useMemo(() => buildLanes(session), [session, session.speech.length, session.snapshots.length, session.endedAt]);
    const { length, pos } = player;
    const now = session.startedAt + pos;
    const speaking = speakingAt(session, now);

    if (!lanes.length) return null;

    return (
        <div className="vc-ar-lanes">
            {lanes.map(lane => (
                <div key={lane.person.id} className="vc-ar-lane" data-speaking={speaking.has(lane.person.id)}>
                    <div className="vc-ar-lane-who vc-ar-link" onClick={profileClick(session, lane.person.id)} title="View profile">
                        <img src={lane.person.avatar} alt="" />
                        <span dir="auto" style={{ color: lane.person.color }}>{lane.person.name}</span>
                    </div>
                    <div
                        className="vc-ar-lane-track"
                        onClick={e => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            player.seek(((e.clientX - rect.left) / rect.width) * length);
                        }}
                    >
                        {lane.presence.map(([a, b], i) => (
                            <span key={"p" + i} className="vc-ar-lane-here" style={{ left: `${(a / length) * 100}%`, width: `${((b - a) / length) * 100}%` }} />
                        ))}
                        {lane.speech.map(([a, b], i) => (
                            <span key={"s" + i} className="vc-ar-lane-talk" style={{ left: `${(a / length) * 100}%`, width: `max(2px, ${((b - a) / length) * 100}%)` }} />
                        ))}
                        <span className="vc-ar-lane-head" style={{ left: `${(pos / length) * 100}%` }} />
                    </div>
                    <span className="vc-ar-lane-total">{lane.talk ? humanDuration(lane.talk) : "—"}</span>
                </div>
            ))}
        </div>
    );
}
