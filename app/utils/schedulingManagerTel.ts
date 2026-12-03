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
export const UNSET_SCHEDULING_MANAGER_NOTE = 'Scheduling Manager number not set, ask an admin.';

export type SchedulingManagerCallState =
  | { kind: 'loading' }
  | { kind: 'demo'; message: string; href: null }
  | { kind: 'call'; href: string }
  | { kind: 'unset'; message: string; href: null };

/** After Send succeeds: a demo account gets a clear note and never a tel: link. */
export function schedulingManagerCallState(opts: {
  ready: boolean;
  isDemo: boolean;
  phone: string | null | undefined;
}): SchedulingManagerCallState {
  if (opts.isDemo) return { kind: 'demo', message: DEMO_SCHEDULING_MANAGER_NOTE, href: null };
  if (!opts.ready) return { kind: 'loading' };
  const href = schedulingManagerTelHref(opts.phone);
  if (href) return { kind: 'call', href };
  return { kind: 'unset', message: UNSET_SCHEDULING_MANAGER_NOTE, href: null };
}
