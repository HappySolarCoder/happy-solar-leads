// "Empower Plus bump" Discord post, sent by POST /api/empower-bump to the
// SCHEDULING MANAGER channel (Evan, Nov 23 2026). This route is the only poster.
//
// Destination, in order:
// 1. DISCORD_EMPOWER_BUMP_WEBHOOK_URL (optional override; the preview/test path).
//    When set it wins, and if it is invalid nothing is posted (no fallback).
// 2. The scheduling-manager webhook, resolved exactly like
//    POST /api/notifications/discord: DISCORD_NOTIFICATION_WEBHOOK_URL env, else
//    Firestore serverSettings/notifications.notificationWebhook (server-only; legacy adminSettings/global until migrated).
// Never DISCORD_OPPORTUNITY_WEBHOOK_URL or the FMA channel. Neither configured
// (or invalid): the event stays pending and only a status is logged.
// Webhook URLs are never logged or returned.

import { isDiscordWebhookUrl, resolveDiscordWebhookUrl } from './discordNotification';
import { neutralizeMentions } from './empowerBumpContract';
import type { EmpowerBumpEvent } from './empowerBumpStore';

/** Contact fields for this Discord post only. Never written onto the event doc. */
export type EmpowerBumpDiscordDetails = {
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  /** Form bracket/tier label, already formatted. Not a raw dollar income. */
  incomeSelection?: string;
};

export const EMPOWER_BUMP_TITLE = 'Empower Plus bump';
export const EMPOWER_BUMP_COLOR = 0x2eb67d;
const ESTIMATED_TIER_LABELS = new Set(['Tier 1 (est.)', 'Tier 3 (est.)', 'Comfort Home (est.)', 'Not sure']);

export type WebhookSource = 'override' | 'scheduling_manager';
export type WebhookResolution =
  | { url: string; source: WebhookSource }
  | { url: null; reason: 'not_configured' | 'invalid_override' | 'invalid_scheduling_webhook' };

export async function resolveEmpowerBumpWebhook(input: {
  overrideValue: string | undefined;
  schedulingEnvValue: string | undefined;
  readStoredSchedulingWebhook: () => Promise<unknown>;
}): Promise<WebhookResolution> {
  const override = typeof input.overrideValue === 'string' ? input.overrideValue.trim() : '';
  if (override) {
    return isDiscordWebhookUrl(override) ? { url: override, source: 'override' } : { url: null, reason: 'invalid_override' };
  }
  const scheduling = await resolveDiscordWebhookUrl({
    envValue: input.schedulingEnvValue,
    readStoredWebhook: input.readStoredSchedulingWebhook,
  });
  if (!scheduling) return { url: null, reason: 'not_configured' };
  return isDiscordWebhookUrl(scheduling)
    ? { url: scheduling, source: 'scheduling_manager' }
    : { url: null, reason: 'invalid_scheduling_webhook' };
}

/** For any diagnostic that must reference a webhook: host and id prefix only, never the token. */
export function maskWebhookUrl(value: string): string {
  try {
    const url = new URL(value);
    const id = url.pathname.split('/').filter(Boolean)[2] ?? '';
    return `${url.hostname}/api/webhooks/${id.slice(0, 4)}…`;
  } catch {
    return '(invalid)';
  }
}

const ZWSP = '\u200b';
// Discord markdown and link syntax. Each one is backslash-escaped.
const MARKDOWN_ESCAPES = new Set(['[', ']', '(', ')', '*', '_', '~', '`', '>', '|', '\\']);

/**
 * One typed character, made inert in a Discord embed: markdown is backslash-escaped, and
 * `<` (channel, user, role, emoji, timestamp, slash-command tokens) gets a zero-width space.
 */
function inertChar(char: string): string {
  if (char === '<') return `<${ZWSP}`;
  return MARKDOWN_ESCAPES.has(char) ? `\\${char}` : char;
}

/**
 * Escapes every user-entered value that goes into the post. Breaks @everyone/@here,
 * <#channel>, <@user> and bare URLs (a zero-width space after the scheme colon), so a typed
 * value like [x](https://evil.example)@a.co cannot render as a link or ping anyone.
 * The result is at most `max` characters and never ends in half of an escape.
 */
export function escapeDiscordText(text: string, max: number): string {
  const defanged = neutralizeMentions(text).replace(/:\/\//g, `:${ZWSP}//`);
  let out = '';
  for (const char of defanged) {
    const piece = inertChar(char);
    if (out.length + piece.length > max) break;
    out += piece;
  }
  return out;
}

function clean(value: unknown, max: number, fallback: string, options: { markdown?: boolean } = {}): string {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  // Footer text does not render markdown, so ids there are only mention-neutralized.
  const safe = options.markdown === false
    ? neutralizeMentions(text).replace(/<(?=[@#])/g, `<${ZWSP}`).slice(0, max)
    : escapeDiscordText(text, max);
  return safe || fallback;
}

export type EmpowerBumpDiscordBody = {
  content: string;
  embeds: Array<{
    title: string;
    color: number;
    fields: Array<{ name: string; value: string; inline: boolean }>;
    footer: { text: string };
    timestamp: string;
  }>;
  allowed_mentions: { parse: string[] };
};

/** Scheduling-manager post. Evan asked (via Charles, Nov 24 2026) that THIS post include address, phone, email, and the household income selection. Event docs and logs stay PII-free. */
export function formatDiscordAddress(details?: EmpowerBumpDiscordDetails): string {
  if (!details) return '';
  const street = typeof details.address === 'string' ? details.address.trim() : '';
  const city = typeof details.city === 'string' ? details.city.trim() : '';
  const state = typeof details.state === 'string' ? details.state.trim() : '';
  const zip = typeof details.zip === 'string' ? details.zip.trim() : '';
  if (!street && !city && !zip) return '';
  const rest = [city, state, zip].filter(Boolean).join(' ');
  return [street, rest].filter(Boolean).join(', ');
}

export function buildEmpowerBumpDiscordBody(
  event: EmpowerBumpEvent,
  nowMs: number,
  details: EmpowerBumpDiscordDetails = {},
): EmpowerBumpDiscordBody {
  const fallbackTier = ESTIMATED_TIER_LABELS.has(event.estimatedTierLabel) ? event.estimatedTierLabel : 'Not sure';
  const income = clean(details.incomeSelection, 160, fallbackTier);
  const household = Number.isInteger(event.householdSize) && event.householdSize >= 1 && event.householdSize <= 10
    ? String(event.householdSize)
    : 'Unknown';
  return {
    content: EMPOWER_BUMP_TITLE,
    embeds: [{
      title: EMPOWER_BUMP_TITLE,
      color: EMPOWER_BUMP_COLOR,
      fields: [
        { name: 'Customer', value: clean(event.name, 120, 'Unknown'), inline: true },
        { name: 'Town', value: clean(event.town, 80, 'Unknown'), inline: true },
        { name: 'Rep', value: clean(event.repName, 80, 'Unknown Rep'), inline: true },
        { name: 'Household size', value: household, inline: true },
        { name: 'Household income selection', value: income, inline: true },
        { name: 'Government assistance', value: event.assistanceYes === true ? 'Yes' : 'No', inline: true },
        { name: 'Address', value: clean(formatDiscordAddress(details), 200, 'Not provided'), inline: false },
        { name: 'Phone', value: clean(details.phone, 40, 'Not provided'), inline: true },
        { name: 'Email', value: clean(details.email, 120, 'Not provided'), inline: true },
      ],
      footer: { text: `Opportunity ID: ${clean(event.opportunityId, 64, '', { markdown: false })}` },
      timestamp: new Date(nowMs).toISOString(),
    }],
    allowed_mentions: { parse: [] },
  };
}

export type DiscordFetch = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect: 'error';
  signal: AbortSignal;
}) => Promise<{ ok: boolean; status: number }>;

export function createEmpowerBumpDiscordPoster(fetchImpl: DiscordFetch) {
  return async (url: string, body: EmpowerBumpDiscordBody): Promise<{ ok: boolean; status: number }> => {
    if (!isDiscordWebhookUrl(url)) return { ok: false, status: 0 };
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      return { ok: response.ok, status: response.status };
    } catch {
      return { ok: false, status: 0 };
    }
  };
}
