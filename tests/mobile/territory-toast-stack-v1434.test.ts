// Built-bundle stacking audit. Builds when .next is older than the layout sources,
// then serves `next start` and drives the preview with iPhone touch.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices, type Browser, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let port = 0;
let origin = "";
const sources = [
  "app/mobile/mobile.css",
  "app/mobile/territories/TerritoryWorkspace.tsx",
  "app/mobile/territories/TerritorySheet.tsx",
  "app/mobile/territories/TerritoryMap.tsx",
  "app/mobile/territories/drawing.ts",
  "app/mobile/territories/undoAction.ts",
  "app/mobile/territories/assignFlow.ts",
  "app/mobile/territories/preview/page.tsx",
  "app/mobile/_lib/release.json",
];
const phones = [
  { name: "390x844", device: devices["iPhone 13"], viewport: { width: 390, height: 844 } },
  { name: "375x667", device: devices["iPhone SE"], viewport: { width: 375, height: 667 } },
  { name: "430x932", device: devices["iPhone 14 Pro Max"], viewport: { width: 430, height: 932 } },
] as const;

let server: ChildProcess | null = null;
let browser: Browser | null = null;

function ensureBuild() {
  const newest = Math.max(...sources.map((file) => statSync(path.join(root, file)).mtimeMs));
  const built = path.join(root, ".next/BUILD_ID");
  if (existsSync(built) && statSync(built).mtimeMs + 1000 >= newest) return;
  const result = spawnSync("npx", ["next", "build"], { cwd: root, stdio: "inherit" });
  if (result.status !== 0) throw new Error("next build failed; refusing to test a stale bundle");
}

const readLayout = `(() => {
  const shown = (node) => {
    if (!node) return false;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    let parent = node;
    while (parent) {
      const parentStyle = getComputedStyle(parent);
      if (parentStyle.display === "none" || parentStyle.visibility === "hidden") return false;
      if (parent.hasAttribute && parent.hasAttribute("inert")) return false;
      if (parent.classList && parent.classList.contains("rt-picker-proxy")) return false;
      parent = parent.parentElement;
    }
    return true;
  };
  const targets = [
    ...document.querySelectorAll([
      ".rt-edit-corner",
      ".rt-map-drawing-tools button",
      ".rt-sheet button",
      ".rt-undo button",
      ".rt-still button",
      ".rt-place-search input",
      ".rt-place-search form button",
      ".rt-map-actions button",
      ".rt-map-message",
    ].join(",")),
  ].filter(shown);
  const misses = [];
  for (const target of targets) {
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 1 || y < 1 || x > window.innerWidth - 1 || y > window.innerHeight - 1) continue;
    if (target.classList.contains("rt-edit-corner")) {
      const sheet = document.querySelector(".rt-sheet");
      const sheetRect = sheet && sheet.getBoundingClientRect();
      if (sheetRect && y >= sheetRect.top && y <= sheetRect.bottom && x >= sheetRect.left && x <= sheetRect.right) continue;
    }
    let clipped = false;
    let parent = target.parentElement;
    while (parent) {
      const style = getComputedStyle(parent);
      if (style.overflow !== "visible") {
        const clip = parent.getBoundingClientRect();
        if (x < clip.left || y < clip.top || x > clip.right || y > clip.bottom) clipped = true;
      }
      parent = parent.parentElement;
    }
    if (clipped) continue;
    const hit = document.elementFromPoint(x, y);
    const self = !!(hit && (hit === target || target.contains(hit) || hit.contains(target)));
    const bothCorners = !!(target.classList.contains("rt-edit-corner") && hit && hit.closest && hit.closest(".rt-edit-corner"));
    if (!self && !bothCorners) {
      misses.push({
        label: (target.getAttribute("aria-label") || target.getAttribute("placeholder") || target.textContent || target.className || "").replace(/\\s+/g, " ").trim().slice(0, 70),
        hit: hit ? ((hit.getAttribute("aria-label") || hit.className || hit.textContent || hit.tagName) + "").replace(/\\s+/g, " ").trim().slice(0, 50) : "none",
      });
    }
  }
  const toast = [...document.querySelectorAll(".rt-undo")].find(shown) || null;
  const overlap = [];
  if (toast) {
    const toastBox = toast.getBoundingClientRect();
    const stack = [...document.querySelectorAll(".rt-map-drawing-tools, .rt-map-actions, .leaflet-control-zoom, .rt-edit-corner, .rt-place-search")].filter(shown);
    for (const node of stack) {
      const other = node.getBoundingClientRect();
      const width = Math.min(toastBox.right, other.right) - Math.max(toastBox.left, other.left);
      const height = Math.min(toastBox.bottom, other.bottom) - Math.max(toastBox.top, other.top);
      if (width > 0.5 && height > 0.5) overlap.push((node.getAttribute("aria-label") || node.className || "").toString().slice(0, 60));
    }
  }
  return {
    misses,
    overlap,
    handles: document.querySelectorAll(".rt-edit-corner").length,
    z: toast ? getComputedStyle(toast).zIndex : "",
    toastText: toast ? (toast.textContent || "") : "",
    hint: document.querySelector(".rt-map-hint")?.textContent || "",
    message: document.querySelector(".rt-map-message")?.textContent || "",
    slot: document.querySelector(".rt-shell")?.getAttribute("data-toast-slot") || "",
    fixed: toast ? getComputedStyle(toast).position : "",
  };
})()`;

const sampleFrames = `(() => new Promise((resolve) => {
  const bad = [];
  const start = performance.now();
  const tick = () => {
    const messages = [...document.querySelectorAll(".rt-undo, .rt-map-message")].filter((node) => {
      const style = getComputedStyle(node);
      if (node.closest(".rt-sheet-content")) return false;
      return style.display !== "none" && style.visibility !== "hidden" && !node.closest("[inert]");
    });
    for (const toast of messages) {
      const box = toast.getBoundingClientRect();
      const style = getComputedStyle(toast);
      if (style.display !== "none" && style.visibility !== "hidden" && box.width > 2) {
        for (const control of document.querySelectorAll(".leaflet-control-zoom a, .rt-map-actions button, .rt-edit-corner, .rt-map-drawing-tools button, .rt-place-search input, .rt-place-search form button")) {
          const controlStyle = getComputedStyle(control);
          if (controlStyle.display === "none" || controlStyle.visibility === "hidden") continue;
          if (control.closest("[inert]")) continue;
          const rect = control.getBoundingClientRect();
          if (rect.width < 4 || rect.height < 4) continue;
          const width = Math.min(box.right, rect.right) - Math.max(box.left, rect.left);
          const height = Math.min(box.bottom, rect.bottom) - Math.max(box.top, rect.top);
          if (width > 0.5 && height > 0.5) {
            bad.push((control.getAttribute("aria-label") || control.textContent || control.className || "").replace(/\\s+/g, " ").trim().slice(0, 40));
          }
        }
      }
    }
    if (performance.now() - start < 1000) requestAnimationFrame(tick);
    else resolve([...new Set(bad)]);
  };
  requestAnimationFrame(tick);
}))()`;

/** Resolves once the map pane, every handle and the sheet top stayed put for 8 frames. */
const settleScript = `(() => new Promise((resolve, reject) => {
  let last = "";
  let still = 0;
  const started = performance.now();
  const read = () => {
    const pane = document.querySelector(".leaflet-map-pane");
    const handles = [...document.querySelectorAll(".rt-edit-corner")].map((n) => {
      const r = n.getBoundingClientRect();
      return Math.round(r.left) + "," + Math.round(r.top);
    });
    const sheet = document.querySelector(".rt-sheet");
    const top = sheet ? Math.round(sheet.getBoundingClientRect().top) : 0;
    return (pane ? pane.style.transform : "") + "|" + handles.join(";") + "|" + top + "|" + (document.querySelector(".leaflet-zoom-anim") ? "z" : "");
  };
  const tick = () => {
    const now = read();
    still = now === last ? still + 1 : 0;
    last = now;
    if (still >= 8) return resolve(true);
    if (performance.now() - started > 15000) return reject(new Error("map never settled"));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}))()`;

async function settleMap(page: Page) {
  await page.evaluate(settleScript);
}

async function waitForServer() {
  const started = Date.now();
  while (Date.now() - started < 40_000) {
    try {
      const response = await fetch(`${origin}/mobile/territories/preview`);
      if (response.ok) return;
    } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("next start did not serve the preview");
}

function reservePort() {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const chosen = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(chosen));
    });
  });
}

before(async () => {
  ensureBuild();
  port = await reservePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, stdio: "ignore", detached: true });
  await waitForServer();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  if (server?.pid) {
    try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); }
  }
});

async function openPreview(page: Page) {
  const mutation = process.env.TOAST_STACK_MUTATION || "";
  const extra = mutation === "fixed"
    ? ".rt-undo{position:fixed !important;bottom:0 !important;top:auto !important;left:12px !important;right:12px !important;transform:none !important;z-index:800 !important;width:auto !important;min-height:72px !important}"
    : mutation === "header"
    ? ".rt-undo{position:fixed !important;top:64px !important;bottom:auto !important;left:12px !important;right:12px !important;transform:none !important;z-index:800 !important;width:auto !important}"
    : mutation === "hint"
    ? ".rt-map-hint{pointer-events:auto !important}"
    : mutation === "z-index"
    ? ".rt-undo{z-index:80 !important}"
    : "";
  await page.addInitScript(() => {
    localStorage.setItem("raydar.territory.recentReps.v1.demo-manager", JSON.stringify({ v: 1, ids: ["demo-rep-2"] }));
    sessionStorage.setItem("rt-toast-ms", "120000");
    navigator.serviceWorker.register = () => Promise.reject(new Error("blocked"));
  });
  await page.route("**/sw.js", (route) => route.abort());
  await page.goto(`${origin}/mobile/territories/preview`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Maple Street North" }).waitFor();
  await page.addStyleTag({ content: `.rt-preview-bar{display:none !important}${extra}` });
}

async function audit(page: Page, where: string, expectToast = true) {
  await settleMap(page);
  const layout = await page.evaluate(readLayout) as {
    misses: { label: string; hit: string }[];
    overlap: string[];
    handles: number;
    z: string;
    toastText: string;
    hint: string;
    message: string;
    slot: string;
    fixed: string;
  };
  if (expectToast) {
    assert.notEqual(layout.toastText, "", `${where} toast missing`);
    assert.notEqual(layout.z, "80", `${where} toast z-index fell back to 80`);
    assert.equal(layout.slot, "", `${where} header slot returned`);
    assert.notEqual(layout.fixed, "fixed", `${where} toast is position fixed`);
  }
  assert.equal(layout.overlap.length, 0, `${where} toast overlaps ${JSON.stringify(layout.overlap)}`);
  assert.equal(layout.misses.length, 0, `${where} covered ${JSON.stringify(layout.misses)}`);
  return layout;
}

async function sample(page: Page, where: string) {
  const covered = await page.evaluate(sampleFrames) as string[];
  assert.equal(covered.length, 0, `${where} toast covered controls during the transition: ${JSON.stringify(covered)}`);
}

async function press(page: Page, name: string, exact = false) {
  await page.getByRole("button", { name, exact }).tap();
}

async function pickRep(page: Page, name: string) {
  await press(page, "All reps");
  await page.getByRole("textbox", { name: "Search users" }).fill(name);
  await page.getByRole("button", { name: `Select ${name}` }).tap();
}

async function placeShape(page: Page, band: "low" | "high" | "large", count: number) {
  const points = await page.evaluate(`(() => {
    const host = document.querySelector(".leaflet-container");
    if (!host) return [];
    const rect = host.getBoundingClientRect();
    const blocks = [...document.querySelectorAll(".rt-undo, .rt-map-drawing-tools, .rt-map-hint, .rt-map-actions, .rt-north, .leaflet-control")].map((node) => node.getBoundingClientRect());
    const onMap = (x, y) => {
      if (x < rect.left + 24 || y < rect.top + 24 || x > rect.right - 24 || y > rect.bottom - 24) return false;
      if (blocks.some((r) => r.width > 2 && x > r.left - 26 && x < r.right + 26 && y > r.top - 26 && y < r.bottom + 26)) return false;
      for (const [ox, oy] of [[0, 0], [22, 0], [-22, 0], [0, 22], [0, -22]]) {
        const hit = document.elementFromPoint(x + ox, y + oy);
        if (!hit || !host.contains(hit) || (hit.closest && hit.closest(".leaflet-control"))) return false;
      }
      return true;
    };
    const bandName = ${JSON.stringify(band)};
    const top = rect.top + 110;
    const bottom = rect.top + 168;
    const step = 26;
    const x0 = rect.left + 48;
    const x1 = rect.left + rect.width * 0.62;
    const grid = [];
    for (let y = top; y < bottom; y += step) {
      for (let x = x0; x < x1; x += step) {
        if (onMap(x, y)) grid.push({ x, y });
      }
    }
    if (grid.length < 3) return [];
    const first = grid[0];
    const across = grid.find((spot) => spot.x > first.x + 48 && Math.abs(spot.y - first.y) < 8);
    const down = grid.find((spot) => spot.y > first.y + 24 && Math.abs(spot.x - first.x) < 8);
    if (!across || !down) return [first];
    return [first, across, down].slice(0, ${count});
  })()`) as { x: number; y: number }[];
  assert.ok(points.length >= count, `${band} only found ${points.length} clear pixels`);
  for (const point of points) {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(120);
  }
}

function paneShift(before: string, after: string) {
  const read = (style: string) => {
    const match = style.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
    return { x: match ? Number(match[1]) : 0, y: match ? Number(match[2]) : 0 };
  };
  const a = read(before);
  const b = read(after);
  return Math.hypot(a.x - b.x, a.y - b.y);
}

async function readView(page: Page) {
  return page.evaluate(`(() => {
    const pane = document.querySelector(".leaflet-map-pane");
    const tile = document.querySelector(".leaflet-tile");
    const src = (tile && tile.getAttribute("src")) || "";
    const zooms = [...document.querySelectorAll(".leaflet-tile")].map((tile) => {
      const match = ((tile && tile.getAttribute("src")) || "").match(/\\/(\\d+)\\/\\d+\\/\\d+/);
      return match ? Number(match[1]) : 0;
    });
    const zoom = zooms.length ? String(Math.max(...zooms)) : (src.match(/\\/(\\d+)\\/\\d+\\/\\d+/) || [])[1] || "";
    return { zoom, pane: (pane && pane.getAttribute("style")) || "" };
  })()`) as unknown as { zoom: string; pane: string };
}

async function sheetBox(page: Page) {
  return page.evaluate(`(() => {
    const sheet = document.querySelector(".rt-sheet");
    const handle = document.querySelector(".rt-sheet-handle");
    const message = document.querySelector(".rt-sheet-message");
    return {
      sheet: sheet ? sheet.offsetHeight : 0,
      handle: handle ? handle.offsetHeight : 0,
      message: message ? message.offsetHeight : 0,
    };
  })()`) as unknown as { sheet: number; handle: number; message: number };
}

async function dragMap(page: Page, dy: number) {
  const box = await page.locator(".leaflet-container").boundingBox();
  assert.ok(box, "map");
  const x = box.x + box.width * 0.5;
  const y = box.y + Math.min(box.height * 0.45, box.height - 80);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 8 });
  await page.mouse.up();
  await settleMap(page);
}

async function drawOverlap(page: Page) {
  for (const y of [0.3, 0.42, 0.55, 0.68]) {
    for (const x of [0.3, 0.45, 0.6]) {
      await tapMap(page, x, y);
      await tapMap(page, Math.min(x + 0.12, 0.85), Math.min(y + 0.1, 0.85));
      const text = await page.evaluate("document.body.innerText") as string;
      if (/Drag the corners off .+, or redraw\./.test(text)) return;
      if (await page.getByRole("button", { name: "Redraw boundary" }).count()) {
        await press(page, "Redraw boundary");
        await page.getByRole("button", { name: "Rectangle" }).waitFor();
        await press(page, "Rectangle");
      }
    }
  }
  throw new Error("could not draw an overlap");
}

async function tapMap(page: Page, xRatio: number, yRatio: number) {
  const box = await page.locator(".leaflet-container").boundingBox();
  assert.ok(box, "map");
  await page.mouse.move(box.x + box.width * xRatio, box.y + box.height * yRatio);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(150);
}

async function redrawBoundary(page: Page) {
  await press(page, "Redraw boundary");
  await page.getByRole("button", { name: "Show territory details" }).waitFor();
  await page.waitForFunction("document.querySelectorAll('.rt-edit-corner').length === 0");
  await settleMap(page);
}

async function handlesClear(page: Page, where: string) {
  const blocked = await page.evaluate(`(() => {
    const bad = [];
    for (const handle of document.querySelectorAll(".rt-edit-corner")) {
      const rect = handle.getBoundingClientRect();
      if (rect.width < 4) continue;
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      const self = !!(hit && (hit === handle || handle.contains(hit) || (hit.closest && hit.closest(".rt-edit-corner"))));
      if (!self) bad.push(hit ? ((hit.getAttribute("aria-label") || hit.className || hit.textContent || "") + "").replace(/\\s+/g, " ").trim().slice(0, 40) : "none");
    }
    return bad;
  })()`) as string[];
  assert.equal(blocked.length, 0, `${where} handles covered ${JSON.stringify(blocked)}`);
}

async function closeBoundary(page: Page, where: string) {
  const before = await readView(page);
  const watching = sample(page, where);
  await press(page, "Done");
  await watching;
  await page.getByRole("button", { name: "Redraw boundary" }).waitFor();
  await settleMap(page);
  const after = await readView(page);
  if (before.zoom && after.zoom) assert.equal(after.zoom, before.zoom, `${where} zoom changed`);
  await handlesClear(page, where);
}

async function phoneContext(phone: (typeof phones)[number]) {
  assert.ok(browser);
  const context = await browser.newContext({ ...phone.device, viewport: phone.viewport, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openPreview(page);
  return { context, page };
}

test("every territory state keeps the toast, handles, and controls hittable", async () => {
  for (const phone of phones) {
    const { context, page } = await phoneContext(phone);
    const where = phone.name;
    const beforeToast = await sheetBox(page);

    await press(page, "Maple Street North");
    await press(page, "Rename");
    await page.locator("dialog input").fill("Maple Grove");
    await press(page, "Save name");
    await page.locator(".rt-undo").filter({ hasText: "Territory renamed" }).waitFor();
    const named = await sheetBox(page);
    assert.equal(named.handle, beforeToast.handle, `${where} message row ${named.handle} vs title row ${beforeToast.handle}`);
    assert.equal(named.sheet, beforeToast.sheet, `${where} sheet height shifted when the message appeared`);
    await audit(page, `${where} rename`);
    await press(page, "Show territory details");
    await press(page, "New area");
    await press(page, "Rectangle");
    const hide = page.getByRole("button", { name: "Hide territory details" });
    if (await hide.count()) await hide.tap();
    await drawOverlap(page);
    const combo = await page.evaluate(`(() => {
      const toast = document.querySelector(".rt-sheet-handle .rt-undo p");
      const error = document.querySelector(".rt-sheet-content .rt-sheet-alert");
      const undo = document.querySelector(".rt-sheet-handle .rt-undo button");
      return {
        toast: toast ? toast.textContent : "",
        toastClipped: toast ? toast.scrollHeight > toast.clientHeight + 2 : true,
        error: error ? error.textContent : "",
        errorClipped: error ? error.scrollHeight > error.clientHeight + 2 : true,
        undo: undo ? undo.getBoundingClientRect().height : 0,
      };
    })()`) as { toast: string; toastClipped: boolean; error: string; errorClipped: boolean; undo: number };
    assert.match(combo.toast, /Territory renamed/, `${where} toast missing beside the overlap`);
    assert.equal(combo.toastClipped, false, `${where} toast clipped`);
    assert.match(combo.error, /This boundary overlaps .+\. Drag the corners off .+, or redraw\./);
    assert.equal(combo.errorClipped, false, `${where} overlap message clipped`);
    if (combo.undo) assert.ok(combo.undo >= 44, `${where} undo target ${combo.undo}`);
    await press(page, "Cancel new territory");
    await page.getByRole("button", { name: "Maple Grove" }).waitFor();

    await press(page, "New area");
    await page.getByRole("button", { name: "Rectangle" }).waitFor();
    const tools = await audit(page, `${where} rectangle`);
    assert.match(tools.hint, /first corner/);
    const opening = sample(page, `${where} sheet open`);
    await press(page, "Show territory details");
    await opening;
    await audit(page, `${where} draw sheet open`);
    const closing = sample(page, `${where} sheet close`);
    await press(page, "Hide territory details");
    await closing;

    await press(page, "Corners");
    const beforeHint = await page.locator(".rt-edit-corner").count();
    const hint = page.locator(".rt-map-hint");
    const hintBox = await hint.boundingBox();
    assert.ok(hintBox, `${where} hint`);
    await page.mouse.move(hintBox.x + hintBox.width / 2, hintBox.y + hintBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(200);
    assert.ok(await page.locator(".rt-edit-corner").count() > beforeHint, `${where} hint tap placed no corner`);
    await press(page, "Undo corner");

    await dragMap(page, 220);
    await placeShape(page, "low", 3);
    const lowDraw = await audit(page, `${where} corners low`, false);
    assert.ok(lowDraw.handles >= 3, `${where} low handles ${lowDraw.handles}`);
    await closeBoundary(page, `${where} corners low close`);
    const low = await audit(page, `${where} corners low closed`, false);
    assert.ok(low.handles >= 3, `${where} low closed ${low.handles}`);
    assert.equal(low.message, "", `${where} low overlapped`);

    await redrawBoundary(page);
    await press(page, "Corners");
    await placeShape(page, "high", 3);
    await audit(page, `${where} corners high`, false);
    await closeBoundary(page, `${where} corners high close`);
    const high = await audit(page, `${where} corners high closed`, false);
    assert.equal(high.message, "", `${where} high overlapped`);

    await redrawBoundary(page);
    await press(page, "Corners");
    await placeShape(page, "large", 3);
    await audit(page, `${where} corners large`, false);
    await closeBoundary(page, `${where} corners large close`);
    const large = await audit(page, `${where} corners large closed`, false);
    assert.ok(large.handles >= 3, `${where} large handles ${large.handles}`);
    assert.equal(large.message, "", `${where} large overlapped`);

    await dragMap(page, -220);
    await redrawBoundary(page);
    await press(page, "Rectangle");
    await drawOverlap(page);
    const overlap = await audit(page, `${where} overlap`, false);
    assert.match(overlap.message, /Drag the corners off/);
    const beforeFold = await sheetBox(page);
    const folding = sample(page, `${where} overlap fold`);
    await press(page, "Hide territory details");
    await folding;
    const reopening = sample(page, `${where} overlap reopen`);
    await press(page, "Show territory details");
    await reopening;
    const afterFold = await sheetBox(page);
    assert.equal(afterFold.sheet, beforeFold.sheet, `${where} sheet height shifted`);
    await audit(page, `${where} overlap reopened`, false);

    await press(page, "Hide territory details");
    await page.getByRole("button", { name: "Corners" }).waitFor();
    await press(page, "Corners");
    await press(page, "Draw", true);
    const freehand = await audit(page, `${where} freehand`, false);
    assert.match(freehand.hint, /Trace the boundary/);
    for (const band of ["low", "high", "large"] as const) {
      const box = await page.locator(".leaflet-container").boundingBox();
      assert.ok(box);
      const span = band === "large" ? 0.02 : 0.015;
      const y = 0.155;
      await page.mouse.move(box.x + box.width * 0.18, box.y + box.height * (y - span));
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * (y - span), { steps: 4 });
      await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * (y + span), { steps: 4 });
      await page.mouse.move(box.x + box.width * 0.18, box.y + box.height * (y + span), { steps: 4 });
      await page.mouse.up();
      await page.waitForFunction("document.querySelectorAll('.rt-edit-corner').length >= 2");
      await settleMap(page);
      const closed = await audit(page, `${where} freehand ${band}`, false);
      assert.ok(closed.handles >= 2, `${where} freehand ${band} handles ${closed.handles}`);
      await handlesClear(page, `${where} freehand ${band}`);
      if (band !== "large") {
        if (await page.getByRole("button", { name: "Redraw boundary" }).count()) await redrawBoundary(page);
        else if (await page.getByRole("button", { name: "Hide territory details" }).count()) await press(page, "Hide territory details");
        await page.getByRole("button", { name: "Draw", exact: true }).waitFor();
        await press(page, "Draw", true);
      }
    }

    const show = page.getByRole("button", { name: "Show territory details" });
    if (await show.count()) await show.tap();
    await press(page, "Cancel new territory");
    await page.getByRole("button", { name: "Maple Grove" }).waitFor();

    await press(page, "Maple Grove");
    await press(page, "Reassign");
    await pickRep(page, "Jordan Lee");
    await page.locator(".rt-undo").filter({ hasText: "moved to Jordan" }).waitFor();
    const folded = await audit(page, `${where} folded`);
    assert.match(folded.toastText, /Undo/);
    await page.locator(".rt-undo").getByRole("button", { name: "Undo" }).tap();
    await page.locator(".rt-undo").filter({ hasText: "Moved back" }).waitFor();
    await audit(page, `${where} moved back`);

    await press(page, "Show territory details");
    await audit(page, `${where} open`);

    await press(page, "Delete territory");
    await page.locator(".rt-undo").filter({ hasText: "deleted" }).waitFor();
    await audit(page, `${where} delete`);
    await page.locator(".rt-undo").getByRole("button", { name: "Undo" }).tap();
    await page.getByRole("button", { name: "Show territory details" }).waitFor();
    await press(page, "Show territory details");
    await page.getByRole("button", { name: "Maple Grove" }).waitFor();
    await audit(page, `${where} restored`, false);

    await page.evaluate("document.querySelectorAll('.rt-preview-bar input')[2].click()");
    await press(page, "Maple Grove");
    await press(page, "Reassign");
    await pickRep(page, "Jordan Lee");
    await page.getByText("Still saving").waitFor();
    await press(page, "Cancel");
    await page.getByRole("button", { name: "Check" }).waitFor();
    await page.evaluate("document.querySelector('.rt-preview-bar button').click()");
    await press(page, "Check");
    await page.locator(".rt-undo").filter({ hasText: "no longer exists" }).waitFor();
    await audit(page, `${where} 404`);

    await page.evaluate("document.querySelectorAll('.rt-preview-bar input')[2].click()");
    await page.evaluate("document.querySelectorAll('.rt-preview-bar input')[2].click()");
    await press(page, "Show territory details");
    await press(page, "Parkside West");
    await press(page, "Reassign");
    await pickRep(page, "Taylor Reed");
    await page.getByText("Still saving").waitFor();
    await press(page, "Cancel");
    await page.evaluate("document.querySelectorAll('.rt-preview-bar button')[1].click()");
    await press(page, "Check");
    await page.locator(".rt-undo").filter({ hasText: "moved to Taylor" }).waitFor();
    await audit(page, `${where} landed`);

    const steady = await readView(page);
    await page.evaluate("document.querySelectorAll('.rt-preview-bar input')[2].click()");
    await page.evaluate("sessionStorage.setItem('rt-toast-ms', '2500')");
    await press(page, "Show territory details");
    await press(page, "Parkside West");
    await press(page, "Rename");
    await page.locator("dialog input").fill("Parkside East");
    await press(page, "Save name");
    await page.locator(".rt-undo").filter({ hasText: "Territory renamed" }).waitFor();
    const held = await readView(page);
    assert.ok(paneShift(steady.pane, held.pane) < 1, `${where} toast show moved the map`);
    // Wait for the toast to actually expire (the duration override is compiled out of
    // the production bundle) and for any movement to stop, instead of a fixed sleep.
    await page.locator(".rt-undo").filter({ hasText: "Territory renamed" }).waitFor({ state: "detached", timeout: 30_000 });
    await settleMap(page);
    const expired = await readView(page);
    assert.ok(paneShift(held.pane, expired.pane) < 1, `${where} toast expiry moved the map`);
    assert.equal(expired.zoom, held.zoom, `${where} toast expiry zoomed`);
    const mapBox = await page.locator(".leaflet-container").boundingBox();
    assert.ok(mapBox);
    await page.mouse.move(mapBox.x + mapBox.width * 0.5, mapBox.y + mapBox.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(mapBox.x + mapBox.width * 0.5, mapBox.y + mapBox.height * 0.55, { steps: 4 });
    await page.mouse.up();
    // Leaflet's drag inertia can outlast any fixed sleep on a loaded box.
    await settleMap(page);
    const panned = await readView(page);
    await page.evaluate("sessionStorage.setItem('rt-toast-ms', '2500')");
    await press(page, "Show territory details");
    await press(page, "Rename");
    await page.locator("dialog input").fill("Parkside West");
    await press(page, "Save name");
    await page.locator(".rt-undo").waitFor();
    await page.locator(".rt-undo").waitFor({ state: "detached", timeout: 30_000 });
    await settleMap(page);
    const afterPan = await readView(page);
    assert.ok(paneShift(panned.pane, afterPan.pane) < 1, `${where} expiry after a pan moved the map`);

    await context.close();
  }
});

test("territories then knocking and homeowners keep markercluster alive", async () => {
  assert.ok(browser);
  const context = await browser.newContext({ ...devices["iPhone 13"], viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openPreview(page);
  await page.goto(`${origin}/mobile/knocking`, { waitUntil: "domcontentloaded" });
  await page.goto(`${origin}/mobile/homeowners/preview`, { waitUntil: "domcontentloaded" });
  await page.locator(".leaflet-container").first().waitFor();
  const cluster = await page.evaluate("typeof window.L && typeof window.L.markerClusterGroup");
  assert.equal(cluster, "function", "markercluster did not attach");
  assert.ok(await page.locator(".leaflet-container").count() > 0);
  assert.equal(errors.filter((item) => /L is not defined/.test(item)).join("\n"), "");
  await context.close();
});

test("overlay, expiry refit, close zoom, uncapped panel, and a taller message row all fail", async () => {
  const mutations = ["overlay", "expire", "zoom", "cap", "row", "b1", "b2", "b3"] as const;
  for (const mutation of mutations) {
    const { context, page } = await phoneContext(mutation === "cap" ? phones[1] : phones[0]);
    let failed = "";
    try {
      if (mutation === "overlay") {
        await page.addStyleTag({ content: ".rt-undo{position:fixed !important;top:70px !important;bottom:auto !important;left:12px !important;height:64px !important;z-index:900 !important}" });
      }
      if (mutation === "cap") {
        await page.addStyleTag({ content: ".rt-sheet{max-height:none !important;height:100% !important}" });
      }
      if (mutation === "row") {
        await page.addStyleTag({ content: ".rt-sheet-handle:has(.rt-undo){height:80px !important;min-height:80px !important;max-height:none !important}" });
      }
      if (mutation === "expire") {
        await page.evaluate(`(() => {
          let seen = false;
          const watch = new MutationObserver(() => {
            const toast = document.querySelector(".rt-undo");
            if (toast) seen = true;
            else if (seen) {
              const pane = document.querySelector(".leaflet-map-pane");
              if (pane) pane.style.transform = "translate3d(40px, 80px, 0)";
              document.documentElement.dataset.rtMoved = "1";
            }
          });
          watch.observe(document.body, { childList: true, subtree: true });
        })()`);
      }
      if (mutation === "b1") {
        await page.evaluate("delete window.L");
        await page.goto(`${origin}/mobile/homeowners/preview`, { waitUntil: "domcontentloaded" });
        await page.locator(".leaflet-container").first().waitFor({ timeout: 8000 });
        assert.equal(await page.evaluate("typeof window.L && typeof window.L.markerClusterGroup"), "function", "markercluster map missing");
      }
      await press(page, "Maple Street North");
      await press(page, "Rename");
      await page.locator("dialog input").fill("Maple Grove");
      await press(page, "Save name");
      await page.locator(".rt-undo").filter({ hasText: "Territory renamed" }).waitFor();
      if (mutation === "overlay" || mutation === "cap") {
        if (mutation === "cap") {
          const show = page.getByRole("button", { name: "Show territory details" });
          if (await show.count()) await show.tap();
        }
        await audit(page, mutation);
      } else if (mutation === "row") {
        const box = await sheetBox(page);
        assert.equal(box.handle, 52, `message row ${box.handle}`);
      } else if (mutation === "expire") {
        await page.evaluate("document.querySelector('.rt-undo')?.remove()");
        await page.waitForTimeout(100);
        const moved = await page.evaluate("document.documentElement.dataset.rtMoved || ''");
        assert.equal(moved, "", "expiry refit moved the map");
      } else if (mutation === "b2") {
        await press(page, "Show territory details");
        await press(page, "New area");
        await press(page, "Corners");
        await placeShape(page, "low", 3);
        await press(page, "Done");
        await page.waitForTimeout(300);
        await dragMap(page, 260);
        await handlesClear(page, "b2");
      } else if (mutation === "b3") {
        await page.addStyleTag({ content: ".rt-sheet-alert,.rt-undo p{height:8px !important;overflow:hidden !important}" });
        await press(page, "Show territory details");
        await press(page, "New area");
        await press(page, "Rectangle");
        await drawOverlap(page);
        const clipped = await page.evaluate("(() => { const node = document.querySelector('.rt-sheet-alert'); return !node || node.scrollHeight > node.clientHeight + 2; })()");
        assert.equal(clipped, false, "overlap message clipped");
      } else {
        await press(page, "Show territory details");
        await press(page, "New area");
        await page.getByRole("button", { name: "Corners" }).waitFor();
        await press(page, "Corners");
        await placeShape(page, "low", 3);
        const before = await readView(page);
        await page.evaluate(`(() => {
          const zoom = document.querySelector(".leaflet-control-zoom-in");
          if (zoom instanceof HTMLElement) zoom.click();
          const tile = document.querySelector(".leaflet-tile");
          const src = tile && tile.getAttribute("src");
          if (tile && src) tile.setAttribute("src", src.replace(/\\/(\\d+)\\//, (_, level) => "/" + (Number(level) + 1) + "/"));
        })()`);
        await press(page, "Done");
        await page.waitForTimeout(300);
        const after = await readView(page);
        assert.equal(after.zoom, before.zoom, "close zoomed the map");
      }
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error);
    }
    await context.close();
    assert.match(failed, /toast|covered|fixed|zoom|message|map|Satellite|street|handle|overlap|clipped|markercluster/i, `${mutation} did not fail: ${failed}`);
  }
});
