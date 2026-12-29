// SPDX-License-Identifier: GPL-3.0-or-later

import { ApplicationStreamingStore, ChannelRTCStore, SelectedChannelStore, UserStore } from "@webpack/common";

import { health } from "./diagnostics";
import { type Tile } from "./layout";
import { account, currentAccount } from "./profiles";
import { fault } from "./runtime";
import { getWindow, liveDocument, tracked } from "./windowState";

export const incompleteCameras = new WeakSet<Tile[]>();
let previousShares: Tile[] = [];
function readTiles(channelId: string | undefined, self: string): Tile[] {
    if (!channelId || !self) return previousShares = [];
    const result: Tile[] = [];
    const seen = new Set<string>();
    const shareOwners = new Set<string>();
    const addShare = (participantId: string, ownerId: string) => {
        if (seen.has(participantId)) return;
        const active = ApplicationStreamingStore.getActiveStreamForStreamKey(participantId);
        const state = active && "state" in active ? active.state : undefined;
        if (state !== "ACTIVE" && state !== "PAUSED" && state !== "RECONNECTING") return;
        seen.add(participantId);
        shareOwners.add(ownerId);
        result.push({
            channelId, participantId, ownerId, reconnecting: state === "RECONNECTING",
            key: `DISCORD_CALL_TILE_POPOUT_${channelId}_${participantId}`
        });
    };
    for (const { id, stream } of ChannelRTCStore.getStreamParticipants(channelId)) {
        if (!stream) continue;
        if (typeof id !== "string" || typeof stream.ownerId !== "string" || typeof stream.channelId !== "string")
            throw Error("Unexpected participant format");
        if (stream.channelId === channelId && stream.ownerId !== self) addShare(id, stream.ownerId);
    }
    // Moving a popout can drop its RTC row while the watched stream is
    // still active. Revalidate only shares already seen in this call.
    if (self === account) {
        for (const tile of previousShares) {
            if (tile.channelId === channelId && !shareOwners.has(tile.ownerId))
                addShare(tile.participantId, tile.ownerId);
        }
        previousShares = result.slice();
    }
    // Discord indexes live USER tiles separately from screen shares. A
    // participant can appear in both lists with distinct native window keys.
    type VideoParticipant = {
        id: string; user?: { id: string; }; stream?: unknown; localVideoDisabled?: boolean;
        voiceState?: { selfVideo?: boolean; channelId?: string; };
    };
    const store = ChannelRTCStore as unknown as { getVideoParticipants?(id: string): VideoParticipant[]; };
    try {
        const cameras = store.getVideoParticipants?.(channelId);
        if (!cameras) incompleteCameras.add(result);
        for (const p of cameras ?? []) {
            if (!p || typeof p.id !== "string" || !p.id || p.id !== p.user?.id || p.id === self ||
                p.stream || p.localVideoDisabled || p.voiceState?.selfVideo === false || seen.has(p.id)) continue;
            if (p.voiceState?.channelId && p.voiceState.channelId !== channelId) continue;
            seen.add(p.id);
            result.push({
                channelId, participantId: p.id, ownerId: p.id, camera: true,
                key: `DISCORD_CALL_TILE_POPOUT_${channelId}_${p.id}`
            });
        }
    } catch { incompleteCameras.add(result); }
    return result;
}

export function voiceChannel() {
    try { return SelectedChannelStore?.getVoiceChannelId?.(); }
    catch { fault("getVoiceChannelId"); return undefined; }
}
export let cameraGapUntil = 0;
export function watched(): Tile[] {
    if (health().length) return [];
    try {
        const channel = voiceChannel(), self = currentAccount();
        const tiles = readTiles(channel, self);
        if (!incompleteCameras.has(tiles)) cameraGapUntil = 0;
        else if (self === account && channel && tracked.size) {
            // Keep existing camera windows during short lookup failures.
            for (const { tile, w, doc } of tracked.values()) {
                if (!tile.camera || tile.channelId !== channel || getWindow(tile) !== w || liveDocument(w) !== doc) continue;
                cameraGapUntil ||= Date.now() + 5000;
                if (Date.now() < cameraGapUntil && !tiles.some(t => t.key === tile.key)) tiles.push(tile);
            }
        }
        return tiles;
    }
    catch { fault("stream data"); return []; }
}

export function titleFor(id: string) {
    if (id.startsWith("camera:")) {
        const userId = id.slice(7), user = UserStore?.getUser?.(userId);
        return user ? (user.globalName || user.username) + " · Camera" : "Camera " + userId.slice(-4);
    }
    const u = UserStore?.getUser?.(id);
    return u?.globalName || u?.username || "Stream " + id.slice(-4);
}

export function resetVideo() { previousShares = []; cameraGapUntil = 0; }
