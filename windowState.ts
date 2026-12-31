// SPDX-License-Identifier: GPL-3.0-or-later

import { ChannelRTCStore, FluxDispatcher, PopoutActions, PopoutWindowStore } from "@webpack/common";

import { type Area, type CameraCorner, sameArea, type Slot, type Split, type Tile } from "./layout";
import { fault } from "./runtime";

export const bar = '[data-popout-root] :is([class^="popout_"],[class*=" popout_"]) > :is([class^="titleBar_"],[class*=" titleBar_"])';
export const grip = "vc-stream-windows-grip";
export function borderlessCSS(compact: boolean, full = false) {
    return `
        ${bar} {
            display: ${compact ? "none" : "flex"} !important;
            flex-shrink: 0 !important; min-height: 28px !important;
            margin: 8px 8px 0 !important; width: auto !important;
            -webkit-app-region: drag !important; app-region: drag !important;
        }
        ${bar} :is(button, a, input, [role="button"], [class*="winButton"]) {
            -webkit-app-region: no-drag !important; app-region: no-drag !important;
        }
        #${grip} {
            position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
            width: min(144px, 48vw); height: 22px; border-radius: 11px;
            background: rgb(20 22 28 / 75%); z-index: 2147483646;
            display: grid; place-items: center; user-select: none;
            -webkit-app-region: drag; app-region: drag;
        }
        #${grip}[data-sw-idle="true"] {
            opacity: 0; pointer-events: none;
            -webkit-app-region: no-drag; app-region: no-drag;
        }
        #${grip}::before {
            content: ""; width: 45%; height: 4px; border-radius: 2px;
            background: rgb(255 255 255 / 80%);
        }
        ${compact ? "" : `html:has(${bar}) #${grip} { display: none !important; }`}
        ${full ? `${bar}, #${grip} { display: none !important; }` : ""}
        html:has(:fullscreen) ${bar}, html:has(:fullscreen) #${grip} { display: none !important; }
    `;
}
export function rendererBounds(w: Window): Area {
    return { left: w.screenX, top: w.screenY, width: w.outerWidth, height: w.outerHeight };
}
// Chromium can include invisible frame margins or freeze coordinates while
// covered. Use Electron's rectangle until the renderer observes another move.
export type WindowMeasurement = DesktopWindow & { observed: Area; screen?: Area; };
export const nativeWindows = new WeakMap<Window, WindowMeasurement>();
function measurement(w: Window, raw: Area) {
    const state = nativeWindows.get(w);
    if (state?.area && (sameArea(raw, state.observed) || liveDocument(w)?.hidden)) return state;
}
export function bounds(w: Window): Area {
    const raw = rendererBounds(w);
    return measurement(w, raw)?.area ?? raw;
}
export function windowArea(w: Window): Area {
    return measurement(w, rendererBounds(w))?.screen ?? workArea(w.screen);
}
export function windowPlacement(w: Window) {
    const raw = rendererBounds(w), state = measurement(w, raw);
    return { area: state?.area ?? raw, screen: state?.screen ?? workArea(w.screen) };
}

export function sameValues(before: readonly unknown[], after: readonly unknown[]) {
    return before.length === after.length && before.every((value, i) => value === after[i]);
}

// One synchronous refresh can consult the same Screen for recovery, layout,
// display changes and snapping. Never retain measurements across refreshes.
let areas: Map<Screen, Area> | undefined;
export function measureScreens(refresh: () => void) {
    const previous = areas;
    areas = new Map();
    try { refresh(); } finally { areas = previous; }
}
export function workArea(s: Screen): Area {
    const cached = areas?.get(s);
    if (cached) return cached;
    const display = s as Screen & { availLeft?: number; availTop?: number; left?: number; top?: number; };
    const area = { left: display.availLeft ?? display.left ?? 0, top: display.availTop ?? display.top ?? 0,
        width: s.availWidth, height: s.availHeight };
    areas?.set(s, area);
    return area;
}
// Vencord and Equicord expose userplugin native methods through the preload.
// Keep IDs in memory only. Portable layouts contain rectangles, never IDs.
export type DesktopWindow = {
    key: string; id: number; full: boolean; pinned?: boolean;
    supportsStreamWindowSplit?: boolean; splitBorder?: number; minimized?: boolean; area?: Area; display?: number; attached?: boolean; overlay?: CameraCorner; overlayHost?: number; detachedFrom?: Area; detachment?: number;
};
type Desktop = {
    snapshot(keys: string[], cameras?: string[]): Promise<{ displays: (Area & { id: number; scaleFactor?: number; })[]; windows: DesktopWindow[]; }>;
    // A rollback or manual gesture returns null. Only an ordinary miss can use moveTo.
    move(key: string, id: number, display: number): Promise<boolean | null>;
    alignStreamWindowEdges?(key: string, id: number, display: number, peers: { key: string; frame: boolean; }[]): Promise<boolean | null>;
    split?(key: string, id: number, display: number, cell: Split, resizeFrame?: boolean): Promise<boolean>;
    rememberBounds?(key: string, id: number): Promise<{ token: number; display: number; area: Area; raw?: Area; } | undefined>;
    restoreBounds?(key: string, id: number, display: number, token: number): Promise<boolean>;
    pin?(key: string, id: number, value: boolean): Promise<boolean>;
    dockCamera?(key: string, id: number, streamKey: string, streamId: number, corner: CameraCorner,
        restore?: "pair" | "camera"): Promise<boolean>;
    fullscreen(key: string, id: number, full: boolean): Promise<boolean | { full: boolean; changed: boolean; }>;
    manager?(open: boolean, keys: string[]): Promise<void>;
    detach?(): Promise<void>;
};
export function desktop(): Desktop | undefined {
    if (typeof VencordNative === "undefined") return;
    return VencordNative.pluginHelpers?.StreamWindows as unknown as Desktop | undefined;
}
export function titleVisible(area: Area, screens: Area[]) {
    return screens.some(s => area.left < s.left + s.width - 40 && area.left + area.width > s.left + 40
        && area.top >= s.top && area.top < s.top + s.height - 24);
}

// A late arrival and a replacement can share a key. Grids and opening
// polls keep the original request so they never act on its replacement.
export type Opening = {
    tile: Tile;
    hasPlan: boolean;
    cancelled?: boolean;
    deadline?: number;
    arrival?: { w: Window; doc: Document; };
};
export const pending = new Map<string, Opening>();

export const tracked = new Map<string, {
    tile: Tile;
    w: Window;
    doc: Document;
    historyCancelled?: boolean;
    syncFullscreen: () => void;
    dispose: (refresh?: boolean) => void;
}>();

// These actions come from Discord's own call-tile menu. Never dispatch
// STREAM_WATCH or request a second connection to a stream.
export function dispatch(type: string, data: Record<string, unknown>) {
    if (typeof FluxDispatcher?.dispatch !== "function") return;
    try { return FluxDispatcher.dispatch({ type, ...data } as Parameters<typeof FluxDispatcher.dispatch>[0]); }
    catch (error) { fault("dispatch"); throw error; }
}

export function participant(tile: Tile) {
    return { channelId: tile.channelId, participantId: tile.participantId };
}

export function liveDocument(w: Window) {
    try { return w.closed ? undefined : w.document ?? undefined; }
    catch { return undefined; } // Electron may detach the window before its store updates.
}

// Discord may keep a closing window in its store for several renders.
// A new window with the same stream key must still be usable immediately.
export let returning = new WeakSet<Window>();
export function storedWindow(tile: Tile) {
    try {
        return PopoutWindowStore?.getWindow?.(tile.key);
    } catch { fault("getWindow"); return undefined; }
}
export function getWindow(tile: Tile) {
    const w = storedWindow(tile);
    return w && !returning.has(w) && liveDocument(w) ? w : undefined;
}

export function poppedOut(tile: Tile) {
    try { return ChannelRTCStore?.isParticipantPoppedOut?.(tile.channelId, tile.participantId); }
    catch { fault("isParticipantPoppedOut"); return false; }
}

// A confirmed closed window can outlive the watch in Discord's RTC flags.
// Keep only its identity until the next window request or call change.
export const stalePopouts = new Map<string, Tile>();

export function detached(tile: Tile, window: Window | null = getWindow(tile) ?? null) {
    return pending.has(tile.key) || !!window ||
        (stalePopouts.get(tile.key)?.ownerId !== tile.ownerId && poppedOut(tile));
}

export const firstBounds = new WeakMap<Window, Area>();

export const pinned = new Map<string, boolean>();

export function storePin(t: Tile) {
    const store = PopoutWindowStore as unknown as { isAlwaysOnTop?(key: string): boolean; };
    try { return PopoutWindowStore.getIsAlwaysOnTop?.(t.key) ?? store.isAlwaysOnTop?.(t.key); }
    catch { return undefined; }
}
export function requestPin(t: Tile, value: boolean) {
    try {
        if (typeof PopoutActions !== "undefined" && PopoutActions?.setAlwaysOnTop) {
            PopoutActions.setAlwaysOnTop(t.key, value);
            return true;
        }
        if (!FluxDispatcher?.dispatch) return false;
        dispatch("POPOUT_WINDOW_SET_ALWAYS_ON_TOP", { key: t.key, alwaysOnTop: value });
        return true;
    } catch { return false; } // The desktop helper can still pin this popout.
}

// Completion belongs to this particular Apply, never to a persisted slot.
export type LayoutRequest = {
    automaticPin?(tile: Tile): boolean;
    placed?(tile: Tile, w: Window): void;
    current(): boolean;
    recheck(): void;
    complete(placed: boolean): void;
};
export const planned = new Map<string, { slot: Slot; request?: LayoutRequest; waiting?: Window; mounted?: Document; }>();
export const initialized = new WeakSet<Window>();

export function clearReturning() { returning = new WeakSet(); }
