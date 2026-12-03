// Build 184 gate: a closed boundary must leave every handle reachable above the
// open sheet and clear of the map controls, and Check must not call an
// unfinished or older transfer "saved".
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleClearance, type ClearanceBox, type ScreenPoint } from "../../app/mobile/territories/drawing.ts";
import { classifyAreaCheck, decideBoundary } from "../../app/mobile/territories/assignFlow.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const HANDLE = 22;
const MARGIN = 16;
// 375x667 phone: map container about 375x560, the open sheet top at 300.
const size = { width: 375, height: 560 };
const visible: ClearanceBox = { left: 0, top: 0, right: 375, bottom: 300 };
const zoom: ClearanceBox = { left: 10, top: 10, right: 44, bottom: 70 };
const north: ClearanceBox = { left: 48, top: 8, right: 92, bottom: 32 };
const actions: ClearanceBox = { left: 230, top: 12, right: 363, bottom: 56 };

function applied(spots: ScreenPoint[], x: number, y: number) {
  return spots.map((spot) => ({ x: spot.x + x, y: spot.y + y }));
}
function covered(spot: ScreenPoint, box: ClearanceBox) {
  return spot.x + HANDLE > box.left && spot.x - HANDLE < box.right && spot.y + HANDLE > box.top && spot.y - HANDLE < box.bottom;
}
function assertReachable(spots: ScreenPoint[], obstacles: ClearanceBox[]) {
  for (const spot of spots) {
    assert.ok(spot.x - HANDLE >= visible.left + MARGIN, `left edge of ${JSON.stringify(spot)}`);
    assert.ok(spot.x + HANDLE <= visible.right - MARGIN, `right edge of ${JSON.stringify(spot)}`);
    assert.ok(spot.y - HANDLE >= visible.top + MARGIN, `top edge of ${JSON.stringify(spot)}`);
    assert.ok(spot.y + HANDLE <= visible.bottom - MARGIN, `edge of ${JSON.stringify(spot)} is 16px above the sheet`);
    for (const box of obstacles) assert.equal(covered(spot, box), false, `${JSON.stringify(spot)} under ${JSON.stringify(box)}`);
  }
}

test("a boundary already inside the visible map does not move", () => {
  const spots = [{ x: 120, y: 120 }, { x: 260, y: 120 }, { x: 260, y: 230 }, { x: 120, y: 230 }];
  const decision = handleClearance({ spots, size, visible, obstacles: [zoom, north, actions] });
  assert.deepEqual(decision, { kind: "none" });
});

test("a low rectangle moves up so every handle edge is 16px above the sheet top", () => {
  const spots = [{ x: 60, y: 380 }, { x: 320, y: 380 }, { x: 320, y: 500 }, { x: 60, y: 500 }];
  const decision = handleClearance({ spots, size, visible, obstacles: [zoom, north, actions] });
  assert.equal(decision.kind, "pan");
  if (decision.kind !== "pan") return;
  assert.equal(decision.x, 0, "x was already fine and is clamped on its own");
  assert.ok(decision.y < 0);
  const moved = applied(spots, decision.x, decision.y);
  assertReachable(moved, [zoom, north, actions]);
  assert.equal(Math.max(...moved.map((spot) => spot.y)) + HANDLE, visible.bottom - MARGIN, "moves the minimum");
});

test("a wide boundary is not squeezed by the top-corner controls", () => {
  // Spans x 50..320: the old code treated the zoom/compass/actions as full-height
  // side walls (usable band ~103px) and re-centred this shape. Only y should change.
  const spots = [{ x: 50, y: 200 }, { x: 320, y: 200 }, { x: 320, y: 330 }, { x: 50, y: 330 }];
  const decision = handleClearance({ spots, size, visible, obstacles: [zoom, north, actions] });
  assert.equal(decision.kind, "pan");
  if (decision.kind !== "pan") return;
  assert.equal(decision.x, 0);
  assertReachable(applied(spots, decision.x, decision.y), [zoom, north, actions]);
});

test("top-left controls only push down the vertices under them", () => {
  // The top-left vertex sits under the zoom control; the right side is clear.
  const spots = [{ x: 60, y: 60 }, { x: 200, y: 110 }, { x: 200, y: 200 }];
  const decision = handleClearance({ spots, size, visible, obstacles: [zoom, north] });
  assert.equal(decision.kind, "pan");
  if (decision.kind !== "pan") return;
  assert.equal(decision.x, 0);
  const moved = applied(spots, decision.x, decision.y);
  assertReachable(moved, [zoom, north]);
  // Pushed exactly to the compass/zoom band, not by a whole-map margin.
  assert.equal(moved[0].y - HANDLE, zoom.bottom + MARGIN);

  // The same high vertex away from the controls only needs the plain top margin.
  const clear = handleClearance({ spots: [{ x: 200, y: 40 }, { x: 260, y: 120 }, { x: 160, y: 120 }], size, visible, obstacles: [zoom, north] });
  assert.deepEqual(clear, { kind: "none" });
});

test("the drawing hint pill is an obstacle for handles beneath it", () => {
  const hint: ClearanceBox = { left: 96, top: 8, right: 263, bottom: 44 };
  const spots = [{ x: 150, y: 50 }, { x: 220, y: 150 }, { x: 120, y: 150 }];
  const decision = handleClearance({ spots, size, visible, obstacles: [hint] });
  assert.equal(decision.kind, "pan");
  if (decision.kind !== "pan") return;
  assertReachable(applied(spots, decision.x, decision.y), [hint]);
});

test("x and y clamp independently", () => {
  const spots = [{ x: 10, y: 420 }, { x: 120, y: 420 }, { x: 120, y: 470 }];
  const decision = handleClearance({ spots, size, visible });
  assert.equal(decision.kind, "pan");
  if (decision.kind !== "pan") return;
  assert.equal(decision.x, MARGIN + HANDLE - 10);
  assert.equal(decision.y, visible.bottom - MARGIN - HANDLE - 470);
});

test("a boundary too large for the visible area asks for a zoom-out fit with the same limits", () => {
  const tall = [{ x: 100, y: 20 }, { x: 260, y: 20 }, { x: 260, y: 520 }, { x: 100, y: 520 }];
  const decision = handleClearance({ spots: tall, size, visible, obstacles: [zoom, north, actions] });
  assert.equal(decision.kind, "fit");
  if (decision.kind !== "fit") return;
  assert.deepEqual(decision.paddingTopLeft, [MARGIN + HANDLE, zoom.bottom + MARGIN + HANDLE]);
  assert.deepEqual(decision.paddingBottomRight, [MARGIN + HANDLE, size.height - visible.bottom + MARGIN + HANDLE]);
  const wide = handleClearance({ spots: [{ x: -40, y: 150 }, { x: 420, y: 150 }, { x: 200, y: 200 }], size, visible });
  assert.equal(wide.kind, "fit");
});

test("TerritoryMap pans with this render's points, after the sheet opens, and once per close", () => {
  const map = read("app/mobile/territories/TerritoryMap.tsx");
  const effect = map.slice(map.indexOf("closed.current = !!props.boundaryClosed"), map.indexOf("function clearClosedBoundary"));
  assert.match(effect, /clearClosedBoundary\(props\.points\)/);
  assert.equal(effect.includes("propsRef"), false);
  assert.match(effect, /\[props\.boundaryClosed, props\.points, inset, props\.sheetOpen\]/);
  // didPan is set only after a decision was computed.
  assert.match(effect, /if \(clearClosedBoundary\(props\.points\)\) \{\s*didPan\.current = true;/);
  assert.match(effect, /handsOff\.current/);
  const close = map.slice(map.indexOf("function clearClosedBoundary"), map.indexOf("async function locate"));
  assert.match(close, /invalidateSize\(\)/);
  assert.equal(close.includes("document.querySelector"), false, "lookups are scoped to this map");
  assert.match(close, /handleClearance\(/);
  // The address-search fit no longer re-runs on a sheet inset change.
  assert.match(map, /\}, \[props\.searchPlace\]\);/);
  assert.equal(map.includes("[props.searchPlace, inset]"), false);
  // An overlap rejection also gets the clearance move.
  const workspace = read("app/mobile/territories/TerritoryWorkspace.tsx");
  assert.match(workspace, /boundaryClosed=\{points\.length >= 3 && \(boundaryComplete \|\| !!overlapId\)\}/);
  assert.match(workspace, /requestId: op\.requestId,/);
});

const transfer = (body: unknown, requestId?: string) =>
  classifyAreaCheck({ ok: true, areaId: "maple", action: "transfer", targetUserId: "jordan", requestId, body });

test("Check: a transfer that has not finished is not saved", () => {
  assert.equal(
    transfer({ id: "maple", version: "2", archived: false, userId: "taylor", assignment: { id: "req-1", targetId: "jordan", done: false } }, "req-1"),
    "retry",
  );
  assert.equal(
    transfer({ id: "maple", version: "2", archived: false, userId: "taylor", assignment: { id: "req-1", targetId: "jordan" } }, "req-1"),
    "retry",
    "a missing done flag is not proof",
  );
});

test("Check: an older finished assignment to the same rep is not this request", () => {
  assert.equal(
    transfer({ id: "maple", version: "5", archived: false, userId: "taylor", assignment: { id: "req-old", targetId: "jordan", done: true } }, "req-new"),
    "retry",
  );
  assert.equal(
    transfer({ territories: [{ id: "maple", userId: "taylor", assignment: { id: "req-old", targetId: "jordan", done: true } }] }, "req-new"),
    "retry",
  );
});

test("Check: the owner already being the target is saved", () => {
  assert.equal(
    transfer({ id: "maple", version: "3", archived: false, userId: "jordan", assignment: { id: "req-1", targetId: "jordan", done: false } }, "req-1"),
    "saved",
  );
});

test("Check: this request done for the target is saved even while userId lags", () => {
  assert.equal(
    transfer({ id: "maple", version: "3", archived: false, userId: "taylor", assignment: { id: "req-1", targetId: "jordan", done: true } }, "req-1"),
    "saved",
  );
  assert.equal(
    transfer({ id: "maple", version: "3", archived: false, userId: "taylor", assignment: { id: "req-1", targetId: "jordan", done: true } }),
    "saved",
    "no request id known: done for the target is enough",
  );
});

test("the preview lands a hung assignment by setting userId, so Check -> Undo still works", () => {
  const preview = read("app/mobile/territories/preview/page.tsx");
  assert.match(preview, /live\.assignment\.done === false[\s\S]*live\.userId = landed\.id;[\s\S]*done: true/);
});

// Round 2: overlap copy, ghost-tap guard, hint placement, reopen clearance.
test("the overlap message tells the rep what to do and names the territory", () => {
  const square = (lat: number, lng: number, d: number) => [
    { lat, lng }, { lat, lng: lng + d }, { lat: lat - d, lng: lng + d }, { lat: lat - d, lng },
  ];
  const decision = decideBoundary(square(43.16, -77.61, 0.004), [{ id: "maple", name: "Maple Grove", polygon: square(43.159, -77.609, 0.004) }]);
  assert.equal(decision.ok, false);
  if (decision.ok) return;
  assert.equal(decision.overlapId, "maple");
  assert.equal(decision.message, "This boundary overlaps Maple Grove. Drag the corners off Maple Grove, or redraw.");
  assert.doesNotMatch(decision.message, /Adjust it/);
});

test("the overlap alert carries a Redraw button that reuses redraw()", () => {
  const workspace = read("app/mobile/territories/TerritoryWorkspace.tsx");
  assert.match(workspace, /rt-sheet-alert-row[\s\S]{0,400}rt-sheet-alert[\s\S]{0,400}className="rt-secondary rt-overlap-redraw"\s*onClick=\{\(\) => redraw\(\)\}[\s\S]{0,120}>\s*Redraw\s*</);
  assert.match(workspace, /sheetOpen=\{!phone \|\| !collapsed\}/);
});

test("a drawing tap arms a capture-phase guard that swallows the ghost click off the map", () => {
  const map = read("app/mobile/territories/TerritoryMap.tsx");
  assert.match(map, /export const GHOST_CLICK_MS = 350;/);
  const guard = map.slice(map.indexOf("export function swallowGhostClick"), map.indexOf("function brandPaint"));
  assert.match(guard, /window\.addEventListener\("click", click, true\)/);
  assert.match(guard, /window\.addEventListener\("pointerdown", stop, true\)/, "a real next tap disarms it");
  assert.match(guard, /map\.contains\(event\.target\)\) return;/, "clicks on the map itself pass");
  assert.match(guard, /preventDefault\(\);[\s\S]*stopPropagation\(\);[\s\S]*stopImmediatePropagation\(\);/);
  assert.match(map, /swallowGhostClick\(container\);\s*propsRef\.current\.onPoint\(/, "armed before the corner closes the boundary");
  assert.match(map, /swallowGhostClick\(container!\);\s*propsRef\.current\.onDraw\(/, "armed before a freehand close");
});

test("reopening the sheet over a closed boundary re-checks handles unless the rep moved the map", () => {
  const map = read("app/mobile/territories/TerritoryMap.tsx");
  const effect = map.slice(map.indexOf("closed.current = !!props.boundaryClosed;"), map.indexOf("function clearClosedBoundary"));
  assert.ok(effect.indexOf("if (handsOff.current || props.points.length < 3) return;") < effect.indexOf("if (reopened && didPan.current)"), "hands-off wins over the reopen check");
  assert.match(effect, /if \(reopened && didPan\.current\) \{\s*clearClosedBoundary\(props\.points\);/);
  assert.match(effect, /\[props\.boundaryClosed, props\.points, inset, props\.sheetOpen\]/);
});

test("the drawing hint sits below the top control row, clear of zoom, Satellite + locate and Move map", () => {
  const css = read("app/mobile/mobile.css");
  const block = css.slice(css.indexOf("/* 14.43: the drawing hint"));
  assert.match(block, /\.rt-drawing \.rt-map-hint \{ top:64px; left:68px; right:12px; bottom:auto;/);
  assert.match(block, /\.rt-drawing \.rt-map-hint\.is-freehand \{ top:116px; \}/);
  assert.match(read("app/mobile/territories/TerritoryMap.tsx"), /rt-map-hint\$\{props\.drawingTool === "freehand" \? " is-freehand" : ""\}/);
});
