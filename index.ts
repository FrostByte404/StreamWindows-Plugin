// SPDX-License-Identifier: GPL-3.0-or-later
// StreamWindows 1.3.1 for Vencord and Equicord. Userplugin for the Electron Discord desktop client.

import definePlugin from "@utils/types";
import { ApplicationStreamingStore, ChannelRTCStore, PopoutWindowStore, React, SelectedChannelStore, UserStore } from "@webpack/common";

import { onChange, onKey, openManager, patch, queueAutoOpen, resume, startController, stopController } from "./controller";
import { onPinRequest } from "./displays";
import { hostSettings, settings } from "./profiles";
import { enabled } from "./runtime";
import { onPopoutRequest, onStreamWatch, onWindowChange } from "./windows";

export default definePlugin({
    name: "StreamWindows",
    description: "Open screen shares and live cameras in separate windows, pin videos or arrange windows by monitor.",
    authors: [{ name: "StreamWindows", id: 0n }],
    tags: ["Media", "Utility"],
    settings: hostSettings,
    settingsAboutComponent: () => React.createElement("button", {
        type: "button", onClick: openManager,
        style: { padding: "10px 16px", borderRadius: 8, background: "#a8b2ff", color: "#161932", fontWeight: 600, cursor: "pointer" }
    }, "Open Stream Manager"),
    contextMenus: { "stream-context": patch, "user-context": patch },
    flux: {
        POPOUT_WINDOW_SET_ALWAYS_ON_TOP({ key, alwaysOnTop }: { key: string; alwaysOnTop: boolean; }) {
            onPinRequest(key, alwaysOnTop);
        },
        CALL_TILE_POPOUT_WINDOW_OPEN({ channelId, participantId }: { channelId: string; participantId: string; }) {
            if (enabled) onPopoutRequest(channelId, participantId);
        },
        STREAM_WATCH({ streamKey }: { streamKey: string; }) {
            if (!enabled || !streamKey) return;
            onStreamWatch(streamKey);
            if (settings.store.autoOpen) queueAutoOpen(streamKey);
        }
    },
    start() {
        startController();
        UserStore?.addChangeListener?.(onChange);
        ChannelRTCStore?.addChangeListener?.(onChange);
        ApplicationStreamingStore?.addChangeListener?.(onChange);
        SelectedChannelStore?.addChangeListener?.(onChange);
        PopoutWindowStore?.addChangeListener?.(onWindowChange);
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("online", resume);
        window.addEventListener("pageshow", resume);
    },
    stop() {
        UserStore?.removeChangeListener?.(onChange);
        ChannelRTCStore?.removeChangeListener?.(onChange);
        ApplicationStreamingStore?.removeChangeListener?.(onChange);
        SelectedChannelStore?.removeChangeListener?.(onChange);
        PopoutWindowStore?.removeChangeListener?.(onWindowChange);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("online", resume);
        window.removeEventListener("pageshow", resume);
        stopController();
    }
});
