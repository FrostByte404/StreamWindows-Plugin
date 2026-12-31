// SPDX-License-Identifier: GPL-3.0-or-later

import { trace } from "./diagnostics";
import { type Area, constrain, correctedSize, displayFor, focusAreas, type GridCell, maxGridCount, sameArea, scaleArea, type Slot, slotOwner, snapArea, templateSplit, type Tile, valid } from "./layout";
import { generation, profile, settings } from "./profiles";
import { clearStatus, enabled, feedback, invalidate, later, resetPulse, safely } from "./runtime";
import { watched } from "./video";
import { bar, bounds, desktop, getWindow, type LayoutRequest, liveDocument, nativeWindows, pinned, rendererBounds, requestPin, returning, storePin, titleVisible, tracked, windowArea, type WindowMeasurement, windowPlacement, workArea } from "./windowState";

const displayIds = new WeakMap<Area, number>();
const displayScales = new WeakMap<Area, number>();
export const nativeOwned = new WeakSet<Window>();
export const transitioning = new WeakSet<Window>();
export const domOwned = new WeakMap<Window, Element>();
export let desktopAreas: Area[] | undefined;
let scan = 0, nextScan = 0;
export function fullScreen(w: Window) {
    return !!liveDocument(w)?.fullscreenElement || !!nativeWindows.get(w)?.full;
}
export function activeDisplayList() {
    return !!desktopAreas || !!displays?.screens.length;
}
let scanning: { serial: number; session: number; snap: boolean; entries: typeof tracked; promise: Promise<boolean>; } | undefined;
export function awaitingFirstMeasurement() {
    return scanning?.serial === scan && scanning.session === generation && !!desktop()?.split &&
        [...scanning.entries.values()].some(({ w }) => !nativeWindows.has(w));
}
export function scanDesktop(force = false) {
    const snap = profile.options.snap && !settings.store.autoTile && !focusView;
    if (scanning && scanning.serial === scan && scanning.session === generation && scanning.snap === snap
        && scanning.entries.size === tracked.size && [...tracked].every(([key, entry]) => scanning!.entries.get(key) === entry))
        return scanning.promise;
    const api = desktop();
    if (!api || !enabled || (!force && Date.now() < nextScan)) return Promise.resolve(false);
    nextScan = Date.now() + 1000;
    const serial = ++scan, session = generation;
    const entries = new Map(tracked);
    const promise = readDesktop(api, serial, session, entries, snap).finally(() => {
        if (scanning?.serial === serial) scanning = undefined;
    });
    scanning = { serial, session, entries, snap, promise };
    return promise;
}
async function readDesktop(api: NonNullable<ReturnType<typeof desktop>>, serial: number, session: number, entries: typeof tracked, snap: boolean) {
    try {
        const cameras = snap ? [...entries.values()].filter(e => e.tile.camera).map(e => e.tile.key) : [];
        const result = await api.snapshot([...entries.keys()], cameras);
        if (serial !== scan || session !== generation || !enabled) return false;
        const areas = result.displays.filter(valid);
        if (!areas.length) throw Error("Empty desktop");
        const previous = desktopAreas;
        let changed = !previous || areas.length !== previous.length ||
            areas.some((a, i) => a.id !== displayIds.get(previous[i]) || a.scaleFactor !== displayScales.get(previous[i]) || !sameArea(a, previous[i]));
        if (changed) {
            desktopAreas = areas.map(({ id, scaleFactor, left, top, width, height }) => {
                const area = { left, top, width, height };
                displayIds.set(area, id);
                if (scaleFactor != null) displayScales.set(area, scaleFactor);
                return area;
            });
            displays = undefined;
        }
        const states = new Map(result.windows.map(state => [state.key, state]));
        for (const [key, entry] of entries) {
            const { w } = entry;
            if (tracked.get(key) !== entry || transitioning.has(w)) continue;
            const before = nativeWindows.get(w), after = states.get(key);
            if (before?.full !== after?.full || before?.pinned !== after?.pinned || before?.minimized !== after?.minimized ||
                before?.display !== after?.display || before?.overlay !== after?.overlay) changed = true;
            if (after) {
                const screen = desktopAreas?.find(a => displayIds.get(a) === after.display);
                const observed = rendererBounds(w);
                if (after.area && (!before?.area || !sameArea(before.area, after.area) || !sameArea(before.observed, observed)))
                    changed = true;
                nativeWindows.set(w, { ...after, screen, observed });
                // Seed once, even if the renderer missed a resize while the
                // camera was attached. Later scans must leave user resizes alone.
                if (after.detachedFrom && (!before?.detachedFrom || before.detachment !== after.detachment || !sameArea(before.detachedFrom, after.detachedFrom)))
                    positions.set(w, { last: after.detachedFrom });
            } else nativeWindows.delete(w);
            if (!after?.full || before?.id !== after.id) nativeOwned.delete(w);
            if (after?.full && expanded.has(w)) restoreWindow(w, false);
        }
        if (changed) updateDisplays(true);
        resetPulse();
        return true;
    } catch {
        if (serial === scan && session === generation && enabled) {
            desktopAreas = undefined;
            for (const { w } of entries.values()) {
                const state = nativeWindows.get(w);
                if (state) {
                    state.area = undefined;
                    state.minimized = undefined;
                }
            }
            trace("Desktop window access unavailable");
            invalidate();
        }
        return false;
    }
}
// Discord can publish a stale pin flag or drop the action entirely. Use one
// state for cards, portals and saved slots, keyed by the actual popout.
const pinRequests = new WeakMap<Window, { value: boolean; session: number; doc?: Document; }>();
function pendingPin(w: Window) {
    const request = pinRequests.get(w);
    if (request?.session === generation && request.doc === liveDocument(w)) return request.value;
}
// A camera pinned by the overlay should not cover other apps after a
// switch to Side by side. A manual pin or a saved layout takes ownership.
let overlayPins = new WeakSet<Window>();
export function independentPin(t: Tile) {
    const w = getWindow(t);
    return !(w && overlayPins.has(w)) && isPinned(t, w);
}
export function isPinned(t: Tile, w = getWindow(t)) {
    return (w && (pendingPin(w) ?? nativeWindows.get(w)?.pinned)) ?? storePin(t) ?? pinned.get(t.key) ?? false;
}
// Confirm Discord's own pins at the same Windows level. A pin on a
// temporarily raised camera also transfers ownership without a flag change.
export function onPinRequest(key: string, value: boolean) {
    const entry = tracked.get(key);
    if (!enabled || typeof value !== "boolean" || !entry || getWindow(entry.tile) !== entry.w || pendingPin(entry.w) === value) return;
    setPin(entry.tile, value, true);
}
export function setPin(t: Tile, value: boolean, fromDiscord = false) {
    const w = getWindow(t);
    if (!w) return;
    const request = { value, session: generation, doc: liveDocument(w) };
    const current = () => {
        if (pinRequests.get(w) !== request) return false;
        if (enabled && request.session === generation && getWindow(t) === w && liveDocument(w) === request.doc) return true;
        pinRequests.delete(w);
        return false;
    };
    const before = isPinned(t, w);
    overlayPins.delete(w);
    pinRequests.set(w, request);
    pinned.set(t.key, value);
    const sent = fromDiscord || requestPin(t, value);
    invalidate();
    // Allow Discord to finish first, including when the document is still
    // mounting. The helper confirms the level as well as the pin flag.
    const confirm = async () => {
        if (!current()) return;
        const api = desktop();
        if (api?.pin && !nativeWindows.has(w)) await scanDesktop(true);
        if (!current()) return;
        const target = nativeWindows.get(w);
        let actual: boolean | undefined;
        if (api?.pin && target?.key === t.key) {
            try { actual = await api.pin(t.key, target.id, value); }
            catch { trace("Could not verify the pin on this window"); }
            if (!current()) return;
            const latest = nativeWindows.get(w);
            if (latest?.id === target.id && typeof actual === "boolean") {
                invalidateScan();
                latest.pinned = actual;
            } else actual = latest?.pinned ?? storePin(t) ?? before;
        } else actual = storePin(t) ?? (sent ? value : before);
        pinRequests.delete(w);
        pinned.set(t.key, actual);
        if (actual !== value) feedback("Could not change the pin on this window.");
        invalidate();
    };
    later(() => void confirm(), 200);
}

async function desktopMove(w: Window, id: number, current: () => boolean) {
    const api = desktop();
    if (!api) return false;
    if (!nativeWindows.has(w)) await scanDesktop(true);
    const target = nativeWindows.get(w);
    if (!target || !current() || !movable(w)) return false;
    try { return await api.move(target.key, target.id, id); }
    catch { return false; }
}

type ExtendedWindow = Window & { getScreenDetails?(): Promise<{ screens: Screen[]; }>; };
let displays: { screens: Screen[]; } | undefined;
let fallbackDisplays: Area[] = [];
export function monitors(windows?: (Window | undefined)[]) {
    if (desktopAreas) return desktopAreas;
    const sources = displays?.screens.length ? displays.screens : [window.screen,
        ...(windows ?? watched().map(getWindow)).map(w => w?.screen).filter((s): s is Screen => !!s)];
    const areas = sources.map(workArea).filter(valid);
    const next = areas.filter((area, i) => areas.findIndex(other => sameArea(other, area)) === i);
    if (next.length !== fallbackDisplays.length || next.some((area, i) => !sameArea(area, fallbackDisplays[i])))
        fallbackDisplays = next;
    return fallbackDisplays;
}
// A topology refresh replaces every area object, including unchanged screens.
// Prefer the native ID to avoid sending video to replacement hardware.
export function currentDisplay(destination: Area) {
    const id = displayIds.get(destination);
    const matches = monitors().filter(s => sameArea(s, destination) && (id == null || displayIds.get(s) === id));
    return matches.length === 1 ? matches[0] : undefined;
}
function reportDisplays(desktop: boolean) {
    const count = monitors().length;
    feedback("Detected " + count + (desktop ? " desktop " : " ") + (count === 1 ? "display." : "displays."));
}
export async function detectDisplays() {
    const session = generation;
    if (desktop() && await scanDesktop(true)) return reportDisplays(true);
    if (!enabled || session !== generation) return;
    try {
        const details = await (window as ExtendedWindow).getScreenDetails?.();
        if (!enabled || session !== generation) return;
        if (details?.screens.length) {
            displays = details;
            updateDisplays(true);
            resetPulse();
            return reportDisplays(false);
        }
    } catch { /* A permission denial is normal in some Electron builds. */ }
    if (!enabled || session !== generation) return;
    displays = undefined;
    invalidate();
    feedback("Only screens currently in use are visible. Drag a popout to another screen or restart Discord after rebuilding.");
}
export function minimized(w: Window, doc = liveDocument(w)) {
    // Windows can report its offscreen placeholder before visibility changes.
    const state = nativeWindows.get(w);
    return !!doc && (w.screenX <= -30000 || w.screenY <= -30000 ||
        !!state?.area && (state.area.left <= -30000 || state.area.top <= -30000) ||
        (state?.minimized ?? doc.hidden));
}
export function movable(w: Window) {
    const doc = liveDocument(w);
    return !!doc && !fullScreen(w) && !transitioning.has(w) && !expanded.has(w) && !minimized(w, doc);
}
// A resize can be asynchronous. The OS may also add a frame or round the
// request to physical pixels, so the observed bounds need not equal a.
// A newer move, layout or return supersedes every pending native response
// and renderer retry, including repeated moves to the same display.
export const moves = new WeakMap<Window, object>();
export const placements = new WeakMap<Window, Area>();
export const pendingSizes = new WeakMap<Window, Area>();
function beginPlacement(w: Window, a: Area) {
    if (!movable(w) || !valid(a)) return false;
    displaced.delete(w);
    moves.delete(w);
    placements.set(w, a);
    pendingSizes.delete(w);
    return true;
}
export function place(w: Window, a: Area, destination?: Area) {
    if (!beginPlacement(w, a)) return false;
    const before = bounds(w);
    // moveTo can forward Chromium's outer size, including invisible margins,
    // even when Electron already has the requested width and height.
    if (before.width !== a.width || before.height !== a.height || w.outerWidth !== a.width || w.outerHeight !== a.height) {
        w.resizeTo(a.width, a.height);
        const after = bounds(w);
        if (after.width === before.width && after.height === before.height) pendingSizes.set(w, before);
        // A minimum size can prevent the clamp. Leave the window on its
        // original display until the Move check sees a size that fits.
        if (destination && (after.width > destination.width + 2 || after.height > destination.height + 2)) return true;
    }
    w.moveTo(a.left, a.top);
    positions.set(w, { last: bounds(w), settleUntil: Date.now() + 600 });
    return true;
}
function needsNativeFrame({ area, observed, supportsStreamWindowSplit }: WindowMeasurement) {
    return area && (supportsStreamWindowSplit || observed.width > area.width || observed.height > area.height);
}

// Only a resize frame has symmetric invisible margins. Undo an existing
// split's paint correction before comparing Chromium and Electron.
function resizeFrame({ area, observed, splitBorder = 0 }: WindowMeasurement) {
    if (!area) return false;
    const dx = area.left + splitBorder - observed.left;
    const extra = observed.width - area.width + 2 * splitBorder;
    return dx > 0 && dx <= 16 && Math.abs(extra - 2 * dx) <= 2;
}

// Only an in-memory Undo slot can carry the helper's single-use token.
// A portable preset or a slot rescaled for a different monitor never gets one.
const undoTokens = new WeakMap<Area, number>();
export function rememberForUndo(w: Window, slot: Slot) {
    const api = desktop(), state = nativeWindows.get(w);
    if (!state || !needsNativeFrame(state) || !api?.rememberBounds || !api.restoreBounds) return;
    const initial = rendererBounds(w);
    let measured: Area | undefined;
    const ready = api.rememberBounds(state.key, state.id).then(saved => {
        const screen = desktopAreas?.find(a => displayIds.get(a) === saved?.display);
        if (!saved || !screen || !valid(saved.area)) return false;
        measured = saved.raw ?? saved.area;
        slot.screen = screen;
        slot.area = { ...saved.area };
        undoTokens.set(slot.area, saved.token);
        return true;
    }, () => false);
    return {
        ready,
        unchanged() {
            // A resize completed before Apply can reach Chromium during the read.
            const now = rendererBounds(w);
            return sameArea(now, initial) || !!measured && sameArea(now, measured);
        }
    };
}

// A saved slot and a grid cell both describe outer bounds. Keep a fresh
// placement identity even when the same preset is applied twice in a row.
export function placeTile(w: Window, cell: Area, screen: Area, request?: LayoutRequest, gridCell?: GridCell) {
    const doc = liveDocument(w), session = generation;
    let before = bounds(w), target = { ...cell };
    // Between a move and its snapshot, Chromium supplies a fresh work-area
    // object. Recover the native grid destination only on an exact match.
    if (gridCell && !displayIds.has(screen)) {
        const previous = nativeWindows.get(w)?.screen;
        const matches = desktopAreas?.filter(a => sameArea(a, screen));
        if (matches?.length === 1) screen = matches[0];
        else if (previous && matches?.includes(previous)) screen = previous;
    }
    const id = displayIds.get(screen), origin = windowArea(w);
    const sourceScale = displayScales.get(origin) ?? w.devicePixelRatio;
    const crossing = !sameArea(screen, origin);
    let canCross = id != null && crossing;
    let arriving = crossing;
    let waitingForScale: Area | undefined;
    const scaleDeadline = Date.now() + 2000;
    let corrected = false;
    let confirmInset: (() => Promise<boolean>) | undefined;
    const finish = (ok: boolean) => request?.complete(ok);
    const current = () => enabled && generation === session && placements.get(w) === target &&
        liveDocument(w) === doc && !returning.has(w) && (!request || request.current());
    function send() {
        try { return place(w, target); }
        catch { return canCross && current(); } // A rejected renderer move can still use the display helper.
    }
    // resizeTo and moveTo can commit independently. Wait for a stable
    // measurement, then compensate once. Never chase a subsequent drag.
    let last = cell;
    const frameGrace = 5000, correctionPoll = 500;
    type Viewport = Pick<Area, "width" | "height">;
    // A late frame grows the outside without growing the content. Its
    // inset can also shrink the viewport by a few pixels.
    function frameGrew(actual: Area, client: Viewport = cell) {
        return actual.width >= cell.width && actual.height >= cell.height &&
            (actual.width > cell.width || actual.height > cell.height) &&
            w.innerWidth <= client.width && w.innerHeight <= client.height;
    }
    // Electron 44 can forward Chromium's invisible margins through moveTo,
    // growing the content as well as the window. Only compensate the exact
    // inset from the same native sample, including a work-area size clamp.
    function forwardedMargins(actual: Area) {
        const state = nativeWindows.get(w);
        if (!state?.area || !sameArea(state.area, actual)) return false;
        const dx = state.observed.width - actual.width, dy = state.observed.height - actual.height;
        return dx >= 0 && dy >= 0 && (actual.width > cell.width || actual.height > cell.height) &&
            actual.width === Math.min(cell.width + dx, screen.width) &&
            actual.height === Math.min(cell.height + dy, screen.height);
    }
    function sourceSized(actual: Area) {
        const scale = (displayScales.get(screen) ?? w.devicePixelRatio) / sourceScale;
        if (!Number.isFinite(scale) || scale === 1) return false;
        const width = Math.min(cell.width, origin.width), height = Math.min(cell.height, origin.height);
        if (actual.width === width && actual.height === height)
            return width !== cell.width || height !== cell.height;
        // Allow the same frame offsets as the correction below. An unrelated
        // corner drag can also shrink both dimensions at the same origin.
        const scaled = (x: number, y: number) => Math.abs(actual.width - x * scale) <= 32 && Math.abs(actual.height - y * scale) <= 64;
        return scale < 1 && actual.width < cell.width && actual.height < cell.height &&
            (scaled(width, height) || scaled(cell.width, cell.height));
    }
    function readPlacement(read: (actual?: Area) => void, retryScan = true) {
        if (!current()) return;
        const state = nativeWindows.get(w);
        if (!state?.area) return read(bounds(w));
        // A frameless renderer can report a perfect fit when the actual
        // window is inset. Verify the owned window before any correction.
        void scanDesktop(true).then(ok => {
            if (!current()) return;
            if (nativeWindows.get(w)?.id !== state.id) return read();
            // A pin reply can invalidate the in-flight desktop snapshot.
            if (!ok && retryScan && desktopAreas) return readPlacement(read, false);
            safely(() => read(ok ? bounds(w) : undefined));
        });
    }
    function check(remaining: number, viewport?: Viewport) {
        readPlacement(actual => actual ? measure(actual, remaining, viewport) : finish(false));
    }
    function measure(actual: Area, remaining: number, viewport?: Viewport) {
        if (!movable(w) || (id != null && !desktopAreas?.includes(screen))) return finish(false);
        const display = windowArea(w);
        if (fractionalUndo != null) {
            // Never feed a rounded native restore back through Chromium's
            // resizeTo/moveTo pair. It can add the invisible frame a second time.
            const measured = nativeWindows.get(w);
            if (measured?.id !== fractionalUndo || measured.area !== actual) return finish(false);
            if (!viewport && remaining && sameArea(before, actual) && !sameArea(cell, actual))
                return void later(() => check(remaining - 1), 150);
            if (measured.display !== id || !sameArea(screen, display)) return finish(false);
            if (!sameArea(cell, actual)) {
                // Match the helper's edge rounding on arrival only. Require
                // that exact measurement through settling and late checks.
                const dx = actual.left - cell.left, dy = actual.top - cell.top;
                if (viewport || Math.abs(dx) > 1 || Math.abs(dy) > 1 ||
                    Math.abs(dx + actual.width - cell.width) > 2 || Math.abs(dy + actual.height - cell.height) > 2)
                    return finish(false);
                // Follow-up camera attachment checks the same Undo-only slot.
                Object.assign(cell, actual);
            }
            arriving = false;
        }
        // Windows may clamp a renderer move to the current monitor *after*
        // moveTo returns. Only retry an ignored move or that exact clamp.
        const edge = constrain({ ...actual, left: cell.left, top: cell.top }, display);
        const clamped = actual.left === edge.left && actual.top === edge.top;
        if (!sameArea(screen, display)) {
            if (!canCross || id == null || !sameArea(display, origin) ||
                (!clamped && (actual.left !== last.left || actual.top !== last.top)))
                return finish(false);
            canCross = false;
            void desktopMove(w, id, () => current() && !!desktopAreas?.includes(screen)).then(moved => {
                if (!current()) return;
                if (!moved || !desktopAreas?.includes(screen) || !movable(w)) return finish(false);
                before = bounds(w);
                if (!send()) return finish(false);
                last = bounds(w);
                later(() => check(6), 200);
            });
            return;
        }

        canCross = false;
        // An occluded popout can report the main window's bounds until
        // splitting reveals it. Correct once using that popout's own frame,
        // and only if the first split is still exactly where we put it.
        if (confirmInset && state && sameArea(actual, cell)) {
            const measured = nativeWindows.get(w);
            if (measured?.id === state.id && !measured.splitBorder && resizeFrame(measured)) {
                const apply = confirmInset;
                confirmInset = undefined;
                commitNative(state.id, apply);
                return;
            }
        }
        // Windows can apply resizeTo at the source scale and clamp to the
        // source work area before moveTo lands. A DPI transition can also
        // shift the origin by a frame inset. Only accept that shift on first
        // arrival, with the size of a source clamp or scaled-down rectangle.
        if (arriving) {
            if (waitingForScale && !sameArea(waitingForScale, actual) && !sameArea(cell, actual)) return finish(false);
            if (Math.abs(actual.left - cell.left) <= 16 && Math.abs(actual.top - cell.top) <= 8 && sourceSized(actual)) {
                // Electron can report the destination before Chromium has
                // updated the work area that limits resizeTo.
                if (sameArea(workArea(w.screen), origin)) {
                    if (Date.now() >= scaleDeadline) return finish(false);
                    waitingForScale = actual;
                    return void later(() => check(remaining), 150);
                }
                arriving = false;
                before = actual;
                if (!send()) return finish(false);
                last = bounds(w);
                return void later(() => check(6), 200);
            }
            arriving = false;
        }
        // A move or another Apply can reuse the provisional bounds from a
        // previous resize. Verify them even if this send only moved the window.
        if (!viewport && (sameArea(target, actual) || sameArea(cell, actual))) {
            const client = { width: w.innerWidth, height: w.innerHeight };
            const settle = 1300;
            last = actual;
            positions.set(w, { last, settleUntil: Date.now() + settle });
            return void later(() => check(corrected ? frameGrace / correctionPoll : 0, client), settle);
        }
        if (sameArea(cell, actual)) {
            // Only Apply has a success message to revalidate. A throttled
            // renderer may add its frame after the quiet interval. Consume
            // the first change, leaving automatic tiling free of extra reads.
            const state = positions.get(w);
            if (request && state) {
                const expires = Date.now() + frameGrace;
                state.verify = function verify() {
                    const active = Date.now() <= expires && current() && movable(w);
                    const next = active && bounds(w);
                    if (next && sameArea(cell, next)) return;
                    state.verify = undefined;
                    if (!next) return;
                    // A resize can expose Chromium's invisible margins until the
                    // next snapshot. Compare origins in the same coordinate space.
                    readPlacement(rect => {
                        if (rect && sameArea(cell, rect)) {
                            state.verify = verify;
                            return;
                        }
                        if (rect && !movable(w)) return;
                        if (!rect || (rect.left === cell.left && rect.top === cell.top &&
                            (rect.width < cell.width || rect.height < cell.height))) {
                            request.recheck();
                            return finish(false);
                        }
                        if (corrected || !frameGrew(rect, viewport)) return;
                        request.recheck();
                        measure(rect, 0, viewport);
                    });
                };
            }
            return finish(true);
        }
        // A correction can be throttled just like the original resize.
        // Give its provisional content size the same grace period, without
        // resizing again or treating the smaller bounds as a successful fit.
        if (corrected && viewport && sameArea(target, actual)) {
            if (!remaining) return finish(false);
            return void later(() => check(remaining - 1, viewport), correctionPoll);
        }

        const frame = frameGrew(actual, viewport) || (!viewport && !corrected && clamped && forwardedMargins(actual));
        const unchangedSize = actual.width === before.width && actual.height === before.height;
        const unchangedOrigin = actual.left === before.left && actual.top === before.top;
        if ((unchangedSize && (actual.width !== cell.width || actual.height !== cell.height))
            || (unchangedOrigin && (actual.left !== cell.left || actual.top !== cell.top))
            || !sameArea(last, actual)) {
            if (last.left === cell.left && last.top === cell.top && (actual.left !== cell.left || actual.top !== cell.top)
                && !(frame && clamped)) return finish(false);
            if (last.width === cell.width && last.height === cell.height &&
                (actual.width !== cell.width || actual.height !== cell.height) && !frame) return finish(false);
            last = actual;
            if (remaining) return void later(() => check(remaining - 1), 150);
        }
        // Once the frame fits, a clamped right or bottom edge no longer
        // needs a positional offset as well.
        const dx = clamped && frame ? 0 : cell.left - actual.left;
        const dy = clamped && frame ? 0 : cell.top - actual.top;
        const dw = cell.width - actual.width, dh = cell.height - actual.height;
        if (corrected || Math.abs(dx) > 24 || Math.abs(dy) > 48 || Math.abs(dw) > 32 || Math.abs(dh) > 64)
            return finish(false);
        corrected = true;
        before = actual;
        target = { left: cell.left + dx, top: cell.top + dy, width: cell.width + dw, height: cell.height + dh };
        if (!send()) return finish(false);
        last = bounds(w);
        if (request) later(() => check(6), 200);
    }
    // A renderer move with invisible margins can cross the seam before
    // verification runs. Let Electron set the entire cell in one operation.
    const api = desktop(), state = nativeWindows.get(w);
    function commitNative(windowId: number, place: () => Promise<boolean>) {
        if (!beginPlacement(w, target)) {
            finish(false);
            return false;
        }
        positions.set(w, { last: before, settleUntil: Date.now() + 600 });
        void place().then(ok => {
            if (!current()) return;
            if (!ok || nativeWindows.get(w)?.id !== windowId) return finish(false);
            later(() => check(6), 200);
        }, () => { if (current()) finish(false); });
        return true;
    }
    const undo = undoTokens.get(cell), restore = api?.restoreBounds;
    const fractionalUndo = undo != null && restore && id != null && !Number.isInteger(displayScales.get(screen) ?? 1)
        ? state?.id : undefined;
    if (undo != null && restore && state && id != null)
        return commitNative(state.id, () => restore(state.key, state.id, id, undo));
    const split = api?.split;
    if (split && id != null && state?.area && needsNativeFrame(state)) {
        const shape = gridCell && gridCell.count <= maxGridCount ? gridCell : templateSplit(screen, cell, !!api.dockCamera);
        if (shape) {
            const inset = resizeFrame(state);
            if (!inset && state.supportsStreamWindowSplit)
                confirmInset = () => split(state.key, state.id, id, shape, true);
            return commitNative(state.id, () => split(state.key, state.id, id, shape, inset));
        }
    }
    if (!send()) {
        finish(false);
        return false;
    }
    last = bounds(w);
    later(() => check(6), 200);
    return true;
}

export function moveToDisplay(w: Window, screen: Area, interactive = false) {
    if (focusView?.originals.has(w)) endFocus();
    const doc = liveDocument(w);
    if (!doc) return;
    const session = generation, token = {};
    const current = () => moves.get(w) === token && enabled && session === generation && liveDocument(w) === doc && !returning.has(w);
    if (!interactive) return center();
    moves.set(w, token);
    placements.delete(w);
    pendingSizes.delete(w);
    const id = displayIds.get(screen);
    if (id != null && movable(w)) {
        const before = bounds(w);
        void desktopMove(w, id, current).then(moved => {
            if (!current()) return;
            if (moved) {
                const actual = bounds(w);
                placements.set(w, actual);
                positions.set(w, { last: actual, settleUntil: Date.now() + 600 });
                displaced.delete(w);
                pendingSizes.delete(w);
                return feedback("Moved stream to the selected display.");
            }
            if (!desktopAreas?.includes(screen)) return feedback("Displays changed. Choose the destination again.");
            // Only retry a missed move. Recentering a changed window can
            // overwrite a drag or accept an inflated size as the new target.
            if (moved === null || !sameArea(bounds(w), before)) return failed();
            center();
        });
        return;
    }
    try { w.focus?.(); } catch { /* The OS may decline focus. */ }
    if (movable(w)) center();
    else later(center, 200);

    function failed() {
        feedback("Could not move this popout. Use Find displays to check access or drag it to the display.");
    }

    function center() {
        if (interactive && !current()) return;
        if (!movable(w)) {
            if (interactive) feedback("Restore the popout and exit fullscreen before moving it.");
            return;
        }
        const before = bounds(w);
        const target = constrain({ ...before, left: screen.left + Math.round((screen.width - before.width) / 2),
            top: screen.top + Math.round((screen.height - before.height) / 2) }, screen);
        if (!interactive) { place(w, target); return; }
        try { if (!place(w, target, screen)) return feedback("Choose a valid display."); }
        catch { /* Verify the result and try a relative move below. */ }
        function check(retry: boolean) {
            if (!enabled || generation !== session || placements.get(w) !== target || liveDocument(w) !== doc || !movable(w)) return;
            const a = bounds(w);
            const resized = Math.abs(a.width - target.width) <= 2 && Math.abs(a.height - target.height) <= 2;
            if (resized && a.left >= screen.left - 1 && a.top >= screen.top - 1 &&
                a.left + a.width <= screen.left + screen.width + 2 && a.top + a.height <= screen.top + screen.height + 2 &&
                Math.abs(a.left - target.left) <= 24 && Math.abs(a.top - target.top) <= 48)
                return feedback("Moved stream to the selected display.");
            // resizeTo can succeed even when moveTo is ignored.
            if (retry && resized && a.left === before.left && a.top === before.top && typeof w.moveBy === "function") {
                try { w.moveBy(target.left - a.left, target.top - a.top); } catch { /* Check once more. */ }
                later(() => check(false), 450);
                return;
            }
            failed();
        }
        later(() => check(true), 450);
    }
}
export function snapshot(t: Tile, w = getWindow(t)): Slot | undefined {
    if (!w || !movable(w)) return;
    const { area, screen } = windowPlacement(w);
    if (valid(area)) return { owner: slotOwner(t), area, pin: isPinned(t, w), screen };
}
export function putSlot(t: Tile, slot: Slot, position = true, request?: LayoutRequest) {
    const w = getWindow(t);
    if (request && !request.current()) return;
    if (!w || !valid(slot.area)) return request?.complete(false);
    if (position && movable(w)) {
        request?.placed?.(t, w);
        if (valid(slot.screen)) positionOnDisplay(w, slot, monitors(), request);
        else placeTile(w, slot.area, windowArea(w), request);
    } else request?.complete(false);
    const automatic = request?.automaticPin?.(t);
    setPin(t, slot.pin);
    if (automatic) overlayPins.add(w);
}
// Keep temporary fallback positions separate from the preferred display.
type Placement = Pick<Slot, "screen" | "area">;
export const displaced = new WeakMap<Window, { original: Placement; fallback: Area; }>();
const recent = new WeakMap<Window, Placement & { topology: Area[]; }>();
let topology: Area[] | undefined;

function positionOnDisplay(w: Window, original: Placement, screens: Area[], request?: LayoutRequest) {
    const { area, screen } = original;
    const target = displayFor(screen, screens);
    if (target) {
        const exact = sameArea(screen, target) && (!activeDisplayList() || titleVisible(area, screens));
        placeTile(w, exact ? area : scaleArea(area, screen, target), target, request);
    }
    else if (!activeDisplayList() || !screens.length) placeTile(w, area, screen, request);
    else {
        const home = workArea(window.screen);
        const fallback = scaleArea(area, screen, displayFor(home, screens) ?? screens[0]);
        if (place(w, fallback)) displaced.set(w, { original, fallback });
        request?.complete(false);
    }
}

// Sample live ScreenDetails with the status timer so changes to the taskbar,
// scaling or connected displays are handled while the manager is closed.
export function updateDisplays(refresh = false) {
    if (!activeDisplayList()) return;
    const screens = monitors();
    if (!screens.length) {
        if (refresh) invalidate();
        return;
    }
    const changed = topology !== screens;
    topology = screens;
    for (const { w } of tracked.values()) {
        if (!movable(w)) continue;
        const last = recent.get(w), missing = displaced.get(w);
        let current = windowPlacement(w);
        const { area, screen } = current;
        if (!valid(area) || !valid(screen)) continue;
        const changedWhileOpen = last && last.topology !== screens;
        let restore: Placement | undefined;
        if (missing) {
            if (changedWhileOpen || displayFor(missing.original.screen, screens)) restore = missing.original;
            else if (!sameArea(area, missing.fallback)) displaced.delete(w);
        } else if (changedWhileOpen || !displayFor(screen, screens)) {
            const previous = last ?? current;
            const target = displayFor(previous.screen, screens);
            if (!target || !sameArea(target, previous.screen)) restore = previous;
        }
        if (restore) {
            positionOnDisplay(w, restore, screens);
            current = windowPlacement(w);
        }
        recent.set(w, { ...current, topology: screens });
    }
    if (changed || refresh) invalidate();
}

// Focus mode is a temporary arrangement of the existing windows on one
// display. Keep identities as well as keys so a replacement window never
// inherits an old session's position.
type FocusView = {
    key: string;
    screen: Area;
    originals: Map<Window, Area>;
};
export let focusView: FocusView | undefined;
export const delayedWindows = new Map<Window, Placement>();
export function endFocus() {
    const previous = focusView;
    if (!previous) return;
    focusView = undefined;
    if (profile.options.snap) void scanDesktop(true);
    const screens = monitors();
    for (const [w, area] of previous.originals) {
        const original = { screen: previous.screen, area };
        if (!movable(w)) {
            if (!w.closed && enabled) delayedWindows.set(w, original);
            continue;
        }
        safely(() => positionOnDisplay(w, original, screens));
    }
    invalidate();
}
export function focusMode(tile: Tile) {
    if (focusView?.key === tile.key) return endFocus();
    const main = getWindow(tile);
    if (!main || !movable(main)) return feedback("Open a window and leave fullscreen first.");
    const screen = windowArea(main);
    const windows = [main];
    for (const t of watched()) {
        const w = getWindow(t);
        if (w && w !== main && movable(w) && sameArea(screen, windowArea(w))) windows.push(w);
    }
    const areas = focusAreas(screen, windows.length);
    if (!areas.length) return feedback("Focus mode needs room for at least two windowed streams on this display.");
    endFocus();
    const originals = new Map(windows.map(w => [w, bounds(w)]));
    focusView = { key: tile.key, originals, screen };
    if (profile.options.snap) void scanDesktop(true);
    try {
        windows.forEach((w, i) => place(w, areas[i]));
        main.focus?.();
    } catch {
        endFocus();
        feedback("Discord could not arrange these windows.");
    }
}
export function checkFocus(tiles: Tile[]) {
    if (!focusView && !delayedWindows.size) return;
    const available = new Set(tiles.map(getWindow));
    for (const [w, original] of delayedWindows) {
        if (!available.has(w)) delayedWindows.delete(w);
        else if (movable(w)) {
            delayedWindows.delete(w);
            positionOnDisplay(w, original, monitors());
        }
    }
    if (!focusView) return;
    for (const w of focusView.originals.keys()) {
        if (!available.has(w) || (movable(w) && !sameArea(windowArea(w), focusView.screen))) {
            endFocus();
            break;
        }
    }
}

// Wait for movement to settle. Never fight a drag, a tile operation or fullscreen.
export const positions = new WeakMap<Window, { last: Area; before?: Area; settleUntil?: number; verify?: () => void; }>();
export function adjust(w: Window, areas: Map<Window, Area>) {
    const state = nativeWindows.get(w);
    if (focusView?.originals.has(w) || state?.attached) { positions.delete(w); return; }
    const a = areas.get(w)!, s = windowArea(w), prev = positions.get(w);
    const same = (b?: Area) => b && b.left === a.left && b.top === a.top && b.width === a.width && b.height === a.height;
    // A new or programmatically positioned window must settle before we
    // listen for a manual resize. Absorb OS adjustments as the new baseline.
    const now = Date.now();
    // A throttled popout can acknowledge resizeTo long after the quiet
    // interval. Consume the response before looking for another user drag.
    const waiting = pendingSizes.get(w);
    const requested = placements.get(w);
    // Some builds report the outer size immediately and only add the OS
    // frame later. The requested dimensions then match the content exactly.
    if (requested && prev && (a.width !== prev.last.width || a.height !== prev.last.height)
        && requested.width === w.innerWidth && requested.height === w.innerHeight) {
        pendingSizes.delete(w);
        positions.set(w, { last: a, settleUntil: now + 350 });
        return;
    }
    if (waiting && (a.width !== waiting.width || a.height !== waiting.height)) {
        pendingSizes.delete(w);
        if (requested && Math.abs(a.width - requested.width) <= 32 && Math.abs(a.height - requested.height) <= 64) {
            positions.set(w, { last: a, settleUntil: now + 350 });
            return;
        }
    }
    // A fresh baseline or a settled drag can precede the desktop snapshot.
    // Don't mix Chromium's invisible margins with Electron's measured size,
    // or run aspect correction before a new camera attachment is known.
    if ((!prev || (prev.before && same(prev.last))) && profile.options.snap && state?.area
        && (tracked.get(state.key)?.tile.camera || desktop()?.alignStreamWindowEdges)
        && !sameArea(state.observed, rendererBounds(w))) {
        void scanDesktop(true);
        return;
    }
    if (!prev || (a.width >= s.width && a.height >= s.height)) {
        positions.set(w, { last: a, settleUntil: now + 600 });
        return;
    }
    if (prev.settleUntil != null) {
        if (!same(prev.last)) prev.settleUntil = now + 350;
        else if (now >= prev.settleUntil) prev.settleUntil = undefined;
        prev.last = a;
        return;
    }
    if (!same(prev.last)) {
        positions.set(w, { last: a, before: prev.before ?? prev.last });
        return;
    }
    const old = prev.before;
    if (!old) return;
    prev.before = undefined;
    let target = a;
    // Windows rounds the two edges independently at fractional DPI. A
    // one-DIP change during a move must not trigger a renderer resize.
    const roundedDrag = profile.options.snap && (old.left !== a.left || old.top !== a.top)
        && !Number.isInteger(displayScales.get(s) ?? w.devicePixelRatio)
        && Math.abs(old.width - a.width) <= 1 && Math.abs(old.height - a.height) <= 1;
    if (profile.options.aspect && !roundedDrag && (old.width !== a.width || old.height !== a.height)) {
        // Read geometry only. Discord owns the video and its playback.
        const video = w.document.querySelector("video");
        const ratio = video?.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
        const chrome = Math.max(0, a.height - w.innerHeight) + (w.document.querySelector<HTMLElement>(bar)?.offsetHeight ?? 0);
        const side = Math.max(0, a.width - w.innerWidth);
        if (a.width > side && a.height > chrome) {
            const fit = correctedSize(a, old, ratio, chrome, side);
            if (fit.width > s.width || fit.height > s.height) {
                const width = Math.min(s.width - side, (s.height - chrome) * ratio);
                fit.width = Math.round(width) + side;
                fit.height = Math.round(width / ratio) + chrome;
            }
            target = constrain(fit, s);
        }
    }
    if (profile.options.snap) {
        const peers = [...areas].filter(([other]) => other !== w);
        const align = desktop()?.alignStreamWindowEdges, display = state?.display;
        // A position-only snap must not feed Chromium's invisible margins
        // back into resizeTo/moveTo. Keep real resizes on the aspect path.
        if (align && display != null && state?.supportsStreamWindowSplit && resizeFrame(state)
            && target.width === a.width && target.height === a.height) {
            const frames = peers.flatMap(([other]) => {
                const peer = nativeWindows.get(other);
                return peer ? [{ key: peer.key, frame: resizeFrame(peer) }] : [];
            });
            void align(state.key, state.id, display, frames).then(moved => {
                if (positions.get(w) !== prev) return;
                if (moved) positions.set(w, { last: a, settleUntil: now + 600 });
                else if (moved === null) prev.before = old; // Still dragging. Recheck on the next poll.
            }, () => trace("Edge snap unavailable"));
            return;
        }
        target = snapArea(target, s, peers.map(([, area]) => area));
    }
    if (!same(target)) place(w, target);
}

// Electron can require user activation in the popout itself. Give the
// manager a reversible fit-to-display action and put the final click in
// the document that actually owns the fullscreen request.
export const expanded = new WeakMap<Window, { area: Area; cancel: (e: KeyboardEvent) => void; }>();
export function restoreWindow(w: Window, render = true) {
    const previous = expanded.get(w);
    if (!previous) return;
    expanded.delete(w);
    if (liveDocument(w)) {
        w.removeEventListener("keydown", previous.cancel, true);
        if (movable(w) && !returning.has(w)) {
            try { place(w, previous.area); } catch { trace("Could not restore the window size"); }
        }
    }
    if (render) {
        clearStatus();
        invalidate();
    }
}

export function invalidateScan() { scan++; }
export function resetDisplays() {
    void desktop()?.detach?.().catch(() => {});
    displays = desktopAreas = undefined;
    overlayPins = new WeakSet();
    scan++;
    scanning = undefined;
    nextScan = 0;
    topology = undefined;
    fallbackDisplays = [];
}
