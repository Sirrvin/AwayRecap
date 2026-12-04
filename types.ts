/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface Person {
    id: string;
    name: string;
    username?: string;
    avatar: string;
    color?: string;
    bot?: boolean;
}

export type ChannelKind = "voice" | "text" | "dm" | "group";

export interface ChannelInfo {
    id: string;
    name: string;
    kind: ChannelKind;
    guildId?: string;
    guildName?: string;
    guildIcon?: string;
}

export interface MemberState {
    mute: boolean;
    deaf: boolean;
    serverMute: boolean;
    serverDeaf: boolean;
    stream: boolean;
    video: boolean;
}

/** The full state of the voice room at one point in time. A new one is stored whenever anything changes. */
export interface RoomSnapshot {
    at: number;
    channelId: string | null;
    members: Record<string, MemberState>;
}

export type VoiceAction =
    | "join" | "leave"
    | "mute" | "unmute"
    | "deafen" | "undeafen"
    | "stream-start" | "stream-stop"
    | "video-start" | "video-stop"
    | "self-move" | "self-disconnect";

export interface VoiceEvent {
    kind: "voice";
    id: string;
    at: number;
    userId: string;
    channelId: string | null;
    action: VoiceAction;
}

export interface Attachment {
    id: string;
    filename: string;
    url: string;
    proxyUrl?: string;
    contentType?: string;
    width?: number;
    height?: number;
    size?: number;
}

export interface EmbedPreview {
    type?: string;
    title?: string;
    description?: string;
    url?: string;
    image?: string;
    color?: number;
    provider?: string;
}

export type MessageScope = "voice" | "dm" | "mention" | "channel";

export interface ChatEvent {
    kind: "message";
    id: string;
    at: number;
    channelId: string;
    authorId: string;
    content: string;
    scope: MessageScope;
    mentioned: boolean;
    attachments: Attachment[];
    embeds: EmbedPreview[];
    stickers: { id: string; name: string; }[];
    reply?: { authorId?: string; content: string; };
    editedAt?: number;
    previousContent?: string[];
    deletedAt?: number;
}

export type TimelineEvent = VoiceEvent | ChatEvent;

export interface SpeechSegment {
    userId: string;
    start: number;
    end: number;
}

export interface Recording {
    file: string;
    kind: "video" | "audio";
    mime: string;
    startedAt: number;
    endedAt?: number;
    bytes?: number;
    hasAudio: boolean;
    mic?: string;
    micError?: string;
    error?: string;
}

export interface Session {
    version: 1;
    id: string;
    accountId: string;
    /** When you last touched your computer */
    startedAt: number;
    /** When the plugin noticed you were gone */
    detectedAt: number;
    endedAt?: number;
    /** Last time the session was written to disk, used to recover from crashes */
    savedAt?: number;
    manual?: boolean;
    interrupted?: boolean;
    room?: ChannelInfo;
    snapshots: RoomSnapshot[];
    events: TimelineEvent[];
    speech: SpeechSegment[];
    people: Record<string, Person>;
    channels: Record<string, ChannelInfo>;
    recording?: Recording;
    recordingError?: string;
}

export interface SessionSummary {
    id: string;
    startedAt: number;
    endedAt?: number;
    title: string;
    subtitle?: string;
    icon?: string;
    joined: number;
    messages: number;
    mentions: number;
    talkMs: number;
    recording?: "video" | "audio";
    seen: boolean;
}
