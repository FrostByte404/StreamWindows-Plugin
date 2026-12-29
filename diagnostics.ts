// SPDX-License-Identifier: GPL-3.0-or-later

import { ApplicationStreamingStore, ChannelRTCStore, FluxDispatcher, PopoutWindowStore, SelectedChannelStore, UserStore } from "@webpack/common";

import { layerCounts } from "./overlays";
import { profile, readOnly, settings } from "./profiles";
import { cancelLater, enabled, failures, invalidate, later } from "./runtime";

export function missing() {
    const required = {
        getCurrentUser: UserStore?.getCurrentUser,
        getVoiceChannelId: SelectedChannelStore?.getVoiceChannelId,
        getStreamParticipants: ChannelRTCStore?.getStreamParticipants,
        isParticipantPoppedOut: ChannelRTCStore?.isParticipantPoppedOut,
        getActiveStreamForStreamKey: ApplicationStreamingStore?.getActiveStreamForStreamKey,
        getWindow: PopoutWindowStore?.getWindow,
        dispatch: FluxDispatcher?.dispatch
    };
    return Object.entries(required).filter(([, fn]) => typeof fn !== "function").map(([name]) => name);
}
export function health() {
    return [...new Set([...missing(), ...failures])];
}

export const log: string[] = [];
export function trace(text: string) {
    if (!profile.options.debug) return;
    log.push(new Date().toLocaleTimeString() + "  " + text);
    if (log.length > 30) log.shift();
}

const version = "1.2.12";
export const releasePage = "https://github.com/FrostByte404/StreamWindows/releases/latest";
export let checking: AbortController | undefined;
export let updateStatus = "";

function releaseStatus(tag: unknown) {
    if (typeof tag !== "string" || !/^v\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(tag)) throw Error("Unexpected version");
    const local = version.split(".").map(Number);
    const remote = tag.slice(1).split(".").map(Number);
    const diff = remote.findIndex((n, i) => n !== local[i]);
    if (diff < 0) return "You have the latest stable version.";
    return remote[diff] > local[diff] ? "Update available · " + tag : "Latest stable release · " + tag;
}

export async function checkUpdates() {
    if (checking || !enabled) return;
    const controller = checking = new AbortController();
    const unavailable = "Could not check GitHub. Open Releases to check manually.";
    const timeout = later(() => {
        controller.abort();
        finish(unavailable);
    }, 8000);
    function finish(message: string) {
        if (checking !== controller || !enabled) return;
        cancelLater(timeout);
        checking = undefined;
        updateStatus = message;
        invalidate();
    }
    updateStatus = "Checking GitHub…";
    invalidate();
    try {
        const response = await fetch("https://api.github.com/repos/FrostByte404/StreamWindows/releases/latest", {
            credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal
        });
        if (!response.ok) throw Error("Release unavailable");
        finish(releaseStatus((await response.json()).tag_name));
    } catch { finish(unavailable); }
}

// Export counts and feature flags only. Layouts, identifiers, file paths,
// keyboard bindings and free-form logs never enter this report.
type Activity = {
    displays: number; enumerated: boolean; desktopHelper: boolean;
    streams: number; cameras: number; windows: number; opening: number;
    inlineTargets: number; popoutTargets: number; focus: boolean;
    independentStreams: number; discordVolumeStreams: number; temporaryMix: boolean;
};

export function diagnosticReport(activity: Activity) {
    return JSON.stringify({
        compatibility: { unavailable: health() },
        version, build: "SW_RENDERER_1212_RELEASE", platform: /^Win/.test(navigator.platform) ? "Windows" : "Other",
        ...activity, ...layerCounts(),
        button: profile.options.button, floating: profile.options.floating,
        layouts: profile.presets.length, streamerDefaults: profile.friends.length,
        audio: profile.options.audio, savedLevels: profile.volumes.length,
        autoTile: settings.store.autoTile, recovery: profile.options.restore,
        storage: readOnly ? "unavailable" : "ready", economy: profile.options.eco,
        events: profile.options.debug ? log.slice(-30) : []
    }, null, 2);
}

export function stopDiagnostics() {
    checking?.abort();
    checking = undefined;
    updateStatus = "";
    log.length = 0;
}
