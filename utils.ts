/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChannelStore, GuildMemberStore, GuildStore, IconUtils, openUserProfileModal, RelationshipStore, UserStore } from "@webpack/common";

import type { ChannelInfo, Person, Session, SessionSummary, TimelineEvent, VoiceEvent } from "./types";

/** Click handler that opens Discord's own profile for someone in a recap, without also seeking the player. */
export function profileClick(session: Pick<Session, "channels" | "room">, userId: string, channelId?: string | null, messageId?: string) {
    return (e: { stopPropagation(): void; }) => {
        e.stopPropagation();
        const guildId = (channelId ? session.channels[channelId]?.guildId : undefined) ?? session.room?.guildId ?? null;
        void openUserProfileModal({
            userId,
            guildId,
            channelId: channelId ?? session.room?.id ?? null,
            messageId: messageId ?? null,
        }).catch(() => { });
    };
}

export const VOICE_TYPES = new Set([2, 13]);
export const DM = 1;
export const GROUP_DM = 3;

export function uid() {
    return crypto.randomUUID();
}

export function defaultAvatar(id: string) {
    let index = 0;
    try {
        index = Number((BigInt(id) >> 22n) % 6n);
    } catch { }
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

/** Builds a lightweight, storable profile of a user, with their server nickname and role colour when available. */
export function describeUser(id: string, guildId?: string | null, raw?: any): Person {
    const user: any = UserStore.getUser(id);
    const member: any = guildId ? GuildMemberStore.getMember(guildId, id) : undefined;
    const nick = guildId ? GuildMemberStore.getNick(guildId, id) : undefined;
    const friendNick = (RelationshipStore as any).getNickname?.(id);

    let avatar: string | undefined;
    try {
        avatar = user?.getAvatarURL?.(guildId ?? undefined, 80, false);
    } catch { }
    if (!avatar && raw?.avatar) avatar = `https://cdn.discordapp.com/avatars/${id}/${raw.avatar}.webp?size=80`;

    return {
        id,
        name: nick || friendNick || user?.globalName || raw?.global_name || user?.username || raw?.username || "Unknown user",
        username: user?.username ?? raw?.username,
        avatar: avatar || defaultAvatar(id),
        color: member?.colorString || undefined,
        bot: !!(user?.bot ?? raw?.bot),
    };
}

export function describeChannel(channelId: string): ChannelInfo | undefined {
    const channel: any = ChannelStore.getChannel(channelId);
    if (!channel) return;
    const guild: any = channel.guild_id ? GuildStore.getGuild(channel.guild_id) : undefined;

    let kind: ChannelInfo["kind"] = "text";
    let { name } = channel;
    if (VOICE_TYPES.has(channel.type)) kind = "voice";
    else if (channel.type === DM || channel.type === GROUP_DM) {
        kind = channel.type === DM ? "dm" : "group";
        if (!name) {
            const ids: string[] = channel.recipients ?? [];
            name = ids.map(id => describeUser(id).name).join(", ") || "Direct Message";
        }
    }

    let guildIcon: string | undefined;
    try {
        if (guild?.icon) guildIcon = IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, size: 64, canAnimate: false });
    } catch { }
    if (!guildIcon && kind === "dm" && channel.recipients?.[0]) guildIcon = describeUser(channel.recipients[0]).avatar;

    return {
        id: channelId,
        name: name || "Unknown channel",
        kind,
        guildId: channel.guild_id || undefined,
        guildName: guild?.name,
        guildIcon,
    };
}

export function channelPath(channel: { id: string; guildId?: string; }, messageId?: string) {
    return `/channels/${channel.guildId ?? "@me"}/${channel.id}${messageId ? "/" + messageId : ""}`;
}

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const timeSecondsFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
const dateFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

export const formatTime = (at: number) => timeFormat.format(at);
export const formatTimeSeconds = (at: number) => timeSecondsFormat.format(at);
export const formatDate = (at: number) => dateFormat.format(at);

export function dayLabel(at: number) {
    const day = new Date(at);
    day.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    return shortDate.format(at);
}

/** 3725000 -> "1:02:05", 65000 -> "1:05" */
export function clock(ms: number) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor(total / 60) % 60;
    const s = total % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/** 3725000 -> "1h 2m", 65000 -> "1m", 12000 -> "12s" */
export function humanDuration(ms: number) {
    const total = Math.max(0, Math.round(ms / 1000));
    if (total < 60) return `${total}s`;
    const h = Math.floor(total / 3600);
    const m = Math.floor(total / 60) % 60;
    return h ? `${h}h ${m}m` : `${m}m`;
}

export function bytes(n: number) {
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function plural(n: number, one: string, many = one + "s") {
    return `${n} ${n === 1 ? one : many}`;
}

export function talkTime(session: Pick<Session, "speech">, userId?: string) {
    return session.speech
        .filter(s => !userId || s.userId === userId)
        .reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);
}

export interface TalkBurst {
    userId: string;
    start: number;
    end: number;
}

/** Joins someone's speaking blips that are close together into one "talked for Xs" moment. */
export function talkBursts(session: Pick<Session, "speech">, gapMs = 1500, minMs = 250): TalkBurst[] {
    const byUser = new Map<string, TalkBurst[]>();
    for (const s of [...session.speech].sort((a, b) => a.start - b.start)) {
        const list = byUser.get(s.userId) ?? [];
        const last = list.at(-1);
        if (last && s.start - last.end <= gapMs) last.end = Math.max(last.end, s.end);
        else list.push({ userId: s.userId, start: s.start, end: s.end });
        byUser.set(s.userId, list);
    }
    return [...byUser.values()].flat().filter(b => b.end - b.start >= minMs).sort((a, b) => a.start - b.start);
}

export function isMessage(event: TimelineEvent): event is Extract<TimelineEvent, { kind: "message"; }> {
    return event.kind === "message";
}

export function summarize(session: Session, seen: boolean): SessionSummary {
    const self = session.accountId;
    const joined = new Set(session.events.filter((e): e is VoiceEvent => e.kind === "voice" && e.action === "join" && e.userId !== self).map(e => e.userId)).size;
    const messages = session.events.filter(isMessage);
    const { room } = session;
    const channels = new Set(messages.map(m => m.channelId));

    let title = room?.name ?? "";
    let subtitle = room?.guildName ?? (room?.kind === "dm" || room?.kind === "group" ? "Call" : undefined);
    if (!room) {
        title = messages.length ? "Messages" : "Away";
        subtitle = channels.size ? plural(channels.size, "channel") : undefined;
    }

    return {
        id: session.id,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        title,
        subtitle,
        icon: room?.guildIcon,
        joined,
        messages: messages.length,
        mentions: messages.filter(m => m.mentioned).length,
        talkMs: talkTime(session),
        recording: session.recording?.kind,
        seen,
    };
}
