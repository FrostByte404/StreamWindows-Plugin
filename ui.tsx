// SPDX-License-Identifier: GPL-3.0-or-later

import "./style.css";

import ErrorBoundary from "@components/ErrorBoundary";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, React, ReactDOM, useState } from "@webpack/common";
import type { ReactNode } from "react";

import type { Model } from "./controller";
import type { Action, Preset } from "./profiles";
import type { Popout } from "./overlays";
import type { Area, CameraCorner, Slot, Tile } from "./layout";

type Props = { model: Model; };
type StreamProps = Props & { tile: Tile; };
const mainPages = ["Streams", "Layouts"] as const;
const settingsPages = ["General", "Appearance", "Windows", "Automation", "Audio", "Shortcuts", "Advanced"] as const;
type Page = typeof mainPages[number] | typeof settingsPages[number];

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

function Toggle({ model, option, label, hint, requires }: Props & {
    option: Parameters<Model["changeSetting"]>[0]; label: string; hint: string; requires?: "borderless";
}) {
    const disabled = requires && !model.config[requires];
    return (
        <label className={"vc-sw-row vc-sw-switch" + (requires ? " vc-sw-child" : "")}>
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

    return <input type="range" min={0} max={200} value={Math.round(level)}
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
            <VolumeSlider model={model} tile={tile} level={value} />
            <span>{Math.round(value)}%</span>
            <IconButton label={value ? "Mute" : "Restore"} icon={value ? "volume" : "mute"} disabled={model.mixing && !solo}
                onClick={() => model.act(() => model.mute(tile))} />
            <button aria-pressed={solo} disabled={model.channelCount < 2 || (!value && !model.mixing)}
                onClick={() => model.act(() => model.mixMode(tile))}>{solo ? "End solo" : "Solo"}</button>
            <IconButton label="Reset" icon="reset" disabled={value === 100 && !model.mixing}
                onClick={() => model.act(() => model.changeLevel(tile, 100))} />
        </div>
    );
}

const symbols = {
    reset: "M4 5v6h6m-6 0a8 8 0 1 1 2 7",
    pin: "M15 3l6 6-2 2-1-1-5 5v4l-1 1-8-8 1-1h4l5-5-1-1zM8 16l-5 5",
    fullscreen: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
    restore: "M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5",
    mute: "M3 9h4l5-5v16l-5-5H3zM16 10l5 5m0-5-5 5",
    volume: "M3 9h4l5-5v16l-5-5H3zM16 9q3 3 0 6m3-9q6 6 0 12"
};

function IconButton({ label, icon, pressed, disabled, onClick }: {
    label: string; icon: keyof typeof symbols; pressed?: boolean; disabled?: boolean; onClick(): void;
}) {
    return <button type="button" className="vc-sw-icon" disabled={disabled} title={label} aria-label={label} aria-pressed={pressed} onClick={onClick}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={symbols[icon]} /></svg>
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

function inlineVideo(doc: Document, tile: Tile) {
    // A user's share and camera have different participant IDs. Never guess
    // from the name, tile order or the one video left in a focused call.
    const matches = [...doc.querySelectorAll<HTMLElement>("[data-selenium-video-tile]")]
        .filter(host => host.dataset.seleniumVideoTile === tile.participantId);
    const videos = matches.length === 1 && matches[0].querySelectorAll("video");
    return videos && videos.length === 1 ? videos[0] : undefined;
}

function VideoStats({ model, tile, w }: StreamProps & { w?: Window; }) {
    const line = React.useRef<HTMLElement>(null);
    const unavailable = "Video stats unavailable";
    const [text, setText] = useState(unavailable);
    React.useEffect(() => {
        const owner = line.current?.ownerDocument.defaultView;
        if (!owner) return;
        let previous: { video: HTMLVideoElement; frames: number; time: number; } | undefined;
        function sample() {
            const before = previous;
            previous = undefined;
            if (!owner || owner.document.hidden || !model.active) return setText(unavailable);
            const doc = w && model.liveDocument(w);
            const video = w ? doc && popoutVideo(doc) : inlineVideo(owner.document, tile);
            if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.ended)
                return setText(unavailable);
            const size = "Video " + video.videoWidth + " × " + video.videoHeight;
            if (video.paused) return setText(size + " · Paused");
            let rate = "—";
            try {
                const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality();
                const frames = totalVideoFrames - droppedVideoFrames;
                const time = owner.performance.now();
                if (Number.isFinite(frames) && frames > 0) {
                    if (before?.video === video && frames >= before.frames && time > before.time)
                        rate = String(Math.round(1000 * (frames - before.frames) / (time - before.time)));
                    previous = { video, frames, time };
                }
            } catch { /* Some playback paths expose dimensions only. */ }
            setText(size + " · " + rate + " FPS");
        }
        sample();
        const timer = owner.setInterval(sample, 1000);
        return () => owner.clearInterval(timer);
    }, [model, tile.key, w]);
    return <small ref={line} className="vc-sw-stats" title={"Video resolution and playback rate: " + text}>{text}</small>;
}

function Landscape({ cool }: { cool: boolean; }) {
    return <svg className="vc-sw-scene vc-sw-landscape" data-cool={cool} aria-hidden="true" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
        <path fill="#fffce8" d="M128 19l1.5 5 5 1-5 1.5L128 32l-1.5-5.5-5-1.5 5-1zm86-7 1 3 3 1-3 1-1 3-1-3-3-1 3-1zM58 22h2v2h-2zM185 26h2v2h-2zM31 43h2v2h-2zM266 35h2v2h-2zM97 12h2v2h-2z" />
        {cool ? <>
            <path fill="#62ebda" opacity=".32" d="M45 110Q144 75 160 38T295 0H188Q165 5 140 41T45 110Z" />
            <path fill="#b3ffd6" opacity=".35" d="M104 91Q180 56 211 45T320 9V0Q273 24 210 40T104 91Z" />
            <path fill="#dffff1" d="M86 25a23 23 0 1 0 19 32A26 26 0 0 1 86 25Z" />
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

// A local preview of playback Discord already owns. No new media connection,
// storage, or frame export. Keep the landscape underneath for unavailable video.
function Thumbnail({ model, w, camera, cool, inline }: Props & { w?: Window; camera?: boolean; cool: boolean; inline?: Tile; }) {
    const canvas = React.useRef<HTMLCanvasElement>(null);
    const doc = w && model.liveDocument(w);
    React.useEffect(() => {
        const target = canvas.current;
        const owner = target?.ownerDocument.defaultView;
        if (!target || !owner || (!doc && !inline)) return;
        let timer: number;
        let visible = true;
        const clear = () => {
            if (target.hidden) return;
            target.hidden = true;
            target.width = 320; // Reset the backing buffer too.
        };
        const paint = () => {
            if (!model.active || !target.isConnected || (w && model.liveDocument(w) !== doc)) return clear();
            timer = owner.setTimeout(paint, 600);
            if (!visible || target.ownerDocument.hidden) return clear();
            try {
                const video = doc ? popoutVideo(doc) : inline && !w ? inlineVideo(owner.document, inline) : undefined;
                if (!video || video.paused || video.ended || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return clear();
                const context = target.getContext("2d");
                if (!context) return clear();
                const scale = Math.min(target.width / video.videoWidth, target.height / video.videoHeight);
                const width = video.videoWidth * scale, height = video.videoHeight * scale;
                context.fillStyle = "#0c1020";
                context.fillRect(0, 0, target.width, target.height);
                context.drawImage(video, (target.width - width) / 2, (target.height - height) / 2, width, height);
                target.hidden = false;
            } catch { clear(); }
        };
        const observer = owner.IntersectionObserver && new owner.IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            if (!visible) clear();
        });
        if (target.parentElement) observer?.observe(target.parentElement);
        paint();
        return () => { observer?.disconnect(); owner.clearTimeout(timer); clear(); };
    }, [doc, w, model, inline?.participantId]);
    return <>
        {camera ? <WebcamArt /> : <Landscape cool={cool} />}
        <canvas ref={canvas} aria-hidden="true" width={320} height={180} hidden />
    </>;
}

function BrandIcon({ launcher = false }: { launcher?: boolean; }) {
    const size = launcher ? 22 : 28;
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

function MonitorMap({ model: m, tiles, screens, windows, locations, selected, blocked }: Props & {
    tiles: Tile[]; screens: Area[]; windows: (Window | undefined)[]; locations: (Area | undefined)[]; selected: number; blocked: boolean;
}) {
    const tile = tiles[selected], w = windows[selected];
    const name = m.titleFor(m.slotOwner(tile));
    return <div className="vc-sw-map" role="group" aria-label="Monitor map">
        {monitorOrder(screens).map(({ screen, index }) => {
            const current = locations[selected] === screen;
            const label = "Display " + (index + 1);
            const action = (w ? "Move " : "Pop out ") + name + " to " + label;
            const sources = tiles.map((_, i) => i).filter(i => locations[i] === screen);
            return <button key={index} className="vc-sw-monitor" aria-label={action} aria-current={current || undefined}
                title={current ? name + " is on " + label : action}
                aria-disabled={blocked || current} onClick={() => {
                    if (!blocked && !current) m.act(() => m.sendToDisplay(tile, screen, w));
                }}>
                <span className="vc-sw-caption">{label}</span>
                <span className="vc-sw-screen">
                    {!sources.length && <span className="vc-sw-vacant"><span aria-hidden="true">+</span>{blocked ? "Empty" : w ? "Move here" : "Open here"}</span>}
                    {sources.slice(0, 4).map(i => {
                        const source = tiles[i], win = windows[i]!;
                        const overlay = source.camera && sources.length === 2 ? m.overlayCorner(win) : undefined;
                        return <span className="vc-sw-feed" key={source.key} data-overlay={overlay}>
                            <Thumbnail model={m} w={win} camera={source.camera} cool={i % 2 === 1} />
                            <span><SourceIcon camera={source.camera} /><span>{m.titleFor(m.slotOwner(source))}</span>
                                {m.isPinned(source, win) && <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" aria-label="Pinned"><path d={symbols.pin} /></svg>}
                            </span>
                        </span>;
                    })}
                    {sources.length > 4 && <span className="vc-sw-extra">+{sources.length - 4}</span>}
                </span>
                <small>{screen.width} × {screen.height}</small>
            </button>;
        })}
    </div>;
}

type CardProps = StreamProps & { index: number; selected: boolean; select(key: string): void; w?: Window; screens: Area[]; display?: Area; single: boolean; canFocus: boolean; outside: boolean; };

type CardState = { area?: Area; name: string; level?: number; hasDefault: boolean; savedLevel: boolean; };

function StreamCard({ tile, model: m, index, selected, select, w, screens, display, single, canFocus, outside,
    area, name, level, hasDefault, savedLevel }: CardProps & CardState) {
    const focused = m.focused === tile.key;
    const position = !w ? (outside ? "Opening…" : "In call")
        : m.fullScreen(w) ? "Fullscreen" : m.minimized(w) ? "Minimized" : "Window " + area?.width + " × " + area?.height;
    const title = tile.camera ? name.replace(/ · Camera$/, "") : name;
    return (
        <div className="vc-sw-card vc-sw-video" role="group" aria-label={name}>
            <div className="vc-sw-row">
                <button className="vc-sw-source" aria-label={"Select " + name} aria-pressed={selected}
                    aria-describedby={"vc-sw-info-" + index}
                    title={"Select " + name + " on the monitor map"} onClick={() => select(tile.key)}>
                    <SourceIcon camera={tile.camera} />
                    <span><strong title={name}>{title}</strong>
                        <span id={"vc-sw-info-" + index}>
                            <small>{tile.camera ? "Camera" : "Screen share"} · {position}</small>
                            <VideoStats model={m} tile={tile} w={w} />
                        </span>
                    </span>
                </button>
                {tile.camera ? <div className="vc-sw-voice"><small>Uses voice chat</small></div> : <Volume model={m} tile={tile} value={level} />}
                <select className="vc-sw-display" aria-label={(w ? "Move " : "Pop out ") + name + " to display"} value=""
                    disabled={!!w && !m.movable(w)} aria-disabled={!w && outside || undefined}
                    onChange={e => {
                        if (!w && outside) return;
                        const value = e.currentTarget.value;
                        if (value === "detect") return void m.detectDisplays();
                        const s = value && screens[Number(value)];
                        if (s) m.act(() => m.sendToDisplay(tile, s, w));
                    }}>
                    <option value="" disabled>{display ? "Display " + (screens.indexOf(display) + 1) : w ? "Move to…" : "Open on…"}</option>
                    {screens.map((s, i) => (
                        <option key={i} value={i} disabled={!w && outside}>Display {i + 1} · {s.width} × {s.height} · {s.left}, {s.top}</option>
                    ))}
                    <option value="detect" disabled={!w && outside}>Find displays…</option>
                </select>
                {w ? <>
                    <WindowButtons model={m} tile={tile} w={w} />
                    <button onClick={() => m.act(() => m.run("return", tile))}>Return</button>
                </> : m.opening(tile) ? <button onClick={() => m.act(() => m.run("return", tile))}>Cancel</button>
                    : <button className={single ? "vc-sw-primary" : undefined} disabled={outside}
                        onClick={() => m.act(() => m.run("open", tile))}>Pop out</button>}
                {(w || level != null) && <details className="vc-sw-more">
                    <summary aria-label={"More actions for " + name}>More</summary>
                    <div className="vc-sw-actions">
                        {w && <>
                            <button aria-pressed={focused} disabled={!focused && !canFocus}
                                title={!focused && !canFocus ? "Focus needs room for two windowed videos on this display." : undefined}
                                onClick={() => m.act(() => m.focusMode(tile))}>{focused ? "Exit focus" : "Focus mode"}</button>
                            <button onClick={() => w.focus()}>Bring forward</button>
                            <button onClick={() => m.act(() => m.saveDefault(tile))}>
                                {hasDefault ? "Update default" : "Set default"}
                            </button>
                        </>}
                        {level != null && <button disabled={m.mixing} onClick={() => m.act(() => m.saveLevel(tile))}>
                            {savedLevel ? "Update level" : "Save level"}
                        </button>}
                    </div>
                </details>}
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
        m.options.audio, level, savedLevel, m.solo === t.key, m.mixing, m.channelCount
    ]);
}

function Streams({ model: m, design }: Props & { design(): void; }) {
    const [selection, select] = useState("");
    const tiles = m.visibleTiles;
    const { windows, count, outside, canOpen, canReturn, canTile, focusable } = m.windowActions(tiles);
    if (!tiles.length && !canReturn) return <div className="vc-sw-card vc-sw-empty">
        <strong>Ready for video</strong>
        <p>Join a call with a live camera or watch a screen share to open it here. You can plan your windows before the call.</p>
        <div className="vc-sw-actions">
            <button className="vc-sw-primary" onClick={design}>Design a layout</button>
            <button onClick={() => void m.detectDisplays()}>Find displays</button>
        </div>
        {m.config.shortcuts && <small>Open Stream Manager with <kbd>{m.keyLabel(m.profile.keys.manager)}</kbd></small>}
    </div>;
    const screens = m.monitors(windows);
    const locations = windows.map(w => w && m.displayFor(m.windowArea(w), screens));
    const selected = Math.max(0, tiles.findIndex(t => t.key === selection));
    const active = windows[selected];
    return (
        <>
            {!!tiles.length && !!screens.length && <MonitorMap model={m} tiles={tiles} screens={screens} windows={windows}
                locations={locations} selected={selected} blocked={active ? !m.movable(active) : outside.has(tiles[selected])} />}
            <div className="vc-sw-sources">
                {tiles.map((t, i) => <Card key={t.key} model={m} index={i} tile={t} w={windows[i]} screens={screens}
                    selected={selected === i} select={select} outside={outside.has(t)} display={locations[i]}
                    single={tiles.length === 1} canFocus={!!windows[i] && focusable.has(windows[i])} />)}
            </div>
            <div className="vc-sw-tools">
                <p className="vc-sw-count">{tiles.length} {tiles.length === 1 ? "video" : "videos"} · {count} popped out · {screens.length} {screens.length === 1 ? "display" : "displays"}</p>
                {m.focused && <Row title="Focus mode" hint="Temporarily arranged on one display.">
                    <button onClick={() => m.act(m.endFocus)}>Restore windows</button>
                </Row>}
                {m.mixing ? <button onClick={() => m.act(m.restoreMix)}>Restore mix</button>
                    : m.options.audio && m.channelCount > 0 && <button onClick={() => m.act(() => m.mixMode())}>Mute all streams</button>}
                <div className="vc-sw-actions">
                    <button onClick={() => void m.detectDisplays()}>Find displays</button>
                    {(["home", "return", "open", "grid"] as const).map(id => {
                        const available = id === "return" ? canReturn : id === "open" ? tiles.length > 1 && canOpen
                            : count >= (id === "grid" ? 2 : 1);
                        if (!available) return null;
                        const primary = id === "open" || (id === "grid" && !canOpen && canTile);
                        const disabled = id === "grid" && !canTile;
                        return <button key={id} className={primary ? "vc-sw-primary" : undefined}
                            disabled={disabled} title={disabled ? "Put two windowed videos on the same display to tile them." : undefined}
                            onClick={() => m.act(() => m.run(id))}>{m.labels[id]}</button>;
                    })}
                </div>
            </div>
        </>
    );
}

type Draft = { slots: Slot[]; name: string; editing?: Preset; selected?: number; dirty?: boolean; };
type Design = { draft: Draft | null; edit(draft: Draft | null): void; };
const noSlotRoom = "No room on this display. Resize or remove a slot first.";

function Editor({ model: m, draft, edit, screens }: Props & { screens: Area[]; draft: Draft; edit: Design["edit"]; }) {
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
    React.useEffect(reveal, [selected, slots.length]);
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
        close();
    }
    // Use the preview's coordinate system. Rebase only the slot actually edited.
    const screen = locations[selected] ?? active?.screen;
    const area = active && m.scaleArea(active.area, active.screen, screen);
    function adjust(key: keyof Area, value: number) {
        if (!Number.isFinite(value)) return;
        const next = { ...area, [key]: Math.round(value) + (key === "left" || key === "top" ? screen[key] : 0) };
        next.width = Math.max(180, Math.min(screen.width, next.width));
        next.height = Math.max(100, Math.min(screen.height, next.height));
        if (!m.sameArea(next, area)) update(selected, { screen, area: m.scaleArea(next, screen, screen) });
    }
    return <>
        <div className="vc-sw-actions vc-sw-save">
            <input type="text" aria-label="Design name" maxLength={36} placeholder="Layout name"
                value={name} onChange={e => edit({ ...draft, name: e.currentTarget.value, dirty: true })} />
            <button className="vc-sw-primary" disabled={!slots.length} onClick={save}>{draft.editing ? "Save changes" : "Save layout"}</button>
            <button disabled={!slots.length || !tiles.length}
                onClick={() => m.act(() => m.applyPreset({ name: name.trim() || "preview", slots }))}>Apply now</button>
            <button title="Discard edits and keep any applied moves" onClick={close}>Cancel</button>
        </div>
        <p className="vc-sw-design-hint">Save keeps windows in place. Apply now moves them and turns off auto-tile.</p>
        <SlotWarning model={m} screens={screens} slots={slots} />
        <div className="vc-sw-actions">
            <button onClick={() => void m.detectDisplays()}>Find displays</button>
            {tiles.map(t => (
                <button key={t.key} draggable title="Drag onto a slot or assign to the selected slot" disabled={!active} aria-pressed={active?.owner === m.slotOwner(t)}
                    onDragStart={e => e.dataTransfer.setData("application/x-streamwindows", m.slotOwner(t))}
                    onClick={() => assign(selected, m.slotOwner(t))}>{m.titleFor(m.slotOwner(t))}</button>
            ))}
        </div>
        {missing && <p>Some slots use missing displays. Select them below to move them to another display.</p>}
        <div className="vc-sw-displays">
            {monitorOrder(screens).map(({ screen, index }) => (
                <div key={index}>
                    <strong>Display {index + 1}</strong>
                    <small>{screen.width} × {screen.height} · {screen.left}, {screen.top}</small>
                    <select aria-label={"Template for display " + (index + 1)} value=""
                        onChange={e => arrange(screen, e.currentTarget.value)}>
                        <option value="" disabled>{locations.includes(screen) ? "Change template…" : "Choose template…"}</option>
                        {["Single", "Side by side", "Vertical stack", "Four-grid", "One large + two small", "Ultrawide", "Clear display"]
                            .map(label => <option key={label}>{label}</option>)}
                    </select>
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
                                onClick={() => select(i)}
                                style={{ left: (a.left - screen.left) * 100 / screen.width + "%",
                                    top: (a.top - screen.top) * 100 / screen.height + "%",
                                    width: a.width * 100 / screen.width + "%", height: a.height * 100 / screen.height + "%" }}>
                                {source && <Thumbnail key={source.key} model={m} inline={source} w={m.getWindow(source)} camera={source.camera} cool={i % 2 === 1} />}
                                <span>{i + 1} · {label}{s.pin && " · Pinned"}</span>
                            </button>;
                        })}
                    </div>
                </div>
            ))}
        </div>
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
                    onChange={e => {
                        const screen = screens[Number(e.currentTarget.value)];
                        update(selected, { screen, area: m.scaleArea(active.area, active.screen, screen) });
                    }}>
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

function LayoutRow({ model: m, preset, edit, share, screens }: Props & { screens: Area[]; preset: Preset; edit(draft: Draft): void; share(text: string): void; }) {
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
        <Row title={preset.name} hint={preset.slots.length + (preset.slots.length === 1 ? " window" : " windows")}>
            {confirm ? <>
                {partial && <span role="alert">
                    {`Replace ${preset.slots.length} saved ${preset.slots.length === 1 ? "slot" : "slots"} with ${partial.slots.length}? ` +
                        (partial.skipped ? `Skipped ${partial.skipped} open ${partial.skipped === 1 ? "window" : "windows"}. ` : "") +
                        "Cancel to keep the original."}
                </span>}
                <button onClick={commit}>{partial ? (fewer ? "Save fewer windows" : "Save partial layout")
                    : confirm === "update" ? "Replace layout" : "Delete layout"}</button>
                <button onClick={() => setConfirm(null)}>Cancel</button>
            </> : <>
                <SlotWarning model={m} screens={screens} slots={preset.slots} />
                <button onClick={() => m.act(() => m.applyPreset(preset))}>Apply</button>
                <button onClick={() => edit({ ...preset, editing: preset })}>Edit / rename</button>
                <button onClick={() => edit({ slots: preset.slots, name: preset.name.slice(0, 31) + " copy" })}>Duplicate</button>
                <button onClick={() => share(m.exportLayout(preset.slots))}>Export</button>
                <button onClick={() => setConfirm("update")}>Update</button>
                <button onClick={() => setConfirm("delete")}>Delete</button>
            </>}
        </Row>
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

function BuiltInLayouts({ model: m, screens }: Props & { screens: Area[]; }) {
    const [display, setDisplay] = useState(0);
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
    const screen = screens[display];
    function source(label: string, tiles: Tile[], tile?: Tile) {
        if (!tile) return null;
        return <label>{label}
            <select aria-label={label + " video"} value={tile.key} disabled={tiles.length === 1}
                onChange={e => setChoices({ ...choices, [label]: e.currentTarget.value })}>
                {tiles.map(t => <option key={t.key} value={t.key}>{m.titleFor(m.slotOwner(t))}</option>)}
            </select>
        </label>;
    }
    function preview(tile: Tile | undefined, camera = false, cool = false) {
        return <span key={tile?.key}>
            <Thumbnail model={m} w={tile && m.getWindow(tile)} inline={tile} camera={tile?.camera ?? camera} cool={cool} />
        </span>;
    }
    function apply(a: Tile, b: Tile, position?: CameraCorner) {
        m.act(() => m.applyPair(screen, a.key, b.key, position));
    }
    return <div role="group" aria-label="Built-in layouts" className="vc-sw-builtins">
        <div className="vc-sw-actions">
            <strong>Built-in layouts</strong>
            <select aria-label="Layout display" value={screen ? display : ""} onChange={e => setDisplay(Number(e.currentTarget.value))}>
                {!screen && <option value="" disabled>Choose display…</option>}
                {screens.map((s, i) => <option key={i} value={i}>Display {i + 1} · {s.width} × {s.height}</option>)}
            </select>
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
                <strong>Camera over stream</strong>
                {share && camera ? <div>{source("Stream", shares, share)}{source("Camera", cameras, camera)}</div>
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

function Layouts({ model: m, draft, edit }: Props & Design) {
    const [name, setName] = useState("");
    const screens = m.monitors(m.visibleTiles.map(m.getWindow));
    function preferred(s: Slot) {
        const display = s.screen && m.displayFor(s.screen, screens);
        return (display ? "Display " + (screens.indexOf(display) + 1) : "Display unavailable")
            + " · " + s.area.width + " × " + s.area.height + (s.pin ? " · Pinned" : "");
    }
    const [transfer, setTransfer] = useState<string | null>(null);
    const [code, setCode] = useState("");
    if (draft) return <Editor model={m} draft={draft} edit={edit} screens={screens} />;
    if (transfer !== null) return <>
        <h3>{transfer ? "Export layout" : "Import layout"}</h3>
        <p>{transfer ? "Copy this text to share sizes, positions and pins. Streamer IDs and the layout name are omitted."
            : "Paste an exported layout. Displays are assigned in order. Review the preview before saving."}</p>
        <textarea aria-label="Layout JSON" value={transfer || code} readOnly={!!transfer}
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
            <button onClick={() => setTransfer(null)}>Back</button>
        </div>
    </>;
    function save() {
        const error = m.savePreset(name);
        if (!error) setName("");
        m.notify(error || "Layout saved.");
    }
    return (
        <>
            <div className="vc-sw-actions">
                <button className="vc-sw-primary" aria-label="Design layout" onClick={() => edit({ slots: [], name: "" })}>Design layout</button>
                <button onClick={() => setTransfer("")}>Import</button>
                <button onClick={() => void m.detectDisplays()}>Find displays</button>
            </div>
            <BuiltInLayouts model={m} screens={screens} />
            <h3>Custom layouts</h3>
            <p>Design a layout with custom slots or save your open windows and pins. Applying a layout turns off Auto-tile.</p>
            <div className="vc-sw-actions">
                <input type="text" maxLength={36} value={name} placeholder="Layout name" aria-label="Layout name"
                    onChange={e => setName(e.currentTarget.value)}
                    onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) save(); }} />
                <button className="vc-sw-primary" onClick={save}>Save current</button>
            </div>
            {m.profile.presets.map(p => <LayoutRow screens={screens} key={p.name} model={m} preset={p} edit={edit} share={setTransfer} />)}
            <h3>Streamer defaults</h3>
            {!m.profile.friends.length && <p>Choose More → Set default on an open stream to remember its display, position and pin across calls.</p>}
            {m.profile.friends.map(s => (
                <Row key={s.owner} title={m.titleFor(s.owner)} hint={preferred(s)}>
                    <button onClick={() => m.forget(s.owner)}>Forget</button>
                </Row>
            ))}
        </>
    );
}

function Shortcuts({ model: m }: Props) {
    const [recording, setRecording] = useState<Action | null>(null);
    return (
        <>
            <p>Select a shortcut and press the new keys. Escape cancels. Fullscreen requires Borderless.</p>
            <Toggle model={m} option="shortcuts" label="Main window shortcuts" hint="Active while Discord has focus, outside text fields." />
            {(Object.keys(m.defaults) as Action[]).map(action => (
                <Row key={action} title={m.labels[action]}>
                    <button data-sw-recording={recording === action || undefined} aria-pressed={recording === action} onClick={() => setRecording(action)}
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
            <button onClick={m.resetKeys}>Reset shortcuts</button>
        </>
    );
}

function AudioSettings({ model: m }: Props) {
    const tiles = m.visibleTiles.filter(t => !t.camera);
    const solo = tiles.find(t => t.key === m.solo);
    const title = solo ? "Solo · " + m.titleFor(solo.ownerId) : m.mixing ? "Streams muted" : "Stream connections";
    return <>
        <Toggle model={m} option="audio" label="Enable stream volume"
            hint="Adjust volume, mute or solo on Streams. Discord voice and camera audio stay unchanged." />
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
                    Reset returns a share to 100%. On Streams, choose More → Save level to reuse it next time.</p>
                <p>Auto uses Discord’s stream volume when available. Discord may remember changes.
                    Gain (0–2) and Percent (0–200) override the connection scale until reconnect.</p>
            </details>
            {!!m.profile.volumes.length && <>
                <h3>Saved levels</h3>
                {m.profile.volumes.map(v => (
                    <Row key={v.owner} title={m.titleFor(v.owner)} hint={Math.round(v.level) + "%"}>
                        <button onClick={() => m.act(() => m.forgetLevel(v.owner))}>Forget level</button>
                    </Row>
                ))}
            </>}
        </>}
    </>;
}

function Support({ model: m }: Props) {
    const [report, setReport] = useState("");
    return <>
        <div className="vc-sw-card">
            <Row title="StreamWindows 1.3.0" hint={m.updateStatus || "Check GitHub for a newer stable version."}>
                <button disabled={m.checking} onClick={() => void m.checkUpdates()}>Check for updates</button>
                <a href={m.releasePage} target="_blank" rel="noreferrer">Releases ↗</a>
            </Row>
        </div>
        <h3>Performance</h3>
        <Toggle model={m} option="eco" label="Reduce background checks" hint="Slower position and interruption checks reduce background work." />
        <h3>Diagnostics</h3>
        <Toggle model={m} option="debug" label="Local diagnostics" hint="Keep up to 30 events in memory. Turning this off clears them." />
        <p>The report includes feature settings, counts and any recorded events. It leaves out names, IDs and file paths. Nothing is uploaded.</p>
        <div className="vc-sw-actions">
            <button onClick={() => setReport(m.diagnosticReport())}>{report ? "Refresh report" : "Preview report"}</button>
            {report && <>
                <a download="StreamWindows-diagnostics.json" href={"data:application/json;charset=utf-8," + encodeURIComponent(report)}>Save JSON</a>
                <button onClick={() => setReport("")}>Close report</button>
            </>}
        </div>
        {report && <textarea aria-label="Diagnostics report" value={report} readOnly onFocus={e => e.currentTarget.select()} />}
    </>;
}

function PageContent({ page, model: m, draft, edit, design }: Props & Design & { page: Page; design(): void; }) {
    const toggle = (option: Parameters<Model["changeSetting"]>[0], label: string, hint: string) =>
        <Toggle model={m} option={option} label={label} hint={hint} />;
    switch (page) {
        case "Streams": return <Streams model={m} design={design} />;
        case "Layouts": return <Layouts model={m} draft={draft} edit={edit} />;
        case "Shortcuts": return <Shortcuts model={m} />;
        case "General": return <>
            {toggle("button", "Show Stream Manager button", "Move over a share, camera or popout to show the button. It fades when idle.")}
            {toggle("pinNew", "Pin new popouts", "Keep streams opened by StreamWindows above other windows.")}
            {toggle("profiles", "Use streamer defaults", "Saved positions, sizes and pins take priority over call history.")}
        </>;
        case "Appearance": return <>
            {toggle("borderless", "Borderless fullscreen", "Keep the title bar until fullscreen. Double-click the picture or use the fullscreen shortcut.")}
            <Toggle model={m} option="compactBar" label="Compact bar" requires="borderless" hint="The drag handle hides after 1.5 seconds without movement." />
            {toggle("floating", "Floating controls", "Hover near the bottom center of a popped-out stream to see its controls.")}
            <label className="vc-sw-row vc-sw-child">
                <div><strong>Control opacity</strong><small>{m.options.floating ? m.profile.opacity + "%" : "Enable Floating controls to adjust opacity."}</small></div>
                <input aria-label="Control opacity" type="range" min={40} max={100} value={m.profile.opacity} disabled={!m.options.floating}
                    onChange={e => m.opacity(e.currentTarget.valueAsNumber)} onPointerUp={m.flushOpacity} onBlur={m.flushOpacity} />
            </label>
        </>;
        case "Windows": return <>
            {toggle("snap", "Snap to edges", "Align edges within 12 pixels. Drag a camera within 32 pixels of a stream corner to keep it above the stream.")}
            {toggle("aspect", "Match video shape", "Fit the video ratio after a resize. Uses 16:9 until video dimensions load.")}
            {toggle("remember", "Remember each call", "Restore the last window position and size for each video.")}
            <button onClick={() => void m.detectDisplays()}>Find displays</button>
            <p>If display access is unavailable, drag a popout to the display first. Exit fullscreen before moving windows.</p>
        </>;
        case "Automation": return <>
            <p>Choose when to open screen shares and cameras in separate windows.</p>
            {toggle("autoOpen", "Auto-open", "Pop out a screen share when you start watching it.")}
            {toggle("autoCameras", "Auto-open cameras", "Open a popout when someone starts a camera in your call. Your own preview stays in Discord.")}
            {toggle("autoTile", "Auto-tile", "Rearrange windows on each display after opening or closing a popout. Overrides saved positions and sizing.")}
            {toggle("restore", "Restore after interruption", "Reopen popouts when viewing resumes in this call within two minutes. You may need to click Watch again.")}
        </>;
        case "Audio": return <AudioSettings model={m} />;
        case "Advanced": return <Support key={String(m.options.debug)} model={m} />;
    }
}

const icons = {
    Streams: "M3 4h18v14H3z M8 21h8 M12 18v3 M10 8l5 3-5 3z",
    Layouts: "M3 4h18v16H3z M13 4v16 M13 12h8"
};

type ManagerProps = Props & {
    modalProps: RenderModalProps;
    dialog: { confirm?: () => void; close(): void; };
};
export function Manager({ model, modalProps, dialog }: ManagerProps) {
    useModel(model);
    const [page, setPage] = useState<Page>("Streams");
    const [draft, setDraft] = useState<Draft | null>(null);
    const [discard, askDiscard] = useState(false);
    function select(next: Page) {
        if (next !== page) model.clearStatus();
        setPage(next);
    }
    function edit(next: Draft | null) {
        if (model.status === noSlotRoom && (!next || next.slots !== draft?.slots || next.selected !== draft?.selected))
            model.clearStatus();
        setDraft(next);
    }
    React.useEffect(() => {
        if (!draft?.dirty) return;
        dialog.confirm = () => askDiscard(true);
        return () => { delete dialog.confirm; };
    }, [dialog, draft?.dirty]);
    return (
        <Modal {...modalProps} title="Stream Manager" size="lg">
            <div id="vc-stream-windows-manager">
                <nav aria-label="Stream Manager pages">
                    <BrandIcon />
                    {mainPages.map(name => (
                        <button key={name} title={name} aria-label={name} aria-pressed={name === page} onClick={() => select(name)}>
                            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
                                <path d={icons[name]} />
                            </svg>
                            {name}
                        </button>
                    ))}
                    <label className="vc-sw-settings">
                        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                            <path d="M9.2 4.3 10 2h4l.8 2.3 2.4 1.4 2.4-.4 2 3.4-1.5 2v2.6l1.5 2-2 3.4-2.4-.4-2.4 1.4L14 22h-4l-.8-2.3-2.4-1.4-2.4.4-2-3.4 1.5-2v-2.6l-1.5-2 2-3.4 2.4.4Z" />
                            <circle cx="12" cy="12" r="3.4" />
                        </svg>
                        <select aria-label="Settings" title="Settings" value={settingsPages.find(p => p === page) ?? ""}
                            onChange={e => select(e.currentTarget.value as Page)}>
                            <option value="" disabled>Settings</option>
                            {settingsPages.map(name => <option key={name}>{name}</option>)}
                        </select>
                    </label>
                </nav>
                <section key={page} aria-label={page}>
                    <h2>{page}</h2>
                    <ErrorBoundary>
                        {model.health.length > 0 && <div role="alert">
                            <strong>Stream controls paused</strong>
                            <p>Discord functions unavailable · {model.health.join(", ")}</p>
                            <p>Retry after Discord loads. If this continues, check for a compatible client or restore your previous build in the installer.</p>
                            <button onClick={() => model.recheck()}>Check again</button>
                        </div>}
                        {discard ? <div role="alert" className="vc-sw-card">
                            <strong>Discard your unsaved layout changes?</strong>
                            <div className="vc-sw-actions">
                                <button className="vc-sw-primary" onClick={() => { askDiscard(false); select("Layouts"); }}>Keep editing</button>
                                <button onClick={dialog.close}>Discard and close</button>
                            </div>
                        </div> : model.ready ? <PageContent model={model} page={page} draft={draft} edit={edit}
                            design={() => { if (!draft) edit({ slots: [], name: "" }); select("Layouts"); }} />
                            : !model.health.length && <p>Loading settings…</p>}
                    </ErrorBoundary>
                </section>
                <footer role="status">{model.canUndoLayout && (page === "Streams" || page === "Layouts")
                    ? <>{model.status || "Previous layout available."}
                        <button className="vc-sw-undo" aria-label="Undo layout" onClick={event => {
                            const button = event.currentTarget;
                            if (button === button.ownerDocument.activeElement)
                                button.closest("#vc-stream-windows-manager")?.querySelector<HTMLButtonElement>("nav [aria-pressed=true]")?.focus({ preventScroll: true });
                            model.act(model.undoLayout);
                        }}>Undo</button></>
                    : model.status}</footer>
            </div>
        </Modal>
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
.vc-sw-launch:hover,.vc-sw-launch:focus-visible {background:#4958cc}
.vc-sw-launch:focus-visible {outline:2px solid white; outline-offset:2px}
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

// A portal keeps controls in the same document as the video, including
// when Discord makes app-mount the fullscreen element.
function PopoutControls({ tile, model: m, host, w }: StreamProps & { host: HTMLElement; w: Window; }) {
    const floating = m.options.floating;
    const full = m.fullScreen(w);
    const gripIdle = usePointerIdle(m.config.borderless && !full ? host : null, "grip", m);
    const [hover, setHover] = useState(false);
    const [dragging, setDragging] = useState(false);
    // Observe proximity without covering the video with a transparent hit target.
    React.useEffect(() => {
        if (!floating) {
            setHover(false);
            setDragging(false);
            return;
        }
        const doc = w.document;
        const hide = () => setHover(false);
        const move = (e: PointerEvent) => setHover(e.clientY >= w.innerHeight - (w.innerWidth < 266 ? 110 : 76)
            && Math.abs(e.clientX - w.innerWidth / 2) <= 190);
        doc.addEventListener("pointermove", move, { capture: true, passive: true });
        doc.addEventListener("pointerleave", hide);
        w.addEventListener("blur", hide);
        return () => {
            doc.removeEventListener("pointermove", move, true);
            doc.removeEventListener("pointerleave", hide);
            w.removeEventListener("blur", hide);
        };
    }, [floating, w]);
    const level = floating && m.options.audio && !tile.camera ? m.level(tile) : null;
    return <>
        {m.options.button && <ManagerButton model={m} host={host} w={w} />}
        {m.expanded(w) && <button id="vc-sw-enter-fullscreen" type="button"
            style={{ position: "fixed", top: "12%", left: "50%", transform: "translateX(-50%)", zIndex: 2147483647,
                padding: "12px 18px", borderRadius: 8, color: "white", background: "#4955c9", cursor: "pointer" }}
            onClick={e => { e.stopPropagation(); void m.fullscreen(w, true); }}>Enter fullscreen</button>}
        {!m.config.borderless && full && <style>{m.fullscreenCSS}</style>}
        {m.config.borderless && <>
            <style>{m.borderlessCSS(m.config.compactBar, full)}</style>
            <div id={m.grip} data-sw-idle={gripIdle} title="Drag to move this stream" />
        </>}
        {m.options.floating && <>
            <style>{controlsCSS}</style>
            <div className="vc-sw-controls" role="group" aria-label="Stream controls" data-visible={hover || dragging}
                onPointerCancel={() => setHover(false)}
                onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                <div style={{ backgroundColor: "rgba(19,22,32," + m.profile.opacity / 100 + ")" }}>
                    <WindowButtons model={m} tile={tile} w={w} floating />
                    {level != null && <>
                        <VolumeSlider model={m} tile={tile} level={level} onDragging={setDragging} />
                        <span>{Math.round(level)}%</span>
                        <IconButton label={m.mixing ? "Restore mix" : level ? "Mute" : "Restore"}
                            icon={level && !m.mixing ? "mute" : "volume"}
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
.vc-sw-controls {position:fixed;inset:auto 0 12px;margin:auto;width:max-content;max-width:96vw;z-index:2147483645;font:600 13px system-ui;color:#fff}
.vc-sw-controls,.vc-sw-controls * {pointer-events:none!important}
/* Keep a contrast floor on white video even with a translucent control surface. */
.vc-sw-controls {background:transparent;border-radius:12px}
.vc-sw-controls:is(:has(:focus-visible),[data-visible="true"]) {background:rgba(19,22,32,.5)}
.vc-sw-controls>div {display:flex;align-items:center;gap:4px;border-radius:12px;padding:5px;opacity:0;box-shadow:0 2px 10px #0003}
.vc-sw-controls:is(:has(:focus-visible),[data-visible="true"])>div {opacity:1}
.vc-sw-controls:is(:has(:focus-visible),[data-visible="true"]) :is(button,input) {pointer-events:auto!important;-webkit-app-region:no-drag;app-region:no-drag}
.vc-sw-controls input {width:100px;min-width:36px;height:30px;margin:0;accent-color:#adb5ff}
.vc-sw-controls span {min-width:39px;text-align:right;font-variant-numeric:tabular-nums}
.vc-sw-controls button {display:grid;place-items:center;min-width:30px;height:32px;padding:0 9px;background:transparent;color:inherit;font:inherit;border:0;border-radius:7px;cursor:pointer}
.vc-sw-controls .vc-sw-icon {padding:0}
.vc-sw-controls button:is(:hover,:focus-visible,[aria-pressed="true"]) {background:#4754bd}
.vc-sw-controls :focus-visible {outline:2px solid white;outline-offset:1px}
@media (max-width:265px) {
    .vc-sw-controls>div {display:grid;grid-template-columns:repeat(3,auto);justify-items:center}
    .vc-sw-controls input {width:70px}
}
@media (forced-colors:active) {
    .vc-sw-controls>div {background:Canvas!important;color:CanvasText;border:1px solid}
    .vc-sw-controls [aria-pressed="true"] {outline:2px solid Highlight}
}
`;
