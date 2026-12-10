import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { attachFreehandDraw, type PointerLike } from '../../app/utils/freehandDraw';

class El extends EventTarget {
  style: { touchAction?: string } = { touchAction: 'auto' };
  captured: number[] = [];
  setPointerCapture(id: number) { this.captured.push(id); }
  releasePointerCapture() {}
  fire(type: string, e: Partial<PointerLike>) { const ev = Object.assign(new Event(type, { cancelable: true }), { pointerType: 'touch', pointerId: 1, button: 0, ...e }); this.dispatchEvent(ev); return ev; }
  addEventListener(t: string, f: any) { super.addEventListener(t, f); }
}
const setup = () => {
  const el = new El(); const seen = { finish: [] as any[][], small: 0, updates: 0 };
  const off = attachFreehandDraw<{ x: number; y: number }>({
    element: el as any, toPoint: (e) => ({ x: e.clientX, y: e.clientY }), distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y), minMeters: 10,
    onUpdate: () => { seen.updates++; }, onFinish: (p) => seen.finish.push(p), onTooSmall: () => { seen.small++; },
  });
  return { el, seen, off };
};

describe('B-02 freehand draw on pointer events', () => {
  it('a touch stroke (pointerType touch, no mouse events at all) draws and finishes', () => {
    const { el, seen } = setup();
    assert.equal(el.style.touchAction, 'none', 'the browser must not claim the finger for scrolling');
    el.fire('pointerdown', { clientX: 0, clientY: 0 });
    for (const [x, y] of [[50, 0], [50, 50], [0, 50]]) el.fire('pointermove', { clientX: x, clientY: y });
    el.fire('pointerup', { clientX: 0, clientY: 50 });
    assert.equal(seen.finish.length, 1); assert.equal(seen.finish[0].length, 4); assert.deepEqual(el.captured, [1]);
  });
  it('a tap or a stroke with too few points says "too small" instead of finishing', () => {
    const { el, seen } = setup();
    el.fire('pointerdown', { clientX: 0, clientY: 0 }); el.fire('pointerup', { clientX: 0, clientY: 0 });
    el.fire('pointerdown', { clientX: 0, clientY: 0 }); el.fire('pointermove', { clientX: 40, clientY: 0 }); el.fire('pointerup', { clientX: 40, clientY: 0 });
    assert.equal(seen.small, 2); assert.equal(seen.finish.length, 0);
  });
  it('a second finger and other pointers are ignored; pointercancel discards the stroke', () => {
    const { el, seen } = setup();
    el.fire('pointerdown', { pointerId: 1, clientX: 0, clientY: 0 });
    el.fire('pointerdown', { pointerId: 2, clientX: 99, clientY: 99 });
    el.fire('pointermove', { pointerId: 2, clientX: 200, clientY: 200 });
    assert.equal(seen.updates, 0);
    el.fire('pointercancel', { pointerId: 1 });
    assert.equal(seen.finish.length, 0);
    el.fire('pointerdown', { pointerId: 3, clientX: 0, clientY: 0 }); // can draw again
    el.fire('pointermove', { pointerId: 3, clientX: 30, clientY: 0 });
    assert.equal(seen.updates, 1);
  });
  it('a right mouse button does not start a stroke; cleanup restores touch-action and removes listeners', () => {
    const { el, seen, off } = setup();
    el.fire('pointerdown', { pointerType: 'mouse', button: 2, clientX: 0, clientY: 0 });
    el.fire('pointermove', { pointerType: 'mouse', clientX: 50, clientY: 0 });
    assert.equal(seen.updates, 0);
    off();
    assert.equal(el.style.touchAction, 'auto');
    el.fire('pointerdown', { clientX: 0, clientY: 0 }); el.fire('pointermove', { clientX: 50, clientY: 0 });
    assert.equal(seen.updates, 0);
  });
  it('LeadMap uses it: no mouse-only territory handlers, no alert(), no global map.off("click")', () => {
    const src = readFileSync(new URL('../../app/components/LeadMap.tsx', import.meta.url), 'utf8');
    assert.match(src, /attachFreehandDraw/);
    assert.doesNotMatch(src, /handleMouseDown|handleMouseUp/);
    assert.doesNotMatch(src, /alert\('Draw a larger area/);
    assert.doesNotMatch(src, /map\.off\('click'\)/);
  });
});
