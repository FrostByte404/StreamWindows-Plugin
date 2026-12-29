// SPDX-License-Identifier: GPL-3.0-or-later
// Loaded by the desktop plugin IPC map. Never accept coordinates, executable
// code or a free-standing BrowserWindow ID from the renderer.
import { BrowserWindow, type IpcMainInvokeEvent, screen, type WebContents } from "electron";

import { type Area, grid, maxGridCount, snapDistance, type Split, template, valid } from "./layout";
import type { DesktopWindow } from "./windowState";

const prefix = "DISCORD_CALL_TILE_POPOUT_";
const observed = new WeakMap<WebContents, () => void>();
const children = new WeakMap<BrowserWindow, { parent: WebContents; key: string; }>();
// Only splits with a Windows frame outside the client need this conversion.
// Keep the origin, never the requested size, so a later resize stays observable.
const splitOrigins = new WeakMap<BrowserWindow, { x: number; y: number; }>();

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
    observed.set(parent, () => parent.removeListener("did-create-window", remember));
}

export function detach(event: IpcMainInvokeEvent) {
    if (event.senderFrame !== event.sender.mainFrame) return;
    stopCameraSnaps(event.sender);
    observed.get(event.sender)?.();
    observed.delete(event.sender);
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

// Only watch a camera while the same Discord frame owns an eligible share.
// Windows reports will-move for a user's drag, never for Tile or Apply.
type CameraSnap = { streams: Map<string, BrowserWindow>; stream?: BrowserWindow; detachedFrom?: Area; dispose(): void; };
const cameraSnaps = new WeakMap<WebContents, { cameras: Map<BrowserWindow, CameraSnap>; stop(): void; }>();
function stopCameraSnaps(parent: WebContents) {
    cameraSnaps.get(parent)?.stop();
}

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
        if (dx <= snapDistance && dy <= snapDistance && (!closest || dx + dy < closest.distance))
            closest = { stream, right: right < left, bottom: bottom < top, distance: dx + dy };
    }
    return closest;
}

function available(win: BrowserWindow) {
    return !win.isDestroyed() && !win.isFullScreen() && !win.isMinimized();
}

function watchCamera(parent: WebContents, key: string, camera: BrowserWindow, streams: Map<string, BrowserWindow>): CameraSnap {
    let dragging = false;
    let release: (() => void) | undefined;
    const start = () => { release?.(); dragging = true; };
    function finish() {
        if (!dragging) return;
        dragging = false;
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
            if (placing || !available(camera)) return;
            const rect = camera.getBounds();
            if (rect.x !== expected.x || rect.y !== expected.y || rect.width !== expected.width || rect.height !== expected.height) unlink();
        };
        const follow = () => {
            if (ownedKey(parent, camera) !== key || ownedKey(parent, stream) !== streamKey) return unlink();
            // An existing child follows the owner's fullscreen resize. Only
            // move the camera, and leave it alone during its own fullscreen.
            if (stream.isMinimized() || !available(camera)) return;
            const rect = stream.getBounds();
            // Shrink oversized popouts proportionally, keeping a smaller webcam
            // at its original size when the stream grows again.
            const [minWidth, minHeight] = camera.getMinimumSize?.() ?? [0, 0];
            const minimum = Math.max(Math.max(180, minWidth) / source.width, Math.max(100, minHeight) / source.height);
            const scale = Math.max(minimum, Math.min(1, rect.width * 0.4 / source.width, rect.height * 0.4 / source.height));
            const width = Math.round(source.width * scale), height = Math.round(source.height * scale);
            if (width > rect.width || height > rect.height) return unlink();
            placing = true;
            try {
                splitOrigins.delete(camera);
                camera.setBounds({ x: rect.x + (right ? rect.width - width : 0), y: rect.y + (bottom ? rect.height - height : 0), width, height });
                expected = camera.getBounds();
            } catch { unlink(); }
            finally { placing = false; }
        };
        function unlink() {
            release = undefined;
            state.stream = undefined;
            // A share can shrink between two snapshots. The last bounds we
            // applied distinguish a drag away from a manual camera resize.
            state.detachedFrom = { left: expected.x, top: expected.y, width: expected.width, height: expected.height };
            stream.removeListener("move", follow);
            stream.removeListener("resize", follow);
            stream.removeListener("restore", follow);
            camera.removeListener("restore", follow);
            camera.removeListener("move", moved);
            camera.removeListener("resize", moved);
            stream.removeListener("close", unlink);
            stream.removeListener("closed", unlink);
            if (!camera.isDestroyed() && camera.getParentWindow() === stream) {
                try { camera.setParentWindow(null); } catch { /* Window teardown already started. */ }
            }
        }
        // A non-modal child stays above this stream without changing either
        // window's global Pin preference. Unlink before the owner closes.
        try { camera.setParentWindow(stream); } catch { return; }
        release = unlink;
        state.stream = stream;
        stream.on("move", follow);
        stream.on("resize", follow);
        stream.on("restore", follow);
        camera.on("restore", follow);
        camera.on("move", moved);
        camera.on("resize", moved);
        stream.on("close", unlink);
        stream.on("closed", unlink);
        follow();
    }
    const state: CameraSnap = {
        streams,
        dispose() {
            release?.();
            camera.removeListener("will-move", start);
            camera.removeListener("moved", finish);
            camera.removeListener("closed", state.dispose);
        }
    };
    camera.on("will-move", start);
    camera.on("moved", finish);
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
        const origin = splitOrigins.get(win);
        const framed = origin && rect.x === origin.x && rect.y === origin.y;
        if (origin && !framed) splitOrigins.delete(win);
        const border = framed ? 1 : 0;
        const snap = cameraSnaps.get(parent)?.cameras.get(win);
        windows.push({
            key, id: win.id, full: win.isFullScreen(), pinned: win.isAlwaysOnTop(), minimized: win.isMinimized(),
            ...(snap?.stream ? { attached: true } : snap?.detachedFrom && { detachedFrom: snap.detachedFrom }),
            display: screen.getDisplayMatching(rect).id,
            area: { left: rect.x - border, top: rect.y, width: rect.width + 2 * border, height: rect.height + border }
        });
    }
    return {
        build: "SW_NATIVE_129_RELEASE",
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

export function pin(event: IpcMainInvokeEvent, key: string, id: number, value: boolean) {
    const win = target(event, key, id);
    if (typeof value !== "boolean") throw Error("Invalid pin state.");
    if (win.isAlwaysOnTop() !== value) win.setAlwaysOnTop(value);
    return win.isAlwaysOnTop();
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

// Chromium can forward invisible margins between resizeTo and moveTo.
// Recompute the cell on the selected display and commit position and size together.
export function split(event: IpcMainInvokeEvent, key: string, id: number, display: number, cell: Split) {
    const win = target(event, key, id);
    const destination = screen.getAllDisplays().find(d => d.id === display);
    if (!destination || win.isFullScreen() || win.isMinimized()) return false;
    const { x, y, width, height } = destination.workArea;
    const area = splitCell({ left: x, top: y, width, height }, cell);
    if (!valid(area)) return false;
    // The helper is called for Chromium's extended margins. For a frameless
    // popout Windows paints a further one-DIP edge outside getBounds() on
    // the left, right and bottom. Keep that edge inside the assigned cell.
    const rect = win.getBounds(), content = win.getContentBounds();
    // Rounding on a scaled source can differ by one DIP on each edge.
    const border = Math.abs(content.width - rect.width) <= 2 && Math.abs(content.height - rect.height) <= 2 ? 1 : 0;
    // valid(area) checks the painted minimum, including this border.
    const origin = { x: area.left + border, y: area.top };
    const bounds = { ...origin, width: area.width - 2 * border, height: area.height - border };
    const [minWidth, minHeight] = win.getMinimumSize?.() ?? [0, 0];
    if (bounds.width < minWidth || bounds.height < minHeight) return false;
    const crossing = screen.getDisplayMatching(rect).scaleFactor !== destination.scaleFactor;
    if (win.isMaximized()) win.unmaximize();
    win.setBounds(bounds);
    // Windows can synchronously rescale the first write using the old DPI.
    // Reassert the size once on arrival, before a later drag can intervene.
    if (crossing) {
        const actual = win.getBounds();
        if (screen.getDisplayMatching(actual).id === display &&
            (actual.width !== bounds.width || actual.height !== bounds.height)) win.setBounds(bounds);
    }
    if (border) splitOrigins.set(win, origin);
    else splitOrigins.delete(win);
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
