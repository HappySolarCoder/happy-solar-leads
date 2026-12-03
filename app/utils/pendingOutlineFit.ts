/** The assign/transfer sheet panel (the white card, not the dimmed backdrop). */
export const SHEET_PANEL_SELECTOR = '[data-testid=territory-sheet] > div.relative';

/** Used only when the sheet has not painted yet. 50vh on phones, 60vh at 640px and up (Charles's suggested fallback). */
export function fallbackSheetReservePx(innerWidth: number, innerHeight: number): number {
  return Math.round(innerHeight * (innerWidth < 640 ? 0.5 : 0.6));
}

/** Bottom padding for fitBounds: the measured sheet height, or the fallback if it is not available yet. */
export function sheetReservePx(measuredHeight: number | null | undefined, innerWidth: number, innerHeight: number): number {
  if (typeof measuredHeight === 'number' && Number.isFinite(measuredHeight) && measuredHeight > 0) {
    return Math.ceil(measuredHeight);
  }
  return fallbackSheetReservePx(innerWidth, innerHeight);
}

/**
 * True when the outline's box is already fully in the map area above the sheet.
 * In that case the map must not be re-fitted (no unrequested jump or zoom).
 */
export function outlineFullyVisibleAboveSheet(
  outline: { top: number; bottom: number },
  sheetTop: number,
  mapTop = 0,
): boolean {
  return outline.bottom <= sheetTop + 0.5 && outline.top >= mapTop - 0.5;
}

/** Leaflet padding must leave a usable visible slot; clamp to the map height. */
export function clampedBottomPadding(reservePx: number, mapHeightPx: number, minVisiblePx = 80): number {
  const maxPad = Math.max(0, mapHeightPx - minVisiblePx);
  return Math.max(0, Math.min(Math.ceil(reservePx), maxPad));
}
