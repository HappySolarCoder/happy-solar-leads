/**
 * Territory QA (Task A): /api/territory-management server logic against the LOCAL Firestore emulator.
 * Run ONLY through: npx firebase emulators:exec --only firestore --project demo-happy-solar \
 *   "npx tsx --test tests/territory-qa/territory-server.emu.test.ts"
 * Each test uses its own demo-* project id (fresh, empty database). Auth is stubbed: the bearer
 * token IS the uid. No network other than the emulator on localhost.
 *
 * Tests named BUG-Axx are EXPECTED TO FAIL on main@49db783 (evidence for findings/A-logic.md).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { NextRequest } from 'next/server';
import { createTerritoryHandlers } from '../../app/utils/server/territoryManagement';
import { runTerritoryAssignment } from '../../app/utils/server/territoryQueue';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under firebase emulators:exec (FIRESTORE_EMULATOR_HOST unset).');
if (process.env.GOOGLE_APPLICATION_CREDENTIALS) throw new Error('Refusing to run with real credentials in the environment.');

type Pt = { lat: number; lng: number };
const box = (lat: number, lng: number, d = 0.004): Pt[] => [
  { lat: lat - d, lng: lng - d }, { lat: lat - d, lng: lng + d }, { lat: lat + d, lng: lng + d }, { lat: lat + d, lng: lng - d },
];
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved' };

let n = 0;
const apps: App[] = [];
async function fresh() {
  const app = initializeApp({ projectId: `demo-tqa-${process.pid}-${++n}` }, `tqa-${n}`);
  apps.push(app);
  const db = getFirestore(app);
  const auth = {
    verifyIdToken: async (t: string) => ({ uid: t }),
    getUser: async (uid: string) => ({ uid, disabled: false }),
  };
  const queue = { ready: () => false, enqueue: async () => {} };
  const h = createTerritoryHandlers({ adminAuth: (() => auth) as never, adminDb: (() => db) as never, queue });
  const call = async (uid: string, body?: Record<string, unknown>, summary = false) => {
    const url = `http://localhost/api/territory-management${summary ? '?summary=1' : ''}`;
    const req = body
      ? new NextRequest(url, { method: 'POST', headers: { authorization: `Bearer ${uid}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      : new NextRequest(url, { headers: { authorization: `Bearer ${uid}` } });
    const res = await (body ? h.POST(req) : h.GET(req));
    return { status: res.status, json: (await res.json()) as any };
  };
  const users = async (rows: Record<string, Record<string, unknown>>) => {
    for (const [id, d] of Object.entries(rows)) await db.collection('users').doc(id).set({ name: id, ...d });
  };
  const leads = async (count: number, center: Pt, spread: number, extra: Record<string, unknown> = {}, prefix = 'L') => {
    let batch = db.batch(); const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = `${prefix}${String(i).padStart(4, '0')}`; ids.push(id);
      batch.set(db.collection('leads').doc(id), {
        lat: center.lat - spread + (2 * spread * ((i * 7919) % count)) / count,
        lng: center.lng - spread + (2 * spread * ((i * 104729) % count)) / count,
        status: 'unclaimed', ...extra,
      });
      if (i % 400 === 399) { await batch.commit(); batch = db.batch(); }
    }
    await batch.commit();
    return ids;
  };
  return { db, call, users, leads, auth };
}

const STAFF = {
  admin: { role: 'admin', team: 'HQ', ...ACTIVE },
  admin2: { role: 'admin', team: 'HQ', ...ACTIVE },
  mgrA: { role: 'manager', team: 'A', ...ACTIVE },
  mgrB: { role: 'manager', team: 'B', ...ACTIVE },
  mgrNoTeam: { role: 'manager', ...ACTIVE },
  mgrPending: { role: 'manager', team: 'A', approvalStatus: 'pending' },
  repA: { role: 'setter', team: 'A', ...ACTIVE },
  repA2: { role: 'setter', team: 'A', ...ACTIVE },
  repB: { role: 'setter', team: 'B', ...ACTIVE },
  closerA: { role: 'closer', team: 'A', ...ACTIVE },
  salesA: { role: 'sales', team: 'A', ...ACTIVE },
  inactiveA: { role: 'setter', team: 'A', isActive: false },
  testAcct: { role: 'setter', team: 'TEST', ...ACTIVE },
};

async function v2Create(t: Awaited<ReturnType<typeof fresh>>, actor: string, userId: string, polygon: Pt[], name = 'Area') {
  const requestId = randomUUID();
  const begin = await t.call(actor, { action: 'begin-assignment', kind: 'create', requestId, name, userId, polygon });
  return { requestId, begin };
}
async function v2Finish(t: Awaited<ReturnType<typeof fresh>>, actor: string, id: string, operationId: string) {
  let r: any = { json: { done: false } }; let pages = 0;
  while (!r.json.done) {
    r = await t.call(actor, { action: 'continue-assignment', id, operationId });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    if (++pages > 100) throw new Error('did not finish');
  }
  return { ...r.json, pages };
}

describe('territory-management server (emulator)', { concurrency: 1 }, () => {
  before(async () => {});

  it('V1 preview + create assigns eligible pins, stamps territoryId/lastAssignedTo and is idempotent on replay', async () => {
    const t = await fresh(); await t.users(STAFF);
    const c = { lat: 40.0, lng: -83.0 };
    await t.leads(5, c, 0.002);
    await t.db.collection('leads').doc('worked').set({ lat: 40.0, lng: -83.0, status: 'not-home', dispositionedAt: new Date().toISOString() });
    await t.db.collection('leads').doc('other').set({ lat: 40.001, lng: -83.001, status: 'assigned', assignedTo: 'repB' });
    const poly = box(c.lat, c.lng);
    const pv = await t.call('mgrA', { action: 'preview', polygon: poly, userId: 'repA' });
    assert.equal(pv.status, 200);
    assert.equal(pv.json.eligible, 5);
    const body = { action: 'create', requestId: randomUUID(), name: 'North', userId: 'repA', polygon: poly, candidates: pv.json.candidates.filter((x: any) => x.eligible).map((x: any) => ({ id: x.id, version: x.version })) };
    const r1 = await t.call('mgrA', body);
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    assert.equal(r1.json.changed, 5);
    const l = (await t.db.collection('leads').doc('L0000').get()).data()!;
    assert.equal(l.assignedTo, 'repA'); assert.equal(l.territoryId, body.requestId); assert.equal(l.status, 'assigned');
    assert.equal((await t.db.collection('leads').doc('worked').get()).data()!.assignedTo, undefined, 'worked pin untouched');
    assert.equal((await t.db.collection('leads').doc('other').get()).data()!.assignedTo, 'repB', 'other rep pin untouched');
    const r2 = await t.call('mgrA', body);
    assert.equal(r2.status, 200); assert.equal(r2.json.replayed, true); assert.equal(r2.json.changed, 5);
  });

  it('V1 and V2 create reject an overlapping boundary (409)', async () => {
    const t = await fresh(); await t.users(STAFF);
    const a = await v2Create(t, 'admin', 'repA', box(40, -83));
    assert.equal(a.begin.status, 200);
    const b = await v2Create(t, 'admin', 'repA2', box(40.003, -83.003));
    assert.equal(b.begin.status, 409);
    const v1 = await t.call('admin', { action: 'create', requestId: randomUUID(), name: 'X', userId: 'repA2', polygon: box(40.003, -83.003), candidates: [] });
    assert.equal(v1.status, 409);
  });

  it('two concurrent overlapping V2 creates: exactly one wins (transactional overlap check)', async () => {
    const t = await fresh(); await t.users(STAFF);
    const [x, y] = await Promise.all([
      v2Create(t, 'admin', 'repA', box(41, -83)),
      v2Create(t, 'admin2', 'repA2', box(41.002, -83.002)),
    ]);
    const ok = [x.begin.status, y.begin.status].filter((s) => s === 200).length;
    assert.equal(ok, 1, `statuses ${x.begin.status} ${y.begin.status}`);
    assert.equal((await t.db.collection('territories').get()).size, 1);
  });

  it('V2 paged create: 450 pins over 3 pages, all assigned; begin replay returns progress; done=true at end', async () => {
    const t = await fresh(); await t.users(STAFF);
    await t.leads(450, { lat: 40, lng: -83 }, 0.003);
    const { requestId, begin } = await v2Create(t, 'mgrA', 'repA', box(40, -83));
    assert.equal(begin.status, 200, JSON.stringify(begin.json));
    const replay = await t.call('mgrA', { action: 'begin-assignment', kind: 'create', requestId, name: 'Area', userId: 'repA', polygon: box(40, -83) });
    assert.equal(replay.status, 200); assert.equal(replay.json.operationId, requestId);
    const done = await v2Finish(t, 'mgrA', requestId, requestId);
    assert.equal(done.changed, 450); assert.equal(done.pages, 3);
    const terr = (await t.db.collection('territories').doc(requestId).get()).data()!;
    assert.equal(terr.assignment.done, true); assert.equal(terr.leadCount, 450);
    const stale = await t.db.collection('leads').where('assignedTo', '==', 'repA').count().get();
    assert.equal(stale.data().count, 450);
  });

  it('stalled V2 job (assignment.done=false) blocks V1+V2 transfer until resumed; another admin can resume via continue-assignment', async () => {
    const t = await fresh(); await t.users(STAFF);
    await t.leads(250, { lat: 40, lng: -83 }, 0.003);
    const { requestId } = await v2Create(t, 'admin', 'repA', box(40, -83));
    const one = await t.call('admin', { action: 'continue-assignment', id: requestId, operationId: requestId });
    assert.equal(one.json.done, false); // stall after 1 page (worker died)
    const list = await t.call('admin2', undefined, true);
    const area = list.json.territories.find((x: any) => x.id === requestId);
    const v2t = await t.call('admin2', { action: 'begin-assignment', kind: 'transfer', requestId: randomUUID(), id: requestId, version: area.version, userId: 'repA2' });
    assert.equal(v2t.status, 409); assert.match(v2t.json.error, /Resume/);
    const v1t = await t.call('admin2', { action: 'transfer', requestId: randomUUID(), id: requestId, version: area.version, userId: 'repA2' });
    assert.equal(v1t.status, 409);
    const done = await v2Finish(t, 'admin2', requestId, requestId);
    assert.equal(done.changed, 250);
  });

  it('BUG-A04: background worker can never finish a job whose original actor was deactivated, even after another admin taps Retry', async () => {
    const t = await fresh(); await t.users(STAFF);
    await t.leads(250, { lat: 40, lng: -83 }, 0.003);
    const { requestId } = await v2Create(t, 'mgrA', 'repA', box(40, -83));
    await t.call('mgrA', { action: 'continue-assignment', id: requestId, operationId: requestId });
    await t.db.collection('users').doc('mgrA').update({ isActive: false }); // manager leaves
    // admin presses "Retry background assignment" -> server enqueues -> worker runs with op.actorId (mgrA)
    let error: unknown = null;
    try {
      await runTerritoryAssignment({ id: requestId, operationId: requestId }, { db: () => t.db, auth: () => t.auth, enqueue: async () => {} } as never);
    } catch (e) { error = e; }
    const terr = (await t.db.collection('territories').doc(requestId).get()).data()!;
    assert.equal(error, null, `worker threw ${(error as Error)?.message} (status ${(error as any)?.status}); Cloud Tasks retries then drops it`);
    assert.equal(terr.assignment.done, true, 'territory left assignment.done=false (blocks transfers)');
  });

  it('BUG-A02: V1 "transfer" of a V2-created territory moves 0 pins but hands the boundary to the new rep (pins stay with old rep)', async () => {
    const t = await fresh(); await t.users(STAFF);
    await t.leads(20, { lat: 40, lng: -83 }, 0.003);
    const { requestId } = await v2Create(t, 'admin', 'repA', box(40, -83));
    await v2Finish(t, 'admin', requestId, requestId);
    const area = (await t.call('admin', undefined, true)).json.territories.find((x: any) => x.id === requestId);
    const r = await t.call('admin', { action: 'transfer', requestId: randomUUID(), id: requestId, version: area.version, userId: 'repA2' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const terr = (await t.db.collection('territories').doc(requestId).get()).data()!;
    assert.equal(terr.userId, 'repA2', 'boundary moved');
    const stillOld = (await t.db.collection('leads').where('assignedTo', '==', 'repA').count().get()).data().count;
    assert.equal(stillOld, 0, `${stillOld} unworked pins kept assignedTo=old rep after transfer (changed=${r.json.changed})`);
  });

  it('BUG-A05: V2 transfer skips unworked pins of the old owner inside the boundary that lack territoryId (assigned by web bulk-assign / upload / pin-drop)', async () => {
    const t = await fresh(); await t.users(STAFF);
    await t.leads(10, { lat: 40, lng: -83 }, 0.003);
    const { requestId } = await v2Create(t, 'admin', 'repA', box(40, -83));
    await v2Finish(t, 'admin', requestId, requestId);
    // Web paths (LeadAssignmentPanel / UploadModal / LeadMap pin drop) assign with saveLeadAsync and never set territoryId.
    await t.leads(5, { lat: 40, lng: -83 }, 0.003, { status: 'assigned', assignedTo: 'repA' }, 'W');
    const area = (await t.call('admin', undefined, true)).json.territories.find((x: any) => x.id === requestId);
    const op = randomUUID();
    const b = await t.call('admin', { action: 'begin-assignment', kind: 'transfer', requestId: op, id: requestId, version: area.version, userId: 'repA2' });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    const done = await v2Finish(t, 'admin', requestId, op);
    const left = (await t.db.collection('leads').where('assignedTo', '==', 'repA').get()).docs.map((d) => d.id);
    assert.deepEqual(left, [], `transfer moved ${done.changed}, skipped ${done.skipped}; these unworked pins stayed with the old rep`);
  });

  it('BUG-A03: a live web-drawn territory (closed ring, 200 vertices) cannot be transferred through the API (V1 or V2)', async () => {
    const t = await fresh(); await t.users(STAFF);
    const ring = Array.from({ length: 200 }, (_, i) => ({ lat: 40 + 0.003 * Math.sin((2 * Math.PI * i) / 200), lng: -83 + 0.003 * Math.cos((2 * Math.PI * i) / 200) }));
    ring.push(ring[0]);
    // Two live-style territories: a transfer rewrites the document (its version changes, and a V2 transfer stays
    // unfinished until it is continued), so the V2 and V1 paths each get their own web-drawn area.
    for (const id of ['webT', 'webT1']) await t.db.collection('territories').doc(id).set({ userId: 'repA', userName: 'repA', userColor: '#123456', polygon: id === 'webT' ? ring : ring.map((p) => ({ lat: p.lat + 0.1, lng: p.lng })), leadIds: [], createdAt: new Date().toISOString(), createdBy: 'admin' });
    const areas = (await t.call('admin', undefined, true)).json.territories;
    const versionOf = (id: string) => areas.find((x: any) => x.id === id).version;
    const v2 = await t.call('admin', { action: 'begin-assignment', kind: 'transfer', requestId: randomUUID(), id: 'webT', version: versionOf('webT'), userId: 'repA2' });
    const v1 = await t.call('admin', { action: 'transfer', requestId: randomUUID(), id: 'webT1', version: versionOf('webT1'), userId: 'repA2' });
    assert.deepEqual([v2.status, v1.status], [200, 200], `V2: ${v2.json.error} | V1: ${v1.json.error}`);
  });

  it('archive during a running V2 assignment: allowed; continue then 409; already-moved pins keep the rep (documented behaviour)', async () => {
    const t = await fresh(); await t.users(STAFF);
    await t.leads(250, { lat: 40, lng: -83 }, 0.003);
    const { requestId } = await v2Create(t, 'admin', 'repA', box(40, -83));
    await t.call('admin', { action: 'continue-assignment', id: requestId, operationId: requestId });
    const area = (await t.call('admin', undefined, true)).json.territories.find((x: any) => x.id === requestId);
    const a = await t.call('admin', { action: 'archive', requestId: randomUUID(), id: requestId, version: area.version });
    assert.equal(a.status, 200);
    const c = await t.call('admin', { action: 'continue-assignment', id: requestId, operationId: requestId });
    assert.equal(c.status, 409);
    const moved = (await t.db.collection('leads').where('assignedTo', '==', 'repA').count().get()).data().count;
    assert.equal(moved, 200, 'first page stays assigned to repA with a territoryId that no longer exists');
    assert.equal((await t.db.collection('archived_territories').doc(requestId).get()).exists, true);
  });

  it('stale version: transfer/rename with an old version is rejected (409)', async () => {
    const t = await fresh(); await t.users(STAFF);
    const { requestId } = await v2Create(t, 'admin', 'repA', box(40, -83));
    await v2Finish(t, 'admin', requestId, requestId);
    const area = (await t.call('admin', undefined, true)).json.territories.find((x: any) => x.id === requestId);
    const r1 = await t.call('admin', { action: 'rename', requestId: randomUUID(), id: requestId, version: area.version, name: 'One' });
    assert.equal(r1.status, 200);
    const r2 = await t.call('admin2', { action: 'rename', requestId: randomUUID(), id: requestId, version: area.version, name: 'Two' });
    assert.equal(r2.status, 409);
  });

  it('role matrix: only approved admin/manager manage; managers are team-scoped; recipients must be active setter/closer/manager/admin', async () => {
    const t = await fresh(); await t.users(STAFF);
    const begin = async (actor: string, userId: string, lat: number) =>
      (await t.call(actor, { action: 'begin-assignment', kind: 'create', requestId: randomUUID(), name: 'x', userId, polygon: box(lat, -83, 0.001) })).status;
    const results: Record<string, number> = {
      'admin->repB': await begin('admin', 'repB', 40.00),
      'mgrA->repA': await begin('mgrA', 'repA', 40.01),
      'mgrA->closerA': await begin('mgrA', 'closerA', 40.02),
      'mgrA->repB': await begin('mgrA', 'repB', 40.03),
      'mgrA->inactiveA': await begin('mgrA', 'inactiveA', 40.04),
      'mgrA->salesA': await begin('mgrA', 'salesA', 40.05),
      'mgrNoTeam->repA': await begin('mgrNoTeam', 'repA', 40.06),
      'mgrPending->repA': await begin('mgrPending', 'repA', 40.07),
      'repA->repA': await begin('repA', 'repA', 40.08),
      'closerA->closerA': await begin('closerA', 'closerA', 40.09),
      'testAcct->testAcct': await begin('testAcct', 'testAcct', 40.10),
      'ghost->repA': await begin('ghost', 'repA', 40.11),
    };
    assert.deepEqual(results, {
      'admin->repB': 200, 'mgrA->repA': 200, 'mgrA->closerA': 200, 'mgrA->repB': 403, 'mgrA->inactiveA': 403,
      'mgrA->salesA': 403, 'mgrNoTeam->repA': 403, 'mgrPending->repA': 403, 'repA->repA': 403,
      'closerA->closerA': 403, 'testAcct->testAcct': 403, 'ghost->repA': 403,
    });
    // GET is team-scoped for managers
    const g = await t.call('mgrB', undefined, true);
    assert.ok(g.json.territories.every((x: any) => x.userId !== 'repA'));
    assert.ok(g.json.members.every((m: any) => m.team === 'B'));
  });

  it('manager cannot archive/transfer another team\'s territory (403)', async () => {
    const t = await fresh(); await t.users(STAFF);
    const { requestId } = await v2Create(t, 'admin', 'repB', box(40, -83));
    await v2Finish(t, 'admin', requestId, requestId);
    const area = (await t.call('admin', undefined, true)).json.territories.find((x: any) => x.id === requestId);
    const a = await t.call('mgrA', { action: 'archive', requestId: randomUUID(), id: requestId, version: area.version });
    assert.equal(a.status, 403);
    const tr = await t.call('mgrA', { action: 'begin-assignment', kind: 'transfer', requestId: randomUUID(), id: requestId, version: area.version, userId: 'repA' });
    assert.equal(tr.status, 403);
  });

  it('worker route secret: rejects missing/short/wrong secrets', async () => {
    const { authorizedTerritoryWorker } = await import('../../app/utils/server/territoryQueue');
    const old = process.env.TERRITORY_TASK_SECRET;
    try {
      delete process.env.TERRITORY_TASK_SECRET;
      assert.equal(authorizedTerritoryWorker(''), false);
      assert.equal(authorizedTerritoryWorker(null), false);
      process.env.TERRITORY_TASK_SECRET = 'x'.repeat(40);
      assert.equal(authorizedTerritoryWorker('x'.repeat(39)), false);
      assert.equal(authorizedTerritoryWorker('y'.repeat(40)), false);
      assert.equal(authorizedTerritoryWorker('x'.repeat(40)), true);
    } finally {
      if (old === undefined) delete process.env.TERRITORY_TASK_SECRET; else process.env.TERRITORY_TASK_SECRET = old;
    }
  });

  it('cleanup', async () => { for (const a of apps) await deleteApp(a); });
});
