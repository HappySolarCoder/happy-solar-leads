/**
 * Wire contract for /api/territory-management, pinned for the 14.31 phones (V2 begin/continue/save-background, V1
 * rename/archive, three error strings, the idempotency fingerprint) plus the additive codes, undo, restore and version
 * read. Run: npx firebase emulators:exec --only firestore --project demo-happy-solar "npx tsx --test tests/territory-qa/territory-contract.emu.test.ts"
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { NextRequest } from 'next/server';
import { createTerritoryHandlers } from '../../app/utils/server/territoryManagement';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under firebase emulators:exec.');
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved' };
const box = (lat: number, lng: number, d = 0.004) => [{ lat: lat - d, lng: lng - d }, { lat: lat - d, lng: lng + d }, { lat: lat + d, lng: lng + d }, { lat: lat + d, lng: lng - d }];
let n = 0;
async function fresh() {
  const db = getFirestore(initializeApp({ projectId: `demo-contract-${process.pid}-${++n}` }, `c${n}`));
  const auth = { verifyIdToken: async (t: string) => ({ uid: t }), getUser: async (uid: string) => ({ uid, disabled: false }) };
  const h = createTerritoryHandlers({ adminAuth: (() => auth) as never, adminDb: (() => db) as never, queue: { ready: () => false, enqueue: async () => {} } });
  const call = async (uid: string, body?: Record<string, unknown> | string, query = '') => {
    const url = `http://localhost/api/territory-management${query}`;
    const req = body === undefined ? new NextRequest(url, { headers: { authorization: `Bearer ${uid}` } })
      : new NextRequest(url, { method: 'POST', headers: { authorization: `Bearer ${uid}`, 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const res = await (body === undefined ? h.GET(req) : h.POST(req));
    return { status: res.status, json: (await res.json()) as any };
  };
  const users: Record<string, Record<string, unknown>> = {
    admin: { role: 'admin', team: 'HQ', ...ACTIVE }, mgrA: { role: 'manager', team: 'A', ...ACTIVE }, mgrNoTeam: { role: 'manager', ...ACTIVE },
    repA: { role: 'setter', team: 'A', ...ACTIVE }, repA2: { role: 'setter', team: 'A', ...ACTIVE }, repB: { role: 'setter', team: 'B', ...ACTIVE },
  };
  for (const [id, d] of Object.entries(users)) await db.collection('users').doc(id).set({ name: id, ...d });
  const leads = async (count: number, lat = 40, lng = -83, extra: Record<string, unknown> = {}, prefix = 'L') => {
    const b = db.batch();
    for (let i = 0; i < count; i++) b.set(db.collection('leads').doc(`${prefix}${i}`), { lat: lat - 0.003 + (i % 10) * 0.0006, lng: lng - 0.003 + Math.floor(i / 10) * 0.0006, status: 'unclaimed', ...extra });
    await b.commit();
  };
  const create = async (uid: string, userId: string, polygon = box(40, -83)) => {
    const requestId = randomUUID();
    const b = await call(uid, { action: 'begin-assignment', kind: 'create', requestId, name: 'Area', userId, polygon });
    assert.equal(b.status, 200, JSON.stringify(b.json));
    let p = b.json;
    for (let i = 0; i < 30 && !p.done; i++) p = (await call(uid, { action: 'continue-assignment', id: requestId, operationId: requestId })).json;
    return { requestId, ...p };
  };
  const version = async (uid: string, id: string) => (await call(uid, undefined, `?version=${id}`)).json.version as string;
  return { db, call, leads, create, version };
}
const assigned = async (db: FirebaseFirestore.Firestore, who: string) => (await db.collection('leads').where('assignedTo', '==', who).count().get()).data().count;

describe('14.31 wire contract (must not change)', { concurrency: 1 }, () => {
  it('V2 begin and continue return exactly the documented keys', async () => {
    const t = await fresh(); await t.leads(20);
    const requestId = randomUUID();
    const b = await t.call('admin', { action: 'begin-assignment', kind: 'create', requestId, name: 'Area', userId: 'repA', polygon: box(40, -83) });
    assert.deepEqual(Object.keys(b.json).sort(), ['changed', 'done', 'id', 'operationId', 'scanned', 'skipped', 'success']);
    assert.equal(b.json.id, requestId); assert.equal(b.json.operationId, requestId); assert.equal(b.json.done, false);
    const c = await t.call('admin', { action: 'continue-assignment', id: requestId, operationId: requestId });
    assert.deepEqual(Object.keys(c.json).sort(), ['changed', 'done', 'id', 'operationId', 'scanned', 'skipped', 'success']);
    assert.equal(c.json.done, true); assert.equal(c.json.changed, 20);
  });

  it('exact error strings 14.31 matches are unchanged, with a code added beside them', async () => {
    const t = await fresh();
    const unknown = await t.call('admin', { action: 'nope', id: 'x' });
    assert.equal(unknown.json.error, 'Unknown territory action.'); assert.equal(unknown.json.code, 'unknown_action');
    const bg = await t.call('admin', { action: 'save-background-assignment', kind: 'create', requestId: randomUUID(), name: 'x', userId: 'repA', polygon: box(40, -83) });
    assert.equal(bg.status, 503); assert.match(bg.json.error, /backend configuration/); assert.equal(bg.json.code, 'background_unavailable');
    assert.equal(bg.json.error, 'Background assignment needs the v14.9 backend configuration. Your drawing is unchanged.');
    const requestId = randomUUID();
    await t.call('admin', { action: 'begin-assignment', kind: 'create', requestId, name: 'Area', userId: 'repA', polygon: box(40, -83) });
    const reused = await t.call('admin', { action: 'begin-assignment', kind: 'create', requestId, name: 'Different', userId: 'repA', polygon: box(40, -83) });
    assert.equal(reused.status, 409);
    assert.equal(reused.json.error, 'This request was already used for another assignment.'); assert.equal(reused.json.code, 'request_conflict');
  });

  it('the idempotency fingerprint is the JSON body: the same bytes replay, a different key order does not', async () => {
    const t = await fresh(); await t.leads(5);
    const requestId = randomUUID(), polygon = box(40, -83);
    const body = { action: 'begin-assignment', kind: 'create', requestId, name: 'Area', userId: 'repA', polygon };
    assert.equal((await t.call('admin', body)).status, 200);
    assert.equal((await t.call('admin', JSON.stringify(body))).status, 200, 'replay');
    const reordered = { kind: 'create', action: 'begin-assignment', requestId, name: 'Area', userId: 'repA', polygon };
    assert.equal((await t.call('admin', reordered)).status, 409, 'key order is part of the fingerprint (documented)');
  });

  it('version changes on every write, including background progress pages', async () => {
    const t = await fresh(); await t.leads(450);
    const requestId = randomUUID();
    await t.call('admin', { action: 'begin-assignment', kind: 'create', requestId, name: 'Area', userId: 'repA', polygon: box(40, -83) });
    const seen = new Set([await t.version('admin', requestId)]);
    for (let i = 0; i < 3; i++) { await t.call('admin', { action: 'continue-assignment', id: requestId, operationId: requestId }); seen.add(await t.version('admin', requestId)); }
    assert.equal(seen.size, 4, 'each continue page produced a new version');
  });

  it('V1 rename and archive keep their request and response shapes', async () => {
    const t = await fresh(); await t.leads(5);
    const { requestId } = await t.create('admin', 'repA');
    const list = await t.call('admin', undefined, '?summary=1');
    const area = list.json.territories.find((x: any) => x.id === requestId);
    assert.deepEqual(Object.keys(area).sort(), ['assignment', 'id', 'leadCount', 'leadIds', 'name', 'polygon', 'userColor', 'userId', 'userName', 'version']);
    const r = await t.call('admin', { action: 'rename', requestId: randomUUID(), id: requestId, version: area.version, name: 'New' });
    assert.deepEqual(r.json, { success: true, id: requestId, changed: 0 });
    const v2 = (await t.call('admin', undefined, '?summary=1')).json.territories[0].version;
    const a = await t.call('admin', { action: 'archive', requestId: randomUUID(), id: requestId, version: v2 });
    assert.deepEqual(a.json, { success: true, id: requestId, changed: 0 });
  });
});

describe('codes, capabilities and caller safety (additive)', { concurrency: 1 }, () => {
  it('summary advertises undo and restore, and a single territory version is one cheap GET', async () => {
    const t = await fresh(); await t.leads(5);
    const { requestId } = await t.create('admin', 'repA');
    const summary = await t.call('admin', undefined, '?summary=1');
    assert.equal(summary.json.capabilities.undo, true); assert.equal(summary.json.capabilities.restore, true); assert.equal(summary.json.capabilities.pagedAssignments, true);
    const one = await t.call('admin', undefined, `?version=${requestId}`);
    assert.equal(one.json.version, summary.json.territories[0].version); assert.equal(one.json.archived, false);
    assert.equal((await t.call('mgrA', undefined, `?version=${requestId}`)).status, 200, 'repA is on team A? no: admin-created for repA, mgrA is team A');
    assert.equal((await t.call('repA', undefined, `?version=${requestId}`)).status, 403);
    assert.equal((await t.call('admin', undefined, '?version=missing')).status, 404);
  });

  it('A-03: V2 validation problems are a 400 with code validation, never a 500 "check your connection"', async () => {
    const t = await fresh();
    const many = Array.from({ length: 81 }, (_, i) => ({ lat: 40 + 0.004 * Math.sin(i / 13), lng: -83 + 0.004 * Math.cos(i / 13) }));
    const bow = [{ lat: 40, lng: -83 }, { lat: 40.01, lng: -82.99 }, { lat: 40, lng: -82.99 }, { lat: 40.01, lng: -83 }];
    for (const polygon of [many, bow, [{ lat: 40, lng: -83 }], 'x', [{ lat: 95, lng: 0 }, { lat: 1, lng: 1 }, { lat: 2, lng: 3 }]]) {
      const r = await t.call('admin', { action: 'begin-assignment', kind: 'create', requestId: randomUUID(), name: 'x', userId: 'repA', polygon });
      assert.equal(r.status, 400, JSON.stringify(r.json)); assert.equal(r.json.code, 'validation');
    }
    const p = await t.call('admin', { action: 'preview-v2', userId: 'repA', polygon: bow });
    assert.equal(p.status, 400);
  });

  it('B-01 server side: no rep is a 400 rep_required, the caller is never inferred, explicit self-assign is allowed', async () => {
    const t = await fresh(); await t.leads(10);
    for (const userId of [undefined, '', null, 7]) {
      const r = await t.call('mgrA', { action: 'begin-assignment', kind: 'create', requestId: randomUUID(), name: 'x', polygon: box(40, -83), ...(userId === undefined ? {} : { userId }) });
      assert.equal(r.status, 400); assert.equal(r.json.code, 'rep_required'); assert.equal(await assigned(t.db, 'mgrA'), 0);
    }
    const self = await t.call('mgrA', { action: 'begin-assignment', kind: 'create', requestId: randomUUID(), name: 'mine', userId: 'mgrA', polygon: box(40, -83) });
    assert.equal(self.status, 200, 'explicit self-assign');
    const v1 = await t.call('mgrA', { action: 'create', requestId: randomUUID(), name: 'x', polygon: box(41, -83), candidates: [] });
    assert.equal(v1.status, 400); assert.equal(v1.json.code, 'rep_required');
  });

  it('A-01 scope: a team manager works their team; a manager with no team sees and assigns only themselves, with a code', async () => {
    const t = await fresh(); await t.leads(10);
    const mine = await t.call('mgrA', undefined, '?summary=1');
    assert.deepEqual(mine.json.members.map((m: any) => m.id).sort(), ['mgrA', 'repA', 'repA2']);
    const none = await t.call('mgrNoTeam', undefined, '?summary=1');
    assert.deepEqual(none.json.members.map((m: any) => m.id), ['mgrNoTeam']);
    const other = await t.call('mgrNoTeam', { action: 'begin-assignment', kind: 'create', requestId: randomUUID(), name: 'x', userId: 'repA', polygon: box(40, -83) });
    assert.equal(other.status, 403); assert.equal(other.json.code, 'not_in_team');
    const cross = await t.call('mgrA', { action: 'begin-assignment', kind: 'create', requestId: randomUUID(), name: 'x', userId: 'repB', polygon: box(40, -83) });
    assert.equal(cross.status, 403); assert.equal(cross.json.code, 'not_in_team');
  });

  it('overlap and stale version carry codes', async () => {
    const t = await fresh(); await t.leads(5);
    const { requestId } = await t.create('admin', 'repA');
    const o = await t.call('admin', { action: 'begin-assignment', kind: 'create', requestId: randomUUID(), name: 'x', userId: 'repA2', polygon: box(40.001, -83.001) });
    assert.equal(o.status, 409); assert.equal(o.json.code, 'overlap');
    const s = await t.call('admin', { action: 'begin-assignment', kind: 'transfer', requestId: randomUUID(), id: requestId, version: '1:1', userId: 'repA2' });
    assert.equal(s.status, 409); assert.equal(s.json.code, 'stale_version');
  });
});

describe('undo-assignment and restore', { concurrency: 1 }, () => {
  it('undo of a create puts pins back, archives the boundary, and is idempotent; worked pins are never touched', async () => {
    const t = await fresh(); await t.leads(30);
    await t.db.collection('leads').doc('L1').update({ status: 'assigned', assignedTo: 'repA2', territoryId: 'old' }); // belongs to someone else
    await t.leads(1, 40, -83, { status: 'not-home', dispositionedAt: new Date(), assignedTo: 'repA' }, 'W');
    const made = await t.create('admin', 'repA');
    assert.equal(made.changed, 29, 'the pin owned by repA2 and the worked pin were skipped');
    const version = await t.version('admin', made.requestId);
    const requestId = randomUUID();
    const undo = await t.call('admin', { action: 'undo-assignment', requestId, id: made.requestId, version });
    assert.equal(undo.status, 200, JSON.stringify(undo.json)); assert.equal(undo.json.done, true); assert.equal(undo.json.changed, 29);
    assert.equal(await assigned(t.db, 'repA'), 1, 'only the worked pin remains with repA');
    const l5 = (await t.db.collection('leads').doc('L5').get()).data()!;
    assert.equal(l5.status, 'unclaimed'); assert.equal(l5.assignedTo, undefined); assert.equal(l5.territoryId, undefined);
    assert.equal((await t.db.collection('leads').doc('L1').get()).data()!.assignedTo, 'repA2');
    assert.equal((await t.db.collection('territories').doc(made.requestId).get()).exists, false);
    assert.equal((await t.db.collection('archived_territories').doc(made.requestId).get()).exists, true);
    const again = await t.call('admin', { action: 'undo-assignment', requestId, id: made.requestId, version });
    assert.equal(again.status, 200); assert.equal(again.json.replayed, true);
  });

  it('undo of a transfer hands pins and the boundary back; a second undo is refused; stale version is refused', async () => {
    const t = await fresh(); await t.leads(20);
    const made = await t.create('admin', 'repA');
    const v1 = await t.version('admin', made.requestId);
    const op = randomUUID();
    await t.call('admin', { action: 'begin-assignment', kind: 'transfer', requestId: op, id: made.requestId, version: v1, userId: 'repA2' });
    for (let i = 0; i < 5; i++) await t.call('admin', { action: 'continue-assignment', id: made.requestId, operationId: op });
    assert.equal(await assigned(t.db, 'repA2'), 20);
    assert.equal((await t.call('admin', { action: 'undo-assignment', requestId: randomUUID(), id: made.requestId, version: v1 })).json.code, 'stale_version');
    const v2 = await t.version('admin', made.requestId);
    const undo = await t.call('admin', { action: 'undo-assignment', requestId: randomUUID(), id: made.requestId, version: v2 });
    assert.equal(undo.status, 200, JSON.stringify(undo.json)); assert.equal(undo.json.changed, 20);
    assert.equal(await assigned(t.db, 'repA'), 20); assert.equal(await assigned(t.db, 'repA2'), 0);
    assert.equal((await t.db.collection('territories').doc(made.requestId).get()).data()!.userId, 'repA');
    const v3 = await t.version('admin', made.requestId);
    const twice = await t.call('admin', { action: 'undo-assignment', requestId: randomUUID(), id: made.requestId, version: v3 });
    assert.equal(twice.status, 409); assert.equal(twice.json.code, 'nothing_to_undo');
  });

  it('undo is refused outside the manager team and for another team territory', async () => {
    const t = await fresh(); await t.leads(5);
    const made = await t.create('admin', 'repB');
    const v = await t.version('admin', made.requestId);
    const r = await t.call('mgrA', { action: 'undo-assignment', requestId: randomUUID(), id: made.requestId, version: v });
    assert.equal(r.status, 403); assert.equal(r.json.code, 'not_in_team');
    assert.equal((await t.call('repA', { action: 'undo-assignment', requestId: randomUUID(), id: made.requestId, version: v })).status, 403);
  });

  it('restore brings a deleted territory back with pins untouched, is version-checked, idempotent, and overlap-safe', async () => {
    const t = await fresh(); await t.leads(10);
    const made = await t.create('admin', 'repA');
    const arch = await t.call('admin', { action: 'archive', requestId: randomUUID(), id: made.requestId, version: await t.version('admin', made.requestId) });
    assert.equal(arch.status, 200);
    assert.equal(await assigned(t.db, 'repA'), 10, 'archive does not unassign (unchanged behavior)');
    const av = await t.version('admin', made.requestId);
    assert.equal((await t.call('admin', undefined, `?version=${made.requestId}`)).json.archived, true);
    assert.equal((await t.call('admin', { action: 'restore', requestId: randomUUID(), id: made.requestId, version: '1:1' })).json.code, 'stale_version');
    const requestId = randomUUID();
    const r = await t.call('admin', { action: 'restore', requestId, id: made.requestId, version: av });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.done, true);
    assert.equal((await t.db.collection('territories').doc(made.requestId).get()).data()!.userId, 'repA');
    assert.equal((await t.db.collection('archived_territories').doc(made.requestId).get()).exists, false);
    const replay = await t.call('admin', { action: 'restore', requestId, id: made.requestId, version: av });
    assert.equal(replay.status, 200); assert.equal(replay.json.replayed, true);
    assert.equal(await t.db.collection('territories').count().get().then((s) => s.data().count), 1);
  });

  it('restore of an undone create re-assigns its pins through the normal paged path; an overlap blocks restore', async () => {
    const t = await fresh(); await t.leads(30);
    const made = await t.create('admin', 'repA');
    await t.call('admin', { action: 'undo-assignment', requestId: randomUUID(), id: made.requestId, version: await t.version('admin', made.requestId) });
    assert.equal(await assigned(t.db, 'repA'), 0);
    // Someone draws over it while it is gone: restore is refused.
    const blocker = await t.create('admin', 'repA2', box(40.0058, -83, 0.002)); // overlaps the corner, holds no pins
    assert.equal(blocker.done, true, JSON.stringify(blocker));
    const av = await t.version('admin', made.requestId);
    const refused = await t.call('admin', { action: 'restore', requestId: randomUUID(), id: made.requestId, version: av });
    assert.equal(refused.status, 409); assert.equal(refused.json.code, 'overlap');
    await t.call('admin', { action: 'archive', requestId: randomUUID(), id: blocker.requestId, version: await t.version('admin', blocker.requestId) });
    const op = randomUUID();
    const r = await t.call('admin', { action: 'restore', requestId: op, id: made.requestId, version: av });
    assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.done, false);
    let p = r.json;
    for (let i = 0; i < 10 && !p.done; i++) p = (await t.call('admin', { action: 'continue-assignment', id: made.requestId, operationId: op })).json;
    assert.equal(p.done, true);
    assert.ok(await assigned(t.db, 'repA') >= 29);
  });
});
