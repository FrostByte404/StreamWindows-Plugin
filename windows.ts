// SPDX-License-Identifier: GPL-3.0-or-later

import * as DataStore from "@api/DataStore";

import { health, trace } from "./diagnostics";
import { activeDisplayList, delayedWindows, displaced, domOwned, expanded, focusView, fullScreen, monitors, movable, moves, moveToDisplay, nativeWindows, pendingSizes, place, placements, positions, putSlot, restoreWindow, scanDesktop } from "./displays";
import { attachBorderless, fullscreen, releaseFullscreen } from "./fullscreen";
import { type Area, grid, sameArea, slotOwner, type Tile, valid } from "./layout";
import { account, generation, profile, ready, settings } from "./profiles";
import { enabled, invalidate, later, managerKey, notify, resetPulse, safely, scheduleSync, timers } from "./runtime";
import { voiceChannel, watched } from "./video";
import { bounds, desktop, detached, dispatch, firstBounds, getWindow, initialized, liveDocument, participant, pending, pinned, planned, poppedOut, setPin, titleVisible, tracked, workArea } from "./windowState";

let layoutTimer: number | undefined;

export let waitingForMount = false;

// Every window shares one timer, including position history.
export const historySaves = new Set<() => void>();
function watchWindow(tile: Tile, w: Window) {
    const doc = w.document;
    if (!firstBounds.has(w)) firstBounds.set(w, bounds(w));
    const removeBorderless = settings.store.borderless ? attachBorderless(w) : undefined;
    const db = "StreamWindows:v1:" + account;
    const custom = planned.get(tile.key);
    const first = !initialized.has(w);
    if (ready) initialized.add(w);
    const friend = profile.options.profiles ? profile.friends.find(x => x.owner === slotOwner(tile)) : undefined;
    if (custom || (first && friend)) {
        planned.delete(tile.key);
        const slot = custom ?? friend!;
        // Explicit pinning may arrive before or after the popout document mounts.
        putSlot(tile, !custom && pinned.has(tile.key) ? { ...slot, pin: pinned.get(tile.key)! } : slot, !settings.store.autoTile);
    }
    const remember = settings.store.remember && !settings.store.autoTile && !friend;
    let alive = true, historyReady = false;
    let last = bounds(w), written = false;
    type Layout = Record<string, Area>;
    const save = (force = false) => {
        if (!remember || !historyReady || w.closed || doc.hidden || settings.store.autoTile || !movable(w)
            || displaced.has(w) || delayedWindows.has(w) || focusView?.originals.has(w)) return;
        const area = bounds(w);
        if (!valid(area) || area.left <= -30000 || area.top <= -30000) return;
        if ((!force || written) && sameArea(area, last)) return;
        written = true;
        last = area;
        DataStore.update<Layout>(db, old => {
            const entries = Object.entries(old ?? {}).filter(([k]) => k !== tile.key).slice(-49);
            return { ...Object.fromEntries(entries), [tile.key]: area };
        }).catch(e => { written = false; console.error("[StreamWindows] Save failed", e); });
    };
    const closing = () => save(true);
    if (remember) {
        const original = last;
        DataStore.get<Layout>(db).then(layout => {
            if (!alive || w.closed || fullScreen(w) || settings.store.autoTile) return;
            if (custom || !first || focusView?.originals.has(w)) return;
            const area = layout?.[tile.key];
            if (!valid(area) || !sameArea(bounds(w), original)) return;
            if (displaced.has(w)) return;
            if (activeDisplayList() && !titleVisible(area, monitors()))
                moveToDisplay(w, workArea(window.screen));
            else place(w, area);
        }).catch(e => console.error("[StreamWindows] Restore failed", e)).finally(() => {
            if (!alive || w.closed) return;
            historyReady = true;
            last = bounds(w);
            // Chromium provides no reliable move event. Poll only while open.
            historySaves.add(save);
            resetPulse();
            w.addEventListener("beforeunload", closing);
        });
    }
    const exitNative = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !nativeWindows.get(w)?.full || doc.fullscreenElement) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void fullscreen(w);
    };
    const syncFullscreen = () => {
        if (doc.fullscreenElement !== domOwned.get(w)) domOwned.delete(w);
        if (desktop() && !doc.fullscreenElement) void scanDesktop(true);
        if (doc.fullscreenElement && expanded.has(w)) restoreWindow(w);
        scheduleSync();
    };
    if (desktop()) w.addEventListener("keydown", exitNative, true);
    if (desktop() || settings.store.borderless || domOwned.has(w)) doc.addEventListener("fullscreenchange", syncFullscreen);
    tracked.set(tile.key, {
        tile, w, doc, syncFullscreen,
        dispose(refresh = false) {
            alive = false;
            historySaves.delete(save);
            if (!refresh && expanded.has(w)) restoreWindow(w, false);
            if (!w.closed) {
                save(!refresh);
                w.removeEventListener("beforeunload", closing);
            }
            removeBorderless?.(refresh);
            w.removeEventListener("keydown", exitNative, true);
            doc.removeEventListener("fullscreenchange", syncFullscreen);
            if (!refresh) releaseFullscreen(w, doc);
        }
    });
}

export function untrack(key: string) {
    const entry = tracked.get(key);
    pinned.delete(key);
    tracked.delete(key);
    if (entry) {
        moves.delete(entry.w);
        placements.delete(entry.w);
        pendingSizes.delete(entry.w);
        positions.delete(entry.w);
        try { entry.dispose(); } catch { trace("Window closed during cleanup"); }
    }
}

export function trackWindows(tiles: Tile[]) {
    if (!enabled || !account) return;
    let changed = false;
    closeLateWindows();
    const windows = new Map(tiles.map(t => [t.key, getWindow(t)] as const));
    for (const [key, entry] of tracked) {
        if (windows.get(key) === entry.w && entry.doc === liveDocument(entry.w)) continue;
        changed = true;
        untrack(key);
    }
    waitingForMount = false;
    for (const t of tiles) {
        const w = windows.get(t.key);
        if (!w || tracked.has(t.key)) continue;
        if (!liveDocument(w)?.getElementById("app-mount")) {
            waitingForMount = true;
            continue;
        }
        watchWindow(t, w);
        changed = true;
    }
    if (changed) {
        trace("Open windows: " + tracked.size);
        queueTile();
    }
    if (desktop() && (changed || managerKey || tracked.size)) void scanDesktop(changed);
    return { windows, changed };
}

export function releaseWindows() {
    for (const item of tracked.values()) safely(item.dispose);
    tracked.clear();
}

export function refreshWindows() {
    if (!enabled) return;
    // Rebind options on the same live window without closing its fullscreen
    // session, dropping its React root or scheduling automatic tiling.
    for (const [key, entry] of [...tracked]) {
        if (liveDocument(entry.w) !== entry.doc || getWindow(entry.tile) !== entry.w) continue;
        safely(() => entry.dispose(true));
        tracked.delete(key);
        safely(() => watchWindow(entry.tile, entry.w));
    }
    invalidate();
    scheduleSync();
}

// Discord may deliver an open after Return. Ignore expired cancellations
// and clear them immediately on an explicit reopen or a change of call.
export const cancelledOpens = new Map<string, { tile: Tile; until: number; }>();
export function cancelOpening(tile: Tile) {
    if (pending.has(tile.key) && !getWindow(tile))
        cancelledOpens.set(tile.key, { tile, until: Date.now() + 5000 });
    undoPending(tile);
}
function closeLateWindows() {
    if (!cancelledOpens.size) return;
    const channel = voiceChannel();
    for (const [key, { tile, until }] of cancelledOpens) {
        if (channel !== tile.channelId || Date.now() >= until) { cancelledOpens.delete(key); continue; }
        if (!getWindow(tile)) continue;
        cancelledOpens.delete(key);
        dispatch("POPOUT_WINDOW_CLOSE", { key });
    }
}
export function undoPending(tile: Tile) {
    planned.delete(tile.key);
    if (!pending.delete(tile.key) || getWindow(tile)) return;
    if (poppedOut(tile))
        dispatch("CHANNEL_RTC_RETURN_PARTICIPANT", participant(tile));
}

export function open(tile: Tile, pin: boolean, opened?: (tile: Tile, w: Window) => void) {
    if (detached(tile) || health().length) return;
    cancelledOpens.delete(tile.key);
    const plannedPin = planned.get(tile.key)?.pin;
    pending.set(tile.key, tile);
    const failed = () => {
        if (pending.get(tile.key) !== tile) return;
        undoPending(tile);
        notify("A window did not open. Try the stream's built-in popout.");
    };
    function verify(attempt: number) {
        if (pending.get(tile.key) !== tile) return;
        if (!watched().some(t => t.key === tile.key)) { undoPending(tile); return; }
        const w = getWindow(tile);
        if (w) {
            pending.delete(tile.key);
            scheduleSync();
            opened?.(tile, w);
            const hasDefault = profile.options.profiles && profile.friends.some(s => s.owner === slotOwner(tile));
            const useDefault = profile.options.pinNew && !planned.has(tile.key) && !pinned.has(tile.key) && !hasDefault;
            if (plannedPin == null && (pin || useDefault)) setPin(tile, true);
            queueTile();
        } else if (attempt < 30) later(() => verify(attempt + 1), 150);
        else failed();
    }
    try {
        dispatch("CHANNEL_RTC_POPOUT_PARTICIPANT", participant(tile));
        dispatch("CALL_TILE_POPOUT_WINDOW_OPEN", participant(tile));
        const w = opened && getWindow(tile);
        if (w) firstBounds.set(w, bounds(w));
        later(() => verify(0), 150);
    } catch (error) {
        undoPending(tile);
        throw error;
    }
}

function placeTile(w: Window, cell: Area, screen: Area) {
    const before = bounds(w);
    if (!place(w, cell)) return false;
    // resizeTo and moveTo can commit independently. Wait for a stable
    // measurement, then compensate once. Never chase a subsequent drag.
    let last = bounds(w);
    function check(remaining: number) {
        if (placements.get(w) !== cell || !movable(w) || !sameArea(screen, workArea(w.screen))) return;
        const actual = bounds(w);
        if (sameArea(cell, actual)) return;
        const unchangedSize = actual.width === before.width && actual.height === before.height;
        const unchangedOrigin = actual.left === before.left && actual.top === before.top;
        if ((unchangedSize && (actual.width !== cell.width || actual.height !== cell.height))
            || (unchangedOrigin && (actual.left !== cell.left || actual.top !== cell.top))
            || !sameArea(last, actual)) {
            if (last.left === cell.left && last.top === cell.top && (actual.left !== cell.left || actual.top !== cell.top)) return;
            if (last.width === cell.width && last.height === cell.height && (actual.width !== cell.width || actual.height !== cell.height)) return;
            last = actual;
            if (remaining) later(() => check(remaining - 1), 150);
            return;
        }
        const dx = cell.left - actual.left, dy = cell.top - actual.top;
        const dw = cell.width - actual.width, dh = cell.height - actual.height;
        if (Math.abs(dx) > 24 || Math.abs(dy) > 48 || Math.abs(dw) > 32 || Math.abs(dh) > 64) return;
        place(w, { left: cell.left + dx, top: cell.top + dy, width: cell.width + dw, height: cell.height + dh });
    }
    later(() => check(6), 200);
    return true;
}

export function tileWindows(tiles: Tile[], quiet = false) {
    const groups = new Map<string, { area: Area; windows: Window[]; }>();
    for (const tile of tiles) {
        const w = getWindow(tile);
        if (!w || !movable(w)) continue;
        const area = workArea(w.screen);
        const id = [area.left, area.top, area.width, area.height].join(",");
        if (!groups.has(id)) groups.set(id, { area, windows: [] });
        groups.get(id)!.windows.push(w);
    }
    let moved = 0;
    for (const { area, windows } of groups.values()) {
        if (windows.length < 2) continue;
        const cells = grid(area, windows.length);
        cells.forEach((cell, i) => {
            if (placeTile(windows[i], cell, area)) moved++;
        });
    }
    if (!moved && !quiet) notify("Open at least two non-fullscreen stream windows on one monitor.");
}

// Only a fresh batch gets an initial grid. Existing windows, personal
// defaults, restored positions and explicit layout actions take precedence.
export function initialGrid(tiles: Tile[]) {
    const session = generation;
    const opened = new Map<Tile, Window>();
    function arrange(remaining: number) {
        if (session !== generation || settings.store.autoTile || settings.store.remember || focusView) return;
        if (profile.options.profiles && tiles.some(t => profile.friends.some(s => s.owner === slotOwner(t)))) return;
        for (const [tile, w] of opened) {
            if (getWindow(tile) !== w || placements.has(w)) return;
            const original = firstBounds.get(w);
            if (original && !sameArea(original, bounds(w))) return;
        }
        if (tiles.some(t => tracked.get(t.key)?.w !== opened.get(t))) {
            if (remaining) later(() => arrange(remaining - 1), 200);
            return;
        }
        tileWindows(tiles, true);
    }
    return (tile: Tile, w: Window) => {
        if (!firstBounds.has(w)) firstBounds.set(w, bounds(w));
        opened.set(tile, w);
        if (opened.size === tiles.length) later(() => arrange(20), 500);
    };
}
export function queueTile() {
    if (!settings.store.autoTile || focusView) return;
    cancelTiling();
    layoutTimer = later(() => {
        layoutTimer = undefined;
        if (settings.store.autoTile && !focusView) tileWindows(watched(), true);
    }, 500);
}

export function cancelTiling() {
    if (layoutTimer == null) return;
    window.clearTimeout(layoutTimer);
    timers.delete(layoutTimer);
    layoutTimer = undefined;
}
export function resetWindows() {
    releaseWindows();
    waitingForMount = false;
    cancelTiling();
    for (const tile of pending.values()) safely(() => undoPending(tile));
    pending.clear();
    cancelledOpens.clear();
}
