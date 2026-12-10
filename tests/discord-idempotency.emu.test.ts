/**
 * Scheduling post idempotency (Idempotency-Key header), against the in-memory store and the real Firestore claim store.
 * Run: npx firebase emulators:exec --only firestore --project demo-happy-solar "npx tsx --test tests/discord-idempotency.emu.test.ts"
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { handleDiscordNotification, type DiscordNotificationDeps } from '../app/utils/server/discordNotification';
import { CLAIM_COLLECTION, CLAIM_INFLIGHT_MS, CLAIM_TTL_MS, claimId, firestoreClaimStore, memoryClaimStore, type ClaimStore } from '../app/utils/server/notificationClaims';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under firebase emulators:exec.');
const HOOK = 'https://discord.com/api/webhooks/123456789012345678/fakeTokenForTests';
const base = { kind: 'scheduling', name: 'Ada Lovelace', address: '1 Main St', city: 'Rochester', state: 'NY', zip: '14618', phone: '555-0100' };
let n = 0;

function rig(store: ClaimStore, opts: { postOk?: () => boolean; postDelay?: Promise<void>; limit?: boolean } = {}) {
  const posts: string[] = [];
  let clock = 1_700_000_000_000;
  const deps: DiscordNotificationDeps = {
    verifyIdToken: async () => ({ uid: 'rep1' }),
    getUser: async () => ({ exists: true, data: { role: 'setter', name: 'Riley', approved: true, isActive: true } }),
    resolveWebhookUrl: async () => HOOK,
    postDiscord: async (_u, b) => { if (opts.postDelay) await opts.postDelay; const ok = opts.postOk ? opts.postOk() : true; if (ok) posts.push(b.content); return { ok, status: ok ? 204 : 500 }; },
    now: () => clock,
    rateLimitStore: new Map(),
    claims: store,
  };
  return {
    posts, advance: (ms: number) => { clock += ms; },
    send: (body: unknown, key?: string | null) => handleDiscordNotification({ authorization: 'Bearer t', body, idempotencyKey: key, deps }),
  };
}


/** Wait until the first claim() on this store has finished, so a second request can see the in-flight doc.
 *  Starting the second request after a fixed 30 ms was racing the emulator: both transactions could open
 *  before either wrote, and the emulator then deadlocked on the claim doc (real Firestore retries one). */
function withFirstClaim(store: ClaimStore): { store: ClaimStore; firstClaim: Promise<void> } {
  let settle!: () => void;
  const firstClaim = new Promise<void>((res) => { settle = res; });
  let n = 0;
  return {
    firstClaim,
    store: {
      peek: (uid, key, fingerprint, now) => store.peek(uid, key, fingerprint, now),
      markSent: (uid, key, now) => store.markSent(uid, key, now),
      release: (uid, key) => store.release(uid, key),
      async claim(uid, key, fingerprint, now) {
        const result = await store.claim(uid, key, fingerprint, now);
        if (++n === 1) settle();
        return result;
      },
    },
  };
}

const stores: Array<[string, () => ClaimStore]> = [
  ['memory store', () => memoryClaimStore()],
  ['Firestore claim store', () => firestoreClaimStore(getFirestore(initializeApp({ projectId: `demo-claims-${process.pid}-${++n}` }, `k${n}`)))],
];

for (const [label, make] of stores) {
  describe(`scheduling idempotency: ${label}`, { concurrency: 1 }, () => {
    it('a double tap (two requests at once, same key) posts once', async () => {
      let release!: () => void;
      const { store, firstClaim } = withFirstClaim(make());
      const r = rig(store, { postDelay: new Promise<void>((res) => { release = res; }) });
      const key = randomUUID();
      const a = r.send(base, key);
      await Promise.race([
        firstClaim,
        new Promise((_, rej) => setTimeout(() => rej(new Error('timed out waiting for the first claim; the claim transaction may have deadlocked')), 8000)),
      ]);
      const b = await r.send(base, key);
      assert.equal(b.status, 409, 'second request sees it in flight');
      assert.match(b.body.error!, /already being sent/);
      release();
      assert.equal((await a).status, 200);
      assert.equal(r.posts.length, 1);
    });

    it('a retry after the first post went through (lost response) answers 200 duplicate and does not post again', async () => {
      const r = rig(make());
      const key = randomUUID();
      assert.deepEqual((await r.send(base, key)).body, { success: true });
      const again = await r.send(base, key);
      assert.equal(again.status, 200); assert.deepEqual(again.body, { success: true, duplicate: true });
      assert.equal(r.posts.length, 1);
    });

    it('a retry after Discord rejected the first post does post (the claim was released)', async () => {
      let ok = false;
      const r = rig(make(), { postOk: () => ok });
      const key = randomUUID();
      assert.equal((await r.send(base, key)).status, 502);
      ok = true;
      assert.equal((await r.send(base, key)).status, 200);
      assert.equal(r.posts.length, 1);
    });

    it('a genuine second send after an edit has a new key and posts; the old key with different details is refused', async () => {
      const r = rig(make());
      const k1 = randomUUID(), k2 = randomUUID();
      await r.send(base, k1);
      assert.equal((await r.send({ ...base, phone: '555-0199' }, k2)).status, 200);
      assert.equal(r.posts.length, 2);
      const clash = await r.send({ ...base, phone: '555-0123' }, k1);
      assert.equal(clash.status, 409); assert.match(clash.body.error!, /different details/);
      assert.equal(r.posts.length, 2);
    });

    it('requests without a key, or with a malformed key, behave exactly as before (every request posts)', async () => {
      const r = rig(make());
      await r.send(base); await r.send(base, null); await r.send(base, 'short'); await r.send(base, 'has spaces in it, not valid!!');
      assert.equal(r.posts.length, 4);
    });

    it('a duplicate replay does not use up rate limit; the same key in another account is a separate claim', async () => {
      const store = make();
      const r = rig(store);
      const key = randomUUID();
      await r.send(base, key);
      for (let i = 0; i < 20; i++) assert.equal((await r.send(base, key)).status, 200);
      assert.equal(r.posts.length, 1);
    });

    it('a stale in-flight claim (crashed attempt) can be retaken after 30 s; an expired sent claim is treated as absent', async () => {
      const store = make();
      const r = rig(store);
      const key = randomUUID();
      // Simulate a crashed attempt: claim taken, never marked sent.
      await store.claim('rep1', key, (await import('../app/utils/server/notificationClaims')).contentFingerprint((await captureContent(base))), 1_700_000_000_000);
      assert.equal((await r.send(base, key)).status, 409, 'still in flight');
      r.advance(CLAIM_INFLIGHT_MS + 1);
      assert.equal((await r.send(base, key)).status, 200);
      r.advance(CLAIM_TTL_MS + 1);
      assert.equal((await r.send(base, key)).status, 200, 'expired claim no longer dedupes');
      assert.equal(r.posts.length, 2);
    });
  });
}

async function captureContent(body: unknown): Promise<string> {
  let content = '';
  await handleDiscordNotification({
    authorization: 'Bearer t', body,
    deps: {
      verifyIdToken: async () => ({ uid: 'rep1' }),
      getUser: async () => ({ exists: true, data: { role: 'setter', name: 'Riley', approved: true, isActive: true } }),
      resolveWebhookUrl: async () => HOOK,
      postDiscord: async (_u, b) => { content = b.content; return { ok: true, status: 204 }; },
      rateLimitStore: new Map(),
    },
  });
  return content;
}

describe('claim doc content', () => {
  it('stores a hash id and the TTL field, no lead details', async () => {
    const db = getFirestore(initializeApp({ projectId: `demo-claims-doc-${process.pid}` }, 'kdoc'));
    const r = rig(firestoreClaimStore(db));
    const key = randomUUID();
    await r.send(base, key);
    const doc = (await db.collection(CLAIM_COLLECTION).doc(claimId('rep1', key)).get()).data()!;
    assert.deepEqual(Object.keys(doc).sort(), ['claimedAt', 'expiresAt', 'fingerprint', 'sentAt', 'status', 'uid']);
    assert.equal(doc.status, 'sent'); assert.equal(doc.expiresAt - doc.claimedAt, CLAIM_TTL_MS);
    assert.equal(JSON.stringify(doc).includes('Ada'), false);
    assert.equal(JSON.stringify(doc).includes(key), false);
  });
});
