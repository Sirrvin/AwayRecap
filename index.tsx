/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType } from "@api/Commands";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin from "@utils/types";

import { settings } from "./settings";
import * as store from "./store";
import style from "./style.css?managed";
import { HeaderButton } from "./ui/HeaderButton";
import { openRecap } from "./ui/RecapModal";

const SafeHeaderButton = ErrorBoundary.wrap(HeaderButton, { noop: true });

export default definePlugin({
    name: "AwayRecap",
    description: "While you're away, logs every message, who joins, leaves and talks in your voice channel, and records the call. Replay all of it when you're back.",
    authors: [{ name: "reo", id: 1063406016718454805n }],
    enabledByDefault: true,
    settings,
    managedStyle: style,

    patches: [{
        find: '?"BACK_FORWARD_NAVIGATION":',
        replacement: {
            match: /(trailing:.{0,110}?\{children:\[)/,
            replace: "$1$self.renderHeaderButton(),",
        },
    }],

    renderHeaderButton: () => <SafeHeaderButton key="vc-away-recap" />,

    flux: {
        CONNECTION_OPEN() {
            void store.loadAccount().then(store.checkRoom);
        },
        VOICE_CHANNEL_SELECT() {
            queueMicrotask(store.checkRoom);
        },
        VOICE_STATE_UPDATES() {
            queueMicrotask(store.checkRoom);
        },
        RTC_CONNECTION_STATE() {
            queueMicrotask(store.checkRoom);
        },
        SPEAKING({ userId, speakingFlags, context }: { userId: string; speakingFlags: number; context?: string; }) {
            if (context && context !== "default") return;
            store.onSpeaking(userId, speakingFlags);
        },
        MESSAGE_CREATE({ message, optimistic, isPushNotification }: { message: any; optimistic?: boolean; isPushNotification?: boolean; }) {
            if (optimistic || isPushNotification) return;
            store.onMessageCreate(message);
        },
        MESSAGE_UPDATE({ message }: { message: any; }) {
            store.onMessageUpdate(message);
        },
        MESSAGE_DELETE({ id }: { id: string; }) {
            store.onMessageDelete([id]);
        },
        MESSAGE_DELETE_BULK({ ids }: { ids: string[]; }) {
            store.onMessageDelete(ids ?? []);
        },
    },

    toolboxActions: {
        "Open Away Recaps": () => openRecap(),
        "Step away now": () => store.startAwayNow(),
    },

    commands: [{
        name: "awayrecap",
        description: "Open your Away Recaps",
        inputType: ApplicationCommandInputType.BUILT_IN,
        execute: () => void openRecap(),
    }],

    start() {
        store.hooks.openRecap = openRecap;
        store.start();
    },

    async stop() {
        await store.stop();
    },
});
