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
