import type { TerritoryPoint } from "@/app/types/territory";
export type DrawingTool = "rectangle" | "corners" | "freehand";

/** A box in map-container pixels. */
export type ClearanceBox = { left: number; top: number; right: number; bottom: number };
export type ClearanceResult =
  | { kind: "none" }
  /** Slide the shape by x/y pixels (positive is down/right). The map pans by the opposite. */
  | { kind: "pan"; x: number; y: number }
  /** The shape cannot fit at this zoom. Fit its bounds with this padding (zoom out only). */
  | { kind: "fit"; paddingTopLeft: [number, number]; paddingBottomRight: [number, number] };

/**
 * One place that decides how far a closed boundary moves so every vertex handle
 * (a circle of radius `handle`) has its edge at least `margin` px inside the
 * visible map and is not covered by an on-map control.
 *
 * `visible` is the raw visible map box (container top/left/right and the top of
 * the open sheet or drawing tools). It must not have the handle subtracted;
 * this is the only place that adds it.
 * `obstacles` are controls and pills drawn over the map. One in the upper half
 * only pushes the top limit down for vertices whose handle overlaps it in x; one
 * in the lower half only pulls the bottom limit up for those vertices.
 * x and y are clamped independently. If either axis cannot fit, a fit request
 * with padding derived from the same limits comes back instead.
 */
export function handleClearance(input: {
  spots: ScreenPoint[];
  size: { width: number; height: number };
  visible: ClearanceBox;
  obstacles?: ClearanceBox[];
  handle?: number;
  margin?: number;
}): ClearanceResult {
  const { spots, size, visible } = input;
  const handle = input.handle ?? 22;
  const margin = input.margin ?? 16;
  const reach = handle + margin;
  if (!spots.length || visible.bottom <= visible.top || visible.right <= visible.left) return { kind: "none" };
  const middle = (visible.top + visible.bottom) / 2;
  const blocks = (input.obstacles || []).filter(
    (box) =>
      box.right > box.left &&
      box.bottom > box.top &&
      box.right > visible.left &&
      box.left < visible.right &&
      box.bottom > visible.top &&
      box.top < visible.bottom,
  );
  const above = blocks.filter((box) => (box.top + box.bottom) / 2 < middle);
  const below = blocks.filter((box) => (box.top + box.bottom) / 2 >= middle);
  const topLimit = Math.max(visible.top, ...above.map((box) => box.bottom));
  const bottomLimit = Math.min(visible.bottom, ...below.map((box) => box.top));
  const fit = (): ClearanceResult => ({
    kind: "fit",
    paddingTopLeft: [Math.ceil(visible.left + reach), Math.ceil(topLimit + reach)],
    paddingBottomRight: [Math.ceil(size.width - visible.right + reach), Math.ceil(size.height - bottomLimit + reach)],
  });
  const clamp = (low: number, high: number) => (low > 0 ? Math.ceil(low) : high < 0 ? Math.floor(high) : 0);

  const xs = spots.map((spot) => spot.x);
  const xLow = visible.left + reach - Math.min(...xs);
  const xHigh = visible.right - reach - Math.max(...xs);
  if (xLow > xHigh) return fit();
  const x = clamp(xLow, xHigh);

  let yLow = -Infinity;
  let yHigh = Infinity;
  for (const spot of spots) {
    const left = spot.x + x - handle;
    const right = spot.x + x + handle;
    const hits = (box: ClearanceBox) => box.left < right && box.right > left;
    const top = Math.max(visible.top, ...above.filter(hits).map((box) => box.bottom));
    const bottom = Math.min(visible.bottom, ...below.filter(hits).map((box) => box.top));
    yLow = Math.max(yLow, top + reach - spot.y);
    yHigh = Math.min(yHigh, bottom - reach - spot.y);
  }
  if (yLow > yHigh) return fit();
  const y = clamp(yLow, yHigh);
  return x === 0 && y === 0 ? { kind: "none" } : { kind: "pan", x, y };
}
export function cornerCountLabel(count: number) {
  return `${count} ${count === 1 ? "corner" : "corners"}`;
}
export function drawingHint(tool: DrawingTool, count: number, pan: boolean) {
  if (tool === "freehand") {
    return pan ? "Drag or pinch to position the map" : "Trace the boundary • lift to finish";
  }
  if (tool === "rectangle") {
    if (count === 1) return "Tap the opposite corner";
    if (count === 4) return "4 corners • rectangle ready";
    return "Tap the first corner of your rectangle";
  }
  return `Tap each corner • ${cornerCountLabel(count)}`;
}
export function rectangleCorners(
  a: TerritoryPoint,
  b: TerritoryPoint
): TerritoryPoint[] {
  const north = Math.max(a.lat, b.lat),
    south = Math.min(a.lat, b.lat);
  const west = Math.min(a.lng, b.lng),
    east = Math.max(a.lng, b.lng);
  return [
    { lat: north, lng: west },
    { lat: north, lng: east },
    { lat: south, lng: east },
    { lat: south, lng: west },
  ];
}

export type ScreenPoint = { x: number; y: number };
const distance = (a: ScreenPoint,b: ScreenPoint) => Math.hypot(a.x-b.x,a.y-b.y);
/** Close a finger trace without requiring a perfect last point. Only tiny loops
 * are removed; a real crossed neighborhood is left for explicit corner repair. */
export function cleanFingerTrace(input: ScreenPoint[]): ScreenPoint[] {
  let points=input.filter((p,i)=>!i || distance(p,input[i-1])>=2).map(p=>({...p}));
  if(points.length<3)return points;
  // A finish close to the starting point means the ring is complete. Discard
  // that noisy tail rather than adding a crossing closing edge.
  const first=points[0];
  const returned=points.findIndex((p,i)=>i>=3 && distance(p,first)<=18 && points.slice(0,i).some(q=>distance(q,first)>36));
  if(returned>=3)points=points.slice(0,returned);
  for(let i=0;i<points.length-2;i++)for(let j=i+2;j<points.length;j++){
    if(distance(points[i],points[j])<=8 && points.slice(i,j+1).every(p=>distance(p,points[i])<=24)) {
      points.splice(i+1,j-i);j=i+1;
    }
  }
  return points;
}
