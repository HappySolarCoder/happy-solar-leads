import test from "node:test";
import assert from "node:assert/strict";
import { handleClearance, cornerCountLabel, rectangleCorners } from "../../app/mobile/territories/drawing.ts";
import {
  validateTerritoryPolygon,
  insideTerritory,
} from "../../app/utils/territoryManager.ts";
test("corner counts use the singular and a low handle pans above the sheet", () => {
  assert.equal(cornerCountLabel(1), "1 corner");
  assert.equal(cornerCountLabel(4), "4 corners");
  const shift = handleClearance({
    spots: [{ x: 180, y: 640 }, { x: 220, y: 680 }],
    size: { width: 375, height: 700 },
    visible: { top: 0, bottom: 420, left: 0, right: 375 },
  });
  assert.equal(shift.kind, "pan");
  if (shift.kind !== "pan") return;
  assert.ok(shift.y < 0, "points under the sheet move up");
  assert.equal(680 + shift.y + 22 + 16 <= 420, true);
});
test("rectangle creates four valid corners regardless of which diagonal is tapped first", () => {
  const a = { lat: 43.15, lng: -77.61 },
    b = { lat: 43.16, lng: -77.6 };
  const polygon = rectangleCorners(a, b);
  assert.equal(validateTerritoryPolygon(polygon).length, 4);
  assert.deepEqual(rectangleCorners(b, a), polygon);
  assert.equal(insideTerritory(43.155, -77.605, polygon), true);
  assert.throws(() => validateTerritoryPolygon(rectangleCorners(a, a)));
});
