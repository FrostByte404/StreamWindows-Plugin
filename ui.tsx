// SPDX-License-Identifier: GPL-3.0-or-later

import "./style.css";

import ErrorBoundary from "@components/ErrorBoundary";
import type { RenderModalProps } from "@vencord/discord-types";
import { React, ReactDOM, useState } from "@webpack/common";
import type { CSSProperties, ReactNode } from "react";

import type { Model } from "./controller";
import type { Action, Preset } from "./profiles";
import type { Popout } from "./overlays";
import type { Area, CameraCorner, Slot, Tile } from "./layout";

type Props = { model: Model; };
type StreamProps = Props & { tile: Tile; };
const mainPages = ["Streams", "Layouts"] as const;
const settingsPages = ["General", "Appearance", "Windows", "Automation", "Audio", "Shortcuts", "Advanced"] as const;
type Page = typeof mainPages[number];
type SettingsPage = typeof settingsPages[number];

function useModel(model: Model) {
    React.useSyncExternalStore(model.subscribe, model.revision);
}

function Row({ title, hint, children }: { title: string; hint?: string; children?: ReactNode; }) {
    return (
        <div className="vc-sw-row">
            <div><strong>{title}</strong>{hint && <small>{hint}</small>}</div>
            {children}
        </div>
    );
}

function ConfirmAction({ label, confirm, onConfirm }: { label: string; confirm: string; onConfirm(): void; }) {
    const [pending, setPending] = useState(false);
    const trigger = React.useRef<HTMLButtonElement>(null);
    React.useLayoutEffect(() => {
        if (pending) trigger.current?.parentElement?.scrollIntoView?.({ block: "nearest" });
    }, [pending]);
    function cancel() {
        setPending(false);
        trigger.current?.focus();
    }
    return <div className="vc-sw-actions" onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPending(false);
    }} onKeyDown={e => {
        if (pending && e.key === "Escape") {
            e.stopPropagation();
            e.preventDefault();
            cancel();
        }
    }}>
        <button ref={trigger} onClick={() => setPending(!pending)}>{pending ? "Cancel" : label}</button>
        {pending && <button className="vc-sw-danger" onClick={() => { cancel(); onConfirm(); }}>{confirm}</button>}
    </div>;
}

function Toggle({ model, option, label, hint, requires }: Props & {
    option: Parameters<Model["changeSetting"]>[0]; label: string; hint: string; requires?: "borderless";
}) {
    const disabled = requires && !model.config[requires];
    return (
        <label className="vc-sw-row vc-sw-switch">
            <div><strong>{label}</strong><small>{disabled ? "Enable Borderless fullscreen to use this setting." : hint}</small></div>
            <input aria-label={label} type="checkbox" role="switch" disabled={disabled}
                checked={model.setting(option)}
                onChange={e => model.changeSetting(option, e.currentTarget.checked)} />
        </label>
    );
}

function VolumeSlider({ model, tile, level, onDragging }: StreamProps & {
    level: number; onDragging?(active: boolean): void;
}) {
    const release = React.useRef<ReturnType<Model["beginDrag"]>>(undefined);
    function stop(commit: boolean) {
        const finish = release.current;
        release.current = undefined;
        onDragging?.(false);
        finish?.(commit);
    }
    // A slider removed during capture never receives lostpointercapture.
    React.useEffect(() => () => {
        if (release.current) stop(false);
    }, [tile.key, onDragging]);

    const max = model.volumeMax(tile);
    const value = Math.round(level);
    const current = Math.min(value, max);
    const range = `Stream volume · 0–${max}%`;
    const text = value > max ? `${value}% in Discord · slider limit ${max}%` : value + "%";
    return <input type="range" min={0} max={max} value={current} aria-valuetext={text}
        title={value > max ? text : range} data-boosted={max > 200 || value > 200 || undefined}
        style={onDragging ? undefined : { "--sw-unity": 100 / max, "--sw-level": current / max } as CSSProperties}
        aria-label={onDragging ? "Stream volume" : "Volume for " + model.titleFor(tile.ownerId)}
        onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId);
            release.current = model.beginDrag(tile);
            onDragging?.(true);
        }}
        onLostPointerCapture={() => stop(true)} onPointerCancel={() => stop(false)}
        onChange={e => model.slideLevel(tile, e.currentTarget.valueAsNumber)} />;
}

function Volume({ model, tile, value }: StreamProps & { value?: number; }) {
    if (!model.options.audio) return null;
    if (value == null) return <small>Independent audio unavailable. Use Discord’s stream volume.</small>;
    const solo = model.solo === tile.key;
    return (
        <div className="vc-sw-actions vc-sw-level">
            <IconButton label={value ? "Mute" : "Restore"} icon={value ? "volume" : "mute"} disabled={model.mixing && !solo}
                onClick={() => model.act(() => model.mute(tile))} />
            <VolumeSlider model={model} tile={tile} level={value} />
            <button className="vc-sw-percent" aria-label={Math.round(value) + "% · Reset volume to 100%"}
                title="Reset volume to 100%" disabled={value === 100 && !model.mixing}
                onClick={() => model.act(() => model.changeLevel(tile, 100))}><span>{Math.round(value)}%</span></button>
            <button aria-pressed={solo} disabled={model.channelCount < 2 || (!value && !model.mixing)}
                title={model.channelCount < 2 ? "Solo needs two shares with independent audio."
                    : solo ? "Restore the previous mix" : value || model.mixing ? "Silence the other shares" : "Restore this share first"}
                onClick={() => model.act(() => model.mixMode(tile))}>{solo ? "End solo" : "Solo"}</button>
        </div>
    );
}

const symbols = {
    General: "M3 6h5M12 6h9M3 18h10m4 0h4M3 12h10m4 0h4M8 4v4h4V4zm5 6v4h4v-4zm0 6v4h4v-4z",
    Appearance: "M12 2a10 10 0 1 0 0 20q4 0 2-4-2-3 2-3h2q4 0 4-4c0-5-5-9-10-9Zm-6 9h.4M9 7h.4M14 6.5h.4M18 10h.4",
    Windows: "M7 3h14v13M3 8h14v13H3zM3 12h14",
    Automation: "M14 2 3 14h8l-1 8 11-13h-8Z",
    Audio: "M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 9v6",
    Shortcuts: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2Zm2 4h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m4 0h.1m4 0h.1m4 0h.1M8 15h8",
    Advanced: "m5 7 5 5-5 5m8 0h6",
    home: "M3 10 12 3l9 7v10H3zM9 20v-7h6v7",
    return: "M9 4 3 10l6 6M3 10h12a5 5 0 0 1 0 10h-4",
    open: "M14 3h7v7M21 3 10 14M10 5H4v15h15v-6",
    grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    displays: "M2 4h16v12H2zM10 16v4M6 20h8M21 8v11h-3",
    close: "M6 6l12 12M18 6 6 18",
    pin: "M15 3l6 6-2 2-1-1-5 5v4l-1 1-8-8 1-1h4l5-5-1-1zM8 16l-5 5",
    fullscreen: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
    restore: "M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5",
    mute: "M3 9h4l5-5v16l-5-5H3zM16 10l5 5m0-5-5 5",
    volume: "M3 9h4l5-5v16l-5-5H3zM16 9q3 3 0 6m3-9q6 6 0 12",
    more: "M5 12h.2M12 12h.2M19 12h.2"
};

function Icon({ icon }: { icon: keyof typeof symbols; }) {
    return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={symbols[icon]} /></svg>;
}

function IconButton({ label, icon, pressed, disabled, onClick }: {
    label: string; icon: keyof typeof symbols; pressed?: boolean; disabled?: boolean; onClick(): void;
}) {
    return <button type="button" className="vc-sw-icon" disabled={disabled} title={label} aria-label={label} aria-pressed={pressed} onClick={onClick}>
        <Icon icon={icon} />
    </button>;
}

function WindowButtons({ model: m, tile, w, floating }: StreamProps & { w: Window; floating?: boolean; }) {
    const pin = m.isPinned(tile, w), full = m.fullScreen(w), expanded = m.expanded(w);
    return <>
        <IconButton label={pin ? "Unpin" : "Pin"} icon="pin" pressed={pin}
            onClick={() => m.act(() => m.setPin(tile, !pin))} />
        <IconButton label={full ? "Exit fullscreen" : expanded ? "Restore window" : "Fullscreen"}
            icon={full || expanded ? "restore" : "fullscreen"} onClick={() => void m.fullscreen(w, floating && !expanded)} />
    </>;
}

function popoutVideo(doc: Document) {
    const root = doc.querySelector("[data-popout-root]") ?? doc.getElementById("app-mount");
    const videos = root?.querySelectorAll("video");
    return videos?.length === 1 ? videos[0] : undefined;
}

const tileSelector = "[data-selenium-video-tile],[data-call-tile]";
function inlineVideo(tiles: NodeListOf<HTMLElement>, tile: Tile, purpose: "stats" | "preview") {
    // A user's share and camera have different participant IDs. Never guess
    // from the name, tile order or the one video left in a focused call.
    if (!tile.participantId) return;
    // Nested markers may describe one tile. Two separate tiles with the
    // same ID are ambiguous, even if only one has finished loading.
    let host: HTMLElement | undefined;
    for (const candidate of tiles) {
        const { seleniumVideoTile, callTile } = candidate.dataset;
        if ((seleniumVideoTile || callTile) !== tile.participantId) continue;
        if (host && !host.contains(candidate)) return;
        host = candidate;
    }
    if (!host) return;
    // Stats can ignore an unready placeholder. Keep live pixels behind
    // the stricter single-video rule, including during a feed transition.
    const videos = host.querySelectorAll("video");
    if (purpose === "preview" && videos.length !== 1) return;
    let active: HTMLVideoElement | undefined;
    for (const video of videos) {
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.ended) continue;
        if (active) return;
        // Empty wrappers don't assert ownership. A conflicting marker does.
        for (let node = video.closest<HTMLElement>(tileSelector); node; node = node.parentElement?.closest<HTMLElement>(tileSelector) ?? null) {
            const { seleniumVideoTile, callTile } = node.dataset;
            if ((seleniumVideoTile && seleniumVideoTile !== tile.participantId) ||
                (callTile && callTile !== tile.participantId)) return;
        }
        active = video;
    }
    return active;
}

function VideoStats({ model, tile, w }: StreamProps & { w?: Window; }) {
    const line = React.useRef<HTMLElement>(null);
    const unavailable = "stats unavailable";
    const [text, setText] = useState(unavailable);
    React.useEffect(() => {
        const owner = line.current?.ownerDocument.defaultView;
        const page = line.current?.closest("section");
        if (!owner || !page || line.current?.closest(".vc-sw-underlay")) return;
        let previous: { video: HTMLVideoElement; frames: number; time: number; } | undefined;
        function sample(tick?: VideoTick) {
            const before = previous;
            previous = undefined;
            // Keep the last label behind Settings without sampling a hidden feed.
            if (!tick && page?.hasAttribute("inert")) return;
            if (!owner || !tick || !model.active) return setText(unavailable);
            const doc = w && model.liveDocument(w);
            const video = w ? doc && popoutVideo(doc) :
                inlineVideo(tick.tiles ??= owner.document.querySelectorAll<HTMLElement>(tileSelector), tile, "stats");
            if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.ended)
                return setText(unavailable);
            const size = video.videoWidth + " × " + video.videoHeight;
            if (video.paused) return setText(size + " · Paused");
            let rate = "—";
            try {
                const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality();
                const frames = totalVideoFrames - droppedVideoFrames;
                const time = tick.now;
                if (Number.isFinite(frames) && frames > 0) {
                    if (before?.video === video && frames >= before.frames) {
                        // A newly mounted row may join just before the shared tick.
                        if (time - before.time < 500) {
                            previous = before;
                            return;
                        }
                        rate = String(Math.round(1000 * (frames - before.frames) / (time - before.time)));
                    }
                    previous = { video, frames, time };
                }
            } catch { /* Some playback paths expose dimensions only. */ }
            setText(size + " · " + rate + " FPS");
        }
        return watchStats(page, sample);
    }, [model, tile.key, tile.participantId, w]);
    return <small ref={line} className="vc-sw-stats" data-unavailable={text === unavailable || undefined}
        title={text === unavailable ? "Try grid view or pop out the video to check playback." : "Video resolution and playback rate: " + text}>
        <span>Video </span>{text}
    </small>;
}

function Landscape({ cool }: { cool: boolean; }) {
    return <svg className="vc-sw-scene vc-sw-landscape" data-cool={cool} aria-hidden="true" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
        <path fill="#fffce8" d="M128 19l1.5 5 5 1-5 1.5L128 32l-1.5-5.5-5-1.5 5-1zm86-7 1 3 3 1-3 1-1 3-1-3-3-1 3-1zM58 22h2v2h-2zM185 26h2v2h-2zM31 43h2v2h-2zM266 35h2v2h-2zM97 12h2v2h-2z" />
        {cool ? <>
            <path fill="#62ebda" opacity=".32" d="M45 110Q144 75 160 38T295 0H188Q165 5 140 41T45 110Z" />
            <path fill="#b3ffd6" opacity=".35" d="M104 91Q180 56 211 45T320 9V0Q273 24 210 40T104 91Z" />
            <path className="vc-sw-moon" fill="#dffff1" d="M86 25a23 23 0 1 0 19 32A26 26 0 0 1 86 25Z" />
            <path fill="#4f9bb0" d="M0 101l42-41 59 45 33-27 40 34 96-54 50 44v78H0Z" />
            <path fill="#32658e" d="M78 143l68-73 12 5 37-45 71 76 54-38v112H78Z" />
            <path fill="#80d9d9" d="M195 30l13 47-10-6-22 36-2-19-34 44-62 11 68-73 12 5z" />
            <path fill="#e3fff0" d="M158 75l37-45 42 45-29-15 2 20-15-26-14 24-3-13-25 27-9-10-26 18 28-30Z" />
            <path fill="#214471" d="M0 71l47 28 29-12 23 20 40 8 38 18 34-8 55-29 19 6 35-24v102H0Z" />
            <path fill="#6edbcd" d="M114 132h96l-46 7 26 9-39 15-31-4 53-10-26-11z" />
            <path fill="#173056" d="M0 104l42 17 40 2 76 29 81-23 81-28v79H0Z" />
        </> : <>
            <circle cx="194" cy="78" r="54" fill="#ffd785" opacity=".13" />
            <circle cx="194" cy="78" r="40" fill="#ffdfac" />
            <path fill="#fff1da" opacity=".6" d="M109 63h76l-29 2h-41zM208 82l54-3 17 3zM34 48l31-2 37 2Z" />
            <path fill="#9654aa" d="M0 88l24-23 37 20 43-21 35 26 19-4 37 16 42-24 18 4 65-40v71H0Z" />
            <path fill="#553986" d="M0 49l36 18 58 35 25-9 44 17 50-2 28-13 11 1 68-45v63H0Z" />
            <path fill="none" stroke="#fff1d8" strokeWidth="2" strokeLinecap="round" d="M78 33q5 0 8 4 2-5 8-6m3 12q4 1 6 4 2-4 6-5" />
            <path fill="none" stroke="#fff3d8" strokeWidth="3" strokeLinecap="round" d="M164 118h59m-43 6h27m-18 7h27m-43 7h15m7 7h9m-27 8h9" />
            <path fill="#32205f" d="M0 73l49 28 66 13-45 6 60 14-82 19H0ZM320 77l-43 25-43 12 52 3-49 15 43 3 40 16Z" />
        </>}
        <path fill="#121534" d="M0 105l53 26 40 9 27 13 61 27H0ZM320 100l-38 26-16 14-35 12-39 28h128Z" />
        <path fill="#121534" d="M19 53 8 85h6L1 108h8L0 130h38l-10-22h9L24 85h7Zm27 36-9 27h6l-10 23h26l-10-23h6Zm252-36-11 36h6l-11 20h6l-12 24h44l-12-24h6l-11-20h6Zm-29 41-9 25h5l-12 29h31l-11-29h5Z" />
    </svg>;
}

function WebcamArt() {
    return <svg className="vc-sw-scene vc-sw-webcam" aria-hidden="true" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
        <g fill="none" stroke="#b6b9ff" opacity=".18">
            <ellipse cx="160" cy="95" rx="139" ry="41" transform="rotate(-16 160 95)" />
            <circle cx="160" cy="83" r="71" /><circle cx="160" cy="83" r="82" opacity=".45" />
        </g>
        <path fill="#d6ddff" d="M56 38l2 7 7 2-7 2-2 7-2-7-7-2 7-2zm212 60 2 6 6 2-6 2-2 6-2-6-6-2 6-2zM248 21h3v3h-3zM84 113h3v3h-3z" />
        <ellipse cx="160" cy="149" rx="68" ry="6" opacity=".26" />
        <path d="M143 106h34l9 33h-52z" fill="#1c224b" stroke="#a1a7ff" strokeWidth="2" />
        <rect x="117" y="136" width="86" height="10" rx="5" fill="#686bd2" stroke="#c1caff" strokeWidth="2" />
        <rect x="77" y="42" width="166" height="77" rx="27" fill="#383481" stroke="#b7bdff" strokeWidth="3" />
        <rect x="82" y="46" width="156" height="65" rx="23" fill="#191c49" />
        <circle cx="160" cy="79" r="42" fill="#11142f" stroke="#aea6ff" strokeWidth="3" />
        <circle cx="160" cy="79" r="33" fill="#5049ad" stroke="#7177df" strokeWidth="2" />
        <circle cx="160" cy="79" r="25" fill="#161949" stroke="#9b8aff" strokeWidth="3" />
        <path fill="none" stroke="#75edee" strokeWidth="4" strokeLinecap="round" d="M145 61q14-11 27-2" />
        <circle cx="160" cy="79" r="13" fill="#0a1028" />
        <circle cx="151" cy="71" r="6" fill="#d4faff" /><circle cx="172" cy="87" r="3" fill="#b598ff" />
        <circle cx="220" cy="77" r="10" fill="#5fffd2" opacity=".16" /><circle cx="220" cy="77" r="5" fill="#66ffdb" />
        <path stroke="#6a73b3" strokeWidth="3" strokeLinecap="round" d="M96 74v6m6-9v12m6-9v6" />
    </svg>;
}

// A source can appear in several templates. Resolve it once per tick
// and share one timer across the visible previews in a manager.
const previewFPS = 30;
type PreviewFrame = { video: HTMLVideoElement; count: number | undefined; };
type VideoTick = {
    now: number;
    frames?: Map<Window | string, PreviewFrame | undefined>;
    tiles?: NodeListOf<HTMLElement>;
};
type Sample = (tick?: VideoTick) => void;

function previewFrame(video?: HTMLVideoElement): PreviewFrame | undefined {
    if (!video || video.paused || video.ended || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    // A popout can drop a frame that the manager can still sample. Only the stats subtract drops.
    let count: number | undefined;
    try {
        const total = video.getVideoPlaybackQuality?.()?.totalVideoFrames;
        if (Number.isFinite(total) && total > 0) count = total;
    } catch { /* Fall back to sampling on every tick. */ }
    return { video, count };
}

// One clock per manager page and cadence. A tick owns the DOM lookup and
// frame cache so no video references are retained between shared samples.
function videoSampler(interval: number) {
    const pages = new WeakMap<HTMLElement, ReturnType<typeof start>>();
    function start(page: HTMLElement) {
        const doc = page.ownerDocument, owner = doc.defaultView!;
        const listeners = new Set<Sample>();
        let timer: number | undefined;
        let due = 0;
        function tick() {
            if (!listeners.size) return;
            const now = owner.performance.now();
            const batch = doc.hidden || page.hasAttribute("inert") ? undefined : { now };
            if (batch) {
                // Keep the fractional frame deadline but skip missed ticks after a stall.
                due += interval;
                if (due <= now) due = now + interval;
                timer = owner.setTimeout(tick, Math.ceil(due - now));
            }
            for (const sample of listeners) sample(batch);
        }
        function resume() {
            owner.clearTimeout(timer);
            due = owner.performance.now();
            tick();
        }
        const observer = new owner.MutationObserver(resume);
        observer.observe(page, { attributes: true, attributeFilter: ["inert"] });
        doc.addEventListener("visibilitychange", resume);
        return {
            subscribe(sample: Sample) {
                listeners.add(sample);
                if (listeners.size === 1) resume();
                else sample(doc.hidden || page.hasAttribute("inert") ? undefined : { now: owner.performance.now() });
                return () => {
                    if (!listeners.delete(sample) || listeners.size) return;
                    owner.clearTimeout(timer);
                    observer.disconnect();
                    doc.removeEventListener("visibilitychange", resume);
                    pages.delete(page);
                };
            }
        };
    }
    return (page: HTMLElement, sample: Sample) => {
        let clock = pages.get(page);
        if (!clock) pages.set(page, clock = start(page));
        return clock.subscribe(sample);
    };
}
const watchStats = videoSampler(1000);
const watchPreview = videoSampler(1000 / previewFPS);

function Thumbnail({ model, w, camera, cool, inline }: Props & { w?: Window; camera?: boolean; cool: boolean; inline?: Tile; }) {
    const canvas = React.useRef<HTMLCanvasElement>(null);
    const doc = w && model.liveDocument(w);
    React.useEffect(() => {
        const target = canvas.current;
        const owner = target?.ownerDocument.defaultView;
        const key = w ?? inline?.participantId;
        const page = target?.closest("section");
        if (!target || !owner || !page || !key || (w && !doc) || target.closest(".vc-sw-underlay")) return;
        let stop: (() => void) | undefined;
        let active = true;
        let previous: PreviewFrame | undefined;
        let settleAt = Infinity;
        const clear = () => {
            previous = undefined;
            if (target.hidden) return;
            target.hidden = true;
            target.width = 320; // Reset the backing buffer too.
        };
        const paint = (tick?: VideoTick) => {
            if (!tick || !model.active || !target.isConnected || (w && model.liveDocument(w) !== doc)) return clear();
            try {
                const frames = tick.frames ??= new Map();
                const { now } = tick;
                if (!frames.has(key)) {
                    const video = doc ? popoutVideo(doc) : inline &&
                        inlineVideo(tick.tiles ??= owner.document.querySelectorAll<HTMLElement>(tileSelector), inline, "preview");
                    frames.set(key, previewFrame(video));
                }
                const frame = frames.get(key);
                if (!frame) return clear();
                const { video, count } = frame;
                // The decoded count can advance before drawImage sees the new
                // picture. Recheck once after a quiet spell on the shared clock.
                if (count !== undefined && previous && previous.video === video && previous.count === count) {
                    if (now < settleAt) return;
                    settleAt = Infinity;
                } else if (count !== undefined) settleAt = now + 500;
                const context = target.getContext("2d");
                if (!context) return clear();
                const scale = Math.min(target.width / video.videoWidth, target.height / video.videoHeight);
                const width = video.videoWidth * scale, height = video.videoHeight * scale;
                context.fillStyle = "#0c1020";
                context.fillRect(0, 0, target.width, target.height);
                context.drawImage(video, (target.width - width) / 2, (target.height - height) / 2, width, height);
                previous = frame;
                target.hidden = false;
            } catch { clear(); }
        };
        const update = (visible: boolean) => {
            if (visible) stop ??= watchPreview(page, paint);
            else {
                stop?.();
                stop = undefined;
                clear();
            }
        };
        const observer = owner.IntersectionObserver && new owner.IntersectionObserver(entries => {
            if (!active) return;
            update(entries[entries.length - 1].isIntersecting);
        });
        if (target.parentElement) observer?.observe(target.parentElement);
        if (!observer) update(true);
        return () => {
            active = false;
            observer?.disconnect();
            stop?.();
            clear();
        };
    }, [doc, w, model, inline?.participantId]);
    return <>
        {camera ? <WebcamArt /> : <Landscape cool={cool} />}
        <canvas ref={canvas} data-sw-preview-fps={previewFPS} aria-hidden="true" width={320} height={180} hidden />
    </>;
}

function BrandIcon({ launcher = false }: { launcher?: boolean; }) {
    const size = launcher ? 22 : 32;
    return <svg className={launcher ? undefined : "vc-sw-brand"} aria-hidden="true" width={size} height={size} viewBox="0 0 64 64">
        <path fill="white" fillRule="evenodd" d="M14 12h16q4 0 4 4v32q0 4-4 4H14q-4 0-4-4V16q0-4 4-4ZM16 23v18l12-9Z" />
        <rect x="38" y="12" width="16" height="18" rx="4" fill="#f4f2ff" />
        <rect x="38" y="34" width="16" height="18" rx="4" fill="#62f2ce" />
    </svg>;
}

function SourceIcon({ camera }: { camera?: boolean; }) {
    return <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
        strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d={camera ? "M4 6h10q2 0 2 2v8q0 2-2 2H4q-2 0-2-2V8q0-2 2-2ZM16 10l6-3v10l-6-3"
            : "M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 18v3m-4 0h8M10 8l5 3-5 3Z"} />
    </svg>;
}

function monitorOrder(screens: Area[]) {
    return screens.map((screen, index) => ({ screen, index }))
        .sort((a, b) => a.screen.left - b.screen.left || a.screen.top - b.screen.top);
}

// A quiet, continuous wallpaper distinguishes idle displays from video destinations.
function IdleScreen({ panel }: { panel: number; }) {
    return <svg className="vc-sw-wallpaper" aria-hidden="true" viewBox={panel * 320 + " 0 320 180"} preserveAspectRatio="none">
        <path fill="#e0dbff" d="M77 40l1 5 5 1-5 1-1 5-1-5-5-1 5-1zm166-13h2v2h-2zM165 61h2v2h-2zM22 79h2v2h-2zM370 54h2v2h-2zM408 27l1 4 4 1-4 1-1 4-1-4-4-1 4-1zm199 35h2v2h-2zM663 26h2v2h-2zM766 46l1 5 5 1-5 1-1 5-1-5-5-1 5-1zm77 25h2v2h-2zM905 25h2v2h-2z" />
        <circle cx="500" cy="68" r="40" fill="#d4caff" opacity=".08" />
        <path fill="#e3deff" d="M495 44a24 24 0 1 0 28 31 26 26 0 0 1-28-31Z" />
        <path fill="#7564ae" d="M0 118 75 77 141 110 232 62 314 100 362 81 464 124 569 92 610 103 724 68 804 115 915 52 960 88V180H0Z" />
        <path fill="#493e84" d="M0 67 100 130 189 93 250 128 310 100 407 129 456 139 522 128 628 94 705 132 801 66 909 119 960 99V180H0Z" />
        <path fill="#30295c" d="M0 91 125 155 204 136 262 149 355 112 477 167 544 151 606 128 650 137 748 107 832 144 960 81V180H0Z" />
        <path fill="#1b1a39" d="M0 122 146 170 214 151 336 133 427 180H0ZM531 180 666 141 747 153 826 127 884 140 960 104V180Z" />
    </svg>;
}

function MonitorMap({ model: m, tiles, screens, windows, locations, selected, blocked }: Props & {
    tiles: Tile[]; screens: Area[]; windows: (Window | undefined)[]; locations: (Area | undefined)[]; selected: number; blocked: boolean;
}) {
    const tile = tiles[selected], w = windows[selected];
    const name = tile && m.titleFor(m.slotOwner(tile));
    return <div className="vc-sw-map" role="group" aria-label="Monitor map">
        {monitorOrder(screens).map(({ screen, index }, position) => {
            const label = "Display " + (index + 1);
            const sources = tiles.map((_, i) => i).filter(i => locations[i] === screen);
            const monitor = <>
                <span className="vc-sw-caption">{label}</span>
                <span className="vc-sw-screen">
                    {!tile ? <IdleScreen panel={screens.length === 1 ? 1 : position % 3} />
                        : !sources.length && <span className="vc-sw-vacant"><span aria-hidden="true">+</span>{blocked ? "Empty" : w ? "Move here" : "Open here"}</span>}
                    {sources.slice(0, 4).map(i => {
                        const source = tiles[i], win = windows[i]!;
                        const overlay = source.camera && sources.length === 2 ? m.overlayCorner(win) : undefined;
                        return <span className="vc-sw-feed" key={source.key} data-overlay={overlay}
                            data-selected={sources.length > 1 && i === selected || undefined}>
                            <Thumbnail model={m} w={win} camera={source.camera} cool={i % 2 === 1} />
                            <span><SourceIcon camera={source.camera} /><span>{m.titleFor(m.slotOwner(source))}</span>
                                {m.isPinned(source, win) && <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" aria-label="Pinned"><path d={symbols.pin} /></svg>}
                            </span>
                        </span>;
                    })}
                    {sources.length > 4 && <span className="vc-sw-extra">+{sources.length - 4}</span>}
                </span>
                <small title="Usable area in logical pixels">{screen.width} × {screen.height}</small>
            </>;
            if (!tile) return <div key={index} className="vc-sw-monitor">{monitor}</div>;
            const current = locations[selected] === screen;
            const action = (w ? "Move " : "Pop out ") + name + " to " + label;
            return <button key={index} className="vc-sw-monitor" aria-label={action} aria-current={current || undefined}
                title={current ? name + " is on " + label : action}
                aria-disabled={blocked || current} onClick={() => {
                    if (!blocked && !current) m.act(() => m.sendToDisplay(tile, screen, w));
                }}>
                {monitor}
            </button>;
        })}
    </div>;
}

type CardProps = StreamProps & { index: number; selected: boolean; select(key: string): void; w?: Window; screens: Area[]; display?: Area; single: boolean; canFocus: boolean; outside: boolean; };

type CardState = { area?: Area; name: string; level?: number; hasDefault: boolean; savedLevel: boolean; };

// A native popover escapes the scrolling video list and handles outside clicks.
function MoreActions({ name, index, children }: { name: string; index: number; children: ReactNode; }) {
    const id = "vc-sw-actions-" + index;
    const list = React.useRef<HTMLDivElement>(null);
    const trigger = React.useRef<HTMLButtonElement>(null);
    const target = React.version?.startsWith("18.") ? { popovertarget: id } : { popoverTarget: id };
    function reveal(button: HTMLButtonElement) {
        const pane = button.closest("section")?.getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        if (!pane || (rect.top >= pane.top && rect.bottom <= pane.bottom)) return;
        // Keep the source name with its actions when there is room for both.
        const card = button.closest(".vc-sw-card");
        const anchor = card && card.getBoundingClientRect().height <= pane.height ? card : button;
        anchor.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
    }
    // A top-layer popover can keep accepting Enter after its row scrolls out of view.
    React.useEffect(() => {
        const menu = list.current, button = trigger.current;
        const Observer = button?.ownerDocument.defaultView?.IntersectionObserver;
        if (!menu || !button || !Observer) return;
        let observer: IntersectionObserver | undefined;
        const track = () => {
            observer?.disconnect();
            if (!menu.matches(":popover-open")) return;
            observer = new Observer((entries, source) => {
                if (source !== observer || entries[entries.length - 1].intersectionRatio >= .5 || !menu.matches(":popover-open")) return;
                menu.hidePopover();
                if (button === button.ownerDocument.activeElement)
                    button.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
            }, { threshold: .5 });
            observer.observe(button);
        };
        menu.addEventListener("toggle", track);
        return () => {
            menu.removeEventListener("toggle", track);
            observer?.disconnect();
        };
    }, []);
    return <div className="vc-sw-more" onBlur={e => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) list.current?.hidePopover?.();
    }} onKeyDown={e => {
        const menu = list.current;
        if (!menu?.showPopover) return;
        if (e.key === "Escape" && menu.matches(":popover-open")) {
            e.preventDefault();
            e.stopPropagation();
            menu.hidePopover();
            trigger.current?.focus();
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        e.stopPropagation();
        if (!menu.matches(":popover-open")) trigger.current?.click();
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button:enabled")];
        const current = buttons.findIndex(b => b === e.target);
        const step = e.key === "ArrowDown" ? 1 : -1;
        const next = current < 0 ? (step === 1 ? 0 : -1) : (current + step) % buttons.length;
        buttons.at(next)?.focus();
    }}>
        <button ref={trigger} type="button" className="vc-sw-icon" {...target} aria-label={"More actions for " + name} title="More actions"
            onClick={e => reveal(e.currentTarget)}>
            <Icon icon="more" />
        </button>
        <div id={id} ref={list} popover="auto" role="group" tabIndex={-1} aria-label={name + " actions"}
            onClickCapture={e => { if ((e.target as Element).closest("button:enabled")) e.currentTarget.hidePopover?.(); }}>
            {children}
        </div>
    </div>;
}

function StreamCard({ tile, model: m, index, selected, select, w, screens, display, single, canFocus, outside,
    area, name, level, hasDefault, savedLevel }: CardProps & CardState) {
    const focused = m.focused === tile.key;
    const state = !w ? (outside ? "Opening…" : "In call")
        : m.fullScreen(w) ? "Fullscreen" : m.minimized(w) ? "Minimized" : undefined;
    const position = state ?? "Window " + area?.width + " × " + area?.height;
    const title = tile.camera ? name.replace(/ · Camera$/, "") : name;
    return (
        <div className="vc-sw-card vc-sw-video" role="group" aria-label={name}>
            <div className="vc-sw-row">
                <button className="vc-sw-source" aria-label={"Select " + name} aria-pressed={selected} aria-busy={!w && outside || undefined}
                    aria-describedby={"vc-sw-info-" + index}
                    title={"Select " + name + " on the monitor map"} onClick={() => select(tile.key)}>
                    <SourceIcon camera={tile.camera} />
                    <span><strong title={name}>{title}</strong>
                        <span id={"vc-sw-info-" + index}>
                            <small title={position}>{tile.camera ? "Camera" : "Screen share"}<span className={state ? undefined : "vc-sw-size"}> · {position}</span></small>
                            <VideoStats model={m} tile={tile} w={w} />
                        </span>
                    </span>
                </button>
                {tile.camera ? <div className="vc-sw-voice"><small>Uses voice chat</small></div> : <Volume model={m} tile={tile} value={level} />}
                <div className="vc-sw-destination">
                    <svg aria-hidden="true" viewBox="0 0 163 33" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="16" y="12" width="13" height="8" rx="1.5" />
                        <path d="M22.5 20v2m-3 0h6M137 15l4 4 4-4" />
                    </svg>
                    <select className="vc-sw-display" aria-label={(w ? "Move " : "Pop out ") + name + " to display"} value=""
                        disabled={!!w && !m.movable(w)} aria-disabled={!w && outside || undefined}
                        onMouseDown={e => { if (!w && outside) e.preventDefault(); }}
                        onKeyDown={e => {
                            if (!w && outside && e.key !== "Escape" && e.key !== "Tab") e.preventDefault();
                        }}
                        onChange={e => {
                            if (!w && outside) return;
                            const value = e.currentTarget.value;
                            if (value === "detect") return void m.detectDisplays();
                            const s = value && screens[Number(value)];
                            if (s) m.act(() => m.sendToDisplay(tile, s, w));
                        }}>
                        <option value="" disabled>{display ? "Display " + (screens.indexOf(display) + 1)
                            : w ? "Move to…" : outside ? "Opening…" : "Open on…"}</option>
                        {screens.map((s, i) => (
                            <option key={i} value={i} disabled={!w && outside}>Display {i + 1} · {s.width} × {s.height} · {s.left}, {s.top}</option>
                        ))}
                        <option value="detect" disabled={!w && outside}>Find displays…</option>
                    </select>
                </div>
                {w ? <>
                    <WindowButtons model={m} tile={tile} w={w} />
                    <button onClick={() => m.act(() => m.run("return", tile))}>Return</button>
                </> : m.opening(tile) ? <button onClick={() => m.act(() => m.run("return", tile))}>Cancel</button>
                    : <button className={single ? "vc-sw-primary" : undefined} disabled={outside}
                        onClick={() => m.act(() => m.run("open", tile))}>Pop out</button>}
                {(w || level != null) && <MoreActions name={name} index={index}>
                    {w && <>
                        <button aria-pressed={focused} disabled={!focused && !canFocus}
                            aria-describedby={!focused && !canFocus ? "vc-sw-focus-" + index : undefined}
                            onClick={() => m.act(() => m.focusMode(tile))}>{focused ? "Exit focus" : "Focus mode"}</button>
                        {!focused && !canFocus && <small id={"vc-sw-focus-" + index}>Make room for two windows on this display.</small>}
                        <button onClick={() => w.focus()}>Bring forward</button>
                        <button onClick={() => m.act(() => m.saveDefault(tile))}>
                            {hasDefault ? "Update default" : "Set default"}
                        </button>
                    </>}
                    {level != null && <button disabled={m.mixing} onClick={() => m.act(() => m.saveLevel(tile))}>
                        {savedLevel ? "Update level" : "Save level"}
                    </button>}
                </MoreActions>}
            </div>
        </div>
    );
}

// Model and Window are mutable. Compare their visible values so changing one
// stream's slider does not redraw every other card.
function Card(props: CardProps) {
    const { tile: t, w, model: m, screens, single } = props;
    const owner = m.slotOwner(t), name = m.titleFor(owner);
    const area = w && m.bounds(w);
    const level = !t.camera && m.options.audio ? m.level(t) : undefined;
    const hasDefault = !!w && m.profile.friends.some(s => s.owner === owner);
    const savedLevel = level != null && m.profile.volumes.some(v => v.owner === t.ownerId);
    return React.useMemo(() => <StreamCard {...props} area={area} name={name} level={level}
        hasDefault={hasDefault} savedLevel={savedLevel} />, [
        t.key, owner, name, w, props.index, props.selected, area?.width, area?.height, props.display, screens, single,
        w && m.fullScreen(w), w && m.expanded(w), w && m.minimized(w), w && m.movable(w), w && m.isPinned(t, w), props.canFocus,
        props.outside, !w && m.opening(t), m.focused === t.key, hasDefault,
        m.options.audio, level, level != null && m.volumeMax(t), savedLevel, m.solo === t.key, m.mixing, m.channelCount
    ]);
}

function Streams({ model: m, design, audio }: Props & { design(): void; audio?(trigger: HTMLButtonElement): void; }) {
    const [selection, select] = useState("");
    const tiles = m.visibleTiles;
    const { windows, count, outside, canOpen, canReturn, canTile, movableCount, focusable } = m.windowActions(tiles);
    const screens = m.monitors(windows);
    const locations = windows.map(w => w && m.displayFor(m.windowArea(w), screens));
    const selected = Math.max(0, tiles.findIndex(t => t.key === selection));
    const active = windows[selected];
    const map = !!screens.length && <MonitorMap model={m} tiles={tiles} screens={screens} windows={windows}
        locations={locations} selected={selected} blocked={active ? !m.movable(active) : !!tiles.length && outside.has(tiles[selected])} />;
    if (!tiles.length && !canReturn) return <>
        {map}
        <div className="vc-sw-tools vc-sw-standby">
            <div>
                <strong>Ready for video</strong>
                <p>{screens.length ? "Watched shares and live cameras will appear here." : "Choose Find displays to check for connected monitors."}</p>
            </div>
            <div className="vc-sw-actions">
                <button className="vc-sw-primary" onClick={design}><Icon icon="grid" />Design a layout</button>
                <button onClick={() => void m.detectDisplays()}><Icon icon="displays" />Find displays</button>
            </div>
        </div>
        {m.config.shortcuts && <small className="vc-sw-shortcut">Open Stream Manager with <kbd>{m.keyLabel(m.profile.keys.manager)}</kbd></small>}
    </>;
    return (
        <>
            {!!tiles.length && map}
            <div className="vc-sw-sources">
                {tiles.map((t, i) => <Card key={t.key} model={m} index={i} tile={t} w={windows[i]} screens={screens}
                    selected={selected === i} select={select} outside={outside.has(t)} display={locations[i]}
                    single={tiles.length === 1} canFocus={!!windows[i] && focusable.has(windows[i])} />)}
            </div>
            <div className="vc-sw-tools">
                <p className="vc-sw-count">{count && count === tiles.length && locations.every(Boolean)
                    && screens.length > 1
                    ? count + (count === 1 ? " window on " : " windows on ") + new Set(locations).size + " of "
                    : tiles.length + (tiles.length === 1 ? " video" : " videos") + " · " + count + " popped out · "}
                    {screens.length} {screens.length === 1 ? "display" : "displays"}
                    {count >= 2 && !canTile ? <small id="vc-sw-tile-hint">{movableCount < 2
                        ? "Restore windows to tile them." : "Tile needs two on the same display."}</small>
                        : tiles.length > 1 && screens.length > 1 && <small>Select a video, then a display.</small>}
                </p>
                {m.focused && <Row title="Focus mode" hint="Temporarily arranged on one display.">
                    <button onClick={() => m.act(m.endFocus)}>Restore windows</button>
                </Row>}
                {m.mixing ? <button onClick={() => m.act(m.restoreMix)}><Icon icon="volume" />Restore mix</button>
                    : m.options.audio && m.channelCount > 0
                        ? <button onClick={() => m.act(() => m.mixMode())}><Icon icon="mute" />Mute all streams</button>
                        : audio && tiles.some(t => !t.camera) && <button key="audio-settings" aria-haspopup="dialog" onClick={e => audio(e.currentTarget)}>
                            <Icon icon="Audio" />Audio settings
                        </button>}
                <div className="vc-sw-actions">
                    <button onClick={() => void m.detectDisplays()}><Icon icon="displays" />Find displays</button>
                    {(["home", "return", "open", "grid"] as const).map(id => {
                        const available = id === "return" ? canReturn : id === "open" ? tiles.length > 1 && canOpen
                            : count >= (id === "grid" ? 2 : 1);
                        if (!available) return null;
                        const primary = id === "open" || (id === "grid" && !canOpen && canTile);
                        const disabled = id === "grid" && !canTile;
                        return <button key={id} className={primary ? "vc-sw-primary" : undefined}
                            disabled={disabled} aria-describedby={disabled ? "vc-sw-tile-hint" : undefined}
                            onClick={() => m.act(() => m.run(id))}><Icon icon={id} />{m.labels[id]}</button>;
                    })}
                </div>
            </div>
        </>
    );
}

type Draft = { slots: Slot[]; name: string; editing?: Preset; selected?: number; dirty?: boolean; percent?: boolean; };
type Design = { draft: Draft | null; edit(draft: Draft | null): void; };
const noSlotRoom = "No room on this display. Resize or remove a slot first.";

function previewPosition(area: Area, screen: Area) {
    return {
        left: (area.left - screen.left) * 100 / screen.width + "%",
        top: (area.top - screen.top) * 100 / screen.height + "%",
        width: area.width * 100 / screen.width + "%",
        height: area.height * 100 / screen.height + "%"
    };
}

function PercentField({ label, value, commit, markDirty }: {
    label: string; value: number; commit(n: number): void; markDirty(): void;
}) {
    const [text, setText] = useState<string>();
    function finish(input: HTMLInputElement) {
        const n = input.valueAsNumber;
        setText(undefined);
        if (Number.isFinite(n) && n !== value && n >= 0 && n <= 100) commit(n);
    }
    return <input type="number" aria-label={label} min={0} max={100} step="any" value={text ?? value}
        onChange={e => {
            markDirty();
            setText(e.currentTarget.value);
        }}
        onBlur={e => finish(e.currentTarget)}
        onKeyDown={e => {
            if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
            // Escape continues to the editor's discard prompt. Keep the pending value for Keep editing.
            if (e.key === "Enter") e.preventDefault();
            finish(e.currentTarget);
        }} />;
}

function Editor({ model: m, draft, edit, screens, onSave }: Props & {
    screens: Area[]; draft: Draft; edit: Design["edit"]; onSave(): void;
}) {
    const { slots, name, selected = 0 } = draft;
    const close = () => edit(null);
    const select = (index: number) => {
        if (index === selected) reveal();
        else edit({ ...draft, selected: index });
    };
    const setSlots = (slots: Slot[], index = selected) => edit({ ...draft, slots, selected: index, dirty: true });
    const tiles = m.visibleTiles;
    const sources = new Map([...m.matchSlots(tiles, slots)].map(([t, slot]) => [slot, t]));
    const active = slots[selected];
    const controls = React.useRef<HTMLDivElement>(null);
    // Chromium can return a Promise here. React expects a cleanup function or nothing.
    const reveal = () => { controls.current?.scrollIntoView?.({ block: "nearest" }); };
    const wasTable = React.useRef<boolean | null>(null);
    React.useEffect(() => {
        const previous = wasTable.current;
        wasTable.current = !!draft.percent;
        if (previous === null) {
            // Edit / rename starts at the name field, even after scrolling through saved layouts.
            const pane = controls.current?.closest("section");
            if (pane) pane.scrollTop = 0;
            return;
        }
        if (previous && !draft.percent)
            controls.current?.querySelector("select")?.focus({ preventScroll: true });
        reveal();
    }, [selected, slots.length, draft.percent]);
    const watched = tiles.map(m.slotOwner);
    const owners = [...new Set([...watched, ...slots.map(s => s.owner).filter(Boolean)])];
    const locations = slots.map(slot => m.displayFor(slot.screen, screens));
    const missing = locations.includes(undefined);
    function update(i: number, change: Partial<Slot>) {
        setSlots(slots.map((s, j) => i === j ? { ...s, ...change } : s));
    }
    function assign(i: number, owner: string) {
        if (owner && !owners.includes(owner)) return;
        setSlots(slots.map((s, j) => i === j ? { ...s, owner }
            : owner && s.owner === owner ? { ...s, owner: slots[i].owner } : s), i);
    }
    function arrange(screen: Area, design: string) {
        const keep: Slot[] = [], prior: Slot[] = [];
        slots.forEach((slot, i) => (locations[i] === screen ? prior : keep).push(slot));
        const areas = m.template(screen, design);
        if (areas.some(a => a.width < 180 || a.height < 100)) return m.notify("This display is too small for that template.");
        const assigned = new Set([...keep, ...prior.slice(0, areas.length)].map(s => s.owner));
        const free = watched.filter(id => !assigned.has(id));
        if (areas.length + keep.length > 50) return m.notify("Remove a slot first. Layouts hold up to 50 windows.");
        const next = areas.map((area, i) => ({
            area, screen, pin: prior[i]?.pin ?? false, owner: prior[i]?.owner || free.shift() || ""
        }));
        setSlots([...keep, ...next], next.length ? keep.length : 0);
    }
    function save() {
        const error = m.savePreset(name, slots, draft.editing);
        if (error) return m.notify(error);
        m.notify("Layout saved.");
        onSave();
        close();
    }
    // Use the preview's coordinate system. Rebase only the slot actually edited.
    const screen = locations[selected] ?? active?.screen;
    const area = active && m.scaleArea(active.area, active.screen, screen);
    function moveSlot(i: number, screen: Area) {
        const slot = slots[i];
        update(i, { screen, area: m.scaleArea(slot.area, slot.screen, screen) });
    }
    function adjust(key: keyof Area, value: number) {
        if (!Number.isFinite(value)) return;
        const next = { ...area, [key]: Math.round(value) + (key === "left" || key === "top" ? screen[key] : 0) };
        next.width = Math.max(180, Math.min(screen.width, next.width));
        next.height = Math.max(100, Math.min(screen.height, next.height));
        if (!m.sameArea(next, area)) update(selected, { screen, area: m.scaleArea(next, screen, screen) });
    }
    const monitors = (
        <div className="vc-sw-displays">
            {monitorOrder(screens).map(({ screen, index }) => (
                <div key={index}>
                    <strong>Display {index + 1}</strong>
                    {!draft.percent && <>
                        <small>{screen.width} × {screen.height} · {screen.left}, {screen.top}</small>
                        <select aria-label={"Template for display " + (index + 1)} value=""
                            onChange={e => arrange(screen, e.currentTarget.value)}>
                            <option value="" disabled>{locations.includes(screen) ? "Change template…" : "Choose template…"}</option>
                            {["Single", "Side by side", "Vertical stack", "Four-grid", "One large + two small", "Ultrawide", "Clear display"]
                                .map(label => <option key={label}>{label}</option>)}
                        </select>
                    </>}
                    <div className="vc-sw-preview" style={{ aspectRatio: screen.width / screen.height }}>
                        {slots.map((s, i) => {
                            if (locations[i] !== screen) return null;
                            const a = m.scaleArea(s.area, s.screen, screen);
                            const source = sources.get(s);
                            const label = s.owner ? m.titleFor(s.owner) : "Any stream";
                            return <button key={i} aria-pressed={i === selected} title={label}
                                aria-label={"Slot " + (i + 1) + " · " + label}
                                draggable={!!s.owner}
                                onDragStart={e => e.dataTransfer.setData("application/x-streamwindows", s.owner)}
                                onDragOver={e => e.preventDefault()}
                                onDrop={e => {
                                    e.preventDefault();
                                    const id = e.dataTransfer.getData("application/x-streamwindows");
                                    if (id) assign(i, id);
                                }}
                                onClick={() => draft.percent ? edit({ ...draft, selected: i, percent: false }) : select(i)}
                                style={previewPosition(a, screen)}>
                                {source && <Thumbnail key={source.key} model={m} inline={source} w={m.getWindow(source)} camera={source.camera} cool={i % 2 === 1} />}
                                <span>{i + 1} · {label}{s.pin && " · Pinned"}</span>
                            </button>;
                        })}
                    </div>
                </div>
            ))}
        </div>
    );
    const nameField = <input type="text" aria-label="Design name" autoFocus={draft.percent} maxLength={36} placeholder={draft.percent ? "Movie night" : "Layout name"}
        value={name} onChange={e => edit({ ...draft, name: e.currentTarget.value, dirty: true })} />;
    const apply = <button disabled={!slots.length || !tiles.length} title="Move windows and turn off auto-tile"
        onClick={() => m.act(() => m.applyPreset({ name: name.trim() || "preview", slots }))}>Apply now</button>;
    const commit = <button className="vc-sw-primary" disabled={!slots.length} onClick={save}>{draft.editing ? "Save changes" : "Save layout"}</button>;
    const cancel = <button title="Discard edits and keep any applied moves" onClick={close}>Cancel</button>;
    const warnings = <>
        <SlotWarning model={m} screens={screens} slots={slots} />
        {missing && <p>Some slots use missing displays. Select them below to move them to another display.</p>}
    </>;
    if (draft.percent) return <div className="vc-sw-percentages">
        <div className="vc-sw-actions">
            <label>Layout name{nameField}</label>
            <span>Positions and sizes in %</span>
        </div>
        {monitors}
        <div className="vc-sw-slot-row" aria-hidden="true">
            {["Video", "Display", "Left", "Top", "Width", "Height", "Pin"].map(label => <span key={label}>{label}</span>)}
        </div>
        {slots.map((slot, i) => {
            const target = locations[i] ?? slot.screen;
            const area = m.scaleArea(slot.area, slot.screen, target);
            const label = slot.owner ? m.titleFor(slot.owner) : "Any stream";
            const number = "Slot " + (i + 1);
            return <div className="vc-sw-slot-row" key={i} role="group" aria-label={number + " · " + label}>
                <strong title={label}>{label}</strong>
                <select aria-label={number + " display"} value={screens.indexOf(target)}
                    onChange={e => moveSlot(i, screens[Number(e.currentTarget.value)])}>
                    <option value={-1} disabled>Missing display</option>
                    {screens.map((_, j) => <option key={j} value={j}>Display {j + 1}</option>)}
                </select>
                {(["left", "top", "width", "height"] as const).map(key => {
                    const origin = key === "left" || key === "top" ? target[key] : 0;
                    const extent = key === "left" || key === "width" ? target.width : target.height;
                    const value = Math.round((area[key] - origin) * 1000 / extent) / 10;
                    return <label key={key}><span>{key}</span>
                        <PercentField label={number + " " + key + " percent"} value={value}
                            markDirty={() => { if (!draft.dirty) edit({ ...draft, dirty: true }); }}
                            commit={n => {
                                const next = { ...area, [key]: origin + Math.round(n * extent / 100) };
                                update(i, { screen: target, area: m.scaleArea(next, target, target) });
                            }} />
                    </label>;
                })}
                <label><span>Pin</span><input type="checkbox" checked={slot.pin} aria-label={"Pin slot " + (i + 1)}
                    onChange={e => update(i, { pin: e.currentTarget.checked })} /></label>
            </div>;
        })}
        {warnings}
        <div className="vc-sw-actions">
            {cancel}
            <button onClick={() => edit({ ...draft, percent: false })}>Templates and slots</button>
            {apply}{commit}
        </div>
    </div>;
    return <>
        <div className="vc-sw-actions vc-sw-save">
            {nameField}{commit}{apply}{cancel}
        </div>
        <p className="vc-sw-design-hint">Save keeps windows in place. Apply now moves them and turns off auto-tile.</p>
        {warnings}
        <div className="vc-sw-actions">
            <button onClick={() => void m.detectDisplays()}>Find displays</button>
            {!!slots.length && <button onClick={() => edit({ ...draft, percent: true })}>Percentages</button>}
            {tiles.map(t => (
                <button key={t.key} draggable title="Drag onto a slot or assign to the selected slot" disabled={!active} aria-pressed={active?.owner === m.slotOwner(t)}
                    onDragStart={e => e.dataTransfer.setData("application/x-streamwindows", m.slotOwner(t))}
                    onClick={() => assign(selected, m.slotOwner(t))}>{m.titleFor(m.slotOwner(t))}</button>
            ))}
        </div>
        {monitors}
        <div className={active ? "vc-sw-card vc-sw-assignment" : undefined} ref={active ? controls : undefined}>
            <div className="vc-sw-actions">
                {active && <strong aria-live="polite">Slot {selected + 1} · {screens.includes(screen) ? "Display " + (screens.indexOf(screen) + 1) : "Missing display"} · {active.owner ? m.titleFor(active.owner) : "Any stream"}</strong>}
                {active && <select aria-label="Selected slot" value={selected} onChange={e => select(Number(e.currentTarget.value))}>
                    {locations.map((location, i) => <option key={i} value={i}>Slot {i + 1}{!location && " · Missing display"}</option>)}
                </select>}
                <button disabled={!screens.length || slots.length >= 50} onClick={() => {
                    const screen = locations[selected] ?? screens[0];
                    const occupied = slots.filter((_, i) => locations[i] === screen)
                        .map(s => m.scaleArea(s.area, s.screen, screen));
                    const area = m.customSlot(screen, occupied);
                    if (!area) return m.notify(noSlotRoom);
                    setSlots([...slots, { screen, area, pin: false, owner: "" }], slots.length);
                }}>Add custom slot</button>
                {active && <button onClick={() => {
                    setSlots(slots.filter((_, i) => selected !== i), 0);
                }}>Remove slot</button>}
            </div>
            {active && <div className="vc-sw-actions">
                <select aria-label="Assign stream" value={active.owner} onChange={e => assign(selected, e.currentTarget.value)}>
                    <option value="">Any stream</option>
                    {owners.map(id => <option key={id} value={id}>{m.titleFor(id)}</option>)}
                </select>
                <select aria-label="Slot display" value={screens.indexOf(locations[selected]!)}
                    onChange={e => moveSlot(selected, screens[Number(e.currentTarget.value)])}>
                    <option value={-1} disabled>Missing display</option>
                    {screens.map((_, i) => <option key={i} value={i}>Display {i + 1}</option>)}
                </select>
                <button aria-pressed={active.pin} onClick={() => update(selected, { pin: !active.pin })}>Pin</button>
                <details>
                    <summary>Position and size</summary>
                    <div className="vc-sw-actions vc-sw-dimensions">
                        {(["left", "top", "width", "height"] as const).map(key => {
                            const value = area[key] - (key === "left" || key === "top" ? screen[key] : 0);
                            return <label key={key}>{key}
                                <input type="number" key={selected + "/" + value} defaultValue={value}
                                    onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
                                    onBlur={e => {
                                        const n = e.currentTarget.valueAsNumber;
                                        e.currentTarget.value = String(value);
                                        adjust(key, n);
                                    }} />
                            </label>;
                        })}
                    </div>
                    <small>Pixels relative to this display. Press Enter to preview a change.</small>
                </details>
            </div>}
        </div>
    </>;
}

function SavedPreview({ slots }: { slots: Slot[]; }) {
    // Use the saved desktop, even when a display is unplugged. Never sample live video here.
    const left = Math.min(...slots.map(s => s.screen.left));
    const top = Math.min(...slots.map(s => s.screen.top));
    const width = Math.max(...slots.map(s => s.screen.left + s.screen.width)) - left;
    const height = Math.max(...slots.map(s => s.screen.top + s.screen.height)) - top;
    const desktop = { left, top, width, height };
    const aspectRatio = width / height;
    // Draw insets last without changing assignment order or borrowing a pin.
    const layers = slots.slice().sort((a, b) => b.area.width * b.area.height - a.area.width * a.area.height);
    return <div className="vc-sw-saved-map" aria-hidden="true">
        <div style={{ aspectRatio, [aspectRatio >= 16 / 9 ? "width" : "height"]: "100%" }}>
            {layers.map(({ area, owner, pin }, i) =>
                <span key={i} style={previewPosition(area, desktop)} data-pinned={pin || undefined}>
                    {owner.startsWith("camera:") ? <WebcamArt /> : <Landscape cool={i % 2 === 1} />}
                </span>)}
        </div>
    </div>;
}

function LayoutRow({ model: m, preset, edit, share, screens }: Props & { screens: Area[]; preset: Preset; edit(draft: Draft): void; share(text: string): void; }) {
    const preview = React.useMemo(() => <SavedPreview slots={preset.slots} />, [preset.slots]);
    const [confirm, setConfirm] = useState<"update" | "delete" | ReturnType<Model["captureLayout"]> | null>(null);
    const partial = confirm && typeof confirm === "object" ? confirm : null;
    const fewer = partial && partial.slots.length < preset.slots.length;
    function commit() {
        if (confirm === "delete") m.remove(preset);
        else if (confirm) {
            const capture = confirm === "update" ? m.captureLayout() : confirm;
            if (confirm === "update" && capture.slots.length && (capture.skipped || capture.slots.length < preset.slots.length)) {
                // Confirm the exact snapshot shown here, even if another window changes.
                setConfirm(capture);
                return;
            }
            m.notify(m.savePreset(preset.name, capture.slots, preset) || "Layout updated.");
        }
        setConfirm(null);
    }
    return (
        <div role="group" aria-label={preset.name} className="vc-sw-saved vc-sw-card">
            {preview}
            <div className="vc-sw-actions">
                <strong>{preset.name}</strong>
                <small>{preset.slots.length + (preset.slots.length === 1 ? " window" : " windows")}</small>
            </div>
            {!confirm && <SlotWarning model={m} screens={screens} slots={preset.slots} />}
            <div className="vc-sw-actions">
                {confirm ? <>
                    {partial && <span role="alert">
                        {`Replace ${preset.slots.length} saved ${preset.slots.length === 1 ? "slot" : "slots"} with ${partial.slots.length}? ` +
                            (partial.skipped ? `Skipped ${partial.skipped} open ${partial.skipped === 1 ? "window" : "windows"}. ` : "") +
                            "Cancel to keep the original."}
                    </span>}
                    <button className="vc-sw-danger" onClick={commit}>{partial ? (fewer ? "Save fewer windows" : "Save partial layout")
                        : confirm === "update" ? "Replace layout" : "Delete layout"}</button>
                    {/* Reuse the initiating button so keyboard focus stays on Cancel and returns with it. */}
                    <button key={confirm === "delete" ? "delete" : "update"} onClick={() => setConfirm(null)}>Cancel</button>
                </> : <>
                    <button className="vc-sw-primary" onClick={() => m.act(() => m.applyPreset(preset))}>Apply</button>
                    <button onClick={() => edit({ ...preset, editing: preset })}>Edit / rename</button>
                    <button onClick={() => edit({ slots: preset.slots, name: preset.name.slice(0, 31) + " copy" })}>Duplicate</button>
                    <button onClick={() => share(m.exportLayout(preset.slots))}>Export</button>
                    <button key="update" onClick={() => setConfirm("update")}>Update</button>
                    <button className="vc-sw-danger" key="delete" onClick={() => setConfirm("delete")}>Delete</button>
                </>}
            </div>
        </div>
    );
}

function intersects(a: Area, b: Area) {
    return a.left < b.left + b.width && b.left < a.left + a.width &&
        a.top < b.top + b.height && b.top < a.top + a.height;
}

function LayoutWarning({ model: m, areas, selected }: Props & { areas: Area[]; selected: Tile[]; }) {
    if (!areas.length) return null;
    const covered = m.visibleTiles.filter(t => {
        if (selected.some(s => s.key === t.key)) return false;
        const w = m.getWindow(t);
        if (!w || m.minimized(w) || (t.camera && m.followsShare(w, selected))) return false;
        const b = m.bounds(w);
        return areas.some(a => intersects(a, b));
    });
    if (!covered.length) return null;
    return <small role="status" className="vc-sw-warning">
        This layout may cover {covered.map(t => m.titleFor(m.slotOwner(t))).join(", ")}.
    </small>;
}

function SlotWarning({ model: m, slots, screens }: Props & { slots: Slot[]; screens: Area[]; }) {
    const matches = m.matchSlots(m.visibleTiles, slots);
    const areas = new Map(slots.map(slot => {
        const screen = m.displayFor(slot.screen, screens);
        return [slot, screen ? m.scaleArea(slot.area, slot.screen, screen) : slot.area];
    }));
    const all = [...areas.values()];
    const overlap = all.some((a, i) => all.some((b, j) => j > i && intersects(a, b)));
    const occupied = [...matches.values()].map(slot => areas.get(slot)!);
    return <>
        {overlap && <small className="vc-sw-warning">Some layout slots overlap.</small>}
        <LayoutWarning model={m} areas={occupied} selected={[...matches.keys()]} />
    </>;
}

function BuiltInLayouts({ model: m, screens, design }: Props & { screens: Area[]; design(): void; }) {
    const [destination, setDestination] = useState<Area | undefined>(screens[0]);
    const [corner, setCorner] = useState<CameraCorner>("Bottom right");
    const [choices, setChoices] = useState<Record<string, string>>({});
    const videos = m.visibleTiles;
    const cameras = videos.filter(t => t.camera);
    const shares = videos.filter(t => !t.camera);
    const camera = cameras.find(t => t.key === choices.Camera) ?? cameras[0];
    const share = shares.find(t => t.key === choices.Stream) ?? shares.find(t => t.ownerId === camera?.ownerId) ?? shares[0];
    const left = videos.find(t => t.key === choices.Left) ?? videos[0];
    const others = videos.filter(t => t !== left);
    const right = others.find(t => t.key === choices.Right) ?? others[0];
    const screen = destination && (screens.includes(destination) ? destination : m.currentDisplay(destination));
    function source(label: string, tiles: Tile[], tile?: Tile) {
        if (!tile) return null;
        return <label>{label}
            <select aria-label={label + " video"} value={tile.key} disabled={tiles.length === 1}
                onChange={e => setChoices({ ...choices, [label]: e.currentTarget.value })}>
                {tiles.map(t => <option key={t.key} value={t.key}>{m.titleFor(m.slotOwner(t))}{!t.camera && " · Screen share"}</option>)}
            </select>
        </label>;
    }
    function preview(tile: Tile | undefined, camera = false, cool = false) {
        return <span key={tile?.key}>
            <Thumbnail model={m} w={tile && m.getWindow(tile)} inline={tile} camera={tile?.camera ?? camera} cool={cool} />
        </span>;
    }
    function apply(a: Tile, b: Tile, position?: CameraCorner) {
        if (screen) m.act(() => m.applyPair(screen, a.key, b.key, position));
    }
    return <div role="group" aria-label="Built-in layouts" className="vc-sw-builtins">
        <div className="vc-sw-actions">
            <label>Display
                <select aria-label="Layout display" value={screen ? screens.indexOf(screen) : ""} onChange={e => setDestination(screens[Number(e.currentTarget.value)])}>
                    {!screen && <option value="" disabled>Choose display…</option>}
                    {screens.map((s, i) => <option key={i} value={i}>Display {i + 1} · {s.width} × {s.height}</option>)}
                </select>
            </label>
            <button className="vc-sw-primary" aria-label="Design layout" onClick={design}>Design layout</button>
        </div>
        <div className="vc-sw-pairs">
            <div className="vc-sw-card">
                <div className="vc-sw-pair-art" aria-hidden="true">
                    {preview(left)}{preview(right, false, true)}
                </div>
                <strong>Side by side</strong>
                {left && right ? <div>{source("Left", videos, left)}{source("Right", others, right)}</div>
                    : <small>Watch two videos to place them in equal halves.</small>}
                {screen && left && right && <LayoutWarning model={m} areas={[screen]} selected={[left, right]} />}
                <button disabled={!screen || !right} aria-label="Apply side by side"
                    onClick={() => apply(left, right)}>Apply side by side</button>
            </div>
            <div className="vc-sw-card">
                <div className="vc-sw-pair-art" role="group" aria-label="Camera overlay preview" data-corner={corner}>
                    {preview(share)}{preview(camera, true)}
                    {m.cameraCorners.map(c => <button key={c} className="vc-sw-corner" data-pos={c}
                        aria-label={"Pin camera at " + c} aria-pressed={corner === c} title={c}
                        onClick={() => setCorner(c)} />)}
                </div>
                <strong>Camera over stream{camera && cameras.length === 1 &&
                    <small title={m.titleFor(m.slotOwner(camera))}>{m.titleFor(m.slotOwner(camera))}</small>}</strong>
                {share && camera ? <div>{source("Stream", shares, share)}{cameras.length > 1 && source("Camera", cameras, camera)}</div>
                    : <small>Watch a share with a live camera to pin it over the stream.</small>}
                <label>Corner
                    <select aria-label="Camera corner" value={corner} onChange={e => setCorner(e.currentTarget.value as CameraCorner)}>
                        {m.cameraCorners.map(c => <option key={c}>{c}</option>)}
                    </select>
                </label>
                {screen && share && camera && <LayoutWarning model={m} areas={[screen]} selected={[share, camera]} />}
                <button disabled={!screen || !share || !camera} aria-label="Apply camera overlay"
                    onClick={() => apply(share, camera, corner)}>Apply camera overlay</button>
            </div>
        </div>
    </div>;
}

function Layouts({ model: m, draft, edit, expanded, setExpanded }: Props & Design & {
    expanded: boolean; setExpanded(open: boolean): void;
}) {
    const [name, setName] = useState("");
    const screens = m.monitors(m.visibleTiles.map(m.getWindow));
    function preferred(s: Slot) {
        const display = s.screen && m.displayFor(s.screen, screens);
        return (display ? "Display " + (screens.indexOf(display) + 1) : "Display unavailable")
            + " · " + s.area.width + " × " + s.area.height + (s.pin ? " · Pinned" : "");
    }
    const [transfer, setTransfer] = useState<string | null>(null);
    const [code, setCode] = useState("");
    if (draft) return <Editor model={m} draft={draft} edit={edit} screens={screens} onSave={() => setExpanded(true)} />;
    if (transfer !== null) return <>
        <h3>{transfer ? "Export layout" : "Import layout"}</h3>
        <p>{transfer ? "Copy this text to share sizes, positions and pins. Streamer IDs and the layout name are omitted."
            : "Paste an exported layout. Displays are assigned in order. Review the preview before saving."}</p>
        <textarea autoFocus aria-label="Layout JSON" value={transfer || code} readOnly={!!transfer}
            maxLength={32768} onChange={e => setCode(e.currentTarget.value)}
            onFocus={e => { if (transfer) e.currentTarget.select(); }} />
        <div className="vc-sw-actions">
            {!transfer && <button className="vc-sw-primary" onClick={() => {
                try {
                    edit({ slots: m.importLayout(code, m.monitors()), name: "" });
                    setTransfer(null);
                    setCode("");
                } catch (error) {
                    m.notify(error instanceof Error && error.message === "Missing display."
                        ? "This layout needs more displays. Use Find displays first." : "Check the exported layout text and try again.");
                }
            }}>Preview import</button>}
            <button onClick={e => {
                e.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
                setTransfer(null);
            }}>Back</button>
        </div>
    </>;
    function save() {
        const error = m.savePreset(name);
        if (!error) setName("");
        m.notify(error || "Layout saved.");
    }
    return (
        <>
            <BuiltInLayouts model={m} screens={screens} design={() => {
                const capture = m.visibleTiles.length && m.captureLayout();
                const slots = capture && !capture.skipped && capture.slots.length <= 50 ? capture.slots : [];
                if (capture && capture.skipped) m.notify("Restore minimized windows and exit fullscreen to start from your open windows.");
                edit({ slots, name: "", percent: !!slots.length });
            }} />
            <details className="vc-sw-custom" open={expanded} onToggle={e => {
                const list = e.currentTarget;
                setExpanded(list.open);
                if (list.open) list.scrollIntoView?.({ block: "nearest" });
            }}>
                <summary>Custom layouts{m.profile.presets.length > 0 && <small>{m.profile.presets.length} saved</small>}</summary>
                <p>Design a layout with custom slots or save your open windows and pins. Applying a layout turns off Auto-tile.</p>
                <div className="vc-sw-actions">
                    <input type="text" maxLength={36} value={name} placeholder="Layout name" aria-label="Layout name"
                        onChange={e => setName(e.currentTarget.value)}
                        onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) save(); }} />
                    <button className="vc-sw-primary" onClick={save}>Save current</button>
                    <button onClick={() => setTransfer("")}>Import</button>
                    <button onClick={() => void m.detectDisplays()}>Find displays</button>
                </div>
                {m.profile.presets.map(p => <LayoutRow screens={screens} key={p.name} model={m} preset={p} edit={edit} share={setTransfer} />)}
                <h3>Streamer defaults</h3>
                {!m.profile.friends.length && <p>Choose More → Set default on an open stream to remember its display, position and pin across calls.</p>}
                {m.profile.friends.map(s => (
                    <Row key={s.owner} title={m.titleFor(s.owner)} hint={preferred(s)}>
                        <ConfirmAction label="Forget" confirm="Remove default" onConfirm={() => m.forget(s.owner)} />
                    </Row>
                ))}
            </details>
        </>
    );
}

function Shortcuts({ model: m }: Props) {
    const [recording, setRecording] = useState<Action | null>(null);
    return (
        <>
            <Toggle model={m} option="shortcuts" label="Main window shortcuts" hint="Active in Discord outside text fields." />
            {(Object.keys(m.defaults) as Action[]).map(action => (
                <Row key={action} title={m.labels[action]}>
                    <button title="Press the new keys or Escape to cancel" data-sw-recording={recording === action || undefined}
                        aria-pressed={recording === action} onClick={() => setRecording(action)}
                        onBlur={() => setRecording(null)}
                        onKeyDown={e => {
                            if (recording !== action || e.key === "Tab") return;
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.repeat || ["Control", "Meta", "Alt", "Shift"].includes(e.key)) return;
                            if (e.key === "Escape") return setRecording(null);
                            const error = m.binding(action, e.nativeEvent);
                            m.notify(error || "Shortcut saved.");
                            if (!error) setRecording(null);
                        }}>
                        {recording === action ? "Press keys…" : m.keyLabel(m.profile.keys[action])}
                    </button>
                </Row>
            ))}
            <ConfirmAction label="Reset shortcuts" confirm="Reset all shortcuts" onConfirm={m.resetKeys} />
        </>
    );
}

function AudioSettings({ model: m }: Props) {
    const tiles = m.visibleTiles.filter(t => !t.camera);
    const solo = tiles.find(t => t.key === m.solo);
    const title = solo ? "Solo · " + m.titleFor(solo.ownerId) : m.mixing ? "Streams muted" : "Stream connections";
    return <>
        <Toggle model={m} option="audio" label="Enable stream volume"
            hint="Adjust shares on Streams. Voice chat stays unchanged." />
        {m.options.audio && <>
            <Row title={title} hint={m.mixing ? "Choose Restore mix on Streams to change volume units."
                : m.channelCount + " of " + tiles.length + " available"}>
                <button onClick={() => m.act(m.refreshAudio)}>Refresh audio</button>
            </Row>
            {tiles.map(t => {
                const level = m.level(t);
                return <Row key={t.key} title={m.titleFor(t.ownerId)}
                    hint={level == null ? "Use Discord’s stream volume." : Math.round(level) + "%"}>
                    {level != null && <select aria-label={"Volume units for " + m.titleFor(t.ownerId)}
                        disabled={m.mixing} value={m.volumeUnits(t)}
                        onChange={e => {
                            const units = e.currentTarget.value;
                            m.act(() => m.setVolumeUnits(t, units));
                        }}>
                        <option value="auto">{m.discordVolume(t) ? "Auto · Discord" : "Auto · Connection"}</option>
                        <option value="gain">Gain (0–2)</option>
                        <option value="percent">Percent (0–200)</option>
                    </select>}
                </Row>;
            })}
            <details>
                <summary>Mixing and volume units</summary>
                <p>Solo silences other shares. Changing a slider or the available shares ends a temporary mix.
                    Click the percentage to reset a share to 100%. On Streams, choose More → Save level to reuse it next time.</p>
                <p>Auto uses Discord’s stream volume when available. With VolumeBooster, the slider follows its configured limit.
                    Discord may remember changes.
                    Gain (0–2) and Percent (0–200) override the connection scale until reconnect.</p>
            </details>
            {!!m.profile.volumes.length && <>
                <h3>Saved levels</h3>
                {m.profile.volumes.map(v => (
                    <Row key={v.owner} title={m.titleFor(v.owner)} hint={Math.round(v.level) + "%"}>
                        <ConfirmAction label="Forget level" confirm="Remove level" onConfirm={() => m.act(() => m.forgetLevel(v.owner))} />
                    </Row>
                ))}
            </>}
        </>}
    </>;
}

function Support({ model: m }: Props) {
    const [report, setReport] = useState("");
    const preview = React.useRef<HTMLTextAreaElement>(null);
    React.useEffect(() => {
        preview.current?.scrollIntoView?.({ block: "nearest" });
    }, [report]);
    return <>
        <Row title="StreamWindows 1.3.2" hint={m.updateStatus || "Check GitHub for a newer stable version."}>
            <div className="vc-sw-actions">
                <button disabled={m.checking} onClick={() => void m.checkUpdates()}>Check for updates</button>
                <a href={m.releasePage} target="_blank" rel="noreferrer">Releases ↗</a>
            </div>
        </Row>
        <Toggle model={m} option="eco" label="Reduce background checks" hint="Check placement and interruptions less often." />
        <Toggle model={m} option="debug" label="Local diagnostics" hint="Keep up to 30 events in memory. Nothing is uploaded." />
        <div className="vc-sw-actions">
            <button onClick={() => setReport(m.diagnosticReport())}>{report ? "Refresh report" : "Preview report"}</button>
            {report && <>
                <a download="StreamWindows-diagnostics.json" href={"data:application/json;charset=utf-8," + encodeURIComponent(report)}>Save JSON</a>
                <button onClick={() => setReport("")}>Close report</button>
            </>}
        </div>
        {report && <>
            <p>The report includes feature settings, counts and any recorded events. It leaves out names, IDs and file paths.</p>
            <textarea ref={preview} aria-label="Diagnostics report" value={report} readOnly onFocus={e => e.currentTarget.select()} />
        </>}
    </>;
}

function SettingsContent({ page, model: m }: Props & { page: SettingsPage; }) {
    const toggle = (option: Parameters<Model["changeSetting"]>[0], label: string, hint: string) =>
        <Toggle model={m} option={option} label={label} hint={hint} />;
    switch (page) {
        case "Shortcuts": return <Shortcuts model={m} />;
        case "General": return <>
            {toggle("button", "Show Stream Manager button", "Show a launcher on each video and popout.")}
            {toggle("pinNew", "Pin new popouts", "Keep new windows above other apps.")}
            {toggle("profiles", "Use streamer defaults", "Prefer saved positions, sizes and pins.")}
        </>;
        case "Appearance": return <>
            {toggle("borderless", "Borderless fullscreen", "Double-click a video or use the fullscreen shortcut.")}
            <Toggle model={m} option="compactBar" label="Compact bar" requires="borderless" hint="Hide the drag handle after 1.5 seconds of inactivity." />
            {toggle("floating", "Floating controls", "Show controls near the bottom of each popout.")}
            <label className="vc-sw-row vc-sw-opacity" title={m.options.floating ? undefined : "Enable Floating controls to adjust opacity."}>
                <div><strong>Control opacity</strong></div>
                <input aria-label="Control opacity" aria-valuetext={m.profile.opacity + "%"} type="range" min={40} max={100} value={m.profile.opacity} disabled={!m.options.floating}
                    onChange={e => m.opacity(e.currentTarget.valueAsNumber)} onPointerUp={m.flushOpacity} onBlur={m.flushOpacity} />
                <span>{m.profile.opacity}%</span>
            </label>
        </>;
        case "Windows": {
            const screens = m.monitors(m.visibleTiles.map(m.getWindow));
            const sizes = new Set(screens.map(s => s.width + " × " + s.height));
            const hint = screens.length + (m.activeDisplayList()
                ? " connected" + (sizes.size === 1 ? " · " + [...sizes][0] : "")
                : " detected. Drag a popout to another display to include it.");
            return <>
                {toggle("snap", "Snap to edges", "Align nearby edges and snap cameras to stream corners.")}
                {toggle("aspect", "Match video shape", "Fit the video ratio after resizing a window.")}
                {toggle("remember", "Remember each call", "Restore the last position and size for each video.")}
                <Row title="Displays" hint={hint}>
                    <button onClick={() => void m.detectDisplays()}>Find displays</button>
                </Row>
            </>;
        }
        case "Automation": return <>
            {toggle("autoOpen", "Auto-open", "Pop out a share when you start watching.")}
            {toggle("autoCameras", "Auto-open cameras", "Open other participants’ cameras in separate windows.")}
            {toggle("autoTile", "Auto-tile", "Arrange windows as videos open or close.")}
            {toggle("restore", "Restore after interruption", "Reopen windows if viewing resumes within two minutes.")}
        </>;
        case "Audio": return <AudioSettings model={m} />;
        case "Advanced": return <Support key={String(m.options.debug)} model={m} />;
    }
}

const icons = {
    Streams: "M3 4h18v14H3z M8 21h8 M12 18v3 M10 8l5 3-5 3z",
    Layouts: "M3 4h18v16H3z M13 4v16 M13 12h8"
};

function HealthNotice({ model }: Props) {
    return <div role="alert" className="vc-sw-notice">
        <strong>Stream controls paused</strong>
        <p>Discord functions unavailable · {model.health.join(", ")}</p>
        <p>Retry after Discord loads. If this continues, check for a compatible client or restore your previous build in the installer.</p>
        <button onClick={() => model.recheck()}>Check again</button>
    </div>;
}

function usePanelHeight(view: Page | SettingsPage) {
    const panel = React.useRef<HTMLDivElement>(null);
    const previousHeight = React.useRef(0);
    // Measure on navigation only. A second click starts at the current animated height.
    function measure() {
        const root = panel.current;
        if (root?.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: no-preference)").matches)
            previousHeight.current = root.offsetHeight;
    }
    React.useLayoutEffect(() => {
        const root = panel.current;
        const from = previousHeight.current;
        previousHeight.current = 0;
        if (!root || !from) return;
        const to = root.offsetHeight;
        if (from === to) return;
        const timing = { duration: 220, easing: "cubic-bezier(.2, .8, .25, 1)" };
        const pane = root.querySelector("section, [role=tabpanel]");
        // Keep the content width stable while the container grows.
        const clip = from < to && pane && pane.scrollHeight <= pane.clientHeight
            ? pane.animate({ overflowY: ["hidden", "hidden"] }, timing) : null;
        // Settings raises the minimum height, so let the shell grow into that space.
        const resize = root.animate({ height: [from + "px", to + "px"], minHeight: ["0px", "0px"] }, timing);
        return () => {
            resize.cancel();
            clip?.cancel();
        };
    }, [view]);
    return { panel, measure };
}

function SettingsDialog({ model, initial, close }: Props & { initial: SettingsPage; close(): void; }) {
    const [page, setPage] = useState(initial);
    const { panel, measure } = usePanelHeight(page);
    const pressedOutside = React.useRef(false);
    function select(next: SettingsPage) {
        if (page === next) return;
        measure();
        model.clearStatus();
        setPage(next);
    }
    return <div className="vc-sw-shade"
        onPointerDown={e => { pressedOutside.current = e.target === e.currentTarget; }}
        onClick={e => { if (pressedOutside.current && e.target === e.currentTarget) close(); }}>
        <div ref={panel} id="vc-sw-settings-dialog" className="vc-sw-settings" role="dialog"
            aria-modal="true" aria-labelledby="vc-sw-settings-title" tabIndex={-1}>
            <div className="vc-sw-settings-title">
                <h2 id="vc-sw-settings-title">Settings</h2>
                <IconButton icon="close" label="Close Settings" onClick={close} />
            </div>
            <div className="vc-sw-preferences">
                <div role="tablist" aria-label="Settings categories" aria-orientation="vertical" onKeyDown={e => {
                    if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
                    const index = settingsPages.indexOf(page);
                    const count = settingsPages.length;
                    let next: number;
                    switch (e.key) {
                        case "Home": next = 0; break;
                        case "End": next = count - 1; break;
                        case "ArrowUp": case "ArrowLeft": next = (index + count - 1) % count; break;
                        case "ArrowDown": case "ArrowRight": next = (index + 1) % count; break;
                        default: return;
                    }
                    e.stopPropagation();
                    e.preventDefault();
                    select(settingsPages[next]);
                    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
                }}>
                    {settingsPages.map(name => <button key={name} type="button" role="tab" id={"vc-sw-tab-" + name}
                        aria-controls="vc-sw-preferences" aria-selected={name === page} tabIndex={name === page ? 0 : -1}
                        autoFocus={name === initial} onClick={() => select(name)}>
                        <Icon icon={name} />{name}
                    </button>)}
                </div>
                <div key={page} id="vc-sw-preferences" role="tabpanel" data-page={page} aria-labelledby={"vc-sw-tab-" + page}>
                    <h3>{page}</h3>
                    <ErrorBoundary>
                        {!!model.health.length && <HealthNotice model={model} />}
                        {model.ready ? <SettingsContent model={model} page={page} /> : !model.health.length && <p role="status">Loading settings…</p>}
                    </ErrorBoundary>
                </div>
            </div>
            <small role="status">{model.status || "Changes apply immediately."}</small>
        </div>
    </div>;
}

export type ManagerDialog = {
    confirm?: () => void;
    dismiss?: () => void;
    close(): void;
};
type ManagerProps = Props & {
    modalProps: RenderModalProps;
    dialog: ManagerDialog;
};
export function Manager(props: ManagerProps) {
    // Discord may retain the modal during its exit. Release our panel and previews immediately.
    const [dismissed, setDismissed] = useState(false);
    const { dialog } = props;
    React.useLayoutEffect(() => {
        dialog.dismiss = () => setDismissed(true);
        return () => { delete dialog.dismiss; };
    }, [dialog]);
    return dismissed ? null : <ManagerPanel {...props} />;
}

function ManagerPanel({ model, modalProps, dialog }: ManagerProps) {
    useModel(model);
    const [page, setPage] = useState<Page>("Streams");
    const [customOpen, setCustomOpen] = useState(false);
    const [settings, setSettings] = useState<SettingsPage | null>(null);
    const gear = React.useRef<HTMLButtonElement>(null);
    const settingsTrigger = React.useRef<HTMLButtonElement | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [discard, askDiscard] = useState<"manager" | "editor" | null>(null);
    const { panel, measure } = usePanelHeight(settings ?? page);
    React.useEffect(() => {
        const root = panel.current;
        if (!root) return;
        const before = root.ownerDocument.activeElement as HTMLElement | null;
        root.focus({ preventScroll: true });
        return () => {
            if (before?.isConnected && root.ownerDocument.activeElement === root.ownerDocument.body)
                before.focus?.({ preventScroll: true });
        };
    }, []);
    // An action can remove the button that initiated it. Keep keyboard
    // navigation inside the manager without moving focus off a surviving control.
    React.useEffect(() => {
        const root = settings ? panel.current?.querySelector<HTMLElement>(".vc-sw-settings") : panel.current;
        const active = root?.ownerDocument.activeElement;
        if (root && root.ownerDocument.hasFocus() && (active === root.ownerDocument.body || active?.closest("[inert]")))
            root.focus({ preventScroll: true });
    });
    function select(next: Page) {
        if (next === page) return;
        measure();
        model.clearStatus();
        setCustomOpen(false);
        setPage(next);
    }
    function edit(next: Draft | null) {
        if (model.status === noSlotRoom && (!next || next.slots !== draft?.slots || next.selected !== draft?.selected))
            model.clearStatus();
        setDraft(next);
    }
    function showSettings(next: SettingsPage | null, trigger?: HTMLButtonElement) {
        if (next) settingsTrigger.current = trigger ?? gear.current;
        measure();
        model.clearStatus();
        setSettings(next);
    }
    React.useEffect(() => {
        if (!settings && !draft?.dirty) return;
        // Discord's own close request must dismiss the top layer first.
        const trigger = settings && settingsTrigger.current;
        dialog.confirm = settings ? () => showSettings(null) : () => askDiscard("manager");
        return () => {
            delete dialog.confirm;
            if (trigger) (trigger.isConnected ? trigger : gear.current)?.focus({ preventScroll: true });
        };
    }, [dialog, settings, draft?.dirty]);
    const layouts = page === "Layouts" && !draft;
    const table = page === "Layouts" && draft?.percent;
    function closeTable() {
        if (draft?.dirty) askDiscard("editor");
        else edit(null);
    }
    // React 18 forwards inert as an HTML attribute. React 19 expects a boolean.
    const backdrop: Record<string, string | boolean> = { inert: React.version?.startsWith("18.") ? "" : true };
    const covered = settings ? backdrop : undefined;
    return (
        <div id="vc-stream-windows-manager" ref={panel} tabIndex={-1}
            role="dialog" aria-modal="true" aria-labelledby="vc-sw-title"
            data-layout-sheet={table || undefined} data-settings={settings ? true : undefined}
            onKeyDown={e => {
                if (e.defaultPrevented || e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                    e.stopPropagation();
                    e.preventDefault();
                    if (settings) showSettings(null);
                    else if (discard) askDiscard(null);
                    else if (table) closeTable();
                    else if (layouts) select("Streams");
                    else modalProps.onClose();
                }
                if (e.key !== "Tab") return;
                const scope = e.currentTarget.querySelector<HTMLElement>(".vc-sw-settings") ?? e.currentTarget;
                const focusable = [...scope.querySelectorAll<HTMLElement>(
                    "button:enabled, input:enabled, select:enabled, textarea:enabled, summary, a[href], [tabindex='0']"
                )].filter(n => n.tabIndex >= 0 && !n.closest('[inert], [aria-hidden="true"]') && n.checkVisibility());
                const first = focusable[0], last = focusable.at(-1);
                if (first && last && (e.target === scope || e.target === (e.shiftKey ? first : last))) {
                    e.preventDefault();
                    (e.shiftKey ? last : first).focus();
                }
            }}>
            <header {...(settings || table ? backdrop : undefined)}>
                <h1 id="vc-sw-title"><BrandIcon />Stream Manager</h1>
                <nav aria-label="Stream Manager pages" data-sw-page={page}>
                    {mainPages.map(name => (
                        <button key={name} aria-label={name} aria-pressed={name === page} onClick={() => select(name)}>
                            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
                                <path d={icons[name]} />
                            </svg>
                            {name}
                        </button>
                    ))}
                </nav>
                <div className="vc-sw-utilities">
                    <button ref={gear} type="button" className="vc-sw-icon" aria-label="Settings" title="Settings"
                        aria-haspopup="dialog" aria-expanded={!!settings} aria-controls={settings ? "vc-sw-settings-dialog" : undefined}
                        onClick={() => showSettings("General")}
                        onKeyDown={e => {
                            if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
                            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                            e.preventDefault();
                            e.stopPropagation();
                            showSettings(e.key === "ArrowUp" ? "Advanced" : "General");
                        }}>
                        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                            <path d="M9.2 4.3 10 2h4l.8 2.3 2.4 1.4 2.4-.4 2 3.4-1.5 2v2.6l1.5 2-2 3.4-2.4-.4-2.4 1.4L14 22h-4l-.8-2.3-2.4-1.4-2.4.4-2-3.4 1.5-2v-2.6l-1.5-2 2-3.4 2.4.4Z" />
                            <circle cx="12" cy="12" r="3.4" />
                        </svg>
                    </button>
                    <IconButton icon="close" label="Close Stream Manager" onClick={() => modalProps.onClose()} />
                </div>
            </header>
            {table && model.ready &&
                <div className="vc-sw-underlay" aria-hidden="true" {...backdrop}>
                    <ErrorBoundary><Streams model={model} design={() => select("Layouts")} /></ErrorBoundary>
                </div>}
            <section key={page} aria-label={page} className={layouts ? "vc-sw-layouts" : undefined} {...covered}>
                <h2>{table ? "Design layout" : page}</h2>
                {table && !discard && <IconButton label="Close layout editor" icon="close" onClick={closeTable} />}
                <ErrorBoundary>
                    {!settings && !!model.health.length && <HealthNotice model={model} />}
                    {discard ? <div role="alert" className="vc-sw-card">
                        <strong>Discard your unsaved layout changes?</strong>
                        <div className="vc-sw-actions">
                            <button className="vc-sw-primary" onClick={() => { askDiscard(null); select("Layouts"); }}>Keep editing</button>
                            <button className="vc-sw-danger" onClick={() => {
                                if (discard === "manager") return dialog.close();
                                askDiscard(null);
                                edit(null);
                            }}>Discard and close</button>
                        </div>
                    </div> : !model.ready ? !model.health.length && <p role="status">Loading settings…</p>
                        : page === "Layouts" ? <Layouts model={model} draft={draft} edit={edit}
                            expanded={customOpen} setExpanded={setCustomOpen} />
                        : <Streams model={model} audio={trigger => showSettings("Audio", trigger)}
                            design={() => { if (!draft) edit({ slots: [], name: "" }); select("Layouts"); }} />}
                </ErrorBoundary>
            </section>
            <footer role="status" {...covered}>{model.canUndoLayout
                ? <>{model.status || "Previous layout available."}
                    <button className="vc-sw-undo" aria-label="Undo placement" title="Restore the previous window positions and pins" onClick={event => {
                        const button = event.currentTarget;
                        if (button === button.ownerDocument.activeElement) {
                            const target = table ? "section button:enabled" : "nav [aria-pressed=true]";
                            panel.current?.querySelector<HTMLButtonElement>(target)?.focus({ preventScroll: true });
                        }
                        model.act(model.undoLayout);
                    }}>Undo placement</button></>
                : model.status}</footer>
            {settings && <SettingsDialog model={model} initial={settings} close={() => showSettings(null)} />}
        </div>
    );
}

// The popout is a separate document, so share the button styling with it
// explicitly. A small backdrop keeps the icon legible on bright video.
const launcherCSS = `
.vc-sw-launch {
    position:absolute; top:12px; left:12px; z-index:2147483645;
    display:grid; place-items:center; width:34px; height:34px;
    padding:0; border:1px solid #ffffff38; border-radius:10px;
    background:rgba(20,22,30,.78); color:white; cursor:pointer;
    pointer-events:auto; -webkit-app-region:no-drag; app-region:no-drag;
}
.vc-sw-launch[data-sw-idle="true"]:not(:focus-visible) {opacity:0;pointer-events:none;transition:opacity 150ms ease}
@media (prefers-reduced-motion: reduce) { .vc-sw-launch[data-sw-idle="true"]:not(:focus-visible) {transition:none} }
:where(:has(> .vc-sw-layer > .vc-sw-launch:not([data-popout]))) {position:relative}
.vc-sw-launch[data-popout] {position:fixed; top:52px}
.vc-sw-launch[data-popout="full"] {top:12px}
.vc-sw-launch:hover,.vc-sw-launch:focus-visible {background:#6052da}
.vc-sw-launch:active {background:#493caf}
@media (prefers-reduced-motion: no-preference) {
    .vc-sw-launch {transition:background-color 120ms ease}
}
.vc-sw-launch:focus-visible {outline:2px solid white; outline-offset:2px}
@media (forced-colors: active) {
    .vc-sw-launch { background:ButtonFace; color:ButtonText; border-color:ButtonText }
    .vc-sw-launch :is(path,rect) { fill:currentColor }
}
`;

function usePointerIdle(host: HTMLElement | null, control: "launcher" | "grip", model?: Model) {
    const [idle, setIdle] = useState(false);
    React.useEffect(() => {
        if (!host) return;
        const view = host.ownerDocument.defaultView;
        if (!view) return;
        const grip = control === "grip";
        const delay = grip ? 1500 : 2500;
        const interval = grip ? 100 : delay;
        const target = grip ? host.ownerDocument : host;
        let timer: number | undefined;
        let deadline = 0, nativeDrag = false;
        let stopWatching: (() => void) | undefined;
        const release = () => {
            nativeDrag = false;
            stopWatching?.();
            stopWatching = undefined;
        };
        const placement = () => model?.gripPlacement?.(view);
        let lastPlacement = placement();
        const hidden = () => {
            const node = model && host.ownerDocument.getElementById(model.grip);
            return node && view.getComputedStyle(node).display === "none";
        };
        let x: number, y: number;
        const onIdle = () => {
            const now = view.performance.now();
            // Windows consumes pointer events during a native drag, even when
            // the user pauses and resumes with the mouse button still down.
            const current = placement();
            const moved = grip && (view.screenX !== x || view.screenY !== y);
            if (grip && (current === false || lastPlacement !== current)) {
                // Layout commands and cameras following their share can move
                // a focused window without the user dragging its handle.
                // Electron releases a snapped camera before the next desktop
                // snapshot. Keep watching through that first drag away.
                nativeDrag = current === false ? nativeDrag || moved : lastPlacement === false && nativeDrag;
                lastPlacement = current;
                x = view.screenX;
                y = view.screenY;
            } else if (moved && view.document.hasFocus()) {
                x = view.screenX;
                y = view.screenY;
                deadline = now + delay;
                nativeDrag = true;
                setIdle(false);
            }
            const remaining = deadline - now;
            if (remaining > 0) {
                timer = view.setTimeout(onIdle, Math.min(interval, remaining));
                return;
            }
            timer = undefined;
            if (nativeDrag && view.document.hasFocus() && !hidden()) {
                if (now - deadline < 10000) timer = view.setTimeout(onIdle, 200);
                // Windows can keep pointer events until the drag ends. Reuse
                // the shared window timer once the fast position checks expire.
                else stopWatching = model?.watchPausedDrag(() => {
                    if (view.closed || !view.document.hasFocus() || hidden()) return release();
                    if (view.screenX === x && view.screenY === y) return;
                    release();
                    onIdle();
                });
            }
            setIdle(true);
        };
        const hide = () => {
            view.clearTimeout(timer);
            timer = undefined;
            setIdle(true);
        };
        // Pointer movements only extend the deadline. Keep one timer per active
        // video and avoid rendering or resetting a timer on every mouse event.
        const reveal = () => {
            if (timer == null && hidden()) return;
            const now = view.performance.now();
            // A release can clear nativeDrag while the idle position poll
            // is still pending. Don't extend a hidden handle's deadline.
            if (timer != null && (nativeDrag || (grip && now >= deadline))) {
                view.clearTimeout(timer);
                timer = undefined;
            }
            release();
            deadline = now + delay;
            if (timer != null) return;
            if (grip) {
                lastPlacement = placement();
                x = view.screenX;
                y = view.screenY;
            }
            setIdle(false);
            timer = view.setTimeout(onIdle, interval);
        };
        reveal();
        target.addEventListener("pointermove", reveal, true);
        if (grip) {
            target.addEventListener("pointerup", release, true);
            view.addEventListener("blur", release);
        } else {
            host.addEventListener("pointerenter", reveal);
            host.addEventListener("pointerdown", reveal, true);
            host.addEventListener("pointerleave", hide);
            view.addEventListener("blur", hide);
        }
        return () => {
            release();
            view.clearTimeout(timer);
            target.removeEventListener("pointermove", reveal, true);
            if (grip) {
                target.removeEventListener("pointerup", release, true);
                view.removeEventListener("blur", release);
            } else {
                host.removeEventListener("pointerenter", reveal);
                host.removeEventListener("pointerdown", reveal, true);
                host.removeEventListener("pointerleave", hide);
                view.removeEventListener("blur", hide);
            }
        };
    }, [host, control, model]);
    return idle;
}

function ManagerButton({ model: m, host, w }: Props & { host: HTMLElement; w?: Window; }) {
    const idle = usePointerIdle(host, "launcher");
    const shortcut = m.config.shortcuts ? " · " + m.keyLabel(m.profile.keys.manager) : "";
    return <>
        <style>{launcherCSS}</style>
        <button type="button" className="vc-sw-launch" data-sw-idle={idle} aria-label="Stream Manager"
            aria-haspopup="dialog" title={"Stream Manager" + shortcut}
            data-popout={w ? m.fullScreen(w) ? "full" : "window" : undefined}
            onMouseDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e?.stopPropagation(); if (w) m.openFromPopout(); else m.openManager(); }}>
            <BrandIcon launcher />
        </button>
    </>;
}

// Discord can replace a portal while the pointer is resting on its controls.
// A document also survives settings rebinds. Never transfer a captured drag.
const approaching = new WeakSet<Document>();

// A portal keeps controls in the same document as the video, including
// when Discord makes app-mount the fullscreen element.
function PopoutControls({ tile, model: m, host, w }: StreamProps & { host: HTMLElement; w: Window; }) {
    const doc = host.ownerDocument;
    const floating = m.options.floating;
    const full = m.fullScreen(w);
    const gripIdle = usePointerIdle(m.config.borderless && !full ? host : null, "grip", m);
    const [hover, setHover] = useState(floating && approaching.has(doc));
    const [dragging, setDragging] = useState(false);
    // Observe proximity without covering the video with a transparent hit target.
    React.useEffect(() => {
        if (!floating) {
            approaching.delete(doc);
            setHover(false);
            setDragging(false);
            return;
        }
        let shown = approaching.has(doc);
        let timer: number | undefined;
        function show(next: boolean) {
            if (shown === next && timer === undefined) return;
            if (timer !== undefined) {
                w.clearTimeout(timer);
                timer = undefined;
            }
            if (next) approaching.add(doc);
            else approaching.delete(doc);
            if (shown === next) return;
            shown = next;
            setHover(next);
        }
        const hide = () => show(false);
        function deferHide(delay: number) {
            if (!shown || timer !== undefined) return;
            approaching.delete(doc);
            timer = w.setTimeout(hide, delay);
        }
        const move = (e: PointerEvent) => {
            // Approach anywhere along the bottom. The compact bar wraps to two rows.
            const height = w.innerHeight;
            const bottom = height - e.clientY;
            const depth = Math.min(height - 12, 144, Math.max(w.innerWidth < 266 ? 110 : 96, height * .15));
            if (bottom <= depth) show(true);
            else if (bottom > depth + 40) hide();
            else deferHide(300);
        };
        const leave = (e: PointerEvent) => {
            if ((e.relatedTarget as Node | null)?.ownerDocument === doc) return;
            // Native hit testing can interrupt delivery over a windowed bar.
            // Give an interior handoff one short grace period, never an exit.
            if (e.clientX > 0 && e.clientX < w.innerWidth && e.clientY > 0 && e.clientY < w.innerHeight) deferHide(1500);
            else hide();
        };
        doc.addEventListener("pointerenter", move);
        w.addEventListener("pointermove", move, { capture: true, passive: true });
        w.addEventListener("pointerover", move, { capture: true, passive: true });
        doc.addEventListener("pointercancel", hide, true);
        doc.addEventListener("pointerleave", leave);
        w.addEventListener("blur", hide);
        return () => {
            if (timer !== undefined) w.clearTimeout(timer);
            if (!m.active || !m.options.floating) approaching.delete(doc);
            doc.removeEventListener("pointerenter", move);
            w.removeEventListener("pointermove", move, true);
            w.removeEventListener("pointerover", move, true);
            doc.removeEventListener("pointercancel", hide, true);
            doc.removeEventListener("pointerleave", leave);
            w.removeEventListener("blur", hide);
        };
    }, [floating, doc, m, w]);
    const level = floating && m.options.audio && !tile.camera ? m.level(tile) : null;
    return <>
        {m.options.button && <ManagerButton model={m} host={host} w={w} />}
        {m.expanded(w) && <button id="vc-sw-enter-fullscreen" type="button"
            style={{ position: "fixed", top: "12%", left: "50%", transform: "translateX(-50%)", zIndex: 2147483647,
                padding: "10px 16px", borderRadius: 8, color: "white", background: "#6052da", cursor: "pointer" }}
            onClick={e => { e.stopPropagation(); void m.fullscreen(w, true); }}>Enter fullscreen</button>}
        {!m.config.borderless && full && <style>{m.fullscreenCSS}</style>}
        {m.config.borderless && <>
            <style>{m.borderlessCSS(m.config.compactBar, full)}</style>
            <div id={m.grip} data-sw-idle={gripIdle} title={tile.camera ? "Drag to move this camera" : "Drag to move this stream"} />
        </>}
        {m.options.floating && <>
            <style>{controlsCSS}</style>
            <div className="vc-sw-controls" role="group" aria-label="Stream controls" data-visible={hover || dragging}
                onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                <div className="vc-sw-control-strip" style={{ backgroundColor: "rgba(19,22,32," + m.profile.opacity / 100 + ")" }}>
                    <WindowButtons model={m} tile={tile} w={w} floating />
                    {level != null && <>
                        <VolumeSlider model={m} tile={tile} level={level} onDragging={setDragging} />
                        <span>{Math.round(level)}%</span>
                        <IconButton label={m.mixing ? "Restore mix" : level ? "Mute" : "Restore"}
                            icon={level ? "volume" : "mute"}
                            onClick={() => m.act(() => m.mixing ? m.restoreMix() : m.mute(tile))} />
                    </>}
                    <button onClick={() => m.act(() => m.run("return", tile))}>Return</button>
                </div>
            </div>
        </>}
    </>;
}

export function StreamSurface({ model: m, host, popout }: Props & { host: HTMLElement; popout?: Popout; }) {
    if (!m.active || host.isConnected === false) return null;
    if (popout && (m.liveDocument(popout.w) !== popout.doc || m.getWindow(popout.tile) !== popout.w)) return null;
    return <ErrorBoundary noop>
        {ReactDOM.createPortal(
            <div className="vc-sw-layer" style={{ display: "contents" }}>
                {popout ? <PopoutControls model={m} host={host} tile={popout.tile} w={popout.w} /> : <ManagerButton model={m} host={host} />}
            </div>, host
        )}
    </ErrorBoundary>;
}

const controlsCSS = `
.vc-sw-controls {position:fixed;inset:auto 0 12px;margin:auto;width:max-content;max-width:96vw;z-index:2147483645;font:600 13px var(--font-primary,"Segoe UI",system-ui);color:#fff}
.vc-sw-controls,.vc-sw-controls * {pointer-events:none!important}
/* Keep a contrast floor on white video even with a translucent control surface. */
.vc-sw-controls {background:transparent;border-radius:12px}
.vc-sw-controls:is(:has(:focus-visible),[data-visible="true"]) {background:rgba(19,22,32,.5);-webkit-app-region:no-drag!important;app-region:no-drag!important}
.vc-sw-control-strip {display:flex;align-items:center;gap:4px;border-radius:12px;padding:5px;opacity:0;box-shadow:0 2px 10px #0003,inset 0 0 0 1px #ffffff26}
.vc-sw-controls:is(:has(:focus-visible),[data-visible="true"])>.vc-sw-control-strip {opacity:1}
.vc-sw-controls:is(:has(:focus-visible),[data-visible="true"]) :is(button,input) {pointer-events:auto!important;-webkit-app-region:no-drag;app-region:no-drag}
.vc-sw-controls input {width:100px;min-width:36px;height:30px;margin:0;accent-color:#b7b3ff;cursor:pointer}
.vc-sw-controls span {min-width:39px;text-align:right;font-variant-numeric:tabular-nums}
.vc-sw-controls input[data-boosted] + span {min-width:48px}
.vc-sw-controls button {display:grid;place-items:center;min-width:30px;height:32px;padding:0 9px;background:transparent;color:inherit;font:inherit;border:0;border-radius:7px;cursor:pointer}
.vc-sw-controls .vc-sw-icon {padding:0}
.vc-sw-controls button[aria-pressed="true"] {background:#494178;color:#dedaff}
.vc-sw-controls button[aria-pressed="true"] svg {fill:currentColor}
.vc-sw-controls button:is(:hover,:focus-visible) {background:#6052da;color:#fff}
.vc-sw-controls button:active {background:#493caf}
.vc-sw-controls :focus-visible {outline:2px solid white;outline-offset:1px}
@media (prefers-reduced-motion: no-preference) {
    .vc-sw-controls button {transition:background-color 120ms ease}
}
@media (max-width:265px) {
    .vc-sw-control-strip {display:grid;grid-template-columns:repeat(3,auto);justify-items:center}
    .vc-sw-controls input {width:70px}
}
@media (forced-colors:active) {
    .vc-sw-control-strip {background:Canvas!important;color:CanvasText;border:1px solid}
    .vc-sw-controls [aria-pressed="true"] {outline:2px solid Highlight}
}
`;
