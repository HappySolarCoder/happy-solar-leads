// Real CSS layout: Playwright Chromium loads app/mobile/mobile.css and compares
// bounding rects. jsdom does not apply this stylesheet's transforms.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = readFileSync(path.join(root, "app/mobile/mobile.css"), "utf8");

const viewports = [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
  { width: 430, height: 932 },
] as const;

const toasts = [
  {
    name: "Undo",
    html: `<div class="rt-undo" role="status" data-toast="undo"><p>Maple Street North moved to Jordan Lee</p><div class="rt-undo-actions"><button type="button" class="rt-undo-button">Undo</button></div></div>`,
  },
  {
    name: "outcome-only",
    html: `<div class="rt-undo" role="status" data-toast="outcome"><p>That area no longer exists.</p></div>`,
  },
  {
    name: "Moved back",
    html: `<div class="rt-undo" role="status" data-toast="moved"><p>Moved back · 4 pins</p></div>`,
  },
] as const;

function pageHtml(toastHtml: string, collapsed: boolean) {
  const bodyClass = collapsed ? "rt-body rt-details-collapsed" : "rt-body";
  const sheetClass = collapsed ? "rt-panel rt-sheet is-collapsed" : "rt-panel rt-sheet";
  return `<!doctype html><html><head><style>${css}</style><style>html,body{margin:0;height:100%}</style></head><body>
<div class="raydar-mobile"><div class="rt-shell">
<header class="rt-header"><h1>Territories</h1></header>
<div class="${bodyClass}">
<section class="rt-map-section">
<div class="rt-place-search"><form><input aria-label="Search"><button type="button">Search</button></form></div>
<div class="rt-map-wrap"><div class="rt-map"></div>
<button class="rt-pan-draw" type="button">Pan</button>
</div>
</section>
<section class="${sheetClass}" aria-label="Territory controls"><button class="rt-sheet-handle" type="button">Team territories</button><div class="rt-sheet-content">Details</div></section>
</div>
${toastHtml}
</div></div></body></html>`;
}

type Box = { top: number; right: number; bottom: number; left: number };

function rowsUnder(toast: Box, other: Box) {
  const overlapX = Math.min(toast.right, other.right) - Math.max(toast.left, other.left);
  if (overlapX <= 0) return 0;
  return Math.min(toast.bottom, other.bottom) - Math.max(toast.top, other.top);
}

const measureScript = `(() => {
  const box = (node) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
      hidden: style.visibility === "hidden" || style.display === "none" || style.pointerEvents === "none",
    };
  };
  const toast = document.querySelector(".rt-undo");
  const sheet = document.querySelector(".rt-sheet");
  if (!toast || !sheet) throw new Error("missing toast or sheet");
  const controls = [...document.querySelectorAll(".rt-pan-draw, .rt-place-search")]
    .map((node) => ({ name: node.className, ...box(node) }));
  return { toast: box(toast), sheet: box(sheet), controls, text: toast.textContent || "" };
})()`;

async function measure(page: Page) {
  return page.evaluate(measureScript) as Promise<{
    toast: Box;
    sheet: Box;
    controls: Array<Box & { name: string; hidden: boolean }>;
    text: string;
  }>;
}

test("territory toasts sit above the sheet at phone sizes", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      for (const collapsed of [true, false]) {
        for (const toast of toasts) {
          await page.setContent(pageHtml(toast.html, collapsed), { waitUntil: "load" });
          const layout = await measure(page);
          const where = `${toast.name} ${collapsed ? "collapsed" : "expanded"} ${viewport.width}x${viewport.height}`;
          assert.match(layout.text, new RegExp(toast.name === "Undo" ? "moved to Jordan Lee" : toast.name === "Moved back" ? "Moved back" : "no longer exists"));
          const underSheet = rowsUnder(layout.toast, layout.sheet);
          assert.ok(underSheet <= 0, `${where}: ${underSheet}px of the toast is under the sheet (toast ${layout.toast.top}-${layout.toast.bottom}, sheet ${layout.sheet.top}-${layout.sheet.bottom})`);
          for (const control of layout.controls) {
            if (control.hidden) continue;
            const under = rowsUnder(layout.toast, control);
            assert.ok(under <= 0, `${where}: toast covers ${control.name} by ${under}px`);
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
});
