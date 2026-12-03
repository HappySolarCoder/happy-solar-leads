import type { TerritoryPoint } from "@/app/types/territory";
export type DrawingTool = "rectangle" | "corners" | "freehand";

/** How far to slide vertex points so every handle sits inside the visible map. Positive is down/right. */
export function clearHandleShift(
  spots: { x: number; y: number }[],
  view: { top: number; bottom: number; left: number; right: number },
  handle = 22,
): { x: number; y: number } {
  if (!spots.length || view.bottom <= view.top || view.right <= view.left) return { x: 0, y: 0 };
  const minX = Math.min(...spots.map((spot) => spot.x));
  const maxX = Math.max(...spots.map((spot) => spot.x));
  const minY = Math.min(...spots.map((spot) => spot.y));
  const maxY = Math.max(...spots.map((spot) => spot.y));
  const wide = maxX - minX + handle * 2;
  const tall = maxY - minY + handle * 2;
  if (wide <= view.right - view.left && tall <= view.bottom - view.top) {
    let x = 0;
    let y = 0;
    if (minY - handle < view.top) y = view.top + handle - minY;
    if (maxY + handle + y > view.bottom) y = view.bottom - handle - maxY;
    if (minX - handle < view.left) x = view.left + handle - minX;
    if (maxX + handle + x > view.right) x = view.right - handle - maxX;
    return { x, y };
  }
  return {
    x: (view.left + view.right) / 2 - (minX + maxX) / 2,
    y: (view.top + view.bottom) / 2 - (minY + maxY) / 2,
  };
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
