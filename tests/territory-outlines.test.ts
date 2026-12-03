import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import {
  TERRITORY_OUTLINE_CACHE,
  TERRITORY_OUTLINE_FIELDS,
  TERRITORY_OUTLINE_LIMIT,
  createTerritoryOutlinesHandlers,
} from '../app/utils/server/territoryOutlines';

type Doc = Record<string, unknown>;

class Q {
  private cap = Infinity;
  private selected: string[] | null = null;
  constructor(private docs: Map<string, Doc>, private name: string, private log: string[]) {}
  where() { return this; }
  select(...fields: string[]) { this.selected = fields; this.log.push(`select ${this.name} ${fields.join(',')}`); return this; }
  limit(n: number) { this.cap = n; this.log.push(`limit ${this.name} ${n}`); return this; }
  async get() {
    this.log.push(`query ${this.name}`);
    const prefix = `${this.name}/`;
    let rows = [...this.docs.entries()]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, data]) => ({ id: path.slice(prefix.length), data }));
    rows = rows.slice(0, this.cap);
    return {
      size: rows.length,
      docs: rows.map((row) => ({
        id: row.id,
        exists: true,
        data: () => {
          if (!this.selected) return row.data;
          const picked: Doc = {};
          for (const field of this.selected) {
            if (field in row.data) picked[field] = row.data[field];
          }
          return picked;
        },
      })),
    };
  }
}

function fakeDb(docs: Map<string, Doc>, log: string[]) {
  const ref = (name: string, id: string) => ({
    __ref: `${name}/${id}`,
    id,
    get: async () => snap(`${name}/${id}`),
  });
  const snap = (path: string) => ({
    exists: docs.has(path),
    id: path.split('/')[1],
    data: () => docs.get(path),
  });
  return {
    collection: (name: string) => Object.assign(new Q(docs, name, log), { doc: (id: string) => ref(name, id) }),
    getAll: async (...args: unknown[]) => {
      const refs = args.filter((item): item is { __ref: string } => Boolean(item) && typeof item === 'object' && '__ref' in (item as object));
      log.push(`getAll ${refs.length}`);
      return refs.map((item) => snap(item.__ref));
    },
  };
}

const POLY = [
  { lat: 33.45, lng: -112.07 },
  { lat: 33.45, lng: -112.06 },
  { lat: 33.46, lng: -112.06 },
];

function setup(opts: {
  me?: Doc | null;
  uid?: string;
  verifyFails?: boolean;
  territories?: Array<[string, Doc]>;
  users?: Array<[string, Doc]>;
} = {}) {
  const docs = new Map<string, Doc>();
  const log: string[] = [];
  if (opts.me !== null) {
    docs.set('users/me', { name: 'Me Rep', role: 'setter', isActive: true, approved: true, ...(opts.me ?? {}) });
  }
  for (const [id, data] of opts.users ?? []) docs.set(`users/${id}`, data);
  for (const [id, data] of opts.territories ?? []) docs.set(`territories/${id}`, data);
  const handlers = createTerritoryOutlinesHandlers({
    adminAuth: () =>
      ({
        verifyIdToken: async () => {
          if (opts.verifyFails) throw Object.assign(new Error('bad'), { code: 'auth/argument-error' });
          return { uid: opts.uid ?? 'me' };
        },
      }) as never,
    adminDb: () => fakeDb(docs, log) as never,
  });
  const get = async (headers: Record<string, string> = { authorization: 'Bearer t' }) => {
    const res = await handlers.GET(new NextRequest('http://localhost/api/territory-outlines', { headers }));
    return {
      status: res.status,
      cache: res.headers.get('cache-control'),
      origin: res.headers.get('access-control-allow-origin'),
      allowHeaders: res.headers.get('access-control-allow-headers'),
      allowMethods: res.headers.get('access-control-allow-methods'),
      vary: res.headers.get('vary'),
      body: await res.json(),
    };
  };
  const options = async (headers: Record<string, string> = {}) => {
    const res = await handlers.OPTIONS(new NextRequest('http://localhost/api/territory-outlines', { method: 'OPTIONS', headers }));
    return {
      status: res.status,
      cache: res.headers.get('cache-control'),
      origin: res.headers.get('access-control-allow-origin'),
      allowHeaders: res.headers.get('access-control-allow-headers'),
      allowMethods: res.headers.get('access-control-allow-methods'),
      text: await res.text(),
    };
  };
  return { get, options, log, docs };
}

const T = (extra: Doc = {}): Doc => ({
  userId: 'sawyer',
  userName: 'Sawyer V',
  userColor: '#123456',
  polygon: POLY,
  ...extra,
});

describe('GET /api/territory-outlines', () => {
  it('401 without a bearer token or with a bad token; 403 for an inactive, deleted, unapproved or missing user', async () => {
    const missing = await setup().get({});
    assert.equal(missing.status, 401);
    assert.equal(missing.cache, TERRITORY_OUTLINE_CACHE);
    assert.equal((await setup({ verifyFails: true }).get()).status, 401);
    for (const me of [
      { isActive: false },
      { deleted: true },
      { deletionPending: true },
      { approved: false },
      { approvalStatus: 'pending' },
    ]) {
      const out = await setup({ me, territories: [['t1', T()]] }).get();
      assert.equal(out.status, 403, JSON.stringify(me));
    }
    assert.equal((await setup({ me: null, territories: [['t1', T()]] }).get()).status, 403);
    const t = setup({ me: { isActive: false }, territories: [['t1', T()]] });
    await t.get();
    assert.equal(t.log.filter((line) => line === 'query territories').length, 0, 'no territory read before auth passes');
  });

  it('returns display-name outlines, overlays user name/color, and never leaks uid, email or phone', async () => {
    const t = setup({
      territories: [
        ['t1', T({
          userId: 'sawyer',
          userName: 'Stale Sawyer',
          userColor: '#111111',
          email: 'sawyer@hidden.test',
          phone: '555-0100',
          uid: 'should-not-leak',
        })],
        ['t2', T({ userId: 'ghost', userName: 'Ghost Rep', userColor: '#222222' })],
      ],
      users: [
        ['sawyer', { name: 'Sawyer Vandenberg', color: '#ABCDEF', email: 'sawyer@hidden.test', phone: '555-0100' }],
      ],
    });
    const out = await t.get();
    assert.equal(out.status, 200);
    assert.equal(out.cache, TERRITORY_OUTLINE_CACHE);
    assert.deepEqual(out.body, {
      outlines: [
        { id: 't1', userName: 'Sawyer Vandenberg', userColor: '#ABCDEF', polygon: POLY },
        { id: 't2', userName: 'Ghost Rep', userColor: '#222222', polygon: POLY },
      ],
    });
    for (const row of out.body.outlines) {
      assert.deepEqual(Object.keys(row).sort(), ['id', 'polygon', 'userColor', 'userName']);
    }
    const raw = JSON.stringify(out.body);
    assert.equal(raw.includes('sawyer@hidden.test'), false);
    assert.equal(raw.includes('555-0100'), false);
    assert.equal(raw.includes('should-not-leak'), false);
    assert.equal(raw.includes('"uid"'), false);
    assert.equal(raw.includes('"userId"'), false);
    assert.equal(raw.includes('"email"'), false);
    assert.equal(raw.includes('"phone"'), false);
    assert.equal(t.log.filter((line) => line === 'query territories').length, 1);
    assert.equal(t.log.filter((line) => line === 'getAll 2').length, 1);
  });

  it('applies the hard limit of 500 on the territories query itself', async () => {
    const territories: Array<[string, Doc]> = Array.from({ length: 520 }, (_, i) => [
      `t${i}`,
      T({ userId: 'sawyer', userName: `Rep ${i}` }),
    ]);
    const t = setup({ territories, users: [['sawyer', { name: 'Sawyer Vandenberg', color: '#ABCDEF' }]] });
    const out = await t.get();
    assert.equal(out.status, 200);
    assert.equal(out.body.outlines.length, TERRITORY_OUTLINE_LIMIT);
    assert.ok(t.log.includes(`limit territories ${TERRITORY_OUTLINE_LIMIT}`));
    assert.ok(t.log.includes(`select territories ${TERRITORY_OUTLINE_FIELDS.join(',')}`));
    assert.equal(t.log.filter((line) => line === 'query territories').length, 1);
  });

  it('excludes archived territories and polygons with fewer than 3 valid points', async () => {
    const t = setup({
      territories: [
        ['live', T({ userName: 'Live' })],
        ['archived', T({ userName: 'Gone', archived: true })],
        ['short', T({ userName: 'Short', polygon: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }] })],
        ['bad', T({ userName: 'Bad', polygon: [{ lat: 'x', lng: 1 }, { lat: 2, lng: 3 }, { lat: 4, lng: 5 }] })],
      ],
    });
    const out = await t.get();
    assert.deepEqual(out.body.outlines.map((row: { id: string }) => row.id), ['live']);
  });

  it('returns an empty list for App Review / TEST accounts and does not read territories', async () => {
    for (const me of [
      { isTestAccount: true },
      { testData: true },
      { team: 'TEST' },
      { email: 'reviewer@test.com' },
    ]) {
      const t = setup({ me, territories: [['t1', T()]] });
      const out = await t.get();
      assert.equal(out.status, 200, JSON.stringify(me));
      assert.deepEqual(out.body, { outlines: [] });
      assert.equal(t.log.filter((line) => line === 'query territories').length, 0, JSON.stringify(me));
    }
  });

  it('sends CORS headers for the Capacitor allowlist and omits them for other origins', async () => {
    const allowed = await setup({ territories: [['t1', T()]] }).get({
      authorization: 'Bearer t',
      origin: 'capacitor://localhost',
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.origin, 'capacitor://localhost');
    assert.equal(allowed.allowMethods, 'GET, OPTIONS');
    assert.equal(allowed.allowHeaders, 'Authorization, Content-Type');
    assert.equal(allowed.vary, 'Origin');
    const android = await setup({ territories: [['t1', T()]] }).get({
      authorization: 'Bearer t',
      origin: 'https://localhost',
    });
    assert.equal(android.origin, 'https://localhost');
    const blocked = await setup({ territories: [['t1', T()]] }).get({
      authorization: 'Bearer t',
      origin: 'https://evil.example',
    });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.origin, null);
    const unauth = await setup().get({ origin: 'capacitor://localhost' });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.origin, 'capacitor://localhost');
  });

  it('OPTIONS preflight succeeds without auth for allowlisted origins', async () => {
    const t = setup();
    const ok = await t.options({ origin: 'capacitor://localhost' });
    assert.equal(ok.status, 204);
    assert.equal(ok.text, '');
    assert.equal(ok.origin, 'capacitor://localhost');
    assert.equal(ok.allowMethods, 'GET, OPTIONS');
    assert.equal(ok.allowHeaders, 'Authorization, Content-Type');
    assert.equal(ok.cache, TERRITORY_OUTLINE_CACHE);
    const other = await t.options({ origin: 'https://evil.example' });
    assert.equal(other.status, 204);
    assert.equal(other.origin, null);
  });

  it('writes nothing, and the handler/route sources contain no write calls', async () => {
    const t = setup({ territories: [['t1', T()]] });
    const before = JSON.stringify([...t.docs.entries()]);
    await t.get();
    await t.get({});
    await t.options({ origin: 'https://localhost' });
    assert.equal(JSON.stringify([...t.docs.entries()]), before);
    for (const file of ['../app/utils/server/territoryOutlines.ts', '../app/api/territory-outlines/route.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      assert.doesNotMatch(source, /\.(set|update|create|delete|add|batch|runTransaction)\(/, file);
    }
  });
});
