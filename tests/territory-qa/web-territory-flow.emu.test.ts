/**
 * A-10 / A-01: the web draw -> assign -> delete flow goes through /api/territory-management (the same V2 path as the
 * phone app), for a TEAM MANAGER, against the Firestore emulator. Run:
 *   npx firebase emulators:exec --only firestore --project demo-happy-solar "npx tsx --test tests/territory-qa/web-territory-flow.emu.test.ts"
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { NextRequest } from 'next/server';
import { createTerritoryHandlers } from '../../app/utils/server/territoryManagement';
import { archiveTerritoryViaApi, boundaryForSave, createTerritoryViaApi, loadManagedTerritories, TerritoryApiError, type TerritoryApiDeps } from '../../app/utils/territoryApi';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under firebase emulators:exec.');
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved' };
const db = getFirestore(initializeApp({ projectId: 'demo-web-territory-flow' }, 'web-flow'));
const auth = { verifyIdToken: async (t: string) => ({ uid: t }), getUser: async (uid: string) => ({ uid, disabled: false }) };
const handlers = createTerritoryHandlers({ adminAuth: (() => auth) as never, adminDb: (() => db) as never, queue: { ready: () => false, enqueue: async () => {} } });

// The browser's fetch, answered by the real route handlers.
const as = (uid: string): TerritoryApiDeps => ({
  token: async () => uid,
  fetch: (async (url: string, init: RequestInit) => {
    const req = new NextRequest(`http://localhost${url}`, init as never);
    return init.method === 'POST' ? handlers.POST(req) : handlers.GET(req);
  }) as never,
});
const box = (lat: number, lng: number, d = 0.004) => [[lat - d, lng - d], [lat - d, lng + d], [lat + d, lng + d], [lat + d, lng - d]] as [number, number][];

describe('web territory flow through the API', { concurrency: 1 }, () => {
  it('seed', async () => {
    const users: Record<string, Record<string, unknown>> = {
      mgrA: { role: 'manager', team: 'A', ...ACTIVE }, mgrNoTeam: { role: 'manager', ...ACTIVE }, mgrB: { role: 'manager', team: 'B', ...ACTIVE },
      repA: { role: 'setter', team: 'A', ...ACTIVE }, repA2: { role: 'setter', team: 'A', ...ACTIVE }, repB: { role: 'setter', team: 'B', ...ACTIVE },
      setter: { role: 'setter', team: 'A', ...ACTIVE },
    };
    for (const [id, d] of Object.entries(users)) await db.collection('users').doc(id).set({ name: id, ...d });
    const batch = db.batch();
    for (let i = 0; i < 30; i++) batch.set(db.collection('leads').doc(`P${i}`), { lat: 41 + (i % 6) * 0.001 - 0.003, lng: -83 + Math.floor(i / 6) * 0.001 - 0.002, status: 'unclaimed' });
    batch.set(db.collection('leads').doc('worked'), { lat: 41, lng: -83, status: 'not-home', assignedTo: 'repB', dispositionedAt: new Date() });
    batch.set(db.collection('leads').doc('claimedByOther'), { lat: 41.001, lng: -83.001, status: 'claimed', claimedBy: 'repA2' });
    await batch.commit();
  });

  it('A-01: a team manager draws a freehand area, assigns it to a rep on their team, and deletes it', async () => {
    // A web freehand trace: hundreds of samples, a closing point, and repeated samples when the mouse paused.
    const trace = Array.from({ length: 400 }, (_, i) => [41 + 0.004 * Math.sin((2 * Math.PI * i) / 400), -83 + 0.004 * Math.cos((2 * Math.PI * i) / 400)] as [number, number]);
    trace.splice(10, 0, trace[10]);
    trace.push(trace[0]);
    const boundary = boundaryForSave(trace);
    assert.ok(boundary.length >= 3 && boundary.length <= 80, `simplified to ${boundary.length}`);
    const seen: number[] = [];
    const made = await createTerritoryViaApi(as('mgrA'), { userId: 'repA', name: 'Elm Grove', polygon: boundary }, (p) => seen.push(p.changed));
    assert.equal(made.changed, 30, 'every unworked pin inside is assigned; worked/claimed pins are skipped');
    assert.equal((await db.collection('leads').doc('worked').get()).data()!.assignedTo, 'repB');
    assert.equal((await db.collection('leads').doc('claimedByOther').get()).data()!.assignedTo, undefined);
    assert.equal((await db.collection('leads').doc('P0').get()).data()!.territoryId, made.id, 'ownership carries the territory id');
    const list = await loadManagedTerritories(as('mgrA'));
    const mine = list.find((t) => t.id === made.id)!;
    assert.equal(mine.userId, 'repA');
    assert.ok(mine.version);
    await archiveTerritoryViaApi(as('mgrA'), { id: made.id, version: mine.version! });
    assert.equal((await loadManagedTerritories(as('mgrA'))).some((t) => t.id === made.id), false);
    assert.equal((await db.collection('leads').doc('P0').get()).data()!.assignedTo, 'repA', 'delete keeps pins with their rep and their history');
  });

  it('retrying a create with the same request id does not make a second territory', async () => {
    const before = (await db.collection('territories').get()).size;
    const requestId = crypto.randomUUID();
    const poly = boundaryForSave(box(42, -83));
    await createTerritoryViaApi(as('mgrA'), { requestId, userId: 'repA', name: 'Twice', polygon: poly });
    await createTerritoryViaApi(as('mgrA'), { requestId, userId: 'repA', name: 'Twice', polygon: poly });
    assert.equal((await db.collection('territories').get()).size, before + 1);
  });

  it('an overlap is refused with the server message and nothing is written', async () => {
    const before = (await db.collection('territories').get()).size;
    await assert.rejects(
      createTerritoryViaApi(as('mgrA'), { userId: 'repA2', name: 'Overlap', polygon: boundaryForSave(box(42.001, -83.001)) }),
      (e: TerritoryApiError) => e.status === 409 && /overlaps a saved territory/.test(e.message),
    );
    assert.equal((await db.collection('territories').get()).size, before);
  });

  it('a manager cannot assign to another team (403) and a rep is refused the API', async () => {
    await assert.rejects(createTerritoryViaApi(as('mgrA'), { userId: 'repB', name: 'x', polygon: boundaryForSave(box(43, -83)) }), (e: TerritoryApiError) => e.status === 403);
    await assert.rejects(loadManagedTerritories(as('setter')), (e: TerritoryApiError) => e.status === 403);
  });

  it('no rep means no assignment: the server never defaults to the caller', async () => {
    await assert.rejects(createTerritoryViaApi(as('mgrA'), { userId: '', name: 'x', polygon: boundaryForSave(box(44, -83)) }), (e: TerritoryApiError) => e.code === 'rep_required');
    for (const body of [{ userId: '' }, {}, { userId: null }]) {
      const res = await handlers.POST(new NextRequest('http://localhost/api/territory-management', { method: 'POST', headers: { authorization: 'Bearer mgrA', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'begin-assignment', kind: 'create', requestId: crypto.randomUUID(), name: 'x', polygon: boundaryForSave(box(44, -83)), ...body }) }));
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /Choose a rep/);
    }
  });

  it('a boundary that cannot be saved is explained before any call', () => {
    assert.throws(() => boundaryForSave([[40, -83], [40.01, -82.99], [40, -82.99], [40.01, -83]]), /cross/);
  });
});
