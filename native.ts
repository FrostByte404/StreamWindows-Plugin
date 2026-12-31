// SPDX-License-Identifier: GPL-3.0-or-later
// Loaded by the desktop plugin IPC map. Never accept coordinates, executable
// code or a free-standing BrowserWindow ID from the renderer.
import { BrowserWindow, type IpcMainInvokeEvent, screen, systemPreferences, type WebContents } from "electron";

import { type Area, type CameraCorner, cameraCorners, grid, maxGridCount, snapArea, type Split, template, valid } from "./layout";
import type { DesktopWindow } from "./windowState";

const prefix = "DISCORD_CALL_TILE_POPOUT_";
const observed = new WeakMap<WebContents, () => void>();
const children = new WeakMap<BrowserWindow, { parent: WebContents; key: string; }>();
// Only splits with a Windows frame outside the client need this conversion.
// Keep the origin, never the requested size, so a later resize stays observable.
const splitOrigins = new WeakMap<BrowserWindow, { x: number; y: number; border: number; }>();
// Windows 11 can show the desktop through two translucent resize borders,
// even when their DWM rectangles touch. Keep video and hit regions separate.
type TileEdge = { parent: WebContents; previous: boolean | string | null; width: number; height: number; };
const edges = new WeakMap<BrowserWindow, TileEdge>();
function edgeFits(edge: TileEdge, rect: Electron.Rectangle) {
    return Math.abs(edge.width - rect.width) <= 1 && Math.abs(edge.height - rect.height) <= 1;
}
function originalAccent(color: string | boolean) {
    // Electron 44 reports the inherited accent as RGB, even when inactive.
    // Replaying that color explicitly would force a permanent blue outline.
    const system = systemPreferences?.getAccentColor?.().slice(0, 6);
    return color === true || (system && color && color.toLowerCase() === "#" + system.toLowerCase()) ? null : color;
}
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
        const edge = edges.get(win), color = win.getAccentColor();
        const previous = edge && color === "#000000" ? edge.previous : originalAccent(color);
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
        for (const [win, pin] of pendingLevels) if (pin.parent === parent) cancelLevel(win);
        for (const win of BrowserWindow.getAllWindows()) {
            if (edges.get(win)?.parent === parent) releaseEdge(win);
            if (savedBounds.get(win)?.parent === parent) savedBounds.delete(win);
        }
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
    try {
        if (win.isDestroyed() || parent.isDestroyed()) return;
        const wc = win.webContents;
        if (wc === parent || wc.isDestroyed() || wc.session !== parent.session) return;
        const known = children.get(win);
        if (known ? known.parent !== parent : wc.opener !== parent.mainFrame) return;
        const frame = wc.mainFrame;
        if (frame.origin !== parent.mainFrame.origin) return;
        return known?.key ?? frame.name;
    } catch {
        // Electron can dispose a frame between the liveness and origin checks.
        // A window whose ownership cannot be verified is never a target.
        return;
    }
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
    let raised = false, active = true;
    let activation: ReturnType<typeof setTimeout> | undefined;
    const update = (windows: Iterable<BrowserWindow | null>) => {
        if (!active || main.isDestroyed() || main.isMinimized()) return;
        const a = main.getBounds();
        const covers = [...windows].some(win => {
            if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isAlwaysOnTop()) return false;
            const b = win.getBounds();
            return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        });
        if (covers && !main.isAlwaysOnTop()) {
            setTopmost(main, true);
            raised = !main.isDestroyed() && main.isAlwaysOnTop();
        } else if (!covers && raised) {
            setTopmost(main, false);
            raised = false;
        }
    };
    function release() {
        if (activation != null) clearTimeout(activation);
        active = false;
        if (!raised || main.isDestroyed()) return false;
        raised = false;
        setTopmost(main, false);
        return true;
    }
    function focus() {
        if (active || !main.isFocused()) return;
        active = true;
        managers.get(parent)?.raise();
    }
    function blur() {
        if (!release()) return;
        // Windows can put the demoted manager above the window that just
        // gained focus. Let activation finish, then restore only its Z order.
        setTimeout(() => {
            if (main.isDestroyed() || !observed.has(parent) || active || managers.get(parent)?.stop !== stop) return;
            const next = BrowserWindow.getFocusedWindow();
            if (!next || next === main || next.isDestroyed() || !next.isVisible() || next.isMinimized() || next.isAlwaysOnTop()) return;
            next.moveTop();
            liftCameras(parent, next);
        }, 0);
    }
    function stop() {
        managers.delete(parent);
        unwatchMain();
        unwatchParent();
        release();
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
            if (!active) return;
            update(match(parent, currentKeys).values());
            if (!main.isDestroyed() && main.isVisible() && !main.isMinimized() && main.isFocused()) main.moveTop();
        }
    });
    const unwatchMain = listen(main, { focus, blur, closed: stop });
    const unwatchParent = onRendererEnd(parent, stop);
    try {
        update(match(parent, keys).values());
        main.moveTop();
        main.focus();
        // Foreground activation can arrive after focus() returns. Give it
        // time to settle, but never leave a denied request on top indefinitely.
        if (!main.isFocused() && managers.get(parent)?.stop === stop) {
            activation = setTimeout(() => {
                if (main.isDestroyed() || !main.isFocused()) release();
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
    layout?: CameraCorner;
    dock(stream: BrowserWindow, streamKey: string, corner: CameraCorner, align: boolean): boolean;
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
    if (!value && !win.isAlwaysOnTop()) return;
    // Electron reapplies its default behind-taskbar placement on activation.
    // That can silently drop a pin after a successful readback. Set the level
    // even when Discord already set the flag, and verify the result once.
    const apply = () => value ? win.setAlwaysOnTop(true, "pop-up-menu") : win.setAlwaysOnTop(false);
    apply();
    if (retry && !win.isDestroyed() && win.isAlwaysOnTop() !== value) apply();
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
        } catch {
            // A closing camera can reject a level change. Leave a borrowed
            // pin eligible for the final retry without blocking teardown.
            if (final) state.borrowed = false;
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
        attach(closest.stream, closest.streamKey, closest.right, closest.bottom);
    }
    function attach(stream: BrowserWindow, streamKey: string, right: boolean, bottom: boolean, align = true) {
        const source = camera.getBounds();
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
                    const inset = a.x - rect.x;
                    const sameSides = inset === b.x - expected.x;
                    const outer = expected.x + expected.width - rect.x - rect.width;
                    const dx = !right ? 0 : sameSides ? b.x + b.width - a.x - a.width : outer;
                    const dy = !bottom ? 0 : Math.min(expected.y + expected.height - rect.y - rect.height,
                        Math.max(0, b.y + b.height - a.y - a.height));
                    // A two-DIP content error can round to three on the outer frame.
                    const roundedFrame = sameSides && Math.abs(dx) === 2 && Math.abs(outer - dx) === 1;
                    if ((!dx && !dy) || Math.abs(dx) > 3 || Math.abs(dy) > 2 || (right && Math.abs(outer) > 2 && !roundedFrame)) return;
                    // Keep corrections within two DIP even if the rounded
                    // content and exterior disagree by an extra pixel.
                    const left = x - Math.max(-2, Math.min(2, dx));
                    camera.setBounds({ x: left, y: y - dy, width, height });
                    expected = camera.getBounds();
                    // At 125% a one-DIP step can widen the window by one DIP,
                    // leaving its content edge exactly where it was.
                    if (sameSides && dx === 1 && expected.x === left) {
                        const after = camera.getContentBounds();
                        if (after.x - left === inset && after.x + after.width === b.x + b.width) {
                            camera.setBounds({ x: left - 1, y: y - dy, width, height });
                            expected = camera.getBounds();
                        }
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
            state.layout = undefined;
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
        // Apply has verified both cells. Undoing a camera-only split can
        // rejoin a share that has moved since the camera was last attached.
        if (align) restored();
        else lift();
    }
    const state: CameraSnap = {
        streams,
        dock(stream, streamKey, corner, align) {
            if (state.gesture) return false;
            release?.();
            state.layout = corner;
            attach(stream, streamKey, corner.endsWith("right"), corner.startsWith("Bottom"), align);
            return state.stream === stream;
        },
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

function cameraGroup(parent: WebContents) {
    const existing = cameraSnaps.get(parent);
    if (existing) return existing.cameras;
    const cameras = new Map<BrowserWindow, CameraSnap>();
    const stop = () => {
        unwatch();
        cameras.forEach(item => item.dispose());
        cameraSnaps.delete(parent);
    };
    const unwatch = onRendererEnd(parent, stop);
    cameraSnaps.set(parent, { cameras, stop });
    return cameras;
}

function syncCameraSnaps(parent: WebContents, windows: Map<string, BrowserWindow | null>, cameras: string[]) {
    if (!Array.isArray(cameras) || cameras.some(k => typeof k !== "string" || !k.startsWith(prefix)))
        return stopCameraSnaps(parent);
    const keys = new Set(cameras);
    const active = cameraSnaps.get(parent)?.cameras;
    if (!keys.size && !active) return;
    const streams = new Map<BrowserWindow, string>(), webcams = new Map<BrowserWindow, string>();
    for (const [key, win] of windows) {
        if (!win) continue;
        if (keys.has(key) || active?.get(win)?.layout) webcams.set(win, key);
        else streams.set(win, key);
    }
    if (!streams.size || !webcams.size) return stopCameraSnaps(parent);
    const snaps = cameraGroup(parent);
    for (const [cam, item] of snaps) if (!webcams.has(cam)) {
        item.dispose();
        snaps.delete(cam);
    }
    for (const [cam, key] of webcams) {
        const existing = snaps.get(cam);
        if (existing && (!existing.stream || streams.has(existing.stream))) {
            existing.streams = keys.has(key) ? streams : new Map();
            existing.settlePin();
            continue;
        }
        existing?.dispose();
        if (keys.has(key)) snaps.set(cam, watchCamera(parent, key, cam, streams));
        else snaps.delete(cam);
    }
}

// Unlike a drag, an explicit layout can follow a share with Snap to edges off.
// Validate both windows again after the asynchronous placement checks.
export function dockCamera(event: IpcMainInvokeEvent, key: string, id: number, streamKey: string, streamId: number, corner: CameraCorner,
    restore?: "pair" | "camera") {
    if (key === streamKey || !cameraCorners.includes(corner)) return false;
    const camera = target(event, key, id), stream = target(event, streamKey, streamId);
    if (!available(camera) || !available(stream) || camera.isMaximized() || camera.getParentWindow()) return false;
    if (restore !== "pair" && restore !== "camera" && !camera.isAlwaysOnTop()) return false;
    const snaps = cameraGroup(event.sender);
    if (snaps.has(stream) || [...snaps.values()].some(s => s.stream === camera)) return false;
    let state = snaps.get(camera);
    if (!state) {
        state = watchCamera(event.sender, key, camera, new Map());
        snaps.set(camera, state);
    }
    return state.dock(stream, streamKey, corner, restore === "camera");
}

function windowArea(rect: Electron.Rectangle, border: number) {
    return { left: rect.x - border, top: rect.y, width: rect.width + 2 * border, height: rect.height + border };
}

export function snapshot(event: IpcMainInvokeEvent, keys: string[], cameras: string[] = []) {
    const windows: DesktopWindow[] = [];
    const parent = parentOf(event);
    if (!Array.isArray(keys)) throw Error("Invalid window keys.");
    observe(parent);
    const matches = keys.length ? match(parent, keys) : new Map<string, BrowserWindow | null>();
    // With edge snapping off, a drag can retire the last layout watcher.
    // Keep its final resize baseline for this snapshot, without keeping listeners.
    const active = cameraSnaps.get(parent)?.cameras;
    const retiring = !cameras?.length && active?.size ? new Map(active) : undefined;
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
        if (edge && !full && !minimized && (!framed || !edgeFits(edge, rect)))
            releaseEdge(win);
        const border = framed ? origin.border : 0;
        const snap = cameraSnaps.get(parent)?.cameras.get(win) ?? retiring?.get(win);
        windows.push({
            key, id: win.id, ...(supportsStreamWindowSplit && { supportsStreamWindowSplit }),
            ...(border && { splitBorder: border }), full, pinned: !snap?.borrowed && win.isAlwaysOnTop(), minimized,
            // Suppress automatic aspect correction until a native resize ends.
            // During a move the grip still needs to see a manual drag.
            ...(snap?.stream && !snap.stream.isDestroyed() && snap.gesture !== "move" ? { attached: true, ...(snap.layout && { overlay: snap.layout, overlayHost: snap.stream.id }) } : snap?.detachedFrom && { detachedFrom: snap.detachedFrom, detachment: snap.detachment }),
            display: screen.getDisplayMatching(rect).id,
            area: windowArea(rect, border)
        });
    }
    managers.get(parent)?.update(matches);
    return {
        build: "SW_NATIVE_132_RELEASE_2",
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

// Reapplying Windows' topmost level can raise a share without a flag
// change, so both the initial and delayed writes need the same ordering.
function restack(parent: WebContents, win: BrowserWindow) {
    liftCameras(parent, win);
    cameraSnaps.get(parent)?.cameras.get(win)?.lift?.();
    managers.get(parent)?.raise();
}

const pendingLevels = new Map<BrowserWindow, { parent: WebContents; timer: ReturnType<typeof setTimeout>; }>();
function cancelLevel(win: BrowserWindow) {
    const pending = pendingLevels.get(win);
    if (pending) clearTimeout(pending.timer);
    pendingLevels.delete(win);
}

export function pin(event: IpcMainInvokeEvent, key: string, id: number, value: boolean) {
    const win = target(event, key, id);
    if (typeof value !== "boolean") throw Error("Invalid pin state.");
    const parent = event.sender;
    const snap = cameraSnaps.get(parent)?.cameras.get(win);
    if (snap) snap.borrowed = false;
    // An attached camera may immediately borrow the pin after a manual unpin.
    const retry = available(win) && (value || (!snap?.stream && win.isVisible()));
    cancelLevel(win);
    const late = value && !win.isAlwaysOnTop();
    setTopmost(win, value, retry);
    // If Discord missed the confirmation, its delayed write can reset the
    // level without changing the boolean. Settle once, never revive an unpin.
    if (late && observed.has(parent) && !win.isDestroyed() && win.isAlwaysOnTop()) {
        const timer = setTimeout(() => {
            pendingLevels.delete(win);
            try {
                if (available(win) && win.isAlwaysOnTop() && match(parent, [key]).get(key) === win) {
                    setTopmost(win, true, false);
                    restack(parent, win);
                }
            } catch { /* The popout or its renderer has already closed. */ }
        }, 350);
        pendingLevels.set(win, { parent, timer });
    }
    // On Windows, moveTop() can also show a hidden window.
    if (value && win.isVisible() && !win.isMinimized()) win.moveTop();
    restack(parent, win);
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

// DWM paints outside the frameless client. Scaled Windows resize frames
// need up to three DIP on the sides and bottom. The top is already flush.
function snapBorder(scale: number) {
    return scale > 1 ? 3 : 1;
}

// Renderer moveTo includes invisible margins. Even Electron setPosition
// writes the rounded size back to the window, so preserve the request.
export function alignStreamWindowEdges(event: IpcMainInvokeEvent, key: string, id: number, display: number,
    peers: { key: string; frame: boolean; }[]) {
    const win = target(event, key, id);
    const camera = cameraSnaps.get(event.sender)?.cameras.get(win);
    if (!available(win) || win.isMaximized() || camera?.stream || !Array.isArray(peers)) return false;
    if (camera?.gesture) return null;
    const rect = win.getBounds(), current = screen.getDisplayMatching(rect);
    if (current.id !== display || splitBorder(win, rect, true) !== 1) return false;
    const others: Area[] = [];
    const frames = new Map(peers.map(p => [p?.key, p?.frame === true]));
    for (const [name, peer] of match(event.sender, [...frames.keys()])) {
        if (!peer || peer === win || !available(peer)) continue;
        const bounds = peer.getBounds();
        const border = splitBorder(peer, bounds, frames.get(name) === true);
        others.push(windowArea(bounds, border === 1 ? snapBorder(screen.getDisplayMatching(bounds).scaleFactor) : border));
    }
    const fractional = !Number.isInteger(current.scaleFactor);
    const last = roundedMoves.get(win);
    const reuse = fractional && last?.scale === current.scaleFactor &&
        Math.abs(rect.width - last.actual.width) <= 1 && Math.abs(rect.height - last.actual.height) <= 1;
    // getBounds rounds both edges outwards. The content height is a second
    // upper bound because there's no extra resize border along the top.
    const width = reuse ? last.requested.width : fractional ? rect.width - 1 : rect.width;
    const height = reuse ? last.requested.height : fractional ? Math.min(rect.height - 1, win.getContentBounds().height) : rect.height;
    const border = snapBorder(current.scaleFactor);
    const painted = windowArea({ ...rect, width, height }, border);
    const work = windowArea(current.workArea, 0);
    // The display origin and width can each round out by one DIP. The
    // desktop origin itself is exact, including a left screen ending at 0.
    if (fractional && work.left + work.width !== 0) work.width -= 2;
    const next = snapArea(painted, work, others);
    if (next.left === painted.left && next.top === painted.top) return false;
    const requested = { x: next.left + border, y: next.top, width, height };
    win.setBounds(requested);
    if (fractional) recordRoundedMove(win, current, requested, win.getBounds());
    return true;
}

// Fractional DPI can add a pixel to the reported size on every round trip.
// Reuse the requested size only while that exact arrival is still on screen.
const roundedMoves = new WeakMap<BrowserWindow, {
    requested: Electron.Rectangle; actual: Electron.Rectangle;
    display: number; scale: number; workArea: Electron.Rectangle;
}>();
const pendingMoves = new Map<BrowserWindow, { parent: WebContents; cancel(): void; }>();

function recordRoundedMove(win: BrowserWindow, display: Electron.Display, requested: Electron.Rectangle, actual: Electron.Rectangle) {
    roundedMoves.set(win, {
        requested: { ...requested }, actual: { ...actual },
        display: display.id, scale: display.scaleFactor, workArea: { ...display.workArea }
    });
}

function roundedRequest(win: BrowserWindow, display: Electron.Display, rect: Electron.Rectangle) {
    const last = roundedMoves.get(win);
    if (last && last.display === display.id && last.scale === display.scaleFactor &&
        sameBounds(last.workArea, display.workArea) && sameBounds(last.actual, rect) &&
        matchesBounds(rect, last.requested)) return last.requested;
}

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

// Windows activates a visible popout on both maximize and unmaximize.
// Only undo that immediate focus transfer from its own open manager.
function setMaximized(win: BrowserWindow, maximized: boolean) {
    const host = BrowserWindow.getFocusedWindow?.();
    const keep = host && managers.has(host.webContents) && ownedKey(host.webContents, win);
    if (maximized) win.maximize();
    else win.unmaximize();
    if (keep && !host.isDestroyed() && host.isVisible() && !host.isMinimized() && BrowserWindow.getFocusedWindow() === win)
        host.focus();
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
    const verify = crossing || !!onArrival;
    const previous = maximized && verify ? win.getNormalBounds() : rect;
    function rollback() {
        win.setBounds(previous);
        if (onArrival) {
            // Split completes synchronously. Move verifies its return below.
            if (!sameBounds(win.getBounds(), previous)) win.setBounds(previous);
            if (maximized) setMaximized(win, true);
        }
        return null;
    }
    const checks = verify ? new Set<() => void>() : undefined;
    roundedMoves.delete(win);
    if (checks) placementChecks.set(win, checks);
    try {
        if (maximized) setMaximized(win, false);
        win.setBounds(bounds);
        if (!verify) return true;
        // Windows can size the first write at the old DPI. Correct synchronously
        // on arrival so a later drag or layout always wins.
        const actual = win.getBounds();
        if (!crossing) {
            // Equal reported scales can hide a DPI change. Only refit a split
            // enlarged proportionally at its requested origin on the first write.
            // Ignore small size changes. Allow 1% skew for scaled resize margins.
            const sx = actual.width / bounds.width, sy = actual.height / bounds.height;
            if (sameBounds(actual, rect) || Math.min(sx, sy) < 1.05 || Math.abs(sx / sy - 1) > 0.01) return true;
        }
        // An inflated window can still overlap more of the old display.
        // Correct at the requested origin, but leave a delayed move alone.
        const atOrigin = Math.abs(actual.x - bounds.x) <= 1 && Math.abs(actual.y - bounds.y) <= 1;
        if (!atOrigin && (!crossing || screen.getDisplayMatching(actual).id !== destination.id)) return true;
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

// Apply can follow a resize before Chromium has observed the new frame.
// Keep the measured rectangle for verification. Replaying its rounded size
// would grow the popout, so also save the native write that produced it.
let nextUndo = 0;
const savedBounds = new WeakMap<BrowserWindow, {
    parent: WebContents; key: string; token: number; rect: Electron.Rectangle;
    display: number; scale: number; workArea: Electron.Rectangle; border: number; tiled: boolean;
    normal?: Electron.Rectangle; requested?: Electron.Rectangle;
}>();

export function rememberBounds(event: IpcMainInvokeEvent, key: string, id: number) {
    const win = target(event, key, id);
    if (!observed.has(event.sender) || !available(win)) return;
    const rect = win.getBounds(), display = screen.getDisplayMatching(rect);
    const origin = splitOrigins.get(win);
    const border = origin && origin.x === rect.x && origin.y === rect.y ? origin.border : 0;
    const edge = edges.get(win);
    const tiled = !!edge && !!border && edgeFits(edge, rect);
    const token = ++nextUndo;
    const normal = win.isMaximized() ? win.getNormalBounds() : undefined;
    savedBounds.set(win, {
        parent: event.sender, key, token, rect: { ...rect }, border, tiled,
        normal, requested: normal ? undefined : roundedRequest(win, display, rect),
        display: display.id, scale: display.scaleFactor, workArea: { ...display.workArea }
    });
    return { token, display: display.id, area: windowArea(rect, border), raw: border ? windowArea(rect, 0) : undefined };
}

export async function restoreBounds(event: IpcMainInvokeEvent, key: string, id: number, display: number, token: number) {
    const win = target(event, key, id), saved = savedBounds.get(win);
    if (!saved || saved.parent !== event.sender || saved.key !== key || saved.token !== token ||
        saved.display !== display || !available(win)) return false;
    const findDisplay = () => screen.getAllDisplays().find(d => d.id === display &&
        d.scaleFactor === saved.scale && sameBounds(d.workArea, saved.workArea));
    const destination = findDisplay();
    if (!destination) return false;
    savedBounds.delete(win);
    const { rect, border, tiled, normal } = saved;
    const before = normal || !Number.isInteger(destination.scaleFactor) ? win.getBounds() : undefined;
    const zoom = before ? destination.scaleFactor / screen.getDisplayMatching(before).scaleFactor : 1;
    let requested = normal ?? saved.requested ?? rect;
    if (!placeOnDisplay(win, destination, requested)) return false;
    if (before) {
        // Wait for a cross-DPI restore before maximizing or remembering
        // the rounded arrival. A gesture or a newer placement cancels it.
        const applied = win.getBounds();
        if (!matchesBounds(applied, requested) || screen.getDisplayMatching(applied).id !== display) {
            // A normal window may stay at its old bounds beyond the first
            // poll. Keep the renderer's roughly one-second arrival budget.
            let waits = normal ? 1 : 6;
            let actual: Electron.Rectangle;
            do {
                if (!await waitForMove(win, event.sender) || !available(win) || win.isMaximized() ||
                    match(event.sender, [key]).get(key) !== win || !findDisplay()) return false;
                actual = win.getBounds();
            } while (--waits && sameBounds(applied, before) && sameBounds(actual, before));
            if (screen.getDisplayMatching(actual).id !== display) return false;
            // Only correct a late arrival sized at the old DPI, once.
            if (!matchesBounds(actual, requested)) {
                if (zoom === 1 || !sameBounds(applied, before) || !matchesBounds(actual, requested, zoom)) return false;
                win.setBounds(requested);
                const corrected = win.getBounds();
                if (!matchesBounds(corrected, requested) || screen.getDisplayMatching(corrected).id !== display) return false;
            }
        } else if (!normal && !border && !saved.requested && zoom !== 1 &&
            applied.x === rect.x && applied.y === rect.y && !sameBounds(applied, before)) {
            // A manually sized window has no prior write to replay. Compensate
            // outward rounding once, synchronously, at the saved origin only.
            const dw = applied.width - rect.width, dh = applied.height - rect.height;
            if (dw >= 0 && dh >= 0 && (dw || dh)) {
                const width = rect.width - dw, height = rect.height - dh;
                const [minWidth, minHeight] = win.getMinimumSize?.() ?? [0, 0];
                if (width >= minWidth && height >= minHeight) {
                    requested = { ...rect, width, height };
                    win.setBounds(requested);
                }
            }
        }
        if (normal) setMaximized(win, true);
    }
    recordFrame(event.sender, win, rect, border, tiled, destination, normal ? undefined : requested);
    return true;
}

function recordFrame(parent: WebContents, win: BrowserWindow, rect: Electron.Rectangle, border: number, tiled: boolean,
    destination: Electron.Display, requested?: Electron.Rectangle) {
    // Record the rounded arrival once. A later resize must not shift the
    // baseline, and an asynchronous move may still report the old display.
    const actual = win.getBounds();
    if (requested && !Number.isInteger(destination.scaleFactor) && matchesBounds(actual, rect) &&
        matchesBounds(actual, requested) && !sameBounds(actual, requested))
        recordRoundedMove(win, destination, requested, actual);
    if (border && matchesBounds(actual, rect)) rect = actual;
    if (border) splitOrigins.set(win, { x: rect.x, y: rect.y, border });
    else splitOrigins.delete(win);
    if (tiled) tileEdge(parent, win, rect.width, rect.height);
    else releaseEdge(win);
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
        // A frameless resize border stays one DIP even when the first
        // inflated bounds temporarily disagree with the client size.
        if (border !== 1) border = splitBorder(win, actual, resizeFrame);
        bounds = frame(border);
        return bounds;
    })) return false;
    recordFrame(event.sender, win, bounds, border, !!border, destination, bounds);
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
    const size = roundedRequest(win, source, before) ?? before;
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
        if (maximized && canRestore() && matchesBounds(win.getBounds(), before)) setMaximized(win, true);
        return null;
    }
    const placed = placeOnDisplay(win, destination, requested);
    if (placed === null) return verifyReturn();
    if (!placed) return false;
    const applied = win.getBounds();
    if (!Number.isInteger(destination.scaleFactor) && matchesBounds(applied, requested) && !sameBounds(applied, requested))
        recordRoundedMove(win, destination, requested, applied);
    const current = await waitForMove(win, event.sender);
    if (!current) return current;
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return false;
    const actual = win.getBounds();
    // Only undo a late old-scale echo, never a different position or size.
    if (zoom !== 1 && sameBounds(applied, before) && !matchesBounds(actual, requested) &&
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
