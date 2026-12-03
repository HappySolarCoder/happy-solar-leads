import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BOUNDARY_MOVED_NOTICE_METERS, boundaryForSaveDetailed, boundaryMovedNotice, maxBoundaryDeviationMeters } from '../app/utils/territoryApi';

const M = 1 / 111320; // degrees of latitude per meter
const lat0 = 33.45;
const kx = 1 / (111320 * Math.cos((lat0 * Math.PI) / 180));
const pt = (xm: number, ym: number) => ({ lat: lat0 + ym * M, lng: -112 + xm * kx });

/** A circle of radius r meters traced with n freehand samples. */
const circle = (r: number, n: number, jitter = 0) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2;
  const rr = r + (jitter ? Math.sin(i * 12.9898) * jitter : 0);
  const p = pt(Math.cos(a) * rr, Math.sin(a) * rr);
  return [p.lat, p.lng] as [number, number];
});

describe('simplification notice', () => {
  it('measures deviation to the outline edges in meters', () => {
    const square = [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)];
    assert.ok(maxBoundaryDeviationMeters([pt(50, 0)], square) < 0.01, 'on an edge');
    assert.ok(Math.abs(maxBoundaryDeviationMeters([pt(50, 40)], square) - 40) < 0.5, 'inside, 40 m from the nearest edge');
    assert.ok(Math.abs(maxBoundaryDeviationMeters([pt(130, 50)], square) - 30) < 0.5, 'outside by 30 m');
  });

  it('no notice for a trace that already fits (nothing was simplified)', () => {
    const r = boundaryForSaveDetailed(circle(300, 60));
    assert.equal(r.movedMeters, 0); assert.equal(r.notice, null);
  });

  it('a dense trace of a big area that simplifies a little is quiet below the threshold', () => {
    const r = boundaryForSaveDetailed(circle(400, 600));
    assert.ok(r.savedCorners < r.tracedCorners);
    assert.ok(r.movedMeters < BOUNDARY_MOVED_NOTICE_METERS, `moved ${r.movedMeters}`);
    assert.equal(r.notice, null);
  });

  it('a jittery dense hand-drawn trace that must be cut hard shows a notice with the real distance', () => {
    const r = boundaryForSaveDetailed(circle(1500, 2000, 60));
    assert.ok(r.savedCorners <= 80);
    assert.ok(r.movedMeters >= BOUNDARY_MOVED_NOTICE_METERS, `moved ${r.movedMeters}`);
    assert.ok(r.movedMeters < 300, `stays within the ~250 m class: ${r.movedMeters}`);
    assert.match(r.notice!, /smoothed your outline/);
    assert.match(r.notice!, new RegExp(`${r.tracedCorners} points down to ${r.savedCorners}`));
  });

  it('threshold edges', () => {
    assert.equal(boundaryMovedNotice(BOUNDARY_MOVED_NOTICE_METERS - 0.1, 500, 70), null);
    assert.ok(boundaryMovedNotice(BOUNDARY_MOVED_NOTICE_METERS, 500, 70));
    assert.match(boundaryMovedNotice(BOUNDARY_MOVED_NOTICE_METERS, 500, 70)!, /Cancel and redraw/);
    assert.doesNotMatch(boundaryMovedNotice(BOUNDARY_MOVED_NOTICE_METERS, 500, 70)!, /Undo and redraw/);
    assert.equal(boundaryMovedNotice(500, 70, 70), null, 'nothing dropped, nothing to explain');
  });
});

describe('simplification keeps as many corners as fit', () => {
  it('a regular 120-lobe wiggle is cut to the 80-corner limit with the smallest tolerance, not collapsed to a few corners', () => {
    const star = Array.from({ length: 1200 }, (_, i) => {
      const a = (i / 1200) * Math.PI * 2;
      const p = pt(Math.cos(a) * (600 + 40 * Math.sin(a * 60)), Math.sin(a) * (600 + 40 * Math.sin(a * 60)));
      return [p.lat, p.lng] as [number, number];
    });
    const r = boundaryForSaveDetailed(star);
    assert.ok(r.savedCorners <= 80);
    assert.ok(r.savedCorners >= 40, `kept ${r.savedCorners} corners`);
    assert.ok(r.movedMeters < 120, `moved ${r.movedMeters}`);
  });
});
