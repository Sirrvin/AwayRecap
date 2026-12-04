/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { classes } from "@utils/misc";
import { findCssClassesLazy } from "@webpack";
import { NavigationRouter, Parser, Tooltip, useEffect, useMemo, useRef } from "@webpack/common";

import type { Attachment, ChannelInfo, ChatEvent, Person, Session, VoiceAction, VoiceEvent } from "../types";
import { bytes, channelPath, clock, dayLabel, formatTime, formatTimeSeconds, humanDuration, profileClick, TalkBurst, talkBursts } from "../utils";
import { HashIcon, Icon, IconName, SoundBars } from "./icons";
import type { Player } from "./player";

const MarkupClasses = findCssClassesLazy("markup", "codeContainer");

export type Filter = "all" | "chat" | "voice" | "mentions";

type Row =
    | { type: "voice"; at: number; key: string; event: VoiceEvent; }
    | { type: "group"; at: number; key: string; messages: ChatEvent[]; }
    | { type: "talk"; at: number; key: string; burst: TalkBurst; };

const VOICE_COPY: Record<VoiceAction, { icon: IconName; tone: string; text: string; }> = {
    "join": { icon: "join", tone: "green", text: "joined the voice channel." },
    "leave": { icon: "leave", tone: "red", text: "left the voice channel." },
    "mute": { icon: "micOff", tone: "muted", text: "muted." },
    "unmute": { icon: "mic", tone: "muted", text: "unmuted." },
    "deafen": { icon: "headsetOff", tone: "muted", text: "deafened." },
    "undeafen": { icon: "headset", tone: "muted", text: "undeafened." },
    "stream-start": { icon: "screen", tone: "purple", text: "started streaming." },
    "stream-stop": { icon: "screen", tone: "muted", text: "stopped streaming." },
    "video-start": { icon: "camera", tone: "blurple", text: "turned on their camera." },
    "video-stop": { icon: "camera", tone: "muted", text: "turned off their camera." },
    "self-move": { icon: "join", tone: "blurple", text: "were moved to" },
    "self-disconnect": { icon: "leave", tone: "red", text: "were disconnected from voice." },
};

function who(session: Session, id: string | undefined): Person {
    return (id && session.people[id]) || { id: id ?? "0", name: "Unknown user", avatar: "https://cdn.discordapp.com/embed/avatars/0.png" };
}

function buildRows(session: Session, filter: Filter): Row[] {
    const events = [...session.events].sort((a, b) => a.at - b.at).filter(e => {
        if (filter === "chat") return e.kind === "message";
        if (filter === "voice") return e.kind === "voice";
        if (filter === "mentions") return e.kind === "message" && (e.mentioned || e.scope === "dm");
        return true;
    });

    const talks: Row[] = filter === "all" || filter === "voice"
        ? talkBursts(session).map(b => ({ type: "talk" as const, at: b.start, key: `talk-${b.userId}-${b.start}`, burst: b }))
        : [];

    const rows: Row[] = [];
    let t = 0;
    for (const e of events) {
        while (t < talks.length && talks[t].at < e.at) rows.push(talks[t++]);
        if (e.kind === "voice") {
            rows.push({ type: "voice", at: e.at, key: e.id, event: e });
            continue;
        }
        const last = rows.at(-1);
        const prev = last?.type === "group" ? last.messages.at(-1)! : undefined;
        if (last?.type === "group" && prev && prev.authorId === e.authorId && prev.channelId === e.channelId
            && e.at - prev.at < 7 * 60_000 && !e.reply) {
            last.messages.push(e);
        } else rows.push({ type: "group", at: e.at, key: e.id, messages: [e] });
    }
    while (t < talks.length) rows.push(talks[t++]);
    return rows;
}

function ChannelTag({ channel }: { channel?: ChannelInfo; }) {
    if (!channel) return null;
    const dm = channel.kind === "dm" || channel.kind === "group";
    return (
        <span className="vc-ar-chtag">
            {dm ? <Icon name="at" size={12} /> : channel.kind === "voice" ? <Icon name="speaker" size={12} /> : <HashIcon size={12} />}
            {channel.name}
            {channel.guildName && <span className="vc-ar-chtag-guild">{channel.guildName}</span>}
        </span>
    );
}

function VoiceRow({ session, event }: { session: Session; event: VoiceEvent; }) {
    const copy = VOICE_COPY[event.action];
    const self = event.userId === session.accountId;
    const p = who(session, event.userId);
    return (
        <div className="vc-ar-sys">
            <span className="vc-ar-sys-icon" data-tone={copy.tone}><Icon name={copy.icon} size={16} /></span>
            <span className="vc-ar-sys-text">
                {self
                    ? <>You {copy.text}{event.action === "self-move" && <> <strong>{session.channels[event.channelId ?? ""]?.name ?? "another channel"}</strong>.</>}</>
                    : <><strong className="vc-ar-link" dir="auto" style={{ color: p.color }} onClick={profileClick(session, event.userId, event.channelId)}>{p.name}</strong> {copy.text}</>}
            </span>
            <span className="vc-ar-time">{formatTime(event.at)}</span>
        </div>
    );
}

function TalkRow({ session, burst, now }: { session: Session; burst: TalkBurst; now: number; }) {
    const p = who(session, burst.userId);
    const length = burst.end - burst.start;
    const active = now >= burst.start && now < burst.end;
    return (
        <div className="vc-ar-sys" data-talk="true" data-active={active}>
            <span className="vc-ar-sys-icon" data-tone="green">{active ? <SoundBars /> : <Icon name="mic" size={16} />}</span>
            <span className="vc-ar-sys-text">
                <strong className="vc-ar-link" dir="auto" style={{ color: p.color }} onClick={profileClick(session, burst.userId)}>{p.name}</strong>
                {length < 1500 ? " made a sound." : ` talked for ${length < 60_000 ? Math.round(length / 1000) + "s" : humanDuration(length)}.`}
            </span>
            <span className="vc-ar-time">{formatTimeSeconds(burst.start)}</span>
        </div>
    );
}

function fit(a: Attachment, maxW: number, maxH: number) {
    if (!a.width || !a.height) return { width: undefined, height: undefined };
    const scale = Math.min(1, maxW / a.width, maxH / a.height);
    return { width: Math.round(a.width * scale), height: Math.round(a.height * scale) };
}

function Attachments({ list }: { list: Attachment[]; }) {
    if (!list.length) return null;
    return (
        <div className="vc-ar-attachments">
            {list.map(a => {
                const type = a.contentType ?? "";
                if (type.startsWith("image/")) {
                    const size = fit(a, 360, 280);
                    const src = a.proxyUrl ? `${a.proxyUrl}${a.proxyUrl.includes("?") ? "&" : "?"}width=${size.width ?? 360}` : a.url;
                    return <img key={a.id} className="vc-ar-att-img" src={src} style={size} alt={a.filename} loading="lazy" />;
                }
                if (type.startsWith("video/")) {
                    const size = fit(a, 360, 280);
                    return <video key={a.id} className="vc-ar-att-img" src={a.url} style={size} controls preload="metadata" />;
                }
                return (
                    <a key={a.id} className="vc-ar-att-file" href={a.url} target="_blank" rel="noreferrer">
                        <Icon name="file" size={28} />
                        <span>
                            <span className="vc-ar-att-name">{a.filename}</span>
                            {a.size != null && <small>{bytes(a.size)}</small>}
                        </span>
                    </a>
                );
            })}
        </div>
    );
}

const Content = ErrorBoundary.wrap(function Content({ message }: { message: ChatEvent; }) {
    const parsed = useMemo(() => {
        if (!message.content) return null;
        try {
            return Parser.parse(message.content, true, {
                channelId: message.channelId,
                messageId: message.id,
                allowLinks: true,
                allowHeading: true,
                allowList: true,
                allowEmojiLinks: true,
                previewLinkTarget: true,
            });
        } catch {
            return message.content;
        }
    }, [message.content]);

    return (
        <>
            {(parsed || message.editedAt) && (
                <div className={classes(MarkupClasses.markup, "vc-ar-msg-text")} dir="auto">
                    {parsed}
                    {message.editedAt && (
                        <Tooltip text={message.previousContent?.length ? `Before: ${message.previousContent.at(-1)}` : "Edited"}>
                            {props => <span {...props} className="vc-ar-edited">(edited)</span>}
                        </Tooltip>
                    )}
                </div>
            )}
            <Attachments list={message.attachments} />
            {message.stickers.map(s => (
                <img key={s.id} className="vc-ar-sticker" src={`https://media.discordapp.net/stickers/${s.id}.webp?size=160`} alt={s.name} title={s.name} />
            ))}
            {message.embeds.filter(e => e.title || e.description || e.image).map((e, i) => (
                <div key={i} className="vc-ar-embed" style={{ borderColor: e.color != null ? `#${e.color.toString(16).padStart(6, "0")}` : undefined }}>
                    <div className="vc-ar-embed-body">
                        {e.provider && <small>{e.provider}</small>}
                        {e.title && (e.url ? <a href={e.url} target="_blank" rel="noreferrer">{e.title}</a> : <strong>{e.title}</strong>)}
                        {e.description && <p>{e.description}</p>}
                    </div>
                    {e.image && <img src={e.image} alt="" loading="lazy" />}
                </div>
            ))}
        </>
    );
}, { noop: true });

function MessageGroup({ session, messages, current, onJump, onSeek }: {
    session: Session;
    messages: ChatEvent[];
    current: string | null;
    onJump(m: ChatEvent): void;
    onSeek(at: number): void;
}) {
    const first = messages[0];
    const author = who(session, first.authorId);
    const channel = session.channels[first.channelId];
    const { reply } = first;
    const replyAuthor = reply?.authorId ? who(session, reply.authorId) : undefined;

    return (
        <div className="vc-ar-group">
            {reply && (
                <div className="vc-ar-reply">
                    <span className="vc-ar-reply-spine" />
                    {replyAuthor && <img className="vc-ar-link" src={replyAuthor.avatar} alt="" onClick={profileClick(session, replyAuthor.id, first.channelId)} />}
                    {replyAuthor && <span className="vc-ar-reply-name vc-ar-link" dir="auto" style={{ color: replyAuthor.color }} onClick={profileClick(session, replyAuthor.id, first.channelId)}>{replyAuthor.name}</span>}
                    <span className="vc-ar-reply-text" dir="auto">{reply.content || "Click to see attachment"}</span>
                </div>
            )}
            {messages.map((m, i) => (
                <div
                    key={m.id}
                    className="vc-ar-msg"
                    data-first={i === 0}
                    data-mention={m.mentioned}
                    data-deleted={!!m.deletedAt}
                    data-current={current === m.id}
                    onClick={e => {
                        if ((e.target as HTMLElement).closest("a, video, button")) return;
                        onSeek(m.at);
                    }}
                >
                    {i === 0
                        ? <img className="vc-ar-avatar vc-ar-link" src={author.avatar} alt="" onClick={profileClick(session, first.authorId, first.channelId, m.id)} />
                        : <span className="vc-ar-hover-time">{formatTime(m.at)}</span>}
                    <div className="vc-ar-msg-body">
                        {i === 0 && (
                            <div className="vc-ar-msg-head">
                                <span className="vc-ar-author vc-ar-link" dir="auto" style={{ color: author.color }} onClick={profileClick(session, first.authorId, first.channelId, m.id)}>{author.name}</span>
                                {author.bot && <span className="vc-ar-bot">APP</span>}
                                <span className="vc-ar-time">{dayLabel(m.at)} at {formatTime(m.at)}</span>
                                {first.scope !== "voice" && <ChannelTag channel={channel} />}
                            </div>
                        )}
                        <Content message={m} />
                        {m.deletedAt && <div className="vc-ar-deleted-note"><Icon name="trash" size={12} />Deleted at {formatTime(m.deletedAt)}</div>}
                    </div>
                    <div className="vc-ar-msg-actions">
                        <Tooltip text="Jump to message">
                            {props => (
                                <button {...props} type="button" onClick={() => onJump(m)} aria-label="Jump to message">
                                    <Icon name="jump" size={18} />
                                </button>
                            )}
                        </Tooltip>
                    </div>
                </div>
            ))}
        </div>
    );
}

export function Feed({ session, player, filter, follow, close }: {
    session: Session;
    player: Player;
    filter: Filter;
    follow: boolean;
    close(): void;
}) {
    const rows = useMemo(() => buildRows(session, filter), [session, session.events.length, session.speech.length, filter]);
    const scroller = useRef<HTMLDivElement>(null);
    const now = session.startedAt + player.pos;
    const started = player.pos > 0 || player.playing;

    let currentIndex = -1;
    for (let i = 0; i < rows.length; i++) {
        if (rows[i].at <= now) currentIndex = i;
        else break;
    }
    const currentRow = rows[currentIndex];
    let currentMessage: string | null = null;
    if (started && currentRow?.type === "group") {
        currentMessage = currentRow.messages.findLast(m => m.at <= now)?.id ?? null;
    }

    useEffect(() => {
        if (!follow || !player.playing || currentIndex < 0) return;
        scroller.current?.querySelector(`[data-row="${currentIndex}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, [currentIndex, follow, player.playing]);

    const jump = (m: ChatEvent) => {
        const channel = session.channels[m.channelId];
        if (!channel) return;
        close();
        NavigationRouter.transitionTo(channelPath(channel, m.id));
    };
    const seek = (at: number) => player.seek(at - session.startedAt);

    if (!rows.length) {
        const text = filter === "chat" ? "No messages came in." : filter === "voice" ? "Nobody joined, left or changed anything." : filter === "mentions" ? "Nobody mentioned or messaged you." : "It was quiet. Nothing happened while you were away.";
        return <div className="vc-ar-feed-empty"><Icon name="chat" size={32} /><span>{text}</span></div>;
    }

    return (
        <div className="vc-ar-feed" ref={scroller}>
            {rows.map((row, i) => (
                <div
                    key={row.key}
                    data-row={i}
                    className="vc-ar-row"
                    data-future={started && i > currentIndex}
                    data-current={started && i === currentIndex}
                >
                    {i === 0 || dayLabel(rows[i - 1].at) !== dayLabel(row.at)
                        ? <div className="vc-ar-divider"><span>{dayLabel(row.at)}</span></div>
                        : null}
                    {row.type === "voice"
                        ? <div onClick={() => seek(row.at)}><VoiceRow session={session} event={row.event} /></div>
                        : row.type === "talk"
                            ? <div onClick={() => seek(row.at)}><TalkRow session={session} burst={row.burst} now={now} /></div>
                            : <MessageGroup session={session} messages={row.messages} current={currentMessage} onJump={jump} onSeek={seek} />}
                    <span className="vc-ar-offset">{clock(Math.max(0, row.at - session.startedAt))}</span>
                </div>
            ))}
        </div>
    );
}
