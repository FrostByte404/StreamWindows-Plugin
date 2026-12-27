// SPDX-License-Identifier: GPL-3.0-or-later

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";
import { UserStore } from "@webpack/common";

import { type Slot, valid } from "./layout";
import { enabled, fault, feedback, invalidate, later, rebindWindows, resetPulse, timers } from "./runtime";

export const isMac = typeof navigator !== "undefined" && /^Mac/i.test(navigator.platform);
export function keyLabel(value: string) {
    return isMac ? value.replace("Ctrl+", "Control+").replace("Meta+", "Command+").replace("Alt+", "Option+").replace("Enter", "Return") : value;
}
export type Command = "open" | "pin" | "grid" | "return" | "home";
// Manager data is local. Keep presets scoped by signed-in account.
export type Preset = { name: string; slots: Slot[]; };
export type Action = Exclude<Command, "pin"> | "manager" | "fullscreen";
export const defaults: Record<Action, string> = isMac ? {
    manager: "Ctrl+Meta+M", open: "Ctrl+Meta+P", grid: "Ctrl+Meta+G",
    return: "Ctrl+Meta+R", home: "Ctrl+Meta+H", fullscreen: "Ctrl+Meta+Enter"
} : {
    manager: "Ctrl+Alt+M", open: "Ctrl+Alt+P", grid: "Ctrl+Alt+G",
    return: "Ctrl+Alt+R", home: "Ctrl+Alt+H", fullscreen: "F11"
};
export const labels: Record<Action, string> = {
    manager: "Stream Manager", open: "Pop out all", grid: "Tile windows",
    return: "Return all", home: "Bring here", fullscreen: "Fullscreen in popout"
};
export const options = {
    button: true, floating: false, snap: false, aspect: false, restore: false,
    profiles: true, audio: false, eco: false, debug: false, pinNew: false, autoCameras: false
};
const behaviorDefaults = { autoOpen: false, autoTile: false, borderless: false, compactBar: false, remember: false, shortcuts: true };
type Behavior = typeof behaviorDefaults;
const behaviorKeys = Object.keys(behaviorDefaults) as (keyof Behavior)[];
const migrationKey = "StreamWindows:accountOptions";
function freshProfile() {
    return {
        behavior: { ...behaviorDefaults }, options: { ...options }, keys: { ...defaults }, presets: [] as Preset[],
        friends: [] as Slot[], volumes: [] as { owner: string; level: number; }[], opacity: 92
    };
}
type Profile = ReturnType<typeof freshProfile>;

// Local storage can contain a partial write or data from an older build.
// Start from known defaults and copy only fields the current UI can use.
function readProfile(data: Partial<Profile>): Profile {
    const clean = freshProfile();
    for (const key of behaviorKeys) {
        const value = data.behavior?.[key];
        if (typeof value === "boolean") clean.behavior[key] = value;
    }
    for (const key of Object.keys(options) as (keyof typeof options)[]) {
        const value = data.options?.[key];
        if (typeof value === "boolean") clean.options[key] = value;
    }
    const actions = Object.keys(defaults) as Action[];
    for (const action of actions) {
        const value = data.keys?.[action];
        if (typeof value === "string" && /^(?:(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?)(?:[A-Z0-9]|Enter|F(?:[1-9]|1\d|2[0-4]))$/.test(value)
            && (/Ctrl\+|Alt\+|Meta\+/.test(value) || /^F\d+$/.test(value))) clean.keys[action] = value;
    }
    // Resolve collisions introduced by invalid keys falling back to defaults.
    for (let i = 0; i < actions.length; i++) {
        const conflict = actions.find(a => clean.keys[a] !== defaults[a] && actions.some(b => a !== b && clean.keys[a] === clean.keys[b]));
        if (!conflict) break;
        clean.keys[conflict] = defaults[conflict];
    }
    const slotOK = (slot: Slot) => typeof slot?.owner === "string" && typeof slot.pin === "boolean"
        && valid(slot.area) && valid(slot.screen);
    if (Array.isArray(data.presets)) for (const preset of data.presets) {
        if (typeof preset?.name !== "string" || !preset.name.trim() || !Array.isArray(preset.slots)
            || !preset.slots.length || preset.slots.length > 50 || !preset.slots.every(slotOK)) continue;
        clean.presets.push({ name: preset.name.trim().slice(0, 36), slots: preset.slots });
        if (clean.presets.length === 24) break;
    }
    if (Array.isArray(data.friends)) clean.friends = data.friends.filter(s => slotOK(s) && s.owner).slice(0, 50);
    if (Array.isArray(data.volumes)) clean.volumes = data.volumes.filter(v =>
        typeof v?.owner === "string" && v.owner && Number.isFinite(v.level) && v.level >= 0 && v.level <= 200).slice(0, 50);
    if (typeof data.opacity === "number" && Number.isFinite(data.opacity)) clean.opacity = Math.max(40, Math.min(100, data.opacity));
    return clean;
}

export const settings = definePluginSettings({
    borderless: {
        type: OptionType.BOOLEAN,
        description: "Keep the title bar visible until fullscreen. Double-click the video or use the fullscreen shortcut.",
        default: false,
        onChange: hostChanged
    },
    compactBar: {
        type: OptionType.BOOLEAN,
        description: "With Borderless enabled, replace the windowed title bar with a small drag handle at the top center.",
        default: false,
        onChange: hostChanged
    },
    remember: {
        type: OptionType.BOOLEAN,
        description: "Remember the last window size and position for each stream in this call across sessions.",
        default: false,
        onChange: hostChanged
    },
    shortcuts: {
        type: OptionType.BOOLEAN,
        description: "Use your configured shortcuts. The manager opens by default with " + (isMac ? "Control+Command+M." : "Ctrl+Alt+M."),
        default: true,
        onChange: hostChanged
    },
    autoOpen: {
        type: OptionType.BOOLEAN,
        description: "Open a window when you start watching a new stream. Leave this off to open streams manually.",
        default: false,
        onChange: hostChanged
    },
    autoTile: {
        type: OptionType.BOOLEAN,
        description: "Tile windows on each monitor when popouts open or close. This overrides saved positions.",
        default: false,
        onChange: hostChanged
    }
});

let syncingOptions = false, migrated = false;
export function behavior() {
    const result = { ...behaviorDefaults };
    for (const key of behaviorKeys) result[key] = settings.store[key];
    return result;
}
function hostChanged() {
    if (syncingOptions || !enabled || !ready || account !== currentAccount()) return;
    persist();
    rebindWindows();
}
export function applyBehavior(values: Behavior) {
    syncingOptions = true;
    try {
        for (const key of behaviorKeys) {
            if (settings.store[key] !== values[key]) settings.store[key] = values[key];
        }
    } finally { syncingOptions = false; }
}
export let profile = freshProfile(), account = "", ready = false, generation = 0, readOnly = false;

export function currentAccount() {
    try { return UserStore?.getCurrentUser?.()?.id ?? ""; }
    catch { fault("getCurrentUser"); return ""; }
}
export function loadProfile() {
    const signedOut = !account;
    const id = account = currentAccount(), version = ++generation;
    ready = readOnly = false;
    profile = freshProfile();
    // Discord may start before UserStore is ready. Leave the legacy values
    // in their original store until there is an account to migrate them to.
    // A real logout still clears the previous account's mirrored settings.
    if (!id && signedOut) return;
    // Mirror the host settings UI into each account's existing profile.
    // Import legacy global values once, before another account can use them.
    const legacy = behavior();
    const hasLegacy = behaviorKeys.some(key => legacy[key] !== behaviorDefaults[key]);
    if (hasLegacy) applyBehavior(behaviorDefaults);
    if (!id) return;
    Promise.all([DataStore.get<Profile>("StreamWindows:manager:" + id),
        DataStore.get<boolean>(migrationKey)]).then(([data, marker]) => {
        if (version !== generation || !enabled) return;
        if (data) profile = readProfile(data);
        migrated = migrated || !!marker;
        const importing = !data?.behavior && !migrated && hasLegacy;
        if (data?.behavior) applyBehavior(profile.behavior);
        else if (importing) applyBehavior(legacy);
        ready = true;
        if (importing) persist();
        if (data || importing) rebindWindows();
        resetPulse();
        invalidate();
    }).catch(() => {
        if (version !== generation || !enabled) return;
        ready = readOnly = true;
        invalidate();
        feedback("Could not load local settings. Manager changes are temporary until restart.");
    });
}
let opacityTimer: number | undefined;
export function flushOpacity() {
    if (opacityTimer == null) return;
    window.clearTimeout(opacityTimer);
    timers.delete(opacityTimer);
    opacityTimer = undefined;
    saveProfile();
}
export function persist() {
    if (account !== currentAccount()) return;
    if (opacityTimer != null) return flushOpacity();
    saveProfile();
}
function saveProfile() {
    if (!ready || !account) return;
    if (readOnly) return feedback("Manager changes are temporary until restart.");
    invalidate();
    profile.behavior = behavior();
    if (!migrated) {
        migrated = true;
        void DataStore.update<boolean>(migrationKey, () => true).catch(() => { migrated = false; });
    }
    const snapshot = JSON.parse(JSON.stringify(profile)) as Profile;
    void DataStore.update<Profile>("StreamWindows:manager:" + account, () => snapshot)
        .catch(() => feedback("Could not save these settings. Check local storage."));
}

export function closeProfile() {
    generation++;
    ready = false;
}

export function setOpacity(value: number) {
    profile.opacity = value;
    invalidate();
    if (opacityTimer != null) {
        window.clearTimeout(opacityTimer);
        timers.delete(opacityTimer);
    }
    opacityTimer = later(flushOpacity, 220);
}
