/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import type { RecordOptions } from "./native";

/** Audio-only recordings: Opus at 64 kbps is clear for voice and tiny on disk. */
export const AUDIO_ONLY: Omit<RecordOptions, "video"> = { fps: 1, maxWidth: 320, maxHeight: 180, videoBitsPerSecond: 100_000, audioBitsPerSecond: 64_000 };

export const QUALITY: Record<string, Omit<RecordOptions, "video">> = {
    saver: { fps: 8, maxWidth: 1280, maxHeight: 720, videoBitsPerSecond: 700_000, audioBitsPerSecond: 96_000 },
    balanced: { fps: 15, maxWidth: 1280, maxHeight: 720, videoBitsPerSecond: 1_400_000, audioBitsPerSecond: 128_000 },
    sharp: { fps: 30, maxWidth: 1920, maxHeight: 1080, videoBitsPerSecond: 3_500_000, audioBitsPerSecond: 160_000 },
};

export const settings = definePluginSettings({
    awayAfter: {
        type: OptionType.SLIDER,
        description: "Minutes without keyboard or mouse input before you count as away",
        markers: [1, 2, 3, 5, 10, 15, 30],
        default: 3,
        stickToMarkers: true,
    },
    lockIsAway: {
        type: OptionType.BOOLEAN,
        description: "Count as away immediately when you lock your PC",
        default: true,
    },
    record: {
        type: OptionType.SELECT,
        description: "What to record while you're away in a voice channel",
        options: [
            { label: "Voice audio only (about 30 MB per hour)", value: "audio", default: true },
            { label: "Audio + video of the Discord window (large files)", value: "video" },
            { label: "Don't record, only log activity", value: "off" },
        ],
    },
    recordMic: {
        type: OptionType.BOOLEAN,
        description: "Include your own microphone in audio recordings (only while you're unmuted in Discord)",
        default: true,
    },
    quality: {
        type: OptionType.SELECT,
        description: "Video quality, only used when recording video (about 330 MB, 700 MB or 1.6 GB per hour)",
        options: [
            { label: "Data saver: 720p, 8 fps", value: "saver", default: true },
            { label: "Balanced: 720p, 15 fps", value: "balanced" },
            { label: "Sharp: 1080p, 30 fps", value: "sharp" },
        ],
    },
    showCallView: {
        type: OptionType.BOOLEAN,
        description: "When recording video, open the voice channel's call view so the video shows the room. You're taken back to where you were when you return.",
        default: true,
    },
    onReturn: {
        type: OptionType.SELECT,
        description: "When you come back",
        options: [
            { label: "Show a notification", value: "notify", default: true },
            { label: "Open the recap", value: "open" },
            { label: "Do nothing (just badge the title bar button)", value: "nothing" },
        ],
    },
    logDms: {
        type: OptionType.BOOLEAN,
        description: "Log direct and group messages you receive while away",
        default: true,
    },
    logMentions: {
        type: OptionType.BOOLEAN,
        description: "Log messages that mention you, in any server",
        default: true,
    },
    logOpenChannel: {
        type: OptionType.BOOLEAN,
        description: "Log the text channel you had open when you left",
        default: true,
    },
    keep: {
        type: OptionType.SLIDER,
        description: "How many recaps to keep (older ones and their recordings are deleted)",
        markers: [5, 10, 25, 50, 100],
        default: 25,
        stickToMarkers: true,
    },
});
