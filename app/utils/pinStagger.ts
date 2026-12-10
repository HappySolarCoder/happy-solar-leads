/**
 * Screen-space nudge for pins whose hit boxes overlap.
 * Offsets are render-only. Callers must keep the stored latitude and longitude
 * and must not write the shifted point back to a lead or to Firestore.
 *
 * A row keeps its order. Each pin stays on its true position along the street
 * and steps across the street, alternating sides. A clump or two houses on the
 * same point uses a small ring. The selected pin is left on the house.
 */

export type StaggerPin = {
  id: string;
  /** Screen position of the geographic anchor, in pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Anchor inside the hit box, measured from the top-left. */
  anchorX: number;
  anchorY: number;
};

export type StaggerOffset = {
  id: string;
  /** Pixels to add to the screen position. Zero means the pin stays put. */
  x: number;
  y: number;
};

/** Clearance between nudged hit boxes so their edges do not share a tap. */
export const PIN_STAGGER_GAP = 2;
/** Same-side neighbors are one house apart. This is the gap that alternation is meant to buy. */
export const PIN_SAME_SIDE_FLOOR = 44;
const OFFSET_MIN_RATIO = 0.5;
const OFFSET_SOFT_RATIO = 0.6;
const OFFSET_CAP_RATIO = 1.5;

export type StaggerOptions = {
  gap?: number;
  /** This pin stays on the real coordinate. Neighbors move around it. */
  fixedId?: string;
};

const CELL = 64;
const AXIS_EPSILON = 1e-9;

function cleanPixel(value: number): number {
  if (!Number.isFinite(value) || Object.is(value, -0)) return 0;
  return value;
}

type Rect = { left: number; top: number; right: number; bottom: number };

export function pinRect(pin: StaggerPin, dx = 0, dy = 0): Rect {
  const left = pin.x + dx - pin.anchorX;
  const top = pin.y + dy - pin.anchorY;
  return { left, top, right: left + pin.width, bottom: top + pin.height };
}

/** Positive when the boxes are apart, negative when they overlap. */
export function pinGap(a: Rect, b: Rect): number {
  const dx = Math.max(a.left - b.right, b.left - a.right);
  const dy = Math.max(a.top - b.bottom, b.top - a.bottom);
  if (dx < 0 && dy < 0) return Math.max(dx, dy);
  if (dx < 0) return dy;
  if (dy < 0) return dx;
  return Math.hypot(dx, dy);
}

function finitePin(pin: StaggerPin): boolean {
  return Number.isFinite(pin.x) && Number.isFinite(pin.y)
    && Number.isFinite(pin.width) && Number.isFinite(pin.height)
    && pin.width > 0 && pin.height > 0
    && Number.isFinite(pin.anchorX) && Number.isFinite(pin.anchorY);
}

function rectsOverlap(a: StaggerPin, b: StaggerPin): boolean {
  return pinGap(pinRect(a), pinRect(b)) < 0;
}

function cellsFor(pin: StaggerPin): Array<[number, number]> {
  const rect = pinRect(pin);
  const x0 = Math.floor(rect.left / CELL);
  const x1 = Math.floor((rect.right - 1e-6) / CELL);
  const y0 = Math.floor(rect.top / CELL);
  const y1 = Math.floor((rect.bottom - 1e-6) / CELL);
  const cells: Array<[number, number]> = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cells.push([x, y]);
  return cells;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

type AxisFrame = { linear: boolean; ax: number; ay: number; ux: number; uy: number };

/** Along-street axis and the across-street direction. +across points east when the row runs north-south. */
function axisFrame(members: readonly StaggerPin[]): AxisFrame {
  let cx = 0;
  let cy = 0;
  for (const pin of members) {
    cx += pin.x;
    cy += pin.y;
  }
  cx /= members.length;
  cy /= members.length;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const pin of members) {
    const dx = pin.x - cx;
    const dy = pin.y - cy;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  if (xx + yy < 4) return { linear: false, ax: 0, ay: 1, ux: 1, uy: 0 };
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  let ax = Math.cos(angle);
  let ay = Math.sin(angle);
  if (Math.abs(ax) < AXIS_EPSILON) ax = 0;
  if (Math.abs(ay) < AXIS_EPSILON) ay = 0;
  if (ay < 0 || (ay === 0 && ax < 0)) {
    ax = -ax;
    ay = -ay;
  }
  let ux = -ay;
  let uy = ax;
  if (ux < 0 || (ux === 0 && uy < 0)) {
    ux = -ux;
    uy = -uy;
  }
  const length = Math.hypot(ux, uy) || 1;
  ux = (ux / length) || 0;
  uy = (uy / length) || 0;
  const along = members.map((pin) => pin.x * ax + pin.y * ay);
  const across = members.map((pin) => pin.x * ux + pin.y * uy);
  const alongSpan = Math.max(...along) - Math.min(...along);
  const acrossSpan = Math.max(...across) - Math.min(...across);
  const linear = alongSpan >= 8 && acrossSpan <= Math.max(6, alongSpan * 0.35);
  return { linear, ax: ax || 0, ay: ay || 0, ux, uy };
}

/** Smallest across-street separation that keeps the two hit boxes apart. */
function minCrossGap(a: StaggerPin, b: StaggerPin, ux: number, uy: number, gap: number): number {
  if (pinGap(pinRect(a), pinRect(b)) >= gap) return 0;
  let lo = 0;
  let hi = Math.max(a.width, b.width, a.height, b.height) + gap + 1;
  for (let step = 0; step < 18; step++) {
    const mid = (lo + hi) / 2;
    if (pinGap(pinRect(a), pinRect(b, mid * ux, mid * uy)) >= gap) hi = mid;
    else lo = mid;
  }
  return hi;
}

function lineLayout(members: readonly StaggerPin[], fixedId: string | undefined, gap: number): Map<string, { x: number; y: number }> {
  const frame = axisFrame(members);
  const sorted = members.slice().sort((a, b) => {
    const delta = (a.x - b.x) * frame.ax + (a.y - b.y) * frame.ay;
    return Math.abs(delta) > 1e-6 ? delta : compareId(a.id, b.id);
  });
  const box = Math.max(...sorted.map((pin) => Math.max(pin.width, pin.height)));
  const cap = OFFSET_CAP_RATIO * box;
  const anchor = fixedId && sorted.some((pin) => pin.id === fixedId) ? fixedId : undefined;
  let needed = 0;
  for (let index = 1; index < sorted.length; index++) {
    const previous = sorted[index - 1];
    const pin = sorted[index];
    const cross = minCrossGap(previous, pin, frame.ux, frame.uy, gap);
    const share = previous.id === anchor || pin.id === anchor ? cross : cross / 2;
    if (share > needed) needed = share;
  }
  let step = needed;
  if (step <= OFFSET_SOFT_RATIO * box) step = Math.max(step, OFFSET_MIN_RATIO * box);
  step = Math.min(step, cap);

  const scalar = new Map<string, number>();
  let sign = -1;
  for (const pin of sorted) {
    if (pin.id === anchor) {
      scalar.set(pin.id, 0);
      continue;
    }
    scalar.set(pin.id, sign * step);
    sign *= -1;
  }
  // A second step across (±2d) only when same-side neighbors are still closer than a tap target.
  for (let index = 0; index < sorted.length; index++) {
    const pin = sorted[index];
    const mine = scalar.get(pin.id) ?? 0;
    if (mine === 0) continue;
    const signMine = Math.sign(mine);
    for (let earlier = index - 1; earlier >= 0; earlier--) {
      const other = scalar.get(sorted[earlier].id) ?? 0;
      if (other === 0 || Math.sign(other) !== signMine) continue;
      const along = Math.abs((pin.x - sorted[earlier].x) * frame.ax + (pin.y - sorted[earlier].y) * frame.ay);
      if (along < PIN_SAME_SIDE_FLOOR) {
        const outer = Math.min(cap, Math.abs(step) * 2);
        if (outer > Math.abs(mine)) scalar.set(pin.id, signMine * outer);
      }
      break;
    }
  }

  const offsets = new Map<string, { x: number; y: number }>();
  for (const pin of sorted) {
    const distance = scalar.get(pin.id) ?? 0;
    offsets.set(pin.id, { x: cleanPixel(distance * frame.ux), y: cleanPixel(distance * frame.uy) });
  }
  return offsets;
}

function ringLayout(members: readonly StaggerPin[], fixedId: string | undefined, gap: number): Map<string, { x: number; y: number }> {
  const box = Math.max(...members.map((pin) => Math.max(pin.width, pin.height)));
  const cap = OFFSET_CAP_RATIO * box;
  const sorted = members.slice().sort((a, b) => compareId(a.id, b.id));
  const anchor = fixedId && sorted.some((pin) => pin.id === fixedId) ? fixedId : undefined;
  const orbit = sorted.filter((pin) => pin.id !== anchor);
  const offsets = new Map<string, { x: number; y: number }>();
  if (anchor) offsets.set(anchor, { x: 0, y: 0 });
  const count = orbit.length;
  if (count === 0) return offsets;
  let radius = count === 1 ? 0 : (box + gap) / (2 * Math.sin(Math.PI / count));
  if (anchor) radius = Math.max(radius, box + gap);
  if (count === 1 && !anchor) radius = 0;
  radius = Math.min(Math.max(radius, 0), cap);
  orbit.forEach((pin, index) => {
    const angle = count === 1 ? 0 : (index * 2 * Math.PI) / count;
    offsets.set(pin.id, {
      x: cleanPixel(radius * Math.cos(angle)),
      y: cleanPixel(radius * Math.sin(angle)),
    });
  });
  return offsets;
}

function layoutCluster(members: readonly StaggerPin[], fixedId: string | undefined, gap: number): Map<string, { x: number; y: number }> {
  const offsets = new Map<string, { x: number; y: number }>();
  if (members.length < 2) {
    if (members[0]) offsets.set(members[0].id, { x: 0, y: 0 });
    return offsets;
  }
  const frame = axisFrame(members);
  return frame.linear ? lineLayout(members, fixedId, gap) : ringLayout(members, fixedId, gap);
}

function readOptions(gapOrOptions: number | StaggerOptions | undefined): { gap: number; fixedId?: string } {
  if (typeof gapOrOptions === "number") return { gap: gapOrOptions };
  return { gap: gapOrOptions?.gap ?? PIN_STAGGER_GAP, fixedId: gapOrOptions?.fixedId };
}

/**
 * Pixel offsets that separate overlapping hit boxes.
 * Input pins and their coordinates are not modified.
 * Work is a grid bucket over visible pins, then one layout per overlap group.
 */
export function staggerOverlappingPins(
  pins: readonly StaggerPin[],
  gapOrOptions: number | StaggerOptions = PIN_STAGGER_GAP,
): StaggerOffset[] {
  const { gap, fixedId } = readOptions(gapOrOptions);
  const usable: number[] = [];
  for (let index = 0; index < pins.length; index++) if (finitePin(pins[index])) usable.push(index);

  const parent = usable.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) {
      parent[cursor] = parent[parent[cursor]];
      cursor = parent[cursor];
    }
    return cursor;
  };
  const unite = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };

  const buckets = new Map<string, number[]>();
  const touched: Array<Array<[number, number]>> = [];
  usable.forEach((pinIndex, local) => {
    const cells = cellsFor(pins[pinIndex]);
    touched[local] = cells;
    for (const [cx, cy] of cells) {
      const key = `${cx}:${cy}`;
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, bucket = []);
      bucket.push(local);
    }
  });

  for (let local = 0; local < usable.length; local++) {
    const seen = new Set<number>();
    for (const [cx, cy] of touched[local]) {
      for (const other of buckets.get(`${cx}:${cy}`) ?? []) {
        if (other <= local || seen.has(other)) continue;
        seen.add(other);
        if (rectsOverlap(pins[usable[local]], pins[usable[other]])) unite(local, other);
      }
    }
  }

  const groups = new Map<number, StaggerPin[]>();
  for (let local = 0; local < usable.length; local++) {
    const root = find(local);
    let group = groups.get(root);
    if (!group) groups.set(root, group = []);
    group.push(pins[usable[local]]);
  }

  const byId = new Map<string, { x: number; y: number }>();
  for (const group of groups.values()) {
    for (const [id, offset] of layoutCluster(group, fixedId, gap)) byId.set(id, offset);
  }

  return pins.map((pin) => {
    const offset = byId.get(pin.id) ?? { x: 0, y: 0 };
    return { id: pin.id, x: offset.x, y: offset.y };
  });
}

/** Leaflet's Web Mercator pixel math, so tests can use real meter spacing. */
export function webMercatorPixels(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const clamped = Math.max(-85.0511287798, Math.min(85.0511287798, lat));
  const sin = Math.sin((clamped * Math.PI) / 180);
  const scale = 256 * 2 ** zoom;
  return {
    x: ((lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

/** Latitude reached by walking due north. Longitude stays the same. */
export function latitudeNorth(lat: number, meters: number): number {
  return lat + (meters / 6378137) * (180 / Math.PI);
}
