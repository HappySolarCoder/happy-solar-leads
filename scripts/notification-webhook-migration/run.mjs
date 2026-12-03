/**
 * Move the notification webhook to serverSettings/notifications.
 *
 *   node scripts/notification-webhook-migration/run.mjs                        dry run (default): reads two docs, writes nothing, prints masked tails only
 *   node scripts/notification-webhook-migration/run.mjs --commit               copy only          (needs NOTIFICATION_WEBHOOK_MIGRATION_CONFIRM=yes)
 *   node scripts/notification-webhook-migration/run.mjs --commit --remove-legacy   copy, verify, then delete the legacy field
 *
 * Uses the Admin SDK with whatever credentials/emulator env the shell has. Against the emulator
 * (FIRESTORE_EMULATOR_HOST set) it never touches a real project. DO NOT run --commit against prod
 * without Charles/Evan approval; Evan rotates the webhook after the deploy.
 */
import { migrate } from './logic.mjs';

const args = new Set(process.argv.slice(2));
const commit = args.has('--commit');
const removeLegacy = args.has('--remove-legacy');
if (commit && process.env.NOTIFICATION_WEBHOOK_MIGRATION_CONFIRM !== 'yes') {
  console.error('Refusing to write: set NOTIFICATION_WEBHOOK_MIGRATION_CONFIRM=yes together with --commit.');
  process.exit(2);
}
if (removeLegacy && !commit) {
  console.error('--remove-legacy only applies together with --commit.');
  process.exit(2);
}

const { initializeApp, applicationDefault, getApps } = await import('firebase-admin/app');
const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
const app = getApps()[0] ?? initializeApp({ credential: applicationDefault(), projectId: process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT });
const fs = getFirestore(app);
console.log(`[webhook-migration] project=${app.options.projectId ?? '(default)'} emulator=${process.env.FIRESTORE_EMULATOR_HOST ? 'yes' : 'NO (real project)'} mode=${commit ? 'COMMIT' : 'dry-run'}`);

const db = {
  get: async (c, d) => { const s = await fs.collection(c).doc(d).get(); return s.exists ? s.data() : null; },
  set: (c, d, fields) => fs.collection(c).doc(d).set(fields, { merge: true }),
  deleteField: (c, d, f) => fs.collection(c).doc(d).update({ [f]: FieldValue.delete() }),
};
console.log(JSON.stringify(await migrate(db, { commit, removeLegacy }), null, 2));
