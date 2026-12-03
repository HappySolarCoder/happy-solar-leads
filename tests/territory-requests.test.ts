import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { createTerritoryRequestHandlers } from '../app/utils/server/territoryRequests.ts';
import { validateRequestPolygon, requesterStatus } from '../app/utils/territoryRequests.ts';

// Runs in the Firestore emulator with the real admin SDK: npm run test:territory-requests
// The real assignment path (territoryV2) runs; nothing is mocked except sign-in.
const app = getApps()[0] ?? initializeApp({ projectId: 'demo-happy-solar' });
const db: Firestore = getFirestore(app);
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved', deleted: false, deletionPending: false };
const ID = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const square = (lat = 42.9, lng = -78.8, d = 0.01) => [{ lat, lng }, { lat: lat + d, lng }, { lat: lat + d, lng: lng + d }, { lat, lng: lng + d }];

const clock = Date.parse('2026-12-02T20:00:00Z');
const handlers = createTerritoryRequestHandlers({
  adminAuth: (() => ({ verifyIdToken: async (token: string) => { if (!token.startsWith('uid:')) throw new Error('bad token'); return { uid: token.slice(4) }; } })) as never,
  adminDb: (() => db) as never,
  now: () => clock,
});

function call(method: 'GET' | 'POST', as: string | null, opts: { query?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (as) headers.Authorization = `Bearer uid:${as}`;
  const req = new NextRequest(`https://example.test/api/territory-requests${opts.query ?? ''}`, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
  return method === 'GET' ? handlers.GET(req) : handlers.POST(req);
}
const approve = (as: string | null, id: string) => call('POST', as, { body: { action: 'approve', id } });
const deny = (as: string | null, id: string, reason?: string) => call('POST', as, { body: { action: 'deny', id, reason } });

async function clearAll() {
  for (const name of ['territoryRequests', 'territories', 'archived_territories', 'leads', 'users']) {
    const snap = await db.collection(name).get();
    await Promise.all(snap.docs.map((d) => d.ref.delete()));
  }
}

async function seedUsers() {
  const users: Record<string, Record<string, unknown>> = {
    admin: { ...ACTIVE, role: 'admin', name: 'Admin' },
    manager: { ...ACTIVE, role: 'manager', name: 'Manager', team: 'A' },
    rep: { ...ACTIVE, role: 'setter', name: 'Riley Rep', color: '#112233' },
    other: { ...ACTIVE, role: 'setter', name: 'Other Rep' },
    gone: { ...ACTIVE, role: 'setter', name: 'Gone Rep', isActive: false },
  };
  for (const [id, data] of Object.entries(users)) await db.collection('users').doc(id).set(data);
}

async function seedRequest(n: number, over: Record<string, unknown> = {}) {
  await db.collection('territoryRequests').doc(ID(n)).set({
    requesterUid: 'rep', requesterName: 'Riley Rep', name: `Area ${n}`, polygon: square(), status: 'pending',
    createdAt: Timestamp.fromMillis(clock + n), ...over,
  });
}

async function seedLead(id: string, lat: number, lng: number, over: Record<string, unknown> = {}) {
  await db.collection('leads').doc(id).set({ lat, lng, status: 'unclaimed', name: id, address: id, ...over });
}

const reqDoc = async (n: number) => (await db.collection('territoryRequests').doc(ID(n)).get()).data();
const count = async (name: string) => (await db.collection(name).get()).size;

beforeEach(async () => {
  await clearAll();
  await seedUsers();
});

describe('territory requests: approve', () => {
  it('assigns the area through the existing path, then marks the request approved', async () => {
    await seedRequest(1);
    await seedLead('in-1', 42.905, -78.795);
    await seedLead('in-2', 42.902, -78.798);
    await seedLead('out', 43.5, -79.5);
    await seedLead('claimed-in', 42.906, -78.796, { status: 'claimed', claimedBy: 'other' });
    const res = await approve('admin', ID(1));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'approved');
    assert.equal(body.territoryId, ID(1));
    assert.equal(body.changed, 2);
    const territory = (await db.collection('territories').doc(ID(1)).get()).data()!;
    assert.equal(territory.userId, 'rep');
    assert.equal(territory.userName, 'Riley Rep');
    assert.equal(territory.name, 'Area 1');
    assert.equal(territory.assignment.done, true);
    assert.equal((await db.collection('leads').doc('in-1').get()).data()!.assignedTo, 'rep');
    assert.equal((await db.collection('leads').doc('in-2').get()).data()!.assignedTo, 'rep');
    assert.equal((await db.collection('leads').doc('out').get()).data()!.assignedTo, undefined, 'a pin outside is untouched');
    assert.equal((await db.collection('leads').doc('claimed-in').get()).data()!.assignedTo, undefined, "a rep's claimed pin is never moved");
    const saved = (await reqDoc(1))!;
    assert.equal(saved.status, 'approved');
    assert.equal(saved.territoryId, ID(1));
    assert.equal(saved.decidedBy, 'admin');
    assert.ok(saved.decidedAt);
  });

  it('approving twice creates no duplicates and touches nothing again', async () => {
    await seedRequest(2);
    await seedLead('in-1', 42.905, -78.795);
    assert.equal((await approve('admin', ID(2))).status, 200);
    const before = (await db.collection('leads').doc('in-1').get()).updateTime!.toMillis();
    const again = await approve('admin', ID(2));
    assert.equal(again.status, 200);
    const body = await again.json();
    assert.equal(body.replayed, true);
    assert.equal(body.status, 'approved');
    assert.equal(await count('territories'), 1);
    assert.equal((await db.collection('leads').doc('in-1').get()).updateTime!.toMillis(), before, 'the pin was not rewritten');
  });

  it('two approvals at the same moment still make exactly one territory', async () => {
    await seedRequest(3);
    await seedLead('in-1', 42.905, -78.795);
    const [a, b] = await Promise.all([approve('admin', ID(3)), approve('admin', ID(3))]);
    assert.ok([a.status, b.status].every((s) => s === 200 || s === 409), `${a.status} ${b.status}`);
    assert.equal(await count('territories'), 1);
    const finish = await approve('admin', ID(3));
    assert.equal(finish.status, 200);
    assert.equal((await reqDoc(3))!.status, 'approved');
    assert.equal(await count('territories'), 1);
  });

  it('an overlap with a saved territory is refused (409), nothing is created, and the request stays pending', async () => {
    await db.collection('territories').doc('saved-1').set({ name: 'Existing area', userId: 'other', userName: 'Other Rep', polygon: square(42.905, -78.795, 0.01), leadIds: [], assignment: { id: 'x', done: true } });
    await seedRequest(4);
    await seedLead('in-1', 42.906, -78.794);
    const res = await approve('admin', ID(4));
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /overlaps a saved territory/);
    assert.equal(await count('territories'), 1);
    assert.equal((await db.collection('leads').doc('in-1').get()).data()!.assignedTo, undefined);
    const saved = (await reqDoc(4))!;
    assert.equal(saved.status, 'pending');
    assert.equal(saved.claimedBy, null);
    // The admin can still deny it.
    assert.equal((await deny('admin', ID(4), 'Overlaps the existing area')).status, 200);
  });

  it('the admin list shows which saved territories a pending request overlaps', async () => {
    await db.collection('territories').doc('saved-1').set({ name: 'Existing area', userId: 'other', userName: 'Other Rep', polygon: square(42.905, -78.795, 0.01), leadIds: [] });
    await db.collection('territories').doc('far').set({ name: 'Far away', userId: 'other', userName: 'Other Rep', polygon: square(43.5, -79.5, 0.01), leadIds: [] });
    await db.collection('territories').doc('old').set({ name: 'Archived', archived: true, userId: 'other', polygon: square(42.9, -78.8, 0.01), leadIds: [] });
    await seedRequest(5);
    const body = await (await call('GET', 'admin')).json();
    assert.equal(body.requests.length, 1);
    assert.deepEqual(body.requests[0].overlaps.map((o: { id: string }) => o.id), ['saved-1']);
    assert.equal(body.requests[0].overlaps[0].name, 'Existing area');
  });

  it('an ineligible requester (inactive) is refused and the request returns to pending', async () => {
    await seedRequest(6, { requesterUid: 'gone', requesterName: 'Gone Rep' });
    const res = await approve('admin', ID(6));
    assert.equal(res.status, 403);
    assert.equal((await reqDoc(6))!.status, 'pending');
    assert.equal(await count('territories'), 0);
  });

  it('a polygon that is too large or invalid is refused at approval and creates nothing', async () => {
    await seedRequest(7, { polygon: square(42.0, -78.8, 1.0) });
    await seedRequest(8, { polygon: [{ lat: 1, lng: 1 }, { lat: 1, lng: 1 }] });
    await seedRequest(9, { polygon: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }] });
    const tooLarge = await approve('admin', ID(7));
    assert.equal(tooLarge.status, 400);
    assert.match((await tooLarge.json()).error, /too large/);
    assert.equal((await approve('admin', ID(8))).status, 400);
    assert.equal((await approve('admin', ID(9))).status, 400, 'a self-crossing boundary');
    assert.equal(await count('territories'), 0);
    for (const n of [7, 8, 9]) assert.equal((await reqDoc(n))!.status, 'pending');
  });

  it('a non-admin cannot approve: 403 for a manager and a setter, 401 without sign-in, request unchanged', async () => {
    await seedRequest(10);
    assert.equal((await approve('manager', ID(10))).status, 403);
    assert.equal((await approve('rep', ID(10))).status, 403);
    assert.equal((await approve(null, ID(10))).status, 401);
    assert.equal((await call('POST', 'nobody-signed', { body: { action: 'approve', id: ID(10) } })).status, 403);
    assert.equal((await reqDoc(10))!.status, 'pending');
    assert.equal(await count('territories'), 0);
  });

  it('refuses an approval once the request is no longer pending', async () => {
    await seedRequest(11);
    await deny('admin', ID(11), 'Not now');
    const res = await approve('admin', ID(11));
    assert.equal(res.status, 409);
    assert.equal(await count('territories'), 0);
    await seedRequest(12, { status: 'approving', claimedBy: 'manager', claimedAtMs: clock });
    assert.equal((await approve('admin', ID(12))).status, 409, "another admin's fresh claim");
  });

  it('takes over a stale approving claim', async () => {
    await seedRequest(13, { status: 'approving', claimedBy: 'manager', claimedAtMs: clock - 10 * 60 * 1000 });
    assert.equal((await approve('admin', ID(13))).status, 200);
    assert.equal((await reqDoc(13))!.status, 'approved');
  });

  it('rejects a bad id and an unknown request', async () => {
    assert.equal((await approve('admin', 'nope')).status, 400);
    assert.equal((await approve('admin', ID(999))).status, 404);
  });
});

describe('territory requests: deny', () => {
  it('records the decision and the reason, and the requester-facing status is denied', async () => {
    await seedRequest(20);
    const res = await deny('admin', ID(20), '  Already covered by Sam  ');
    assert.equal(res.status, 200);
    const saved = (await reqDoc(20))!;
    assert.equal(saved.status, 'denied');
    assert.equal(saved.denyReason, 'Already covered by Sam');
    assert.equal(saved.decidedBy, 'admin');
    assert.ok(saved.decidedAt);
    assert.equal(requesterStatus(saved.status), 'denied');
    assert.equal(await count('territories'), 0);
  });

  it('the reason is optional, capped, and a second deny is a harmless replay', async () => {
    await seedRequest(21);
    assert.equal((await deny('admin', ID(21))).status, 200);
    assert.equal((await reqDoc(21))!.denyReason, '');
    const again = await deny('admin', ID(21), 'ignored');
    assert.equal((await again.json()).replayed, true);
    assert.equal((await reqDoc(21))!.denyReason, '', 'the first decision stands');
    await seedRequest(22);
    assert.equal((await deny('admin', ID(22), 'x'.repeat(201))).status, 400);
    assert.equal((await reqDoc(22))!.status, 'pending');
  });

  it('a non-admin cannot deny', async () => {
    await seedRequest(23);
    assert.equal((await deny('rep', ID(23), 'mine')).status, 403);
    assert.equal((await deny('manager', ID(23), 'x')).status, 403);
    assert.equal((await reqDoc(23))!.status, 'pending');
  });

  it('an approved request cannot be denied', async () => {
    await seedRequest(24);
    await approve('admin', ID(24));
    assert.equal((await deny('admin', ID(24), 'late')).status, 409);
    assert.equal((await reqDoc(24))!.status, 'approved');
  });
});

describe('territory requests: admin list and badge', () => {
  it('lists pending requests newest first with a hard limit, and counts them for the badge', async () => {
    for (let n = 30; n < 36; n++) await seedRequest(n);
    await seedRequest(40, { status: 'denied', denyReason: 'no' });
    const list = await (await call('GET', 'admin', { query: '?limit=3' })).json();
    assert.equal(list.requests.length, 3);
    assert.deepEqual(list.requests.map((r: { id: string }) => r.id), [ID(35), ID(34), ID(33)]);
    assert.ok(list.requests.every((r: { status: string }) => r.status === 'pending'));
    const huge = await (await call('GET', 'admin', { query: '?limit=100000' })).json();
    assert.equal(huge.limit, 50);
    const badge = await (await call('GET', 'admin', { query: '?countOnly=1' })).json();
    assert.equal(badge.pending, 6);
    const denied = await (await call('GET', 'admin', { query: '?status=denied' })).json();
    assert.equal(denied.requests[0].denyReason, 'no');
  });

  it('only admins can list or count', async () => {
    await seedRequest(41);
    for (const who of ['manager', 'rep']) {
      assert.equal((await call('GET', who)).status, 403);
      assert.equal((await call('GET', who, { query: '?countOnly=1' })).status, 403);
    }
    assert.equal((await call('GET', null)).status, 401);
  });
});

describe('territory requests: shared polygon rules', () => {
  it('validateRequestPolygon accepts a neighborhood and rejects too large, too few corners and bad coordinates', () => {
    assert.equal(validateRequestPolygon(square()).length, 4);
    assert.throws(() => validateRequestPolygon(square(42, -78, 0.4)), /too large/);
    assert.throws(() => validateRequestPolygon([{ lat: 1, lng: 1 }]), /3 and 80/);
    assert.throws(() => validateRequestPolygon(square(90, 0, 0.01)), /invalid coordinates/);
    assert.throws(() => validateRequestPolygon('x'), /3 and 80/);
  });
});
