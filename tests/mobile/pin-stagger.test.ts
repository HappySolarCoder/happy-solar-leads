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

function haversine(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const radius = 6378137;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const sin = Math.sin(dLat / 2) ** 2
    + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(sin));
}

test("knockCount.ts stays the shipped hash", () => {
  const hash = createHash("sha256").update(readFileSync(path.join(root, "app/utils/knockCount.ts"))).digest("hex");
  assert.equal(hash, "a00be3335708b5b54605b08f11bd37fb9fa5ada20e3c0cb428d57b58bf1dd226");
});

test("a north-south row keeps street order, stays within the cap, and separates adjacent 56px hit boxes", () => {
  const zoom = 18;
  const houses = northSouthRow(6, 10, zoom);
  const hit = houses[0].width;
  assert.equal(hit, 56);
  const before = houses.map((house) => ({ id: house.id, lat: house.lat, lng: house.lng, x: house.x, y: house.y }));
  for (let index = 1; index < houses.length; index++) {
    const meters = haversine(houses[index - 1], houses[index]);
    assert.ok(Math.abs(meters - 10) < 0.05);
  }
  const shifted = offsetsById(staggerOverlappingPins(houses));
  assert.deepEqual(houses.map((house) => ({ id: house.id, lat: house.lat, lng: house.lng, x: house.x, y: house.y })), before);
  const cap = 1.5 * hit;
  const northToSouth = houses.slice().sort((a, b) => a.y - b.y);
  let previousSign = 0;
  for (let index = 0; index < northToSouth.length; index++) {
    const house = northToSouth[index];
    const offset = shifted.get(house.id)!;
    assert.ok(Math.abs(offset.y) < 0.5, "the pin must stay on its latitude");
    assert.ok(Math.hypot(offset.x, offset.y) <= cap + 0.01);
    const sign = Math.sign(offset.x);
    assert.notEqual(sign, 0);
    if (index > 0) assert.equal(sign, -previousSign);
    previousSign = sign;
    if (index > 0) {
      const previous = northToSouth[index - 1];
      const gap = pinGap(displayRect(previous, shifted.get(previous.id)!), displayRect(house, offset));
      assert.ok(gap >= 1, `adjacent houses still overlap by ${gap}px`);
    }
  }
});

test("the selected pin stays on the house and its neighbors step to either side", () => {
  const houses = northSouthRow(6, 10, 18);
  const fixed = houses[2];
  const shifted = offsetsById(staggerOverlappingPins(houses, { fixedId: fixed.id }));
  assert.deepEqual(shifted.get(fixed.id), { id: fixed.id, x: 0, y: 0 });
  const ordered = houses.slice().sort((a, b) => a.y - b.y);
  const index = ordered.findIndex((house) => house.id === fixed.id);
  const before = shifted.get(ordered[index - 1].id)!;
  const after = shifted.get(ordered[index + 1].id)!;
  assert.ok(before.x * after.x < 0);
  assert.ok(Math.abs(before.y) < 0.5 && Math.abs(after.y) < 0.5);
  for (let cursor = 1; cursor < ordered.length; cursor++) {
    const gap = pinGap(
      displayRect(ordered[cursor - 1], shifted.get(ordered[cursor - 1].id)!),
      displayRect(ordered[cursor], shifted.get(ordered[cursor].id)!),
    );
    assert.ok(gap >= 1);
  }
  const cap = 1.5 * houses[0].width;
  for (const offset of shifted.values()) assert.ok(Math.hypot(offset.x, offset.y) <= cap + 0.01);
});

test("two houses on the same coordinate sit on a ring and keep the stored point", () => {
  const screen = webMercatorPixels(STREET_LAT, STREET_LNG, 18);
  const hit = workedHit(18);
  const houses = [
    { id: "same-b", lat: STREET_LAT, lng: STREET_LNG, x: screen.x, y: screen.y, ...hit },
    { id: "same-a", lat: STREET_LAT, lng: STREET_LNG, x: screen.x, y: screen.y, ...hit },
  ];
  const snapshot = JSON.stringify(houses);
  const shifted = offsetsById(staggerOverlappingPins(houses));
  assert.equal(JSON.stringify(houses), snapshot);
  const left = shifted.get("same-a")!;
  const right = shifted.get("same-b")!;
  const leftRadius = Math.hypot(left.x, left.y);
  const rightRadius = Math.hypot(right.x, right.y);
  assert.ok(leftRadius > 1 && rightRadius > 1);
  assert.ok(Math.abs(leftRadius - rightRadius) < 0.5);
  assert.ok(Math.hypot(left.x + right.x, left.y + right.y) < 0.5);
  assert.ok(leftRadius <= 1.5 * hit.width + 0.01);
  const gap = pinGap(displayRect(houses[1], left), displayRect(houses[0], right));
  assert.ok(gap >= 1);
  const anchored = offsetsById(staggerOverlappingPins(houses, { fixedId: "same-a" }));
  assert.deepEqual(anchored.get("same-a"), { id: "same-a", x: 0, y: 0 });
  assert.ok(Math.hypot(anchored.get("same-b")!.x, anchored.get("same-b")!.y) > 1);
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
  assert.deepEqual(shifted.map((row) => row.x), [0, 0, 0]);
  assert.deepEqual(shifted.map((row) => row.y), [0, 0, 0]);
});

test("the layout is deterministic and does not follow input order", () => {
  const houses = northSouthRow(6, 10, 18);
  const forward = staggerOverlappingPins(houses, { fixedId: "ns-03" });
  const reversed = staggerOverlappingPins(houses.slice().reverse(), { fixedId: "ns-03" });
  const rotated = staggerOverlappingPins([...houses.slice(3), ...houses.slice(0, 3)], { fixedId: "ns-03" });
  assert.deepEqual(offsetsById(reversed), offsetsById(forward));
  assert.deepEqual(offsetsById(rotated), offsetsById(forward));
  assert.deepEqual(staggerOverlappingPins(houses, { fixedId: "ns-03" }), forward);
});

test("an east-west row steps north and south without leaving the street", () => {
  const hit = workedHit(18);
  const pins = Array.from({ length: 5 }, (_, index) => {
    const screen = webMercatorPixels(STREET_LAT, STREET_LNG + index * 0.00012, 18);
    return { id: `ew-${index + 1}`, x: screen.x, y: screen.y, ...hit };
  });
  const shifted = offsetsById(staggerOverlappingPins(pins));
  const westToEast = pins.slice().sort((a, b) => a.x - b.x);
  let previousSign = 0;
  for (let index = 0; index < westToEast.length; index++) {
    const offset = shifted.get(westToEast[index].id)!;
    assert.ok(Math.abs(offset.x) < 0.5);
    const sign = Math.sign(offset.y);
    assert.notEqual(sign, 0);
    if (index > 0) assert.equal(sign, -previousSign);
    previousSign = sign;
  }
});
