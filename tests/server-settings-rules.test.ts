import { after, before, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';

// Emulator only. RULES_FILE=firestore.rules.release runs it against the release candidate.
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run under firebase emulators:exec.');
const RULES = readFileSync(new URL(`../${process.env.RULES_FILE || 'firestore.rules'}`, import.meta.url), 'utf8');
const ACTIVE = { isActive: true, approved: true, approvalStatus: 'approved', status: 'active' };
let env: RulesTestEnvironment;
const as = (uid: string) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'password' } }).firestore();

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-server-settings-rules', firestore: { rules: RULES } });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [id, role] of [['admin', 'admin'], ['manager', 'manager'], ['setter', 'setter'], ['closer', 'closer']]) await db.collection('users').doc(id).set({ ...ACTIVE, role, name: id });
    await db.collection('serverSettings').doc('notifications').set({ notificationWebhook: 'https://example.invalid/webhook/not-a-secret' });
    await db.collection('adminSettings').doc('global').set({ schedulingManagerPhone: '(555) 010-0123', notificationType: 'discord' });
  });
});
after(async () => { await env.cleanup(); });

describe('serverSettings is server-only', () => {
  it('no role reads, lists, writes or deletes the webhook doc, admins included', async () => {
    for (const uid of ['admin', 'manager', 'setter', 'closer']) {
      await assertFails(as(uid).collection('serverSettings').doc('notifications').get());
      await assertFails(as(uid).collection('serverSettings').get());
      await assertFails(as(uid).collection('serverSettings').doc('notifications').set({ notificationWebhook: 'x' }));
      await assertFails(as(uid).collection('serverSettings').doc('notifications').delete());
    }
    await assertFails(env.unauthenticatedContext().firestore().collection('serverSettings').doc('notifications').get());
  });
  it('clients keep reading schedulingManagerPhone from adminSettings/global (which no longer holds the webhook)', async () => {
    await assertSucceeds(as('setter').collection('adminSettings').doc('global').get());
    await assertSucceeds(as('closer').collection('adminSettings').doc('global').get());
    await assertFails(as('setter').collection('adminSettings').doc('global').update({ notificationWebhook: 'x' }));
  });
});
