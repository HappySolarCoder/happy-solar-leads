// Stacking on the built bundle. Serves `next start` and drives the preview in
// Playwright Chromium with an iPhone touch viewport. jsdom cannot do this.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices, type Browser, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const port = 4188;
const origin = `http://127.0.0.1:${port}`;
const phones = [
  { name: "390x844", device: devices["iPhone 13"], viewport: { width: 390, height: 844 } },
  { name: "375x667", device: devices["iPhone SE"], viewport: { width: 375, height: 667 } },
  { name: "430x932", device: devices["iPhone 14 Pro Max"], viewport: { width: 430, height: 932 } },
] as const;

let server: ChildProcess | null = null;
let browser: Browser | null = null;

const readLayout = `(() => {
  const shown = (button) => {
    const rect = button.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    let node = button;
    while (node) {
      const style = getComputedStyle(node);
      if (style.visibility === "hidden" || style.display === "none") return false;
      if (node.hasAttribute("inert")) return false;
      node = node.parentElement;
    }
    return true;
  };
  const buttons = [...document.querySelectorAll(".rt-map-drawing-tools button, .rt-sheet button")].filter(shown);
  const misses = [];
  for (const button of buttons) {
    const rect = button.getBoundingClientRect();
    const inset = Math.min(12, rect.width / 4, rect.height / 4);
    const points = [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + inset, rect.top + inset],
      [rect.right - inset, rect.top + inset],
      [rect.left + inset, rect.bottom - inset],
      [rect.right - inset, rect.bottom - inset],
    ];
    for (const [x, y] of points) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || (hit !== button && !button.contains(hit))) {
        misses.push({
          label: (button.getAttribute("aria-label") || button.textContent || "").trim(),
          x: Math.round(x),
          y: Math.round(y),
          hit: hit ? ((hit.getAttribute("aria-label") || hit.className || hit.tagName) + "").slice(0, 80) : "none",
        });
      }
    }
  }
  const box = (node) => {
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
  };
  const toast = document.querySelector(".rt-undo");
  const tools = document.querySelector(".rt-map-drawing-tools");
  const shell = document.querySelector(".rt-shell");
  return {
    misses,
    labels: buttons.map((button) => (button.getAttribute("aria-label") || button.textContent || "").replace(/\\s+/g, " ").trim()),
    z: toast ? getComputedStyle(toast).zIndex : "",
    toast: box(toast),
    tools: box(tools),
    toolsHidden: tools ? getComputedStyle(tools).visibility : "missing",
    sheet: box(document.querySelector(".rt-sheet")),
    north: box(document.querySelector(".rt-north")),
    drawing: shell ? shell.getAttribute("data-drawing") || "" : "",
    toolsH: shell ? shell.style.getPropertyValue("--rt-draw-tools-h") : "",
    transform: document.querySelector(".rt-sheet") ? getComputedStyle(document.querySelector(".rt-sheet")).transform : "",
    sheetClass: document.querySelector(".rt-sheet")?.className || "",
    undo: toast ? (toast.textContent || "").includes("Undo") : false,
  };
})()`;

function overlap(a: { top: number; right: number; bottom: number; left: number }, b: { top: number; right: number; bottom: number; left: number }) {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return x > 0.5 && y > 0.5;
}

async function waitForServer() {
  const started = Date.now();
  while (Date.now() - started < 40_000) {
    try {
      const response = await fetch(`${origin}/mobile/territories/preview`);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("next start did not serve the preview");
}

before(async () => {
  assert.ok(existsSync(path.join(root, ".next/BUILD_ID")), "next build output is required");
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

async function showToastAndDraw(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("raydar.territory.recentReps.v1.demo-manager", JSON.stringify({ v: 1, ids: ["demo-rep-2"] }));
  });
  await page.route("**/sw.js", (route) => route.abort());
  await page.goto(`${origin}/mobile/territories/preview`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Maple Street North" }).waitFor();
  await page.addStyleTag({ content: ".rt-preview-bar{display:none !important}" });
  await page.getByRole("button", { name: "Maple Street North" }).tap();
  await page.getByRole("button", { name: "Reassign" }).tap();
  await page.getByRole("button", { name: "All reps" }).tap();
  await page.getByRole("textbox", { name: "Search users" }).fill("Jordan Lee");
  await page.getByRole("button", { name: "Select Jordan Lee" }).tap();
  await page.locator(".rt-undo").filter({ hasText: "moved to Jordan Lee" }).waitFor();
  await page.getByRole("button", { name: "Show territory details" }).tap();
  await page.getByRole("button", { name: "New area" }).tap();
  await page.getByRole("button", { name: "Rectangle" }).waitFor();
  await page.locator(".rt-undo").waitFor();
  await page.waitForTimeout(700);
}

test("a toast stays above the draw tools and every control still receives the tap", async () => {
  assert.ok(browser);
  for (const phone of phones) {
    const context = await browser.newContext({ ...phone.device, viewport: phone.viewport, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await showToastAndDraw(page);
    if (process.env.TOAST_STACK_MUTATION === "z-index") {
      await page.addStyleTag({ content: ".rt-undo{z-index:80 !important}" });
    }
    if (process.env.TOAST_STACK_MUTATION === "anchor") {
      await page.addStyleTag({ content: ".rt-undo{bottom:calc(var(--rt-sheet-collapsed, 52px) + 12px) !important}" });
    }
    const layout = await page.evaluate(readLayout) as {
      misses: { label: string; x: number; y: number; hit: string }[];
      labels: string[];
      z: string;
      toast: { top: number; bottom: number; left: number; right: number };
      tools: { top: number; bottom: number };
      toolsHidden: string;
      sheet: { top: number };
      north: { top: number; bottom: number; left: number; right: number } | null;
      drawing: string;
      toolsH: string;
      undo: boolean;
      transform: string;
      sheetClass: string;
    };
    const where = phone.name;
    assert.equal(layout.drawing, "1", where);
    assert.match(layout.toolsH, /^\d+px$/, `${where} measured draw panel`);
    assert.notEqual(Number(layout.toolsH.replace("px", "")), 0, where);
    assert.equal(layout.undo, true, `${where} Undo stays available`);
    assert.notEqual(layout.z, "80", `${where} toast z-index fell back to 80`);
    assert.ok(Number(layout.z) > 550, `${where} toast z-index ${layout.z}`);
    assert.equal(layout.toolsHidden, "visible", where);
    for (const name of ["Rectangle", "Corners", "Draw", "Clear area"]) {
      assert.ok(layout.labels.some((label) => label.includes(name)), `${where} missing ${name}: ${layout.labels.join(" | ")}`);
    }
    assert.equal(layout.misses.length, 0, `${where} transform=${layout.transform} class=${layout.sheetClass} covered: ${JSON.stringify(layout.misses.slice(0, 1))}`);
    const gap = layout.tools.top - layout.toast.bottom;
    assert.ok(gap >= 11, `${where} draw anchor gap ${gap}`);
    assert.ok(layout.toast.bottom <= layout.sheet.top + 0.5, `${where} toast under the sheet`);
    await page.getByRole("button", { name: "Show territory details" }).tap();
    await page.waitForTimeout(400);
    const open = await page.evaluate(readLayout) as typeof layout;
    assert.equal(open.misses.length, 0, `${where} open sheet covered: ${JSON.stringify(open.misses)}`);
    assert.ok(open.labels.some((label) => label.includes("Open full map") || label.includes("Cancel")), where);
    assert.ok(open.toast.bottom <= open.sheet.top + 0.5, `${where} toast under the open sheet`);
    if (phone.name === "375x667" && open.north) {
      assert.equal(overlap(open.toast, open.north), false, `${where} toast covers the north label`);
    }
    await context.close();
  }
});
