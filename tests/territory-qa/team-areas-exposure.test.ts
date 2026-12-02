/**
 * Territory QA (Task A): GET /api/team-areas (main@49db783) with firebase-admin mocked in-process.
 * Run: npx tsx --test --experimental-test-module-mocks tests/territory-qa/team-areas-exposure.test.ts
 * BUG-Axx tests are EXPECTED TO FAIL (evidence).
 */
import { describe, it, mock, before } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { NextRequest } from 'next/server';

type Row = { id: string; data: Record<string, unknown> };
const USERS: Row[] = [
  { id: 'setter', data: { name: 'Sam Setter', role: 'setter', team: 'A', currentLocation: { lat: 40.1, lng: -83.1 } } },
  { id: 'testAcct', data: { name: 'App Review', role: 'setter', team: 'TEST', isTestAccount: true } },
  { id: 'repB', data: { name: 'Bea Other', role: 'setter', team: 'B', currentLocation: { lat: 41.2, lng: -81.7, at: '2026-12-02T15:00:00Z' } } },
  { id: 'mgrB', data: { name: 'Max Manager', role: 'manager', team: 'B', currentLocation: { lat: 41.3, lng: -81.6 } } },
];
const TERRS: Row[] = [
  { id: 'tB', data: { userId: 'repB', userName: 'Bea', polygon: [{ lat: 41, lng: -82 }, { lat: 41, lng: -81.9 }, { lat: 41.1, lng: -81.9 }], leadIds: ['secretLead1', 'secretLead2'] } },
];
function snap(rows: Row[]) {
  return { size: rows.length, docs: rows.map((r) => ({ id: r.id, exists: true, data: () => r.data })) };
}
function query(rows: Row[]) {
  let out = rows;
  const q: any = {
    where: (f: string, op: string, v: unknown) => { out = out.filter((r) => (op === 'in' ? (v as unknown[]).includes(r.data[f]) : f === '__name__' ? r.id === v : r.data[f] === v)); return q; },
    select: () => q, limit: () => q,
    get: async () => snap(out),
    doc: (id: string) => ({ get: async () => { const r = rows.find((x) => x.id === id); return { exists: !!r, data: () => r?.data }; } }),
  };
  return q;
}
const fakeDb = { collection: (name: string) => query(name === 'users' ? USERS : TERRS) };
const fakeAuth = { verifyIdToken: async (t: string) => ({ uid: t }) };

let GET: (req: any) => Promise<Response>;
before(async () => {
  const adminFile = pathToFileURL(path.resolve('app/utils/firebase-admin.ts')).href;
  mock.module(adminFile, { namedExports: { adminDb: () => fakeDb, adminAuth: () => fakeAuth, getAdminApp: () => ({}) } });
  ({ GET } = await import('../../app/api/team-areas/route'));
});
const req = (uid: string, summary = false) => {
  return new NextRequest(`http://localhost/api/team-areas${summary ? '?summary=1' : ''}`, { headers: { authorization: `Bearer ${uid}` } });
};

describe('/api/team-areas exposure', () => {
  it('summary=1 for a setter returns only their own territories', async () => {
    const res = await GET(req('setter', true));
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.territories.map((t: any) => t.userId), []);
  });

  it('BUG-A09: without summary=1 any approved setter (and the App Review TEST account) gets every team\'s territories, leadIds and every user\'s live currentLocation', async () => {
    for (const uid of ['setter', 'testAcct']) {
      const res = await GET(req(uid));
      const body = await res.json();
      assert.equal(res.status, 200);
      const leaked = {
        otherTeamTerritories: body.territories.filter((t: any) => t.userId !== uid).length,
        leadIds: body.territories.flatMap((t: any) => t.leadIds).length,
        // membersFromTerritories() turns each user's currentLocation into a member pin {id,name,lat,lng}.
        othersLocations: (body.members || []).filter((m: any) => m.id !== uid && USERS.some((u) => u.id === m.id
          && (u.data.currentLocation as any)?.lat === m.lat)).length,
      };
      assert.deepEqual(leaked, { otherTeamTerritories: 0, leadIds: 0, othersLocations: 0 }, `${uid}: ${JSON.stringify(body).slice(0, 400)}`);
    }
  });
});

describe('A-09 scope after the fix', () => {
  it('a manager sees their own team only, an admin sees all, none of them get leadIds or currentLocation', async () => {
    USERS.push({ id: 'adminX', data: { name: 'Ada Admin', role: 'admin', team: 'HQ' } });
    TERRS.push({ id: 'tA', data: { userId: 'setter', userName: 'Sam', polygon: [{ lat: 40, lng: -83 }, { lat: 40, lng: -82.9 }, { lat: 40.1, lng: -82.9 }], leadIds: ['x'] } });
    const mgr = await (await GET(req('mgrB'))).json();
    assert.deepEqual(mgr.territories.map((t: any) => t.userId), ['repB']);
    const admin = await (await GET(req('adminX', true))).json();
    assert.deepEqual(admin.territories.map((t: any) => t.userId).sort(), ['repB', 'setter']);
    for (const body of [mgr, admin]) {
      assert.equal(body.territories.flatMap((t: any) => t.leadIds).length, 0);
      assert.equal(body.members.some((m: any) => USERS.some((u) => u.id === m.id && (u.data.currentLocation as any)?.lat === m.lat)), false);
    }
    const test = await (await GET(req('testAcct'))).json();
    assert.deepEqual(test, { territories: [], members: [] });
  });
});
