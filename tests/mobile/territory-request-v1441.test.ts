import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import {
  attributionPlacement,
  bottomChromePx,
  frameNearbyZoom,
  hintClearanceShift,
  labelObstacleRoot,
  labelOffset,
  nearbyFitPoints,
  placeOutlineLabels,
  outlineColor,
  selectNearby,
  shouldFitNearby,
  SLATE,
  visibleOutline,
} from "../../app/mobile/territories/requests/nearby.ts";
import RequestTerritoryScreen from "../../app/mobile/territories/requests/RequestTerritoryScreen.tsx";
import type { TerritoryOutline } from "../../app/mobile/territories/requests/outlines.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const css = read("app/mobile/mobile.css");
const screen = read("app/mobile/territories/requests/RequestTerritoryScreen.tsx");

const here = { lat: 43.15, lng: -77.61 };
const ring = (lat: number, lng: number, d = 0.01) => [
  { lat: lat + d, lng },
  { lat: lat + d, lng: lng + d },
  { lat, lng: lng + d },
  { lat, lng },
];

test("neighbors are the closest outlines, capped, and the fit runs once", () => {
  const outlines = [
    { id: "near", polygon: ring(43.152, -77.612, 0.004) },
    { id: "two", polygon: ring(43.16, -77.6, 0.004) },
    { id: "three", polygon: ring(43.145, -77.62, 0.004) },
    { id: "four", polygon: ring(43.17, -77.59, 0.004) },
    { id: "five", polygon: ring(43.14, -77.63, 0.004) },
    { id: "far", polygon: ring(44.5, -76, 0.01) },
  ];
  const picked = selectNearby(here, outlines).map((area) => area.id);
  assert.equal(picked.includes("far"), false);
  assert.ok(picked.length <= 5);
  assert.ok(picked.includes("near"));
  const points = nearbyFitPoints({ origin: here, own: ring(43.15, -77.61, 0.008), outlines });
  assert.ok(points.length >= 4);
  assert.equal(shouldFitNearby({ reason: "arrive", tracing: false, userMoved: false, alreadyFit: false }), true);
  assert.equal(shouldFitNearby({ reason: "arrive", tracing: false, userMoved: false, alreadyFit: true }), false);
  assert.equal(shouldFitNearby({ reason: "arrive", tracing: false, userMoved: true, alreadyFit: false }), false);
  assert.equal(shouldFitNearby({ reason: "arrive", tracing: true, userMoved: false, alreadyFit: false }), false);
  assert.equal(shouldFitNearby({ reason: "button", tracing: false, userMoved: true, alreadyFit: true }), true);
  assert.equal(shouldFitNearby({ reason: "button", tracing: true, userMoved: false, alreadyFit: false }), false);
});

test("bottom chrome is the visible tool bar, and the fit does not zoom past city around a shifted centre", () => {
  assert.equal(bottomChromePx({ viewportHeight: 844, toolsTop: 681, sheetTop: 720 }), 163);
  assert.equal(bottomChromePx({ viewportHeight: 667, toolsTop: 504, sheetTop: 540 }), 163);
  const wide = frameNearbyZoom({ ownZoom: 15, boundsZoom: 10 });
  assert.equal(wide.zoom, 12);
  assert.equal(wide.centerOn, "own");
  const cluster = frameNearbyZoom({ ownZoom: 15, boundsZoom: 14 });
  assert.equal(cluster.zoom, 14);
  assert.equal(cluster.centerOn, "combined");
  const close = frameNearbyZoom({ ownZoom: 15, boundsZoom: 13 });
  assert.equal(close.zoom, 13);
  assert.equal(close.centerOn, "combined");
  const hugeOwn = frameNearbyZoom({ ownZoom: 10, boundsZoom: 9 });
  assert.equal(hugeOwn.zoom, 10);
  assert.equal(hugeOwn.centerOn, "own");
  const placed = attributionPlacement({
    chromeTop: 681, mapTop: 120, mapBottom: 900, viewportHeight: 844,
    headerBottom: 60, controlsBottom: 170, height: 13,
  });
  assert.equal(placed.inSheet, false);
  assert.ok(placed.bottom < 200);
  const covered = attributionPlacement({
    chromeTop: 70, mapTop: 60, mapBottom: 844, viewportHeight: 844,
    headerBottom: 64, controlsBottom: 170, height: 13,
  });
  assert.equal(covered.inSheet, true);
});

test("small outline names sit outside the shape and hide only when every side collides", () => {
  const view = { left: 0, top: 0, right: 400, bottom: 700 };
  const small = { id: "sam", name: "Sam Ortiz", box: { left: 180, top: 200, right: 210, bottom: 250 } };
  const outside = placeOutlineLabels({ outlines: [small], handles: [], viewport: view })[0];
  assert.equal(outside.hidden, false);
  assert.ok(outside.box);
  assert.ok(outside.box.bottom <= small.box.top);
  const blockedAbove = placeOutlineLabels({
    outlines: [small],
    handles: [{ x: 195, y: small.box.top - 14 }],
    viewport: view,
  })[0];
  assert.equal(blockedAbove.hidden, false);
  assert.ok(blockedAbove.box && blockedAbove.box.top >= small.box.bottom);
  const obstacle = { left: 160, top: small.box.top - 30, right: 240, bottom: small.box.top };
  const blockedObstacle = placeOutlineLabels({ outlines: [small], handles: [], obstacles: [obstacle], viewport: view })[0];
  assert.equal(blockedObstacle.hidden, false);
  assert.ok(blockedObstacle.box && blockedObstacle.box.top >= small.box.bottom);
  const pair = placeOutlineLabels({
    outlines: [
      { id: "far", name: "Riley Chen", box: { left: 220, top: 80, right: 250, bottom: 120 } },
      { id: "near", name: "Sam Ortiz", box: { left: 180, top: 80, right: 210, bottom: 120 } },
    ],
    handles: [],
    viewport: view,
    origin: { x: 190, y: 100 },
  });
  const sam = pair.find((item) => item.id === "near");
  const riley = pair.find((item) => item.id === "far");
  assert.ok(sam?.box && riley?.box);
  assert.equal(sam.box.left < riley.box.right && sam.box.right > riley.box.left && sam.box.top < riley.box.bottom && sam.box.bottom > riley.box.top, false);
  const wall = { left: 0, top: 0, right: 400, bottom: 700 };
  const trapped = placeOutlineLabels({
    outlines: [{ id: "sam", name: "Sam Ortiz", box: { left: 180, top: 200, right: 210, bottom: 240 } }],
    handles: [],
    obstacles: [wall],
    viewport: view,
  })[0];
  assert.equal(trapped.hidden, true);
  const high = { id: "sam", name: "Sam Ortiz", box: { left: 160, top: 4, right: 190, bottom: 36 } };
  const clamped = placeOutlineLabels({ outlines: [high], handles: [], viewport: view })[0];
  assert.equal(clamped.hidden, false);
  assert.ok(clamped.box && clamped.box.top >= view.top && clamped.box.bottom <= view.bottom && clamped.box.left >= view.left && clamped.box.right <= view.right);
  const large = placeOutlineLabels({
    outlines: [{ id: "oak", name: "Oak Hill", box: { left: 40, top: 40, right: 200, bottom: 180 } }],
    handles: [{ x: 120, y: 110 }],
    viewport: view,
  })[0];
  assert.equal(large.hidden, true);
  assert.equal(outlineColor("#F0BC18"), SLATE);
  assert.equal(outlineColor("#E8C040"), SLATE);
  assert.equal(outlineColor("#476E88"), "#476E88");
  assert.equal(hintClearanceShift(90, 97), 15);
  assert.equal(hintClearanceShift(120, 97), 0);
  assert.equal(hintClearanceShift(90, null), 0);
});

test("measured label size, centroid anchor, centred clamp, and other outlines", () => {
  const view = { left: 0, top: 0, right: 400, bottom: 600 };
  const narrow = { id: "b", name: "Rep B", box: { left: 180, top: 200, right: 210, bottom: 232 }, width: 52, height: 34 };
  const wideGuess = placeOutlineLabels({ outlines: [{ ...narrow, width: undefined, height: undefined }], handles: [], viewport: view })[0];
  const measured = placeOutlineLabels({ outlines: [narrow], handles: [], viewport: view })[0];
  assert.ok(wideGuess.box && measured.box);
  assert.ok(measured.box.right - measured.box.left >= wideGuess.box.right - wideGuess.box.left);
  const centroid = { x: 130, y: 90 };
  const boundsCenter = { x: 100, y: 100 };
  const planned = { left: 100, top: 70, right: 160, bottom: 104 };
  assert.deepEqual(labelOffset(planned, centroid), [0, -3]);
  assert.notDeepEqual(labelOffset(planned, boundsCenter), labelOffset(planned, centroid));
  const clipped = placeOutlineLabels({
    outlines: [{ id: "d", name: "Rep D", box: { left: 0, top: 80, right: 60, bottom: 200 }, width: 100, height: 34 }],
    handles: [],
    viewport: view,
  })[0];
  assert.equal(clipped.hidden, false);
  assert.ok(clipped.box && clipped.box.left >= view.left && clipped.box.right <= view.right);
  const blockedClamp = placeOutlineLabels({
    outlines: [{ id: "n", name: "Rep N", box: { left: 0, top: 100, right: 50, bottom: 200 }, width: 80, height: 34 }],
    handles: [],
    obstacles: [{ left: 0, top: 120, right: 80, bottom: 180 }],
    viewport: view,
  })[0];
  assert.equal(blockedClamp.hidden, true);
  const covered = placeOutlineLabels({
    outlines: [
      { id: "riley", name: "Riley Chen", box: { left: 200, top: 80, right: 230, bottom: 112 } },
      { id: "green", name: "Green", box: { left: 160, top: 40, right: 250, bottom: 78 } },
    ],
    handles: [],
    viewport: view,
    origin: { x: 215, y: 96 },
  });
  const riley = covered.find((item) => item.id === "riley");
  const green = covered.find((item) => item.id === "green")!.box;
  assert.ok(riley?.box && green);
  assert.equal(riley.box.left < green.right && riley.box.right > green.left && riley.box.top < green.bottom && riley.box.bottom > green.top, false);
  const local = new JSDOM('<div class="rt-map-section"><div class="rt-map-wrap"><div class="rt-map"></div></div><button class="rt-nearby">Show nearby</button></div>');
  const host = local.window.document.querySelector(".rt-map-section")!;
  const map = host.querySelector(".rt-map")!;
  const root = labelObstacleRoot(map);
  assert.equal(root, host);
  assert.equal(root.querySelectorAll(".rt-nearby").length, 1);
  assert.equal(map.parentElement?.querySelectorAll(".rt-nearby").length, 0);
});

test("large names stay inside their shape, small names avoid the own area, and off-screen outlines have no label", () => {
  const view = { left: 0, top: 0, right: 400, bottom: 600 };
  const large = placeOutlineLabels({
    outlines: [
      { id: "b", name: "Rep B", box: { left: 40, top: 40, right: 240, bottom: 240 }, width: 52, height: 34 },
      { id: "i", name: "Rep I", box: { left: 80, top: 80, right: 320, bottom: 300 }, width: 52, height: 34 },
    ],
    handles: [],
    viewport: view,
  });
  assert.equal(large.every((item) => item.hidden === false), true);
  const own = { left: 160, top: 40, right: 250, bottom: 86 };
  const riley = placeOutlineLabels({
    outlines: [{ id: "riley", name: "Riley Chen", box: { left: 190, top: 90, right: 222, bottom: 122 } }],
    handles: [],
    shapes: [own],
    viewport: view,
  })[0];
  assert.equal(riley.hidden, false);
  assert.ok(riley.box);
  assert.equal(riley.box.left < own.right && riley.box.right > own.left && riley.box.top < own.bottom && riley.box.bottom > own.top, false);
  assert.ok(riley.box.top >= 122);
  const off = placeOutlineLabels({
    outlines: [{ id: "h", name: "Rep H", box: { left: 520, top: 80, right: 700, bottom: 200 }, width: 52, height: 34 }],
    handles: [],
    viewport: view,
  })[0];
  assert.equal(off.hidden, true);
  const sliver = placeOutlineLabels({
    outlines: [{ id: "h2", name: "Rep H", box: { left: 390, top: 80, right: 500, bottom: 200 }, width: 52, height: 34 }],
    handles: [],
    viewport: view,
  })[0];
  assert.equal(sliver.hidden, true);
  assert.equal(visibleOutline({ left: 390, top: 80, right: 500, bottom: 200 }, view), null);
  assert.ok(visibleOutline({ left: 100, top: 100, right: 180, bottom: 180 }, view));
});

test("request controls stay at least as tall as 185 and the attribution sits above the sheet", () => {
  assert.match(css, /\.rt-shell\.rt-request \.rt-request-send \{ min-height: 52px; \}/);
  assert.match(css, /\.rt-draw-tools button \{ flex:1; min-height:44px/);
  assert.match(css, /button\[aria-label="Undo corner"\] \{ min-width: 64px; height: 44px; \}/);
  assert.match(css, /\.rt-nearby \{ position: absolute;[^}]*min-height: 44px/);
  assert.match(css, /leaflet-bottom\.leaflet-right \{ bottom: var\(--rt-bottom-chrome/);
  assert.match(css, /\.rt-owner-label \{[^}]*pointer-events: none/);
  assert.match(screen, /--rt-bottom-chrome/);
  assert.match(screen, /Show nearby/);
  assert.equal(screen.includes("Trace & lift to finish"), false);
  assert.match(read("app/mobile/territories/TerritoryMap.tsx"), /drawingHint\(/);
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
const view = dom.window as unknown as Window & typeof globalThis;
Object.assign(globalThis, {
  window: view,
  self: view,
  document: view.document,
  HTMLElement: view.HTMLElement,
  HTMLButtonElement: view.HTMLButtonElement,
  Element: view.Element,
  Node: view.Node,
  Event: view.Event,
  MutationObserver: view.MutationObserver,
  getComputedStyle: view.getComputedStyle,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestIdleCallback: (cb: IdleRequestCallback) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline), 0),
  cancelIdleCallback: (id: number) => clearTimeout(id),
});
view.matchMedia = (() => ({ matches: true, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } })) as unknown as typeof window.matchMedia;
if (!view.ResizeObserver) {
  view.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
(globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver = view.ResizeObserver;

const basemap: TerritoryOutline[] = [
  { id: "sam", userName: "Sam Ortiz", userColor: "#476E88", polygon: ring(43.152, -77.615, 0.008) },
];

test("Show nearby is at least 44px in the stylesheet and the sheet lifts the attribution variable", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const rootNode = createRoot(host);
  await act(async () => {
    rootNode.render(createElement(RequestTerritoryScreen, {
      api: { uid: "preview", async create() {}, async listMine() { return []; } },
      preview: true,
      basemap,
    }));
  });
  const button = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").includes("Show nearby"));
  assert.ok(button instanceof HTMLButtonElement);
  assert.match(css, /\.rt-nearby \{[^}]*min-height: 44px; min-width: 44px/);
  const shell = document.querySelector(".rt-request");
  assert.ok(shell instanceof HTMLElement);
  assert.match(shell.style.getPropertyValue("--rt-bottom-chrome"), /^\d+px$/);
  await act(async () => { rootNode.unmount(); });
});
