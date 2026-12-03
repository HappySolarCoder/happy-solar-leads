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

/**
 * Hide a name when the outline is too small on screen, or the name would cover
 * a draft handle or another control. The label itself never receives taps.
 */
export function hideOutlineLabel(input: {
  box: PixelBox;
  name: string;
  handles: { x: number; y: number }[];
  obstacles?: PixelBox[];
  handleRadius?: number;
  minSide?: number;
}): boolean {
  const width = input.box.right - input.box.left;
  const height = input.box.bottom - input.box.top;
  if (width < (input.minSide ?? 48) || height < (input.minSide ?? 48)) return true;
  const cx = (input.box.left + input.box.right) / 2;
  const cy = (input.box.top + input.box.bottom) / 2;
  const half = (input.name.length * 7 + 12) / 2;
  const label: PixelBox = { left: cx - half, right: cx + half, top: cy - 11, bottom: cy + 11 };
  const radius = input.handleRadius ?? 22;
  for (const handle of input.handles) {
    if (hits(label, { left: handle.x - radius, top: handle.y - radius, right: handle.x + radius, bottom: handle.y + radius })) return true;
  }
  return (input.obstacles || []).some((box) => hits(label, box));
}
