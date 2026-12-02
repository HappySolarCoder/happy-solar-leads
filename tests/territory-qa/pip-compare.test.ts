/**
 * Territory QA (Task A): point-in-polygon + polygon validation edge cases.
 * Compares the web helper (app/utils/territoryAssignment.ts findLeadTerritory, turf + bbox/100 m
 * fallback) against the server helper (app/utils/territoryManager.ts insideTerritory) used by
 * territory-management, field dispo gate, mobile-leads, effectiveOwner.
 *
 * Tests named BUG-Axx are EXPECTED TO FAIL on main@49db783: they are evidence for findings/A-logic.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findLeadTerritory } from '../../app/utils/territoryAssignment';
import {
  insideTerritory,
  polygonsOverlap,
  validateTerritoryPolygon,
} from '../../app/utils/territoryManager';
import { selectHistoricalTerritoryPins } from '../../app/utils/historicalTerritoryPins';
import type { Territory, TerritoryPoint } from '../../app/types/territory';
import type { Lead } from '../../app/types';

const P = (lat: number, lng: number): TerritoryPoint => ({ lat, lng });
const territory = (id: string, userId: string, polygon: TerritoryPoint[]): Territory => ({
  id, userId, userName: userId, userColor: '#000000', polygon, leadIds: [], createdAt: new Date(0), createdBy: 'admin',
});
const web = (lat: number, lng: number, polygon: TerritoryPoint[]) =>
  findLeadTerritory({ id: 'x', lat, lng } as Lead, [territory('t', 'u', polygon)]) !== null;
const server = (lat: number, lng: number, polygon: TerritoryPoint[]) => insideTerritory(lat, lng, polygon);

// Columbus-ish. 0.01 deg lat ~ 1.11 km.
const SQUARE = [P(40.0, -83.0), P(40.0, -82.99), P(40.01, -82.99), P(40.01, -83.0)];
// Concave "U": notch opens to the north between lng -82.996 and -82.994, down to lat 40.004.
const U = [
  P(40.0, -83.0), P(40.0, -82.99), P(40.01, -82.99), P(40.01, -82.994),
  P(40.004, -82.994), P(40.004, -82.996), P(40.01, -82.996), P(40.01, -83.0),
];
// Right triangle; its bbox includes the empty upper-left half.
const TRI = [P(40.0, -83.0), P(40.0, -82.99), P(40.01, -82.99)];
// Web draw (LeadMap.tsx L871) stores the ring CLOSED (first point repeated). The web fallback
// (territoryAssignment.ts L68) only walks edges i..i+1, so on an UNCLOSED ring it skips the last edge.
const TRI_CLOSED = [...TRI, TRI[0]];

describe('point-in-polygon: server insideTerritory vs web findLeadTerritory', () => {
  it('agree on plain inside / outside / vertex / edge points', () => {
    for (const [lat, lng] of [[40.005, -82.995], [40.02, -82.995], [40.0, -83.0], [40.0, -82.995], [40.005, -82.99]]) {
      assert.equal(web(lat, lng, SQUARE), server(lat, lng, SQUARE), `${lat},${lng}`);
    }
    assert.equal(server(40.0, -82.995, SQUARE), true, 'edge counts as inside on server');
  });

  it('agree deep inside the concave notch (>100 m from every edge)', () => {
    // Notch is 0.002 deg wide, so its centre is 0.001 deg from both walls: pick a wider U.
    const wide = [
      P(40.0, -83.0), P(40.0, -82.98), P(40.02, -82.98), P(40.02, -82.985),
      P(40.005, -82.985), P(40.005, -82.995), P(40.02, -82.995), P(40.02, -83.0),
    ];
    assert.equal(server(40.015, -82.99, wide), false);
    assert.equal(web(40.015, -82.99, wide), false);
  });

  it('BUG-A06: web helper puts a house that is OUTSIDE the polygon (in the concave notch, ~45 m from the wall) inside the territory', () => {
    const lat = 40.008, lng = -82.9955; // in the notch, 0.0005 deg lng (~43 m) from the west wall
    assert.equal(server(lat, lng, U), false, 'server: outside');
    assert.equal(web(lat, lng, U), server(lat, lng, U), 'web findLeadTerritory disagrees with server insideTerritory');
  });

  it('BUG-A06b: web helper claims a house ~60 m outside a triangle edge (inside its bbox)', () => {
    // Point just north-west of the hypotenuse, inside the bbox, outside the triangle.
    const lat = 40.0054, lng = -82.9952;
    assert.equal(server(lat, lng, TRI), false, 'server: outside');
    assert.equal(web(lat, lng, TRI), false, 'unclosed ring: closing edge skipped, no false positive');
    assert.equal(web(lat, lng, TRI_CLOSED), false,'web findLeadTerritory says inside (100 m boundary fallback)');
  });

  it('BUG-A06c: rep sees a neighbouring rep\'s Appointment/Sold pin across the street as a "historical territory pin"', () => {
    // Two adjacent triangles split along a diagonal street. viewer owns TRI (south-east half);
    // the lead is in the north-west half (other rep), ~45 m from the shared diagonal.
    const other = [P(40.0, -83.0), P(40.01, -82.99), P(40.01, -83.0)];
    const lead = { id: 'L1', lat: 40.0054, lng: -82.9952, status: 'appointment', assignedTo: 'otherRep' } as unknown as Lead;
    assert.equal(server(lead.lat!, lead.lng!, TRI), false, 'server: lead is outside viewer territory');
    assert.equal(server(lead.lat!, lead.lng!, other), true, 'server: lead is inside the other rep territory');
    const shown = selectHistoricalTerritoryPins([lead], 'viewer', [territory('T', 'viewer', TRI_CLOSED)]);
    assert.deepEqual(shown.map((l) => l.id), [], 'viewer is shown a pin from outside their territory');
  });

  it('bow-tie (legacy, self-intersecting) polygon: both use even-odd; server validation rejects new ones', () => {
    const bow = [P(40.0, -83.0), P(40.01, -82.99), P(40.0, -82.99), P(40.01, -83.0)];
    assert.throws(() => validateTerritoryPolygon(bow), /cross/);
    // Centre of the bow-tie (the crossing point) and a point in one lobe.
    assert.equal(server(40.005, -82.9975, bow), true);
  });

  it('closed ring (first point repeated, as web draw saves it) gives the same answers', () => {
    const closed = [...SQUARE, SQUARE[0]];
    for (const [lat, lng] of [[40.005, -82.995], [40.02, -82.995], [40.0, -82.995]]) {
      assert.equal(server(lat, lng, closed), server(lat, lng, SQUARE));
    }
  });

  it('non-numeric / NaN coordinates never match on the server', () => {
    assert.equal(server(NaN, -82.995, SQUARE), false);
    assert.equal(server('40.005' as unknown as number, -82.995, SQUARE), false);
  });

  it('2,197-vertex live polygon: 10k lookups stay fast on both helpers', () => {
    const n = 2197;
    const ring = Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return P(40 + 0.05 * Math.sin(a), -83 + 0.05 * Math.cos(a));
    });
    let t = performance.now();
    for (let i = 0; i < 10_000; i++) server(40 + (i % 100) * 0.001 - 0.05, -83 + 0.0005 * (i % 200) - 0.05, ring);
    const serverMs = performance.now() - t;
    t = performance.now();
    for (let i = 0; i < 2_000; i++) web(40 + (i % 100) * 0.001 - 0.05, -83 + 0.0005 * (i % 200) - 0.05, ring);
    const webMs = performance.now() - t;
    console.log(`[perf] server 10k lookups ${serverMs.toFixed(0)} ms; web 2k lookups ${webMs.toFixed(0)} ms`);
    assert.ok(serverMs < 5000);
  });
});

describe('validateTerritoryPolygon (server + native client share it)', () => {
  it('rejects <3 points, NaN, out-of-range lat/lng, duplicates, zero area, self-intersection', () => {
    assert.throws(() => validateTerritoryPolygon([P(40, -83), P(40.01, -83)]), /3 and 80/);
    assert.throws(() => validateTerritoryPolygon([P(NaN, -83), P(40, -82), P(41, -82)]), /invalid/);
    assert.throws(() => validateTerritoryPolygon([P(86, -83), P(40, -82), P(41, -82)]), /invalid/);
    assert.throws(() => validateTerritoryPolygon([P(40, -181), P(40, -82), P(41, -82)]), /invalid/);
    assert.throws(() => validateTerritoryPolygon([P(40, -83), P(40, -83), P(40.01, -82.99), P(40, -82.99)]), /different corners/);
    assert.throws(() => validateTerritoryPolygon([P(40, -83), P(40.005, -82.995), P(40.01, -82.99)]), /larger area|cross/);
    assert.throws(() => validateTerritoryPolygon(Array.from({ length: 81 }, (_, i) => P(40 + Math.sin(i), -83 + Math.cos(i)))), /3 and 80/);
  });

  it('accepts a closed ring and strips the closing point', () => {
    assert.equal(validateTerritoryPolygon([...SQUARE, SQUARE[0]]).length, 4);
  });

  it('antimeridian: a polygon crossing lng 180 is accepted and treated as a planet-wide band (informational)', () => {
    const poly = [P(10, 179.9), P(10, -179.9), P(10.1, -179.9), P(10.1, 179.9)];
    // Validation passes (lines do not cross in planar lng space) ...
    validateTerritoryPolygon(poly);
    // ... and lng 0 is "inside", because the ring is planar, not spherical.
    assert.equal(server(10.05, 0, poly), true);
  });

  it('BUG-A03: a live web-drawn freehand territory (closed ring, >80 vertices) can never be transferred or re-validated by the server', () => {
    // LeadMap freeform draw (app/components/LeadMap.tsx ~L766-898) stores every mouse sample and
    // pushes the first point again; live data has up to 2,197 vertices.
    const n = 300;
    const webDrawn = Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return P(40 + 0.01 * Math.sin(a), -83 + 0.01 * Math.cos(a));
    });
    webDrawn.push(webDrawn[0]);
    assert.doesNotThrow(() => validateTerritoryPolygon(webDrawn), 'server rejects the stored polygon of a live territory');
  });

  it('BUG-A03b: web freehand trace with a repeated sample (mouse paused) is rejected by the server as "Use different corners"', () => {
    const trace = [P(40, -83), P(40, -82.99), P(40, -82.99), P(40.01, -82.99), P(40.01, -83), P(40, -83)];
    assert.doesNotThrow(() => validateTerritoryPolygon(trace));
  });
});

describe('polygonsOverlap (server create overlap check)', () => {
  const east = [P(40.0, -82.99), P(40.0, -82.98), P(40.01, -82.98), P(40.01, -82.99)];
  it('detects containment, crossing (plus-sign) and edge overlap', () => {
    const inner = [P(40.004, -82.996), P(40.004, -82.994), P(40.006, -82.994), P(40.006, -82.996)];
    assert.equal(polygonsOverlap(SQUARE, inner), true);
    const tall = [P(39.99, -82.996), P(39.99, -82.994), P(40.02, -82.994), P(40.02, -82.996)];
    const wide = [P(40.004, -83.01), P(40.004, -82.98), P(40.006, -82.98), P(40.006, -83.01)];
    assert.equal(polygonsOverlap(tall, wide), true);
  });
  it('separate polygons do not overlap', () => {
    const far = [P(40.02, -83.0), P(40.02, -82.99), P(40.03, -82.99)];
    assert.equal(polygonsOverlap(SQUARE, far), false);
  });
  it('neighbours that share an exact edge (snapped street boundary) are treated as overlapping (strict; informational)', () => {
    assert.equal(polygonsOverlap(SQUARE, east), true);
  });
  it('overlap check vs a 2,197-vertex legacy polygon stays fast', () => {
    const n = 2197;
    const legacy = Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return P(41 + 0.05 * Math.sin(a), -83 + 0.05 * Math.cos(a));
    });
    const drawn = Array.from({ length: 80 }, (_, i) => {
      const a = (2 * Math.PI * i) / 80;
      return P(40.5 + 0.05 * Math.sin(a), -83 + 0.05 * Math.cos(a));
    });
    const t = performance.now();
    for (let i = 0; i < 20; i++) polygonsOverlap(drawn, legacy);
    const ms = performance.now() - t;
    console.log(`[perf] 20 x overlap(80 vs 2197) = ${ms.toFixed(0)} ms`);
    assert.ok(ms < 20_000);
  });
});
