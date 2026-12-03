import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminDb } from '@/app/utils/firebase-admin';
import { toPublicAdminSettings } from '@/app/utils/publicAdminSettings';
import { isDiscordWebhookUrl } from '@/app/utils/server/discordNotification';
import { NOTIFICATIONS_DOC, SERVER_SETTINGS, webhookStatus } from '@/app/utils/server/serverSettings';

const SETTINGS_DOC_ID = 'global';

export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Missing credentials' }, { status: 401 });
    }

    const idToken = authHeader.split(' ')[1];
    const decoded = await adminAuth().verifyIdToken(idToken);

    const userDoc = await adminDb().collection('users').doc(decoded.uid).get();
    const userData = userDoc.data();
    if (!userDoc.exists || userData?.role !== 'admin') {
      return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
    }

    const docSnap = await adminDb().collection('adminSettings').doc(SETTINGS_DOC_ID).get();
    const settings = docSnap.exists ? toPublicAdminSettings(docSnap.data()) : null;
    // The webhook itself never leaves the server: admins see only whether it is set and a masked tail.
    const status = await webhookStatus(adminDb());
    return NextResponse.json({ settings, notificationWebhook: { set: status.set, masked: status.masked } });
  } catch (error: unknown) {
    console.error('[Admin Settings] GET error');
    const message = error instanceof Error ? error.message : 'Internal error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Missing credentials' }, { status: 401 });
    }

    const idToken = authHeader.split(' ')[1];
    const decoded = await adminAuth().verifyIdToken(idToken);

    const adminDoc = await adminDb().collection('users').doc(decoded.uid).get();
    const adminData = adminDoc.data();
    if (!adminDoc.exists || adminData?.role !== 'admin') {
      return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
    }

    const body = await request.json();
    const { schedulingManagerPhone, notificationType, notificationWebhook } = body || {};

    // Empty is allowed (clears the number). Never invent a default phone here.
    if (typeof schedulingManagerPhone !== 'string') {
      return NextResponse.json({ error: 'Invalid schedulingManagerPhone' }, { status: 400 });
    }
    const phone = schedulingManagerPhone.trim();
    if (!['discord', 'googlechat', 'slack', 'webhook'].includes(notificationType)) {
      return NextResponse.json({ error: 'Invalid notificationType' }, { status: 400 });
    }

    // adminSettings/global holds only what reps may read: phone and platform. A webhook, when sent, goes to the
    // server-only serverSettings/notifications doc. Neither response echoes it.
    let newWebhook: string | null = null;
    if (notificationWebhook !== undefined && notificationWebhook !== null && notificationWebhook !== '') {
      if (typeof notificationWebhook !== 'string' || notificationWebhook.length > 500) {
        return NextResponse.json({ error: 'Invalid notificationWebhook' }, { status: 400 });
      }
      if (notificationType === 'discord' && !isDiscordWebhookUrl(notificationWebhook.trim())) {
        return NextResponse.json({ error: 'That is not a Discord webhook URL.' }, { status: 400 });
      }
      newWebhook = notificationWebhook.trim();
    }
    const settings = {
      schedulingManagerPhone: phone,
      notificationType,
      updatedAt: new Date(),
      updatedBy: decoded.uid,
    };

    await adminDb().collection('adminSettings').doc(SETTINGS_DOC_ID).set(settings, { merge: true });
    if (newWebhook) {
      await adminDb().collection(SERVER_SETTINGS).doc(NOTIFICATIONS_DOC).set(
        { notificationWebhook: newWebhook, updatedAt: new Date(), updatedBy: decoded.uid }, { merge: true });
    }

    return NextResponse.json({ success: true, notificationWebhookSet: Boolean(newWebhook) });
  } catch (error: unknown) {
    console.error('[Admin Settings] POST error');
    const message = error instanceof Error ? error.message : 'Internal error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
