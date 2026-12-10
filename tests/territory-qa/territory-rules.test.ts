/**
 * Territory QA (Task A): firestore.rules (main@49db783) for territories + lead ownership fields.
 * Emulator only: npx firebase emulators:exec --only firestore --project demo-happy-solar \
 *   "npx tsx --test tests/territory-qa/territory-rules.test.ts"
 *
 * Tests named BUG-Axx are EXPECTED TO FAIL (evidence for findings/A-logic.md).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import 'firebase/compat/firestore';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';

const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved', status: 'active', deleted: false, deletionPending: false };
const USERS: Record<string, Record<string, unknown>> = {
  admin: { role: 'admin', ...ACTIVE },
  testAdmin: { role: 'admin', team: 'TEST', ...ACTIVE },
  mgr: { role: 'manager', team: 'A', ...ACTIVE },
  setter: { role: 'setter', team: 'A', ...ACTIVE },
  setter2: { role: 'setter', team: 'A', ...ACTIVE },
  closer: { role: 'closer', team: 'A', ...ACTIVE },
  sales: { role: 'sales', team: 'A', ...ACTIVE },
  inactive: { role: 'setter', team: 'A', ...ACTIVE, isActive: false },
  pending: { role: 'setter', team: 'A', ...ACTIVE, approvalStatus: 'pending' },
};
const POLY = [{ lat: 40, lng: -83 }, { lat: 40, lng: -82.99 }, { lat: 40.01, lng: -82.99 }];

let env: RulesTestEnvironment;
const db = (uid: string) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();
async function outcome(p: Promise<unknown>): Promise<'allow' | 'deny'> {
  try { await p; return 'allow'; } catch (e) {
    if (String((e as { code?: string }).code || '').includes('permission-denied')) return 'deny';
    throw e;
  }
}
async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const f = ctx.firestore();
    for (const [id, d] of Object.entries(USERS)) await f.collection('users').doc(id).set({ name: id, ...d });
    await f.collection('territories').doc('tSetter').set({ userId: 'setter', polygon: POLY, leadIds: ['L1'] });
    await f.collection('territories').doc('tSetter2').set({ userId: 'setter2', polygon: POLY, leadIds: [] });
    await f.collection('territories').doc('tInactive').set({ userId: 'inactive', polygon: POLY, leadIds: [] });
    await f.collection('leads').doc('L1').set({ lat: 40.001, lng: -82.995, status: 'assigned', assignedTo: 'setter', territoryId: 'tSetter', name: 'A' });
    await f.collection('leads').doc('L2').set({ lat: 40.002, lng: -82.995, status: 'unclaimed', name: 'B' });
    // Assigned to setter, but CLAIMED by setter2 (setter2 is actively working it).
    await f.collection('leads').doc('L3').set({ lat: 40.003, lng: -82.995, status: 'assigned', assignedTo: 'setter', claimedBy: 'setter2', name: 'C' });
    // Re-assigned to setter2 by the web path (setDoc spread keeps the OLD territoryId of setter's territory).
    await f.collection('leads').doc('L4').set({ lat: 40.004, lng: -82.995, status: 'assigned', assignedTo: 'setter2', territoryId: 'tSetter', name: 'D' });
  });
}

describe('territory + lead-ownership rules', { concurrency: 1 }, () => {
  before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-tqa-rules', firestore: { rules: RULES } }); });
  after(async () => { await env?.cleanup(); });

  it('territories: read/write matrix by role', async () => {
    await seed();
    const r: Record<string, string> = {};
    for (const uid of ['admin', 'mgr', 'setter', 'closer', 'sales', 'inactive', 'pending']) {
      await seed(); // admin's update below rewrites tSetter.userId
      r[`${uid} get own/tSetter`] = await outcome(db(uid).collection('territories').doc(uid === 'inactive' ? 'tInactive' : 'tSetter').get());
      r[`${uid} get tSetter2`] = await outcome(db(uid).collection('territories').doc('tSetter2').get());
      r[`${uid} list all`] = await outcome(db(uid).collection('territories').get());
      r[`${uid} list own (where userId==me)`] = await outcome(db(uid).collection('territories').where('userId', '==', uid).get());
      r[`${uid} create`] = await outcome(db(uid).collection('territories').add({ userId: uid, polygon: POLY, leadIds: [] }));
      r[`${uid} update tSetter`] = await outcome(db(uid).collection('territories').doc('tSetter').update({ userId: uid }));
    }
    assert.deepEqual(r, {
      'admin get own/tSetter': 'allow', 'admin get tSetter2': 'allow', 'admin list all': 'allow', 'admin list own (where userId==me)': 'allow', 'admin create': 'allow', 'admin update tSetter': 'allow',
      // Managers cannot read or write territories directly (see BUG-A01 for the web consequence).
      'mgr get own/tSetter': 'deny', 'mgr get tSetter2': 'deny', 'mgr list all': 'deny', 'mgr list own (where userId==me)': 'allow', 'mgr create': 'deny', 'mgr update tSetter': 'deny',
      'setter get own/tSetter': 'allow', 'setter get tSetter2': 'deny', 'setter list all': 'deny', 'setter list own (where userId==me)': 'allow', 'setter create': 'deny', 'setter update tSetter': 'deny',
      'closer get own/tSetter': 'deny', 'closer get tSetter2': 'deny', 'closer list all': 'deny', 'closer list own (where userId==me)': 'allow', 'closer create': 'deny', 'closer update tSetter': 'deny',
      'sales get own/tSetter': 'deny', 'sales get tSetter2': 'deny', 'sales list all': 'deny', 'sales list own (where userId==me)': 'deny', 'sales create': 'deny', 'sales update tSetter': 'deny',
      'inactive get own/tSetter': 'deny', 'inactive get tSetter2': 'deny', 'inactive list all': 'deny', 'inactive list own (where userId==me)': 'deny', 'inactive create': 'deny', 'inactive update tSetter': 'deny',
      'pending get own/tSetter': 'deny', 'pending get tSetter2': 'deny', 'pending list all': 'deny', 'pending list own (where userId==me)': 'deny', 'pending create': 'deny', 'pending update tSetter': 'deny',
    });
  });

  // A-01 / A-10 resolution. The original BUG-A01 asserted that the rules ALLOW a manager to list territories, addDoc a
  // territory and setDoc leads with assignedTo straight from the browser. Allowing that would let any manager write any
  // team's territories and reassign any pin with no polygon validation, overlap check, team scope or eligibility filter
  // (the exact gaps A-10 reports). The fix is the opposite: the web client no longer writes them at all and uses
  // /api/territory-management, which is team-scoped for managers (see the "A-01" flow test in territory-server.emu.test.ts).
  // So the rules must keep DENYING these direct writes, and this test pins that.
  it('A-01: managers do the territory flow through the API; the browser still cannot write territories or lead ownership directly', async () => {
    await seed();
    const m = db('mgr');
    const steps = {
      loadTerritories: await outcome(m.collection('territories').orderBy('createdAt', 'desc').get()),
      saveTerritory: await outcome(m.collection('territories').add({ userId: 'setter', polygon: POLY, leadIds: ['L2'], createdAt: new Date().toISOString(), createdBy: 'mgr' })),
      assignLead: await outcome(m.collection('leads').doc('L2').set({ lat: 40.002, lng: -82.995, status: 'assigned', name: 'B', assignedTo: 'setter' })),
    };
    assert.deepEqual(steps, { loadTerritories: 'deny', saveTerritory: 'deny', assignLead: 'deny' });
  });

  it('admin can write ANY territory doc directly (no polygon validation, no overlap check, no team scope): server checks are bypassable', async () => {
    await seed();
    const bad = [{ lat: 40, lng: -83 }, { lat: 40.01, lng: -82.99 }, { lat: 40, lng: -82.99 }, { lat: 40.01, lng: -83 }]; // bow-tie, overlaps tSetter
    assert.equal(await outcome(db('admin').collection('territories').add({ userId: 'setter2', polygon: bad, leadIds: [] })), 'allow');
    assert.equal(await outcome(db('admin').collection('territories').add({ userId: 'nobody', polygon: [], leadIds: [] })), 'allow');
  });

  it('TEST-team admin is treated as a full admin for territories and lead ownership (isAdmin() has no notTest())', async () => {
    await seed();
    assert.equal(await outcome(db('testAdmin').collection('territories').doc('tSetter').update({ userId: 'testAdmin' })), 'allow');
    assert.equal(await outcome(db('testAdmin').collection('leads').doc('L1').update({ assignedTo: 'testAdmin' })), 'allow');
  });

  it('lead ownership fields: setter/closer/manager cannot set assignedTo/territoryId/claimedBy for others', async () => {
    await seed();
    const r = {
      setterReassignOwnToOther: await outcome(db('setter').collection('leads').doc('L1').update({ assignedTo: 'setter2' })),
      setterRetargetTerritory: await outcome(db('setter').collection('leads').doc('L1').update({ territoryId: 'tSetter2' })),
      setterGrabUnowned: await outcome(db('setter').collection('leads').doc('L2').update({ assignedTo: 'setter' })),
      setterClaimUnowned: await outcome(db('setter').collection('leads').doc('L2').update({ claimedBy: 'setter', status: 'claimed' })),
      closerGrabUnowned: await outcome(db('closer').collection('leads').doc('L2').update({ assignedTo: 'closer' })),
      mgrReassign: await outcome(db('mgr').collection('leads').doc('L1').update({ assignedTo: 'setter2' })),
      mgrDispo: await outcome(db('mgr').collection('leads').doc('L2').update({ status: 'not-home' })),
      ownerEditsName: await outcome(db('setter').collection('leads').doc('L1').update({ name: 'X' })),
    };
    assert.deepEqual(r, {
      setterReassignOwnToOther: 'deny', setterRetargetTerritory: 'deny', setterGrabUnowned: 'deny', setterClaimUnowned: 'allow',
      closerGrabUnowned: 'deny', mgrReassign: 'deny', mgrDispo: 'allow', ownerEditsName: 'allow',
    });
  });

  it('BUG-A08: assigned owner can DELETE ownership fields with a full setDoc (unchangedOrMissing treats "missing" as unchanged), including another rep\'s claim', async () => {
    await seed();
    const s = db('setter');
    const r = {
      // L3 is assigned to setter but claimed by setter2. setDoc without claimedBy removes setter2's claim.
      dropOtherRepsClaim: await outcome(s.collection('leads').doc('L3').set({ lat: 40.003, lng: -82.995, status: 'assigned', assignedTo: 'setter', name: 'C' })),
      // L1: drop territoryId + assignedTo (orphans the lead from the territory).
      dropOwnAssignmentAndTerritory: await outcome(s.collection('leads').doc('L1').set({ lat: 40.001, lng: -82.995, status: 'unclaimed', name: 'A' })),
    };
    assert.deepEqual(r, { dropOtherRepsClaim: 'deny', dropOwnAssignmentAndTerritory: 'deny' });
  });

  // A-07 resolution. The original BUG-A07 asserted that a territory owner may NOT knock a pin assigned to someone else.
  // That contradicts the intended, matrix-tested dual-owner rule in tests/firestore-rules.test.ts (a territory owner may
  // knock a pin in their territory that is assigned to a closer), and a rules-only check cannot tell a stale territoryId
  // from a deliberate one. The defect is the stale data: web reassign spread the old territoryId. Reassignment now clears
  // or restamps it (app/utils/leadOwnership.ts, covered by tests/territory-qa/lead-ownership-patch.test.ts). This test
  // documents the rules behavior that remains, so a future rules change cannot silently widen it.
  it('A-07: a territory owner keeps knock rights on a pin in their territory even if assigned to another rep, so reassignment must clear territoryId', async () => {
    await seed();
    const knock = await outcome(db('setter').collection('leads').doc('L4').update({ status: 'not-home', dispositionedAt: new Date() }));
    assert.equal(knock, 'allow', 'documents the dual-owner rule: stale territoryId on a reassigned pin is a data problem, fixed where assignment is written');
    // After a reassignment that clears territoryId (what the app now writes), the old owner loses the right.
    await env.withSecurityRulesDisabled(async (ctx) => { await ctx.firestore().collection('leads').doc('L4').update({ territoryId: null }); });
    assert.equal(await outcome(db('setter').collection('leads').doc('L4').update({ status: 'not-home', dispositionedAt: new Date() })), 'deny');
  });
});
