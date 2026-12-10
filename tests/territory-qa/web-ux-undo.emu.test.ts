/**
 * Web UX P0-2: create, transfer and delete each have a working Undo through the same client the screen uses
 * (version fetched first, one requestId re-sent), and slow-success retries never double-apply.
 *   npx firebase emulators:exec --only firestore --project demo-happy-solar "npx tsx --test tests/territory-qa/web-ux-undo.emu.test.ts"
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { NextRequest } from 'next/server';
import { createTerritoryHandlers } from '../../app/utils/server/territoryManagement';
import { archiveTerritoryViaApi, boundaryForSave, createTerritoryViaApi, fetchTerritoryVersion, loadManagedTerritories, restoreTerritoryViaApi, transferTerritoryViaApi, undoAssignmentViaApi, TerritoryApiError, type TerritoryApiDeps } from '../../app/utils/territoryApi';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under firebase emulators:exec.');
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved' };
const db = getFirestore(initializeApp({ projectId: 'demo-web-ux-undo' }, 'web-ux-undo'));
const auth = { verifyIdToken: async (t: string) => ({ uid: t }), getUser: async (uid: string) => ({ uid, disabled: false }) };
const handlers = createTerritoryHandlers({ adminAuth: (() => auth) as never, adminDb: (() => db) as never, queue: { ready: () => false, enqueue: async () => {} } });
const as = (uid: string): TerritoryApiDeps => ({
  token: async () => uid,
  fetch: (async (url: string, init: RequestInit) => {
    const req = new NextRequest(`http://localhost${url}`, init as never);
    return init.method === 'POST' ? handlers.POST(req) : handlers.GET(req);
  }) as never,
});
const box = (lat: number, lng: number, d = 0.004) => [[lat - d, lng - d], [lat - d, lng + d], [lat + d, lng + d], [lat + d, lng - d]] as [number, number][];
const lead = async (id: string) => (await db.collection('leads').doc(id).get()).data()!;
const uuid = () => crypto.randomUUID();

describe('web UX undo', { concurrency: 1 }, () => {
  it('seed', async () => {
    for (const [id, d] of Object.entries({ mgr: { role: 'manager', team: 'A' }, repA: { role: 'setter', team: 'A' }, repB: { role: 'setter', team: 'A' } }))
      await db.collection('users').doc(id).set({ name: id, ...ACTIVE, ...d });
    const batch = db.batch();
    for (let i = 0; i < 12; i++) batch.set(db.collection('leads').doc(`U${i}`), { lat: 30 + (i % 4) * 0.001 - 0.002, lng: -90 + Math.floor(i / 4) * 0.001 - 0.002, status: 'unclaimed' });
    await batch.commit();
  });

  it('create then Undo: pins go back to unassigned and the area disappears; a replayed Undo is a no-op', async () => {
    const made = await createTerritoryViaApi(as('mgr'), { userId: 'repA', name: 'A area', polygon: boundaryForSave(box(30, -90)) });
    assert.equal(made.changed, 12);
    assert.equal((await lead('U0')).assignedTo, 'repA');
    const undoId = uuid();
    const undone = await undoAssignmentViaApi(as('mgr'), { id: made.id, requestId: undoId });
    assert.equal(undone.changed, 12);
    const after = await lead('U0');
    assert.ok(!after.assignedTo, 'pin is unassigned again'); assert.equal(after.status, 'unclaimed');
    assert.equal((await loadManagedTerritories(as('mgr'))).some((t) => t.id === made.id), false);
    const replay = await undoAssignmentViaApi(as('mgr'), { id: made.id, requestId: undoId });
    assert.equal(replay.id, made.id, 'same requestId after success replays, never errors or double-applies');
  });

  it('a slow success followed by Try again (same requestId) assigns once and one Undo restores everything', async () => {
    const requestId = uuid(); const polygon = boundaryForSave(box(30, -90));
    const first = await createTerritoryViaApi(as('mgr'), { requestId, userId: 'repA', name: 'A area', polygon });
    const retry = await createTerritoryViaApi(as('mgr'), { requestId, userId: 'repA', name: 'A area', polygon });
    assert.equal(retry.id, first.id);
    assert.equal((await db.collection('territories').get()).docs.filter((d) => !d.data().archived).length, 1);
    await undoAssignmentViaApi(as('mgr'), { id: first.id });
    assert.ok(!(await lead('U3')).assignedTo);
  });

  it('transfer then Undo: pins and the area return to the previous rep (priorAssignedTo/priorStatus kept)', async () => {
    const made = await createTerritoryViaApi(as('mgr'), { userId: 'repA', name: 'A area', polygon: boundaryForSave(box(30, -90)) });
    const v = await fetchTerritoryVersion(as('mgr'), made.id);
    const moved = await transferTerritoryViaApi(as('mgr'), { id: made.id, version: v.version, userId: 'repB' });
    assert.equal(moved.changed, 12);
    const l = await lead('U0');
    assert.equal(l.assignedTo, 'repB'); assert.equal(l.priorAssignedTo, 'repA'); assert.ok('priorStatus' in l);
    await undoAssignmentViaApi(as('mgr'), { id: made.id });
    assert.equal((await lead('U0')).assignedTo, 'repA');
    const t = (await loadManagedTerritories(as('mgr'))).find((x) => x.id === made.id)!;
    assert.equal(t.userId, 'repA');
    await undoAssignmentViaApi(as('mgr'), { id: made.id }).then(
      () => assert.fail('a second undo of the same assignment must be refused'),
      (e: TerritoryApiError) => assert.equal(e.code, 'nothing_to_undo'),
    );
    await archiveTerritoryViaApi(as('mgr'), { id: made.id, version: t.version! });
  });

  it('delete then Undo (restore): the area is back with its rep; restore on a live area is refused', async () => {
    const made = await createTerritoryViaApi(as('mgr'), { userId: 'repB', name: 'B area', polygon: boundaryForSave(box(30, -90)) });
    const pinOwnerBefore = (await lead('U0')).assignedTo;
    const t = (await loadManagedTerritories(as('mgr'))).find((x) => x.id === made.id)!;
    await archiveTerritoryViaApi(as('mgr'), { id: made.id, version: t.version! });
    assert.equal((await loadManagedTerritories(as('mgr'))).some((x) => x.id === made.id), false);
    const restored = await restoreTerritoryViaApi(as('mgr'), { id: made.id });
    assert.equal(restored.id, made.id);
    const back = (await loadManagedTerritories(as('mgr'))).find((x) => x.id === made.id)!;
    assert.equal(back.userId, 'repB');
    assert.equal((await lead('U0')).assignedTo, pinOwnerBefore, 'delete and restore leave every pin with its rep');
    await assert.rejects(restoreTerritoryViaApi(as('mgr'), { id: made.id }), (e: TerritoryApiError) => ['nothing_to_undo', 'stale_version'].includes(e.code));
  });

  it('Undo fetches the CURRENT version first, so an unrelated touch of the area does not block it', async () => {
    const made = await createTerritoryViaApi(as('mgr'), { userId: 'repA', name: 'A area', polygon: boundaryForSave(box(31, -90)) });
    const stale = await fetchTerritoryVersion(as('mgr'), made.id);
    await db.collection('territories').doc(made.id).update({ touched: Date.now() });
    const cur = await fetchTerritoryVersion(as('mgr'), made.id);
    assert.notEqual(stale.version, cur.version);
    const undone = await undoAssignmentViaApi(as('mgr'), { id: made.id });
    assert.equal(undone.id, made.id);
  });
});
