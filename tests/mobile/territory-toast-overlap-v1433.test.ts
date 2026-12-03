// The phone toast is in the bottom stack, not a measured fixed anchor.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = readFileSync(path.join(root, "app/mobile/mobile.css"), "utf8");
const map = readFileSync(path.join(root, "app/mobile/territories/TerritoryMap.tsx"), "utf8");
const workspace = readFileSync(path.join(root, "app/mobile/territories/TerritoryWorkspace.tsx"), "utf8");

test("the phone toast sits in the sheet stack instead of a measured anchor", () => {
  assert.equal(existsSync(path.join(root, "app/mobile/territories/toastAnchor.ts")), false);
  assert.equal(css.includes("--rt-toast-bottom"), false);
  assert.equal(css.includes("data-toast-slot"), false);
  assert.equal(css.includes("rt-draw-tools-h"), false);
  assert.equal(workspace.includes("placeTerritoryToast"), false);
  assert.match(css, /\.rt-sheet-motion/);
  assert.match(css, /pointer-events:\s*none/);
  assert.match(map, /paddingTopLeft/);
  assert.match(map, /paddingBottomRight/);
});
