import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

type Idx = { collectionGroup: string; queryScope?: string; fields: { fieldPath: string; order?: string; arrayConfig?: string }[] };
const FILE = JSON.parse(readFileSync(new URL('../firestore.indexes.json', import.meta.url), 'utf8')) as { indexes: Idx[] };
const LIVE = JSON.parse(readFileSync(new URL('./fixtures/live-indexes-20261202.json', import.meta.url), 'utf8')) as Idx[];

/** Same identity the Firebase CLI uses to decide "this deployed index is not in the file" (implicit trailing __name__ ignored). */
function key(i: Idx) {
  const f = i.fields.map((x) => ({ fieldPath: x.fieldPath, ...(x.order ? { order: x.order } : {}), ...(x.arrayConfig ? { arrayConfig: x.arrayConfig } : {}) }));
  const last = f.filter((x) => 'order' in x).slice(0, -1).at(-1);
  if (f.at(-1)?.fieldPath === '__name__') {
    const others = f.slice(0, -1).filter((x) => 'order' in x);
    const implicit = others.at(-1)?.order ?? 'ASCENDING';
    if ((f.at(-1) as { order?: string }).order === implicit) f.pop();
  }
  void last;
  return JSON.stringify([i.collectionGroup, i.queryScope ?? 'COLLECTION', f]);
}

describe('firestore.indexes.json is additive over the live indexes', () => {
  const have = new Set(FILE.indexes.map(key));
  it('contains every live index, so `firebase deploy --only firestore:indexes` offers no deletes', () => {
    const missing = LIVE.filter((i) => !have.has(key(i))).map(key);
    assert.deepEqual(missing, []);
  });
  it('has no duplicates and adds exactly the 3 main indexes live lacks plus the 2 territoryRequests indexes', () => {
    assert.equal(have.size, FILE.indexes.length);
    const liveKeys = new Set(LIVE.map(key));
    const added = FILE.indexes.filter((i) => !liveKeys.has(key(i))).map((i) => `${i.collectionGroup}:${i.fields.map((f) => `${f.fieldPath} ${f.order ?? f.arrayConfig}`).join(',')}`).sort();
    assert.deepEqual(added, [
      'fieldSyncReports:reasonCode ASCENDING,createdAt DESCENDING',
      'leads:claimedBy ASCENDING,createdAt DESCENDING',
      'leads:lat ASCENDING',
      'territoryRequests:requesterUid ASCENDING,createdAt DESCENDING',
      'territoryRequests:status ASCENDING,createdAt DESCENDING',
    ]);
  });
});
