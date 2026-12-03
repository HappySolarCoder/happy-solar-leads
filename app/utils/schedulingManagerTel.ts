/**
 * Digits for a `tel:` URL. Missing or non-numeric input returns '' (no number): the app only ever dials
 * adminSettings/global.schedulingManagerPhone. There is no built-in fallback number (removed; prod's setting is set).
 * Kept synchronous so the dialer can open inside the tap gesture.
 */
export function schedulingManagerTelDigits(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D/g, '');
}

/** Shown in place of the Call button when the configured number cannot be dialed. */
export const SCHEDULING_MANAGER_NO_NUMBER_NOTE = 'Scheduling Manager number not set, ask an admin.';

/**
 * E.164 (+15551234567) for a tel: link, or null when the value cannot be a phone number.
 * Ten digits, or eleven starting with 1, are US numbers. A leading + keeps 8 to 15 digits.
 */
export function schedulingManagerE164(phone: string | null | undefined): string | null {
  const raw = (phone ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

/**
 * tel: link for the Call Scheduling Manager button (shared by Empower Bump and Send Info). Synchronous so the dialer
 * opens inside the tap. A blank or undialable setting returns null: the Call button is hidden and
 * SCHEDULING_MANAGER_NO_NUMBER_NOTE is shown. The app never dials a number other than the one set.
 */
export function schedulingManagerTelHref(configured: string | null | undefined): string | null {
  const e164 = schedulingManagerE164(configured);
  return e164 ? `tel:${e164}` : null;
}

/**
 * Same flags #215 uses to refuse a territory request: isTestAccount, testData, team TEST
 * (case-insensitive), plus the shared isTestAccount extras (seeded user-test-* ids, @test.com,
 * isTest, testAccount, accountType "test"). Client-safe — does not import server modules.
 *
 * Demo/TEST accounts cannot read adminSettings under the live rules, so they must not be
 * shown "Scheduling Manager number not set, ask an admin."
 */
export function isDemoOrTestAccount(user: {
  id?: string | null;
  email?: string | null;
  team?: string | null;
  isTestAccount?: unknown;
  testData?: unknown;
  isTest?: unknown;
  testAccount?: unknown;
  accountType?: unknown;
} | null | undefined): boolean {
  if (!user) return false;
  if (user.isTestAccount === true || user.testData === true) return true;
  if (String(user.team || '').toUpperCase() === 'TEST') return true;
  if (user.isTest === true || user.testAccount === true) return true;
  if (typeof user.accountType === 'string' && user.accountType.trim().toLowerCase() === 'test') return true;
  if (typeof user.id === 'string' && user.id.startsWith('user-test-')) return true;
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  return email.endsWith('@test.com');
}

export const DEMO_SCHEDULING_MANAGER_NOTE = 'Demo account: calls to the Scheduling Manager are disabled.';

