/**
 * Digits for a `tel:` URL. Missing or non-numeric input is empty — there is no
 * hard-coded fallback number. Kept synchronous so the dialer can open inside the tap gesture.
 */
export function schedulingManagerTelDigits(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D/g, '');
}

/** A `tel:` href when the number is dialable (at least 10 digits). Null when it is not set. */
export function schedulingManagerTelHref(phone: string | null | undefined): string | null {
  const digits = schedulingManagerTelDigits(phone);
  if (digits.length < 10) return null;
  return `tel:${digits}`;
}
