/**
 * One-time move of the notification webhook out of adminSettings/global (readable by every signed-in rep under the
 * deployed rules) into serverSettings/notifications (rules: allow read, write: if false; Admin SDK only).
 * Pure over a tiny db interface so the emulator test drives exactly what the CLI runs.
 *
 * Steps (each is a separate flag; the default is a read-only dry run that prints no secret):
 *   1. copy:   serverSettings/notifications.notificationWebhook := adminSettings/global.notificationWebhook (create or same value only)
 *   2. remove: delete adminSettings/global.notificationWebhook, ONLY after re-reading the copy and finding it identical
 * After step 2, the webhook should be ROTATED by Evan (the old value was readable by reps), then set via POST /api/admin/settings.
 */
export const LEGACY = { collection: 'adminSettings', doc: 'global', field: 'notificationWebhook' };
export const TARGET = { collection: 'serverSettings', doc: 'notifications', field: 'notificationWebhook' };

export function mask(value) {
  const v = String(value ?? '').trim();
  return v ? `••••${v.slice(-4)}` : '';
}

/** db: { get(collection, doc) -> object|null, set(collection, doc, fields), deleteField(collection, doc, field) } */
export async function plan(db) {
  const legacy = await db.get(LEGACY.collection, LEGACY.doc);
  const target = await db.get(TARGET.collection, TARGET.doc);
  const legacyValue = typeof legacy?.[LEGACY.field] === 'string' ? legacy[LEGACY.field].trim() : '';
  const targetValue = typeof target?.[TARGET.field] === 'string' ? target[TARGET.field].trim() : '';
  let action = 'nothing';
  if (legacyValue && !targetValue) action = 'copy';
  else if (legacyValue && targetValue && legacyValue === targetValue) action = 'remove-legacy-only';
  else if (legacyValue && targetValue && legacyValue !== targetValue) action = 'conflict';
  return { action, legacyPresent: Boolean(legacyValue), targetPresent: Boolean(targetValue), legacyMasked: mask(legacyValue), targetMasked: mask(targetValue), legacyValue, targetValue };
}

export async function migrate(db, opts = {}) {
  const { commit = false, removeLegacy = false, now = () => new Date() } = opts;
  const p = await plan(db);
  const report = { dryRun: !commit, action: p.action, legacyPresent: p.legacyPresent, targetPresent: p.targetPresent, legacy: p.legacyMasked, target: p.targetMasked, copied: false, removed: false, notes: [] };
  if (p.action === 'conflict') { report.notes.push('serverSettings already holds a DIFFERENT webhook. Nothing was changed.'); return report; }
  if (!commit) { report.notes.push('Dry run: nothing was written.'); return report; }
  if (p.action === 'copy') {
    await db.set(TARGET.collection, TARGET.doc, { [TARGET.field]: p.legacyValue, migratedAt: now(), migratedFrom: `${LEGACY.collection}/${LEGACY.doc}` });
    report.copied = true;
  }
  if (removeLegacy && (p.action === 'copy' || p.action === 'remove-legacy-only')) {
    const check = await db.get(TARGET.collection, TARGET.doc);
    if (check?.[TARGET.field]?.trim?.() !== p.legacyValue) { report.notes.push('Copy could not be verified. Legacy field kept.'); return report; }
    await db.deleteField(LEGACY.collection, LEGACY.doc, LEGACY.field);
    report.removed = true;
    report.notes.push('Legacy field removed. Rotate the webhook now, then set the new one in Admin settings.');
  } else if (commit && !removeLegacy && (p.action === 'copy' || p.action === 'remove-legacy-only')) {
    report.notes.push('Legacy field kept. Re-run with --remove-legacy once the server reads the new doc.');
  }
  return report;
}
