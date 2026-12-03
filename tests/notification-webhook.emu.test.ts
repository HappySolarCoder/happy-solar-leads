/**
 * The notification webhook is server-only: migration script, admin settings API (never echoes it), resolution order.
 * Run: npx firebase emulators:exec --only firestore --project demo-happy-solar "npx tsx --test --experimental-test-module-mocks tests/notification-webhook.emu.test.ts"
 */
import { before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { migrate, plan } from '../scripts/notification-webhook-migration/logic.mjs';
import { maskWebhook, readStoredNotificationWebhook, webhookStatus } from '../app/utils/server/serverSettings';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under firebase emulators:exec (FIRESTORE_EMULATOR_HOST is unset).');
const db = getFirestore(initializeApp({ projectId: 'demo-webhook-move' }, 'wh'));
const HOOK = 'https://discord.com/api/webhooks/123456789012345678/legacySecretTokenAAAA';
const HOOK2 = 'https://discord.com/api/webhooks/223456789012345678/newSecretTokenBBBB';
const adapter = {
  get: async (c: string, d: string) => { const s = await db.collection(c).doc(d).get(); return s.exists ? s.data()! : null; },
  set: (c: string, d: string, f: Record<string, unknown>) => db.collection(c).doc(d).set(f, { merge: true }),
  deleteField: (c: string, d: string, f: string) => db.collection(c).doc(d).update({ [f]: FieldValue.delete() }),
};
async function reset() {
  for (const c of ['adminSettings', 'serverSettings', 'users']) for (const d of (await db.collection(c).get()).docs) await d.ref.delete();
  await db.collection('users').doc('admin').set({ role: 'admin', name: 'Admin' });
  await db.collection('users').doc('rep').set({ role: 'setter', name: 'Rep' });
}

let SETTINGS: { GET: (r: NextRequest) => Promise<Response>; POST: (r: NextRequest) => Promise<Response> };
before(async () => {
  const adminFile = pathToFileURL(path.resolve('app/utils/firebase-admin.ts')).href;
  mock.module(adminFile, { namedExports: { adminDb: () => db, adminAuth: () => ({ verifyIdToken: async (t: string) => ({ uid: t }) }), getAdminApp: () => ({}) } });
  SETTINGS = await import('../app/api/admin/settings/route');
});
beforeEach(reset);

const req = (uid: string, body?: unknown) => new NextRequest('http://localhost/api/admin/settings', body === undefined
  ? { headers: { authorization: `Bearer ${uid}` } }
  : { method: 'POST', headers: { authorization: `Bearer ${uid}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('migration script (dry run by default)', () => {
  it('dry run reads, reports masked tails only, and writes nothing', async () => {
    await db.collection('adminSettings').doc('global').set({ schedulingManagerPhone: '(555) 010-0123', notificationWebhook: HOOK });
    const out = await migrate(adapter);
    assert.equal(out.dryRun, true); assert.equal(out.action, 'copy'); assert.equal(out.copied, false);
    assert.equal(JSON.stringify(out).includes('legacySecretToken'), false, 'no secret in the report');
    assert.equal(out.legacy, '••••AAAA');
    assert.equal((await db.collection('serverSettings').doc('notifications').get()).exists, false);
    assert.equal((await db.collection('adminSettings').doc('global').get()).get('notificationWebhook'), HOOK);
  });

  it('commit copies and keeps the legacy field; a second step with removeLegacy verifies, then deletes it; the phone stays', async () => {
    await db.collection('adminSettings').doc('global').set({ schedulingManagerPhone: '(555) 010-0123', notificationWebhook: HOOK });
    const copy = await migrate(adapter, { commit: true });
    assert.equal(copy.copied, true); assert.equal(copy.removed, false);
    assert.equal((await db.collection('serverSettings').doc('notifications').get()).get('notificationWebhook'), HOOK);
    assert.equal((await db.collection('adminSettings').doc('global').get()).get('notificationWebhook'), HOOK, 'legacy kept');
    const rm = await migrate(adapter, { commit: true, removeLegacy: true });
    assert.equal(rm.removed, true);
    const legacy = (await db.collection('adminSettings').doc('global').get()).data()!;
    assert.equal('notificationWebhook' in legacy, false);
    assert.equal(legacy.schedulingManagerPhone, '(555) 010-0123');
    assert.equal((await migrate(adapter, { commit: true, removeLegacy: true })).action, 'nothing', 'idempotent');
  });

  it('one run can copy and remove; a different webhook already in serverSettings is a conflict and nothing changes', async () => {
    await db.collection('adminSettings').doc('global').set({ notificationWebhook: HOOK });
    await db.collection('serverSettings').doc('notifications').set({ notificationWebhook: HOOK2 });
    const c = await migrate(adapter, { commit: true, removeLegacy: true });
    assert.equal(c.action, 'conflict'); assert.equal(c.removed, false);
    assert.equal((await db.collection('adminSettings').doc('global').get()).get('notificationWebhook'), HOOK);
    await reset();
    await db.collection('adminSettings').doc('global').set({ notificationWebhook: HOOK });
    const both = await migrate(adapter, { commit: true, removeLegacy: true });
    assert.deepEqual([both.copied, both.removed], [true, true]);
    assert.equal((await plan(adapter)).legacyPresent, false);
  });

  it('the CLI refuses to write without the confirm env, and refuses --remove-legacy alone', async () => {
    const { spawnSync } = await import('node:child_process');
    const run = (args: string[], env: Record<string, string> = {}) => spawnSync('node', ['scripts/notification-webhook-migration/run.mjs', ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
    assert.equal(run(['--commit']).status, 2);
    assert.equal(run(['--remove-legacy']).status, 2);
    const dry = run([], { GOOGLE_CLOUD_PROJECT: 'demo-webhook-move' });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /emulator=yes/); assert.match(dry.stdout, /"dryRun": true/);
  });
});

describe('resolution order and the admin settings API', () => {
  it('server doc wins over the legacy field; the legacy field still works before migration; masked tail only', async () => {
    assert.equal(await readStoredNotificationWebhook(db), null);
    await db.collection('adminSettings').doc('global').set({ notificationWebhook: HOOK });
    assert.equal(await readStoredNotificationWebhook(db), HOOK);
    assert.deepEqual(await webhookStatus(db), { set: true, masked: '••••AAAA', where: 'legacy' });
    await db.collection('serverSettings').doc('notifications').set({ notificationWebhook: HOOK2 });
    assert.equal(await readStoredNotificationWebhook(db), HOOK2);
    assert.equal((await webhookStatus(db)).where, 'server');
    assert.equal(maskWebhook(''), '');
  });

  it('an admin sets the webhook through POST; it lands in serverSettings only and is never echoed by POST or GET', async () => {
    const post = await SETTINGS.POST(req('admin', { schedulingManagerPhone: '(555) 010-0123', notificationType: 'discord', notificationWebhook: HOOK2 }));
    assert.equal(post.status, 200);
    const text = await post.text();
    assert.equal(text.includes('newSecretToken'), false);
    assert.equal((await db.collection('serverSettings').doc('notifications').get()).get('notificationWebhook'), HOOK2);
    const pub = (await db.collection('adminSettings').doc('global').get()).data()!;
    assert.equal('notificationWebhook' in pub, false, 'adminSettings stays client-readable and secret-free');
    assert.equal(pub.schedulingManagerPhone, '(555) 010-0123');
    const get = await SETTINGS.GET(req('admin'));
    const body = await get.json();
    assert.deepEqual(body.notificationWebhook, { set: true, masked: '••••BBBB' });
    assert.equal(JSON.stringify(body).includes('newSecretToken'), false);
    assert.equal(body.settings.schedulingManagerPhone, '(555) 010-0123');
  });

  it('saving the phone without a webhook leaves the stored webhook alone; a non-Discord URL is refused; a rep cannot call it', async () => {
    await db.collection('serverSettings').doc('notifications').set({ notificationWebhook: HOOK2 });
    assert.equal((await SETTINGS.POST(req('admin', { schedulingManagerPhone: '(555) 010-0199', notificationType: 'discord' }))).status, 200);
    assert.equal((await db.collection('serverSettings').doc('notifications').get()).get('notificationWebhook'), HOOK2);
    const bad = await SETTINGS.POST(req('admin', { schedulingManagerPhone: '(555) 010-0199', notificationType: 'discord', notificationWebhook: 'https://evil.example/x' }));
    assert.equal(bad.status, 400);
    assert.equal((await SETTINGS.POST(req('rep', { schedulingManagerPhone: '1', notificationType: 'discord' }))).status, 403);
    assert.equal((await SETTINGS.GET(req('rep'))).status, 403);
  });

  it('saving an empty phone writes an empty string and does not invent a default number', async () => {
    const post = await SETTINGS.POST(req('admin', { schedulingManagerPhone: '   ', notificationType: 'discord' }));
    assert.equal(post.status, 200);
    const saved = (await db.collection('adminSettings').doc('global').get()).data()!;
    assert.equal(saved.schedulingManagerPhone, '');
  });
});
