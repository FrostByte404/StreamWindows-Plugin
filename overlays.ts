// SPDX-License-Identifier: GPL-3.0-or-later

import { createRoot, React } from "@webpack/common";

import { type Model } from "./controller";
import { type Tile } from "./layout";
import { profile } from "./profiles";
import { invalidate, later, timers } from "./runtime";
import { StreamSurface } from "./ui";
import { sameValues } from "./windowState";

export type Popout = { tile: Tile; w: Window; doc: Document; };
type Layer = {
    root: ReturnType<typeof createRoot>;
    observer?: MutationObserver;
    signature: unknown[];
    dirty: boolean;
    expected: string[];
    popout?: Popout;
};

// Each root owns only a portal. Discord keeps ownership of the host and
// its children. Detaching the server list or a sibling cannot unmount it.
const layers = new Map<HTMLElement, Layer>();

function dropLayer(host: HTMLElement) {
    const layer = layers.get(host);
    if (!layer) return;
    layers.delete(host);
    layer.observer?.disconnect();
    try { layer.root.unmount(); } catch { /* The document may already be gone. */ }
}

export function clearLayers() {
    for (const host of layers.keys()) dropLayer(host);
}

export function syncLayers(m: Model, hosts: HTMLElement[], windows: Iterable<Popout>, refresh: () => void) {
    if (!m.active) return clearLayers();
    const keep = new Set<HTMLElement>();
    const config = m.config;
    const button = config.button ? (config.shortcuts ? m.profile.keys.manager : "visible") : "";
    function render(host: HTMLElement, popout?: Popout) {
        if (host.isConnected === false) return;
        keep.add(host);
        let layer = layers.get(host);
        if (layer?.dirty || layer?.popout?.w !== popout?.w || layer?.popout?.tile.key !== popout?.tile.key) {
            dropLayer(host);
            layer = undefined;
        }
        if (!layer) {
            const root = createRoot(new DocumentFragment());
            layer = { root, popout, signature: [], dirty: false, expected: [] };
            layers.set(host, layer);
            // Watch only this control layer for removal, never the video's subtree.
            if (typeof MutationObserver !== "undefined" && host.ownerDocument) {
                const current = layer;
                current.observer = new MutationObserver(records => {
                    for (const record of records) {
                        if (Array.from(record.removedNodes).includes(host)) {
                            current.dirty = true;
                            refresh();
                            return;
                        }
                        for (const node of Array.from(record.addedNodes)) {
                            if ((node as Element).matches?.(".vc-sw-layer"))
                                current.observer?.observe(node, { childList: true });
                        }
                        if (Array.from(record.removedNodes).some(node =>
                            (node as Element).matches?.(".vc-sw-layer") ||
                            current.expected.some(selector => (node as Element).matches?.(selector)))) {
                            current.dirty = true;
                            refresh();
                            return;
                        }
                    }
                });
                current.observer.observe(host, { childList: true });
                if (popout && host.parentElement) current.observer.observe(host.parentElement, { childList: true });
            }
        }
        const signature: unknown[] = [button];
        if (popout) {
            signature.push(config.borderless, config.compactBar, config.floating, m.fullScreen(popout.w), m.expanded(popout.w));
            if (config.floating) {
                signature.push(m.isPinned(popout.tile), m.profile.opacity, config.audio);
                if (config.audio && !popout.tile.camera) signature.push(m.level(popout.tile), m.mixing);
            }
        }
        if (sameValues(layer.signature, signature)) return;
        layer.signature = signature;
        layer.expected = button ? [".vc-sw-launch"] : [];
        if (popout && config.floating) layer.expected.push(".vc-sw-controls");
        if (popout && config.borderless) layer.expected.push("#vc-stream-windows-grip");
        layer.root.render(React.createElement(StreamSurface, { model: m, host, popout }));
    }
    if (button) for (const host of hosts) {
        try { render(host); } catch { dropLayer(host); }
    }
    for (const entry of windows) {
        try {
            const { w, doc } = entry;
            if (m.liveDocument(w) !== doc || !(button || config.floating || config.borderless || m.expanded(w) || m.fullScreen(w))) continue;
            const mount = doc.getElementById("app-mount");
            if (mount) render(mount, entry);
        } catch { /* One closing popout must not interrupt the other roots. */ }
    }
    for (const host of layers.keys()) if (!keep.has(host)) dropLayer(host);
}

// Recheck after Discord changes focus or closes a modal. Do not mark
// a brand new, uncommitted React root as missing during initial render.
export function checkLayers() {
    for (const [host, layer] of layers) {
        try {
            const node = host.querySelector?.(":scope > .vc-sw-layer");
            if (host.isConnected === false || (host.querySelector && (!node || layer.expected.some(selector => !node.querySelector(selector)))))
                layer.dirty = true;
        } catch { layer.dirty = true; }
    }
}

export function layerCounts() {
    let popoutLayers = 0, popoutButtons = 0, floatingBars = 0, inlineButtons = 0;
    for (const [host, layer] of layers) {
        try {
            const node = host.querySelector?.(":scope > .vc-sw-layer");
            if (!node) continue;
            const button = Number(!!node.querySelector(".vc-sw-launch"));
            if (layer.popout) {
                popoutLayers++;
                popoutButtons += button;
                if (node.querySelector(".vc-sw-controls")) floatingBars++;
            } else inlineButtons += button;
        } catch { /* Disconnected between reads. */ }
    }
    return { popoutLayers, popoutButtons, floatingBars, inlineButtons };
}

// Discord can replace the entire call layout without changing the RTC
// participants. Follow media mounts independently of the store updates.
const callTile = "[data-call-tile],[data-selenium-video-tile]";
const callView = '[class*="callContainer_"],[class*="videoGrid_"],[class*="pictureInPictureVideo_"]';
const videoFrame = '[class*="tile_"],[class*="tileSizer_"],[class*="videoWrapper_"]';
let inlineIds = new Set<string>();
export let inlineHosts: HTMLElement[] = [];
export let inlineObserver: MutationObserver | undefined;
let inlineTimer: number | undefined;

export function scanInline() {
    const hosts = new Set<HTMLElement>();
    const full = document.fullscreenElement;
    for (const media of document.querySelectorAll("video,canvas")) {
        let host = media.closest<HTMLElement>(callTile);
        if (!host) {
            // Focused views can omit the tile attributes. Keep this fallback
            // inside call UI so a chat attachment cannot gain controls.
            const scope = media.closest(callView);
            if (!scope || media.tagName !== "VIDEO") continue;
            host = media.closest<HTMLElement>(videoFrame);
            if (!host || !scope.contains(host)) host = media.parentElement;
        }
        if (!host) continue;
        const owner = host.getAttribute("data-selenium-video-tile");
        if (owner && !inlineIds.has(owner)) continue;
        // The browser only paints descendants of the fullscreen element.
        if (full && full !== media && full.contains(media) && !full.contains(host) && full instanceof HTMLElement)
            host = full;
        hosts.add(host);
    }
    if (hosts.size === inlineHosts.length && inlineHosts.every(host => hosts.has(host))) return;
    inlineHosts = [...hosts];
    invalidate();
}

function queueInline() {
    if (inlineTimer != null) return;
    inlineTimer = later(() => {
        inlineTimer = undefined;
        scanInline();
    }, 40);
}

export function stopInline() {
    if (inlineObserver) {
        inlineObserver.disconnect();
        inlineObserver = undefined;
        document.removeEventListener("fullscreenchange", queueInline);
    }
    if (inlineTimer != null) {
        window.clearTimeout(inlineTimer);
        timers.delete(inlineTimer);
        inlineTimer = undefined;
    }
    inlineIds.clear();
    inlineHosts = [];
}

export function syncInline(ids: Set<string>) {
    if (!ids.size || !profile.options.button || !IS_DISCORD_DESKTOP || typeof MutationObserver === "undefined")
        return stopInline();
    if (inlineObserver && ids.size === inlineIds.size && [...ids].every(id => inlineIds.has(id))) return;
    inlineIds = ids;
    if (!inlineObserver) {
        const hasMedia = (node: Node) => node instanceof Element && (node.matches("video,canvas") ||
            (node.childElementCount && !node.matches(".vc-sw-layer") && node.querySelector("video,canvas")));
        inlineObserver = new MutationObserver(records => {
            if (inlineTimer != null) return;
            for (const record of records) {
                if (record.type === "attributes" || Array.from(record.addedNodes).some(hasMedia) || Array.from(record.removedNodes).some(hasMedia))
                    return queueInline();
            }
        });
        inlineObserver.observe(document.documentElement, {
            subtree: true, childList: true, attributeFilter: ["data-call-tile", "data-selenium-video-tile"]
        });
        document.addEventListener("fullscreenchange", queueInline);
    }
    scanInline();
}
