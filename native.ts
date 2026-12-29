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
    observed.get(event.sender)?.();
    observed.delete(event.sender);
}

// The opener also covers popouts that predate enabling the plugin.
function match(parent: WebContents, keys: string[]) {
    const wanted = new Set(keys.filter(k => typeof k === "string" && k.startsWith(prefix)));
    const found = new Map<string, BrowserWindow | null>();
    for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        const wc = win.webContents;
        if (wc === parent || wc.isDestroyed() || wc.session !== parent.session) continue;
        const known = children.get(win);
        if (known ? known.parent !== parent : wc.opener !== parent.mainFrame) continue;
        if (wc.mainFrame.origin !== parent.mainFrame.origin) continue;
        const key = known?.key ?? wc.mainFrame.name;
        if (wanted.has(key)) found.set(key, found.has(key) ? null : win);
    }
    return found;
}

export function snapshot(event: IpcMainInvokeEvent, keys: string[]) {
    const windows: DesktopWindow[] = [];
    const parent = parentOf(event);
    observe(parent);
    if (keys.length) for (const [key, win] of match(parent, keys)) {
        if (!win) continue;
        const rect = win.getBounds();
        const origin = splitOrigins.get(win);
        const framed = origin && rect.x === origin.x && rect.y === origin.y;
        if (origin && !framed) splitOrigins.delete(win);
        const border = framed ? 1 : 0;
        windows.push({
            key, id: win.id, full: win.isFullScreen(), pinned: win.isAlwaysOnTop(), minimized: win.isMinimized(),
            display: screen.getDisplayMatching(rect).id,
            area: { left: rect.x - border, top: rect.y, width: rect.width + 2 * border, height: rect.height + border }
        });
    }
    return {
        build: "SW_NATIVE_128_RELEASE",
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
