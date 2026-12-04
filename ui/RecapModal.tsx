/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import type { RenderModalProps } from "@vencord/discord-types";
import { Alerts, NavigationRouter, openModal, Tooltip, useEffect, useMemo, useState } from "@webpack/common";

import { settings } from "../settings";
import { deleteSession, loadSession, markSeen, Native, startAwayNow, state, useAwayState } from "../store";
import type { Session, SessionSummary, VoiceEvent } from "../types";
import { bytes, channelPath, clock, dayLabel, formatDate, formatTime, formatTimeSeconds, humanDuration, isMessage, plural, summarize, talkTime } from "../utils";
import { Feed, Filter } from "./Feed";
import { Icon, IconName } from "./icons";
import { Lanes, Marker, Scrubber, usePlayer, useRecordingUrl, VoiceRoom } from "./player";

let openKey: string | undefined;

export function openRecap(id?: string) {
    if (openKey) return;
    openKey = openModal(props => <RecapModal modalProps={props} initial={id} />, { onCloseCallback: () => void (openKey = undefined) });
}

function IconButton({ icon, label, onClick, danger, disabled }: { icon: IconName; label: string; onClick(): void; danger?: boolean; disabled?: boolean; }) {
    return (
        <Tooltip text={label}>
            {props => (
                <button {...props} type="button" className="vc-ar-iconbtn" data-danger={danger} disabled={disabled} onClick={onClick} aria-label={label}>
                    <Icon name={icon} size={20} />
                </button>
            )}
        </Tooltip>
    );
}

function CloseButton({ onClick, floating }: { onClick(): void; floating?: boolean; }) {
    return (
        <button type="button" className={floating ? "vc-ar-close vc-ar-close-float" : "vc-ar-close"} onClick={onClick} aria-label="Close">
            <svg width={24} height={24} viewBox="0 0 24 24" aria-hidden="true">
                <path fill="currentColor" d="M17.3 18.7a1 1 0 0 0 1.4-1.4L13.42 12l5.3-5.3a1 1 0 0 0-1.42-1.4L12 10.58l-5.3-5.3a1 1 0 0 0-1.4 1.42L10.58 12l-5.3 5.3a1 1 0 1 0 1.42 1.4L12 13.42l5.3 5.3Z" />
            </svg>
        </button>
    );
}

function SessionIcon({ summary, size = 40 }: { summary: Pick<SessionSummary, "icon" | "title" | "recording" | "messages">; size?: number; }) {
    if (summary.icon) return <img className="vc-ar-sicon" src={summary.icon} style={{ width: size, height: size }} alt="" />;
    return (
        <span className="vc-ar-sicon vc-ar-sicon-glyph" style={{ width: size, height: size }}>
            <Icon name={summary.recording ? "speaker" : summary.messages ? "chat" : "moon"} size={Math.round(size * 0.5)} />
        </span>
    );
}

/* ───────────────────────────── sidebar ───────────────────────────── */

function Sidebar({ selected, select }: { selected?: string; select(id: string): void; }) {
    const items: (SessionSummary & { live?: boolean; })[] = [...state.summaries];
    if (state.live) items.unshift({ ...summarize(state.live, true), live: true });

    let lastDay = "";
    return (
        <nav className="vc-ar-side">
            <div className="vc-ar-side-head">
                <Icon name="recap" size={20} />
                <span>Away Recaps</span>
            </div>
            <div className="vc-ar-side-list">
                {!items.length && <div className="vc-ar-side-empty">Recaps you collect show up here.</div>}
                {items.map(item => {
                    const day = dayLabel(item.startedAt);
                    const header = day !== lastDay ? <div className="vc-ar-side-day">{day}</div> : null;
                    lastDay = day;
                    const length = (item.endedAt ?? Date.now()) - item.startedAt;
                    return (
                        <div key={item.id}>
                            {header}
                            <button type="button" className="vc-ar-item" data-selected={selected === item.id} data-unseen={!item.seen} onClick={() => select(item.id)}>
                                <span className="vc-ar-item-icon">
                                    <SessionIcon summary={item} size={36} />
                                    {item.live && <span className="vc-ar-item-live" />}
                                </span>
                                <span className="vc-ar-item-text">
                                    <span className="vc-ar-item-title">{item.title}</span>
                                    <span className="vc-ar-item-sub">
                                        {item.live ? <span className="vc-ar-live-text">Away now</span> : formatTime(item.startedAt)} · {humanDuration(length)}
                                    </span>
                                    <span className="vc-ar-item-badges">
                                        {item.joined > 0 && <span><Icon name="people" size={12} />{item.joined}</span>}
                                        {item.messages > 0 && <span><Icon name="chat" size={12} />{item.messages}</span>}
                                        {item.mentions > 0 && <span className="vc-ar-badge-mention">@{item.mentions}</span>}
                                        {item.recording && <span><Icon name={item.recording === "video" ? "camera" : "mic"} size={12} /></span>}
                                    </span>
                                </span>
                            </button>
                        </div>
                    );
                })}
            </div>
            <div className="vc-ar-side-foot">
                {state.away
                    ? <div className="vc-ar-away-now"><span className="vc-ar-pulse" />Away mode is on</div>
                    : (
                        <Tooltip text="Starts now and stops the moment you touch your mouse or keyboard again.">
                            {props => <Button {...props} size="small" variant="secondary" onClick={startAwayNow}>Step away now</Button>}
                        </Tooltip>
                    )}
                <IconButton icon="folder" label="Open recordings folder" onClick={() => void Native.openFolder()} />
            </div>
        </nav>
    );
}

/* ───────────────────────────── session view ───────────────────────────── */

function Notice({ tone, children }: { tone: "info" | "warn"; children: React.ReactNode; }) {
    return (
        <div className="vc-ar-notice" data-tone={tone}>
            <Icon name={tone === "warn" ? "warning" : "info"} size={16} />
            <span>{children}</span>
        </div>
    );
}

function Stat({ icon, children, tone }: { icon: IconName; children: React.ReactNode; tone?: string; }) {
    return <span className="vc-ar-stat" data-tone={tone}><Icon name={icon} size={16} />{children}</span>;
}

const RATES = [1, 1.5, 2, 4, 8, 16];

function SessionView({ session, close }: { session: Session; close(): void; }) {
    const live = !session.endedAt;
    const rec = session.recording;
    const media = useRecordingUrl(session);
    const player = usePlayer(session, !!media.url);
    const [view, setView] = useState<"video" | "room">(rec?.kind === "video" ? "video" : "room");
    const [filter, setFilter] = useState<Filter>("all");
    const [follow, setFollow] = useState(true);

    const at = session.startedAt + player.pos;
    const inRec = player.inMedia(player.pos);
    const showVideo = rec?.kind === "video" && !!media.url && view === "video" && inRec;

    const messages = session.events.filter(isMessage);
    const voice = session.events.filter((e): e is VoiceEvent => e.kind === "voice");
    const joined = new Set(voice.filter(e => e.action === "join" && e.userId !== session.accountId).map(e => e.userId)).size;
    const left = new Set(voice.filter(e => e.action === "leave" && e.userId !== session.accountId).map(e => e.userId)).size;
    const mentions = messages.filter(m => m.mentioned).length;
    const talk = talkTime(session);

    const markers = useMemo<Marker[]>(() => session.events.flatMap((e): Marker[] => {
        const offset = e.at - session.startedAt;
        if (e.kind === "voice") {
            if (e.action === "join") return [{ at: offset, kind: "join" }];
            if (e.action === "leave") return [{ at: offset, kind: "leave" }];
            return [];
        }
        return [{ at: offset, kind: e.mentioned || e.scope === "dm" ? "mention" : "message" }];
    }), [session, session.events.length]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement;
            if (t.closest("input, textarea, [contenteditable=true], select")) return;
            if (e.key === " ") {
                if (t.closest("button, a")) return;
                e.preventDefault();
                player.toggle();
            } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault();
                const step = (e.shiftKey ? 30_000 : 5_000) * (e.key === "ArrowLeft" ? -1 : 1);
                player.seek(player.pos + step);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    const { room } = session;
    const length = (session.endedAt ?? Date.now()) - session.startedAt;
    const summary = summarize(session, true);

    const remove = () => Alerts.show({
        title: "Delete this recap?",
        body: rec ? "This deletes the activity log and the recording file. You can't undo this." : "This deletes the activity log. You can't undo this.",
        confirmText: "Delete",
        cancelText: "Cancel",
        onConfirm: () => void deleteSession(session.id),
    });

    return (
        <div className="vc-ar-main">
            <header className="vc-ar-head">
                <SessionIcon summary={summary} size={40} />
                <div className="vc-ar-head-text">
                    <h1>
                        {room && (room.kind === "voice" ? <Icon name="speaker" size={20} /> : <Icon name="at" size={20} />)}
                        {summary.title}
                        {room?.guildName && <span className="vc-ar-head-guild">{room.guildName}</span>}
                    </h1>
                    <div className="vc-ar-head-meta">
                        {formatDate(session.startedAt)} · {formatTime(session.startedAt)} – {live ? "now" : formatTime(session.endedAt!)} · {humanDuration(length)} away
                    </div>
                </div>
                <div className="vc-ar-head-actions">
                    {room && <IconButton icon="jump" label="Go to channel" onClick={() => { close(); NavigationRouter.transitionTo(channelPath(room)); }} />}
                    {rec && <IconButton icon="film" label="Open recording in your video player" disabled={live} onClick={() => void Native.openFile(rec.file).catch(() => { })} />}
                    {rec && <IconButton icon="folder" label="Show recording in folder" onClick={() => void Native.showInFolder(rec.file).catch(() => { })} />}
                    <IconButton icon="trash" label="Delete recap" danger disabled={live} onClick={remove} />
                </div>
                <CloseButton onClick={close} />
            </header>

            <div className="vc-ar-stats">
                <Stat icon="join" tone={joined ? "green" : undefined}>{plural(joined, "joined", "joined")}</Stat>
                <Stat icon="leave">{plural(left, "left", "left")}</Stat>
                <Stat icon="chat">{plural(messages.length, "message")}</Stat>
                <Stat icon="at" tone={mentions ? "red" : undefined}>{plural(mentions, "mention")}</Stat>
                <Stat icon="mic">{talk ? `${humanDuration(talk)} of talking` : "No one talked"}</Stat>
                {rec && <Stat icon={rec.kind === "video" ? "camera" : "mic"}>
                    {humanDuration((rec.endedAt ?? Date.now()) - rec.startedAt)} {rec.kind === "video" ? "video" : "audio"}
                    {(rec.bytes ?? (live ? state.recordingBytes : undefined)) ? ` · ${bytes((rec.bytes ?? state.recordingBytes)!)}` : ""}
                </Stat>}
            </div>

            {(live || session.interrupted || session.recordingError || rec?.error || rec?.micError || (rec && !rec.hasAudio) || media.error) && (
                <div className="vc-ar-notices">
                    {live && <Notice tone="info">You're away right now. This recap is still being written{rec ? " and recorded. The recording becomes playable when you're back" : ""}.</Notice>}
                    {session.interrupted && <Notice tone="warn">Discord closed while you were away, so this recap stops at {formatTime(session.endedAt!)}.</Notice>}
                    {session.recordingError && <Notice tone="warn">Couldn't record the call: {session.recordingError}</Notice>}
                    {rec?.error && <Notice tone="warn">The recording had a problem: {rec.error}</Notice>}
                    {rec?.micError && <Notice tone="warn">Your microphone wasn't recorded: {rec.micError}</Notice>}
                    {rec && !rec.hasAudio && <Notice tone="warn">Windows didn't share system audio, so this recording has no sound.</Notice>}
                    {media.error && <Notice tone="warn">{media.error}</Notice>}
                </div>
            )}

            <div className="vc-ar-body">
                <section className="vc-ar-left">
                    <div className="vc-ar-stage" data-video={rec?.kind === "video" && !!media.url}>
                        {rec?.kind === "video" && media.url && (
                            <video ref={player.attach} src={media.url} className="vc-ar-video" style={{ visibility: showVideo ? "visible" : "hidden" }} playsInline preload="auto" />
                        )}
                        {rec?.kind === "audio" && media.url && <audio ref={player.attach} src={media.url} preload="auto" />}
                        {!showVideo && <VoiceRoom session={session} at={at} />}

                        <div className="vc-ar-stage-top">
                            {rec && !inRec && !live && media.url && <span className="vc-ar-pill">Not recorded at this point</span>}
                            {live && rec && <span className="vc-ar-pill" data-tone="red"><span className="vc-ar-pulse" />REC</span>}
                            {rec && !media.url && !media.error && !live && (
                                <span className="vc-ar-pill">Loading recording… {Math.round(media.progress * 100)}%</span>
                            )}
                            <span className="vc-ar-grow" />
                            {rec?.kind === "video" && media.url && (
                                <div className="vc-ar-seg">
                                    <button type="button" data-active={view === "video"} onClick={() => setView("video")}><Icon name="camera" size={14} />Recording</button>
                                    <button type="button" data-active={view === "room"} onClick={() => setView("room")}><Icon name="people" size={14} />Room</button>
                                </div>
                            )}
                        </div>
                        <div className="vc-ar-stage-clock">{formatTimeSeconds(at)}</div>
                    </div>

                    {showVideo && <VoiceRoom session={session} at={at} compact />}

                    <div className="vc-ar-controls">
                        <IconButton icon="rewind" label="Back 10 seconds" onClick={() => player.seek(player.pos - 10_000)} />
                        <button type="button" className="vc-ar-play" onClick={player.toggle} aria-label={player.playing ? "Pause" : "Play"}>
                            <Icon name={player.playing ? "pause" : "play"} size={22} />
                        </button>
                        <IconButton icon="forward" label="Forward 10 seconds" onClick={() => player.seek(player.pos + 10_000)} />
                        <span className="vc-ar-clock">{clock(player.pos)} <span>/ {clock(player.length)}</span></span>
                        <span className="vc-ar-grow" />
                        <Tooltip text="Playback speed">
                            {props => (
                                <button {...props} type="button" className="vc-ar-rate" onClick={() => player.setRate(RATES[(RATES.indexOf(player.rate) + 1) % RATES.length])}>
                                    {player.rate}×
                                </button>
                            )}
                        </Tooltip>
                    </div>
                    <Scrubber player={player} session={session} markers={markers} />
                    <div className="vc-ar-legend">
                        {rec && <span data-kind="rec">Recorded{player.offset > 1000 ? ` from ${formatTime(rec.startedAt)}` : ""}</span>}
                        <span data-kind="talk">Talking</span>
                        <span data-kind="join">Joined</span>
                        <span data-kind="leave">Left</span>
                        <span data-kind="message">Message</span>
                        <span data-kind="mention">Mention or DM</span>
                    </div>

                    {session.snapshots.some(s => s.channelId) && (
                        <>
                            <h3 className="vc-ar-h3">Who was there</h3>
                            <Lanes session={session} player={player} />
                        </>
                    )}
                </section>

                <aside className="vc-ar-right">
                    <div className="vc-ar-feed-head">
                        <div className="vc-ar-tabs" role="tablist">
                            {([["all", "All"], ["chat", "Chat"], ["voice", "Voice"], ["mentions", "For you"]] as const).map(([id, label]) => (
                                <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}>{label}</button>
                            ))}
                        </div>
                        <Tooltip text={follow ? "Following playback" : "Follow playback"}>
                            {props => (
                                <button {...props} type="button" className="vc-ar-iconbtn" data-active={follow} onClick={() => setFollow(f => !f)} aria-pressed={follow} aria-label="Follow playback">
                                    <Icon name="follow" size={18} />
                                </button>
                            )}
                        </Tooltip>
                    </div>
                    <Feed session={session} player={player} filter={filter} follow={follow} close={close} />
                </aside>
            </div>
        </div>
    );
}

function Empty() {
    return (
        <div className="vc-ar-empty">
            <div className="vc-ar-empty-art"><Icon name="recap" size={56} /></div>
            <h2>No recaps yet</h2>
            <p>
                After {plural(settings.store.awayAfter, "minute")} without input, Away Recap logs every message, who joins and leaves your
                voice channel, who talks, and records the call. When you're back, you can replay all of it here.
            </p>
            <Button onClick={startAwayNow}>Step away now</Button>
        </div>
    );
}

/* ───────────────────────────── modal ───────────────────────────── */

const RecapModal = ErrorBoundary.wrap(function RecapModal({ modalProps, initial }: { modalProps: RenderModalProps; initial?: string; }) {
    useAwayState();
    const [selected, setSelected] = useState<string | undefined>(initial ?? state.live?.id ?? state.summaries[0]?.id);
    const [stored, setStored] = useState<Session>();

    const exists = selected && (state.live?.id === selected || state.summaries.some(s => s.id === selected));
    const effective = exists ? selected : state.live?.id ?? state.summaries[0]?.id;

    useEffect(() => {
        setStored(undefined);
        if (!effective || state.live?.id === effective) return;
        let cancelled = false;
        void loadSession(effective).then(s => !cancelled && setStored(s));
        void markSeen(effective);
        return () => void (cancelled = true);
    }, [effective, state.live?.id === effective]);

    const session = state.live?.id === effective ? state.live : stored?.id === effective ? stored : undefined;

    return (
        <div className="vc-ar-layer" data-state={modalProps.transitionState}>
            <div className="vc-ar-modal vc-ar-root" role="dialog" aria-modal="true" aria-label="Away Recaps">
                <Sidebar selected={effective} select={setSelected} />
                {session
                    ? <SessionView key={session.id} session={session} close={modalProps.onClose} />
                    : effective
                        ? <div className="vc-ar-main vc-ar-loading">Loading…</div>
                        : <div className="vc-ar-main"><CloseButton onClick={modalProps.onClose} floating /><Empty /></div>}
            </div>
        </div>
    );
});

