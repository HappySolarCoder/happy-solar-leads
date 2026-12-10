import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Lead } from "../../app/types";
import { fieldPinArtwork } from "../../app/utils/fieldPin";
import {
  latitudeNorth,
  pinGap,
  pinRect,
  staggerOverlappingPins,
  webMercatorPixels,
  type StaggerOffset,
  type StaggerPin,
} from "../../app/utils/pinStagger";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STREET_LAT = 43.1555;
const STREET_LNG = -77.6052;

function workedHit(zoom: number) {
  const pin = fieldPinArtwork({ id: "box", status: "not-home" } as Lead, undefined, zoom);
  const hit = Math.max(44, pin.height);
  const top = hit - pin.height;
  return { width: hit, height: hit, anchorX: hit / 2, anchorY: top + pin.anchorY };
}

function northSouthRow(count: number, spacingMeters: number, zoom: number, hit = workedHit(zoom)): Array<StaggerPin & { lat: number; lng: number }> {
  const start = -((count - 1) / 2) * spacingMeters;
  return Array.from({ length: count }, (_, index) => {
    const lat = latitudeNorth(STREET_LAT, start + index * spacingMeters);
    const screen = webMercatorPixels(lat, STREET_LNG, zoom);
    return {
      id: `ns-${String(index + 1).padStart(2, "0")}`,
      lat,
      lng: STREET_LNG,
      x: screen.x,
      y: screen.y,
      ...hit,
    };
  });
}

function offsetsById(rows: StaggerOffset[]) {
  return new Map(rows.map((row) => [row.id, row]));
}

function displayRect(pin: StaggerPin, offset: StaggerOffset) {
  return pinRect(pin, offset.x, offset.y);
}

test("knockCount.ts stays the shipped hash", () => {
  const hash = createHash("sha256").update(readFileSync(path.join(root, "app/utils/knockCount.ts"))).digest("hex");
  assert.equal(hash, "a00be3335708b5b54605b08f11bd37fb9fa5ada20e3c0cb428d57b58bf1dd226");
});

test("a tight north-south row of knocked houses fans east-west and keeps true coordinates", () => {
  for (const count of [5, 6, 7, 8]) {
    for (const spacing of [8, 10, 12]) {
      const zoom = 18;
      const houses = northSouthRow(count, spacing, zoom);
      const before = houses.map((house) => ({ id: house.id, lat: house.lat, lng: house.lng, x: house.x, y: house.y }));
      for (let index = 1; index < houses.length; index++) {
        const meters = haversine(houses[index - 1], houses[index]);
        assert.ok(Math.abs(meters - spacing) < 0.05, `${spacing}m step measured ${meters}`);
        const pixels = Math.hypot(houses[index].x - houses[index - 1].x, houses[index].y - houses[index - 1].y);
        assert.ok(pixels < houses[index].width, `neighbors ${pixels}px apart should overlap a ${houses[index].width}px pin`);
      }
      const shifted = staggerOverlappingPins(houses);
      assert.deepEqual(houses.map((house) => ({ id: house.id, lat: house.lat, lng: house.lng, x: house.x, y: house.y })), before);
      const byId = offsetsById(shifted);
      assert.equal(byId.get(houses[0].id)?.x, 0);
      assert.equal(byId.get(houses[0].id)?.y, 0);
      let movedEastWest = false;
      for (const house of houses) {
        const offset = byId.get(house.id)!;
        assert.ok(Math.abs(offset.y) < 1e-6, "a north-south row should not slide north or south");
        if (Math.abs(offset.x) > 1) movedEastWest = true;
      }
      assert.equal(movedEastWest, true);
      for (let left = 0; left < houses.length; left++) {
        for (let right = left + 1; right < houses.length; right++) {
          const gap = pinGap(
            displayRect(houses[left], byId.get(houses[left].id)!),
            displayRect(houses[right], byId.get(houses[right].id)!),
          );
          assert.ok(gap >= 1, `${count} houses at ${spacing}m still overlap by ${gap}px`);
        }
      }
    }
  }
});

test("two houses on the same coordinate separate without moving the stored point", () => {
  const screen = webMercatorPixels(STREET_LAT, STREET_LNG, 18);
  const hit = workedHit(18);
  const houses = [
    { id: "same-b", lat: STREET_LAT, lng: STREET_LNG, x: screen.x, y: screen.y, ...hit },
    { id: "same-a", lat: STREET_LAT, lng: STREET_LNG, x: screen.x, y: screen.y, ...hit },
  ];
  const snapshot = JSON.stringify(houses);
  const shifted = offsetsById(staggerOverlappingPins(houses));
  assert.equal(JSON.stringify(houses), snapshot);
  assert.equal(houses[0].lat, STREET_LAT);
  assert.equal(houses[1].lng, STREET_LNG);
  assert.equal(shifted.get("same-a")?.x, 0);
  assert.equal(shifted.get("same-a")?.y, 0);
  assert.ok(Math.abs(shifted.get("same-b")!.x) >= hit.width);
  const gap = pinGap(
    displayRect(houses[1], shifted.get("same-a")!),
    displayRect(houses[0], shifted.get("same-b")!),
  );
  assert.ok(gap >= 1);
});

test("houses that do not overlap keep a zero offset", () => {
  const hit = { width: 44, height: 44, anchorX: 22, anchorY: 22 };
  const pins: StaggerPin[] = [0, 1, 2].map((index) => ({
    id: `far-${index}`,
    x: index * 400,
    y: 20,
    ...hit,
  }));
  const snapshot = structuredClone(pins);
  const shifted = staggerOverlappingPins(pins);
  assert.deepEqual(pins, snapshot);
  assert.deepEqual(shifted.map((row) => ({ x: row.x, y: row.y })), [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ]);
});

test("the fan is deterministic and does not follow input order", () => {
  const houses = northSouthRow(6, 10, 18);
  const forward = staggerOverlappingPins(houses);
  const reversed = staggerOverlappingPins(houses.slice().reverse());
  const rotated = staggerOverlappingPins([...houses.slice(3), ...houses.slice(0, 3)]);
  assert.deepEqual(offsetsById(reversed), offsetsById(forward));
  assert.deepEqual(offsetsById(rotated), offsetsById(forward));
  const again = staggerOverlappingPins(houses);
  assert.deepEqual(again, forward);
});

test("an east-west row fans north-south", () => {
  const hit = workedHit(18);
  const pins = Array.from({ length: 5 }, (_, index) => {
    const screen = webMercatorPixels(STREET_LAT, STREET_LNG + index * 0.00012, 18);
    return { id: `ew-${index + 1}`, x: screen.x, y: screen.y, ...hit };
  });
  for (let index = 1; index < pins.length; index++) {
    const pixels = Math.hypot(pins[index].x - pins[index - 1].x, pins[index].y - pins[index - 1].y);
    assert.ok(pixels < hit.width);
  }
  const shifted = offsetsById(staggerOverlappingPins(pins));
  let movedNorthSouth = false;
  for (const pin of pins) {
    const offset = shifted.get(pin.id)!;
    assert.ok(Math.abs(offset.x) < 1e-6);
    if (Math.abs(offset.y) > 1) movedNorthSouth = true;
  }
  assert.equal(movedNorthSouth, true);
});

test("a marked pin with a larger hit box still clears its neighbors", () => {
  const houses = northSouthRow(6, 10, 19);
  const marked = workedHit(19);
  houses[3] = { ...houses[3], ...marked };
  const shifted = offsetsById(staggerOverlappingPins(houses));
  for (let left = 0; left < houses.length; left++) {
    for (let right = left + 1; right < houses.length; right++) {
      const gap = pinGap(
        displayRect(houses[left], shifted.get(houses[left].id)!),
        displayRect(houses[right], shifted.get(houses[right].id)!),
      );
      assert.ok(gap >= 1);
    }
  }
  assert.equal(houses[3].lat, latitudeNorth(STREET_LAT, (3 - 2.5) * 10));
  assert.equal(houses[3].lng, STREET_LNG);
});

function haversine(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const radius = 6378137;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const sin = Math.sin(dLat / 2) ** 2
    + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(sin));
}
