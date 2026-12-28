// SPDX-License-Identifier: GPL-3.0-or-later
// Loaded by the desktop plugin IPC map. Never accept coordinates, executable
// code or a free-standing BrowserWindow ID from the renderer.
import { BrowserWindow, type IpcMainInvokeEvent, screen, type WebContents } from "electron";

import type { DesktopWindow } from "./windowState";

const prefix = "DISCORD_CALL_TILE_POPOUT_";
const observed = new WeakMap<WebContents, () => void>();
const children = new WeakMap<BrowserWindow, { parent: WebContents; key: string; }>();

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
        windows.push({
            key, id: win.id, full: win.isFullScreen(), pinned: win.isAlwaysOnTop(), minimized: win.isMinimized(),
            display: screen.getDisplayMatching(rect).id,
            area: { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
        });
    }
    return {
        build: "SW_NATIVE_124_RELEASE",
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
