// Built-bundle handle-reach audit for 14.43. Builds when .next is older than the
// layout sources, serves `next start` on an ephemeral port, and drives the
// territory preview with iPhone touch emulation. Every wait is condition-based.
//
// Covers:
// - B2: a Rectangle, Freehand and Corners boundary drawn low on the map is
//   moved on close so every .rt-edit-corner hits itself, sits >=16px above the
//   open sheet and >=16px inside the map.
// - The ghost tap: the compatibility click from the corner-closing tap lands
//   where "Redraw boundary" opens and must not clear the boundary.
// - The hint pill is fully visible beside the Satellite + locate group.
// - The overlap case: handles clear with the sheet open, after fold + reopen,
//   the copy is actionable and its Redraw button clears the boundary.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices, type Browser, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sources = [
  "app/mobile/mobile.css",
  "app/mobile/territories/TerritoryWorkspace.tsx",
  "app/mobile/territories/TerritorySheet.tsx",
  "app/mobile/territories/TerritoryMap.tsx",
  "app/mobile/territories/drawing.ts",
  "app/mobile/territories/assignFlow.ts",
  "app/mobile/territories/preview/page.tsx",
  "app/mobile/_lib/release.json",
];
const phones = [
  { name: "375x667", device: devices["iPhone SE"], viewport: { width: 375, height: 667 } },
  { name: "390x844", device: devices["iPhone 13"], viewport: { width: 390, height: 844 } },
  { name: "430x932", device: devices["iPhone 14 Pro Max"], viewport: { width: 430, height: 932 } },
] as const;
type Phone = (typeof phones)[number];
type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

let origin = "";
let server: ChildProcess | null = null;
let browser: Browser | null = null;

function ensureBuild() {
  const newest = Math.max(...sources.map((file) => statSync(path.join(root, file)).mtimeMs));
  const built = path.join(root, ".next/BUILD_ID");
  if (existsSync(built) && statSync(built).mtimeMs + 1000 >= newest) return;
  const result = spawnSync("npx", ["next", "build"], { cwd: root, stdio: "inherit" });
  if (result.status !== 0) throw new Error("next build failed; refusing to test a stale bundle");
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

async function waitForServer() {
  const started = Date.now();
  while (Date.now() - started < 60_000) {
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
  const port = await reservePort();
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

async function phoneContext(phone: Phone, init?: () => void) {
  assert.ok(browser);
  const context = await browser.newContext({ ...phone.device, viewport: phone.viewport, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  // tsx (esbuild keepNames) wraps named inner functions in __name(); give the page a no-op.
  await page.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
  await page.addInitScript(() => {
    localStorage.setItem("raydar.territory.recentReps.v1.demo-manager", JSON.stringify({ v: 1, ids: ["demo-rep-2"] }));
    navigator.serviceWorker.register = () => Promise.reject(new Error("blocked"));
    // Record every click that reaches the window, before any app capture listener.
    const w = window as unknown as { __clicks: { t: number; target: string; inSheet: boolean }[] };
    w.__clicks = [];
    window.addEventListener("click", (event) => {
      const el = event.target instanceof Element ? event.target : null;
      const button = el?.closest("button");
      w.__clicks.push({
        t: performance.now(),
        target: (button?.textContent || el?.className || "").toString().replace(/\s+/g, " ").trim().slice(0, 40),
        inSheet: !!el?.closest(".rt-sheet"),
      });
    }, true);
  });
  if (init) await page.addInitScript(init);
  await page.route("**/sw.js", (route) => route.abort());
  await page.goto(`${origin}/mobile/territories/preview`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Maple Street North" }).waitFor();
  await page.addStyleTag({ content: ".rt-preview-bar{display:none !important}" });
  return { context, page };
}

async function press(page: Page, name: string, exact = false) {
  await page.getByRole("button", { name, exact }).tap();
}

async function box(page: Page, selector: string): Promise<Box | null> {
  return page.evaluate((sel) => {
    const node = document.querySelector(sel);
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, selector);
}

/** Resolves once the map pane and every handle stayed put for 8 animation frames. */
async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    let last = "";
    let still = 0;
    const started = performance.now();
    const read = () => {
      const pane = document.querySelector(".leaflet-map-pane") as HTMLElement | null;
      const handles = [...document.querySelectorAll(".rt-edit-corner")].map((n) => {
        const r = n.getBoundingClientRect();
        return `${Math.round(r.left)},${Math.round(r.top)}`;
      });
      const sheet = document.querySelector(".rt-sheet")?.getBoundingClientRect().top ?? 0;
      return `${pane?.style.transform || ""}|${handles.join(";")}|${Math.round(sheet)}|${document.querySelector(".leaflet-zoom-anim") ? "z" : ""}`;
    };
    const tick = () => {
      const now = read();
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= 8) return resolve();
      if (performance.now() - started > 15_000) return reject(new Error("map never settled"));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}

async function mapBox(page: Page) {
  const map = await box(page, ".rt-map");
  assert.ok(map, "map");
  return map;
}

/** Drag the map with the mouse and wait for the inertia to stop. */
async function dragMap(page: Page, fromY: number, toY: number) {
  const map = await mapBox(page);
  const x = map.left + map.width * 0.5;
  await page.mouse.move(x, map.top + map.height * fromY);
  await page.mouse.down();
  await page.mouse.move(x, map.top + map.height * toY, { steps: 10 });
  await page.mouse.up();
  await settle(page);
}

async function sheetOpen(page: Page) {
  await page.getByRole("button", { name: "Hide territory details" }).waitFor();
}

async function cornerCount(page: Page) {
  return page.locator(".rt-edit-corner").count();
}

/** Open-sheet top, measured in list mode where the sheet is open. */
async function openSheetTop(page: Page) {
  await press(page, "Maple Street North");
  await sheetOpen(page);
  await settle(page);
  const sheet = await box(page, ".rt-sheet");
  assert.ok(sheet, "sheet");
  return sheet.top;
}

/** Start a new area with the given tool on an empty stretch of map (territories dragged off the top). */
async function startDrawing(page: Page, tool: "Rectangle" | "Corners" | "Draw") {
  await press(page, "New area");
  await page.getByRole("button", { name: "Rectangle" }).waitFor();
  await press(page, tool, tool === "Draw");
  await page.locator(".rt-map-hint").waitFor();
}

async function clearedTop(page: Page) {
  // Move the seeded territories well above the view so a low shape never overlaps.
  await dragMap(page, 0.7, 0.1);
  await dragMap(page, 0.7, 0.1);
}

async function lowBand(page: Page, sheetTop: number) {
  const map = await mapBox(page);
  const tools = await box(page, ".rt-map-drawing-tools");
  assert.ok(tools, "draw tools");
  // Low: below where the open sheet's top will be, above the folded draw tools.
  const top = Math.max(sheetTop + 24, map.top + map.height * 0.45);
  const bottom = tools.top - 30;
  assert.ok(bottom - top >= 40, `low band too thin ${top}..${bottom}`);
  return { map, top, bottom, tools };
}

async function tap(page: Page, x: number, y: number) {
  await page.touchscreen.tap(Math.round(x), Math.round(y));
}

type Reach = { count: number; bad: string[]; sheetTop: number };
async function reach(page: Page): Promise<Reach> {
  return page.evaluate(() => {
    const sheet = document.querySelector(".rt-sheet")!.getBoundingClientRect();
    const map = document.querySelector(".rt-map")!.getBoundingClientRect();
    const bad: string[] = [];
    const handles = [...document.querySelectorAll(".rt-edit-corner")];
    handles.forEach((handle, i) => {
      const r = handle.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === handle || handle.contains(hit))) {
        bad.push(`#${i} hit ${hit ? (hit.getAttribute("aria-label") || hit.className || hit.tagName).toString().slice(0, 40) : "none"}`);
      }
      if (r.bottom > sheet.top - 16) bad.push(`#${i} bottom ${Math.round(r.bottom)} vs sheet ${Math.round(sheet.top)}`);
      if (r.left < map.left + 16 || r.right > map.right - 16 || r.top < map.top + 16) {
        bad.push(`#${i} edge ${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)} map ${Math.round(map.left)},${Math.round(map.top)},${Math.round(map.right)}`);
      }
    });
    return { count: handles.length, bad, sheetTop: sheet.top };
  });
}

async function assertReach(page: Page, where: string, min: number) {
  await settle(page);
  const result = await reach(page);
  assert.ok(result.count >= min, `${where}: ${result.count} handles`);
  assert.deepEqual(result.bad, [], `${where}: handles not reachable`);
}

/** The hint pill must sit inside the map and not intersect any map control. */
async function assertHintClear(page: Page, where: string) {
  const result = await page.evaluate(() => {
    const hint = document.querySelector(".rt-map-hint");
    if (!hint) return { text: "", bad: ["no hint"] };
    const h = hint.getBoundingClientRect();
    const map = document.querySelector(".rt-map")!.getBoundingClientRect();
    const bad: string[] = [];
    if (h.width < 40 || h.height < 16) bad.push(`tiny ${h.width}x${h.height}`);
    if (h.left < map.left || h.right > map.right || h.top < map.top || h.bottom > map.bottom) bad.push("outside map");
    const others = [...document.querySelectorAll(".rt-map-actions, .leaflet-control-zoom, .rt-north, .rt-pan-draw, .rt-map-drawing-tools, .rt-sheet")];
    for (const node of others) {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const w = Math.min(h.right, r.right) - Math.max(h.left, r.left);
      const v = Math.min(h.bottom, r.bottom) - Math.max(h.top, r.top);
      if (w > 0.5 && v > 0.5) bad.push(`covers ${(node.getAttribute("aria-label") || node.className).toString().slice(0, 40)}`);
    }
    // Nothing paints over the pill: every element stacked above it at its corners
    // and centre is the pill itself or its text. The pill is pointer-events:none,
    // so hit-test it briefly as a normal element.
    const pill = hint as HTMLElement;
    const before = pill.style.pointerEvents;
    pill.style.setProperty("pointer-events", "auto", "important");
    const cx = (h.left + h.right) / 2;
    const cy = (h.top + h.bottom) / 2;
    // Edge midpoints (the 12px rounded corners are not hit-testable) and the centre.
    for (const [x, y] of [[h.left + 2, cy], [h.right - 2, cy], [cx, h.top + 2], [cx, h.bottom - 2], [h.left + 14, h.top + 4], [h.right - 14, h.bottom - 4], [cx, cy]]) {
      const stack = document.elementsFromPoint(x, y);
      const at = stack.indexOf(hint);
      if (at < 0) bad.push(`not at ${Math.round(x)},${Math.round(y)}`);
      else if (stack.slice(0, at).some((node) => !hint.contains(node))) bad.push(`under ${(stack[0].className || stack[0].tagName).toString().slice(0, 30)}`);
    }
    pill.style.pointerEvents = before;
    return { text: hint.textContent || "", bad };
  });
  assert.deepEqual(result.bad, [], `${where}: hint "${result.text}" hidden`);
  return result.text;
}

async function redrawBoundary(page: Page) {
  await press(page, "Redraw boundary");
  await page.getByRole("button", { name: "Show territory details" }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".rt-edit-corner").length === 0);
}

async function cancelNew(page: Page) {
  const show = page.getByRole("button", { name: "Show territory details" });
  if (await show.count()) await show.tap();
  await press(page, "Cancel new territory");
  await page.getByRole("button", { name: "New area" }).waitFor();
}

/**
 * A tall rectangle (from below the hint row down to just above the folded draw
 * tools) that overlaps a seeded territory, closed by touch taps. It reaches well
 * under the open sheet's top. Walks a grid of first corners until the overlap shows.
 */
async function drawLargeOverlap(page: Page) {
  const map = await mapBox(page);
  const tools = await box(page, ".rt-map-drawing-tools");
  assert.ok(tools, "draw tools");
  // Clear of the zoom buttons and hint row on top and the folded draw tools below.
  const bottom = tools.top - 24;
  for (const dy of [0, 40, 80, 120]) {
    for (const fx of [0.22, 0.34, 0.46]) {
      const y = map.top + 124 + dy;
      if (bottom - y < 120) continue;
      await tap(page, map.left + map.width * fx, y);
      await page.waitForFunction(() => document.querySelectorAll(".rt-edit-corner").length === 1);
      await tap(page, map.left + map.width * Math.min(fx + 0.4, 0.86), bottom);
      await page.waitForFunction(() => !!document.querySelector(".rt-sheet-alert") || !!document.querySelector(".rt-boundary-summary button") && /Redraw boundary/.test(document.querySelector(".rt-boundary-summary button")!.textContent || ""));
      if (await page.locator(".rt-sheet-alert").count()) return;
      await redrawBoundary(page);
    }
  }
  throw new Error("could not draw an overlapping rectangle");
}

/** Ghost-tap close: corner one, then corner two exactly where "Redraw boundary" opens. */
async function ghostClose(page: Page, redrawAt: { x: number; y: number }, band: { map: Box; top: number }) {
  const first = { x: band.map.left + band.map.width * 0.22, y: Math.min(redrawAt.y - 50, band.top) };
  await tap(page, first.x, first.y);
  await page.waitForFunction(() => document.querySelectorAll(".rt-edit-corner").length === 1);
  const mark = await page.evaluate(() => performance.now());
  await tap(page, redrawAt.x, redrawAt.y);
  // Wait for the compatibility click from that tap to be dispatched.
  await page.waitForFunction((since) => {
    const w = window as unknown as { __clicks: { t: number }[] };
    return w.__clicks.some((c) => c.t >= since);
  }, mark);
  await settle(page);
  const clicks = await page.evaluate((since) => (window as unknown as { __clicks: { t: number; target: string; inSheet: boolean }[] }).__clicks.filter((c) => c.t >= since), mark);
  return { clicks, corners: await cornerCount(page) };
}

for (const phone of phones) {
  test(`${phone.name}: low rectangle, freehand and corners close with every handle reachable`, async () => {
    const { context, page } = await phoneContext(phone);
    try {
      const where = phone.name;
      const sheetTop = await openSheetTop(page);
      await startDrawing(page, "Rectangle");
      await clearedTop(page);
      const hint = await assertHintClear(page, `${where} rectangle hint`);
      assert.match(hint, /first corner/);

      // Rectangle low, closed by a real touch tap.
      let band = await lowBand(page, sheetTop);
      await tap(page, band.map.left + band.map.width * 0.28, band.top);
      await page.waitForFunction(() => document.querySelectorAll(".rt-edit-corner").length === 1);
      await assertHintClear(page, `${where} rectangle 1 corner`);
      await tap(page, band.map.left + band.map.width * 0.66, band.bottom);
      await sheetOpen(page);
      await page.getByRole("button", { name: "Redraw boundary" }).waitFor();
      await assertReach(page, `${where} rectangle low`, 4);
      assert.equal(await page.locator(".rt-sheet-alert").count(), 0, `${where} rectangle overlapped`);

      // Ghost tap: close the next rectangle with the tap where Redraw sits.
      const redraw = await box(page, ".rt-boundary-summary button");
      assert.ok(redraw, "redraw button");
      const redrawAt = { x: redraw.left + redraw.width / 2, y: redraw.top + redraw.height / 2 };
      await redrawBoundary(page);
      band = await lowBand(page, sheetTop);
      // On a short phone Redraw opens where the folded draw tools sit, so no corner
      // can be tapped there. Close as low as the map allows instead; the click then
      // still lands inside the freshly opened sheet.
      const onRedraw = redrawAt.y < band.tools.top - 24;
      const closeAt = onRedraw ? redrawAt : { x: redrawAt.x, y: band.tools.top - 24 };
      const ghost = await ghostClose(page, closeAt, band);
      assert.ok(
        ghost.clicks.some((c) => c.inSheet && (!onRedraw || /Redraw/.test(c.target))),
        `${where} ghost click did not land on ${onRedraw ? "Redraw" : "the sheet"}: ${JSON.stringify(ghost.clicks)}`,
      );
      assert.equal(ghost.corners, 4, `${where} ghost click cleared the rectangle`);
      await page.getByRole("button", { name: "Redraw boundary" }).waitFor();
      await assertReach(page, `${where} rectangle after ghost`, 4);
      await redrawBoundary(page);

      // Freehand low.
      await press(page, "Draw", true);
      assert.match(await assertHintClear(page, `${where} freehand hint`), /Trace the boundary/);
      band = await lowBand(page, sheetTop);
      const x0 = band.map.left + band.map.width * 0.22;
      const x1 = band.map.left + band.map.width * 0.7;
      await page.mouse.move(x0, band.top);
      await page.mouse.down();
      await page.mouse.move(x1, band.top, { steps: 6 });
      await page.mouse.move(x1, band.bottom, { steps: 6 });
      await page.mouse.move(x0, band.bottom, { steps: 6 });
      await page.mouse.move(x0, band.top + 6, { steps: 6 });
      await page.mouse.up();
      await sheetOpen(page);
      await page.getByRole("button", { name: "Redraw boundary" }).waitFor();
      await assertReach(page, `${where} freehand low`, 3);
      await redrawBoundary(page);

      // Corners low.
      await press(page, "Corners");
      band = await lowBand(page, sheetTop);
      for (const [fx, y] of [[0.25, band.top], [0.7, band.top], [0.7, band.bottom], [0.25, band.bottom]] as const) {
        const before = await cornerCount(page);
        await tap(page, band.map.left + band.map.width * fx, y);
        await page.waitForFunction((n) => document.querySelectorAll(".rt-edit-corner").length === n + 1, before);
      }
      await press(page, "Done");
      await sheetOpen(page);
      await page.getByRole("button", { name: "Redraw boundary" }).waitFor();
      await assertReach(page, `${where} corners low`, 4);
      await cancelNew(page);
    } finally {
      await context.close();
    }
  });

  test(`${phone.name}: overlap keeps handles reachable through fold and reopen, and Redraw clears it`, async () => {
    const { context, page } = await phoneContext(phone);
    try {
      const where = phone.name;
      await openSheetTop(page);
      await startDrawing(page, "Rectangle");
      await drawLargeOverlap(page);
      const alert = page.locator(".rt-sheet-alert");
      const text = (await alert.textContent()) || "";
      assert.match(text, /This boundary overlaps .+\. Drag the corners off .+, or redraw\./, `${where} copy: ${text}`);
      assert.doesNotMatch(text, /Adjust it/);
      await sheetOpen(page);
      assert.match(await assertHintClear(page, `${where} overlap hint`), /4 corners • rectangle ready/);
      await assertReach(page, `${where} overlap open`, 4);

      await press(page, "Hide territory details");
      await page.getByRole("button", { name: "Show territory details" }).waitFor();
      await settle(page);
      await press(page, "Show territory details");
      await sheetOpen(page);
      await assertReach(page, `${where} overlap reopened`, 4);

      const redraw = page.locator(".rt-sheet-alert-row").getByRole("button", { name: "Redraw", exact: true });
      const target = await redraw.boundingBox();
      assert.ok(target && target.height >= 44, `${where} Redraw target ${target?.height}`);
      await redraw.tap();
      await page.waitForFunction(() => document.querySelectorAll(".rt-edit-corner").length === 0);
      assert.equal(await page.locator(".rt-sheet-alert").count(), 0, `${where} overlap message stayed after Redraw`);
      await page.getByRole("button", { name: "Rectangle" }).waitFor();
      assert.match(await assertHintClear(page, `${where} after Redraw`), /first corner/);
    } finally {
      await context.close();
    }
  });
}

test("negative control: without the click guard the ghost tap wipes the rectangle", async () => {
  // Drop every capture-phase window click listener the app adds after load.
  const { context, page } = await phoneContext(phones[1], () => {
    const add = window.addEventListener.bind(window);
    let armed = false;
    window.addEventListener("load", () => { armed = true; });
    (window as unknown as { addEventListener: typeof window.addEventListener }).addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      const capture = options === true || (typeof options === "object" && options?.capture);
      if (armed && type === "click" && capture) return;
      add(type, fn, options);
    }) as typeof window.addEventListener;
  });
  try {
    const sheetTop = await openSheetTop(page);
    await startDrawing(page, "Rectangle");
    await clearedTop(page);
    let band = await lowBand(page, sheetTop);
    // Mouse taps here: their click targets the map, so this first close cannot be wiped.
    for (const [fx, y] of [[0.28, band.top], [0.66, band.bottom]] as const) {
      await page.mouse.move(band.map.left + band.map.width * fx, y);
      await page.mouse.down();
      await page.mouse.up();
    }
    await page.getByRole("button", { name: "Redraw boundary" }).waitFor();
    await settle(page);
    const redraw = await box(page, ".rt-boundary-summary button");
    assert.ok(redraw);
    const redrawAt = { x: redraw.left + redraw.width / 2, y: redraw.top + redraw.height / 2 };
    await redrawBoundary(page);
    band = await lowBand(page, sheetTop);
    const ghost = await ghostClose(page, redrawAt, band);
    assert.ok(ghost.clicks.some((c) => c.inSheet && /Redraw/.test(c.target)), `click missed Redraw: ${JSON.stringify(ghost.clicks)}`);
    assert.equal(ghost.corners, 0, "without the guard the ghost click should have cleared the boundary");
  } finally {
    await context.close();
  }
});
