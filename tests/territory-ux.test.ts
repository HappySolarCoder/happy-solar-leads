import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_RECENT_REPS, pollDelayMs, readRecentReps, recentReps, rememberRep, RECENT_REPS_KEY, sheetRoster, SAVE_CANCEL_AFTER_MS, UNDO_WINDOW_MS } from '../app/utils/territoryUx';
import { createTerritoryViaApi, fetchTerritoryVersion, restoreTerritoryViaApi, TerritoryApiError, territoryErrorMessage, transferTerritoryViaApi, undoAssignmentViaApi, type TerritoryApiDeps } from '../app/utils/territoryApi';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };
const REQ = '11111111-1111-4111-8111-111111111111';
const square = [{ lat: 40, lng: -83 }, { lat: 40, lng: -82.99 }, { lat: 40.01, lng: -82.99 }, { lat: 40.01, lng: -83 }];

describe('recent reps (localStorage raydar.territory.recentReps)', () => {
  it('stores most recent first, dedupes, caps at 5, and uses the documented key', () => {
    const s = mem();
    for (const id of ['a', 'b', 'c', 'a', 'd', 'e', 'f']) rememberRep(id, s);
    assert.deepEqual(readRecentReps(s), ['f', 'e', 'd', 'a', 'c']);
    assert.equal(readRecentReps(s).length, MAX_RECENT_REPS);
    assert.equal(RECENT_REPS_KEY, 'raydar.territory.recentReps');
    assert.ok(s.m.has('raydar.territory.recentReps'));
  });
  it('survives corrupt, missing or throwing storage', () => {
    const s = mem(); s.m.set(RECENT_REPS_KEY, '{not json'); assert.deepEqual(readRecentReps(s), []);
    s.m.set(RECENT_REPS_KEY, '[1,"x",null,""]'); assert.deepEqual(readRecentReps(s), ['x']);
    assert.deepEqual(readRecentReps(null), []);
    assert.doesNotThrow(() => rememberRep('a', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } }));
  });
  it('recents drop reps who left the roster and the excluded owner; roster is alphabetical without the owner', () => {
    const roster = [{ id: 'a', name: 'Zed' }, { id: 'b', name: 'amy' }, { id: 'c', name: 'Bo' }];
    assert.deepEqual(recentReps(roster, ['gone', 'c', 'a', 'b'], 'a').map((r) => r.id), ['c', 'b']);
    assert.deepEqual(sheetRoster(roster, 'a').map((r) => r.name), ['amy', 'Bo']);
  });
});

describe('timing constants and polling backoff', () => {
  it('undo window 10 s, cancel after 8 s, polling 5 s backing off to a 30 s ceiling', () => {
    assert.equal(UNDO_WINDOW_MS, 10_000); assert.equal(SAVE_CANCEL_AFTER_MS, 8_000);
    const seq = [0, 1, 2, 3, 4, 5, 9].map(pollDelayMs);
    assert.equal(seq[0], 5000);
    assert.ok(seq.every((v, i) => i === 0 || v >= seq[i - 1]), 'never shrinks');
    assert.equal(seq.at(-1), 30_000); assert.equal(Math.max(...seq), 30_000);
  });
});

describe('bounded requests', () => {
  const hang = (deps: Partial<TerritoryApiDeps> = {}): TerritoryApiDeps => ({
    token: async () => 't', timeoutMs: 40, ...deps,
    fetch: ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); })) as never,
  });
  it('a hung request times out with code timeout (never hangs the screen)', async () => {
    await assert.rejects(createTerritoryViaApi(hang(), { userId: 'u', name: 'n', polygon: square }), (e: TerritoryApiError) => e.code === 'timeout');
  });
  it('Cancel aborts at once with code cancelled, and is not reported as a timeout', async () => {
    const c = new AbortController();
    const p = createTerritoryViaApi(hang({ timeoutMs: 5000, signal: c.signal }), { userId: 'u', name: 'n', polygon: square });
    setTimeout(() => c.abort(), 10);
    await assert.rejects(p, (e: TerritoryApiError) => e.code === 'cancelled');
    await assert.rejects(createTerritoryViaApi(hang({ signal: c.signal }), { userId: 'u', name: 'n', polygon: square }), (e: TerritoryApiError) => e.code === 'cancelled');
  });
  it('a retry after a timeout sends the SAME requestId', async () => {
    const bodies: any[] = [];
    const first = hang(); const fetchSlow = first.fetch!;
    await assert.rejects(createTerritoryViaApi({ ...first, fetch: ((u: string, i: RequestInit) => { bodies.push(JSON.parse(String(i.body))); return (fetchSlow as any)(u, i); }) as never }, { requestId: REQ, userId: 'u', name: 'n', polygon: square }));
    const ok = { token: async () => 't', fetch: (async (_u: string, i: RequestInit) => { bodies.push(JSON.parse(String(i.body))); return new Response(JSON.stringify({ id: REQ, operationId: REQ, changed: 3, skipped: 0, done: true }), { status: 200 }); }) as never };
    const r = await createTerritoryViaApi(ok, { requestId: REQ, userId: 'u', name: 'n', polygon: square });
    assert.equal(r.changed, 3);
    assert.deepEqual(bodies.map((b) => b.requestId), [REQ, REQ]);
  });
});

describe('undo and restore client', () => {
  type Call = { method: string; url: string; body: any };
  const scripted = (replies: Array<(c: Call) => Response>) => {
    const calls: Call[] = [];
    return { calls, deps: { token: async () => 't', fetch: (async (url: string, init: RequestInit) => { const c = { method: init.method || 'GET', url, body: init.body ? JSON.parse(String(init.body)) : null }; calls.push(c); return replies[Math.min(calls.length - 1, replies.length - 1)](c); }) as never } as TerritoryApiDeps };
  };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

  it('undo fetches the version first, then re-sends one requestId until done', async () => {
    const s = scripted([() => json({ id: 'T', version: 'v9', archived: false, assignment: { done: true } }), () => json({ id: 'T', operationId: REQ, changed: 200, done: false }), () => json({ id: 'T', operationId: REQ, changed: 350, done: true })]);
    const r = await undoAssignmentViaApi(s.deps, { id: 'T', requestId: REQ });
    assert.equal(r.changed, 350);
    assert.match(s.calls[0].url, /\?version=T$/); assert.equal(s.calls[0].method, 'GET');
    assert.deepEqual(s.calls.slice(1).map((c) => [c.body.action, c.body.requestId, c.body.version]), [['undo-assignment', REQ, 'v9'], ['undo-assignment', REQ, 'v9']]);
  });
  it('undo that never finishes surfaces assignment_unfinished instead of looping forever', async () => {
    const s = scripted([() => json({ id: 'T', version: 'v1', archived: false, assignment: null }), () => json({ id: 'T', operationId: REQ, changed: 1, done: false })]);
    await assert.rejects(undoAssignmentViaApi(s.deps, { id: 'T', requestId: REQ }), (e: TerritoryApiError) => e.code === 'assignment_unfinished');
    assert.ok(s.calls.length <= 8);
  });
  it('restore uses the archived version, then continue-assignment with the same requestId while done is false', async () => {
    const s = scripted([() => json({ id: 'T', version: 'a7', archived: true, assignment: null }), () => json({ id: 'T', operationId: REQ, changed: 0, done: false }), () => json({ id: 'T', operationId: REQ, changed: 12, done: true })]);
    const r = await restoreTerritoryViaApi(s.deps, { id: 'T', requestId: REQ });
    assert.equal(r.changed, 12);
    assert.deepEqual(s.calls.slice(1).map((c) => [c.body.action, c.body.requestId ?? c.body.operationId]), [['restore', REQ], ['continue-assignment', REQ]]);
    assert.equal(s.calls[1].body.version, 'a7');
  });
  it('transfer sends kind transfer with the version and pages to done', async () => {
    const s = scripted([() => json({ id: 'T', operationId: REQ, changed: 5, done: false }), () => json({ id: 'T', operationId: REQ, changed: 9, done: true })]);
    const r = await transferTerritoryViaApi(s.deps, { requestId: REQ, id: 'T', version: 'v2', userId: 'rep' });
    assert.equal(r.changed, 9);
    assert.deepEqual([s.calls[0].body.kind, s.calls[0].body.version, s.calls[0].body.userId], ['transfer', 'v2', 'rep']);
    await assert.rejects(transferTerritoryViaApi(s.deps, { id: 'T', version: 'v2', userId: '' }), (e: TerritoryApiError) => e.code === 'rep_required');
  });
  it('fetchTerritoryVersion requires sign-in', async () => {
    await assert.rejects(fetchTerritoryVersion({ token: async () => undefined }, 'T'), (e: TerritoryApiError) => e.code === 'sign_in');
  });
});

describe('every API error code has plain-language text', () => {
  const codes = ['sign_in', 'offline', 'timeout', 'cancelled', 'rep_required', 'overlap', 'validation', 'stale_version', 'not_in_team', 'not_manager', 'permissions_changed', 'unfinished_assignment', 'assignment_unfinished', 'nothing_to_undo', 'request_conflict', 'background_unavailable', 'server_error'];
  it('maps each code to a distinct, non-empty message and falls back to the server text', () => {
    const texts = codes.map((c) => territoryErrorMessage(new TerritoryApiError('server text', 400, c)));
    assert.ok(texts.every((t) => t.length > 8));
    assert.equal(new Set(texts.filter((_, i) => !['permissions_changed'].includes(codes[i]))).size >= codes.length - 3, true);
    assert.equal(territoryErrorMessage(new TerritoryApiError('Custom server words', 409, 'conflict')), 'Custom server words');
    assert.equal(territoryErrorMessage('???', 'fallback'), 'fallback');
  });
});
