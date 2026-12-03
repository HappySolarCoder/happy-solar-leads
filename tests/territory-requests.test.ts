import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { createTerritoryRequestHandlers } from '../app/utils/server/territoryRequests.ts';
import { validateRequestPolygon, requesterStatus } from '../app/utils/territoryRequests.ts';

// Runs in the Firestore emulator with the real admin SDK: npm run test:territory-requests
// Never run this against a real project: without the emulator the firebase-admin calls below would hit live data.
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('tests/territory-requests.test.ts must run under the Firestore emulator (FIRESTORE_EMULATOR_HOST is unset). Use: npm run test:territory-requests');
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

const CAP_MESSAGE = 'You have 3 pending territory requests. Wait for an admin to review them before sending another.';
const create = (as: string | null, n: number, over: Record<string, unknown> = {}) =>
  call('POST', as, { body: { action: 'create', id: ID(n), name: `Area ${n}`, polygon: square(42.9 + n * 0.02), ...over } });

describe('territory requests: create (POST) and the cap of 3 pending per user', () => {
  it('creates a pending request; name comes from the profile, never from the client; createdAt is the server clock', async () => {
    const res = await create('rep', 1, { requesterName: 'The CEO', requesterUid: 'admin', status: 'approved', note: ' near the school ' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual({ id: body.id, status: body.status, replayed: body.replayed }, { id: ID(1), status: 'pending', replayed: undefined });
    const doc = (await reqDoc(1))!;
    assert.equal(doc.requesterUid, 'rep');
    assert.equal(doc.requesterName, 'Riley Rep', 'spoofed requesterName ignored');
    assert.equal(doc.status, 'pending');
    assert.equal(doc.note, 'near the school');
    assert.ok(doc.createdAt instanceof Timestamp);
    assert.deepEqual(Object.keys(doc).sort(), ['createdAt', 'name', 'note', 'polygon', 'requesterName', 'requesterUid', 'status']);
  });

  it('the 4th open request is refused with the exact message and the code request_cap; nothing is written', async () => {
    for (const n of [1, 2, 3]) assert.equal((await create('rep', n)).status, 200);
    const res = await create('rep', 4);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error, CAP_MESSAGE);
    assert.equal(body.code, 'request_cap');
    assert.equal(await count('territoryRequests'), 3);
    assert.equal((await create('other', 5)).status, 200, 'another user is not affected');
  });

  it('a replay of the same request id is the original, not a new request, and is not blocked or counted by the cap', async () => {
    for (const n of [1, 2, 3]) await create('rep', n);
    const replay = await create('rep', 2);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).replayed, true);
    assert.equal(await count('territoryRequests'), 3);
    const first = await create('rep', 9);
    assert.equal(first.status, 409);
    const sameIdOtherUser = await create('other', 1);
    assert.equal(sameIdOtherUser.status, 409);
    assert.equal((await sameIdOtherUser.json()).code, 'request_conflict');
  });

  it('a decision frees a slot: approved, denied and approving behave correctly (approving still counts)', async () => {
    for (const n of [1, 2, 3]) await create('rep', n);
    await seedRequest(0, { requesterUid: 'rep', status: 'approving' });
    // 3 pending + 1 approving was seeded directly; the cap is read-time, so it is already full.
    assert.equal((await create('rep', 4)).status, 409);
    assert.equal((await deny('admin', ID(1), 'no')).status, 200);
    assert.equal((await create('rep', 4)).status, 409, 'approving still counts: 2 pending + 1 approving');
    await db.collection('territoryRequests').doc(ID(0)).delete();
    assert.equal((await create('rep', 4)).status, 200, 'a denied request no longer counts');
    assert.equal((await create('rep', 5)).status, 409);
  });

  it('six creates at the same moment still leave exactly three requests (the count runs in the transaction)', async () => {
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => create('rep', n)));
    const statuses = results.map((r) => r.status).sort();
    assert.equal(statuses.filter((s) => s === 200).length, 3, JSON.stringify(statuses));
    assert.equal(statuses.filter((s) => s === 409).length, 3);
    assert.equal(await count('territoryRequests'), 3);
  });

  it('validates every corner on the server: 400, nothing written', async () => {
    const ring = (k: number) => Array.from({ length: k }, (_, i) => ({ lat: 42.9 + 0.003 * Math.cos(i / 13), lng: -78.8 + 0.003 * Math.sin(i / 13) }));
    const cases: unknown[] = [
      ring(81), ring(2), 'polygon', [],
      square(42.0, -78.8, 1.0),
      [{ lat: 42.9, lng: -78.8 }, { lat: 42.91, lng: -78.8 }, { lat: 42.91, lng: -78.79 }, { lat: 120, lng: -78.79 }, { lat: 42.9, lng: -78.79 }],
      [{ lat: 42.9, lng: -78.8 }, { lat: 42.91, lng: -78.79 }, { lat: 42.9, lng: -78.79 }, { lat: 42.91, lng: -78.8 }],
    ];
    let n = 100;
    for (const polygon of cases) {
      const res = await create('rep', n++, { polygon });
      assert.equal(res.status, 400, JSON.stringify(polygon).slice(0, 80));
      assert.equal((await res.json()).code, 'validation');
    }
    assert.equal((await create('rep', 200, { name: '   ' })).status, 400);
    assert.equal((await call('POST', 'rep', { body: { action: 'create', id: 'not-a-uuid', name: 'x', polygon: square() } })).status, 400);
    assert.equal(await count('territoryRequests'), 0);
  });

  it('demo, test and unapproved accounts are refused on the server; no sign-in is a 401', async () => {
    const odd: Record<string, Record<string, unknown>> = {
      demoTeam: { ...ACTIVE, role: 'setter', name: 'Demo', team: 'TEST' },
      demoFlag: { ...ACTIVE, role: 'setter', name: 'Demo', isTestAccount: true },
      demoData: { ...ACTIVE, role: 'setter', name: 'Demo', testData: true },
      'user-test-7': { ...ACTIVE, role: 'setter', name: 'Seed' },
      mail: { ...ACTIVE, role: 'setter', name: 'Mail', email: 'x@test.com' },
    };
    for (const [id, data] of Object.entries(odd)) await db.collection('users').doc(id).set(data);
    for (const id of Object.keys(odd)) {
      const res = await create(id, 1);
      assert.equal(res.status, 403, id);
      assert.equal((await res.json()).code, 'test_account', id);
    }
    await db.collection('users').doc('pendingUser').set({ ...ACTIVE, role: 'setter', approved: false, approvalStatus: 'pending', name: 'P' });
    const pend = await create('pendingUser', 1);
    assert.equal(pend.status, 403); assert.equal((await pend.json()).code, 'not_approved');
    assert.equal((await create('ghost', 1)).status, 403, 'no user profile');
    assert.equal((await create(null, 1)).status, 401);
    assert.equal(await count('territoryRequests'), 0);
  });

  it('the admin routes are still admin-only: a rep cannot approve or list, and create does not unlock them', async () => {
    await create('rep', 1);
    assert.equal((await approve('rep', ID(1))).status, 403);
    assert.equal((await call('GET', 'rep', { query: '?countOnly=1' })).status, 403);
  });
});

function withHooks(hooks: { beforeBegin?: () => Promise<void>; afterBegin?: () => Promise<void> }) {
  const h = createTerritoryRequestHandlers({
    adminAuth: (() => ({ verifyIdToken: async (token: string) => ({ uid: token.slice(4) }) })) as never,
    adminDb: (() => db) as never,
    now: () => clock,
    hooks,
  });
  return (n: number) => h.POST(new NextRequest('https://example.test/api/territory-requests', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer uid:admin' }, body: JSON.stringify({ action: 'approve', id: ID(n) }),
  }));
}


describe('territory requests: GET ?mine=1 (requester list)', () => {
  it('returns only the signed-in requester\'s own requests, newest first, limited to 20', async () => {
    for (const n of [1, 2, 3]) await seedRequest(n);
    await seedRequest(4, { requesterUid: 'other', requesterName: 'Other Rep', name: 'Other area' });
    await seedRequest(5, { status: 'denied', denyReason: 'Covered already' });
    const res = await call('GET', 'rep', { query: '?mine=1' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.limit, 20);
    assert.equal(body.requests.length, 4, 'the other user\'s request is excluded');
    assert.deepEqual(body.requests.map((r: { id: string }) => r.id), [ID(5), ID(3), ID(2), ID(1)], 'newest first');
    const denied = body.requests[0];
    assert.deepEqual(Object.keys(denied).sort(), ['createdAt', 'denyReason', 'id', 'name', 'note', 'polygon', 'status', 'territoryId']);
    assert.equal(denied.status, 'denied');
    assert.equal(denied.denyReason, 'Covered already');
    assert.equal(denied.territoryId, null);
    assert.ok(!body.requests.some((r: { name: string; requesterUid?: string }) => r.requesterUid || r.name === 'Other area'));
  });

  it('hard-caps at 20 even when more exist, and maps approving to pending', async () => {
    for (let n = 1; n <= 21; n++) await seedRequest(n);
    await seedRequest(22, { status: 'approving', name: 'Newest' });
    const body = await (await call('GET', 'rep', { query: '?mine=1' })).json();
    assert.equal(body.requests.length, 20);
    assert.equal(body.requests[0].id, ID(22));
    assert.equal(body.requests[0].name, 'Newest');
    assert.equal(body.requests[0].status, 'pending', 'approving reads as pending to the requester');
    assert.equal(body.requests[19].id, ID(3), 'the oldest two are dropped');
  });

  it('requires a bearer token; unapproved accounts are refused; a limit query cannot raise the cap', async () => {
    await seedRequest(1);
    assert.equal((await call('GET', null, { query: '?mine=1' })).status, 401);
    await db.collection('users').doc('pendingUser').set({ ...ACTIVE, role: 'setter', approved: false, approvalStatus: 'pending', name: 'P' });
    const pend = await call('GET', 'pendingUser', { query: '?mine=1' });
    assert.equal(pend.status, 403);
    assert.equal((await pend.json()).code, 'not_approved');
    const over = await (await call('GET', 'rep', { query: '?mine=1&limit=100000' })).json();
    assert.equal(over.limit, 20);
    // Admin list and badge stay admin-only even when a rep is signed in.
    assert.equal((await call('GET', 'rep')).status, 403);
    assert.equal((await call('GET', 'rep', { query: '?countOnly=1' })).status, 403);
    assert.equal((await call('GET', 'rep', { query: '?status=pending' })).status, 403);
  });

  it('demo and TEST accounts get an empty list (200) on GET ?mine=1; POST stays refused', async () => {
    const odd: Record<string, Record<string, unknown>> = {
      demoTeam: { ...ACTIVE, role: 'setter', name: 'Demo', team: 'TEST' },
      demoFlag: { ...ACTIVE, role: 'setter', name: 'Demo', isTestAccount: true },
      demoData: { ...ACTIVE, role: 'setter', name: 'Demo', testData: true },
    };
    for (const [id, data] of Object.entries(odd)) await db.collection('users').doc(id).set(data);
    // A leftover request for a test uid must not leak through the list.
    await seedRequest(9, { requesterUid: 'demoFlag', requesterName: 'Demo', name: 'Should not appear' });
    for (const id of Object.keys(odd)) {
      const res = await call('GET', id, { query: '?mine=1' });
      assert.equal(res.status, 200, id);
      const body = await res.json();
      assert.deepEqual(body.requests, [], id);
      assert.equal(body.limit, 20, id);
      const post = await call('POST', id, { body: { action: 'create', id: ID(100 + Object.keys(odd).indexOf(id)), name: 'Nope', polygon: square() } });
      assert.equal(post.status, 403, id);
      assert.equal((await post.json()).code, 'test_account', id);
    }
  });

  it('an admin using mine=1 sees only their own requests, not the review queue', async () => {
    await seedRequest(1);
    await seedRequest(2, { requesterUid: 'admin', requesterName: 'Admin', name: "Admin's area" });
    const mine = await (await call('GET', 'admin', { query: '?mine=1' })).json();
    assert.deepEqual(mine.requests.map((r: { id: string }) => r.id), [ID(2)]);
    const queue = await (await call('GET', 'admin')).json();
    assert.ok(queue.requests.some((r: { id: string }) => r.id === ID(1)));
  });
});

describe('territory requests: deny a request stuck in approving, safely against a concurrent approve', () => {
  it('denies an approving request with nothing assigned yet, without waiting for the claim to go stale; a later approve stops', async () => {
    await seedRequest(40, { status: 'approving', claimedBy: 'manager', claimedAtMs: clock });
    const res = await deny('admin', ID(40), 'wrong spot');
    assert.equal(res.status, 200);
    const d = (await reqDoc(40))!;
    assert.equal(d.status, 'denied'); assert.equal(d.denyReason, 'wrong spot'); assert.equal(d.claimedBy, null);
    const late = await approve('admin', ID(40));
    assert.equal(late.status, 409);
    assert.equal(await count('territories'), 0);
  });

  it('refuses to deny once the area is being assigned (territory exists); the approval finishes normally', async () => {
    await seedLead('p1', 42.905, -78.795);
    await seedRequest(41);
    let denyStatus = 0;
    const approveWithDeny = withHooks({ afterBegin: async () => { denyStatus = (await deny('admin', ID(41), 'too late')).status; } });
    const res = await approveWithDeny(41);
    assert.equal(denyStatus, 409);
    assert.equal(res.status, 200);
    assert.equal((await reqDoc(41))!.status, 'approved');
    assert.equal(await count('territories'), 1);
  });

  it('a deny that wins just before the area is created: approve stops and creates nothing', async () => {
    await seedRequest(42);
    const run = withHooks({ beforeBegin: async () => { assert.equal((await deny('admin', ID(42))).status, 200); } });
    // The pre-check runs before the hook, so this models a deny landing after the check: approve must roll back.
    await seedLead('p2', 42.905, -78.795);
    const res = await run(42);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.code, 'request_conflict');
    assert.match(body.error, /denied while it was being approved/);
    assert.equal((await reqDoc(42))!.status, 'denied');
    const live = await db.collection('territories').doc(ID(42)).get();
    assert.equal(live.exists, false, 'the area was taken back');
    assert.equal((await db.collection('leads').doc('p2').get()).data()!.assignedTo, undefined, 'the pin is back to unassigned');
    assert.equal((await db.collection('leads').doc('p2').get()).data()!.status, 'unclaimed');
  });

  it('only an admin can deny an approving request', async () => {
    await seedRequest(43, { status: 'approving', claimedBy: 'admin', claimedAtMs: clock });
    assert.equal((await deny('manager', ID(43))).status, 403);
    assert.equal((await reqDoc(43))!.status, 'approving');
  });
});
