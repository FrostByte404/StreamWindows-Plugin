// SPDX-License-Identifier: GPL-3.0-or-later

import { trace } from "./diagnostics";
import { domOwned, expanded, invalidateScan, movable, moves, nativeOwned, nativeWindows, place, restoreWindow, scanDesktop, transitioning } from "./displays";
import { generation, isMac, keyLabel, profile, settings } from "./profiles";
import { clearStatus, enabled, ensureWindows, feedback, invalidate, later, notify, scheduleSync } from "./runtime";
import { chord } from "./shortcuts";
import { bar, bounds, desktop, liveDocument, tracked, workArea } from "./windowState";

// Limit the stylesheet to a watched stream's own document. The outer
// native frame, if supplied by the OS, is intentionally left alone.

export function attachBorderless(w: Window) {
    const doc = w.document;
    let mount = doc.getElementById("app-mount");
    let changing = false, active = true, ownsFullscreen = false;
    function fullscreenChanged() {
        if (doc.fullscreenElement !== mount) ownsFullscreen = false;
        scheduleSync();
    }
    async function toggleFullscreen() {
        if (changing || !active) return;
        if (nativeWindows.get(w)?.full) return fullscreen(w);
        changing = true;
        try {
            if (doc.fullscreenElement) await doc.exitFullscreen();
            else {
                // Discord's popout store uses this element to detect fullscreen.
                mount = doc.getElementById("app-mount");
                if (!mount) return;
                await mount.requestFullscreen({ navigationUI: "hide" });
                ownsFullscreen = doc.fullscreenElement === mount;
                if (!active && ownsFullscreen && !w.closed) await doc.exitFullscreen();
            }
        } catch (error) {
            console.warn("[StreamWindows] Fullscreen unavailable", error);
            if (active) notify("Fullscreen was blocked. Focus the stream window and press " + keyLabel(profile.keys.fullscreen) + ".");
        } finally {
            changing = false;
        }
    }
    function handleToggle(e: Event) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void toggleFullscreen();
    }
    const keys = (e: KeyboardEvent) => {
        if (e.repeat || e.isComposing || (e.target as HTMLElement | null)?.closest?.("input,textarea,select,[contenteditable=true]")) return;
        if (chord(e) === profile.keys.fullscreen || (e.key === "Escape" && doc.fullscreenElement && doc.fullscreenElement === doc.getElementById("app-mount"))) handleToggle(e);
    };
    const doubleClick = (e: MouseEvent) => {
        const target = e.target as Element | null;
        if (e.button !== 0 || !target?.closest?.("[data-popout-root]") || target.closest(bar)) return;
        if (target.closest('button, a, input, textarea, select, [contenteditable=true], [role=menu], [role=slider], [class*="controls_"]')) return;
        if (!target.closest("video,canvas") && target.closest('[role="button"]')) return;
        handleToggle(e);
    };
    const maximize = (e: MouseEvent) => {
        if (isMac || e.button !== 0 || e.altKey) return;
        const target = e.target as Element | null;
        const button = target?.closest?.('[class*="winButtonMinMax_"]');
        if (!button?.closest(bar)) return;
        // Discord gives Minimize and Maximize the same class. Only Maximize
        // is adjacent to Close, even when the button order is reversed.
        const close = '[class*="winButtonClose_"]';
        if (button.nextElementSibling?.matches(close) || button.previousElementSibling?.matches(close))
            handleToggle(e);
    };
    doc.addEventListener("fullscreenchange", fullscreenChanged);
    w.addEventListener("keydown", keys, true);
    w.addEventListener("dblclick", doubleClick, true);
    if (!isMac) w.addEventListener("click", maximize, true);
    return (refresh = false) => {
        active = false;
        doc.removeEventListener("fullscreenchange", fullscreenChanged);
        w.removeEventListener("keydown", keys, true);
        w.removeEventListener("dblclick", doubleClick, true);
        if (!isMac) w.removeEventListener("click", maximize, true);
        if (!w.closed && ownsFullscreen && mount && doc.fullscreenElement === mount) {
            if (refresh) domOwned.set(w, mount);
            else void doc.exitFullscreen().catch(() => {});
        }
    };
}

export function releaseFullscreen(w: Window, doc: Document) {
    const target = nativeWindows.get(w);
    if (nativeOwned.delete(w) && target?.full)
        void desktop()?.fullscreen(target.key, target.id, false).catch(() => {});
    nativeWindows.delete(w);
    if (domOwned.has(w) && liveDocument(w) === doc && domOwned.get(w) === doc.fullscreenElement)
        void doc.exitFullscreen().catch(() => {});
    domOwned.delete(w);
}

export async function fullscreen(w: Window, local = false) {
    const doc = liveDocument(w);
    if (!enabled || !doc || transitioning.has(w)) return;
    if (![...tracked.values()].some(entry => entry.w === w && entry.doc === doc)) ensureWindows();
    const session = generation;
    const current = () => enabled && generation === session && liveDocument(w) === doc &&
        [...tracked.values()].some(entry => entry.w === w && entry.doc === doc);
    if (!current()) return feedback("Wait for the stream to finish opening.");
    moves.delete(w);
    if (doc.fullscreenElement) {
        domOwned.delete(w);
        try { await doc.exitFullscreen(); }
        catch { if (current()) feedback("Press Escape in the popout to exit fullscreen."); }
        if (current() && desktop()) await scanDesktop(true);
        if (current()) invalidate();
        return;
    }
    if (expanded.has(w)) {
        restoreWindow(w);
        if (!local) return feedback("Window size restored.");
    }
    const api = desktop();
    if (api && (!local || nativeWindows.get(w)?.full)) {
        if (!nativeWindows.has(w)) await scanDesktop(true);
        if (!current() || transitioning.has(w)) return;
        const target = nativeWindows.get(w);
        if (target) {
            const enter = !target.full;
            transitioning.add(w);
            invalidateScan();
            try {
                const result = await api.fullscreen(target.key, target.id, enter);
                // Older preload helpers return only the final boolean.
                const { full, changed } = typeof result === "boolean" ? { full: result, changed: result === enter } : result;
                if (!current()) {
                    if (full && enter && changed) void api.fullscreen(target.key, target.id, false).catch(() => {});
                    return;
                }
                target.full = full;
                if (full && enter && changed) nativeOwned.add(w);
                if (!full) nativeOwned.delete(w);
                if (full === enter) { clearStatus(); return; }
            } catch { trace("Desktop fullscreen unavailable"); }
            finally {
                transitioning.delete(w);
                if (current()) invalidate();
            }
            if (!current()) return;
            if (!enter) return feedback("Press Escape in the popout to leave fullscreen.");
        }
    }
    try { w.focus?.(); } catch { /* Focus is optional for an in-window click. */ }
    const mount = doc.getElementById("app-mount");
    let entered = false;
    try {
        if (mount) {
            await mount.requestFullscreen({ navigationUI: "hide" });
            entered = doc.fullscreenElement === mount;
        }
    } catch { /* Discord may have entered fullscreen independently. */ }
    if (!current()) {
        if (entered && liveDocument(w) === doc) void doc.exitFullscreen().catch(() => {});
        return;
    }
    if (doc.fullscreenElement) {
        if (entered && mount) domOwned.set(w, mount);
        const entry = [...tracked.values()].find(entry => entry.w === w)!;
        doc.addEventListener("fullscreenchange", entry.syncFullscreen);
        clearStatus();
        invalidate();
        return;
    }
    if (local) return feedback("Fullscreen was blocked. Use the popout’s own fullscreen control.");
    if (!movable(w)) return feedback("Restore the popout and try fullscreen again.");
    const area = bounds(w);
    const cancel = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !doc.fullscreenElement) restoreWindow(w);
    };
    try { place(w, workArea(w.screen)); } catch { /* Still offer the activation button. */ }
    expanded.set(w, { area, cancel });
    w.addEventListener("keydown", cancel, true);
    invalidate();
    later(() => {
        if (!current() || !expanded.has(w)) return;
        const button = doc.getElementById("vc-sw-enter-fullscreen");
        if (button?.getClientRects().length) return feedback("Click Enter fullscreen in the popout to finish, or press Escape to restore its size.");
        restoreWindow(w);
        feedback(settings.store.borderless ? "Focus the popout and press " + keyLabel(profile.keys.fullscreen) + " for fullscreen."
            : "Use the popout’s own fullscreen control or enable Borderless fullscreen.");
    }, 350);
}
