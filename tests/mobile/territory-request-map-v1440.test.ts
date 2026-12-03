import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideBoundary } from "../../app/mobile/territories/assignFlow.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

const sam = [
  { lat: 43.16, lng: -77.62 },
  { lat: 43.16, lng: -77.61 },
  { lat: 43.15, lng: -77.61 },
  { lat: 43.15, lng: -77.62 },
];

test("a request that crosses another rep's area is blocked by the same overlap check", () => {
  const blocked = decideBoundary(
    [
      { lat: 43.158, lng: -77.618 },
      { lat: 43.158, lng: -77.612 },
      { lat: 43.152, lng: -77.612 },
      { lat: 43.152, lng: -77.618 },
    ],
    [{ id: "sam", name: "Sam Ortiz", polygon: sam }]
  );
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.overlapId, "sam");
    assert.match(blocked.message, /Sam Ortiz/);
  }
  const clear = decideBoundary(
    [
      { lat: 43.2, lng: -77.7 },
      { lat: 43.2, lng: -77.69 },
      { lat: 43.19, lng: -77.69 },
    ],
    [{ id: "sam", name: "Sam Ortiz", polygon: sam }]
  );
  assert.equal(clear.ok, true);
});

test("the request map does not read other territories from the client", () => {
  const outlines = read("app/mobile/territories/requests/outlines.ts");
  const screen = read("app/mobile/territories/requests/RequestTerritoryScreen.tsx");
  assert.equal(outlines.includes("getDocs"), false);
  assert.equal(outlines.includes("onSnapshot"), false);
  assert.equal(screen.includes("getDocs"), false);
  assert.equal(screen.includes("onSnapshot"), false);
  assert.match(outlines, /GET \/api\/territory-outlines/);
  assert.match(screen, /basemap=/);
  assert.match(screen, /interactive: false|basemap/);
  const map = read("app/mobile/territories/TerritoryMap.tsx");
  const basemap = map.slice(map.indexOf("(props.basemap || [])"), map.indexOf("props.territories.forEach"));
  assert.match(basemap, /interactive: false/);
  assert.match(basemap, /rt-owner-label/);
  assert.equal(basemap.includes("onSelect"), false);
  assert.equal(basemap.includes("rt-edit-corner"), false);
});

test("request tools are flush with the sheet and the draw hint stays in the top band", () => {
  const screen = read("app/mobile/territories/requests/RequestTerritoryScreen.tsx");
  const css = read("app/mobile/mobile.css");
  assert.match(screen, /className="rt-shell rt-request"/);
  assert.match(screen, /lead=\{!complete/);
  assert.match(screen, /tool === "freehand"/);
  assert.match(css, /\.rt-request \.rt-sheet-motion \{ gap: 0; \}/);
  assert.match(css, /\.rt-request \.rt-sheet-motion \.rt-map-drawing-tools \{\s*width: 100%;\s*margin: 0;/);
  assert.match(css, /min-width: 64px/);
  assert.match(css, /\.rt-drawing \.rt-map-hint \{ top:64px/);
  assert.match(css, /\.rt-drawing \.rt-map-hint\.is-freehand \{ top:116px/);
});
