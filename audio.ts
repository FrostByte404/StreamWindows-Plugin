// SPDX-License-Identifier: GPL-3.0-or-later

import { Settings } from "@api/Settings";
import { findByProps } from "@webpack";
import { FluxDispatcher, MediaEngineStore } from "@webpack/common";

import { trace } from "./diagnostics";
import { type Tile } from "./layout";
import { account, currentAccount, maxStreamLevel, persist, profile } from "./profiles";
import { cancelLater, enabled, feedback, invalidate, later, managerKey, notify, safely, scheduleSync } from "./runtime";
import { watched } from "./video";
import { tracked } from "./windowState";

// Only change the owner on a unique, live stream connection. Never fall back
// to the default voice context, shared output or HTML media elements.
type Connection = {
    context: string; streamUserId?: string; destroyed?: boolean; connectionState?: string;
    getLocalVolume?(user: string): number;
    setLocalVolume?(user: string, value: number): void;
};
type Level = { level: number; amplitude?: number; };
type Reading = Level & { limit: number; };
type AudioTarget = {
    connection: Connection;
    native: boolean;
    read(): Reading | undefined;
    set(level: number, transient?: boolean, amplitude?: number): boolean;
};
type AudioActions = { setLocalVolume(owner: string, amplitude: number, context: "stream"): void; };
// Discord's stream slider uses perceptual percentages, while the audio
// settings store uses amplitude with unity at 100 and +6 dB at 200%.
function toAmplitude(percent: number) {
    const ratio = percent / 100;
    return 100 * (ratio <= 1 ? ratio ** 2.8 : 10 ** (0.3 * (ratio - 1)));
}
// Permit a store rounded to whole amplitude units at the 5× endpoint.
const maxAmplitude = Math.ceil(toAmplitude(maxStreamLevel));
function fromAmplitude(amplitude: number) {
    const ratio = amplitude / 100;
    const percent = 100 * (ratio <= 1 ? ratio ** (1 / 2.8) : 1 + Math.log10(ratio) / 0.3);
    // Some clients report the ordinary slider's endpoint as a rounded 200.
    return Math.min(amplitude <= 200 ? 200 : maxStreamLevel, percent);
}
function configuredLimit() {
    if (typeof Settings === "undefined") return;
    try {
        const booster = Settings?.plugins?.VolumeBooster;
        if (!booster) return;
        if (booster.enabled !== true) return 200;
        const { multiplier = 2 } = booster;
        if (typeof multiplier !== "number" || !Number.isInteger(multiplier * 2)
            || multiplier < 1 || multiplier > 5) return 200;
        return 200 * multiplier;
    } catch { /* Host settings can be unavailable during startup. */ }
}
// Some desktop stream connections expose a gain (1 = normal, 2 = max).
// Others use percentages. Keep the unit on the connection, not the user:
// dragging a percentage slider through 1 or 2 must not change its scale.
type VolumeUnits = "auto" | "percent" | "gain";
type SliderWrite = { stale: Set<number>; level: number; until: number; };

type TemporaryMute = { raw: number; amplitude?: number; acknowledged: boolean; };

let audioUnits = new WeakMap<Connection, number>();
let unitOverrides = new WeakMap<Connection, VolumeUnits>();
let sliderWrites = new WeakMap<Connection, SliderWrite>();
let silent = new WeakMap<Connection, TemporaryMute>();
let observedLimits = new WeakMap<Connection, number>();

function nativeLimit(c: Connection, level: number) {
    const configured = configuredLimit();
    if (configured != null) {
        observedLimits.delete(c);
        return configured;
    }
    // Without plugin settings, only the stream store can establish a higher
    // ceiling. Keep it through a drag or mute, never across connections.
    const previous = observedLimits.get(c) ?? 200;
    if (level > previous) observedLimits.set(c, level);
    return Math.max(previous, level);
}

function volumeScale(c: Connection, owner: string, raw: number, store: typeof mediaStore) {
    const override = unitOverrides.get(c);
    if (override === "percent") return 1;
    if (raw > 2) {
        // A gain cannot represent this reading. Drop an incompatible override.
        unitOverrides.delete(c);
        audioUnits.set(c, 1);
    }
    if (override === "gain" && raw <= 2) return 100;
    if (!audioUnits.has(c) && raw > 0) {
        // Only use the stream-scoped percentage as corroboration. The store
        // can lag behind direct connection writes. Never probe by writing.
        try {
            const percent = store?.getLocalVolume?.(owner, "stream");
            if (percent === raw) audioUnits.set(c, 1);
            else if (percent === Math.round(raw * 100)) audioUnits.set(c, 100);
        } catch { /* Optional on older clients. */ }
    }
    return audioUnits.get(c) ?? 100;
}
function createTarget(t: Tile, c: Connection | null | undefined): AudioTarget | undefined {
    if (!c || t.camera) return;
    const live = () => !c.destroyed && c.context === "stream" && c.streamUserId === t.ownerId
        && (c.connectionState == null || c.connectionState === "CONNECTED");
    if (!live() || typeof c.getLocalVolume !== "function" || typeof c.setLocalVolume !== "function") return;
    const store = mediaStore, actions = audioActions;
    const native = !!actions && typeof store?.getLocalVolume === "function" && (unitOverrides.get(c) ?? "auto") === "auto";
    const amplitude = () => store!.getLocalVolume!(t.ownerId, "stream");
    const read = () => {
        const raw = c.getLocalVolume!(t.ownerId);
        if (!Number.isFinite(raw) || raw < 0 || (!native && raw > 200)) return;
        const value = native ? amplitude() : undefined;
        if (native && (value == null || !Number.isFinite(value) || value < 0 || value > maxAmplitude)) return;
        let level = value != null ? fromAmplitude(value) : raw * volumeScale(c, t.ownerId, raw, store);
        level = Math.round(level * 100) / 100;
        if (!Number.isFinite(level) || level < 0 || level > maxStreamLevel) return;
        const limit = native ? nativeLimit(c, level) : 200;
        // A rounded endpoint can decode just above the cap (1585 → 500.01%).
        // Keep the original amplitude for an exact mute/restore round trip.
        if (value != null && limit > 200 && Number.isInteger(value) && value === Math.round(toAmplitude(limit)))
            level = limit;
        const muted = silent.get(c);
        if (muted) {
            // Connection writes can be queued. Only the unchanged pre-mute
            // reading may be stale, and only until we first see our zero.
            if (muted.amplitude === value && (raw === 0 || (!muted.acknowledged && raw === muted.raw))) {
                if (raw === 0) muted.acknowledged = true;
                return { level: 0, limit };
            }
            silent.delete(c);
        }
        const pending = sliderWrites.get(c);
        if (pending) {
            if (level !== pending.level && pending.level <= limit && pending.stale.has(level) && Date.now() < pending.until)
                return { level: pending.level, limit };
            sliderWrites.delete(c);
        }
        return { level, limit, amplitude: value };
    };
    return {
        connection: c,
        native,
        read,
        set: (n, transient = false, originalAmplitude) => {
            if (!Number.isFinite(n) || !live()) return false;
            try {
                if (transient) {
                    // Solo never touches Discord's persisted volume. Queue the
                    // exact inverse on the same connection even on early stop.
                    const raw = c.getLocalVolume!(t.ownerId);
                    const value = native ? amplitude() : undefined;
                    if (!n) {
                        if (!Number.isFinite(raw) || raw <= 0 || (native && (value == null || !Number.isFinite(value) || value <= 0 || value > maxAmplitude))) return false;
                        c.setLocalVolume!(t.ownerId, 0);
                        silent.set(c, { raw, amplitude: value, acknowledged: false });
                    } else {
                        const saved = silent.get(c);
                        if (!saved || saved.amplitude !== value || (raw !== 0 && (saved.acknowledged || raw !== saved.raw))) return false;
                        c.setLocalVolume!(t.ownerId, saved.raw);
                        silent.delete(c);
                    }
                } else if (native) {
                    // Pair the same stream-scoped action and store. The
                    // connection getter may be capped at 2 indefinitely.
                    actions!.setLocalVolume(t.ownerId, originalAmplitude ?? toAmplitude(n), "stream");
                } else {
                    const raw = c.getLocalVolume!(t.ownerId);
                    if (!Number.isFinite(raw) || raw < 0 || raw > 200) return false;
                    const scale = volumeScale(c, t.ownerId, raw, store);
                    c.setLocalVolume!(t.ownerId, n / scale);
                    audioUnits.set(c, scale);
                }
                sliderWrites.delete(c);
                return true;
            } catch { return false; }
        }
    };
}

let audioActions: AudioActions | undefined;
let nextActionLookup = 0;

type Channel = AudioTarget & Reading;
type Mix = Map<string, Channel>;
let levels = new WeakMap<Connection, Level>();
let defaultsApplied = new WeakSet<Connection>();
// Allow a short setup delay after STREAM_WATCH without keeping an idle poll.
const audioWait = new Map<string, number>();
let waitingForAudio = false;
const deferredLevels = new Map<string, { saved: Channel; until: number; }>();
export let mixer: Mix = new Map();
export let temporary: { solo?: string; muted: Mix; } | undefined;
let mediaStore: {
    getMediaEngine(): {
        eachConnection?(visit: (connection: Connection) => void, context: "stream"): void;
        connections?: Map<string, Connection> | Record<string, Connection>;
    } | undefined;
    getLocalVolume?(owner: string, context: "stream"): number;
    getSettings?(context: "stream"): { localVolumes?: Record<string, number>; };
} | undefined;
let nextLookup = 0;

function connectionIndex() {
    const engine = mediaStore?.getMediaEngine();
    const index = new Map<string, Connection | null>();
    const add = (c: Connection) => {
        if (c?.context !== "stream" || c.destroyed || !c.streamUserId) return;
        // Keep duplicates ambiguous even if a third connection has the same owner.
        index.set(c.streamUserId, index.has(c.streamUserId) ? null : c);
    };
    if (typeof engine?.eachConnection === "function") engine.eachConnection(add, "stream");
    else if (engine?.connections instanceof Map) engine.connections.forEach(add);
    else if (engine?.connections) Object.values(engine.connections).forEach(add);
    return index;
}

// One engine enumeration per refresh or teardown, including deferred
// restores. Never reuse this index across separate volume writes.
function audioSnapshot() {
    let index: ReturnType<typeof connectionIndex> | undefined;
    return () => index ??= connectionIndex();
}
function readMix(tiles: Tile[], connections = connectionIndex): Mix {
    const result: Mix = new Map();
    // Cameras share voice-chat audio. Never resolve a camera via the
    // owner's screen-share connection, even if they are sharing too.
    if (!profile.options.audio || !tiles.some(tile => !tile.camera)) return result;
    try {
        if (!mediaStore && Date.now() >= nextLookup) {
            nextLookup = Date.now() + 5000;
            mediaStore = typeof MediaEngineStore !== "undefined" && MediaEngineStore
                || findByProps("getMediaEngine", "getLocalVolume");
        }
        if (!audioActions && mediaStore?.getLocalVolume && Date.now() >= nextActionLookup) {
            nextActionLookup = Date.now() + 5000;
            try {
                const actions = findByProps("setLocalVolume", "toggleLocalMute");
                if (typeof actions?.setLocalVolume === "function") audioActions = actions;
            } catch { /* The isolated connection remains available. */ }
            // Some builds expose the settings store and Flux event but
            // hide the action creators. Require a scoped volume map first.
            if (!audioActions && typeof FluxDispatcher?.dispatch === "function") {
                try {
                    if (mediaStore.getSettings?.("stream")?.localVolumes) audioActions = {
                        setLocalVolume(userId, volume, context) {
                            FluxDispatcher.dispatch({ type: "AUDIO_SET_LOCAL_VOLUME", userId, volume, context } as Parameters<typeof FluxDispatcher.dispatch>[0]);
                        }
                    };
                } catch { /* Keep direct connection controls on older clients. */ }
            }
        }
        const indexed = connections();
        for (const tile of tiles) {
            // watched() already validated each share in this synchronous pass.
            if (tile.camera || tile.reconnecting) continue;
            try {
                const target = createTarget(tile, indexed.get(tile.ownerId));
                if (!target) continue;
                const reading = target.read();
                if (!reading) continue;
                // A later audible change in Discord supersedes an earlier mute.
                // A replacement connection must never inherit the old boost.
                if (reading.level > 0) levels.set(target.connection, reading);
                result.set(tile.key, { ...target, ...reading });
            } catch { /* A single closing connection must not break the other sliders. */ }
        }
    } catch {
        mediaStore = undefined;
        trace("Stream-only audio unavailable");
    }
    return result;
}

function writeLevel(channel: Channel, value: number, transient = false, amplitude?: number) {
    if (!Number.isFinite(value)) return false;
    const level = transient ? value : Math.min(channel.limit, Math.max(0, value));
    if (!channel.set(level, transient, level === value ? amplitude : undefined)) return false;
    channel.level = level;
    if (!transient && level > 0) levels.set(channel.connection, { level, amplitude: level === value ? amplitude : undefined });
    return true;
}

// Undo only our own zeros. A manual change in Discord, or a new connection
// with the same streamer ID, takes precedence over the remembered mix.
function restoreMix(current = readMix(watched())) {
    let failed = 0;
    if (temporary) for (const [key, saved] of temporary.muted) {
        const live = current.get(key);
        if (!live && !saved.connection.destroyed) {
            deferredLevels.set(key, { saved, until: Date.now() + 10000 });
        } else if (live?.connection === saved.connection && live.level === 0 && !writeLevel(live, saved.level, true)) failed++;
    }
    temporary = undefined;
    mixer = current;
    if (failed) feedback("Some levels could not be restored. Check Discord’s stream volume.");
}

export function mixMode(solo?: Tile) {
    if (solo?.camera) return;
    const tiles = watched().filter(t => !t.camera), current = readMix(tiles);
    const exit = temporary && temporary.solo === solo?.key;
    restoreMix(current);
    if (exit) return;
    if (!current.size) return feedback("No streams with independent audio are available.");
    if (solo && (!current.get(solo.key)?.level || current.size < 2))
        return feedback("Choose an audible stream and at least one other available share.");
    const muted: Mix = new Map();
    for (const [key, channel] of current) {
        if (key === solo?.key || !channel.level) continue;
        muted.set(key, { ...channel });
        if (!writeLevel(channel, 0, true)) {
            temporary = { muted };
            restoreMix(current);
            return feedback("Could not change the mix. Check Discord’s stream volume.");
        }
    }
    if (muted.size) temporary = { solo: solo?.key, muted };
    else feedback("The other available streams are already silent.");
    if (current.size < tiles.length) feedback("Only streams with independent audio controls were changed.");
}

type Drag = { tile: Tile; connection?: Connection; level?: number; timer?: number; };
let drag: Drag | undefined;
export function endDrag() {
    cancelLater(drag?.timer);
    drag = undefined;
}
export function beginDrag(t: Tile) {
    endDrag();
    if (t.camera) return;
    const current: Drag = { tile: t, connection: mixer.get(t.key)?.connection };
    drag = current;
    // A card and a popout can both own a slider for this same stream.
    return (commit: boolean) => {
        if (drag !== current) return;
        try { if (commit) flushDrag(); } finally { endDrag(); }
        if (!commit && current.level != null) invalidate();
    };
}
function flushDrag() {
    if (!drag || drag.level == null) return;
    const { tile, level } = drag;
    drag.level = undefined;
    if (enabled && account === currentAccount()) changeLevel(tile, level);
    invalidate();
}
export function slideLevel(t: Tile, value: number): void {
    if (!enabled || account !== currentAccount() || t.camera || !Number.isFinite(value)) return;
    if (!drag || drag.tile.key !== t.key) {
        safely(() => changeLevel(t, value));
        invalidate();
        scheduleSync();
        return;
    }
    // Show each input immediately. Coalesce the writes, not the identity checks.
    drag.level = value;
    if (drag.timer == null) drag.timer = later(() => {
        if (!drag) return;
        drag.timer = undefined;
        flushDrag();
    }, 16);
    invalidate();
}
export function changeLevel(t: Tile, value?: number) {
    if (t.camera) return;
    const current = readMix(watched());
    if (drag?.tile.key === t.key && (!drag.connection || current.get(t.key)?.connection !== drag.connection)) {
        drag.connection = undefined;
        mixer = current;
        return feedback("The stream connection changed. Release the slider and try again.");
    }
    restoreMix(current);
    const channel = mixer.get(t.key);
    if (!channel) return feedback("Use Discord’s stream volume control for this share.");
    const restore = value == null && channel.level === 0 ? levels.get(channel.connection) : undefined;
    if (restore && restore.level > channel.limit)
        return feedback("The previous volume exceeds the current limit. Choose a level with the slider.");
    const next = value ?? (channel.level > 0 ? 0 : (restore?.level ?? 100));
    deferredLevels.delete(t.key);
    const before = channel.level;
    const previous = sliderWrites.get(channel.connection);
    if (!writeLevel(channel, next, false, restore?.amplitude)) return feedback("Could not adjust this stream. Try refreshing audio.");
    // Ignore only the unchanged pre-drag reading, briefly. A different
    // reading, a mute, a reconnect or the deadline ends the grace period.
    if (value != null && before !== channel.level) {
        const stale = previous && previous.until > Date.now() ? previous.stale : new Set<number>();
        stale.add(before);
        stale.delete(channel.level);
        sliderWrites.set(channel.connection, { stale, level: channel.level, until: Date.now() + 650 });
    }
    defaultsApplied.add(channel.connection);
    trace("Stream level changed");
}
export function mute(t: Tile) { changeLevel(t); }

export function saveLevel(t: Tile) {
    if (t.camera) return;
    const channel = readMix(watched()).get(t.key);
    if (!channel || temporary) return feedback("Restore the mix and choose an available stream first.");
    defaultsApplied.add(channel.connection);
    profile.volumes = [{ owner: t.ownerId, level: channel.level }, ...profile.volumes.filter(v => v.owner !== t.ownerId)].slice(0, 50);
    persist();
}
export function syncAudio(tiles: Tile[], force = false) {
    waitingForAudio = false;
    if (!profile.options.audio || account !== currentAccount()) return;
    tiles = tiles.filter(t => !t.camera);
    const live = new Set(tiles.map(t => t.key));
    const now = Date.now();
    for (const key of audioWait.keys()) if (!live.has(key)) audioWait.delete(key);
    const connections = audioSnapshot();
    for (const [key, item] of deferredLevels) {
        if (item.saved.connection.destroyed) deferredLevels.delete(key);
        else if (now >= item.until) {
            deferredLevels.delete(key);
            if (!restoreDetached(item.saved, connections)) feedback("A stream could not be restored. Check its volume in Discord.");
        }
    }
    const visible = managerKey || (profile.options.floating && tracked.size);
    if (!visible && !temporary && !deferredLevels.size && !force && !tiles.some(t => profile.volumes.some(v => v.owner === t.ownerId))) {
        mixer.clear();
        return;
    }
    const current = readMix(tiles, connections);
    for (const [key, item] of deferredLevels) {
        const channel = current.get(key);
        if (!channel) continue;
        deferredLevels.delete(key);
        if (channel.connection === item.saved.connection && channel.level === 0 && !writeLevel(channel, item.saved.level, true))
            feedback("Could not restore a stream. Check its volume in Discord.");
    }
    const changed = mixer.size !== current.size || [...current].some(([k, v]) => {
        const old = mixer.get(k);
        return old?.level !== v.level || old.connection !== v.connection || old.native !== v.native || old.limit !== v.limit;
    });
    const reset = temporary && ((temporary.solo && !current.get(temporary.solo)?.level)
        || [...temporary.muted].some(([key, old]) => current.get(key)?.connection !== old.connection || current.get(key)?.level !== 0)
        || [...current].some(([key, v]) => key !== temporary?.solo && v.level > 0));
    if (reset) restoreMix(current);
    for (const t of tiles) {
        const channel = current.get(t.key);
        const saved = profile.volumes.find(v => v.owner === t.ownerId);
        if (!channel) {
            if (saved && !audioWait.has(t.key)) audioWait.set(t.key, now + 10000);
            if (saved && now < audioWait.get(t.key)!) waitingForAudio = true;
            continue;
        }
        audioWait.delete(t.key);
        if (defaultsApplied.has(channel.connection) || temporary) continue;
        defaultsApplied.add(channel.connection);
        // Respect existing mutes. Apply preferences once on a new connection.
        if (saved && saved.level <= channel.limit && channel.level > 0 && channel.level !== saved.level) {
            writeLevel(channel, saved.level);
        }
    }
    mixer = current;
    if ((changed || reset) && visible) invalidate();
}
// The participant may briefly disappear before its connection is destroyed.
// Restore only our original, still-silent, live connection on timeout or stop.
function restoreDetached(saved: Channel, connections: typeof connectionIndex) {
    try {
        const { connection } = saved;
        if (connection.destroyed) return true;
        // A missing tile can outlive the connection it used to represent.
        // Restore only while the engine still reports that unique connection.
        if (!connection.streamUserId || connections().get(connection.streamUserId) !== connection) return false;
        return saved.read()?.level !== 0 || saved.set(saved.level, true);
    } catch { return false; }
}

export function clearAudio() {
    endDrag();
    if (temporary || deferredLevels.size) {
        const connections = audioSnapshot();
        const channels = readMix(watched(), connections);
        if (temporary) safely(() => restoreMix(channels));
        let failed = false;
        for (const [key, { saved }] of deferredLevels) {
            const live = channels.get(key);
            if (saved.connection.destroyed) continue;
            if (!live) { if (!restoreDetached(saved, connections)) failed = true; }
            else if (live.connection === saved.connection && live.level === 0 && !writeLevel(live, saved.level, true)) failed = true;
        }
        if (failed) notify("A reconnecting stream could not be restored. Check its volume in Discord.");
    }
    deferredLevels.clear();
    audioWait.clear();
    waitingForAudio = false;
    defaultsApplied = new WeakSet();
    audioUnits = new WeakMap();
    unitOverrides = new WeakMap();
    sliderWrites = new WeakMap();
    silent = new WeakMap();
    observedLimits = new WeakMap();
    audioActions = undefined;
    nextActionLookup = 0;
    levels = new WeakMap();
    mixer.clear();
    mediaStore = undefined;
    nextLookup = 0;
}

export function resetAudioLookup() {
    endDrag();
    mediaStore = undefined;
    nextLookup = 0;
}
export function needsAudioPolling() {
    return !!(temporary || waitingForAudio || deferredLevels.size || (profile.options.audio && profile.options.floating && tracked.size));
}
export const volumeControls = {
    level(t: Tile) { return drag?.tile.key === t.key && drag.level != null ? drag.level : mixer.get(t.key)?.level; },
    volumeMax(t: Tile) {
        const channel = mixer.get(t.key);
        // Both range inputs use whole percentage steps. Keep the exact limit
        // for writes when Discord rounded its amplitude to an integer.
        return channel ? Math.round(channel.limit) : 200;
    },
    discordVolume(t: Tile) { return mixer.get(t.key)?.native; },
    volumeUnits(t: Tile) {
        const channel = mixer.get(t.key);
        return channel && (unitOverrides.get(channel.connection) ?? "auto");
    },
    setVolumeUnits(t: Tile, units: string) {
        const channel = mixer.get(t.key);
        if (!channel || temporary || (units !== "auto" && units !== "gain" && units !== "percent")) return;
        const c = channel.connection;
        audioUnits.delete(c);
        levels.delete(c);
        sliderWrites.delete(c);
        unitOverrides.set(c, units);
        mixer = readMix(watched());
    },
    refreshAudio() { endDrag(); nextLookup = nextActionLookup = 0; mediaStore = undefined; syncAudio(watched(), true); },
    restoreMix: () => restoreMix(),
    forgetLevel(owner: string) {
        profile.volumes = profile.volumes.filter(v => v.owner !== owner);
        persist();
    },
};
