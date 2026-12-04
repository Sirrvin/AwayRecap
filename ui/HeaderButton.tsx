/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findComponentByCodeLazy } from "@webpack";

import { hooks, state, useAwayState } from "../store";
import { bytes } from "../utils";
import { Icon } from "./icons";

const HeaderBarIcon = findComponentByCodeLazy(".HEADER_BAR_BADGE_BOTTOM,", 'position:"bottom"');

export function HeaderButton() {
    useAwayState();
    if (!state.running) return null;

    const unseen = state.summaries.filter(s => !s.seen).length;
    const recording = state.away && !!state.live?.recording && !state.live.recording.endedAt;

    let tooltip = "Away Recap";
    if (state.away) tooltip = recording ? `Away Recap · Recording${state.recordingBytes ? ` (${bytes(state.recordingBytes)})` : ""}` : "Away Recap · Logging activity";
    else if (unseen) tooltip = `Away Recap · ${unseen} new`;

    return (
        <div className="vc-ar-hb" data-away={state.away} data-recording={recording}>
            <HeaderBarIcon
                className="vc-ar-hb-btn"
                onClick={() => hooks.openRecap()}
                tooltip={tooltip}
                icon={() => <Icon name="recap" size={20} />}
                selected={false}
            />
            {state.away
                ? <span className="vc-ar-hb-dot" />
                : unseen > 0 && <span className="vc-ar-hb-badge">{unseen > 9 ? "9+" : unseen}</span>}
        </div>
    );
}
