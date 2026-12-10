import { chromium } from '/workspace/sched-mgr-1202/repo-main/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const OUT = '/workspace/sched-mgr-1202/screenshots-keep/web-ux';
const results = { before: {}, after: {}, notes: [] };
const browser = await chromium.launch();
const ctxOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: false };

async function open(url) {
  const context = await browser.newContext(ctxOpts);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__taps = 0; window.__keys = 0;
    document.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') window.__taps++; }, true);
    document.addEventListener('keydown', () => { window.__keys++; }, true);
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.leaflet-container', { timeout: 60000 });
  await page.waitForTimeout(2500);
  return { page, context, errors };
}
const counters = (page) => page.evaluate(() => ({ taps: window.__taps, keys: window.__keys }));
const reset = (page) => page.evaluate(() => { window.__taps = 0; window.__keys = 0; });
const shot = (page, dir, name) => page.screenshot({ path: `${OUT}/${dir}/${name}.png` });

async function mapBox(page) { return page.locator('.leaflet-container').first().boundingBox(); }
async function drawLoop(page, { radius = 110, steps = 48, jitter = 0 } = {}) {
  const b = await mapBox(page); const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  const pt = (i) => { const a = (i / steps) * Math.PI * 2; const r = radius + (jitter ? Math.sin(a * 60) * jitter : 0); return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; };
  const [x0, y0] = pt(0);
  await page.mouse.move(x0, y0); await page.mouse.down();
  for (let i = 1; i <= steps; i++) { const [x, y] = pt(i); await page.mouse.move(x, y, { steps: 2 }); }
  await page.mouse.up();
}
async function tapPolygon(page) {
  await page.waitForTimeout(900);
  const pts = await page.evaluate(() => {
    const p = document.querySelector('path.leaflet-interactive'); const r = p.getBoundingClientRect(); const out = [];
    for (let dy = 0.1; dy < 0.95; dy += 0.05) for (let dx = 0.1; dx < 0.95; dx += 0.05) {
      const x = r.left + r.width * dx, y = r.top + r.height * dy;
      if (document.elementFromPoint(x, y) === p) out.push([x, y]);
    }
    return out;
  });
  if (!pts.length) throw new Error('no free point on the polygon');
  const order = [Math.floor(pts.length / 2), ...pts.map((_, i) => i)];
  for (const i of order.slice(0, 12)) {
    await page.evaluate(() => window.__taps--); // a retry of the same intended tap is not a second tap
    await page.evaluate(() => window.__taps++);
    await page.touchscreen.tap(pts[i][0], pts[i][1]);
    try { await page.waitForSelector('[id^=delete-territory-]', { timeout: 900 }); return; } catch { await page.evaluate(() => { window.__taps--; document.querySelector('.leaflet-popup-close-button')?.click(); }); }
  }
  throw new Error('polygon popup never opened');
}
const tap = (loc) => loc.tap();

// ---------------- BEFORE (49cea7b markup + old LeadMap) ----------------
{
  const { page, context, errors } = await open('http://localhost:3218/qa-before');
  await shot(page, 'before', '1-map');
  await reset(page);
  await tap(page.getByRole('button', { name: 'Assignments' }));
  await shot(page, 'before', '2-assignments-default-is-remove-mode');
  await tap(page.getByRole('button', { name: 'Assign Territory' }));
  await tap(page.locator('select'));          // open the native picker
  await page.locator('select').selectOption({ label: 'Ben Carter' }); await page.evaluate(() => { window.__taps++; }); // choosing the option is a second tap
  await shot(page, 'before', '3-assign-to-select-rep-picked');
  await tap(page.getByRole('button', { name: 'Draw', exact: true }));
  await drawLoop(page);
  await page.waitForSelector('[role=status]');
  results.before.assign = await counters(page); results.before.assign.sequence = 'Assignments, Assign Territory, Assign To select (open + choose = 2), Draw, then outline gesture';
  await shot(page, 'before', '4-after-save-no-undo');
  await reset(page);
  page.once('dialog', async (d) => { results.before.deleteConfirmText = d.message(); await d.accept(); });
  await tapPolygon(page);
  await page.waitForSelector('[id^=delete-territory-]', { timeout: 8000 }).catch(async () => { await page.screenshot({ path: '/tmp/dbg-before.png' }); throw new Error('no popup'); });
  await shot(page, 'before', '5-delete-popup');
  let dialogs = 0; page.on('dialog', () => { dialogs++; });
  await tap(page.locator('[id^=delete-territory-]'));
  await page.waitForTimeout(800);
  const c = await counters(page);
  results.before.delete = { taps: c.taps + 1, keys: c.keys, sequence: 'tap area, Delete, native confirm OK (1 tap, counted by hand). No Undo.' };
  results.before.transfer = 'not available on web before this PR (no UI)';
  results.before.undo = 'not available';
  results.before.errors = errors;
  await context.close();
}

// ---------------- AFTER ----------------
{
  const { page, context, errors } = await open('http://localhost:3217/qa-territory-ux');
  await shot(page, 'after', '1-map');
  await reset(page);
  await tap(page.getByRole('button', { name: 'Assignments' }));
  await tap(page.getByRole('button', { name: 'Draw', exact: true }));
  await shot(page, 'after', '2-draw-mode');
  await drawLoop(page);
  await page.waitForSelector('[data-testid=territory-sheet]');
  await page.waitForTimeout(400);
  const saveBtn = page.getByTestId('save-territory');
  results.after.saveDisabledBeforePick = await saveBtn.isDisabled();
  results.after.repPreselected = await page.locator('[role=option][aria-selected=true]').count();
  await shot(page, 'after', '3-sheet-no-default-rep-save-disabled');
  await tap(page.locator('[data-rep-row=rep1]'));
  results.after.saveEnabledAfterPick = !(await saveBtn.isDisabled());
  await shot(page, 'after', '4-rep-picked');
  await tap(saveBtn);
  await page.waitForSelector('[data-testid=toast-undo]');
  results.after.assign = { ...(await counters(page)), sequence: 'Assignments, Draw, [outline gesture], rep row, Save' };
  await shot(page, 'after', '5-undo-toast-after-create');
  // Undo create
  await tap(page.getByTestId('undo')); await page.waitForSelector('[data-testid=toast-info]');
  results.after.undoCreateWorks = (await page.evaluate(() => Object.values(window.__qa.t).every((t) => t.archived)));
  await shot(page, 'after', '6-undone');
  // second assign: recents strip
  await reset(page);
  await tap(page.getByRole('button', { name: 'Draw', exact: true }));
  await drawLoop(page);
  await page.waitForSelector('[data-testid=territory-sheet]');
  results.after.recentsShown = await page.locator('[data-testid=recent-reps] [data-rep]').allTextContents();
  await shot(page, 'after', '7-sheet-with-recents-strip');
  await tap(page.locator('[data-testid=recent-reps] [data-rep=rep1]'));
  await tap(page.getByTestId('save-territory'));
  await page.waitForSelector('[data-testid=toast-undo]');
  results.after.assignWithRecent = { ...(await counters(page)), sequence: 'Draw (already on Assignments), [gesture], recent chip, Save' };
  await page.waitForTimeout(10500);
  results.after.toastAutoDismissed = (await page.locator('[data-testid=toast-undo]').count()) === 0;
  // Transfer
  await reset(page);
  await tapPolygon(page);
  await page.getByText('Transfer to another rep').waitFor();
  await shot(page, 'after', '8-area-popup-transfer-delete');
  await tap(page.getByText('Transfer to another rep'));
  await page.waitForSelector('[data-testid=territory-sheet]');
  await shot(page, 'after', '9-transfer-sheet');
  results.after.transferExcludesOwner = (await page.locator('[data-rep-row=rep1]').count()) === 0;
  await tap(page.locator('[data-rep-row=rep3]'));
  await page.waitForSelector('[data-testid=toast-undo]');
  results.after.transfer = { ...(await counters(page)), sequence: 'tap area, Transfer, rep row (commits)' };
  await shot(page, 'after', '10-transfer-undo-toast');
  await reset(page);
  await tap(page.getByTestId('undo')); await page.waitForSelector('[data-testid=toast-info]');
  results.after.undoTransfer = { ...(await counters(page)), ownerAfterUndo: await page.evaluate(() => Object.values(window.__qa.t).find((t) => !t.archived)?.userId) };
  // Delete + undo
  await page.waitForTimeout(300);
  await reset(page);
  await tapPolygon(page);
  await tap(page.locator('[id^=delete-territory-]'));
  await page.waitForSelector('[data-testid=toast-undo]');
  await shot(page, 'after', '11-delete-undo-toast');
  await tap(page.getByTestId('undo')); await page.waitForSelector('[data-testid=toast-info]');
  results.after.deleteUndo = { ...(await counters(page)), sequence: 'tap area, Delete, Undo', restored: await page.evaluate(() => Object.values(window.__qa.t).some((t) => !t.archived)) };
  results.after.errors = errors;
  await context.close();
}

// ---------------- AFTER: ambiguous slow save -> Cancel -> Try again (same requestId, no duplicate) ----------------
{
  const { page, context } = await open('http://localhost:3217/qa-territory-ux?hang=1');
  await tap(page.getByRole('button', { name: 'Assignments' }));
  await tap(page.getByRole('button', { name: 'Draw', exact: true }));
  await drawLoop(page);
  await page.waitForSelector('[data-testid=territory-sheet]');
  await tap(page.locator('[data-rep-row=rep2]'));
  await tap(page.getByTestId('save-territory'));
  await page.waitForSelector('[data-testid=save-progress]');
  results.after.cancelHiddenAt1s = (await page.getByTestId('cancel-save').count()) === 0;
  await shot(page, 'after', '13-saving');
  const t0 = Date.now();
  await page.getByTestId('cancel-save').waitFor({ timeout: 12000 });
  results.after.cancelAppearedAfterMs = Date.now() - t0 + 0;
  await shot(page, 'after', '14-slow-cancel-shown');
  await tap(page.getByTestId('cancel-save'));
  await page.getByTestId('save-error').waitFor();
  results.after.cancelMessage = await page.getByTestId('save-error').innerText();
  await shot(page, 'after', '15-cancelled-try-again');
  await tap(page.getByTestId('retry-save'));
  await page.waitForSelector('[data-testid=toast-undo]');
  const calls = await page.evaluate(() => window.__qa.calls.filter((c) => c.body?.action === 'begin-assignment').map((c) => c.body.requestId));
  results.after.retrySameRequestId = { requestIds: calls, same: new Set(calls).size === 1 && calls.length === 2, territoriesCreated: await page.evaluate(() => Object.values(window.__qa.t).length) };
  await context.close();
}

// ---------------- AFTER: boundary-moved notice on a mobile viewport ----------------
{
  const { page, context } = await open('http://localhost:3217/qa-territory-ux?nopins=1');
  await tap(page.getByRole('button', { name: 'Assignments' }));
  await tap(page.getByRole('button', { name: 'Draw', exact: true }));
  await drawLoop(page, { radius: 140, steps: 900, jitter: 30 });
  await page.waitForSelector('[data-testid=territory-sheet]', { timeout: 15000 });
  results.after.boundaryNotice = (await page.getByTestId('boundary-notice').count()) ? await page.getByTestId('boundary-notice').innerText() : null;
  await shot(page, 'after', '12-boundary-moved-notice');
  await context.close();
}

// ---------------- AFTER: desktop width ----------------
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto('http://localhost:3217/qa-territory-ux', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.leaflet-container'); await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'Assignments' }).click(); await page.getByRole('button', { name: 'Draw', exact: true }).click();
  await drawLoop(page, { radius: 160 });
  await page.waitForSelector('[data-testid=territory-sheet]');
  await shot(page, 'after', '16-desktop-sheet');
  await context.close();
}
await browser.close();
fs.writeFileSync('/workspace/sched-mgr-1202/qa-ux/results.json', JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
