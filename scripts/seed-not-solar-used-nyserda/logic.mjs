import { DEFAULT_DISPOSITIONS } from '../../app/types/disposition.ts';

export const SEED_ID = 'not-solar-used-nyserda';
const COLLECTION = 'dispositions';
const READ_LIMIT = 200;

/**
 * Create-only, idempotent. Writes dispositions/not-solar-used-nyserda when neither that id nor
 * that display name (case-insensitive) already exists. Never updates or deletes anything.
 * db: { list(collection, limit) -> [{id, data}], create(collection, id, data) }
 */
export async function seed(db, { commit = false, now = () => new Date() } = {}) {
  const wanted = DEFAULT_DISPOSITIONS.find((d) => d.id === SEED_ID);
  if (!wanted) throw new Error('Default disposition missing from app/types/disposition.ts');
  const existing = await db.list(COLLECTION, READ_LIMIT);
  if (existing.length >= READ_LIMIT) throw new Error('dispositions read hit the cap; refusing to guess');
  const byId = existing.find((row) => row.id === SEED_ID);
  if (byId) return { action: 'skip', reason: 'id already exists', id: SEED_ID, committed: false };
  const byName = existing.find((row) => String(row.data?.name ?? '').trim().toLowerCase() === wanted.name.toLowerCase());
  if (byName) return { action: 'skip', reason: 'name already used by id ' + byName.id, id: SEED_ID, committed: false };
  const at = now();
  const doc = { ...wanted, createdAt: at, updatedAt: at };
  if (!commit) return { action: 'would-create', id: SEED_ID, doc, committed: false };
  await db.create(COLLECTION, SEED_ID, doc);
  return { action: 'created', id: SEED_ID, doc, committed: true };
}
