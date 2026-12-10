/**
 * B-02: freehand territory drawing on pointer events, so a finger, a pen and a mouse all draw.
 * The old code listened to Leaflet mousedown/mousemove/mouseup, which touch browsers never fire while a finger drags.
 * DOM-agnostic on purpose: the element only needs addEventListener/removeEventListener and optional pointer capture.
 */
export interface PointerLike {
  pointerId: number;
  pointerType?: string;
  button?: number;
  clientX: number;
  clientY: number;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}
export interface DrawElement {
  addEventListener(type: string, fn: (e: never) => void, opts?: unknown): void;
  removeEventListener(type: string, fn: (e: never) => void, opts?: unknown): void;
  setPointerCapture?: (id: number) => void;
  releasePointerCapture?: (id: number) => void;
  style?: { touchAction?: string; cursor?: string };
}
export interface FreehandOptions<P> {
  element: DrawElement;
  /** Screen point -> map point. */
  toPoint: (e: PointerLike) => P;
  /** Metres between two map points; new points closer than minMeters are skipped. */
  distance: (a: P, b: P) => number;
  minMeters?: number;
  onUpdate: (points: P[]) => void;
  /** Called once with the finished stroke (3+ points) or onTooSmall when the stroke was a tap. */
  onFinish: (points: P[]) => void;
  onTooSmall?: () => void;
}

export function attachFreehandDraw<P>(opts: FreehandOptions<P>): () => void {
  const { element, toPoint, distance, minMeters = 10 } = opts;
  let pointerId: number | null = null;
  let points: P[] = [];
  const prevTouchAction = element.style?.touchAction;

  // Without this the browser claims the finger for scrolling and sends pointercancel after a few pixels.
  if (element.style) element.style.touchAction = 'none';

  const down = (e: PointerLike) => {
    if (pointerId !== null) return;
    if (e.pointerType === 'mouse' && e.button !== undefined && e.button !== 0) return;
    pointerId = e.pointerId;
    points = [toPoint(e)];
    try { element.setPointerCapture?.(e.pointerId); } catch { /* synthetic events have no active pointer */ }
    e.preventDefault?.();
    e.stopPropagation?.();
  };
  const move = (e: PointerLike) => {
    if (pointerId === null || e.pointerId !== pointerId) return;
    e.preventDefault?.();
    const next = toPoint(e);
    if (distance(points[points.length - 1], next) <= minMeters) return;
    points.push(next);
    opts.onUpdate(points.slice());
  };
  const end = (e: PointerLike, cancelled: boolean) => {
    if (pointerId === null || e.pointerId !== pointerId) return;
    try { element.releasePointerCapture?.(e.pointerId); } catch { /* already released */ }
    const stroke = points;
    pointerId = null;
    points = [];
    e.preventDefault?.();
    if (cancelled) { opts.onTooSmall?.(); return; }
    if (stroke.length < 3) opts.onTooSmall?.();
    else opts.onFinish(stroke);
  };
  const up = (e: PointerLike) => end(e, false);
  const cancel = (e: PointerLike) => end(e, true);

  element.addEventListener('pointerdown', down);
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', up);
  element.addEventListener('pointercancel', cancel);
  return () => {
    element.removeEventListener('pointerdown', down);
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', up);
    element.removeEventListener('pointercancel', cancel);
    if (element.style) element.style.touchAction = prevTouchAction ?? '';
  };
}
