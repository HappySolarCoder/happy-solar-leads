import { after, before, describe, it } from 'node:test';
import { buildRequestFields } from '../app/utils/territoryRequests.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';

// Runs in the Firestore emulator: npm run test:territory-requests
const RULES = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved', status: 'active', deleted: false, deletionPending: false };
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ts = () => firebase.firestore.FieldValue.serverTimestamp();
const square = (lat = 42.9, lng = -78.8, d = 0.01) => [
  { lat, lng }, { lat: lat + d, lng }, { lat: lat + d, lng: lng + d }, { lat, lng: lng + d },
];

function mine(uid: string, over: Record<string, unknown> = {}) {
  return { requesterUid: uid, requesterName: 'Rep Name', name: 'North side', polygon: square(), status: 'pending', createdAt: ts(), ...over };
}

let env: RulesTestEnvironment;
const as = (uid: string, provider: 'password' | 'anonymous' = 'password') => env.authenticatedContext(uid, { firebase: { sign_in_provider: provider } }).firestore();

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-territory-requests-rules', firestore: { rules: RULES } });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const users: Record<string, Record<string, unknown>> = {
      admin: { ...ACTIVE, role: 'admin', name: 'Admin' },
      manager: { ...ACTIVE, role: 'manager', name: 'Manager' },
      setter: { ...ACTIVE, role: 'setter', name: 'Setter' },
      closer: { ...ACTIVE, role: 'closer', name: 'Closer' },
      other: { ...ACTIVE, role: 'setter', name: 'Other' },
      pending: { ...ACTIVE, role: 'setter', approved: false, approvalStatus: 'pending', name: 'Pending' },
      demo: { ...ACTIVE, role: 'setter', name: 'Demo', team: 'TEST', isTestAccount: true },
    };
    for (const [id, data] of Object.entries(users)) await db.collection('users').doc(id).set(data);
    await db.collection('territoryRequests').doc(ID(900)).set({ ...mine('setter'), createdAt: new Date() });
    await db.collection('territoryRequests').doc(ID(901)).set({ ...mine('other'), createdAt: new Date() });
  });
});
after(async () => { await env.cleanup(); });

describe('territoryRequests rules: create', () => {
  it('lets a setter, closer, manager and admin create their own pending request', async () => {
    await assertSucceeds(as('setter').collection('territoryRequests').doc(ID(1)).set(mine('setter')));
    await assertSucceeds(as('closer').collection('territoryRequests').doc(ID(2)).set(mine('closer')));
    await assertSucceeds(as('manager').collection('territoryRequests').doc(ID(3)).set(mine('manager')));
    await assertSucceeds(as('admin').collection('territoryRequests').doc(ID(4)).set(mine('admin')));
  });

  it('accepts the exact document the apps build with buildRequestFields (with and without a note)', async () => {
    const poly = square();
    const plain = buildRequestFields({ requesterUid: 'setter', requesterName: 'Setter', name: ' Maple ', polygon: poly });
    const noted = buildRequestFields({ requesterUid: 'setter', requesterName: 'Setter', name: 'Oak', note: 'near school', polygon: poly });
    await assertSucceeds(as('setter').collection('territoryRequests').doc(ID(70)).set({ ...plain, createdAt: ts() }));
    await assertSucceeds(as('setter').collection('territoryRequests').doc(ID(71)).set({ ...noted, createdAt: ts() }));
  });

  it('accepts an optional short note and rejects a long one', async () => {
    await assertSucceeds(as('setter').collection('territoryRequests').doc(ID(5)).set(mine('setter', { note: 'Near the school' })));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(6)).set(mine('setter', { note: 'n'.repeat(201) })));
  });

  it('refuses someone else as the requester', async () => {
    await assertFails(as('setter').collection('territoryRequests').doc(ID(10)).set(mine('other')));
  });

  it('refuses any status but pending, and any server-owned field', async () => {
    for (const [n, over] of [
      [11, { status: 'approved' }], [12, { status: 'denied' }], [13, { status: 'approving' }],
      [14, { territoryId: 'x' }], [15, { decidedBy: 'admin' }], [16, { denyReason: 'x' }], [17, { decidedAt: new Date() }],
    ] as Array<[number, Record<string, unknown>]>) {
      await assertFails(as('setter').collection('territoryRequests').doc(ID(n)).set(mine('setter', over)));
    }
  });

  it('requires the server clock for createdAt', async () => {
    await assertFails(as('setter').collection('territoryRequests').doc(ID(20)).set(mine('setter', { createdAt: new Date('2020-01-01') })));
  });

  it('requires a UUID document id', async () => {
    await assertFails(as('setter').collection('territoryRequests').doc('not-a-uuid').set(mine('setter')));
  });

  it('caps the vertex count at 80 and needs at least 3', async () => {
    const ring = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: 42.9 + 0.001 * Math.cos(i), lng: -78.8 + 0.001 * Math.sin(i) }));
    await assertSucceeds(as('setter').collection('territoryRequests').doc(ID(30)).set(mine('setter', { polygon: ring(80) })));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(31)).set(mine('setter', { polygon: ring(81) })));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(32)).set(mine('setter', { polygon: ring(2) })));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(33)).set(mine('setter', { polygon: [] })));
  });

  it('refuses an invalid polygon: not a list, bad points, out-of-range coordinates, extra point keys', async () => {
    const cases: unknown[] = [
      'polygon', { lat: 1, lng: 1 }, [1, 2, 3],
      [{ lat: 'a', lng: 1 }, { lat: 1, lng: 1 }, { lat: 2, lng: 2 }],
      [{ lat: 91, lng: 0 }, { lat: 91, lng: 0.01 }, { lat: 91.01, lng: 0 }],
      [{ lat: 0, lng: 181 }, { lat: 0, lng: 181 }, { lat: 0.01, lng: 181 }],
      [{ lat: 42.9, lng: -78.8, z: 1 }, { lat: 42.91, lng: -78.8 }, { lat: 42.91, lng: -78.79 }],
    ];
    let n = 40;
    for (const polygon of cases) await assertFails(as('setter').collection('territoryRequests').doc(ID(n++)).set(mine('setter', { polygon })));
  });

  it('refuses an area that is too large (corners more than 0.35 degrees apart)', async () => {
    await assertFails(as('setter').collection('territoryRequests').doc(ID(60)).set(mine('setter', { polygon: square(42.0, -78.8, 1.0) })));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(61)).set(mine('setter', { polygon: [...square(), { lat: 45, lng: -70 }] })));
    await assertSucceeds(as('setter').collection('territoryRequests').doc(ID(62)).set(mine('setter', { polygon: square(42.9, -78.8, 0.3) })));
  });

  it('refuses unapproved, anonymous and test accounts', async () => {
    await assertFails(as('pending').collection('territoryRequests').doc(ID(72)).set(mine('pending')));
    await assertFails(as('setter', 'anonymous').collection('territoryRequests').doc(ID(73)).set(mine('setter')));
    await assertFails(as('demo').collection('territoryRequests').doc(ID(72)).set(mine('demo')));
    await assertFails(env.unauthenticatedContext().firestore().collection('territoryRequests').doc(ID(73)).set(mine('setter')));
  });

  it('refuses a missing required field and an unknown field', async () => {
    const { name: _name, ...noName } = mine('setter');
    void _name;
    await assertFails(as('setter').collection('territoryRequests').doc(ID(80)).set(noName));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(81)).set(mine('setter', { extra: 1 })));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(82)).set(mine('setter', { name: '' })));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(83)).set(mine('setter', { name: 'n'.repeat(61) })));
  });
});

describe('territoryRequests rules: read', () => {
  it('a requester reads their own request and their own list ordered by createdAt', async () => {
    await assertSucceeds(as('setter').collection('territoryRequests').doc(ID(900)).get());
    await assertSucceeds(as('setter').collection('territoryRequests').where('requesterUid', '==', 'setter').orderBy('createdAt', 'desc').limit(20).get());
  });

  it("a requester cannot read someone else's request or list by status", async () => {
    await assertFails(as('setter').collection('territoryRequests').doc(ID(901)).get());
    await assertFails(as('setter').collection('territoryRequests').where('requesterUid', '==', 'other').get());
    await assertFails(as('setter').collection('territoryRequests').where('status', '==', 'pending').limit(50).get());
    await assertFails(as('setter').collection('territoryRequests').limit(10).get());
  });

  it('admins read everything, including the pending list', async () => {
    await assertSucceeds(as('admin').collection('territoryRequests').doc(ID(901)).get());
    await assertSucceeds(as('admin').collection('territoryRequests').where('status', '==', 'pending').orderBy('createdAt', 'desc').limit(50).get());
  });

  it('managers, unapproved, anonymous, test and signed-out users cannot read others', async () => {
    await assertFails(as('manager').collection('territoryRequests').doc(ID(901)).get());
    await assertFails(as('pending').collection('territoryRequests').doc(ID(900)).get());
    await assertFails(as('setter', 'anonymous').collection('territoryRequests').doc(ID(900)).get());
    await assertFails(as('demo').collection('territoryRequests').doc(ID(900)).get());
    await assertFails(env.unauthenticatedContext().firestore().collection('territoryRequests').doc(ID(900)).get());
  });
});

describe('territoryRequests rules: no client decisions', () => {
  it('nobody updates a request from a client: not the requester, not an admin', async () => {
    await assertFails(as('setter').collection('territoryRequests').doc(ID(900)).update({ status: 'approved' }));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(900)).update({ name: 'renamed' }));
    await assertFails(as('admin').collection('territoryRequests').doc(ID(900)).update({ status: 'approved', territoryId: 'x' }));
    await assertFails(as('admin').collection('territoryRequests').doc(ID(900)).update({ status: 'denied', denyReason: 'no' }));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(900)).set(mine('setter')));
  });

  it('nobody deletes a request from a client', async () => {
    await assertFails(as('setter').collection('territoryRequests').doc(ID(900)).delete());
    await assertFails(as('admin').collection('territoryRequests').doc(ID(900)).delete());
  });

  it('the stored request is unchanged', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const snap = await ctx.firestore().collection('territoryRequests').doc(ID(900)).get();
      assert.equal(snap.get('status'), 'pending');
      assert.equal(snap.get('name'), 'North side');
    });
  });
});
