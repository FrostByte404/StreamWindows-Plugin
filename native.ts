// SPDX-License-Identifier: GPL-3.0-or-later
// Loaded by the desktop plugin IPC map. Never accept coordinates, executable
// code or a free-standing BrowserWindow ID from the renderer.
import { BrowserWindow, type IpcMainInvokeEvent, screen, type WebContents } from "electron";

import { type Area, grid, maxGridCount, type Split, template, valid } from "./layout";
import type { DesktopWindow } from "./windowState";

const prefix = "DISCORD_CALL_TILE_POPOUT_";
const observed = new WeakMap<WebContents, () => void>();
const children = new WeakMap<BrowserWindow, { parent: WebContents; key: string; }>();
// Only splits with a Windows frame outside the client need this conversion.
// Keep the origin, never the requested size, so a later resize stays observable.
const splitOrigins = new WeakMap<BrowserWindow, { x: number; y: number; border: number; }>();
// Windows 11 can show the desktop through two translucent resize borders,
// even when their DWM rectangles touch. Keep video and hit regions separate.
const edges = new WeakMap<BrowserWindow, { parent: WebContents; previous: boolean | string; width: number; height: number; }>();
function releaseEdge(win: BrowserWindow) {
    const edge = edges.get(win);
    if (!edge) return;
    edges.delete(win);
    try {
        if (!win.isDestroyed() && win.getAccentColor() === "#000000") win.setAccentColor(edge.previous);
    } catch { /* Optional on older desktop clients. */ }
}
function tileEdge(parent: WebContents, win: BrowserWindow, width: number, height: number) {
    if (!win.setAccentColor || !win.getAccentColor) return;
    try {
        const previous = edges.get(win)?.previous ?? win.getAccentColor();
        win.setAccentColor("#000000");
        edges.set(win, { parent, previous, width, height });
    } catch { /* Keep verified placement if the OS lacks window accents. */ }
}

function parentOf(event: IpcMainInvokeEvent) {
    const parent = event.sender;
    if (parent.isDestroyed() || !event.senderFrame || event.senderFrame !== parent.mainFrame ||
        !/^https:\/\/(?:(?:ptb|canary|stable)\.)?discord(?:app)?\.com$/.test(parent.mainFrame.origin))
        throw Error("Stream windows require the Discord desktop client.");
    return parent;
}

// Register and release exactly the same callbacks, including when only
// one of several events ends a gesture or renderer session.
function listen(target: NodeJS.EventEmitter, handlers: Record<string, () => void>, once = false) {
    const entries = Object.entries(handlers);
    for (const [event, fn] of entries) {
        if (once) target.once(event, fn);
        else target.on(event, fn);
    }
    return () => {
        for (const [event, fn] of entries) target.removeListener(event, fn);
    };
}

function onRendererEnd(parent: WebContents, stop: () => void) {
    return listen(parent, { destroyed: stop, "did-navigate": stop, "render-process-gone": stop }, true);
}

// Only snapshots start observation. A fullscreen exit can arrive after detach,
// including when the renderer is undoing a late fullscreen entry.
function observe(parent: WebContents) {
    if (observed.has(parent)) return;
    const remember = (child: BrowserWindow, details: { frameName: string; }) => {
        if (details.frameName?.startsWith(prefix)) children.set(child, { parent, key: details.frameName });
    };
    parent.on("did-create-window", remember);
    const stop = () => {
        observed.delete(parent);
        parent.removeListener("did-create-window", remember);
        unwatch();
        for (const move of pendingMoves.values()) if (move.parent === parent) move.cancel();
        for (const win of BrowserWindow.getAllWindows()) if (edges.get(win)?.parent === parent) releaseEdge(win);
    };
    const unwatch = onRendererEnd(parent, stop);
    observed.set(parent, stop);
}

export function detach(event: IpcMainInvokeEvent) {
    if (event.senderFrame !== event.sender.mainFrame) return;
    managers.get(event.sender)?.stop();
    stopCameraSnaps(event.sender);
    observed.get(event.sender)?.();
}

// The opener also covers popouts that predate enabling the plugin.
function ownedKey(parent: WebContents, win: BrowserWindow) {
    if (win.isDestroyed() || parent.isDestroyed()) return;
    const wc = win.webContents;
    if (wc === parent || wc.isDestroyed() || wc.session !== parent.session) return;
    const known = children.get(win);
    if (known ? known.parent !== parent : wc.opener !== parent.mainFrame) return;
    if (wc.mainFrame.origin !== parent.mainFrame.origin) return;
    return known?.key ?? wc.mainFrame.name;
}

function match(parent: WebContents, keys: string[]) {
    const wanted = new Set(keys.filter(k => typeof k === "string" && k.startsWith(prefix)));
    const found = new Map<string, BrowserWindow | null>();
    for (const win of BrowserWindow.getAllWindows()) {
        const key = ownedKey(parent, win);
        if (key && wanted.has(key)) found.set(key, found.has(key) ? null : win);
    }
    return found;
}

// Modal priority is temporary. Never make an ordinary Discord window
// permanently topmost, or change the pin settings of the videos it covers.
const managers = new WeakMap<WebContents, { stop(): void; raise(): void; update(windows: Map<string, BrowserWindow | null>): void; }>();

export function manager(event: IpcMainInvokeEvent, open: boolean, keys: string[]) {
    const parent = parentOf(event);
    if (typeof open !== "boolean" || !Array.isArray(keys)) throw Error("Invalid manager state.");
    managers.get(parent)?.stop();
    if (!open) return;
    const host = BrowserWindow.fromWebContents(parent);
    if (!host || host.webContents !== parent || parent.opener || host.isDestroyed()) return;
    const main = host;
    let currentKeys = keys;
    let raised = false;
    let activation: ReturnType<typeof setTimeout> | undefined;
    const update = (windows: Iterable<BrowserWindow | null>) => {
        if (main.isDestroyed() || main.isMinimized()) return;
        const a = main.getBounds();
        const covers = [...windows].some(win => {
            if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isAlwaysOnTop()) return false;
            const b = win.getBounds();
            return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        });
        if (covers && !main.isAlwaysOnTop()) {
            main.setAlwaysOnTop(true);
            raised = true;
        } else if (!covers && raised) {
            main.setAlwaysOnTop(false);
            raised = false;
        }
    };
    function blur() {
        stop();
        if (!raised) return;
        // Windows can put the demoted manager above the window that just
        // gained focus. Let activation finish, then restore only its Z order.
        setTimeout(() => {
            if (main.isDestroyed() || !observed.has(parent) || managers.has(parent)) return;
            const next = BrowserWindow.getFocusedWindow();
            if (!next || next === main || next.isDestroyed() || !next.isVisible() || next.isMinimized() || next.isAlwaysOnTop()) return;
            next.moveTop();
            liftCameras(parent, next);
        }, 0);
    }
    function stop() {
        if (activation != null) clearTimeout(activation);
        managers.delete(parent);
        unwatchMain();
        unwatchParent();
        if (raised && !main.isDestroyed()) main.setAlwaysOnTop(false);
    }
    if (main.isMinimized()) main.restore();
    main.show();
    managers.set(parent, {
        stop,
        update(windows) {
            currentKeys = [...windows.keys()];
            update(windows.values());
        },
        raise() {
            update(match(parent, currentKeys).values());
            if (!main.isDestroyed() && main.isVisible() && !main.isMinimized() && main.isFocused()) main.moveTop();
        }
    });
    const unwatchMain = listen(main, { blur, closed: stop }, true);
    const unwatchParent = onRendererEnd(parent, stop);
    try {
        update(match(parent, keys).values());
        main.moveTop();
        main.focus();
        // Foreground activation can arrive after focus() returns. Give it
        // time to settle, but never leave a denied request on top indefinitely.
        if (!main.isFocused() && managers.get(parent)?.stop === stop) {
            activation = setTimeout(() => {
                if (main.isDestroyed() || !main.isFocused()) stop();
            }, 1500);
        }
    } catch (error) {
        stop();
        throw error;
    }
}

// Only watch a camera while the same Discord frame owns an eligible share.
// Windows reports will-move for a user's drag, never for Tile or Apply.
type CameraSnap = {
    streams: Map<BrowserWindow, string>;
    stream?: BrowserWindow;
    gesture?: "move" | "resize";
    lift?: () => void;
    borrowed?: boolean;
    detachedFrom?: Area;
    detachment?: number;
    settlePin(): void;
    dispose(): void;
};
const cameraSnaps = new WeakMap<WebContents, { cameras: Map<BrowserWindow, CameraSnap>; stop(): void; }>();
// Crossing displays can move either end of a snap more than once.
// Follow or detach only after the final correction or rollback.
const placementChecks = new WeakMap<BrowserWindow, Set<() => void>>();
function stopCameraSnaps(parent: WebContents) {
    cameraSnaps.get(parent)?.stop();
}

const cameraSnapDistance = 32;
function nearestCorner(source: Electron.Rectangle, streams: Map<BrowserWindow, string>, current: Map<string, BrowserWindow | null>) {
    let closest: { stream: BrowserWindow; streamKey: string; right: boolean; bottom: boolean; distance: number; } | undefined;
    for (const [stream, streamKey] of streams) {
        if (current.get(streamKey) !== stream || !available(stream)) continue;
        const rect = stream.getBounds();
        const left = Math.abs(source.x - rect.x), top = Math.abs(source.y - rect.y);
        const right = Math.abs(source.x + source.width - rect.x - rect.width);
        const bottom = Math.abs(source.y + source.height - rect.y - rect.height);
        const dx = Math.min(left, right), dy = Math.min(top, bottom);
        if (dx <= cameraSnapDistance && dy <= cameraSnapDistance && (!closest || dx + dy < closest.distance))
            closest = { stream, streamKey, right: right < left, bottom: bottom < top, distance: dx + dy };
    }
    return closest;
}

function available(win: BrowserWindow) {
    return !win.isDestroyed() && !win.isFullScreen() && !win.isMinimized();
}

function setTopmost(win: BrowserWindow, value: boolean, retry = true) {
    if (win.isAlwaysOnTop() === value) return;
    win.setAlwaysOnTop(value);
    // Retry a dropped request once, including the return of a temporary pin.
    if (retry && !win.isDestroyed() && win.isAlwaysOnTop() !== value) win.setAlwaysOnTop(value);
}

let detachment = 0;
function watchCamera(parent: WebContents, key: string, camera: BrowserWindow, streams: CameraSnap["streams"]): CameraSnap {
    let release: ((transfer?: boolean) => void) | undefined;
    const start = () => { state.gesture = "move"; };
    const resize = () => { state.gesture = "resize"; };
    const resized = () => {
        if (state.gesture !== "resize") return;
        state.gesture = undefined;
        release?.();
    };
    let changingPin = false;
    function borrowPin(value: boolean, final = false) {
        changingPin = true;
        try {
            if (!camera.isDestroyed()) setTopmost(camera, value, !final);
            // A failed return is still our pin until the next native snapshot.
            // After the final attempt expose the real flag so Unpin still works.
            state.borrowed = !final && !camera.isDestroyed() && camera.isAlwaysOnTop();
        } finally { changingPin = false; }
    }
    function needsPin() {
        const { stream } = state;
        return stream && !stream.isDestroyed() && !stream.isMinimized() && stream.isAlwaysOnTop();
    }
    function settlePin() {
        if (state.borrowed && !needsPin()) borrowPin(false, true);
    }
    function returnPin() {
        if (state.borrowed) borrowPin(false);
    }
    function finish() {
        if (state.gesture !== "move") return;
        state.gesture = undefined;
        // Keep the temporary pin through the native drag and transfer it
        // directly to the next corner. An ordinary drop gives it back.
        release?.(true);
        try { snap(); }
        finally { if (!state.stream) returnPin(); }
    }
    function snap() {
        if (parent.isDestroyed() || !available(camera) || camera.isMaximized() || camera.getParentWindow()) return;
        // Do not trust a previous scan after a navigation, replacement or
        // duplicate popout. Match the actual windows again on mouse release.
        const current = match(parent, [key, ...state.streams.values()]);
        if (current.get(key) !== camera) return;
        const source = camera.getBounds();
        const closest = nearestCorner(source, state.streams, current);
        if (!closest) return;
        const { stream, streamKey, right, bottom } = closest;
        let placing = false;
        let expected = source;
        const moved = () => {
            if (placing || state.gesture || !available(camera)) return;
            const checks = placementChecks.get(camera);
            if (checks) { checks.add(moved); return; }
            const rect = camera.getBounds();
            if (!sameBounds(rect, expected)) unlink();
        };
        // Native ownership destroys the camera when a renderer closes its share.
        // Keep the two windows independent and raise the camera on activation.
        const lift = () => {
            if (ownedKey(parent, camera) !== key || ownedKey(parent, stream) !== streamKey) return unlink();
            if (!needsPin()) returnPin();
            else if (!camera.isAlwaysOnTop() && available(camera)) borrowPin(true);
            if (available(camera) && camera.isVisible() && !stream.isMinimized()) {
                camera.moveTop();
                managers.get(parent)?.raise();
            }
        };
        const cameraPinChanged = () => {
            if (changingPin) return;
            // An outside change replaces the camera's own choice. An unpin
            // can still need temporary protection until the camera detaches.
            state.borrowed = false;
            lift();
        };
        const follow = () => {
            if (ownedKey(parent, camera) !== key || ownedKey(parent, stream) !== streamKey) return unlink();
            if (state.gesture || stream.isMinimized() || !available(camera)) return;
            const checks = placementChecks.get(stream);
            if (checks) { checks.add(follow); return; }
            const rect = stream.getBounds();
            // Shrink oversized popouts proportionally, keeping a smaller webcam
            // at its original size when the stream grows again.
            const [minWidth, minHeight] = camera.getMinimumSize?.() ?? [0, 0];
            const minimum = Math.max(minWidth / source.width, minHeight / source.height,
                Math.min(1, Math.max(180 / source.width, 100 / source.height)));
            const scale = Math.max(minimum, Math.min(1, rect.width * 0.4 / source.width, rect.height * 0.4 / source.height));
            const width = Math.round(source.width * scale), height = Math.round(source.height * scale);
            if (width > rect.width || height > rect.height) return unlink();
            placing = true;
            try {
                releaseEdge(camera);
                splitOrigins.delete(camera);
                const x = rect.x + (right ? rect.width - width : 0);
                const y = rect.y + (bottom ? rect.height - height : 0);
                const bounds = { x, y, width, height };
                const previous = expected;
                camera.setBounds(bounds);
                expected = camera.getBounds();
                // A split can move the share in one step. Correct a camera
                // sized at the old DPI before aligning its destination corner.
                if ((expected.width !== width || expected.height !== height) &&
                    screen.getDisplayMatching(previous).scaleFactor !== screen.getDisplayMatching(expected).scaleFactor) {
                    camera.setBounds(bounds);
                    expected = camera.getBounds();
                }
                // At fractional DPI the rounded rectangle can grow at either
                // edge. Reuse the requested size so corrections never compound.
                if ((right || bottom) && !Number.isInteger(screen.getDisplayMatching(rect).scaleFactor)) {
                    const a = stream.getContentBounds(), b = camera.getContentBounds();
                    // Matching side insets give a second reading independent
                    // of the inflated outer width. Never chase a frame change.
                    const sameSides = a.x - rect.x === b.x - expected.x;
                    const dx = !right ? 0 : sameSides ? b.x + b.width - a.x - a.width
                        : expected.x + expected.width - rect.x - rect.width;
                    const dy = !bottom ? 0 : Math.min(expected.y + expected.height - rect.y - rect.height,
                        Math.max(0, b.y + b.height - a.y - a.height));
                    if ((dx || dy) && Math.abs(dx) <= 2 && Math.abs(dy) <= 2) {
                        camera.setBounds({ x: x - dx, y: y - dy, width, height });
                        expected = camera.getBounds();
                    }
                }
            } catch { unlink(); }
            finally { placing = false; }
        };
        const restored = () => {
            follow();
            state.lift?.();
        };
        function unlink(transfer = false) {
            release = undefined;
            state.stream = undefined;
            // A share can shrink between two snapshots. The last bounds we
            // applied distinguish a drag away from a manual camera resize.
            state.detachment = ++detachment;
            state.detachedFrom = { left: expected.x, top: expected.y, width: expected.width, height: expected.height };
            unwatchStream();
            unwatchCamera();
            state.lift = undefined;
            if (transfer !== true) returnPin();
        }
        release = unlink;
        state.lift = lift;
        state.stream = stream;
        // A new attachment supersedes the previous manual resize baseline.
        // A later drag must not advertise an older corner's dimensions.
        state.detachedFrom = undefined;
        const unwatchStream = listen(stream, {
            move: follow, resize: follow, minimize: returnPin, restore: restored, maximize: restored,
            focus: lift, "always-on-top-changed": lift, closed: unlink
        });
        const unwatchCamera = listen(camera, {
            "always-on-top-changed": cameraPinChanged, restore: restored, "leave-full-screen": restored,
            move: moved, resize: moved
        });
        restored();
    }
    const state: CameraSnap = {
        streams,
        settlePin,
        dispose() {
            release?.();
            settlePin();
            unwatch();
        }
    };
    const unwatch = listen(camera, {
        "will-move": start, moved: finish, "will-resize": resize, resized, closed: state.dispose
    });
    return state;
}

function syncCameraSnaps(parent: WebContents, windows: Map<string, BrowserWindow | null>, cameras: string[]) {
    if (!Array.isArray(cameras) || !cameras.length || cameras.some(k => typeof k !== "string" || !k.startsWith(prefix)))
        return stopCameraSnaps(parent);
    const keys = new Set(cameras);
    const streams = new Map<BrowserWindow, string>(), webcams = new Map<BrowserWindow, string>();
    for (const [key, win] of windows) {
        if (!win) continue;
        if (keys.has(key)) webcams.set(win, key);
        else streams.set(win, key);
    }
    if (!streams.size || !webcams.size) return stopCameraSnaps(parent);
    let snaps = cameraSnaps.get(parent)?.cameras;
    if (!snaps) {
        const active = new Map<BrowserWindow, CameraSnap>();
        const stop = () => {
            unwatch();
            active.forEach(item => item.dispose());
            cameraSnaps.delete(parent);
        };
        const unwatch = onRendererEnd(parent, stop);
        cameraSnaps.set(parent, { cameras: active, stop });
        snaps = active;
    }
    for (const [cam, item] of snaps) if (!webcams.has(cam)) {
        item.dispose();
        snaps.delete(cam);
    }
    for (const [cam, key] of webcams) {
        const existing = snaps.get(cam);
        if (existing && (!existing.stream || streams.has(existing.stream))) {
            existing.streams = streams;
            existing.settlePin();
            continue;
        }
        existing?.dispose();
        snaps.set(cam, watchCamera(parent, key, cam, streams));
    }
}

export function snapshot(event: IpcMainInvokeEvent, keys: string[], cameras: string[] = []) {
    const windows: DesktopWindow[] = [];
    const parent = parentOf(event);
    observe(parent);
    const matches = keys.length ? match(parent, keys) : new Map<string, BrowserWindow | null>();
    syncCameraSnaps(parent, matches, cameras);
    for (const [key, win] of matches) {
        if (!win) continue;
        const rect = win.getBounds();
        const content = win.getContentBounds?.();
        const supportsStreamWindowSplit = content && (content.x > rect.x || Math.abs(content.height - rect.height) <= 2);
        const origin = splitOrigins.get(win);
        const framed = origin && rect.x === origin.x && rect.y === origin.y;
        const full = win.isFullScreen(), minimized = win.isMinimized();
        if (origin && !framed && !full && !minimized) splitOrigins.delete(win);
        const edge = edges.get(win);
        if (edge && !full && !minimized && (!framed || Math.abs(edge.width - rect.width) > 1 || Math.abs(edge.height - rect.height) > 1))
            releaseEdge(win);
        const border = framed ? origin.border : 0;
        const snap = cameraSnaps.get(parent)?.cameras.get(win);
        windows.push({
            key, id: win.id, ...(supportsStreamWindowSplit && { supportsStreamWindowSplit }),
            ...(border && { splitBorder: border }), full, pinned: !snap?.borrowed && win.isAlwaysOnTop(), minimized,
            // Suppress automatic aspect correction until a native resize ends.
            // During a move the grip still needs to see a manual drag.
            ...(snap?.stream && snap.gesture !== "move" ? { attached: true } : snap?.detachedFrom && { detachedFrom: snap.detachedFrom, detachment: snap.detachment }),
            display: screen.getDisplayMatching(rect).id,
            area: { left: rect.x - border, top: rect.y, width: rect.width + 2 * border, height: rect.height + border }
        });
    }
    managers.get(parent)?.update(matches);
    return {
        build: "SW_NATIVE_1212_RELEASE",
        displays: screen.getAllDisplays().map(({ id, scaleFactor, workArea: a }) => ({
            id, scaleFactor, left: a.x, top: a.y, width: a.width, height: a.height
        })),
        windows
    };
}

function target(event: IpcMainInvokeEvent, key: string, id: number) {
    const win = match(parentOf(event), [key]).get(key);
    if (!win || win.id !== id) throw Error("Stream window changed.");
    return win;
}

function liftCameras(parent: WebContents, stream: BrowserWindow) {
    for (const item of cameraSnaps.get(parent)?.cameras.values() ?? [])
        if (item.stream === stream) item.lift?.();
}

export function pin(event: IpcMainInvokeEvent, key: string, id: number, value: boolean) {
    const win = target(event, key, id);
    if (typeof value !== "boolean") throw Error("Invalid pin state.");
    const parent = event.sender;
    const snap = cameraSnaps.get(parent)?.cameras.get(win);
    if (snap) snap.borrowed = false;
    // An attached camera may immediately borrow the pin after a manual unpin.
    const retry = (value || !snap?.stream) && available(win) && win.isVisible();
    setTopmost(win, value, retry);
    // On Windows, moveTop() can also show a hidden window.
    if (value && win.isVisible() && !win.isMinimized()) win.moveTop();
    // Discord can change the flag before our confirmation. Keep borrowers
    // in sync even when the confirmation itself fires no change event.
    liftCameras(parent, win);
    snap?.lift?.();
    managers.get(parent)?.raise();
    return !snap?.borrowed && win.isAlwaysOnTop();
}

function splitCell(area: Area, cell: Split) {
    if (cell === "left" || cell === "right") return template(area, "Side by side")[cell === "left" ? 0 : 1];
    if (!cell || typeof cell !== "object" || !Number.isInteger(cell.index) || cell.index < 0) return;
    if ("template" in cell) {
        if (typeof cell.template === "string") return template(area, cell.template)[cell.index];
        return;
    }
    // Bound renderer-controlled work before computing a grid.
    if (Number.isInteger(cell.count) && cell.count >= 2 && cell.count <= maxGridCount && cell.index < cell.count)
        return grid(area, cell.count)[cell.index];
}

function splitBorder(win: BrowserWindow, rect: Electron.Rectangle, resizeFrame: boolean) {
    // A regular title frame includes invisible side and bottom margins
    // inside getBounds. A frameless resize border paints one DIP outside.
    const content = win.getContentBounds();
    const side = content.x - rect.x;
    const framed = side > 0 && side <= 16 && content.y > rect.y + side &&
        Math.abs(rect.width - content.width - 2 * side) <= 2;
    return framed ? 1 - side : resizeFrame === true &&
        Math.abs(content.width - rect.width) <= 2 && Math.abs(content.height - rect.height) <= 2 ? 1 : 0;
}

// Fractional DPI can add a pixel to the reported size on every round trip.
// Reuse the requested size only while that exact arrival is still on screen.
const roundedMoves = new WeakMap<BrowserWindow, { requested: Electron.Rectangle; actual: Electron.Rectangle; }>();
const pendingMoves = new Map<BrowserWindow, { parent: WebContents; cancel(): void; }>();

function sameBounds(a: Electron.Rectangle, b: Electron.Rectangle) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

// At fractional scales Windows rounds the leading and trailing edges separately.
function matchesBounds(actual: Electron.Rectangle, target: Electron.Rectangle, scale = 1) {
    const dx = actual.x - target.x, dy = actual.y - target.y;
    return Math.abs(dx) <= 1 && Math.abs(dy) <= 1 &&
        Math.abs(dx + actual.width - Math.round(target.width * scale)) <= 2 &&
        Math.abs(dy + actual.height - Math.round(target.height * scale)) <= 2;
}

// A gesture, another placement or shutdown supersedes the pending verification.
function waitForMove(win: BrowserWindow, parent: WebContents) {
    return new Promise<boolean | null>(resolve => {
        const cancel = () => finish(false);
        // A gesture starts before the first new bounds. Block moveTo even
        // if the renderer still sees the unchanged source rectangle.
        const gesture = () => finish(null);
        const timer = setTimeout(() => finish(true), 180);
        function finish(current: boolean | null) {
            clearTimeout(timer);
            pendingMoves.delete(win);
            unwatch();
            resolve(current);
        }
        pendingMoves.set(win, { parent, cancel });
        const unwatch = listen(win, { "will-move": gesture, "will-resize": gesture, closed: cancel }, true);
    });
}

function placeOnDisplay(win: BrowserWindow, destination: Electron.Display, bounds: Electron.Rectangle,
    onArrival?: (actual: Electron.Rectangle) => Electron.Rectangle) {
    pendingMoves.get(win)?.cancel();
    const [minWidth, minHeight] = win.getMinimumSize?.() ?? [0, 0];
    if (bounds.width < minWidth || bounds.height < minHeight) return false;
    const rect = win.getBounds();
    const sourceScale = screen.getDisplayMatching(rect).scaleFactor;
    const crossing = sourceScale !== destination.scaleFactor;
    const maximized = win.isMaximized();
    const previous = maximized && crossing ? win.getNormalBounds() : rect;
    function rollback() {
        win.setBounds(previous);
        if (onArrival) {
            // Split completes synchronously. Move verifies its return below.
            if (!sameBounds(win.getBounds(), previous)) win.setBounds(previous);
            if (maximized) win.maximize();
        }
        return null;
    }
    const checks = crossing ? new Set<() => void>() : undefined;
    roundedMoves.delete(win);
    if (checks) placementChecks.set(win, checks);
    try {
        if (maximized) win.unmaximize();
        win.setBounds(bounds);
        if (!crossing) return true;
        // Windows can size the first write at the old DPI. Correct synchronously
        // on arrival so a later drag or layout always wins.
        const actual = win.getBounds();
        // An inflated window can still overlap more of the old display.
        // Correct at the requested origin, but leave a delayed move alone.
        const stillOutside = screen.getDisplayMatching(actual).id !== destination.id;
        if (stillOutside && (Math.abs(actual.x - bounds.x) > 1 || Math.abs(actual.y - bounds.y) > 1)) return true;
        const target = onArrival?.(actual) ?? bounds;
        if (target.width < minWidth || target.height < minHeight) return rollback();
        if (!sameBounds(actual, target)) win.setBounds(target);
        // An oversized share can keep most of its area on the old display,
        // so repeating the same bounds never switches DPI. Fit it inside the
        // destination first, then request its normal size at the new scale.
        if (onArrival || destination.scaleFactor <= sourceScale) return true;
        const zoom = destination.scaleFactor / sourceScale;
        const corrected = win.getBounds();
        if (matchesBounds(corrected, target) || !matchesBounds(corrected, target, zoom)) return true;
        if (screen.getDisplayMatching(corrected).id === destination.id) return rollback();
        win.setBounds({
            ...target,
            width: Math.max(minWidth, Math.floor(target.width / zoom)),
            height: Math.max(minHeight, Math.floor(target.height / zoom))
        });
        if (screen.getDisplayMatching(win.getBounds()).id !== destination.id) return rollback();
        win.setBounds(target);
        if (!matchesBounds(win.getBounds(), target)) return rollback();
        return true;
    } finally {
        if (checks) {
            placementChecks.delete(win);
            for (const check of checks) check();
        }
    }
}

// Chromium can forward invisible margins between resizeTo and moveTo.
// Recompute the cell on the selected display and commit position and size together.
export function split(event: IpcMainInvokeEvent, key: string, id: number, display: number, cell: Split, resizeFrame = true) {
    const win = target(event, key, id);
    const destination = screen.getAllDisplays().find(d => d.id === display);
    if (!destination || win.isFullScreen() || win.isMinimized()) return false;
    const { x, y, width, height } = destination.workArea;
    const area = splitCell({ left: x, top: y, width, height }, cell);
    if (!valid(area)) return false;
    const rect = win.getBounds();
    const frame = (border: number) => ({
        x: area.left + border, y: area.top, width: area.width - 2 * border, height: area.height - border
    });
    let border = splitBorder(win, rect, resizeFrame);
    let bounds = frame(border);
    if (!placeOnDisplay(win, destination, bounds, actual => {
        border = splitBorder(win, actual, resizeFrame);
        bounds = frame(border);
        return bounds;
    })) return false;
    if (border) {
        splitOrigins.set(win, { x: bounds.x, y: bounds.y, border });
        tileEdge(event.sender, win, bounds.width, bounds.height);
    } else {
        releaseEdge(win);
        splitOrigins.delete(win);
    }
    return true;
}

export async function move(event: IpcMainInvokeEvent, key: string, id: number, display: number) {
    const win = target(event, key, id);
    const destination = screen.getAllDisplays().find(d => d.id === display);
    if (!destination || win.isFullScreen() || win.isMinimized()) return false;
    const area = destination.workArea;
    const maximized = win.isMaximized();
    const before = maximized ? win.getNormalBounds() : win.getBounds();
    const source = screen.getDisplayMatching(before);
    const previous = roundedMoves.get(win);
    const size = previous && sameBounds(previous.actual, before) ? previous.requested : before;
    const width = Math.min(size.width, area.width), height = Math.min(size.height, area.height);
    const x = area.x + Math.round((area.width - width) / 2);
    const y = area.y + Math.round((area.height - height) / 2);
    const requested = { x, y, width, height };
    const zoom = destination.scaleFactor / source.scaleFactor;
    const canRestore = () => available(win) && !win.isMaximized() && match(event.sender, [key]).get(key) === win &&
        screen.getAllDisplays().some(d => d.id === source.id && d.scaleFactor === source.scaleFactor && sameBounds(d.workArea, source.workArea));
    async function verifyReturn() {
        // The reverse crossing can also be delayed and use the wrong scale.
        // Only correct that specific arrival, and never maximize on the way.
        if (!matchesBounds(win.getBounds(), before)) {
            if (!await waitForMove(win, event.sender) || !canRestore()) return null;
            const returned = win.getBounds();
            if (!matchesBounds(returned, before) && matchesBounds(returned, before, 1 / zoom)) win.setBounds(before);
        }
        if (maximized && canRestore() && matchesBounds(win.getBounds(), before)) win.maximize();
        return null;
    }
    const placed = placeOnDisplay(win, destination, requested);
    if (placed === null) return verifyReturn();
    if (!placed) return false;
    const applied = win.getBounds();
    if (!Number.isInteger(destination.scaleFactor) && matchesBounds(applied, requested) && !sameBounds(applied, requested))
        roundedMoves.set(win, { requested, actual: applied });
    const current = await waitForMove(win, event.sender);
    if (!current) return current;
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return false;
    const actual = win.getBounds();
    // Only undo a late old-scale echo, never a different position or size.
    if (zoom > 1 && sameBounds(applied, before) && !matchesBounds(actual, requested) &&
        matchesBounds(actual, requested, zoom) && canRestore()) {
        if (placeOnDisplay(win, source, before)) return verifyReturn();
        return null;
    }
    return matchesBounds(actual, requested) && screen.getDisplayMatching(actual).id === display &&
        screen.getDisplayNearestPoint({ x: Math.round(actual.x + actual.width / 2), y: Math.round(actual.y + actual.height / 2) }).id === display;
}

export async function fullscreen(event: IpcMainInvokeEvent, key: string, id: number, full: boolean) {
    const win = target(event, key, id);
    const before = win.isFullScreen();
    if (typeof full !== "boolean" || before === full) return { full: before, changed: false };
    if (win.isMinimized()) win.restore();
    if (full) win.focus();
    // Electron may finish the transition asynchronously. Remove listeners on
    // every exit, including destruction and refused transitions.
    await new Promise<void>((resolve, reject) => {
        const finish = () => {
            clearTimeout(timer);
            unwatch();
            resolve();
        };
        const timer = setTimeout(finish, 1600);
        const eventName = full ? "enter-full-screen" : "leave-full-screen";
        const unwatch = listen(win, { [eventName]: finish, closed: finish }, true);
        try { win.setFullScreen(full); }
        catch (error) { reject(error); finish(); }
    });
    const after = !win.isDestroyed() && win.isFullScreen();
    return { full: after, changed: before !== after };
}
