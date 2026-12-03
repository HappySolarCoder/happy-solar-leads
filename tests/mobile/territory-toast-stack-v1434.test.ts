// Built-bundle stacking audit. Builds when .next is missing or older than the toast sources,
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
  "app/mobile/territories/toastAnchor.ts",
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
    if (rect.width < 2 || rect.height < 2) return false;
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
  const box = (node) => {
    let rect = node.getBoundingClientRect();
    let parent = node.parentElement;
    while (parent) {
      const style = getComputedStyle(parent);
      if (style.overflow !== "visible") {
        const clip = parent.getBoundingClientRect();
        const left = Math.max(rect.left, clip.left);
        const top = Math.max(rect.top, clip.top);
        const right = Math.min(rect.right, clip.right);
        const bottom = Math.min(rect.bottom, clip.bottom);
        rect = { left, top, right, bottom, width: right - left, height: bottom - top };
      }
      parent = parent.parentElement;
    }
    return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width, height: rect.height };
  };
  const targets = [
    ...document.querySelectorAll(".rt-edit-corner, .rt-map-drawing-tools button, .rt-sheet button, .rt-undo button, .rt-map-hint, .rt-map-message"),
  ].filter(shown);
  const toast = [...document.querySelectorAll(".rt-undo")].find(shown) || null;
  const toastBox = toast ? box(toast) : null;
  const misses = [];
  for (const target of targets) {
    const rect = box(target);
    if (rect.width < 8 || rect.height < 8) continue;
    const handle = target.classList.contains("rt-edit-corner");
    if (handle && toastBox) {
      const width = Math.min(toastBox.right, rect.right) - Math.max(toastBox.left, rect.left);
      const height = Math.min(toastBox.bottom, rect.bottom) - Math.max(toastBox.top, rect.top);
      if (width > 0.5 && height > 0.5) {
        misses.push({ label: "vertex handle", hit: "toast-overlap" });
      }
    }
    const inset = Math.min(8, rect.width / 4, rect.height / 4);
    const points = handle
      ? [[rect.left + rect.width / 2, rect.top + rect.height / 2]]
      : [
          [rect.left + rect.width / 2, rect.top + rect.height / 2],
          [rect.left + inset, rect.top + inset],
          [rect.right - inset, rect.top + inset],
          [rect.left + inset, rect.bottom - inset],
          [rect.right - inset, rect.bottom - inset],
        ];
    for (const [x, y] of points) {
      if (x < 1 || y < 1 || x > window.innerWidth - 1 || y > window.innerHeight - 1) continue;
      const hit = document.elementFromPoint(x, y);
      const toastHit = !!(hit && hit.closest && hit.closest(".rt-undo"));
      const own = !!(target.closest && target.closest(".rt-undo"));
      const self = hit && (hit === target || target.contains(hit));
      if (own ? !self : toastHit) {
        misses.push({
          label: (target.getAttribute("aria-label") || target.className || target.textContent || "").trim().slice(0, 60),
          x: Math.round(x), y: Math.round(y),
          hit: hit ? ((hit.getAttribute("aria-label") || hit.className || hit.textContent || hit.tagName) + "").trim().slice(0, 40) : "none",
        });
      }
    }
  }
  const stack = [...document.querySelectorAll(".rt-sheet, .rt-map-drawing-tools, .rt-map-hint, .rt-map-message")].filter(shown);
  const overlap = [];
  if (toast) {
    const toastBox = box(toast);
    for (const node of stack) {
      const other = box(node);
      const width = Math.min(toastBox.right, other.right) - Math.max(toastBox.left, other.left);
      const height = Math.min(toastBox.bottom, other.bottom) - Math.max(toastBox.top, other.top);
      if (width > 0.5 && height > 0.5) overlap.push({ name: node.className, width: Math.round(width), height: Math.round(height) });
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
    labels: targets.map((node) => (node.getAttribute("aria-label") || node.textContent || node.className || "").replace(/\\s+/g, " ").trim().slice(0, 40)),
    slot: document.querySelector(".rt-shell")?.getAttribute("data-toast-slot") || "stack",
  };
})()`;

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

async function tapMap(page: Page, xRatio: number, yRatio: number) {
  const box = await page.locator(".leaflet-container").boundingBox();
  assert.ok(box, "map");
  const x = box.x + box.width * xRatio;
  const y = box.y + box.height * yRatio;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(200);
}

async function audit(page: Page, where: string) {
  if (process.env.TOAST_STACK_MUTATION === "z-index") {
    await page.addStyleTag({ content: ".rt-undo{z-index:80 !important}" });
  }
  if (process.env.TOAST_STACK_MUTATION === "anchor") {
    await page.addStyleTag({ content: ".rt-undo{bottom:calc(0.56 * (100% - 60px) + 12px) !important; top:auto !important}" });
  }
  if (process.env.TOAST_STACK_MUTATION === "observer") {
    await page.addStyleTag({ content: ".rt-undo{bottom:64px !important; top:auto !important}" });
  }
  const layout = await page.evaluate(readLayout) as {
    misses: { label: string; hit: string }[];
    overlap: { name: string }[];
    handles: number;
    z: string;
    toastText: string;
    hint: string;
    message: string;
    labels: string[];
    slot: string;
  };
  assert.notEqual(layout.toastText, "", `${where} toast missing`);
  assert.notEqual(layout.z, "80", `${where} toast z-index fell back to 80`);
  assert.ok(Number(layout.z) > 550, `${where} z ${layout.z}`);
  assert.equal(layout.overlap.length, 0, `${where} slot=${layout.slot} toast overlaps ${JSON.stringify(layout.overlap)}`);
  assert.equal(layout.misses.length, 0, `${where} slot=${layout.slot} covered ${JSON.stringify(layout.misses)}`);
  return layout;
}

async function openPreview(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("raydar.territory.recentReps.v1.demo-manager", JSON.stringify({ v: 1, ids: ["demo-rep-2"] }));
  });
  await page.route("**/sw.js", (route) => route.abort());
  await page.goto(`${origin}/mobile/territories/preview`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Maple Street North" }).waitFor();
  await page.addStyleTag({ content: ".rt-preview-bar{display:none !important}" });
}

test("a toast clears every bottom surface, handle, hint and button", async () => {
  assert.ok(browser);
  for (const phone of phones) {
    const context = await browser.newContext({ ...phone.device, viewport: phone.viewport, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openPreview(page);
    const where = phone.name;

    await page.getByRole("button", { name: "Maple Street North" }).tap();
    await page.getByRole("button", { name: "Rename" }).tap();
    const input = page.locator("dialog input");
    await input.fill("Maple Grove");
    await page.getByRole("button", { name: "Save name" }).tap();
    await page.locator(".rt-undo").filter({ hasText: "Territory renamed" }).waitFor();
    await page.waitForTimeout(400);
    await audit(page, `${where} rename`);

    await page.getByRole("button", { name: "Show territory details" }).tap();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Maple Grove" }).tap();
    await page.getByRole("button", { name: "Reassign" }).tap();
    await page.getByRole("button", { name: "All reps" }).tap();
    await page.getByRole("textbox", { name: "Search users" }).fill("Jordan Lee");
    await page.getByRole("button", { name: "Select Jordan Lee" }).tap();
    await page.locator(".rt-undo").filter({ hasText: "moved to Jordan" }).waitFor();
    await page.waitForTimeout(500);
    const folded = await audit(page, `${where} folded`);
    assert.equal(folded.toastText.includes("Undo"), true, `${where} Undo stays`);
    await page.locator(".rt-undo").getByRole("button", { name: "Undo" }).tap();
    await page.locator(".rt-undo").filter({ hasText: "Moved back" }).waitFor();
    await page.waitForTimeout(400);
    await audit(page, `${where} moved back`);
    await page.getByRole("button", { name: "Show territory details" }).tap();
    await page.waitForTimeout(400);
    await audit(page, `${where} open`);

    await page.getByRole("button", { name: "New area" }).tap();
    await page.getByRole("button", { name: "Rectangle" }).waitFor();
    await page.waitForTimeout(400);
    const tools = await audit(page, `${where} rectangle tools`);
    assert.match(tools.hint, /first corner|opposite corner/);

    await page.getByRole("button", { name: "Corners" }).tap();
    const spots = await page.evaluate(`(() => {
      const map = document.querySelector(".leaflet-container");
      if (!map) return [];
      const rect = map.getBoundingClientRect();
      const spots = [];
      for (let y = rect.top + 90; y < rect.bottom - 16 && spots.length < 4; y += 28) {
        for (let x = rect.left + 36; x < rect.right - 36 && spots.length < 4; x += 48) {
          const hit = document.elementFromPoint(x, y);
          if (hit && map.contains(hit) && !(hit.closest && hit.closest(".rt-undo, .rt-map-drawing-tools, .leaflet-control, .rt-edit-corner, .rt-map-hint, .rt-sheet"))) {
            spots.push({ x, y });
          }
        }
      }
      return spots;
    })()`) as { x: number; y: number }[];
    for (const spot of spots) {
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(160);
    }
    assert.ok(await page.locator(".rt-edit-corner").count() >= 3, `${where} could not place corners`);
    const corners = await audit(page, `${where} corners`);
    assert.ok(corners.handles >= 3, `${where} handles ${corners.handles}`);

    await page.getByRole("button", { name: "Done" }).tap();
    await page.waitForTimeout(900);
    const closed = await audit(page, `${where} boundary`);
    assert.ok(closed.handles >= 3, `${where} closed handles ${closed.handles}`);
    const redraw = page.getByRole("button", { name: "Redraw boundary" });
    if (await redraw.count()) await redraw.tap();
    await page.getByRole("button", { name: "Draw", exact: true }).tap();
    const map = await page.locator(".leaflet-container").boundingBox();
    assert.ok(map);
    await page.mouse.move(map.x + map.width * 0.35, map.y + map.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(map.x + map.width * 0.55, map.y + map.height * 0.45, { steps: 6 });
    await page.mouse.move(map.x + map.width * 0.55, map.y + map.height * 0.6, { steps: 6 });
    await page.mouse.move(map.x + map.width * 0.35, map.y + map.height * 0.6, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1000);
    const freehand = await audit(page, `${where} freehand`);
    assert.ok(freehand.handles >= 2, `${where} freehand handles ${freehand.handles}`);

    await context.close();
  }
});
