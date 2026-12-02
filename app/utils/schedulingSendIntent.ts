/**
 * One idempotency key per user send intent for the Scheduling Manager post.
 *
 * Mint once, at tap time, BEFORE any async work (GPS, token, save). Reuse the same key for every retry of that
 * same send, including after a timeout or other ambiguous result: the server posts at most once per key.
 * A new key only for a genuinely new send: the content changed since the last attempt, or the last send completed.
 */
export const SEND_INTENT_HEADER = 'Idempotency-Key';

export function newSendKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface SendIntents {
  /** Call synchronously at tap time. Same content as the unfinished attempt reuses its key. */
  begin(payload: unknown): string;
  /** The send was delivered: the next send is a new intent even with identical content. */
  complete(): void;
}

export function createSendIntents(mint: () => string = newSendKey): SendIntents {
  let current: { fingerprint: string; key: string } | null = null;
  return {
    begin(payload) {
      const fingerprint = JSON.stringify(payload);
      if (!current || current.fingerprint !== fingerprint) current = { fingerprint, key: mint() };
      return current.key;
    },
    complete() {
      current = null;
    },
  };
}

const byLead = new Map<string, SendIntents>();
/** Per-pin intents that survive closing and reopening the sheet, so a reopen after an ambiguous result still reuses the key. */
export function sendIntentsFor(leadId: string): SendIntents {
  let found = byLead.get(leadId);
  if (!found) { found = createSendIntents(); byLead.set(leadId, found); }
  return found;
}
