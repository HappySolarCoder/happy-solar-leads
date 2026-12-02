/** Default scheduling-manager number when admin settings are missing or not loaded yet. */
export const FALLBACK_SCHEDULING_MANAGER_PHONE = '(716) 272-9889';

/**
 * Digits for a `tel:` URL. Missing or non-numeric input uses the fallback number.
 * Kept synchronous so the dialer can open inside the tap gesture.
 */
export function schedulingManagerTelDigits(phone: string | null | undefined): string {
  const fallbackDigits = FALLBACK_SCHEDULING_MANAGER_PHONE.replace(/\D/g, '');
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits || fallbackDigits;
}

/** Shown in place of the Call button when the configured number cannot be dialed. */
export const SCHEDULING_MANAGER_NO_NUMBER_NOTE =
  "The Scheduling Manager's number isn't set up. Ask an admin to add it in Settings.";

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
 * tel: link for the Call Scheduling Manager button. Synchronous so the dialer opens inside the tap.
 * A blank or unreadable setting uses the fallback number. A setting that is present
 * but cannot be dialed returns null, so the app never dials a different number than the one set.
 */
export function schedulingManagerTelHref(
  configured: string | null | undefined,
  fallback: string = FALLBACK_SCHEDULING_MANAGER_PHONE,
): string | null {
  const source = (configured ?? '').trim() ? configured : fallback;
  const e164 = schedulingManagerE164(source);
  return e164 ? `tel:${e164}` : null;
}
