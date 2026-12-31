// SPDX-License-Identifier: GPL-3.0-or-later

import * as DataStore from "@api/DataStore";

import { health, trace } from "./diagnostics";
import { activeDisplayList, awaitingFirstMeasurement, currentDisplay, delayedWindows, displaced, domOwned, expanded, focusView, fullScreen, isPinned, monitors, movable, moves, moveToDisplay, pendingSizes, place, placements, placeTile, positions, putSlot, restoreWindow, scanDesktop, setPin } from "./displays";
import { attachBorderless, fullscreen, releaseFullscreen } from "./fullscreen";
import { type Area, focusAreas, grid, sameArea, type Slot, slotOwner, templateSplit, type Tile, valid } from "./layout";
import { account, currentAccount, generation, profile, ready, settings } from "./profiles";
import { cancelLater, enabled, failures, feedback, invalidate, later, managerKey, notify, resetPulse, safely, scheduleSync } from "./runtime";
import { voiceChannel, watched } from "./video";
import { bounds, desktop, detached, dispatch, firstBounds, getWindow, initialized, type LayoutRequest, liveDocument, nativeWindows, type Opening, participant, pending, pinned, planned, poppedOut, rendererBounds, returning, stalePopouts, storedWindow, titleVisible, tracked, windowArea, workArea } from "./windowState";

let layoutTimer: number | undefined;
let tilingSerial = 0;
const openingPoll = 150, openingTimeout = 5000;
// An arrived window can still need a full mount interval after a lookup fault.
const lookupTimeout = openingTimeout * 2;

// Every window shares one timer, including position history.
export const historySaves = new Set<() => void>();
// The opening poll can finish before the document mounts.
type DisplayOpening = { opening: Opening; rejected?: boolean; restore?: () => void; };
const displayOpenings = new Map<string, DisplayOpening>();

// A new Electron popout can briefly report (0, 0) or its opener's bounds.
// Accept the transition to the OS-centered frame, never an arbitrary drag.
function provisional(area: Area) {
    return (area.left === 0 && area.top === 0) || sameArea(area, rendererBounds(window));
}

function unchangedOpening(w: Window, before: Area, moveOnly = false) {
    const now = rendererBounds(w);
    // An explicit display choice preserves the current size. A grid or
    // history restore would overwrite a resize, so allow only frame rounding.
    if (before.left === now.left && before.top === now.top)
        return moveOnly || (Math.abs(before.width - now.width) <= 2 && Math.abs(before.height - now.height) <= 2);
    if (!provisional(before)) return false;
    const screen = windowArea(w), frame = bounds(w);
    const centered = (height: number) => Math.abs(2 * (frame.top - screen.top) + height - screen.height) <= 1;
    return Math.abs(2 * (frame.left - screen.left) + frame.width - screen.width) <= 1
        && (centered(frame.height) || centered(w.innerHeight));
}

// Chromium can publish its real frame after the first native snapshot.
// Pair it with a fresh sample before deriving the invisible resize margins.
function refreshingFrame(w: Window, openingOnly = false) {
    const state = nativeWindows.get(w);
    if (!state?.supportsStreamWindowSplit || !state.area) return false;
    // An established window may be mid-resize when Apply captures Undo.
    // Only delay an explicit layout for a provisional opening measurement.
    if (openingOnly && !provisional(state.observed)) return false;
    const now = rendererBounds(w);
    const placeholder = provisional(now) && !sameArea(now, state.area);
    if (!placeholder && sameArea(now, state.observed)) return false;
    void scanDesktop(true);
    return true;
}

function watchWindow(tile: Tile, w: Window) {
    const doc = w.document;
    if (!firstBounds.has(w)) firstBounds.set(w, rendererBounds(w));
    const removeBorderless = settings.store.borderless ? attachBorderless(w) : undefined;
    const db = "StreamWindows:v1:" + account;
    const custom = planned.get(tile.key);
    const directed = !custom && displayOpenings.get(tile.key);
    const first = !initialized.has(w);
    let alive = true, historyReady = false;
    if (ready) initialized.add(w);
    const friend = profile.options.profiles ? profile.friends.find(x => x.owner === slotOwner(tile)) : undefined;
    if (custom || (first && friend)) {
        planned.delete(tile.key);
        const slot = custom?.slot ?? friend!;
        const apply = (position = !directed) => {
            // Explicit pinning may arrive before or after the popout document mounts.
            const target = !custom && pinned.has(tile.key) ? { ...slot, pin: pinned.get(tile.key)! } : slot;
            putSlot(tile, target, position && !settings.store.autoTile, custom?.request);
        };
        if (directed) directed.restore = () => { if (alive) apply(true); };
        if ((custom?.waiting && custom.waiting !== w) || (custom?.mounted && custom.mounted !== doc))
            custom.request?.complete(false);
        else if (custom?.request && desktop()?.split) {
            // A second popout can supersede the scan started for this one.
            // Wait for the current scan, including both sets of margins.
            const cancel = () => custom.request?.complete(false);
            afterFirstMeasurement([tile], () => alive && doc.getElementById("app-mount") ? apply() : cancel(), cancel);
        } else apply();
    }
    const remember = settings.store.remember && !settings.store.autoTile && !friend;
    let last = bounds(w), candidate: Area | undefined, written = false;
    type Layout = Record<string, Area>;
    const save = (force = false) => {
        if (!remember || !historyReady || displayOpenings.has(tile.key) || w.closed || settings.store.autoTile || !movable(w)
            || displaced.has(w) || delayedWindows.has(w) || focusView?.originals.has(w)) return;
        const area = bounds(w);
        if (!valid(area) || area.left <= -30000 || area.top <= -30000) return;
        if ((!force || written) && sameArea(area, last)) {
            candidate = undefined;
            return;
        }
        // Save the first move immediately. During a continuous drag, skip
        // intermediate rectangles and flush on the first stable poll or close.
        if (!force && candidate && !sameArea(candidate, area)) {
            candidate = area;
            return;
        }
        candidate = candidate ? undefined : area;
        written = true;
        last = area;
        DataStore.update<Layout>(db, old => {
            const entries = Object.entries(old ?? {}).filter(([k]) => k !== tile.key).slice(-49);
            return { ...Object.fromEntries(entries), [tile.key]: area };
        }).catch(e => { written = false; console.error("[StreamWindows] Save failed", e); });
    };
    const closing = () => save(true);
    if (remember) {
        const original = rendererBounds(w);
        const canRestore = () => alive && !tracked.get(tile.key)?.historyCancelled && !settings.store.autoTile;
        const restore = (layout?: Layout) => {
            if (!canRestore() || w.closed || fullScreen(w)) return;
            if (custom || !first || focusView?.originals.has(w)) return;
            const area = layout?.[tile.key];
            if (!valid(area) || !unchangedOpening(w, original) || displaced.has(w) || placements.has(w) || moves.has(w)) return;
            // A saved template is a painted rectangle. Restoring it through
            // resizeTo/moveTo would add Chromium's invisible margins twice.
            const api = desktop();
            const screen = api?.split && monitors().find(s => templateSplit(s, area, !!api.dockCamera));
            if (screen) {
                afterFirstMeasurement([tile], ready => {
                    const destination = currentDisplay(screen);
                    if (canRestore() && ready.length && destination && !focusView && !displaced.has(w))
                        placeTile(w, area, destination);
                }, undefined, "history");
                return;
            }
            if (activeDisplayList() && !titleVisible(area, monitors()))
                moveToDisplay(w, workArea(window.screen));
            else place(w, area);
        };
        DataStore.get<Layout>(db).then(layout => {
            // The history read and a rejected destination can finish in either order.
            if (directed && !directed.rejected) directed.restore = () => restore(layout);
            else restore(layout);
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
    const visibility = () => { void scanDesktop(true); };
    if (desktop()) {
        w.addEventListener("keydown", exitNative, true);
        doc.addEventListener("visibilitychange", visibility);
    }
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
            doc.removeEventListener("visibilitychange", visibility);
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

// Participant, window and React mount events arrive independently. Keep
// return ownership separate from the lifetime of overlays and listeners.
type WindowIdentity = { tile: Tile; w: Window; doc: Document; };
export const unmountedWindows = new Map<string, WindowIdentity>();

// A window can arrive before Discord mounts its video. Bind Apply to the
// first window we see, even if the store and the opening poll disagree.
export function waitForMount(tile: Tile, w: Window, slot: Slot, request: LayoutRequest) {
    const plan = { slot, request, waiting: w };
    planned.set(tile.key, plan);
    later(() => {
        if (planned.get(tile.key) !== plan) return;
        planned.delete(tile.key);
        request.complete(false);
    }, failures.has("getWindow") ? lookupTimeout : openingTimeout);
}

function recordArrival(tile: Tile, w: Window, doc: Document) {
    unmountedWindows.set(tile.key, { tile, w, doc });
    const plan = planned.get(tile.key);
    if (plan?.request && !plan.waiting && !plan.mounted)
        waitForMount(tile, w, plan.slot, plan.request);
}

function originalWindow({ tile, w, doc }: WindowIdentity, channel: string | undefined) {
    return tile.channelId === channel && getWindow(tile) === w && liveDocument(w) === doc;
}

export function returnTargets(tiles: Tile[]) {
    if (!account || currentAccount() !== account) return [];
    const channel = voiceChannel();
    const targets = new Map(tiles.map(t => [t.key, t]));
    for (const { tile } of pending.values()) if (tile.channelId === channel) targets.set(tile.key, tile);
    for (const entry of [...tracked.values(), ...unmountedWindows.values()]) {
        if (!targets.has(entry.tile.key) && originalWindow(entry, channel)) targets.set(entry.tile.key, entry.tile);
    }
    return [...targets.values()];
}

// Discord sometimes leaves the RTC popout flag set after an external
// close. Never return a pending opening, a replacement or a different call.
export const closedShares = new Map<string, WindowIdentity & { after: number; missingUntil?: number; watchEnded?: boolean; }>();
let rewatched = new WeakMap<Document, number>();

export function onStreamWatch(streamKey: string) {
    // The old popout can disappear either side of STREAM_WATCH. Protect
    // just its document during the handoff, never a replacement window.
    const until = Date.now() + openingTimeout;
    for (const { tile, doc } of [...tracked.values(), ...unmountedWindows.values(), ...closedShares.values()]) {
        if (tile.camera || tile.participantId !== streamKey) continue;
        rewatched.set(doc, until);
        const closing = closedShares.get(tile.key);
        if (closing) closing.watchEnded = true;
    }
}

export function previousWatchClosing(key: string) {
    const entry = tracked.get(key) ?? unmountedWindows.get(key);
    return closedShares.get(key)?.watchEnded || (entry && (rewatched.get(entry.doc) ?? 0) > Date.now());
}

function recoverClosedShares(windows: Map<string, Window | undefined>, channel: string | undefined) {
    const now = Date.now();
    for (const [key, tile] of stalePopouts) {
        if (tile.channelId !== channel || pending.has(key) || windows.get(key) || !poppedOut(tile))
            stalePopouts.delete(key);
    }
    for (const [key, entry] of closedShares) {
        const { tile, w, after } = entry;
        const current = storedWindow(tile);
        if (tile.channelId !== channel || currentAccount() !== account || pending.has(key) ||
            (current && current !== w) || windows.get(key) || !poppedOut(tile)) {
            closedShares.delete(key);
            continue;
        }
        // Allow a short gap in stream data, but never return an unwatched share.
        if (!windows.has(key)) {
            entry.missingUntil ??= now + openingTimeout;
            if (now < entry.missingUntil) continue;
            entry.watchEnded = true;
        } else entry.missingUntil = undefined;
        // The store can drop a live window well before its actual close.
        // Use the normal status pulse to recheck after the opening grace period.
        if (!w.closed || (!entry.watchEnded && now < after)) continue;
        closedShares.delete(key);
        // A long gap can end before the old window closes. Allow a manual
        // reopen without dispatching Return on a potentially new connection.
        if (entry.watchEnded) stalePopouts.set(key, tile);
        else dispatch("CHANNEL_RTC_RETURN_PARTICIPANT", participant(tile));
        scheduleSync();
    }
}

export function trackWindows(tiles: Tile[]) {
    if (!enabled || !account) return;
    let changed = false;
    closeLateWindows();
    const windows = new Map(tiles.map(t => [t.key, getWindow(t)] as const));
    const channel = voiceChannel();
    for (const [key, entry] of unmountedWindows) {
        if (!originalWindow(entry, channel)) {
            unmountedWindows.delete(key);
            changed = true;
        }
    }
    for (const [key, entry] of tracked) {
        if (windows.get(key) === entry.w && entry.doc === liveDocument(entry.w)) continue;
        if (!entry.tile.camera && !windows.get(key) && poppedOut(entry.tile) && !pending.has(key)) {
            const { tile, w, doc } = entry;
            const now = Date.now();
            closedShares.set(key, { tile, w, doc, after: now + openingTimeout, watchEnded: (rewatched.get(doc) ?? 0) > now });
        }
        if (!windows.has(key) && originalWindow(entry, channel))
            unmountedWindows.set(key, { tile: entry.tile, w: entry.w, doc: entry.doc });
        changed = true;
        untrack(key);
    }
    recoverClosedShares(windows, channel);
    for (const t of tiles) {
        const w = windows.get(t.key);
        if (!w || tracked.has(t.key)) continue;
        const doc = liveDocument(w);
        if (!doc) continue;
        // The previous window can still be closing under this same key.
        const opening = pending.get(t.key);
        if (opening) opening.arrival ??= { w, doc };
        if (!doc.getElementById("app-mount")) {
            recordArrival(t, w, doc);
            continue;
        }
        unmountedWindows.delete(t.key);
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
    displayOpenings.clear();
    rewatched = new WeakMap();
    closedShares.clear();
    stalePopouts.clear();
    unmountedWindows.clear();
    for (const item of tracked.values()) {
        positions.delete(item.w);
        safely(item.dispose);
    }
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
    // Applying a layout turns off Auto-tile and replaces the tracked entries.
    // A first scan tied to the old entries can no longer supply their margins.
    if (awaitingFirstMeasurement()) void scanDesktop(true);
    invalidate();
    scheduleSync();
}

// Store changes can precede reconciliation by 120 ms. Capture arrival now,
// but never dispatch a close from inside Discord's store notification.
type Cancellation = {
    tile: Tile;
    until: number;
    returned: boolean;
    arrival?: { w: Window; doc: Document; };
};
export const cancelledOpens = new Map<string, Cancellation>();
export function cancelOpening(tile: Tile) {
    planned.get(tile.key)?.request?.complete(false);
    const request = pending.get(tile.key);
    const cancel = request && !getWindow(tile);
    if (cancel) request.cancelled = true;
    undoPending(tile);
    if (cancel && tile.channelId === voiceChannel() && currentAccount() === account) {
        // Allow a full return grace period even after a long Discord queue.
        const until = Math.max(Date.now(), request.deadline ?? 0) + openingTimeout;
        cancelledOpens.set(tile.key, { tile, until, returned: !poppedOut(tile) });
        scheduleSync();
    }
}

function observeCancellations() {
    if (!cancelledOpens.size) return;
    const channel = voiceChannel(), now = Date.now();
    for (const [key, item] of cancelledOpens) {
        const { tile, until, arrival } = item;
        // A fresh popout following a confirmed return belongs to the user.
        const outside = poppedOut(tile);
        if (account !== currentAccount() || channel !== tile.channelId || (!arrival && now > until)
            || (item.returned && outside)) {
            cancelledOpens.delete(key);
            continue;
        }
        if (!outside) item.returned = true;
        const w = getWindow(tile);
        if (w && !arrival) item.arrival = { w, doc: liveDocument(w)! };
    }
}
export function onWindowChange() {
    observeCancellations();
    scheduleSync();
}
export function onPopoutRequest(channelId: string, participantId: string) {
    const key = "DISCORD_CALL_TILE_POPOUT_" + channelId + "_" + participantId;
    const request = pending.get(key);
    if (request) request.deadline = Date.now() + openingTimeout;
    const previous = tracked.get(key) ?? unmountedWindows.get(key) ?? closedShares.get(key);
    if (previous) rewatched.delete(previous.doc);
    closedShares.delete(key);
    stalePopouts.delete(key);
    cancelledOpens.delete(key);
}
function closeLateWindows() {
    observeCancellations();
    for (const [key, { tile, arrival }] of cancelledOpens) {
        if (!arrival) continue;
        cancelledOpens.delete(key);
        if (getWindow(tile) === arrival.w && liveDocument(arrival.w) === arrival.doc)
            dispatch("POPOUT_WINDOW_CLOSE", { key });
    }
}
export function undoPending(tile: Tile) {
    planned.delete(tile.key);
    if (!pending.delete(tile.key) || getWindow(tile)) return;
    if (poppedOut(tile))
        dispatch("CHANNEL_RTC_RETURN_PARTICIPANT", participant(tile));
}

export function applyToWindow(tile: Tile, w: Window, slot: Slot, request: LayoutRequest) {
    if (!movable(w)) return request.complete(false);
    const doc = liveDocument(w);
    initialized.add(w);
    afterFirstMeasurement([tile], () => {
        if (doc !== liveDocument(w) || !doc?.getElementById("app-mount")) return request.complete(false);
        putSlot(tile, slot, true, request);
    }, () => request.complete(false));
}

// One command shares a timer and a fresh call snapshot. A later open gets
// its own deadline, even if it replaces a cancelled request for the same key.
export function createOpener(pin = false, opened?: (tile: Tile, w: Window) => void) {
    let waiting: Set<Opening>;
    return function open(tile: Tile, slot?: Slot, request?: LayoutRequest) {
        // Apply can update an existing opening even if another lookup failed.
        // Only a new popout needs to dispatch actions to Discord.
        const existing = pending.get(tile.key);
        if (!existing && (detached(tile) || health().length)) return request?.complete(false);
        if (slot) {
            const arrival = existing?.arrival;
            if (arrival && request && tracked.get(tile.key)?.doc !== arrival.doc)
                waitForMount(tile, arrival.w, slot, request);
            else planned.set(tile.key, { slot, request, mounted: arrival?.doc });
        }
        if (existing) return;
        cancelledOpens.delete(tile.key);
        stalePopouts.delete(tile.key);
        const opening = { tile, hasPlan: !!slot };
        pending.set(tile.key, opening);
        try {
            dispatch("CHANNEL_RTC_POPOUT_PARTICIPANT", participant(tile));
            dispatch("CALL_TILE_POPOUT_WINDOW_OPEN", participant(tile));
            const w = opened && getWindow(tile);
            if (w) firstBounds.set(w, rendererBounds(w));
            waiting ??= new Set();
            waiting.add(opening);
            if (waiting.size === 1) later(() => verify(openingPoll), openingPoll);
        } catch (error) {
            cancelOpening(tile);
            throw error;
        }
    };
    function verify(elapsed: number) {
        // An opening poll can beat the account refresh. Give it time to
        // clear old requests, or resume if the store was briefly unavailable.
        if (currentAccount() !== account) {
            scheduleSync();
            later(() => verify(elapsed), openingPoll);
            return;
        }
        let live: Set<string> | undefined;
        for (const opening of waiting) {
            const { tile } = opening;
            const { key } = tile;
            if (pending.get(key) !== opening) {
                waiting.delete(opening);
                continue;
            }
            live ??= new Set(watched().map(t => t.key));
            const w = getWindow(tile);
            const gone = !live.has(key);
            // During a lookup fault watched() is empty even for a live video.
            // Bind a late arrival to this Apply, but let watchWindow wait
            // for its mount. A missing window keeps its original deadline.
            const interrupted = gone && failures.has("getWindow");
            if (interrupted && displayOpenings.get(key)?.opening === opening) {
                if (w) opening.arrival ??= { w, doc: liveDocument(w)! };
                if (elapsed < (w ? lookupTimeout : openingTimeout)) continue;
                displayOpenings.delete(key);
                feedback("Could not move the popout. Check again and choose a display.");
            }
            const paused = interrupted ? planned.get(key) : undefined;
            if (paused?.request?.current() && elapsed < (w ? lookupTimeout : openingTimeout)) {
                if (w && !paused.waiting && !paused.mounted) waitForMount(tile, w, paused.slot, paused.request);
                continue;
            }
            if (!w && !gone && elapsed < openingTimeout) continue;
            waiting.delete(opening);
            safely(() => {
                if (w && !tracked.has(key) && tile.channelId === voiceChannel())
                    recordArrival(tile, w, liveDocument(w)!);
                if (gone || !w) {
                    cancelOpening(tile);
                    if (gone) scheduleSync();
                    else notify("A window did not open. Try the stream's built-in popout.");
                    return;
                }
                pending.delete(key);
                scheduleSync();
                opened?.(tile, w);
                // A failed lookup can queue Apply after watchWindow already
                // ran. Consume that slot only on the same live document.
                const plan = planned.get(key);
                if (plan?.mounted && plan.request) {
                    planned.delete(key);
                    if (liveDocument(w) === plan.mounted)
                        applyToWindow(tile, w, plan.slot, plan.request);
                    else plan.request.complete(false);
                }
                if (!opening.hasPlan) {
                    const pinNew = profile.options.pinNew && !pinned.has(key) &&
                        !(profile.options.profiles && profile.friends.some(s => s.owner === slotOwner(tile)));
                    if (pin || pinNew) setPin(tile, true);
                }
                queueTile();
            });
        }
        if (waiting.size) {
            const deadline = elapsed < openingTimeout ? openingTimeout : lookupTimeout;
            const delay = Math.min(openingPoll, deadline - elapsed);
            later(() => verify(elapsed + delay), delay);
        }
    }
}

function windowGroups(open: (Window | undefined)[]) {
    const groups = new Map<string, { area: Area; windows: Window[]; }>();
    for (const w of open) {
        if (!w || !movable(w)) continue;
        const area = windowArea(w);
        const id = [area.left, area.top, area.width, area.height].join(",");
        if (!groups.has(id)) groups.set(id, { area, windows: [] });
        groups.get(id)!.windows.push(w);
    }
    return groups.values();
}

function tileCells(area: Area, count: number) {
    if (count < 2) return [];
    const cells = grid(area, count);
    return cells.every(valid) ? cells : [];
}

// One synchronous read for the cards and group actions. Commands still
// look up the live window again when the user acts.
export function windowActions(tiles: Tile[]) {
    const outside = new Set<Tile>();
    let count = 0;
    const windows = tiles.map(tile => {
        const w = getWindow(tile);
        if (w) count++;
        if (detached(tile, w ?? null)) outside.add(tile);
        return w;
    });
    // A pending or temporarily missing video can still belong to this call.
    const canReturn = count ? !!account && currentAccount() === account : returnTargets([]).length > 0;
    let canTile = false;
    let movableCount = 0;
    const focusable = new Set<Window>();
    for (const { area, windows: group } of windowGroups(windows)) {
        movableCount += group.length;
        if (tileCells(area, group.length).length) canTile = true;
        if (focusAreas(area, group.length).length) {
            for (const w of group) focusable.add(w);
        }
    }
    return { windows, count, outside, canOpen: outside.size < tiles.length, canReturn, canTile, movableCount, focusable };
}

export function tileWindows(tiles: Tile[], quiet = false) {
    let moved = 0;
    const byWindow = new Map(tiles.map(t => [getWindow(t), t]));
    for (const { area, windows } of windowGroups([...byWindow.keys()])) {
        tileCells(area, windows.length).forEach((cell, i) => {
            const w = windows[i];
            const tile = byWindow.get(w)!;
            const keepPin = isPinned(tile, w);
            if (placeTile(w, cell, area, undefined, { count: windows.length, index: i })) {
                moved++;
                if (keepPin) setPin(tile, true);
            }
        });
    }
    if (!moved && !quiet) notify("Open at least two non-fullscreen stream windows on one monitor.");
}

// A display choice owns only this opening. Keep default pins, but defer
// automatic placement until the popout has moved or the choice is cancelled.
export function openOnDisplay(tile: Tile, move: (w: Window, restore: () => void) => void) {
    createOpener()(tile);
    const opening = pending.get(tile.key);
    if (!opening) return;
    const choice: DisplayOpening = { opening };
    displayOpenings.set(tile.key, choice);
    function finish(ready?: Tile[]) {
        if (displayOpenings.get(tile.key) !== choice) return;
        displayOpenings.delete(tile.key);
        const entry = tracked.get(tile.key);
        if (entry && ready?.length && !moves.has(entry.w)) {
            move(entry.w, () => {
                choice.rejected = true;
                choice.restore?.();
            });
        }
        if (entry) queueTile();
    }
    afterFirstMeasurement([tile], finish, finish, "display");
}

// Discord can expose a popout before tracking starts. Guard each window
// from its arrival, so a late member can join but a drag cancels the grid.
export function afterFirstMeasurement(tiles: Tile[], arrange: (ready: Tile[], partial: boolean) => void,
    cancelled?: () => void, mode: "layout" | "display" | "history" = "layout") {
    const openingMove = mode === "display";
    const session = generation, serial = tilingSerial;
    const members = new Map(tiles.map(tile => [tile, pending.get(tile.key)]));
    const observed = new Map<Tile, { w: Window; unchanged: () => boolean; }>();
    let frameRetries = 3;
    // Allow the full opening timeout. Don't spend the first
    // measurement timeout while a member of the group is still opening.
    const openDeadline = Date.now() + (openingMove ? lookupTimeout : openingTimeout);
    function check(remaining: number) {
        // A newer layout replaces the previous layout as a group. Explicit
        // destinations and remembered positions belong to individual windows.
        if (!enabled || generation !== session || (mode === "layout" && serial !== tilingSerial)) return cancelled?.();
        let opening = false;
        const ready: Tile[] = [];
        for (const [tile, request] of members) {
            const current = observed.get(tile);
            // Drop only the returned window or cancelled opening. A late
            // arrival or a replacement must not inherit the old request.
            if ((current && returning.has(current.w)) || request?.cancelled) {
                members.delete(tile);
                observed.delete(tile);
                continue;
            }
            const w = getWindow(tile);
            if (openingMove && request) {
                if (request.arrival && w && (w !== request.arrival.w || liveDocument(w) !== request.arrival.doc)) return cancelled?.();
                if (pending.get(tile.key) === request && failures.has("getWindow") && Date.now() < openDeadline) {
                    opening = true;
                    continue;
                }
            }
            if (current && (current.w !== w || !current.unchanged())) return cancelled?.();
            if (!w) {
                if (pending.has(tile.key)) opening = true;
                continue;
            }
            if (!current) {
                const doc = liveDocument(w), before = rendererBounds(w);
                const placement = placements.get(w), move = moves.get(w);
                observed.set(tile, { w, unchanged: () => liveDocument(w) === doc
                    && (mode === "layout" && !provisional(before)
                        ? sameArea(before, rendererBounds(w)) : unchangedOpening(w, before, openingMove))
                    && placements.get(w) === placement && moves.get(w) === move });
            }
            const entry = tracked.get(tile.key);
            if ((!openingMove && !desktop()?.split) || (entry?.w === w && entry.doc === liveDocument(w))) ready.push(tile);
        }
        if (opening && Date.now() < openDeadline) later(() => check(remaining), 100);
        else if (remaining && (ready.length < observed.size || awaitingFirstMeasurement()
            || (frameRetries-- > 0 && ready.some(tile => refreshingFrame(observed.get(tile)!.w, mode === "layout")))))
            later(() => check(remaining - 1), 100);
        // Never move an unmounted document. A single-slot Apply must fail,
        // but a manual grid can still arrange the other ready windows.
        else if (!ready.length && cancelled) cancelled();
        else arrange(ready, ready.length < members.size);
    }
    check(40);
}

// A popout can mount before Electron reports its frame margins. Give the
// first scan time to settle, with a bounded fallback if the helper stalls.
function scheduleGrid(arrange: () => void, mounted = () => true) {
    cancelTiling();
    function check(remaining: number) {
        layoutTimer = undefined;
        const ready = mounted();
        if (remaining && (!ready || awaitingFirstMeasurement()))
            layoutTimer = later(() => check(remaining - 1), 200);
        else if (ready) arrange();
    }
    layoutTimer = later(() => check(20), 500);
}

// Only a fresh batch gets an initial grid. Existing windows, personal
// defaults, restored positions and explicit layout actions take precedence.
export function initialGrid(tiles: Tile[]) {
    const session = generation, serial = tilingSerial;
    const opened = new Map<Tile, Window>();
    let frameRetries = 3;
    function arrange() {
        if (session !== generation || settings.store.autoTile || settings.store.remember || focusView) return;
        if (profile.options.profiles && tiles.some(t => profile.friends.some(s => s.owner === slotOwner(t)))) return;
        for (const [tile, w] of opened) {
            if (getWindow(tile) !== w || placements.has(w)) return;
            // Opening size corrections alone are not a manual move.
            const original = firstBounds.get(w);
            if (original && !unchangedOpening(w, original)) return;
        }
        tileWindows(tiles, true);
    }
    return (tile: Tile, w: Window) => {
        if (!firstBounds.has(w)) firstBounds.set(w, rendererBounds(w));
        opened.set(tile, w);
        // Apply can cancel the batch before the last window even opens.
        if (opened.size === tiles.length && serial === tilingSerial && !settings.store.remember)
            scheduleGrid(arrange, () => tiles.every(t => tracked.get(t.key)?.w === opened.get(t))
                && (frameRetries-- <= 0 || ![...opened.values()].some(w => refreshingFrame(w))));
    };
}
export function queueTile() {
    if (!settings.store.autoTile || focusView) return;
    scheduleGrid(() => {
        if (settings.store.autoTile && !focusView) tileWindows(watched().filter(t => !displayOpenings.has(t.key)), true);
    });
}

export function cancelTiling(claimed?: Iterable<Tile>) {
    if (claimed) for (const tile of claimed) {
        displayOpenings.delete(tile.key);
        const entry = tracked.get(tile.key);
        if (entry) entry.historyCancelled = true;
    }
    tilingSerial++;
    cancelLater(layoutTimer);
    layoutTimer = undefined;
}
export function resetWindows() {
    releaseWindows();
    cancelTiling();
    for (const { tile } of pending.values()) safely(() => undoPending(tile));
    pending.clear();
    cancelledOpens.clear();
}
