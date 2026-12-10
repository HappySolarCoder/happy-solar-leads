import type { Firestore } from 'firebase-admin/firestore';

/**
 * Server-only settings. Rules deny every client read and write of serverSettings/*; only the Admin SDK touches it.
 * The Discord/Slack webhook lives here, NOT in adminSettings/global, which every signed-in rep can read.
 */
export const SERVER_SETTINGS = 'serverSettings';
export const NOTIFICATIONS_DOC = 'notifications';
const LEGACY_COLLECTION = 'adminSettings';
const LEGACY_DOC = 'global';

/**
 * Webhook resolution after the env override: serverSettings/notifications first, then the legacy
 * adminSettings/global.notificationWebhook so nothing breaks before the migration has run.
 * Once the legacy field is removed (scripts/notification-webhook-migration) the second read finds nothing.
 */
export async function readStoredNotificationWebhook(db: Firestore): Promise<string | null> {
  const server = await db.collection(SERVER_SETTINGS).doc(NOTIFICATIONS_DOC).get();
  const fromServer = server.exists ? server.get('notificationWebhook') : null;
  if (typeof fromServer === 'string' && fromServer.trim()) return fromServer.trim();
  const legacy = await db.collection(LEGACY_COLLECTION).doc(LEGACY_DOC).get();
  const fromLegacy = legacy.exists ? legacy.get('notificationWebhook') : null;
  return typeof fromLegacy === 'string' && fromLegacy.trim() ? fromLegacy.trim() : null;
}

/** "••••" plus the last 4 characters, enough for an admin to recognise it. Never the value. */
export function maskWebhook(value: string | null | undefined): string {
  const v = (value ?? '').trim();
  if (!v) return '';
  return `••••${v.slice(-4)}`;
}

export async function webhookStatus(db: Firestore): Promise<{ set: boolean; masked: string; where: 'server' | 'legacy' | 'none' }> {
  const server = await db.collection(SERVER_SETTINGS).doc(NOTIFICATIONS_DOC).get();
  const s = server.exists ? server.get('notificationWebhook') : null;
  if (typeof s === 'string' && s.trim()) return { set: true, masked: maskWebhook(s), where: 'server' };
  const legacy = await db.collection(LEGACY_COLLECTION).doc(LEGACY_DOC).get();
  const l = legacy.exists ? legacy.get('notificationWebhook') : null;
  if (typeof l === 'string' && l.trim()) return { set: true, masked: maskWebhook(l), where: 'legacy' };
  return { set: false, masked: '', where: 'none' };
}
