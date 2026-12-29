// SPDX-License-Identifier: GPL-3.0-or-later

import "./style.css";

import ErrorBoundary from "@components/ErrorBoundary";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, React, ReactDOM, useState } from "@webpack/common";
import type { ReactNode } from "react";

import type { Model } from "./controller";
import type { Action, Preset } from "./profiles";
import type { Popout } from "./overlays";
import type { Area, Slot, Tile } from "./layout";

type Props = { model: Model; };
type StreamProps = Props & { tile: Tile; };
const mainPages = ["Streams", "Layouts", "Audio"] as const;
const settingsPages = ["General", "Appearance", "Windows", "Automation", "Shortcuts", "Advanced"] as const;
const pages = [...mainPages, ...settingsPages] as const;
type Page = typeof pages[number];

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
                checked={model.config[option]}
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

function Volume({ model, tile }: StreamProps) {
    if (!model.options.audio || tile.camera) return null;
    const value = model.level(tile);
    if (value == null) return <small>Independent audio unavailable. Use Discord’s stream volume.</small>;
    const solo = model.solo === tile.key;
    return (
        <div className="vc-sw-actions vc-sw-level">
            <VolumeSlider model={model} tile={tile} level={value} />
            <span>{Math.round(value)}%</span>
            <button disabled={model.mixing && !solo} onClick={() => model.act(() => model.mute(tile))}>{value ? "Mute" : "Restore"}</button>
            <button aria-pressed={solo} disabled={model.channelCount < 2 || (!value && !model.mixing)}
                onClick={() => model.act(() => model.mixMode(tile))}>{solo ? "End solo" : "Solo"}</button>
            <button disabled={value === 100 && !model.mixing} onClick={() => model.act(() => model.changeLevel(tile, 100))}>Reset</button>
        </div>
    );
}

const symbols = {
    pin: "M15 3l6 6-2 2-1-1-5 5v4l-1 1-8-8 1-1h4l5-5-1-1zM8 16l-5 5",
    fullscreen: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
    restore: "M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5",
    mute: "M3 9h4l5-5v16l-5-5H3zM16 10l5 5m0-5-5 5",
    volume: "M3 9h4l5-5v16l-5-5H3zM16 9q3 3 0 6m3-9q6 6 0 12"
};

function IconButton({ label, icon, pressed, onClick }: {
    label: string; icon: keyof typeof symbols; pressed?: boolean; onClick(): void;
}) {
    return <button type="button" className="vc-sw-icon" title={label} aria-label={label} aria-pressed={pressed} onClick={onClick}>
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

type CardProps = StreamProps & { w?: Window; screens: Area[]; display?: Area; single: boolean; canFocus: boolean; };

function StreamCard({ tile, model: m, w, screens, display, single, canFocus, area }: CardProps & { area?: Area; }) {
    const name = m.titleFor(m.slotOwner(tile));
    const focused = m.focused === tile.key;
    const position = !w ? (m.detached(tile) ? "Opening…" : "In call")
        : m.fullScreen(w) ? "Fullscreen" : m.minimized(w) ? "Minimized" : area?.width + " × " + area?.height;
    const title = tile.camera ? name.replace(/ · Camera$/, "") : name;
    return (
        <div className="vc-sw-card vc-sw-video" role="group" aria-label={name}>
            <div className="vc-sw-row">
                <div>
                    <strong title={name}>{title}</strong>
                    <small>{tile.camera ? "Camera" : "Screen share"} · {position}</small>
                </div>
                {w ? <>
                    <select className="vc-sw-display" aria-label={"Move " + name + " to display"} value=""
                        disabled={!m.movable(w)}
                        onChange={e => {
                            const value = e.currentTarget.value;
                            if (value === "detect") return void m.detectDisplays();
                            const s = value && screens[Number(value)];
                            if (s) m.act(() => m.moveToDisplay(w, s, true));
                        }}>
                        <option value="" disabled>{display ? "Display " + (screens.indexOf(display) + 1) : "Move to…"}</option>
                        {screens.map((s, i) => (
                            <option key={i} value={i}>Display {i + 1} · {s.width} × {s.height} · {s.left}, {s.top}</option>
                        ))}
                        <option value="detect">Find displays…</option>
                    </select>
                    <button aria-pressed={focused} disabled={!focused && !canFocus}
                        title={!focused && !canFocus ? "Focus needs room for two windowed videos on this display." : undefined}
                        onClick={() => m.act(() => m.focusMode(tile))}>{focused ? "Exit focus" : "Focus mode"}</button>
                    <WindowButtons model={m} tile={tile} w={w} />
                    <button onClick={() => m.act(() => m.run("return", tile))}>Return</button>
                    <details className="vc-sw-more">
                        <summary aria-label={"More actions for " + name}>More</summary>
                        <div className="vc-sw-actions">
                            <button onClick={() => w.focus()}>Bring forward</button>
                            <button onClick={() => m.act(() => m.saveDefault(tile))}>
                                {m.profile.friends.some(s => s.owner === m.slotOwner(tile)) ? "Update default" : "Set default"}
                            </button>
                        </div>
                    </details>
                </> : m.opening(tile) ? <button onClick={() => m.act(() => m.run("return", tile))}>Cancel</button>
                    : <button className={single ? "vc-sw-primary" : undefined} disabled={m.detached(tile)}
                        onClick={() => m.act(() => m.run("open", tile))}>Pop out</button>}
            </div>
            <Volume model={m} tile={tile} />
        </div>
    );
}

// Model and Window are mutable. Compare their visible values so changing one
// stream's slider does not redraw every other card.
function Card(props: CardProps) {
    const { tile: t, w, model: m, screens, single } = props;
    const owner = m.slotOwner(t);
    const area = w && m.bounds(w);
    return React.useMemo(() => <StreamCard {...props} area={area} />, [
        t.key, owner, m.titleFor(owner), w, area?.width, area?.height, props.display, screens, single,
        w && m.fullScreen(w), w && m.expanded(w), w && m.minimized(w), w && m.movable(w), w && m.isPinned(t, w), props.canFocus,
        !w && m.detached(t), !w && m.opening(t), m.focused === t.key, m.profile.friends.some(s => s.owner === owner),
        m.options.audio, m.level(t), m.solo === t.key, m.mixing, m.channelCount
    ]);
}

function Streams({ model: m, design }: Props & { design(): void; }) {
    const tiles = m.visibleTiles;
    const windows = tiles.map(m.getWindow);
    const screens = m.monitors(windows);
    const count = windows.filter(Boolean).length;
    if (!tiles.length && !m.canReturn) return <div className="vc-sw-card vc-sw-empty">
        <strong>Ready for video</strong>
        <p>Join a call with a live camera or watch a screen share to open it here. You can plan your windows before the call.</p>
        <div className="vc-sw-actions">
            <button className="vc-sw-primary" onClick={design}>Design a layout</button>
            <button onClick={() => void m.detectDisplays()}>Find displays</button>
        </div>
        {m.config.shortcuts && <small>Open Stream Manager with <kbd>{m.keyLabel(m.profile.keys.manager)}</kbd></small>}
    </div>;
    const displays = windows.map(w => w && m.displayFor(m.windowArea(w), screens));
    const { canTile, focusable } = m.layoutAvailability(windows);
    const canOpen = tiles.some((t, i) => !windows[i] && !m.detached(t));
    return (
        <>
            <p className="vc-sw-count">{tiles.length} {tiles.length === 1 ? "video" : "videos"} · {count} popped out · {screens.length} {screens.length === 1 ? "display" : "displays"}</p>
            {m.focused && <Row title="Focus mode" hint="Temporarily arranged on one display.">
                <button onClick={() => m.act(m.endFocus)}>Restore windows</button>
            </Row>}
            {m.mixing && <button onClick={() => m.act(m.restoreMix)}>Restore mix</button>}
            <div className="vc-sw-actions">
                {(["open", "grid", "home", "return"] as const).map(id => {
                    const available = id === "return" ? m.canReturn : id === "open" ? tiles.length > 1 && canOpen
                        : count >= (id === "grid" ? 2 : 1);
                    if (!available) return null;
                    const primary = id === "open" || (id === "grid" && !canOpen && canTile);
                    const disabled = id === "grid" && !canTile;
                    return <button key={id} className={primary ? "vc-sw-primary" : undefined}
                        disabled={disabled} title={disabled ? "Put two windowed videos on the same display to tile them." : undefined}
                        onClick={() => m.act(() => m.run(id))}>{m.labels[id]}</button>;
                })}
                <button onClick={() => void m.detectDisplays()}>Find displays</button>
            </div>
            {tiles.map((t, i) => <Card key={t.key} model={m} tile={t} w={windows[i]} screens={screens}
                display={displays[i]} single={tiles.length === 1} canFocus={!!windows[i] && focusable.has(windows[i])} />)}
        </>
    );
}

type Draft = { slots: Slot[]; name: string; editing?: Preset; selected?: number; dirty?: boolean; };
type Design = { draft: Draft | null; edit(draft: Draft | null): void; };
const noSlotRoom = "No room on this display. Resize or remove a slot first.";

function Editor({ model: m, draft, edit }: Props & { draft: Draft; edit: Design["edit"]; }) {
    const { slots, name, selected = 0 } = draft;
    const close = () => edit(null);
    const select = (index: number) => {
        if (index === selected) reveal();
        else edit({ ...draft, selected: index });
    };
    const setSlots = (slots: Slot[], index = selected) => edit({ ...draft, slots, selected: index, dirty: true });
    const tiles = m.visibleTiles;
    const screens = m.monitors(m.visibleTiles.map(m.getWindow));
    const active = slots[selected];
    const controls = React.useRef<HTMLDivElement>(null);
    // Chromium can return a Promise here. React expects a cleanup function or nothing.
    const reveal = () => { controls.current?.scrollIntoView?.({ block: "nearest" }); };
    React.useEffect(reveal, [selected, slots.length]);
    const watched = tiles.map(m.slotOwner);
    const owners = [...new Set([...watched, ...slots.map(s => s.owner).filter(Boolean)])];
    const missing = slots.some(s => !m.displayFor(s.screen, screens));
    function update(i: number, change: Partial<Slot>) {
        setSlots(slots.map((s, j) => i === j ? { ...s, ...change } : s));
    }
    function assign(i: number, owner: string) {
        if (owner && !owners.includes(owner)) return;
        setSlots(slots.map((s, j) => i === j ? { ...s, owner }
            : owner && s.owner === owner ? { ...s, owner: slots[i].owner } : s), i);
    }
    function arrange(screen: Area, design: string) {
        const here = (s: Slot) => m.displayFor(s.screen, screens) === screen;
        const keep = slots.filter(s => !here(s)), prior = slots.filter(here);
        const areas = m.template(screen, design);
        if (areas.some(a => a.width < 180 || a.height < 100)) return m.notify("This display is too small for that template.");
        const free = watched.filter(id => !keep.some(s => s.owner === id) && !prior.slice(0, areas.length).some(s => s.owner === id));
        if (areas.length + keep.length > 50) return m.notify("Remove a slot first. Layouts hold up to 50 windows.");
        const next = areas.map((area, i) => ({
            area, screen, pin: prior[i]?.pin ?? false, owner: prior[i]?.owner || free.shift() || ""
        }));
        setSlots([...keep, ...next], next.length ? keep.length : 0);
    }
    function save() {
        const error = m.savePreset(name, false, slots, draft.editing);
        if (error) return m.notify(error);
        m.notify("Layout saved.");
        close();
    }
    // Use the preview's coordinate system. Rebase only the slot actually edited.
    const screen = active && (m.displayFor(active.screen, screens) ?? active.screen);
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
            {screens.map((screen, index) => (
                <div key={index}>
                    <strong>Display {index + 1}</strong>
                    <small>{screen.width} × {screen.height} · {screen.left}, {screen.top}</small>
                    <select aria-label={"Template for display " + (index + 1)} value=""
                        onChange={e => arrange(screen, e.currentTarget.value)}>
                        <option value="" disabled>{slots.some(s => m.displayFor(s.screen, screens) === screen) ? "Change template…" : "Choose template…"}</option>
                        {["Single", "Side by side", "Vertical stack", "Four-grid", "One large + two small", "Ultrawide", "Clear display"]
                            .map(label => <option key={label}>{label}</option>)}
                    </select>
                    <div className="vc-sw-preview" style={{ aspectRatio: screen.width / screen.height }}>
                        {slots.map((s, i) => {
                            if (m.displayFor(s.screen, screens) !== screen) return null;
                            const a = m.scaleArea(s.area, s.screen, screen);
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
                                {i + 1} · {label}{s.pin && " · Pinned"}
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
                    {slots.map((s, i) => <option key={i} value={i}>Slot {i + 1}{!m.displayFor(s.screen, screens) && " · Missing display"}</option>)}
                </select>}
                <button disabled={!screens.length || slots.length >= 50} onClick={() => {
                    const screen = (active && m.displayFor(active.screen, screens)) || screens[0];
                    const occupied = slots.filter(s => m.displayFor(s.screen, screens) === screen)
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
                <select aria-label="Slot display" value={screens.indexOf(m.displayFor(active.screen, screens)!)}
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

function LayoutRow({ model: m, preset, edit, share }: Props & { preset: Preset; edit(draft: Draft): void; share(text: string): void; }) {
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
            m.notify(m.savePreset(preset.name, true, capture.slots, preset) || "Layout updated.");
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
    if (draft) return <Editor model={m} draft={draft} edit={edit} />;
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
                <button className="vc-sw-primary" onClick={() => edit({ slots: [], name: "" })}>Design layout</button>
                <button onClick={() => setTransfer("")}>Import</button>
                <button onClick={() => void m.detectDisplays()}>Find displays</button>
            </div>
            <p>Save open windows and pins, or design a layout from a template. Apply turns off auto-tile and fills spare slots with watched streams.</p>
            <div className="vc-sw-actions">
                <input type="text" maxLength={36} value={name} placeholder="Layout name" aria-label="Layout name"
                    onChange={e => setName(e.currentTarget.value)}
                    onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) save(); }} />
                <button className="vc-sw-primary" onClick={save}>Save current</button>
            </div>
            {m.profile.presets.map(p => <LayoutRow key={p.name} model={m} preset={p} edit={edit} share={setTransfer} />)}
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

function Mixer({ model: m }: Props) {
    const tiles = m.visibleTiles.filter(t => !t.camera);
    const solo = tiles.find(t => t.key === m.solo);
    return <>
        <Toggle model={m} option="audio" label="Enable stream volume"
            hint="Screen shares only. Discord voice and camera audio stay unchanged." />
        {m.options.audio && <>
            <div className="vc-sw-row vc-sw-mixer">
                <div>
                    <strong>{solo ? "Solo · " + m.titleFor(solo.ownerId) : m.mixing ? "Streams muted" : "Stream mixer"}</strong>
                    <small>{m.channelCount} of {tiles.length} available</small>
                </div>
                <button onClick={() => m.act(m.refreshAudio)}>Refresh audio</button>
                {m.mixing
                    ? <button className="vc-sw-primary" onClick={() => m.act(m.restoreMix)}>Restore mix</button>
                    : <button disabled={!m.channelCount} onClick={() => m.act(() => m.mixMode())}>Mute all streams</button>}
            </div>
            {tiles.map(t => (
                <div key={t.key} className="vc-sw-card">
                    <Row title={m.titleFor(t.ownerId)}>
                        {m.level(t) != null && <select aria-label={"Volume units for " + m.titleFor(t.ownerId)}
                            disabled={m.mixing} value={m.volumeUnits(t)}
                            onChange={e => {
                                const units = e.currentTarget.value;
                                m.act(() => m.setVolumeUnits(t, units));
                            }}>
                            <option value="auto">{m.discordVolume(t) ? "Auto · Discord" : "Auto · Connection"}</option>
                            <option value="gain">Gain (0–2)</option>
                            <option value="percent">Percent (0–200)</option>
                        </select>}
                        {m.level(t) != null && <button disabled={m.mixing}
                            onClick={() => m.act(() => m.saveLevel(t))}>
                            {m.profile.volumes.some(v => v.owner === t.ownerId) ? "Update level" : "Save level"}
                        </button>}
                    </Row>
                    <Volume model={m} tile={t} />
                </div>
            ))}
            <details>
                <summary>Mixing and volume units</summary>
                <p>Solo silences other shares. Changing a slider or the available shares ends a temporary mix.
                    Reset returns a share to 100%. Save a level to reuse it next time.</p>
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
            <Row title="StreamWindows 1.2.11" hint={m.updateStatus || "Check GitHub for a newer stable version."}>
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
                <div><strong>Control opacity</strong><small>{m.config.floating ? m.profile.opacity + "%" : "Enable Floating controls to adjust opacity."}</small></div>
                <input aria-label="Control opacity" type="range" min={40} max={100} value={m.profile.opacity} disabled={!m.config.floating}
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
        case "Audio": return <Mixer model={m} />;
        case "Advanced": return <Support key={String(m.options.debug)} model={m} />;
    }
}

const icons: Record<Page, string> = {
    Streams: "M3 4h18v14H3z M8 21h8 M12 18v3 M10 8l5 3-5 3z",
    Layouts: "M3 4h18v16H3z M13 4v16 M13 12h8",
    General: "M4 7h5m4 0h7M4 17h9m4 0h3 M9 4h4v6H9z M13 14h4v6h-4z",
    Appearance: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18 M12 3v18 M15 7v10 M18 10v4",
    Windows: "M3 4h14v12H3z M3 8h14 M7 19v1h14V8h-1",
    Automation: "M14 2 4 14h7l-1 8 10-12h-7z",
    Audio: "M3 10v4 M7 6v12 M12 3v18 M17 7v10 M21 10v4",
    Shortcuts: "M2 5h20v14H2z M6 9h1m3 0h1m3 0h1m3 0h.1 M7 15h10",
    Advanced: "M5 7 10 12 5 17 M12 17h7"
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
        if (next !== page && model.status === noSlotRoom) model.clearStatus();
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
                    {pages.map(name => (
                        <button key={name} data-setting={settingsPages.some(p => p === name)} aria-pressed={name === page} onClick={() => select(name)}>
                            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
                                <path d={icons[name]} />
                            </svg>
                            {name}
                        </button>
                    ))}
                    <select aria-label="Settings" value={settingsPages.find(p => p === page) ?? ""}
                        onChange={e => select(e.currentTarget.value as Page)}>
                        <option value="" disabled>Settings</option>
                        {settingsPages.map(name => <option key={name}>{name}</option>)}
                    </select>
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
                <footer role="status">{model.status}</footer>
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
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="4" width="18" height="16" rx="3" />
                <path d="M13 4v16m0-8h9" />
            </svg>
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
