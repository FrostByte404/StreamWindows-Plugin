// SPDX-License-Identifier: GPL-3.0-or-later

import { showNotification } from "@api/Notifications";

const timers = new Set<number>();
export let enabled = false;

let refreshTimer: number | undefined;

export function notify(text: string) {
    void showNotification({ title: "StreamWindows", body: text, noPersist: true }).catch(error => console.warn("[StreamWindows]", error));
}

export function safely(fn: () => void) {
    try { fn(); }
    catch (error) {
        console.error("[StreamWindows]", error);
        notify("Discord's window controls are unavailable. Try the built-in tile menu.");
    }
}

export function later(fn: () => void, delay: number) {
    const id = window.setTimeout(() => {
        timers.delete(id);
        if (enabled) safely(fn);
    }, delay);
    timers.add(id);
    return id;
}
export function cancelLater(id?: number) {
    if (id != null && timers.delete(id)) window.clearTimeout(id);
}

// Report only fixed API names. Exception text can include account and channel data.
export const failures = new Set<string>();
export function fault(name: string) {
    if (failures.has(name)) return;
    failures.add(name);
    scheduleSync();
}

const listeners = new Set<() => void>();
export let revision = 0;

export function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export let managerKey: string | undefined;

export let status = "";

export function feedback(text: string) {
    if (!managerKey) return notify(text);
    status = text;
    invalidate();
}

// The entry point connects the controller only while the plugin is enabled.
// Deferred callbacks never have to import the controller or its React model.
type Runtime = {
    reconcile(): void;
    refreshWindows(): void;
    syncWindows(): void;
    renderLayers(): void;
    updatePolling(): void;
};
let runtime: Runtime | undefined;
export function startRuntime(callbacks: Runtime) {
    runtime = callbacks;
    enabled = true;
    failures.clear();
}
export function disableRuntime() {
    enabled = false;
    runtime = undefined;
}
export function clearTimers() {
    refreshTimer = undefined;
    for (const id of timers) window.clearTimeout(id);
    timers.clear();
}
export function resetPulse() { runtime?.updatePolling(); }
export function rebindWindows() { runtime?.refreshWindows(); }
export function ensureWindows() { runtime?.syncWindows(); }
export function setManagerKey(key?: string) { managerKey = key; }
export function clearStatus() { status = ""; }

export function scheduleSync() {
    if (!enabled || refreshTimer != null) return;
    refreshTimer = later(() => {
        refreshTimer = undefined;
        runtime?.reconcile();
    }, 120);
}

export function invalidate() {
    runtime?.renderLayers();
    revision++;
    for (const listener of listeners) listener();
}
