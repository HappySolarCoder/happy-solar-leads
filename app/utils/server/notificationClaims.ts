import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';

/**
 * Idempotency for Discord posts: one claim doc per (uid, Idempotency-Key). Correctness never depends on the TTL
 * sweep: an expired claim is treated as absent. `expiresAt` is the field for a Firestore TTL policy on
 * notificationClaims (an admin enables that in the console; nothing here deploys it). No lead data is stored.
 */
export const CLAIM_COLLECTION = 'notificationClaims';
export const CLAIM_TTL_MS = 60 * 60 * 1000;
/** A claim stuck in "posting" this long is assumed to be a crashed attempt and may be retaken. */
export const CLAIM_INFLIGHT_MS = 30 * 1000;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export type ClaimResult =
  | { state: 'new' }
  | { state: 'sent' }
  | { state: 'inflight' }
  | { state: 'conflict' };

export interface ClaimStore {
  /** Read-only: has this key already been delivered? */
  peek(uid: string, key: string, fingerprint: string, now: number): Promise<'sent' | 'conflict' | null>;
  claim(uid: string, key: string, fingerprint: string, now: number): Promise<ClaimResult>;
  markSent(uid: string, key: string, now: number): Promise<void>;
  /** The post was rejected: release the claim so the next tap may post. */
  release(uid: string, key: string): Promise<void>;
}

export function claimId(uid: string, key: string): string {
  return createHash('sha256').update(`${uid}:${key}`).digest('hex');
}
export function contentFingerprint(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function firestoreClaimStore(db: Firestore): ClaimStore {
  const ref = (uid: string, key: string) => db.collection(CLAIM_COLLECTION).doc(claimId(uid, key));
  return {
    async peek(uid, key, fingerprint, now) {
      const d = (await ref(uid, key).get()).data();
      if (!d || d.expiresAt <= now) return null;
      if (d.fingerprint !== fingerprint) return 'conflict';
      return d.status === 'sent' ? 'sent' : null;
    },
    async claim(uid, key, fingerprint, now) {
      const r = ref(uid, key);
      return db.runTransaction(async (tx) => {
        const d = (await tx.get(r)).data();
        const live = d && d.expiresAt > now;
        if (live) {
          if (d.fingerprint !== fingerprint) return { state: 'conflict' } as const;
          if (d.status === 'sent') return { state: 'sent' } as const;
          if (d.status === 'posting' && now - d.claimedAt < CLAIM_INFLIGHT_MS) return { state: 'inflight' } as const;
        }
        tx.set(r, { uid, status: 'posting', fingerprint, claimedAt: now, expiresAt: now + CLAIM_TTL_MS });
        return { state: 'new' } as const;
      });
    },
    async markSent(uid, key, now) {
      await ref(uid, key).set({ status: 'sent', sentAt: now }, { merge: true });
    },
    async release(uid, key) {
      await ref(uid, key).delete();
    },
  };
}

/** In-memory store with the same semantics, for tests and local use. */
export function memoryClaimStore(): ClaimStore & { docs: Map<string, Record<string, unknown>> } {
  const docs = new Map<string, Record<string, unknown>>();
  const get = (uid: string, key: string) => docs.get(claimId(uid, key)) as { fingerprint: string; status: string; claimedAt: number; expiresAt: number } | undefined;
  return {
    docs,
    async peek(uid, key, fingerprint, now) {
      const d = get(uid, key);
      if (!d || d.expiresAt <= now) return null;
      if (d.fingerprint !== fingerprint) return 'conflict';
      return d.status === 'sent' ? 'sent' : null;
    },
    async claim(uid, key, fingerprint, now) {
      const d = get(uid, key);
      if (d && d.expiresAt > now) {
        if (d.fingerprint !== fingerprint) return { state: 'conflict' };
        if (d.status === 'sent') return { state: 'sent' };
        if (d.status === 'posting' && now - d.claimedAt < CLAIM_INFLIGHT_MS) return { state: 'inflight' };
      }
      docs.set(claimId(uid, key), { uid, status: 'posting', fingerprint, claimedAt: now, expiresAt: now + CLAIM_TTL_MS });
      return { state: 'new' };
    },
    async markSent(uid, key, now) { const d = docs.get(claimId(uid, key)); if (d) Object.assign(d, { status: 'sent', sentAt: now }); },
    async release(uid, key) { docs.delete(claimId(uid, key)); },
  };
}
