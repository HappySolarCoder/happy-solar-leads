import type { TerritoryPoint } from "@/app/types/territory";

export const CITY_ZOOM = 12;
export const NEARBY_MAX_ZOOM = 16;
export const NEARBY_KM = 3;
export const SLATE = "#587E98";
export const DRAFT_COLOR = "#F0BC18";

export function centroid(polygon: TerritoryPoint[]): TerritoryPoint {
  const lat = polygon.reduce((sum, point) => sum + point.lat, 0) / polygon.length;
  const lng = polygon.reduce((sum, point) => sum + point.lng, 0) / polygon.length;
  return { lat, lng };
}

export function distanceKm(a: TerritoryPoint, b: TerritoryPoint): number {
  const earth = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Outlines within about 3 km, at least the nearest 3 and at most 5. */
export function selectNearby<T extends { id: string; polygon: TerritoryPoint[] }>(
  origin: TerritoryPoint,
  outlines: T[],
  withinKm = NEARBY_KM,
): T[] {
  const ranked = outlines
    .filter((area) => area.polygon.length >= 3)
    .map((area) => ({ area, km: distanceKm(origin, centroid(area.polygon)) }))
    .sort((a, b) => a.km - b.km);
  const close = ranked.filter((item) => item.km <= withinKm);
  const picked = (close.length >= 3 ? close : ranked).slice(0, 5);
  return picked.map((item) => item.area);
}

export function nearbyFitPoints(input: {
  origin: TerritoryPoint;
  own?: TerritoryPoint[];
  outlines: { id: string; polygon: TerritoryPoint[] }[];
}): TerritoryPoint[] {
  const own = input.own && input.own.length >= 3
    ? input.own
    : [
        { lat: input.origin.lat + 0.004, lng: input.origin.lng - 0.004 },
        { lat: input.origin.lat + 0.004, lng: input.origin.lng + 0.004 },
        { lat: input.origin.lat - 0.004, lng: input.origin.lng + 0.004 },
        { lat: input.origin.lat - 0.004, lng: input.origin.lng - 0.004 },
      ];
  return [...own, ...selectNearby(input.origin, input.outlines).flatMap((area) => area.polygon)];
}

/**
 * Visible bottom chrome, in CSS pixels from the bottom of the viewport.
 * Use the tools bar and the sheet panel, not the motion wrapper: that wrapper
 * is taller than what covers the map.
 */
export function bottomChromePx(input: { viewportHeight: number; toolsTop: number | null; sheetTop: number | null }): number {
  const tops = [input.toolsTop, input.sheetTop].filter((value): value is number => value != null && Number.isFinite(value));
  if (!tops.length) return 0;
  return Math.max(0, Math.round(input.viewportHeight - Math.min(...tops)));
}

/**
 * Where the attribution sits. `bottom` is the Leaflet control offset from the
 * map's visible bottom. When the sheet leaves no gap under the header and the
 * map controls, the credit moves into the sheet instead of sliding under the header.
 */
export function attributionPlacement(input: {
  chromeTop: number;
  mapTop: number;
  mapBottom: number;
  viewportHeight: number;
  headerBottom: number;
  controlsBottom: number;
  height: number;
  gap?: number;
}): { inSheet: boolean; bottom: number } {
  const gap = input.gap ?? 8;
  const minTop = Math.max(input.headerBottom, input.mapTop, input.controlsBottom) + 4;
  const desiredTop = input.chromeTop - input.height - gap;
  if (desiredTop < minTop) return { inSheet: true, bottom: 0 };
  const visibleBottom = Math.min(input.mapBottom, input.viewportHeight);
  return { inSheet: false, bottom: Math.max(0, Math.round(visibleBottom - (desiredTop + input.height))) };
}

/**
 * Zoom for the nearby frame. A combined view that would drop below city level
 * is rejected: the frame stays on the rep's own area, wide enough to keep that
 * area fully on screen. `centerOn` is which bounds the padding-adjusted centre uses.
 */
export function frameNearbyZoom(input: {
  ownZoom: number;
  boundsZoom: number;
  cityZoom?: number;
  maxZoom?: number;
}): { zoom: number; centerOn: "own" | "combined" } {
  const city = input.cityZoom ?? CITY_ZOOM;
  const max = input.maxZoom ?? NEARBY_MAX_ZOOM;
  const floor = input.ownZoom < city ? input.ownZoom : city;
  const zoom = Math.min(max, Math.max(input.boundsZoom, floor));
  return { zoom, centerOn: input.boundsZoom + 0.05 >= zoom ? "combined" : "own" };
}

/** Leaflet adds (paddingBR - paddingTL) / 2 to the projected bounds centre. */
export function paddingCenterShift(paddingTopLeft: [number, number], paddingBottomRight: [number, number]): [number, number] {
  return [
    (paddingBottomRight[0] - paddingTopLeft[0]) / 2,
    (paddingBottomRight[1] - paddingTopLeft[1]) / 2,
  ];
}

/** Arrive once. A manual pan or an in-progress trace blocks it. Show nearby does not. */
export function shouldFitNearby(input: {
  reason: "arrive" | "button";
  tracing: boolean;
  userMoved: boolean;
  alreadyFit: boolean;
}): boolean {
  if (input.tracing) return false;
  if (input.reason === "button") return true;
  if (input.userMoved || input.alreadyFit) return false;
  return true;
}

function channel(hex: string): [number, number, number] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** A rep color close to the gold draft outline becomes slate so the two stay distinct. */
export function outlineColor(color: string, draft = DRAFT_COLOR): string {
  const paint = channel(color);
  const gold = channel(draft);
  if (!paint || !gold) return color || SLATE;
  const distance = Math.hypot(paint[0] - gold[0], paint[1] - gold[1], paint[2] - gold[2]);
  return distance < 80 ? SLATE : color;
}

export type PixelBox = { left: number; top: number; right: number; bottom: number };

function hits(a: PixelBox, b: PixelBox) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export const LABEL_MAX_WIDTH = 140;
const LABEL_HEIGHT = 34;
const LABEL_GAP = 4;
const SMALL_SIDE = 48;

export function outlineLabelSize(name: string): { width: number; height: number } {
  return { width: Math.min(LABEL_MAX_WIDTH, Math.max(28, name.length * 7 + 12)), height: LABEL_HEIGHT };
}

/** Top padding from 188. Extra clearance is a same-zoom shift, not a larger pad. */
export const FIT_TOP_188 = 88;

/** Pixels to move the frame down so the own area clears the hint. Zero when it already does. */
export function hintClearanceShift(ownTop: number, hintBottom: number | null): number {
  if (hintBottom == null || !Number.isFinite(hintBottom) || hintBottom <= 0) return 0;
  const limit = hintBottom + 8;
  return ownTop < limit ? limit - ownTop : 0;
}

function inside(box: PixelBox, view: PixelBox) {
  return box.left >= view.left - 0.5 && box.top >= view.top - 0.5 && box.right <= view.right + 0.5 && box.bottom <= view.bottom + 0.5;
}

function shiftInside(box: PixelBox, view: PixelBox): PixelBox | null {
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  if (width > view.right - view.left + 0.5 || height > view.bottom - view.top + 0.5) return null;
  let left = box.left;
  let top = box.top;
  if (left < view.left) left = view.left;
  if (top < view.top) top = view.top;
  if (left + width > view.right) left = view.right - width;
  if (top + height > view.bottom) top = view.bottom - height;
  const placed = { left, top, right: left + width, bottom: top + height };
  return inside(placed, view) ? placed : null;
}

export type PlacedLabel = { id: string; hidden: boolean; box: PixelBox | null };

/** The part of an outline that is actually on the map above the chrome. Null when it is under 20px. */
export function visibleOutline(box: PixelBox, view: PixelBox, min = 20): PixelBox | null {
  const left = Math.max(box.left, view.left);
  const top = Math.max(box.top, view.top);
  const right = Math.min(box.right, view.right);
  const bottom = Math.min(box.bottom, view.bottom);
  if (right - left < min || bottom - top < min) return null;
  return { left, top, right, bottom };
}

/** Offset from the polygon centroid (not the bounds centre) to the planned label centre. */
export function labelOffset(box: PixelBox, anchor: { x: number; y: number }): [number, number] {
  return [(box.left + box.right) / 2 - anchor.x, (box.top + box.bottom) / 2 - anchor.y];
}

/** The map section holds Show nearby; the map wrap does not. */
export function labelObstacleRoot(container: Element): Element {
  return container.closest(".rt-map-section") ?? container.parentElement ?? container;
}

/**
 * Names stay visible on small outlines by sitting just outside them.
 * A label is hidden only when every side collides with a handle, a control, or a label already placed.
 */
export function placeOutlineLabels(input: {
  outlines: { id: string; name: string; box: PixelBox; width?: number; height?: number }[];
  handles: { x: number; y: number }[];
  obstacles?: PixelBox[];
  /** Own areas and the draft. They block outside labels, not a name centered in a large outline. */
  shapes?: PixelBox[];
  viewport: PixelBox;
  origin?: { x: number; y: number };
  handleRadius?: number;
}): PlacedLabel[] {
  const radius = input.handleRadius ?? 22;
  const obstacles = input.obstacles ?? [];
  const origin = input.origin ?? { x: (input.viewport.left + input.viewport.right) / 2, y: (input.viewport.top + input.viewport.bottom) / 2 };
  const ordered = [...input.outlines].sort((a, b) => {
    const acx = (a.box.left + a.box.right) / 2;
    const acy = (a.box.top + a.box.bottom) / 2;
    const bcx = (b.box.left + b.box.right) / 2;
    const bcy = (b.box.top + b.box.bottom) / 2;
    const distance = Math.hypot(acx - origin.x, acy - origin.y) - Math.hypot(bcx - origin.x, bcy - origin.y);
    if (distance !== 0) return distance;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const taken: PixelBox[] = [];
  const chosen = new Map<string, PlacedLabel>();
  const blocks = (box: PixelBox, small: boolean, others: PixelBox[]) => {
    for (const handle of input.handles) {
      if (hits(box, { left: handle.x - radius, top: handle.y - radius, right: handle.x + radius, bottom: handle.y + radius })) return true;
    }
    if (obstacles.some((obstacle) => hits(box, obstacle)) || taken.some((label) => hits(box, label))) return true;
    if (!small) return false;
    return others.some((other) => hits(box, other)) || (input.shapes ?? []).some((shape) => hits(box, shape));
  };
  for (const outline of ordered) {
    const visible = visibleOutline(outline.box, input.viewport);
    if (!visible) {
      chosen.set(outline.id, { id: outline.id, hidden: true, box: null });
      continue;
    }
    const guessed = outlineLabelSize(outline.name);
    const size = {
      width: Math.min(LABEL_MAX_WIDTH, outline.width && outline.width > 0 ? outline.width : guessed.width),
      height: outline.height && outline.height > 0 ? outline.height : guessed.height,
    };
    const width = outline.box.right - outline.box.left;
    const height = outline.box.bottom - outline.box.top;
    const small = width < SMALL_SIDE || height < SMALL_SIDE;
    const cx = (outline.box.left + outline.box.right) / 2;
    const cy = (outline.box.top + outline.box.bottom) / 2;
    const others = input.outlines.filter((item) => item.id !== outline.id).map((item) => item.box);
    const sides: PixelBox[] = small
      ? [
          { left: cx - size.width / 2, right: cx + size.width / 2, top: outline.box.top - LABEL_GAP - size.height, bottom: outline.box.top - LABEL_GAP },
          { left: cx - size.width / 2, right: cx + size.width / 2, top: outline.box.bottom + LABEL_GAP, bottom: outline.box.bottom + LABEL_GAP + size.height },
          { left: outline.box.right + LABEL_GAP, right: outline.box.right + LABEL_GAP + size.width, top: cy - size.height / 2, bottom: cy + size.height / 2 },
          { left: outline.box.left - LABEL_GAP - size.width, right: outline.box.left - LABEL_GAP, top: cy - size.height / 2, bottom: cy + size.height / 2 },
        ]
      : [{ left: cx - size.width / 2, right: cx + size.width / 2, top: cy - size.height / 2, bottom: cy + size.height / 2 }];
    let box: PixelBox | null = null;
    for (const side of sides) {
      const next = shiftInside(side, input.viewport);
      if (!next || blocks(next, small, others)) continue;
      if (!small && !hits(next, visible)) continue;
      box = next;
      break;
    }
    if (box) taken.push(box);
    chosen.set(outline.id, { id: outline.id, hidden: !box, box });
  }
  return input.outlines.map((outline) => chosen.get(outline.id) ?? { id: outline.id, hidden: true, box: null });
}
