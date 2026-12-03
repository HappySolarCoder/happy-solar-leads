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
  hideOutlineLabel,
  nearbyFitPoints,
  outlineColor,
  selectNearby,
  shouldFitNearby,
  SLATE,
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

test("a small outline label and one sitting on a handle are hidden, and gold clashes fall back to slate", () => {
  assert.equal(hideOutlineLabel({
    box: { left: 0, top: 0, right: 30, bottom: 80 },
    name: "Sam Ortiz",
    handles: [],
  }), true);
  assert.equal(hideOutlineLabel({
    box: { left: 10, top: 10, right: 140, bottom: 120 },
    name: "Sam Ortiz",
    handles: [{ x: 75, y: 65 }],
  }), true);
  assert.equal(hideOutlineLabel({
    box: { left: 200, top: 200, right: 360, bottom: 320 },
    name: "Sam Ortiz",
    handles: [{ x: 20, y: 20 }],
  }), false);
  assert.equal(outlineColor("#F0BC18"), SLATE);
  assert.equal(outlineColor("#E8C040"), SLATE);
  assert.equal(outlineColor("#476E88"), "#476E88");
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
