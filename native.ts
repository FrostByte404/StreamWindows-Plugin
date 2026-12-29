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
        parent.removeListener("destroyed", stop);
        parent.removeListener("did-navigate", stop);
        parent.removeListener("render-process-gone", stop);
        for (const win of BrowserWindow.getAllWindows()) if (edges.get(win)?.parent === parent) releaseEdge(win);
    };
    parent.once("destroyed", stop);
    parent.once("did-navigate", stop);
    parent.once("render-process-gone", stop);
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
        main.removeListener("blur", blur);
        main.removeListener("closed", stop);
        parent.removeListener("did-navigate", stop);
        parent.removeListener("destroyed", stop);
        parent.removeListener("render-process-gone", stop);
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
    main.once("blur", blur);
    main.once("closed", stop);
    parent.once("did-navigate", stop);
    parent.once("destroyed", stop);
    parent.once("render-process-gone", stop);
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
    streams: Map<string, BrowserWindow>;
    stream?: BrowserWindow;
    gesture?: "move" | "resize";
    lift?: () => void;
    borrowed?: boolean;
    detachedFrom?: Area;
    detachment?: number;
    dispose(): void;
};
const cameraSnaps = new WeakMap<WebContents, { cameras: Map<BrowserWindow, CameraSnap>; stop(): void; }>();
// A cross-display split can move either end of a snap more than once.
// Follow or detach only after the final correction or rollback.
const splitChecks = new WeakMap<BrowserWindow, Set<() => void>>();
function stopCameraSnaps(parent: WebContents) {
    cameraSnaps.get(parent)?.stop();
}

const cameraSnapDistance = 32;
function nearestCorner(camera: BrowserWindow, streams: BrowserWindow[]) {
    const source = camera.getBounds();
    let closest: { stream: BrowserWindow; right: boolean; bottom: boolean; distance: number; } | undefined;
    for (const stream of streams) {
        if (!available(stream)) continue;
        const rect = stream.getBounds();
        const left = Math.abs(source.x - rect.x), top = Math.abs(source.y - rect.y);
        const right = Math.abs(source.x + source.width - rect.x - rect.width);
        const bottom = Math.abs(source.y + source.height - rect.y - rect.height);
        const dx = Math.min(left, right), dy = Math.min(top, bottom);
        if (dx <= cameraSnapDistance && dy <= cameraSnapDistance && (!closest || dx + dy < closest.distance))
            closest = { stream, right: right < left, bottom: bottom < top, distance: dx + dy };
    }
    return closest;
}

function available(win: BrowserWindow) {
    return !win.isDestroyed() && !win.isFullScreen() && !win.isMinimized();
}

let detachment = 0;
function watchCamera(parent: WebContents, key: string, camera: BrowserWindow, streams: Map<string, BrowserWindow>): CameraSnap {
    let release: ((transfer?: boolean) => void) | undefined;
    const start = () => { state.gesture = "move"; };
    const resize = () => { state.gesture = "resize"; };
    const resized = () => {
        if (state.gesture !== "resize") return;
        state.gesture = undefined;
        release?.();
    };
    let changingPin = false;
    function borrowPin(value: boolean) {
        changingPin = true;
        try {
            if (!camera.isDestroyed() && camera.isAlwaysOnTop() !== value) camera.setAlwaysOnTop(value);
            state.borrowed = value;
        } finally { changingPin = false; }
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
        const current = match(parent, [key, ...state.streams.keys()]);
        if (current.get(key) !== camera) return;
        const candidates = [...state.streams].filter(([k, win]) => current.get(k) === win).map(([, win]) => win);
        const closest = nearestCorner(camera, candidates);
        if (!closest) return;
        const source = camera.getBounds();
        const { stream, right, bottom } = closest;
        const streamKey = ownedKey(parent, stream);
        if (!streamKey) return;
        let placing = false;
        let expected = source;
        const moved = () => {
            if (placing || state.gesture || !available(camera)) return;
            const checks = splitChecks.get(camera);
            if (checks) { checks.add(moved); return; }
            const rect = camera.getBounds();
            if (rect.x !== expected.x || rect.y !== expected.y || rect.width !== expected.width || rect.height !== expected.height) unlink();
        };
        // Native ownership destroys the camera when a renderer closes its share.
        // Keep the two windows independent and raise the camera on activation.
        const lift = () => {
            if (ownedKey(parent, camera) !== key || ownedKey(parent, stream) !== streamKey) return unlink();
            if (stream.isMinimized() || !stream.isAlwaysOnTop()) returnPin();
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
            const checks = splitChecks.get(stream);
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
            stream.removeListener("move", follow);
            stream.removeListener("resize", follow);
            stream.removeListener("minimize", returnPin);
            stream.removeListener("restore", restored);
            camera.removeListener("always-on-top-changed", cameraPinChanged);
            camera.removeListener("restore", restored);
            camera.removeListener("leave-full-screen", restored);
            camera.removeListener("move", moved);
            camera.removeListener("resize", moved);
            stream.removeListener("focus", lift);
            stream.removeListener("always-on-top-changed", lift);
            stream.removeListener("closed", unlink);
            state.lift = undefined;
            if (transfer !== true) returnPin();
        }
        release = unlink;
        state.lift = lift;
        state.stream = stream;
        // A new attachment supersedes the previous manual resize baseline.
        // A later drag must not advertise an older corner's dimensions.
        state.detachedFrom = undefined;
        stream.on("move", follow);
        stream.on("resize", follow);
        stream.on("minimize", returnPin);
        stream.on("restore", restored);
        camera.on("always-on-top-changed", cameraPinChanged);
        camera.on("restore", restored);
        camera.on("leave-full-screen", restored);
        camera.on("move", moved);
        camera.on("resize", moved);
        stream.on("focus", lift);
        stream.on("always-on-top-changed", lift);
        stream.on("closed", unlink);
        follow();
        state.lift?.();
    }
    const state: CameraSnap = {
        streams,
        dispose() {
            release?.();
            camera.removeListener("will-move", start);
            camera.removeListener("moved", finish);
            camera.removeListener("will-resize", resize);
            camera.removeListener("resized", resized);
            camera.removeListener("closed", state.dispose);
        }
    };
    camera.on("will-move", start);
    camera.on("moved", finish);
    camera.on("will-resize", resize);
    camera.on("resized", resized);
    camera.on("closed", state.dispose);
    return state;
}

function syncCameraSnaps(parent: WebContents, windows: Map<string, BrowserWindow | null>, cameras: string[]) {
    if (!Array.isArray(cameras) || !cameras.length || cameras.some(k => typeof k !== "string" || !k.startsWith(prefix)))
        return stopCameraSnaps(parent);
    const keys = new Set(cameras);
    const streams = new Map<string, BrowserWindow>(), webcams = new Map<BrowserWindow, string>();
    for (const [key, win] of windows) {
        if (!win) continue;
        if (keys.has(key)) webcams.set(win, key);
        else streams.set(key, win);
    }
    if (!streams.size || !webcams.size) return stopCameraSnaps(parent);
    let snaps = cameraSnaps.get(parent)?.cameras;
    if (!snaps) {
        const active = new Map<BrowserWindow, CameraSnap>();
        const stop = () => {
            parent.removeListener("did-navigate", stop);
            parent.removeListener("destroyed", stop);
            parent.removeListener("render-process-gone", stop);
            active.forEach(item => item.dispose());
            cameraSnaps.delete(parent);
        };
        parent.on("did-navigate", stop);
        parent.on("destroyed", stop);
        parent.on("render-process-gone", stop);
        cameraSnaps.set(parent, { cameras: active, stop });
        snaps = active;
    }
    for (const [cam, item] of snaps) if (!webcams.has(cam)) {
        item.dispose();
        snaps.delete(cam);
    }
    for (const [cam, key] of webcams) {
        const existing = snaps.get(cam);
        if (existing && (!existing.stream || [...streams.values()].includes(existing.stream))) {
            existing.streams = streams;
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
        if (origin && !framed && !win.isFullScreen() && !win.isMinimized()) splitOrigins.delete(win);
        const edge = edges.get(win);
        if (edge && !win.isFullScreen() && !win.isMinimized() && (!framed || Math.abs(edge.width - rect.width) > 1 || Math.abs(edge.height - rect.height) > 1))
            releaseEdge(win);
        const border = framed ? origin.border : 0;
        const snap = cameraSnaps.get(parent)?.cameras.get(win);
        windows.push({
            key, id: win.id, ...(supportsStreamWindowSplit && { supportsStreamWindowSplit }),
            ...(border && { splitBorder: border }), full: win.isFullScreen(), pinned: !snap?.borrowed && win.isAlwaysOnTop(), minimized: win.isMinimized(),
            // Suppress automatic aspect correction until a native resize ends.
            // During a move the grip still needs to see a manual drag.
            ...(snap?.stream && snap.gesture !== "move" ? { attached: true } : snap?.detachedFrom && { detachedFrom: snap.detachedFrom, detachment: snap.detachment }),
            display: screen.getDisplayMatching(rect).id,
            area: { left: rect.x - border, top: rect.y, width: rect.width + 2 * border, height: rect.height + border }
        });
    }
    managers.get(parent)?.update(matches);
    return {
        build: "SW_NATIVE_1211_RELEASE",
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
    if (win.isAlwaysOnTop() !== value) win.setAlwaysOnTop(value);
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
    const [minWidth, minHeight] = win.getMinimumSize?.() ?? [0, 0];
    if (bounds.width < minWidth || bounds.height < minHeight) return false;
    const crossing = screen.getDisplayMatching(rect).scaleFactor !== destination.scaleFactor;
    const correct = (actual: Electron.Rectangle, expected: Electron.Rectangle) => {
        if (actual.x !== expected.x || actual.y !== expected.y ||
            actual.width !== expected.width || actual.height !== expected.height) win.setBounds(expected);
    };
    const maximized = win.isMaximized();
    const previous = maximized && crossing ? win.getNormalBounds() : rect;
    const checks = crossing ? new Set<() => void>() : undefined;
    if (checks) splitChecks.set(win, checks);
    try {
        if (maximized) win.unmaximize();
        win.setBounds(bounds);
        // Windows can scale the first write using the old display's DPI.
        // Remeasure once on arrival, including on a rejected move back.
        const actual = crossing && win.getBounds();
        if (actual && screen.getDisplayMatching(actual).id === display) {
            border = splitBorder(win, actual, resizeFrame);
            bounds = frame(border);
            if (bounds.width < minWidth || bounds.height < minHeight) {
                win.setBounds(previous);
                correct(win.getBounds(), previous);
                if (maximized) win.maximize();
                return false;
            }
            correct(actual, bounds);
        }
    } finally {
        if (checks) {
            splitChecks.delete(win);
            for (const check of checks) check();
        }
    }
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
    const area = screen.getAllDisplays().find(d => d.id === display)?.workArea;
    if (!area || win.isFullScreen() || win.isMinimized()) return false;
    if (win.isMaximized()) win.unmaximize();
    const before = win.getBounds();
    const width = Math.min(before.width, area.width), height = Math.min(before.height, area.height);
    win.setBounds({ x: area.x + Math.round((area.width - width) / 2),
        y: area.y + Math.round((area.height - height) / 2), width, height });
    await new Promise(resolve => setTimeout(resolve, 180));
    if (win.isDestroyed()) return false;
    const actual = win.getBounds();
    return screen.getDisplayMatching(actual).id === display &&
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
            if (full) win.removeListener("enter-full-screen", finish);
            else win.removeListener("leave-full-screen", finish);
            win.removeListener("closed", finish);
            resolve();
        };
        const timer = setTimeout(finish, 1600);
        if (full) win.once("enter-full-screen", finish);
        else win.once("leave-full-screen", finish);
        win.once("closed", finish);
        try { win.setFullScreen(full); }
        catch (error) { reject(error); finish(); }
    });
    const after = !win.isDestroyed() && win.isFullScreen();
    return { full: after, changed: before !== after };
}
