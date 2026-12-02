/** The historical number. Only used while SCHEDULING_MANAGER_FALLBACK_ENABLED is true. */
export const FALLBACK_SCHEDULING_MANAGER_PHONE = '(716) 272-9889';

/**
 * THE switch (shared by Empower Bump's post-bump Call button and the Scheduling Manager Send Info screen).
 * false: the only number the app dials is adminSettings/global.schedulingManagerPhone. If it is empty or cannot
 *        be dialed the Call button is hidden and SCHEDULING_MANAGER_NO_NUMBER_NOTE is shown instead.
 * true:  the historical behavior, a blank setting falls back to FALLBACK_SCHEDULING_MANAGER_PHONE.
 * Flip this one constant to restore the old behavior on both screens.
 */
export const SCHEDULING_MANAGER_FALLBACK_ENABLED = false;

/** The number used when the setting is blank, or '' when the fallback is switched off. */
export const ACTIVE_FALLBACK_SCHEDULING_MANAGER_PHONE = SCHEDULING_MANAGER_FALLBACK_ENABLED ? FALLBACK_SCHEDULING_MANAGER_PHONE : '';

/**
 * Digits for a `tel:` URL. Missing or non-numeric input uses the fallback number when the switch is on,
 * otherwise returns '' (no number).
 * Kept synchronous so the dialer can open inside the tap gesture.
 */
export function schedulingManagerTelDigits(phone: string | null | undefined): string {
  const fallbackDigits = ACTIVE_FALLBACK_SCHEDULING_MANAGER_PHONE.replace(/\D/g, '');
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits || fallbackDigits;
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
 * tel: link for the Call Scheduling Manager button. Synchronous so the dialer opens inside the tap.
 * A blank setting uses the fallback number only when the switch is on (otherwise null). A setting that is present
 * but cannot be dialed returns null, so the app never dials a different number than the one set.
 */
export function schedulingManagerTelHref(
  configured: string | null | undefined,
  fallback: string = ACTIVE_FALLBACK_SCHEDULING_MANAGER_PHONE,
): string | null {
  const source = (configured ?? '').trim() ? configured : fallback;
  const e164 = schedulingManagerE164(source);
  return e164 ? `tel:${e164}` : null;
}
