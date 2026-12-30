// SPDX-License-Identifier: GPL-3.0-or-later

export type Tile = { channelId: string; participantId: string; ownerId: string; key: string; camera?: boolean; reconnecting?: boolean; };

// Existing saved layouts use the unmodified owner ID for screen shares.
// Camera assignments have a separate local key and are also stripped on export.
export function slotOwner(tile: Tile) {
    return tile.camera ? "camera:" + tile.ownerId : tile.ownerId;
}

export type Area = { left: number; top: number; width: number; height: number; };

export type Slot = { owner: string; area: Area; pin: boolean; screen: Area; };

export function valid(a?: Area): a is Area {
    return !!a && [a.left, a.top, a.width, a.height].every(Number.isFinite)
        && a.width >= 180 && a.height >= 100 && a.width <= 32768 && a.height <= 32768
        && Math.abs(a.left) <= 65536 && Math.abs(a.top) <= 65536;
}


// Pick the grid with the largest 16:9 picture per cell. Keep negative
// screen coordinates for monitors above or to the left of the primary.
export function grid(area: Area, count: number): Area[] {
    let columns = 1, best = -1;
    for (let c = 1; c <= count; c++) {
        const rows = Math.ceil(count / c);
        const score = Math.min(area.width / c, area.height / rows * 16 / 9);
        if (score >= best) { best = score; columns = c; }
    }
    const rows = Math.ceil(count / columns);
    // Use the same rounded boundary for both neighbors, including the last
    // pixel of a scaled work area. Distribute spare slots across rows.
    const short = Math.floor(count / rows), extra = count % rows;
    const cells: Area[] = [];
    for (let row = 0; row < rows; row++) {
        const inRow = short + Number(row < extra);
        const top = Math.round(row * area.height / rows);
        const bottom = Math.round((row + 1) * area.height / rows);
        for (let col = 0; col < inRow; col++) {
            const left = Math.round(col * area.width / inRow);
            const right = Math.round((col + 1) * area.width / inRow);
            cells.push({ left: area.left + left, top: area.top + top, width: right - left, height: bottom - top });
        }
    }
    return cells;
}


export function constrain(a: Area, s: Area): Area {
    const width = Math.min(a.width, s.width), height = Math.min(a.height, s.height);
    return { width, height, left: Math.max(s.left, Math.min(a.left, s.left + s.width - width)),
        top: Math.max(s.top, Math.min(a.top, s.top + s.height - height)) };
}

export function matchSlots(tiles: Tile[], slots: Slot[]) {
    const free = [...slots], pairs = new Map<Tile, Slot>();
    for (const t of tiles) {
        const i = free.findIndex(s => s.owner === slotOwner(t));
        if (i >= 0) pairs.set(t, free.splice(i, 1)[0]);
    }
    for (const t of tiles) if (!pairs.has(t) && free.length) pairs.set(t, free.shift()!);
    return pairs;
}

export const snapDistance = 12;
export function snapArea(a: Area, s: Area, others: Area[]) {
    const dx = [s.left - a.left, s.left + s.width - a.left - a.width];
    const dy = [s.top - a.top, s.top + s.height - a.top - a.height];
    for (const b of others) {
        if (a.top < b.top + b.height && b.top < a.top + a.height) dx.push(b.left - a.left - a.width, b.left + b.width - a.left);
        if (a.left < b.left + b.width && b.left < a.left + a.width) dy.push(b.top - a.top - a.height, b.top + b.height - a.top);
    }
    const nearest = (offsets: number[]) => offsets.filter(d => Math.abs(d) <= snapDistance).sort((x, y) => Math.abs(x) - Math.abs(y))[0] ?? 0;
    return { ...a, left: a.left + nearest(dx), top: a.top + nearest(dy) };
}
export function correctedSize(a: Area, old: Area, ratio: number, chrome: number, side = 0) {
    if (Math.abs(a.width - old.width) >= Math.abs(a.height - old.height))
        return { ...a, height: Math.round((a.width - side) / ratio) + chrome };
    return { ...a, width: Math.round((a.height - chrome) * ratio) + side };
}


export const cameraCorners = ["Top left", "Top right", "Bottom left", "Bottom right"] as const;
export type CameraCorner = typeof cameraCorners[number];

const designs: Record<string, number[][]> = {
    "Side by side": [[0, 0, .5, 1], [.5, 0, 1, 1]],
    "Vertical stack": [[0, 0, 1, .5], [0, .5, 1, 1]],
    "Four-grid": [[0, 0, .5, .5], [.5, 0, 1, .5], [0, .5, .5, 1], [.5, .5, 1, 1]],
    "One large + two small": [[0, 0, 2/3, 1], [2/3, 0, 1, .5], [2/3, .5, 1, 1]],
    "Ultrawide": [[.25, 0, .75, 1], [0, 0, .25, 1], [.75, 0, 1, 1]],
    "Single": [[0, 0, 1, 1]]
};

// The desktop helper reconstructs these cells from the display ID and corner.
for (const corner of cameraCorners) {
    const x = corner.endsWith("right") ? .75 : 0;
    const y = corner.startsWith("Bottom") ? .75 : 0;
    designs[corner] = [designs.Single[0], [x, y, x + .25, y + .25]];
}

// Use shared boundaries so odd pixel counts never leave seams.
export function template(screen: Area, name: string): Area[] {
    if (!Object.hasOwn(designs, name)) return [];
    return designs[name].map(([x, y, right, bottom]) => {
        const left = Math.round(x * screen.width), top = Math.round(y * screen.height);
        return { left: screen.left + left, top: screen.top + top,
            width: Math.round(right * screen.width) - left, height: Math.round(bottom * screen.height) - top };
    });
}

// Saved slots contain rectangles, not the design name. Only exact matches
// can be reconstructed on the desktop without sending window coordinates.
export type GridCell = { count: number; index: number; };
export type Split = "left" | "right" | GridCell | { template: string; index: number; };
export const maxGridCount = 50;

export function templateSplit(screen: Area, cell: Area, cameraLayouts = true): Split | undefined {
    for (const name of Object.keys(designs)) {
        // A renderer reload can leave an older helper running until Discord exits.
        if (!cameraLayouts && cameraCorners.some(corner => corner === name)) continue;
        const index = template(screen, name).findIndex(a => sameArea(a, cell));
        if (index < 0) continue;
        if (name === "Side by side") return index === 0 ? "left" : "right";
        return { template: name, index };
    }
}

// Prefer the editor's shared grid edges. For hand-sized slots a smaller
// opening can start at the display edge or the edge of an existing slot.
export function customSlot(screen: Area, occupied: Area[]) {
    const free = (a: Area) => !occupied.some(b => a.left < b.left + b.width && b.left < a.left + a.width &&
        a.top < b.top + b.height && b.top < a.top + a.height);
    const quarter = template(screen, "Four-grid").find(a => valid(a) && free(a));
    if (quarter) return quarter;
    const xs = [screen.left, ...occupied.map(a => a.left + a.width)];
    const ys = [screen.top, ...occupied.map(a => a.top + a.height)];
    for (const top of ys) for (const left of xs) {
        const area = { left, top, width: 180, height: 100 };
        if (left + area.width <= screen.left + screen.width && top + area.height <= screen.top + screen.height && free(area))
            return area;
    }
}

export function sameArea(a: Area, b: Area) {
    return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

// A display to the left or above the primary may change origin when scaled.
// Prefer an exact match, then an unchanged anchor edge. Never guess a tie.
export function displayFor(saved: Area, screens: Area[]) {
    const exact = screens.find(s => sameArea(s, saved));
    if (exact) return exact;
    const near = (a: number, b: number) => Math.abs(a - b) <= 96;
    const matches = screens.filter(s =>
        (near(s.left, saved.left) || near(s.left + s.width, saved.left + saved.width))
        && (near(s.top, saved.top) || near(s.top + s.height, saved.top + saved.height)));
    return matches.length === 1 ? matches[0] : undefined;
}

// Preserve shared template edges even when the adjoining slot was edited.
// A half of 1463 rounds to 732, but scaling 732 directly to 2560 gives 1281.
const cells = Object.values(designs).flat();
const xEdges = [...new Set(cells.flatMap(([left, , right]) => [left, right]))];
const yEdges = [...new Set(cells.flatMap(([, top, , bottom]) => [top, bottom]))];
function scaleEdge(offset: number, from: number, to: number, edges: number[]) {
    // Portable layouts use unrounded fractions on a unit screen.
    if (from > 1 && from !== to) {
        for (const edge of edges) if (offset === Math.round(edge * from)) return Math.round(edge * to);
    }
    return Math.round(offset * to / from);
}

export function scaleArea(a: Area, from: Area, to: Area) {
    const x = (n: number) => scaleEdge(n - from.left, from.width, to.width, xEdges);
    const y = (n: number) => scaleEdge(n - from.top, from.height, to.height, yEdges);
    return constrain({ left: to.left + x(a.left), top: to.top + y(a.top),
        width: Math.max(180, x(a.left + a.width) - x(a.left)),
        height: Math.max(100, y(a.top + a.height) - y(a.top)) }, to);
}

// The portable format deliberately omits account IDs and desktop coordinates.
export function exportLayout(slots: Slot[], displays: Area[] = []) {
    // Number the used displays in editor order, independent of slot order.
    const screens: Area[] = [];
    for (const { screen } of slots)
        if (!screens.some(s => sameArea(s, screen))) screens.push(screen);
    const order = (screen: Area) => {
        const display = displayFor(screen, displays);
        return display ? displays.indexOf(display) : displays.length;
    };
    screens.sort((a, b) => order(a) - order(b) || a.left - b.left || a.top - b.top);
    const windows = slots.map(({ area: original, screen, pin }) => {
        const area = constrain(original, screen);
        return { display: screens.findIndex(s => sameArea(s, screen)), pin,
            x: (area.left - screen.left) / screen.width, y: (area.top - screen.top) / screen.height,
            width: area.width / screen.width, height: area.height / screen.height };
    });
    return JSON.stringify({ format: "StreamWindows/1", windows });
}

export function importLayout(text: string, screens: Area[]): Slot[] {
    if (text.length > 32768) throw Error("Layout is too large.");
    const data = JSON.parse(text);
    if (data?.format !== "StreamWindows/1" || !Array.isArray(data.windows)
        || !data.windows.length || data.windows.length > 50) throw Error("Invalid layout.");
    return data.windows.map((item: Record<string, unknown>) => {
        const { display, pin, x, y, width, height } = item;
        if (typeof display !== "number" || !Number.isInteger(display) || display < 0 || display >= 50
            || typeof pin !== "boolean" || typeof x !== "number" || typeof y !== "number"
            || typeof width !== "number" || typeof height !== "number"
            || ![x, y, width, height].every(Number.isFinite)
            || width <= 0 || height <= 0 || x < 0 || y < 0 || x + width > 1.000001 || y + height > 1.000001)
            throw Error("Invalid window.");
        const screen = screens[display];
        if (!screen) throw Error("Missing display.");
        const unit = { left: 0, top: 0, width: 1, height: 1 };
        const area = scaleArea({ left: x, top: y, width, height }, unit, screen);
        return { area, screen, pin, owner: "" };
    });
}

// A wide display gets a side column. On portrait screens, use a bottom row.
export function focusAreas(screen: Area, count: number): Area[] {
    if (count < 2) return [];
    const wide = screen.width >= screen.height;
    const split = Math.round((wide ? screen.width : screen.height) * 0.72);
    const large = wide ? { ...screen, width: split } : { ...screen, height: split };
    const rail = wide ? { ...screen, left: screen.left + split, width: screen.width - split }
        : { ...screen, top: screen.top + split, height: screen.height - split };
    const result = [large, ...grid(rail, count - 1)];
    return result.every(valid) ? result : [];
}
