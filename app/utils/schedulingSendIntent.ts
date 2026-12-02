/**
 * One idempotency key per user send intent for the Scheduling Manager post.
 *
 * Mint once, at tap time, BEFORE any async work (GPS, token, save). Reuse the same key for every retry of that
 * same send, including after a timeout or other ambiguous result: the server posts at most once per key.
 * A new key only for a genuinely new send: the content changed since the last attempt, or the last send completed.
 *
 * The unfinished key is persisted per account and per lead until a confirmed result (or the 1 h claim TTL),
 * so a restart after an ambiguous send still reuses it.
 */
export const SEND_INTENT_HEADER = 'Idempotency-Key';
/** Same window as the server claim TTL: after this a restart may mint a new key. */
export const SEND_INTENT_TTL_MS = 60 * 60 * 1000;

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

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type StoredIntent = { fingerprint: string; key: string; mintedAt: number };

export function defaultStore(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function sendIntentSlot(uid: string, leadId: string): string {
  return `raydar.schedulingSendIntent.${uid}.${leadId}`;
}

function readStored(store: KeyValueStore | null, uid: string, leadId: string, now: number): StoredIntent | null {
  if (!store || !uid || !leadId) return null;
  try {
    const raw = store.getItem(sendIntentSlot(uid, leadId));
    if (!raw) return null;
    const v = JSON.parse(raw) as StoredIntent;
    if (typeof v.fingerprint !== 'string' || typeof v.key !== 'string' || typeof v.mintedAt !== 'number') return null;
    if (now - v.mintedAt >= SEND_INTENT_TTL_MS) {
      store.removeItem(sendIntentSlot(uid, leadId));
      return null;
    }
    return v;
  } catch {
    return null;
  }
}

function writeStored(store: KeyValueStore | null, uid: string, leadId: string, value: StoredIntent): void {
  if (!store || !uid || !leadId) return;
  try {
    store.setItem(sendIntentSlot(uid, leadId), JSON.stringify(value));
  } catch {
    /* storage full or blocked: the in-memory intent still protects this session */
  }
}

function clearStored(store: KeyValueStore | null, uid: string, leadId: string): void {
  try {
    store?.removeItem(sendIntentSlot(uid, leadId));
  } catch {
    /* nothing to clear */
  }
}

export interface SendIntents {
  /** Call synchronously at tap time. Same content as the unfinished attempt reuses its key. */
  begin(payload: unknown): string;
  /** The send was delivered: the next send is a new intent even with identical content. */
  complete(): void;
}

export function createSendIntents(
  mint: () => string = newSendKey,
  persist?: { store: KeyValueStore | null; uid: string; leadId: string; now?: () => number } | null,
): SendIntents {
  const now = persist?.now ?? Date.now;
  let current: StoredIntent | null = persist
    ? readStored(persist.store, persist.uid, persist.leadId, now())
    : null;
  return {
    begin(payload) {
      const fingerprint = JSON.stringify(payload);
      if (current && current.fingerprint === fingerprint && now() - current.mintedAt < SEND_INTENT_TTL_MS) {
        return current.key;
      }
      // A remount in the same session may have a store write the in-memory copy missed.
      if (persist && (!current || current.fingerprint !== fingerprint)) {
        const saved = readStored(persist.store, persist.uid, persist.leadId, now());
        if (saved && saved.fingerprint === fingerprint) {
          current = saved;
          return saved.key;
        }
      }
      current = { fingerprint, key: mint(), mintedAt: now() };
      if (persist) writeStored(persist.store, persist.uid, persist.leadId, current);
      return current.key;
    },
    complete() {
      current = null;
      if (persist) clearStored(persist.store, persist.uid, persist.leadId);
    },
  };
}

const byLead = new Map<string, SendIntents>();
function cacheKey(uid: string, leadId: string) {
  return `${uid}\0${leadId}`;
}
/** Drop the in-memory cache so a test can simulate an app restart against the same storage. */
export function resetSendIntents(): void {
  byLead.clear();
}

/**
 * Per account and per pin. Survives closing the sheet and a restart after an ambiguous result,
 * as long as the stored key is still inside the 1 h claim window.
 */
export function sendIntentsFor(uid: string, leadId: string, store: KeyValueStore | null = defaultStore()): SendIntents {
  const id = cacheKey(uid, leadId);
  let found = byLead.get(id);
  if (!found) {
    found = createSendIntents(newSendKey, { store, uid, leadId });
    byLead.set(id, found);
  }
  return found;
}
