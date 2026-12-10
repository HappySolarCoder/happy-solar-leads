/**
 * Screen-space fan for pins whose hit boxes overlap.
 * Offsets are render-only. Callers must keep the stored latitude and longitude
 * and must not write the shifted point back to a lead or to Firestore.
 *
 * Overlap is the hit rectangle, which is the tappable icon. A north-south row
 * fans east-west, perpendicular to the row. Placement order is the lead id, so
 * the same houses always land in the same slots.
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

/** Clearance between fanned hit boxes so their edges do not share a tap. */
export const PIN_STAGGER_GAP = 2;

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

/** Unit vector perpendicular to the row. Identical points fan east. */
function perpendicular(members: readonly StaggerPin[]): { ux: number; uy: number } {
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
  if (xx + yy < 1e-4) return { ux: 1, uy: 0 };
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  let ux = -Math.sin(angle);
  let uy = Math.cos(angle);
  if (Math.abs(ux) < AXIS_EPSILON) ux = 0;
  if (Math.abs(uy) < AXIS_EPSILON) uy = 0;
  const length = Math.hypot(ux, uy);
  if (length < AXIS_EPSILON) return { ux: 1, uy: 0 };
  ux /= length;
  uy /= length;
  if (ux < 0 || (ux === 0 && uy < 0)) {
    ux = -ux;
    uy = -uy;
  }
  return { ux: ux || 0, uy: uy || 0 };
}

function overlapSide(u: number, bound: number, lessThan: boolean): [number, number] | null {
  if (Math.abs(u) < AXIS_EPSILON) {
    const holds = lessThan ? 0 < bound : 0 > bound;
    return holds ? [-Infinity, Infinity] : null;
  }
  const at = bound / u;
  if (lessThan) return u > 0 ? [-Infinity, at] : [at, Infinity];
  return u > 0 ? [at, Infinity] : [-Infinity, at];
}

function clip(current: [number, number], next: [number, number]): [number, number] | null {
  const lo = Math.max(current[0], next[0]);
  const hi = Math.min(current[1], next[1]);
  return lo < hi ? [lo, hi] : null;
}

/** Scalar offsets along `perp` where `pin` would still touch `other`. */
function forbiddenSpan(
  pin: StaggerPin,
  other: StaggerPin,
  otherDistance: number,
  ux: number,
  uy: number,
  gap: number,
): [number, number] | null {
  const ax0 = pin.x - pin.anchorX;
  const ay0 = pin.y - pin.anchorY;
  const oLeft = other.x + otherDistance * ux - other.anchorX - gap;
  const oRight = other.x + otherDistance * ux - other.anchorX + other.width + gap;
  const oTop = other.y + otherDistance * uy - other.anchorY - gap;
  const oBottom = other.y + otherDistance * uy - other.anchorY + other.height + gap;
  const sides = [
    overlapSide(ux, oRight - ax0, true),
    overlapSide(ux, oLeft - ax0 - pin.width, false),
    overlapSide(uy, oBottom - ay0, true),
    overlapSide(uy, oTop - ay0 - pin.height, false),
  ];
  let span: [number, number] | null = [-Infinity, Infinity];
  for (const side of sides) {
    if (!side || !span) return null;
    span = clip(span, side);
  }
  return span;
}

function mergeSpans(spans: Array<[number, number]>): Array<[number, number]> {
  const sorted = spans.filter(([lo, hi]) => lo < hi).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [lo, hi] of sorted) {
    const last = merged[merged.length - 1];
    if (!last || lo > last[1]) merged.push([lo, hi]);
    else last[1] = Math.max(last[1], hi);
  }
  return merged;
}

function closestClear(spans: Array<[number, number]>): number {
  for (const [lo, hi] of spans) {
    if (!(lo < 0 && 0 < hi)) continue;
    if (!Number.isFinite(lo) && !Number.isFinite(hi)) return 0;
    if (!Number.isFinite(lo)) return hi;
    if (!Number.isFinite(hi)) return lo;
    const absLo = Math.abs(lo);
    const absHi = Math.abs(hi);
    if (absHi < absLo - 1e-9) return hi;
    if (absLo < absHi - 1e-9) return lo;
    return hi >= 0 ? hi : lo;
  }
  return 0;
}

function placedRect(pin: StaggerPin, distance: number, ux: number, uy: number): Rect {
  return pinRect(pin, distance * ux, distance * uy);
}

function hitsPlaced(
  pin: StaggerPin,
  distance: number,
  placed: ReadonlyArray<{ pin: StaggerPin; distance: number }>,
  ux: number,
  uy: number,
  gap: number,
): boolean {
  const rect = placedRect(pin, distance, ux, uy);
  return placed.some((other) => pinGap(rect, placedRect(other.pin, other.distance, ux, uy)) < gap);
}

function clearDistance(
  pin: StaggerPin,
  placed: ReadonlyArray<{ pin: StaggerPin; distance: number }>,
  ux: number,
  uy: number,
  gap: number,
): number {
  const spans: Array<[number, number]> = [];
  for (const other of placed) {
    const span = forbiddenSpan(pin, other.pin, other.distance, ux, uy, gap);
    if (span) spans.push(span);
  }
  let distance = closestClear(mergeSpans(spans));
  if (!Number.isFinite(distance)) distance = 0;
  const step = distance >= 0 ? 0.25 : -0.25;
  for (let attempt = 0; attempt < 8 && hitsPlaced(pin, distance, placed, ux, uy, gap); attempt++) {
    distance += step;
  }
  return distance;
}

function fanCluster(members: readonly StaggerPin[], gap: number): Map<string, { x: number; y: number }> {
  const offsets = new Map<string, { x: number; y: number }>();
  if (members.length < 2) {
    if (members[0]) offsets.set(members[0].id, { x: 0, y: 0 });
    return offsets;
  }
  const { ux, uy } = perpendicular(members);
  const placed: Array<{ pin: StaggerPin; distance: number }> = [];
  const sorted = members.slice().sort((a, b) => compareId(a.id, b.id));
  for (const pin of sorted) {
    const distance = clearDistance(pin, placed, ux, uy, gap);
    placed.push({ pin, distance });
    offsets.set(pin.id, { x: cleanPixel(distance * ux), y: cleanPixel(distance * uy) });
  }
  return offsets;
}

/**
 * Pixel offsets that separate overlapping hit boxes.
 * Input pins and their coordinates are not modified.
 * Work is a grid bucket over visible pins, then a fan inside each overlap group.
 */
export function staggerOverlappingPins(pins: readonly StaggerPin[], gap = PIN_STAGGER_GAP): StaggerOffset[] {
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
    for (const [id, offset] of fanCluster(group, gap)) byId.set(id, offset);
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
