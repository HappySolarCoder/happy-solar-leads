import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seed, SEED_ID } from '../scripts/seed-not-solar-used-nyserda/logic.mjs';

type Row = { id: string; data: Record<string, unknown> };
function fakeDb(rows: Row[]) {
  const created: Array<{ collection: string; id: string; data: Record<string, unknown> }> = [];
  return {
    created,
    list: async (_c: string, limit: number) => rows.slice(0, limit),
    create: async (collection: string, id: string, data: Record<string, unknown>) => { created.push({ collection, id, data }); },
  };
}
const AT = new Date('2026-12-10T00:00:00.000Z');

describe('seed script: Not Solar / Used NYSERDA', () => {
  it('dry run writes nothing', async () => {
    const db = fakeDb([{ id: 'not-home', data: { name: 'Not Home' } }]);
    const result = await seed(db, { now: () => AT });
    assert.equal(result.action, 'would-create');
    assert.equal(result.committed, false);
    assert.equal(db.created.length, 0);
  });

  it('commit creates exactly one doc matching the code default', async () => {
    const db = fakeDb([]);
    const result = await seed(db, { commit: true, now: () => AT });
    assert.equal(result.action, 'created');
    assert.equal(db.created.length, 1);
    assert.equal(db.created[0].collection, 'dispositions');
    assert.equal(db.created[0].id, SEED_ID);
    assert.equal(db.created[0].data.name, 'Not Solar / Used NYSERDA');
    assert.equal(db.created[0].data.countsAsDoorKnock, true);
    assert.equal(db.created[0].data.icon, 'x-circle');
  });

  it('is idempotent: skips when the id or the name already exists', async () => {
    const byId = fakeDb([{ id: SEED_ID, data: { name: 'Anything' } }]);
    assert.equal((await seed(byId, { commit: true })).action, 'skip');
    const byName = fakeDb([{ id: 'custom', data: { name: ' not solar / used nyserda ' } }]);
    assert.equal((await seed(byName, { commit: true })).action, 'skip');
    assert.equal(byId.created.length + byName.created.length, 0);
  });

  it('refuses when the read hits the cap', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: 'd' + i, data: { name: 'D' + i } }));
    await assert.rejects(() => seed(fakeDb(rows), { commit: true }));
  });

  it('run.mjs is dry-run by default and guards --commit', () => {
    const source = readFileSync(new URL('../scripts/seed-not-solar-used-nyserda/run.mjs', import.meta.url), 'utf8');
    assert.match(source, /SEED_NOT_SOLAR_NYSERDA_CONFIRM !== 'yes'/);
    assert.match(source, /RUN ONLY AFTER MERGE WITH EVAN'S OK/);
    assert.match(source, /const commit = process\.argv\.includes\('--commit'\)/);
  });
});
