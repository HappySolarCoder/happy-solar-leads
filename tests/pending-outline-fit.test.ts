import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fallbackSheetReservePx,
  sheetReservePx,
  outlineFullyVisibleAboveSheet,
  clampedBottomPadding,
} from '../app/utils/pendingOutlineFit.ts';

describe('sheet reserve', () => {
  it('uses the measured height at every width, not a 96px desktop default', () => {
    assert.equal(sheetReservePx(512, 1440, 900), 512);
    assert.equal(sheetReservePx(603, 768, 1024), 603);
    assert.equal(sheetReservePx(327, 390, 844), 327);
    assert.equal(sheetReservePx(451.2, 1280, 720), 452);
  });

  it('falls back to 50vh below 640px and 60vh at 640px and up when the sheet is not measured yet', () => {
    assert.equal(fallbackSheetReservePx(390, 844), Math.round(844 * 0.5));
    assert.equal(fallbackSheetReservePx(768, 1024), Math.round(1024 * 0.6));
    assert.equal(fallbackSheetReservePx(1440, 900), Math.round(900 * 0.6));
    assert.equal(sheetReservePx(null, 1440, 900), Math.round(900 * 0.6));
    assert.equal(sheetReservePx(0, 390, 844), Math.round(844 * 0.5));
  });

  it('clamps padding so the map keeps a usable visible slot', () => {
    assert.equal(clampedBottomPadding(600, 500, 80), 420);
    assert.equal(clampedBottomPadding(200, 500, 80), 200);
    assert.equal(clampedBottomPadding(10, 50, 80), 0);
  });
});

describe('skip re-fit when the outline is already fully above the sheet', () => {
  it('is true only when the whole outline sits above the sheet and inside the map', () => {
    assert.equal(outlineFullyVisibleAboveSheet({ top: 100, bottom: 400 }, 450, 80), true);
    assert.equal(outlineFullyVisibleAboveSheet({ top: 100, bottom: 451 }, 450, 80), false);
    assert.equal(outlineFullyVisibleAboveSheet({ top: 70, bottom: 400 }, 450, 80), false);
  });
});
