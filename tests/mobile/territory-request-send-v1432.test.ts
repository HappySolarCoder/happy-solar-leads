import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RequestSendError,
  beginAttempt,
  clearAttempt,
  createRequestOnServer,
  isDefinitive,
  loadAttempt,
  resetAttemptMemory,
  type KeyValueStore,
} from '../../app/mobile/territories/requests/requestSend.ts';

const polygon = [{ lat: 43, lng: -77 }, { lat: 43.01, lng: -77 }, { lat: 43.01, lng: -76.99 }, { lat: 43, lng: -76.99 }];
const input = { id: '11111111-1111-4111-8111-111111111111', name: 'Maple', note: '', polygon };
const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const memory = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};
const fail = async (p: Promise<unknown>) => p.then(() => assert.fail('expected a failure'), (e) => e as RequestSendError);

describe('territory request create (POST /api/territory-requests)', () => {
  it('posts action:create with the id and area, a bearer, and no requester name or uid', async () => {
    let seen: { path: string; init: RequestInit } | null = null;
    const out = await createRequestOnServer(input, {
      token: async () => 'tok',
      online: () => true,
      fetcher: async (path, init) => { seen = { path, init }; return new Response(JSON.stringify({ success: true, id: input.id }), { status: 200 }); },
    });
    assert.equal(out.replayed, false);
    assert.equal(seen!.path, '/api/territory-requests');
    assert.equal((seen!.init.headers as Record<string, string>).Authorization, 'Bearer tok');
    const body = JSON.parse(seen!.init.body as string);
    assert.deepEqual(Object.keys(body).sort(), ['action', 'id', 'name', 'note', 'polygon']);
    assert.equal(body.action, 'create');
  });
  it('offline: refuses before any request, with nothing ambiguous', async () => {
    let called = 0;
    const e = await fail(createRequestOnServer(input, { token: async () => 't', online: () => false, fetcher: async () => { called++; return new Response('{}'); } }));
    assert.equal(e.code, 'offline');
    assert.equal(called, 0);
    assert.match(e.message, /offline/i);
    assert.equal(isDefinitive(e), false); // keeps the saved attempt
  });
  it('a request that never answers is cut off at the bound and reported as unknown, not failed', async () => {
    const e = await fail(createRequestOnServer(input, { token: async () => 't', online: () => true, timeoutMs: 30, fetcher: () => new Promise(() => {}) }));
    assert.equal(e.code, 'timeout');
    assert.equal(e.ambiguous, true);
    assert.match(e.message, /will not be sent twice/);
    assert.equal(isDefinitive(e), false);
  });
  it('a stuck token refresh is inside the same bound and sends nothing', async () => {
    let called = 0;
    const e = await fail(createRequestOnServer(input, { token: () => new Promise(() => {}), online: () => true, timeoutMs: 30, fetcher: async () => { called++; return new Response('{}'); } }));
    assert.equal(e.code, 'timeout');
    assert.equal(called, 0);
  });
  it('the cap code shows the server text and is definitive', async () => {
    const msg = 'You have 3 pending territory requests. Wait for an admin to review them before sending another.';
    const e = await fail(createRequestOnServer(input, { token: async () => 't', online: () => true, fetcher: reply(409, { error: msg, code: 'request_cap' }) }));
    assert.equal(e.code, 'request_cap');
    assert.equal(e.message, msg);
    assert.equal(isDefinitive(e), true);
  });
  it('test accounts, validation and sign-in map to their codes; a 5xx keeps the id (ambiguous)', async () => {
    const run = (status: number, body: unknown) => fail(createRequestOnServer(input, { token: async () => 't', online: () => true, fetcher: reply(status, body) }));
    assert.equal((await run(403, { error: 'Test accounts cannot request territories.', code: 'test_account' })).message, 'Test accounts cannot request territories.');
    assert.equal((await run(400, { error: 'That area is too large. Draw a smaller neighborhood.', code: 'validation' })).code, 'validation');
    assert.equal((await run(401, { error: 'x', code: 'sign_in' })).code, 'sign_in');
    const five = await run(500, { error: 'boom', code: 'server_error' });
    assert.equal(five.ambiguous, true);
    assert.doesNotMatch(five.message, /boom/);
    assert.equal(isDefinitive(five), false);
  });
  it('a transport failure is ambiguous with the retry-is-safe copy', async () => {
    const e = await fail(createRequestOnServer(input, { token: async () => 't', online: () => true, fetcher: async () => { throw new TypeError('Failed to fetch'); } }));
    assert.equal(e.code, 'network');
    assert.equal(e.ambiguous, true);
  });
  it('a replay of the same id is a success', async () => {
    const out = await createRequestOnServer(input, { token: async () => 't', online: () => true, fetcher: reply(200, { success: true, replayed: true }) });
    assert.equal(out.replayed, true);
  });
});

describe('the unfinished attempt survives remounts and reuses its id', () => {
  it('same content reuses the id after a "remount"; a change after an ambiguous result keeps the locked fields', () => {
    const store = memory();
    let n = 0;
    const mint = () => `id-${++n}`;
    const first = beginAttempt(store, 'u1', { name: 'Maple', note: '', polygon }, mint);
    assert.equal(first.id, 'id-1');
    assert.equal(loadAttempt(store, 'u1')?.id, 'id-1'); // what a remounted screen reads
    assert.equal(beginAttempt(store, 'u1', { name: ' Maple ', note: '', polygon }, mint).id, 'id-1');
    // After an ambiguous result, editing name/note/polygon must not mint a second request.
    resetAttemptMemory();
    const locked = beginAttempt(store, 'u1', { name: 'Maple North', note: 'changed', polygon: polygon.map((p) => ({ ...p, lat: p.lat + 1 })) }, mint);
    assert.equal(locked.id, 'id-1');
    assert.equal(locked.name, 'Maple');
    assert.equal(locked.note, '');
    assert.deepEqual(locked.polygon, polygon);
    assert.equal(n, 1, 'no second id was minted');
    assert.equal(loadAttempt(store, 'u2'), null); // per user
    clearAttempt(store, 'u1');
    assert.equal(loadAttempt(store, 'u1'), null);
    const next = beginAttempt(store, 'u1', { name: 'Maple North', note: '', polygon }, mint);
    assert.equal(next.id, 'id-2');
    assert.equal(next.name, 'Maple North');
  });
  it('works without storage (in-memory only) and survives corrupt data', () => {
    resetAttemptMemory();
    const first = beginAttempt(null, 'u', { name: 'A', note: '', polygon }, () => 'x');
    assert.equal(first.id, 'x');
    const again = beginAttempt(null, 'u', { name: 'B', note: 'n', polygon }, () => 'y');
    assert.equal(again.id, 'x', 'memory lock without storage');
    assert.equal(again.name, 'A');
    const store = memory();
    resetAttemptMemory();
    store.setItem('raydar.territoryRequestAttempt.u', '{nope');
    assert.equal(loadAttempt(store, 'u'), null);
  });
});
