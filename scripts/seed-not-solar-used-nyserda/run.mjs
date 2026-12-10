/**
 * Seed the Not Solar / Used NYSERDA disposition doc (dispositions/not-solar-used-nyserda).
 *
 *   node scripts/seed-not-solar-used-nyserda/run.mjs            dry run (default): reads dispositions, writes nothing
 *   node scripts/seed-not-solar-used-nyserda/run.mjs --commit   creates the doc (needs SEED_NOT_SOLAR_NYSERDA_CONFIRM=yes)
 *
 * RUN ONLY AFTER MERGE WITH EVAN'S OK. This script has NOT been run. It is create-only and
 * idempotent: if the id or the display name already exists it does nothing.
 * Why it exists: /api/field-work and /api/field/dispo accept the status from the code defaults
 * without a doc, but the native app, the warehouse mirror (raydar_dispositions_v1) and
 * reporting's conversation-name match all read the Firestore dispositions collection.
 * Against the emulator (FIRESTORE_EMULATOR_HOST) it never touches a real project.
 */
import { seed } from './logic.mjs';

const commit = process.argv.includes('--commit');
if (commit && process.env.SEED_NOT_SOLAR_NYSERDA_CONFIRM !== 'yes') {
  console.error('Refusing to write: set SEED_NOT_SOLAR_NYSERDA_CONFIRM=yes together with --commit.');
  process.exit(2);
}

const { initializeApp, applicationDefault, getApps } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const app = getApps()[0] ?? initializeApp({ credential: applicationDefault(), projectId: process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT });
const fs = getFirestore(app);
console.log(`[seed-not-solar-nyserda] project=${app.options.projectId ?? '(default)'} emulator=${process.env.FIRESTORE_EMULATOR_HOST ? 'yes' : 'NO (real project)'} mode=${commit ? 'COMMIT' : 'dry-run'}`);

const db = {
  list: async (collection, limit) => (await fs.collection(collection).limit(limit).get()).docs.map((doc) => ({ id: doc.id, data: doc.data() })),
  create: (collection, id, data) => fs.collection(collection).doc(id).create(data),
};
console.log(JSON.stringify(await seed(db, { commit }), null, 2));
