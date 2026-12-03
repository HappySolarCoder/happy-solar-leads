// Built-bundle stacking audit. Builds when .next is older than the layout sources,
// then serves `next start` and drives the preview with iPhone touch.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices, type Browser, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const port = 4188;
const origin = `http://127.0.0.1:${port}`;
const sources = [
  "app/mobile/mobile.css",
  "app/mobile/territories/TerritoryWorkspace.tsx",
  "app/mobile/territories/TerritorySheet.tsx",
  "app/mobile/territories/TerritoryMap.tsx",
  "app/mobile/territories/drawing.ts",
  "app/mobile/territories/undoAction.ts",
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
    const stack = [...document.querySelectorAll(".rt-sheet, .rt-map-drawing-tools, .rt-map-hint, .rt-map-message, .rt-place-search, .rt-map-actions, .rt-edit-corner")].filter(shown);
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
    const toast = document.querySelector(".rt-undo");
    if (toast) {
      const box = toast.getBoundingClientRect();
      const style = getComputedStyle(toast);
      if (style.display !== "none" && style.visibility !== "hidden" && box.width > 2) {
        for (const control of document.querySelectorAll(".rt-sheet button, .rt-map-drawing-tools button, .rt-place-search input, .rt-place-search form button, .rt-map-actions button, .rt-edit-corner")) {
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

before(async () => {
  ensureBuild();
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
    navigator.serviceWorker.register = () => Promise.reject(new Error("blocked"));
  });
  await page.route("**/sw.js", (route) => route.abort());
  await page.goto(`${origin}/mobile/territories/preview`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Maple Street North" }).waitFor();
  await page.addStyleTag({ content: `.rt-preview-bar{display:none !important}${extra}` });
}

async function audit(page: Page, where: string, expectToast = true) {
  await page.waitForTimeout(240);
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

async function placeShape(page: Page, lat: number, lng: number, zoom: number, count: number) {
  const points = await page.evaluate(`(() => {
    const host = document.querySelector(".leaflet-container");
    const map = host && host.__rtMap;
    if (!map) return [];
    map.setView([${lat}, ${lng}], ${zoom}, { animate: false });
    const rect = host.getBoundingClientRect();
    const blocks = [...document.querySelectorAll(".rt-undo, .rt-map-drawing-tools, .rt-map-hint, .rt-map-actions, .rt-north")].map((node) => node.getBoundingClientRect());
    const onMap = (x, y) => {
      if (x < rect.left + 24 || y < rect.top + 24 || x > rect.right - 24 || y > rect.bottom - 24) return false;
      if (blocks.some((r) => r.width > 2 && x > r.left - 26 && x < r.right + 26 && y > r.top - 26 && y < r.bottom + 26)) return false;
      for (const [ox, oy] of [[0, 0], [22, 0], [-22, 0], [0, 22], [0, -22]]) {
        const hit = document.elementFromPoint(x + ox, y + oy);
        if (!hit || !host.contains(hit) || (hit.closest && hit.closest(".leaflet-control"))) return false;
      }
      return true;
    };
    const spots = [];
    for (let y = rect.top + 36; y < rect.bottom - 36 && spots.length < ${count}; y += 56) {
      for (let x = rect.left + 36; x < rect.right - 36 && spots.length < ${count}; x += 70) {
        if (onMap(x, y) && spots.every((spot) => Math.hypot(spot.x - x, spot.y - y) > 50)) spots.push({ x, y });
      }
    }
    return spots;
  })()`) as { x: number; y: number }[];
  assert.ok(points.length >= count, `only ${points.length} clear pixels near ${lat},${lng}`);
  for (const point of points) {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(120);
  }
}

async function place(page: Page, lat: number, lng: number) {
  const point = await page.evaluate(`(() => {
    const host = document.querySelector(".leaflet-container");
    const map = host && host.__rtMap;
    if (!map) return null;
    map.setView([${lat}, ${lng}], Math.max(map.getZoom(), 15), { animate: false });
    const projected = map.latLngToContainerPoint([${lat}, ${lng}]);
    const rect = host.getBoundingClientRect();
    const blocks = [...document.querySelectorAll(".rt-undo, .rt-map-drawing-tools, .rt-map-hint, .rt-map-actions, .rt-north")].map((node) => node.getBoundingClientRect());
    const onMap = (x, y) => {
      if (x < rect.left + 24 || y < rect.top + 24 || x > rect.right - 24 || y > rect.bottom - 24) return false;
      if (blocks.some((r) => r.width > 2 && x > r.left - 24 && x < r.right + 24 && y > r.top - 24 && y < r.bottom + 24)) return false;
      for (const [ox, oy] of [[0, 0], [22, 0], [-22, 0], [0, 22], [0, -22]]) {
        const hit = document.elementFromPoint(x + ox, y + oy);
        if (!hit || !host.contains(hit) || (hit.closest && hit.closest(".rt-edit-corner, .leaflet-control"))) return false;
      }
      return true;
    };
    const spots = [];
    for (const dy of [0, 24, -24, 48, -48, 80, -80, 120, -120, 160, -160]) {
      for (const dx of [0, -36, 36, -72, 72]) {
        const x = rect.left + projected.x + dx;
        const y = rect.top + projected.y + dy;
        if (onMap(x, y)) spots.push({ x, y });
      }
    }
    return spots[0] || null;
  })()`) as { x: number; y: number } | null;
  assert.ok(point, `no clear map pixel near ${lat},${lng}`);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(150);
}

async function redrawBoundary(page: Page) {
  await press(page, "Redraw boundary");
  await page.getByRole("button", { name: "Show territory details" }).waitFor();
  await page.waitForTimeout(250);
}

async function closeBoundary(page: Page, where: string) {
  const watching = sample(page, where);
  await press(page, "Done");
  await watching;
  await page.waitForTimeout(250);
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

    await press(page, "Maple Street North");
    await press(page, "Rename");
    await page.locator("dialog input").fill("Maple Grove");
    await press(page, "Save name");
    await page.locator(".rt-undo").filter({ hasText: "Territory renamed" }).waitFor();
    await audit(page, `${where} rename`);

    await press(page, "Show territory details");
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

    await placeShape(page, 43.132, -77.59, 16, 3);
    const lowDraw = await audit(page, `${where} corners low`, false);
    assert.ok(lowDraw.handles >= 3, `${where} low handles ${lowDraw.handles}`);
    await closeBoundary(page, `${where} corners low close`);
    const low = await audit(page, `${where} corners low closed`, false);
    assert.ok(low.handles >= 3, `${where} low closed ${low.handles}`);
    assert.equal(low.message, "", `${where} low overlapped`);

    await redrawBoundary(page);
    await press(page, "Corners");
    await placeShape(page, 43.176, -77.6, 16, 3);
    await audit(page, `${where} corners high`, false);
    await closeBoundary(page, `${where} corners high close`);
    const high = await audit(page, `${where} corners high closed`, false);
    assert.equal(high.message, "", `${where} high overlapped`);

    await redrawBoundary(page);
    await press(page, "Corners");
    await placeShape(page, 43.15, -77.45, 14, 3);
    await audit(page, `${where} corners large`, false);
    await closeBoundary(page, `${where} corners large close`);
    const large = await audit(page, `${where} corners large closed`, false);
    assert.ok(large.handles >= 3, `${where} large handles ${large.handles}`);
    assert.equal(large.message, "", `${where} large overlapped`);

    await redrawBoundary(page);
    await press(page, "Rectangle");
    await place(page, 43.161, -77.612);
    await place(page, 43.156, -77.606);
    await page.locator(".rt-map-message").filter({ hasText: "Adjust it" }).waitFor();
    const overlap = await audit(page, `${where} overlap`, false);
    assert.match(overlap.message, /Adjust it/);

    await press(page, "Corners");
    await press(page, "Draw", true);
    const freehand = await audit(page, `${where} freehand`, false);
    assert.match(freehand.hint, /Trace the boundary/);
    for (const [band, lat] of [["low", 43.132], ["high", 43.176], ["large", 43.15]] as const) {
      const box = await page.evaluate(`(() => {
        const host = document.querySelector(".leaflet-container");
        const map = host.__rtMap;
        map.panTo([${lat}, -77.59], { animate: false });
        const rect = host.getBoundingClientRect();
        return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
      })()`) as { x: number; y: number; w: number; h: number };
      const span = band === "large" ? 0.28 : 0.08;
      await page.mouse.move(box.x + box.w * 0.35, box.y + box.h * (0.5 - span));
      await page.mouse.down();
      await page.mouse.move(box.x + box.w * 0.62, box.y + box.h * (0.5 - span), { steps: 4 });
      await page.mouse.move(box.x + box.w * 0.62, box.y + box.h * (0.5 + span), { steps: 4 });
      await page.mouse.move(box.x + box.w * 0.35, box.y + box.h * (0.5 + span), { steps: 4 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      const closed = await audit(page, `${where} freehand ${band}`, false);
      assert.ok(closed.handles >= 2, `${where} freehand ${band} handles ${closed.handles}`);
      if (band !== "large") {
        if (await page.getByRole("button", { name: "Redraw boundary" }).count()) await redrawBoundary(page);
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

    await context.close();
  }
});

test("a fixed toast, a header slot, stripped padding, an armed hint, and z-index 80 all fail", async () => {
  const mutations = ["fixed", "header", "padding", "hint", "z-index"] as const;
  for (const mutation of mutations) {
    const previous = process.env.TOAST_STACK_MUTATION;
    process.env.TOAST_STACK_MUTATION = mutation === "padding" ? "" : mutation;
    const { context, page } = await phoneContext(phones[0]);
    let failed = "";
    try {
      if (mutation === "padding") {
        await page.waitForFunction("window.L && window.L.Map");
        await page.evaluate(`(() => {
          const original = window.L.Map.prototype.fitBounds;
          window.L.Map.prototype.fitBounds = function (bounds, options) {
            const next = Object.assign({}, options, { paddingTopLeft: [0, 0], paddingBottomRight: [0, 0], padding: [0, 0] });
            return original.call(this, bounds, next);
          };
        })()`);
      }
      await press(page, "Maple Street North");
      await press(page, "Rename");
      await page.locator("dialog input").fill("Maple Grove");
      await press(page, "Save name");
      await page.locator(".rt-undo").filter({ hasText: "Territory renamed" }).waitFor();
      if (mutation === "hint") {
        await press(page, "Show territory details");
        await press(page, "New area");
        await press(page, "Corners");
        const before = await page.locator(".rt-edit-corner").count();
        const box = await page.locator(".rt-map-hint").boundingBox();
        assert.ok(box);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(250);
        assert.ok(await page.locator(".rt-edit-corner").count() > before, "hint still places a corner");
      } else if (mutation === "padding") {
        await press(page, "Show territory details");
        await press(page, "New area");
        await page.getByRole("button", { name: "Corners" }).waitFor();
        await page.waitForTimeout(300);
        await press(page, "Corners");
        await placeShape(page, 43.132, -77.59, 16, 3);
        await press(page, "Done");
        await page.waitForTimeout(400);
        await audit(page, "padding");
      } else {
        await audit(page, mutation);
      }
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error);
    }
    await context.close();
    if (previous === undefined) delete process.env.TOAST_STACK_MUTATION;
    else process.env.TOAST_STACK_MUTATION = previous;
    assert.match(failed, /toast|covered|hint|z-index|fixed|overlap|slot|handle|corner|Adjust|padding/i, `${mutation} did not fail the audit: ${failed}`);
  }
});
