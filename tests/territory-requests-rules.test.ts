import { after, before, describe, it } from 'node:test';
import { buildRequestFields } from '../app/utils/territoryRequests.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';

// Runs in the Firestore emulator: npm run test:territory-requests
// RULES_FILE=firestore.rules.release runs the same cases against the release candidate (live ruleset + two blocks).
const RULES = readFileSync(new URL(`../${process.env.RULES_FILE || 'firestore.rules'}`, import.meta.url), 'utf8');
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

describe('territoryRequests rules: client create is denied (creation is POST /api/territory-requests, which enforces the cap)', () => {
  it('denies every role, including the exact document the old client wrote', async () => {
    const fields = buildRequestFields({ requesterUid: 'setter', requesterName: 'Setter', name: 'Maple', polygon: square() });
    await assertFails(as('setter').collection('territoryRequests').doc(ID(1)).set({ ...fields, createdAt: ts() }));
    await assertFails(as('closer').collection('territoryRequests').doc(ID(2)).set(mine('closer')));
    await assertFails(as('manager').collection('territoryRequests').doc(ID(3)).set(mine('manager')));
    await assertFails(as('admin').collection('territoryRequests').doc(ID(4)).set(mine('admin')));
    await assertFails(as('setter').collection('territoryRequests').add(mine('setter')));
  });

  it('a client cannot bypass the cap by writing around the API: no create, no un-deny, no delete-and-recreate', async () => {
    await assertFails(as('setter').collection('territoryRequests').doc(ID(900)).delete());
    await assertFails(as('setter').collection('territoryRequests').doc(ID(900)).update({ status: 'denied' }));
    await assertFails(as('setter').collection('territoryRequests').doc(ID(5)).set(mine('setter', { note: 'Near the school' })));
  });

  it('denies unapproved, anonymous, test and signed-out users too', async () => {
    await assertFails(as('pending').collection('territoryRequests').doc(ID(72)).set(mine('pending')));
    await assertFails(as('setter', 'anonymous').collection('territoryRequests').doc(ID(73)).set(mine('setter')));
    await assertFails(as('demo').collection('territoryRequests').doc(ID(74)).set(mine('demo')));
    await assertFails(env.unauthenticatedContext().firestore().collection('territoryRequests').doc(ID(75)).set(mine('setter')));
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
