// The phone toast no longer has a per-state CSS anchor. Placement is --rt-toast-bottom,
// written by placeTerritoryToast. The built-bundle audit is territory-toast-stack-v1434.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = readFileSync(path.join(root, "app/mobile/mobile.css"), "utf8");

test("the phone toast uses one measured bottom and not the old per-state anchors", () => {
  assert.match(css, /bottom:\s*var\(--rt-toast-bottom/);
  assert.equal(css.includes("rt-draw-tools-h"), false);
  assert.equal(css.includes("0.56 * (100%"), false);
  assert.match(readFileSync(path.join(root, "app/mobile/territories/toastAnchor.ts"), "utf8"), /export function placeTerritoryToast/);
});
