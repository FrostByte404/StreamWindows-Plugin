// SPDX-License-Identifier: GPL-3.0-or-later

import { findGroupChildrenByChildId, type NavContextMenuPatchCallback } from "@api/ContextMenu";
import { closeModal, Menu, openModal, React, ReactDOM } from "@webpack/common";

import { beginDrag, changeLevel, clearAudio, endDrag, mixer, mixMode, mute, needsAudioPolling, resetAudioLookup, saveLevel, slideLevel, syncAudio, temporary, volumeControls } from "./audio";
import { checking, checkUpdates, diagnosticReport, health, log, missing, releasePage, stopDiagnostics, trace, updateStatus } from "./diagnostics";
import { activeDisplayList, adjust, checkFocus, currentDisplay, delayedWindows, desktopAreas, detectDisplays, endFocus, expanded, focusMode, focusView, fullScreen, independentPin, isPinned, minimized, monitors, movable, moveToDisplay, moves, place, placements, positions, rememberForUndo, resetDisplays, scanDesktop, setPin, snapshot, updateDisplays } from "./displays";
import { fullscreen } from "./fullscreen";
import { type Area, type CameraCorner, cameraCorners, customSlot, displayFor, exportLayout, importLayout, matchSlots, sameArea, scaleArea, type Slot, slotOwner, template, type Tile, valid } from "./layout";
import { checkLayers, clearLayers, inlineHosts, inlineObserver, scanInline, stopInline, syncInline, syncLayers } from "./overlays";
import { account, applyBehavior, behavior, closeProfile, type Command, currentAccount, defaults, flushOpacity, generation, keyLabel, labels, loadProfile, options, persist, type Preset, profile, readOnly, ready, setOpacity, settings } from "./profiles";
import { cancelLater, clearStatus, clearTimers, disableRuntime, enabled, failures, feedback, invalidate, later, managerKey, notify, resetPulse, revision, safely, scheduleSync, setManagerKey, startRuntime, status, subscribe } from "./runtime";
import { binding, handleShortcut } from "./shortcuts";
import { Manager, type ManagerDialog } from "./ui";
import { cameraGapUntil, incompleteCameras, resetVideo, titleFor, voiceChannel, watched } from "./video";
import { bar, borderlessCSS, bounds, clearReturning, desktop, detached, dispatch, getWindow, grip, type LayoutRequest, liveDocument, measureScreens, nativeWindows, pending, pinned, planned, poppedOut, returning, sameValues, storedWindow, tracked, windowArea } from "./windowState";
import { afterFirstMeasurement, applyToWindow, cancelledOpens, cancelOpening, cancelTiling, closedShares, createOpener, historySaves, initialGrid, openOnDisplay, previousWatchClosing, queueTile, refreshWindows, releaseWindows, resetWindows, returnTargets, tileWindows, trackWindows, undoPending, unmountedWindows, untrack, waitForMount, windowActions } from "./windows";

function run(command: Command, selected?: Tile) {
    if (!enabled) return;
    safely(() => {
        if (!IS_DISCORD_DESKTOP) return notify("Use the Electron desktop app with Equicord or Vencord.");
        discardUndo(selected);
        if (command === "return") {
            if (selected) {
                automatic.delete(selected.participantId);
                recovery.delete(slotOwner(selected));
            } else {
                automatic.clear();
                recovery.clear();
                layoutSerial++;
                cancelTiling();
                planned.clear();
            }
        }
        const live = watched();
        const targets = command === "return" ? returnTargets(live) : live;
        const tiles = selected ? targets.filter(t => t.key === selected.key) : targets;
        if (!tiles.length) return notify("Join a call with a live camera or watch a screen share first.");
        if (command === "grid" || command === "home" || command === "return") endFocus();
        if (command === "grid") {
            // The shortcut can beat both arrivals, even when each window
            // was opened separately and there is no startup grid.
            const group = tiles.filter(t => pending.has(t.key) || getWindow(t));
            if (group.length < 2) return tileWindows(group, group.some(t => pending.has(t.key)));
            layoutSerial++;
            cancelTiling(group);
            return afterFirstMeasurement(group, (ready, partial) => {
                tileWindows(ready, partial);
                if (partial) notify("Some popouts were skipped. Try Tile windows again after they finish loading.");
            });
        }
        if (command === "home") {
            const screen = window.screen as Screen & { availLeft?: number; availTop?: number; };
            let i = 0;
            for (const tile of tiles) {
                const w = getWindow(tile);
                if (!w || !movable(w)) continue;
                const offset = 16 + (i++ % 6) * 20;
                place(w, { width: Math.min(854, screen.availWidth - 128), height: Math.min(480, screen.availHeight - 128),
                    left: (screen.availLeft ?? 0) + offset, top: (screen.availTop ?? 0) + offset });
            }
            if (!i) notify("No open stream windows to move. Exit fullscreen first.");
            return;
        }
        if (command === "return") {
            // Remove React portals while their host documents still exist.
            // Otherwise one torn-down popout can unmount the other overlays.
            const session = generation;
            const closing: { tile: Tile; w: Window; doc: Document; }[] = [];
            const portals = tiles.some(t => {
                const entry = tracked.get(t.key);
                return entry && (profile.options.button || settings.store.borderless || profile.options.floating || expanded.has(entry.w) || fullScreen(entry.w));
            });
            for (const t of tiles) {
                if (t.camera && profile.options.autoCameras) liveCameras.add(t.key);
                recovery.delete(slotOwner(t));
                planned.delete(t.key);
                const w = getWindow(t);
                untrack(t.key);
                if (w) {
                    pending.delete(t.key);
                    returning.add(w);
                    closing.push({ tile: t, w, doc: liveDocument(w)! });
                } else cancelOpening(t);
            }
            const finish = () => {
                if (generation !== session) return;
                for (const { tile, w, doc } of closing) safely(() => {
                    if (currentAccount() !== account || voiceChannel() !== tile.channelId || storedWindow(tile) !== w || liveDocument(w) !== doc) { returning.delete(w); return; }
                    try { dispatch("POPOUT_WINDOW_CLOSE", { key: tile.key }); }
                    catch (error) { returning.delete(w); throw error; }
                    if (storedWindow(tile) === w && liveDocument(w)) later(() => {
                        if (generation !== session || !returning.delete(w)) return;
                        if (storedWindow(tile) === w && liveDocument(w)) {
                            syncWindows();
                            if (liveDocument(w) === doc) feedback("Discord kept a stream open. Try Return again.");
                        }
                    }, 1200);
                });
                scheduleSync();
                queueTile();
            };
            if (portals && typeof ReactDOM !== "undefined" && typeof ReactDOM.flushSync === "function") {
                try { ReactDOM.flushSync(invalidate); }
                catch { trace("Deferred window close"); later(finish, 0); return; }
            } else {
                invalidate();
                if (portals) { later(finish, 0); return; }
            }
            finish();
            return;
        }
        const available = tiles.filter(t => !detached(t));
        if (!available.length) return notify("Those streams are already popped out.");
        const batch = !selected && available.length > 1 && available.length === tiles.length && !settings.store.autoTile;
        const open = createOpener(command === "pin", batch ? initialGrid(available) : undefined);
        for (const tile of available) open(tile);
    });
}

export const patch: NavContextMenuPatchCallback = (children, props) => {
    const stream = props?.stream;
    if (!enabled || !IS_DISCORD_DESKTOP) return;
    // User menus also appear in chat and the member list. Only extend
    // menus containing Discord's native call-tile popout action.
    if (!stream && (!props?.user?.id || !findGroupChildrenByChildId("call-tile-popout", children))) return;
    const tiles = watched();
    const current = stream
        ? tiles.find(t => !t.camera && t.channelId === stream.channelId && t.ownerId === stream.ownerId)
        : tiles.find(t => t.camera && t.ownerId === props.user.id);
    if (!current) return;
    const item = (id: string, label: string, command: Command, target?: Tile) =>
        React.createElement(Menu.MenuItem, { id: "vc-stream-windows-" + id, label, action: () => run(command, target) });
    children.push(React.createElement(Menu.MenuSeparator, null));
    children.push(React.createElement(Menu.MenuItem, {
        id: "vc-stream-windows-manager", label: "Stream Manager", action: () => openManager()
    }));
    const { windows, outside, canOpen, canTile, canReturn } = windowActions(tiles);
    if (windows[tiles.indexOf(current)]) {
        children.push(item("back", current.camera ? "Return This Camera" : "Return This Stream", "return", current));
    } else if (pending.has(current.key)) {
        children.push(item("cancel", "Cancel Popout", "return", current));
    } else if (!outside.has(current)) {
        if (!findGroupChildrenByChildId("call-tile-popout", children))
            children.push(item("one", current.camera ? "Pop Out This Camera" : "Pop Out This Stream", "open", current));
        children.push(item("pin", "Pop Out and Pin", "pin", current));
    }
    if (tiles.length > 1 && canOpen)
        children.push(item("all", "Pop Out All Watched", "open"));
    if (canTile)
        children.push(item("grid", "Tile Stream Windows", "grid"));
    if (canReturn)
        children.push(item("return", "Return All Watched", "return"));
};

// Cameras start without a STREAM_WATCH action. Track live keys so a manual
// Return, a settings change, or a regular refresh cannot re-open one.
let liveCameras = new Set<string>();
function syncCameras(tiles: Tile[]) {
    if (!profile.options.autoCameras || incompleteCameras.has(tiles) || health().length) return;
    const next = new Set<string>();
    const open = createOpener();
    for (const tile of tiles) {
        if (!tile.camera) continue;
        next.add(tile.key);
        if (ready && !liveCameras.has(tile.key)) open(tile);
    }
    liveCameras = next;
}
const automatic = new Map<string, object>();
export function queueAutoOpen(streamKey: string) {
    const session = generation, channel = voiceChannel(), token = {};
    const open = createOpener();
    automatic.set(streamKey, token);
    function attempt(tries: number) {
        if (automatic.get(streamKey) !== token) return;
        automatic.delete(streamKey);
        if (session !== generation || account !== currentAccount() || channel !== voiceChannel()
            || !settings.store.autoOpen || !IS_DISCORD_DESKTOP) return;
        const tiles = watched();
        const tile = tiles.find(t => t.participantId === streamKey);
        // A fresh watch can be ready before its old popout finishes closing.
        // Keep the same bounded, cancellable retry until that flag clears.
        if (tile && !previousWatchClosing(tile.key)) {
            if (profile.options.restore && recovery.get(slotOwner(tile))?.interrupted) recover(tiles, Date.now());
            open(tile);
        } else if (tries < 20) {
            automatic.set(streamKey, token);
            later(() => attempt(tries + 1), 400);
        }
    }
    later(() => attempt(0), 400);
}

let tickId: number | undefined, period = 0;
const pausedDrags = new Set<() => void>();

function captureLayout() {
    const slots: Slot[] = [];
    let skipped = 0;
    for (const t of returnTargets(watched())) {
        const w = getWindow(t);
        if (!w) continue;
        const slot = snapshot(t, w);
        if (slot) slots.push(slot);
        else skipped++;
    }
    return { slots, skipped };
}
function savePreset(name: string, slots?: Slot[], editing?: Preset) {
    name = name.trim().slice(0, 36);
    if (!name) return "Enter a layout name.";
    if (!slots) {
        const capture = captureLayout();
        if (capture.skipped) return "Restore minimized windows and exit fullscreen before saving.";
        slots = capture.slots;
    }
    if (!slots.length) return "Open a window and leave fullscreen first.";
    if (slots.length > 50 || slots.some(s => !valid(s.area) || !valid(s.screen))) return "Use up to 50 windows at least 180 × 100 pixels each.";
    const existing = profile.presets.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (editing && !profile.presets.includes(editing)) return "Layout no longer exists.";
    if (editing && existing && editing !== existing) return "That name is in use.";
    if (existing && !editing) return "That layout exists. Choose Update to replace it.";
    if (editing) Object.assign(editing, { name, slots });
    else if (profile.presets.length >= 24) return "Remove a layout before adding another.";
    else profile.presets.push({ name, slots });
    persist();
    return "";
}

let layoutSerial = 0;
// A map click may arrive before a popout exists. Let the normal opener and
// first measurement finish, then move only the window this click opened.
function sendToDisplay(tile: Tile, destination: Area, existing?: Window) {
    const session = generation;
    function move(w: Window, restore?: () => void) {
        if (generation !== session || account !== currentAccount() ||
            tile.channelId !== voiceChannel() || getWindow(tile) !== w || !movable(w)) return;
        const target = currentDisplay(destination);
        if (!target) {
            restore?.();
            return feedback("Displays changed. Choose the destination again.");
        }
        moveToDisplay(w, target, true);
    }
    const live = watched().find(t => t.key === tile.key && t.channelId === tile.channelId);
    if (!live) return;
    discardUndo(tile);
    if (existing) return move(existing);
    if (!detached(live)) openOnDisplay(live, move);
}

function applyPreset(p: Preset) {
    applyLayout(p.name, matchSlots(watched(), p.slots));
}

// Built-ins target exactly the two chosen videos. A departed source must
// never turn the next available share into the camera or move a third window.
function applyPair(destination: Area, first: string, second: string, corner?: CameraCorner) {
    const screen = currentDisplay(destination);
    if (!screen) return feedback("Displays changed. Choose the destination again.");
    const live = watched();
    const left = live.find(t => t.key === first), right = live.find(t => t.key === second);
    if (!left || !right || left === right || (corner && (left.camera || !right.camera)))
        return feedback("Choose two available videos and try again.");
    if ([left, right].some(t => {
        const w = getWindow(t);
        return w && !movable(w);
    })) return feedback("Restore both windows and exit fullscreen first.");
    if (corner && desktop()?.split && !desktop()?.dockCamera)
        return feedback("Fully quit and reopen Discord to load the camera layout helper.");
    const cells = template(screen, corner ?? "Side by side");
    if (cells.length !== 2 || !cells.every(valid)) return feedback("This display is too small for that layout.");
    const pair = new Map<Tile, Slot>();
    for (const [i, t] of [left, right].entries())
        pair.set(t, { owner: slotOwner(t), screen, area: cells[i], pin: (i === 1 && !!corner) || independentPin(t) });
    applyLayout(corner ? "Camera over stream" : "Side by side", pair,
        corner ? [{ stream: left, camera: right, corner }] : []);
}

type Overlay = { stream: Tile; camera: Tile; corner: CameraCorner; hostId?: number; };
async function followCorner({ stream, camera, corner, hostId }: Overlay, slots: Map<Tile, Slot>, current: () => boolean) {
    const api = desktop();
    if (!api?.dockCamera) return "Camera placed. Fully quit and reopen Discord to enable following.";
    const target = (tile: Tile) => {
        const w = getWindow(tile);
        const slot = slots.get(tile);
        if (!w || !movable(w) || (slot && !sameArea(bounds(w), slot.area))) return;
        const state = nativeWindows.get(w);
        if (state?.key === tile.key) return state.id;
    };
    const cameraId = target(camera), streamId = target(stream);
    if (cameraId == null || streamId == null || (hostId != null && hostId !== streamId)) return "Windows changed. Apply the layout again.";
    try {
        const restore = hostId == null ? undefined : slots.has(stream) ? "pair" : "camera";
        if (await api.dockCamera(camera.key, cameraId, stream.key, streamId, corner, restore)) {
            if (!current()) return;
            // From this point the attached camera follows the resized share.
            // Retire the old cell checks before waiting for the next snapshot.
            for (const tile of [stream, camera]) {
                const w = getWindow(tile);
                const state = w && positions.get(w);
                if (state && slots.has(tile)) state.verify = undefined;
            }
            await scanDesktop(true);
            return;
        }
    } catch { /* A popout can close between verification and attachment. */ }
    return "Could not attach the camera. Check the pin and apply again.";
}

// A single in-memory undo belongs to the exact popouts touched by Apply.
// A later window with the same participant key must never be moved or closed.
let undo: ReturnType<typeof beforeLayout>;
let undoRevision = 0;
let readingTargets: Set<string> | undefined;
function discardUndo(tile?: Tile) {
    // Any manual command invalidates Undo. Only an action on a layout member
    // (or the whole group) should interrupt placement while we measure it.
    if (!tile || readingTargets?.has(tile.key)) readingTargets = undefined;
    undoRevision++;
    undo = undefined;
}

function undoLayout() {
    const last = undo;
    discardUndo();
    const revision = undoRevision, serial = layoutSerial, session = generation;
    const restore = (ready: boolean) => {
        if (!enabled || session !== generation || revision !== undoRevision || serial !== layoutSerial) return;
        if (!ready || !last?.valid(watched())) return feedback("The windows changed. Choose a layout again.");
        last.restore();
    };
    // A newly minimized popout can still read as movable in the last snapshot.
    if (last?.hidden() && desktop()) void scanDesktop(true).then(ok => safely(() => restore(ok)));
    else restore(true);
}

function beforeLayout(matches: Map<Tile, Slot>) {
    // Never take ownership of a window already opening. Its pending request
    // must get the first opportunity to handle a transient store failure.
    if ([...matches.keys()].some(t => pending.has(t.key))) return;
    const session = generation, channel = voiceChannel(), autoTile = settings.store.autoTile;
    const previous = new Map<Tile, Slot>(), opened: Tile[] = [];
    const reads: { ready: Promise<boolean>; unchanged(): boolean; }[] = [];
    const targets = new Map<string, Document>();
    const overlays: Overlay[] = [];
    const automaticPins = new Set<string>();
    for (const tile of matches.keys()) {
        const w = getWindow(tile);
        if (!w) {
            if (detached(tile, null) || health().length) return;
            opened.push(tile);
            continue;
        }
        const slot = snapshot(tile, w), doc = liveDocument(w);
        if (!slot || !doc) return;
        // Queue all reads before Apply moves either window. A following camera
        // can move as soon as its share is resized.
        previous.set(tile, slot);
        const read = rememberForUndo(w, slot);
        if (read) reads.push(read);
        targets.set(tile.key, doc);
        if (slot.pin && !independentPin(tile)) automaticPins.add(tile.key);
        const state = nativeWindows.get(w);
        if (state?.overlay) {
            const hostId = state.overlayHost;
            if (hostId == null) return;
            // The user can split two cameras while both shares stay put.
            const stream = [...matches.keys(), ...visibleTiles].find(t => {
                if (t.camera) return false;
                const host = getWindow(t);
                return host && nativeWindows.get(host)?.id === hostId;
            });
            if (!stream) return;
            overlays.push({ stream, camera: tile, corner: state.overlay, hostId });
        }
    }
    return {
        ready: reads.length ? Promise.all(reads.map(read => read.ready)) : undefined,
        hidden: () => [...targets.values()].some(doc => doc.hidden),
        unchanged() {
            for (const tile of matches.keys()) {
                const w = getWindow(tile);
                if ((w && liveDocument(w)) !== targets.get(tile.key)) return false;
            }
            return reads.every(read => read.unchanged());
        },
        placed(tile: Tile, w: Window) {
            const doc = liveDocument(w);
            if (doc && !targets.has(tile.key)) targets.set(tile.key, doc);
        },
        valid(tiles: Tile[]) {
            if (session !== generation || channel !== voiceChannel() || targets.size !== matches.size) return false;
            const live = new Map(tiles.map(t => [t.key, t]));
            for (const tile of matches.keys()) {
                const t = live.get(tile.key), w = t && getWindow(t);
                if (!t || t.ownerId !== tile.ownerId || !w || !movable(w) || liveDocument(w) !== targets.get(tile.key)) return false;
            }
            return overlays.every(({ stream, hostId }) => {
                const host = getWindow(stream);
                return host && movable(host) && nativeWindows.get(host)?.id === hostId;
            });
        },
        restore() {
            for (const tile of opened) run("return", tile);
            // Restore the preference before any asynchronous placements. A
            // channel change or a second Apply can supersede those moves.
            if (autoTile) {
                changeSetting("autoTile", true);
                cancelTiling();
            }
            if (previous.size) applyLayout("previous layout", previous, overlays, automaticPins);
            else feedback("Restored the previous layout.");
        }
    };
}

function applyLayout(name: string, matches: Map<Tile, Slot>, overlays: Overlay[] = [], restoredPins?: Set<string>) {
    if (!matches.size) return feedback("Join a call with a live camera or watch a screen share first.");
    undo = undefined;
    readingTargets = undefined;
    const restoring = !!restoredPins;
    let backup = !restoring && !focusView ? beforeLayout(matches) : undefined;
    endFocus();
    cancelTiling(matches.keys());
    const serial = ++layoutSerial, session = generation, channel = voiceChannel();
    let revision = undoRevision, finished = false;
    const current = () => !finished && enabled && serial === layoutSerial && session === generation &&
        account === currentAccount() && channel === voiceChannel();
    const success = restoring ? "Restored the previous layout." : "Applied " + name + ". Auto-tile is off.";
    let remaining = matches.size, failed = 0;
    let lastResult: string | undefined;
    clearStatus();
    const request = {
        current,
        automaticPin(t: Tile) {
            return restoredPins?.has(t.key) ?? (overlays.some(o => o.camera.key === t.key) && !independentPin(t));
        },
        placed: backup?.placed,
        recheck() {
            if (undo === backup) undo = undefined;
            remaining++;
            if (status === lastResult) clearStatus();
        },
        complete(placed: boolean) {
            if (!current()) return;
            if (!placed) failed++;
            // Only revise this Apply's own result, including an earlier failure count.
            if (--remaining) return;
            function report(result: string) {
                if (!current() || remaining) return;
                if (revision === undoRevision && backup?.valid(watched())) undo = backup;
                if (status) return invalidate();
                lastResult = result;
                feedback(result);
            }
            if (failed) report("Could not place " + failed + " of " + matches.size + " windows. Check displays and try again.");
            else if (!overlays.length) report(success);
            else {
                const timer = later(() => {
                    if (!current() || remaining) return;
                    report("Could not confirm camera attachment. Check the windows and try again.");
                    finished = true;
                }, 3000);
                void Promise.all(overlays.map(o => followCorner(o, matches, current))).then(results => {
                    cancelLater(timer);
                    if (!current()) return;
                    const error = results.find(Boolean);
                    report(error ?? success);
                    // Once attached, a user resize is a new camera target, not a failed split.
                    if (!error && !remaining) finished = true;
                });
            }
        }
    };
    for (const [key, plan] of planned) if (plan.request) planned.delete(key);
    function place() {
        if (!restoring && settings.store.autoTile) {
            changeSetting("autoTile", false);
            revision = undoRevision;
        }
        placeLayout(matches, request);
    }
    if (!backup?.ready) return place();
    readingTargets = new Set([...matches.keys()].map(tile => tile.key));
    // Hold both windows until their native reads finish. A stalled helper
    // disables Undo for this Apply, without blocking the placement.
    const start = (captured: boolean) => {
        if (!backup || !current()) return;
        const unchanged = readingTargets && backup.unchanged();
        readingTargets = undefined;
        if (!captured || revision !== undoRevision) backup = undefined;
        if (!unchanged) return feedback("The windows changed. Choose a layout again.");
        place();
    };
    const timeout = later(() => start(false), 1000);
    void backup.ready.then(results => {
        cancelLater(timeout);
        safely(() => start(results.every(Boolean)));
    });
}

function placeLayout(matches: Map<Tile, Slot>, request: LayoutRequest) {
    const open = createOpener();
    for (const [t, slot] of matches) {
        const w = getWindow(t);
        // The window can mount and consume this slot before its opening
        // poll runs. The older Pop Out and Pin must not pin it again.
        const opening = pending.get(t.key);
        if (opening) opening.hasPlan = true;
        // Discord can expose a popout before its document mounts. Let
        // watchWindow consume the slot once it can measure the window.
        if (w && (!liveDocument(w)?.getElementById("app-mount") || (desktop()?.split && tracked.get(t.key)?.w !== w))) {
            waitForMount(t, w, slot, request);
            scheduleSync();
        } else if (w) applyToWindow(t, w, slot, request);
        else open(t, slot, request);
    }
    invalidate();
}

// Recovery only reopens a popout after Discord resumes the watched share.
// Never initiate a stream subscription or follow someone to another call.
const recovery = new Map<string, { slot: Slot; channel: string; last: number; interrupted: boolean; }>();
function recover(tiles: Tile[], now: number) {
    if (!profile.options.restore || health().length) return recovery.clear();
    const channel = voiceChannel();
    const active = new Map<string, Tile>();
    for (const tile of tiles) {
        const owner = slotOwner(tile);
        // Drop the previous restore request. A new window can be measurable
        // before Discord finishes opening it, so keep its first snapshot.
        const cancelled = cancelledOpens.has(tile.key);
        if (cancelled || pending.has(tile.key)) recovery.delete(owner);
        if (!cancelled && !tile.reconnecting) active.set(owner, tile);
    }
    const camerasMissing = incompleteCameras.has(tiles);
    for (const [owner, item] of recovery) {
        if (item.channel !== channel || now - item.last > 120000) recovery.delete(owner);
        else if (!active.has(owner) && !(camerasMissing && owner.startsWith("camera:"))) item.interrupted = true;
    }
    const open = createOpener();
    for (const [owner, tile] of active) {
        const w = getWindow(tile);
        if (w) {
            const slot = snapshot(tile, w);
            if (!slot) continue;
            slot.area = focusView?.originals.get(w) ?? slot.area;
            recovery.set(owner, { slot, channel: tile.channelId, last: now, interrupted: false });
            continue;
        }
        const item = recovery.get(owner);
        if (!item || (tile.camera && camerasMissing) || poppedOut(tile)) continue;
        if (item.interrupted) {
            recovery.delete(owner);
            trace("Restoring a resumed stream");
            open(tile, item.slot);
        } else if (now - item.last > 1500) recovery.delete(owner);
    }
}

let signature: unknown[] = [];
// UI reads share the most recent participant snapshot. Commands still
// resolve live store data before changing a window or audio connection.
let visibleTiles: Tile[] = [];

function renderLayers() {
    syncLayers(model, inlineHosts, tracked.values(), scheduleSync);
}

function syncWindows(tiles = watched()) {
    const result = trackWindows(tiles);
    if (!result) return;
    publish(tiles, result.windows, result.changed);
    return result.windows;
}
function openProfile() {
    resetVideo();
    cancelledOpens.clear();
    visibleTiles = [];
    loadProfile();
}

function publish(tiles: Tile[], windows: Map<string, Window | undefined>, force = false) {
    const ids = new Set<string>();
    visibleTiles = tiles;
    if (undo && !undo.valid(tiles)) undo = undefined;
    const next: unknown[] = [health().join(","), voiceChannel(), !!undo];
    for (const t of tiles) {
        const w = windows.get(t.key);
        if (w) positions.get(w)?.verify?.();
        const outside = detached(t, w ?? null);
        if (!outside) {
            ids.add(t.participantId);
            ids.add(t.ownerId);
        }
        next.push(t.key, !!w, outside, w && isPinned(t, w), !!(w && fullScreen(w)),
            w && movable(w), w?.outerWidth, w?.outerHeight, w?.screenX, w?.screenY);
    }
    syncInline(ids);
    if (force || !sameValues(signature, next)) {
        signature = next;
        invalidate();
    } else renderLayers();
}

let lastPulse = 0;
function reconcile() {
    if (enabled) measureScreens(refreshState);
}
function refreshState() {
    if (currentAccount() !== account) {
        undo = undefined;
        flushOpacity();
        automatic.clear();
        liveCameras.clear();
        clearReturning();
        closeManager();
        recovery.clear();
        planned.clear();
        pinned.clear();
        clearAudio();
        endFocus();
        delayedWindows.clear();
        log.length = 0;
        if (account) resetDisplays();
        releaseWindows();
        stopInline();
        for (const { tile } of pending.values()) safely(() => undoPending(tile));
        openProfile();
        invalidate();
    }
    if (!account) return resetPulse();
    const tiles = watched();
    const now = Date.now();
    if (managerKey && now - managerOpened >= 1000 && typeof document !== "undefined" &&
        !document.getElementById("vc-stream-windows-manager")) closeManager();
    // After a long sleep, give previously live streams one recovery window.
    // Already interrupted shares retain their original timeout.
    if (lastPulse && now - lastPulse > 30000) {
        for (const item of recovery.values()) if (!item.interrupted) item.last = now;
        resetAudioLookup();
    }
    lastPulse = now;
    checkFocus(tiles);
    recover(tiles, now);
    syncCameras(tiles);
    const windows = syncWindows(tiles);
    updateDisplays();
    syncAudio(tiles);
    resetPulse();
    if (windows && !settings.store.autoTile && (profile.options.snap || profile.options.aspect)) {
        const areas = new Map<Window, Area>();
        for (const w of windows.values()) {
            if (!w) continue;
            if (movable(w)) areas.set(w, bounds(w));
            else positions.delete(w);
        }
        for (const w of areas.keys()) adjust(w, areas);
    }
}

// Store events drive the UI. Only poll for changes that the stores cannot
// report, such as cross-display dragging and a delayed popout mount.
function updatePolling() {
    const moving = !settings.store.autoTile && (profile.options.snap || profile.options.aspect);
    const audio = needsAudioPolling();
    const statusNeeded = unmountedWindows.size || cancelledOpens.size || closedShares.size || (cameraGapUntil > Date.now() && tracked.size) || (moving || activeDisplayList() || desktop() || profile.options.restore) && tracked.size
        || recovery.size || pending.size || managerKey || focusView || delayedWindows.size || audio;
    const needed = enabled && account && IS_DISCORD_DESKTOP && (statusNeeded || historySaves.size || pausedDrags.size);
    const ms = !needed ? 0 : !statusNeeded ? (profile.options.eco ? 2400 : 900)
        : profile.options.eco ? 1500 : moving && tracked.size ? 260 : 750;
    if (ms === period) return;
    if (tickId != null) window.clearInterval(tickId);
    period = ms;
    tickId = ms ? window.setInterval(() => {
        try {
            if (statusNeeded) reconcile();
            for (const save of historySaves) save();
            for (const check of pausedDrags) check();
        } catch { trace("Window status unavailable"); }
    }, ms) : undefined;
}
export function onChange() { scheduleSync(); }

export function resume() { resetAudioLookup(); scheduleSync(); }
export function onKey(e: KeyboardEvent) { handleShortcut(e, openManager, run); }

type Setting = keyof typeof options | keyof ReturnType<typeof behavior>;
function isProfileOption(key: Setting): key is keyof typeof options {
    return Object.hasOwn(options, key);
}

let managerOpened = 0;
let managerSession = 0;
let activeDialog: ManagerDialog | undefined;

let priorityRequested = false;
function managerPriority(open: boolean) {
    if (!open && !priorityRequested) return;
    priorityRequested = open;
    void desktop()?.manager?.(open, open ? [...tracked.keys()] : []).catch(() => trace("Could not raise Stream Manager"));
}
function closeManager() {
    managerPriority(false);
    const key = managerKey;
    setManagerKey();
    activeDialog?.dismiss?.();
    activeDialog = undefined;
    if (key) {
        try { closeModal(key); } catch { trace("Cleared a stale manager"); }
    }
    resetPulse();
}

export function openManager(): void {
    if (!enabled) return;
    if (managerKey) {
        // A Discord remount can discard the modal without its close callback.
        // Allow time for the opening animation before treating it as stale.
        if (typeof document === "undefined" || document.getElementById("vc-stream-windows-manager")) {
            managerPriority(true);
            return;
        }
        const remaining = 1000 - (Date.now() - managerOpened);
        if (remaining > 0) {
            const session = managerSession;
            later(() => {
                if (managerKey && session === managerSession && !document.getElementById("vc-stream-windows-manager"))
                    showManager();
            }, remaining);
            return;
        }
    }
    showManager();
}
function recoverLayers() {
    if (!enabled || (!tracked.size && !inlineHosts.length)) return;
    const session = generation;
    later(() => {
        if (session !== generation) return;
        checkLayers();
        if (inlineObserver) scanInline();
        renderLayers();
    }, 250);
}
function showManager() {
    if (managerKey) closeManager();
    if (!IS_DISCORD_DESKTOP) return notify("Use StreamWindows in desktop Discord.");
    clearStatus();
    visibleTiles = watched();
    syncAudio(visibleTiles, true);
    const session = ++managerSession;
    // Only user-initiated closes go through the draft prompt. Shutdown
    // and account changes must still tear down the old session directly.
    const dialog: ManagerDialog = {
        close() {
            if (session !== managerSession || !managerKey) return;
            closeManager();
        }
    };
    const requestClose = () => (dialog.confirm ?? dialog.close)();
    const key: string = openModal(props => React.createElement(Manager, {
        key: session, modalProps: { ...props, onClose: requestClose }, model, dialog
    }), {
        onCloseRequest: requestClose,
        onCloseCallback() {
            if (managerSession !== session) return;
            activeDialog = undefined;
            managerPriority(false);
            setManagerKey();
            resetPulse();
            recoverLayers();
        }
    });
    activeDialog = dialog;
    setManagerKey(key);
    managerPriority(true);
    managerOpened = Date.now();
    recoverLayers();
    resetPulse();
}

function changeSetting(key: Setting, value: boolean) {
    if (key === "audio" && !value) clearAudio();
    if (key === "autoTile") {
        discardUndo();
        endFocus();
    }
    if (key === "autoCameras") liveCameras = new Set(value ? watched().filter(t => t.camera).map(t => t.key) : []);
    if (isProfileOption(key)) profile.options[key] = value;
    else {
        applyBehavior({ ...behavior(), [key]: value });
        if (key === "autoOpen" && !value) automatic.clear();
    }
    persist();
    if (key === "borderless" || key === "remember" || key === "autoTile" || key === "profiles") refreshWindows();
    if (key === "autoTile" || key === "snap" || key === "aspect") {
        for (const { w } of tracked.values()) positions.delete(w);
        if (key !== "aspect" && tracked.size) void scanDesktop(true);
    }
    if (key === "autoTile") queueTile();
    if (key === "audio" && value) syncAudio(watched(), true);
    if (key === "restore" && !value) recovery.clear();
    if (key === "debug" && !value) log.length = 0;
    resetPulse();
    scheduleSync();
    invalidate();
}

function saveDefault(t: Tile) {
    const slot = snapshot(t);
    if (!slot) return feedback("Restore this window and leave fullscreen first.");
    profile.friends = [slot, ...profile.friends.filter(s => s.owner !== slotOwner(t))].slice(0, 50);
    persist();
    feedback("Saved display, position, size and pin for this video.");
}

const model = {
    windowActions,
    opening: (t: Tile) => pending.has(t.key),
    releasePage, checkUpdates, beginDrag, endDrag, slideLevel,
    diagnosticReport() {
        const tiles = watched(), windows = tiles.map(getWindow);
        return diagnosticReport({
            displays: monitors(windows).length, enumerated: activeDisplayList(), desktopHelper: !!desktopAreas,
            streams: tiles.filter(t => !t.camera).length, cameras: tiles.filter(t => t.camera).length,
            windows: windows.filter(Boolean).length, opening: pending.size,
            inlineTargets: inlineHosts.length, popoutTargets: tracked.size, focus: !!focusView,
            independentStreams: mixer.size, discordVolumeStreams: [...mixer.values()].filter(channel => channel.native).length,
            temporaryMix: !!temporary
        });
    },
    get visibleTiles() { return visibleTiles; },
    get health() { return health(); },
    recheck() {
        failures.clear();
        invalidate();
        scheduleSync();
    },
    get checking() { return !!checking; },
    get updateStatus() { return updateStatus; },
    subscribe, revision: () => revision,
    get active() { return enabled && IS_DISCORD_DESKTOP; },
    get ready() { return ready; },
    openFromPopout() {
        try { window.focus(); } catch { /* Discord may decline a focus request. */ }
        openManager();
    },
    get options() { return profile.options; },
    get config() { return settings.store; },
    setting(key: Setting) { return isProfileOption(key) ? profile.options[key] : settings.store[key]; },
    get profile() { return profile; },
    get status() { return readOnly ? "Local storage unavailable. Changes are temporary." : status; },
    get overlays() { return Array.from(tracked.values()); },
    get log() { return log; },
    labels, defaults, keyLabel, binding, changeSetting, notify: feedback, clearStatus, openManager,
    watched, getWindow, liveDocument, titleFor, slotOwner, bounds, windowArea, minimized, movable, isPinned, fullscreen, fullScreen,
    setPin(tile: Tile, value: boolean) { discardUndo(tile); setPin(tile, value); },
    overlayCorner: (w: Window) => nativeWindows.get(w)?.overlay,
    followsShare(w: Window, videos: Tile[]) {
        const host = nativeWindows.get(w)?.overlayHost;
        return host != null && videos.some(t => {
            const share = !t.camera && getWindow(t);
            return share && nativeWindows.get(share)?.id === host;
        });
    },
    expanded: (w: Window) => expanded.has(w),
    gripPlacement(w: Window) {
        return nativeWindows.get(w)?.attached ? false : placements.get(w) ?? moves.get(w);
    },
    watchPausedDrag(check: () => void) {
        pausedDrags.add(check);
        resetPulse();
        return () => {
            pausedDrags.delete(check);
            resetPulse();
        };
    },
    borderlessCSS, fullscreenCSS: bar + " { display: none !important; }", grip, monitors, currentDisplay, detectDisplays, moveToDisplay, changeLevel, mute, saveLevel, mixMode,
    sendToDisplay, activeDisplayList, endFocus,
    focusMode(tile: Tile) { discardUndo(); focusMode(tile); },
    get focused() { return focusView?.key; },
    get solo() { return temporary?.solo; },
    get mixing() { return !!temporary; },
    get channelCount() { return mixer.size; },
    ...volumeControls,
    get canUndoLayout() { return !!undo; },
    undoLayout, matchSlots, saveDefault, savePreset, applyPreset, applyPair, cameraCorners, run, captureLayout, template, customSlot, sameArea, scaleArea, displayFor, importLayout,
    exportLayout: (slots: Slot[]) => exportLayout(slots, monitors()),
    act(action: () => void) {
        if (!enabled || currentAccount() !== account) return;
        safely(action);
        invalidate();
        scheduleSync();
    },
    forget(owner: string) {
        profile.friends = profile.friends.filter(x => x.owner !== owner);
        persist();
    },
    remove(preset: Preset) {
        if (!profile.presets.includes(preset)) return feedback("Layout no longer exists.");
        profile.presets = profile.presets.filter(p => p !== preset);
        persist();
        feedback("Layout deleted.");
    },
    resetKeys() {
        profile.keys = { ...defaults };
        persist();
    },
    flushOpacity,
    opacity: setOpacity
};
export type Model = typeof model;

export function startController() {
    startRuntime({ reconcile, refreshWindows, syncWindows, renderLayers, updatePolling });
    if (missing().length) notify("Discord functions are unavailable. Stream controls are paused. Open StreamWindows for details.");
    openProfile();
    if (desktop()) void scanDesktop(true);
    scheduleSync();
}

export function stopController() {
    readingTargets = undefined;
    undo = undefined;
    pausedDrags.clear();
    flushOpacity();
    automatic.clear();
    liveCameras.clear();
    clearAudio();
    endFocus();
    delayedWindows.clear();
    disableRuntime();
    clearReturning();
    stopDiagnostics();
    closeProfile();
    updatePolling();
    closeManager();
    clearLayers();
    invalidate();
    resetDisplays();
    recovery.clear();
    planned.clear();
    pinned.clear();
    resetWindows();
    signature = [];
    visibleTiles = [];
    stopInline();
    lastPulse = 0;
    clearTimers();
    resetVideo();
}
