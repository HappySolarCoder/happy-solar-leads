import type { Lead } from "../types";
import type { Disposition } from "../types/disposition";
import {
  NYSERDA_DISPOSITION_ID,
  NYSERDA_PIN_COLOR,
} from "@/app/mobile/_lib/nyserdaDisposition";
import { getAppointmentOutcome } from "./appointmentOutcome";

const glyphs: Record<string, string> = {
  fresh: '<path d="m5 11 7-6 7 6v8h-5v-5h-4v5H5z"/>',
  interested: '<path d="m13 3-8 11h6l-1 7 9-12h-6z"/>',
  appointment:
    '<rect x="4" y="6" width="16" height="15" rx="3"/><path d="M8 3v6m8-6v6M4 11h16m-11 5 2 2 4-4"/>',
  sale: '<path d="m4 8 4-4h8l4 4-8 13zM4 8h16M8 4l4 17 4-17"/>',
  return: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  away: '<path d="M6 21V4l11-1v18M3 21h18m-8-9h1"/>',
  stop: '<path d="m8 3-5 5v8l5 5h8l5-5V8l-5-5zM8 8l8 8m0-8-8 8"/>',
  no: '<circle cx="12" cy="12" r="8"/><path d="M8 12h8"/>',
  other: '<circle cx="12" cy="12" r="7"/><path d="M12 8v5m0 3h.01"/>',
};
const safeColor = (value: unknown, fallback: string) =>
  typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value)
    ? value
    : fallback;
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export function fieldPinStyle(lead: Lead, disposition?: Disposition) {
  const status = String(lead.status || "")
    .toLowerCase()
    .replace(/\s+/g, "-");
  let kind = "other",
    color = "#55717c",
    label = disposition?.name || lead.disposition || lead.status || "Unworked";
  const expGoBack = lead.expiredGoBack === true;
  if (expGoBack) {
    kind = "return";
    color = "#a16207";
    label = "Exp. Go-Back";
  } else if (
    !status ||
    [
      "assigned",
      "unassigned",
      "new",
      "not-knocked",
      "unclaimed",
      "claimed",
    ].includes(status)
  ) {
    kind = "fresh";
    color = "#335364";
    label = "Unworked";
  } else if (status === "interested") {
    kind = "interested";
    color = "#087e80";
  } else if (status === "appointment") {
    kind = "appointment";
    color = "#5362d2";
  } else if (
    ["sale", "sold", "customer"].includes(status)
  ) {
    kind = "sale";
    color = "#15805b";
  } else if (["go-back", "callback", "follow-up"].includes(status)) {
    kind = "return";
    color = "#ad690f";
  } else if (["not-home", "not-answered"].includes(status)) {
    kind = "away";
    color = "#52738e";
  } else if (["do-not-knock", "do-not-contact", "dnc"].includes(status)) {
    kind = "stop";
    color = "#b44351";
  } else if (status === "not-interested") {
    kind = "no";
    color = "#747983";
  } else if (status === NYSERDA_DISPOSITION_ID) {
    kind = "no";
    color = NYSERDA_PIN_COLOR;
  }
  if (!expGoBack) color = safeColor(disposition?.color, color);
  const solar =
    (
      { great: "#4de0ac", good: "#72b9fa", solid: "#ffca73" } as Record<
        string,
        string
      >
    )[lead.solarCategory || ""] || "#91a8b4";
  return { kind, color, label, solar, outcome: getAppointmentOutcome(lead), exp: expGoBack };
}
// Static vector artwork, no animation/filters/external images. Cache by visual state.
const cache = new Map<string, string>();
/** Uploads historically had no source field; solar-data tags are authoritative. */
export function isSolarWarmLead(lead: Lead): boolean {
  if (lead.historicalTerritoryPin || ['sale', 'customer'].includes(lead.leadType || '')) return false;
  if (lead.tags?.includes('solar-data')) return true;
  if (['manual', 'manually-added'].includes(lead.source || '')) return false;
  return ['poor', 'solid', 'good', 'great'].includes(lead.solarCategory || '') ||
    (typeof lead.solarScore === 'number' && Number.isFinite(lead.solarScore) && lead.solarScore >= 0);
}

export function fieldPinZoomTier(zoom: number): number {
  return zoom < 12 ? 0 : zoom < 14 ? 1 : zoom < 17 ? 2 : zoom < 18 ? 3 : zoom < 19 ? 4 : 5;
}

// Signal R is inline vector geometry: no per-pin asset requests or bitmap decoding.
const signalR = '<g fill="white"><path d="M0 78Q0 64 24 64H48V234H0Z"/><path d="M103 195Q125 192 139 177L173 211Q186 223 189 234H140Z"/></g><g fill="#F0BC18"><path d="M84 0A126 126 0 0 1 193.12 189L155.01 167A82 82 0 0 0 84 44Z"/><path d="M84 54A72 72 0 0 1 146.35 162L115.18 144A36 36 0 0 0 84 90H80Q64 90 64 72Q64 54 80 54Z"/><circle cx="84" cy="126" r="20"/></g>';
/** Dark goldenrod halo. Distinct from the selected ring #F4C84A. At least 3:1 on a light tile. */
export const HOT_RING_COLOR = "#B8860B";
const hotFlame = '<path fill="white" d="M9.2 2.2c.4 2.4-1.5 3.2-1.5 5.6a3.3 3.3 0 1 0 6.6 0c0-1.7-.9-2.6-.9-4.2 1.7 1.6 2.6 3.3 2.6 5a5.1 5.1 0 1 1-10.2 0c0-2.6 1.7-4.3 3.4-6.4z"/>';

function decorateHotSvg(svg: string, small: boolean, warm: boolean, viewOnly = false): string {
  const dash = viewOnly ? ' stroke-dasharray="3 2"' : "";
  const mark = viewOnly ? ' data-hot-view-only="true"' : "";
  if (small) {
    return svg.replace(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">',
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><g data-hot-lead="true"${mark}><circle cx="10" cy="10" r="9.15" fill="none" stroke="${HOT_RING_COLOR}" stroke-width="1.35"${dash}/></g>`,
    );
  }
  if (viewOnly) {
    return svg.replace(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 56">',
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 56"><g data-hot-lead="true" data-hot-view-only="true"><rect x="1.2" y="1.2" width="45.6" height="53.6" rx="16" fill="none" stroke="${HOT_RING_COLOR}" stroke-width="2.4" stroke-dasharray="4 3"/></g>`,
    );
  }
  let next = svg.replace(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 56">',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 56"><g data-hot-lead="true"><rect x="1.2" y="1.2" width="45.6" height="53.6" rx="16" fill="none" stroke="${HOT_RING_COLOR}" stroke-width="2.4"/></g>`,
  );
  next = next.replace('x="29" y="0" width="19" height="18"', 'x="29" y="36" width="19" height="18"');
  next = next.replace('x="38.5" y="13"', 'x="38.5" y="49"');
  const flame = `<g data-hot-lead="true" transform="translate(${warm ? 20 : 0} 0)"><rect width="18" height="19" rx="5" fill="${HOT_RING_COLOR}" stroke="white" stroke-width="1.3"/>${hotFlame}</g>`;
  return next.replace("</svg>", `${flame}</svg>`);
}

/** Legacy divIcon pins. Same gold ring and a flame, including the compact dot. Dashed means view only. */
export function withLegacyHotPin(html: string, viewOnly = false): string {
  if (viewOnly) {
    return `<div data-hot-lead="true" data-hot-view-only="true" style="position:relative;box-shadow:0 0 0 3px ${HOT_RING_COLOR};outline:2px dashed ${HOT_RING_COLOR};outline-offset:1px;border-radius:9999px;">${html}</div>`;
  }
  return `<div data-hot-lead="true" style="position:relative;box-shadow:0 0 0 3px ${HOT_RING_COLOR};border-radius:9999px;">${html}<span aria-hidden="true" style="position:absolute;top:-8px;left:-4px;font-size:12px;line-height:1;">🔥</span></div>`;
}

export function fieldPinArtwork(
  lead: Lead,
  disposition: Disposition | undefined,
  zoom: number,
  selected = false,
  hot = false,
) {
  const style = fieldPinStyle(lead, disposition);
  const tier = fieldPinZoomTier(zoom);
  // Tap targets stay 44px in LeadMap; these are visual dimensions only.
  // An unworked hot pin uses the worked size so it stays findable.
  const fresh = style.kind === "fresh" && !hot;
  const compact = zoom < (fresh ? 19 : 17);
  const size = (fresh ? [6, 7, 7, 13.5, 21, 30] : [12, 14, 14, 44, 48, 60])[tier] + (selected && compact ? 6 : 0);
  const warm = isSolarWarmLead(lead);
  const viewOnly = hot && (lead as { hotPin?: { canDispo?: boolean } }).hotPin?.canDispo === false;
  const key = [
    size,
    compact,
    style.kind,
    style.color,
    style.solar,
    style.outcome?.key,
    style.outcome?.color,
    selected,
    warm,
    hot,
    viewOnly,
    style.exp,
  ].join(":");
  let url = cache.get(key);
  if (!url) {
    const small = compact;
    let svg = small
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">${selected ? '<circle cx="10" cy="10" r="9" fill="none" stroke="#F4C84A" stroke-width="2"/>' : ''}<circle cx="10" cy="10" r="7.5" fill="${style.color}" stroke="#fffcf5" stroke-width="1.5"/>${style.outcome ? `<circle cx="10" cy="10" r="5.5" fill="none" stroke="${style.outcome.color}" stroke-width="1.5"/>` : ''}</svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 56">${selected ? '<path d="M2 15V3h12m20 0h12v12M2 31v12h9m26 0h9V31" fill="none" stroke="#00d4de" stroke-width="2"/>' : ""}<path d="M24 53 8 35V13l7-7h18l7 7v22z" fill="#173240" stroke="white" stroke-width="2"/><path d="M24 47 12 33V15l5-5h14l5 5v18z" fill="${style.color}"/><path d="M17 11h14" stroke="${style.solar}" stroke-width="3" stroke-linecap="round"/>${style.exp ? '<text x="24" y="34" text-anchor="middle" fill="white" font-family="Arial,sans-serif" font-size="16">\u21ba</text>' : `<g transform="translate(12 16)" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${glyphs[style.kind]}</g>`}${style.outcome ? `<rect x="29" y="0" width="19" height="18" rx="6" fill="${style.outcome.color}" stroke="white" stroke-width="1.5"/><text x="38.5" y="13" text-anchor="middle" fill="white" font-family="Arial,sans-serif" font-weight="bold" font-size="12">${escape(style.outcome.symbol)}</text>` : ""}</svg>`;
    if (warm && !small) {
      // Keep the main disposition glyph and the opposite-side GHL outcome badge.
      svg = svg.replace('</svg>', `<g data-warm-lead="true"><rect x="0" y="0" width="18" height="19" rx="5" fill="#587E98" stroke="white" stroke-width="1.3"/><g transform="translate(3.5 3) scale(.053)">${signalR}</g></g></svg>`);
    }
    if (hot) svg = decorateHotSvg(svg, small, warm, viewOnly);
    url = "data:image/svg+xml," + encodeURIComponent(svg);
    if (cache.size > 256) cache.clear();
    cache.set(key, url);
  }
  const label = `${hot ? (viewOnly ? "3PL lead — view only · " : "3PL lead · ") : ""}${style.label}${warm ? ' · Raydar solar-rated warm lead' : ''}${style.outcome ? ` · GHL ${style.outcome.label}` : ""}${lead.solarCategory ? ` · ${lead.solarCategory} roof` : ""}`;
  const height = compact ? size : Math.round((size * 56) / 48);
  return { url, size, height, anchorY: compact ? height / 2 : height * 53 / 56, label, style };
}
