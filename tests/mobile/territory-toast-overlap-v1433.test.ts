// The phone message replaces the sheet title row. It is not a measured overlay.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = readFileSync(path.join(root, "app/mobile/mobile.css"), "utf8");
const map = readFileSync(path.join(root, "app/mobile/territories/TerritoryMap.tsx"), "utf8");
const close = map.slice(map.indexOf("function clearClosedBoundary"), map.indexOf("async function locate"));

test("the phone message is an in-panel row and the close pans (fits only when too large)", () => {
  assert.equal(existsSync(path.join(root, "app/mobile/territories/toastAnchor.ts")), false);
  assert.equal(css.includes("--rt-toast-bottom"), false);
  assert.equal(css.includes("data-toast-slot"), false);
  assert.match(css, /--rt-map-reserve/);
  assert.match(css, /max-height:\s*calc\(100% - var\(--rt-map-reserve/);
  assert.equal(map.includes("window.L"), false);
  assert.equal(map.includes("__rtMap"), false);
  assert.match(close, /panBy/);
  // fitBounds is only the too-large fallback, and it may only zoom out.
  assert.equal(close.split("fitBounds").length - 1, 1);
  assert.match(close, /decision\.kind === "fit"[\s\S]*fitBounds[\s\S]*maxZoom: m\.getZoom\(\)/);
  assert.equal(close.includes("setZoom"), false);
});
