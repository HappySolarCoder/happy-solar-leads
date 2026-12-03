import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { isDeniedAccount } from './requireApprovedUser';
import { isTestAccount } from './discordNotification';
import type { adminAuth, adminDb } from '../firebase-admin';
import { revision, territoryErrorCode, territoryV2 } from './territoryManagementV2';
import { mayManageTerritories, polygonsOverlap, type TerritoryMember } from '../territoryManager';
import {
  MAX_DENY_REASON,
  MAX_PENDING_COUNT,
  MAX_PENDING_PER_USER,
  PENDING_CAP_MESSAGE,
  MAX_MINE_REQUESTS,
  MAX_REQUEST_LIST,
  REQUEST_ID_PATTERN,
  TERRITORY_REQUESTS,
  buildRequestFields,
  cleanRequestText,
  requesterStatus,
  validateRequestPolygon,
} from '../territoryRequests';

// Admin API for territory requests, plus requester create and GET ?mine=1.
// Client creates are denied in rules; only this route writes a request or decides one.
//
// Approve uses the same assignment path admins use today (territoryV2 begin-assignment and
// continue-assignment: overlap check, rep eligibility, read-time pin ownership untouched).
// The territory id IS the request id, so a second approval cannot create a second territory.

/** Pages of the existing assignment scan one approval call may run (200 pins per page). */
const MAX_ASSIGNMENT_PAGES = 10;
/** An `approving` claim older than this can be taken over by any admin. */
const CLAIM_STALE_MS = 2 * 60 * 1000;

type Deps = {
  adminAuth: typeof adminAuth;
  adminDb: typeof adminDb;
  now?: () => number;
  /** Test-only seams to interleave a deny with an approval at the exact point the race can happen. */
  hooks?: { beforeBegin?: () => Promise<void>; afterBegin?: () => Promise<void> };
};

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function member(doc: DocumentSnapshot): TerritoryMember {
  const d = doc.data() || {};
  return {
    id: doc.id,
    name: d.name || 'Unnamed rep',
    color: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#587E98',
    role: d.role,
    team: d.team,
    isActive: d.isActive,
    approved: d.approved,
    approvalStatus: d.approvalStatus,
    deleted: d.deleted,
    deletionPending: d.deletionPending,
  };
}

function iso(value: unknown): string | null {
  if (!value) return null;
  const maybe = value as { toDate?: () => Date };
  if (typeof maybe.toDate === 'function') return maybe.toDate().toISOString();
  return typeof value === 'string' ? value : null;
}

export function createTerritoryRequestHandlers(deps: Deps) {
  const { adminAuth, adminDb } = deps;
  const now = deps.now ?? (() => Date.now());

  async function adminFor(req: NextRequest): Promise<{ actor: TerritoryMember; db: Firestore }> {
    const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    if (!token) fail('Sign in again to review territory requests.', 401);
    let uid: string;
    try {
      uid = (await adminAuth().verifyIdToken(token!, true)).uid;
    } catch {
      return fail('Your session expired. Sign in again.', 401);
    }
    const db = adminDb();
    const actor = member(await db.collection('users').doc(uid).get());
    if (actor.role !== 'admin' || !mayManageTerritories(actor)) fail('Only admins can review territory requests.', 403);
    return { actor, db };
  }

  function accountIsTest(uid: string, u: Record<string, unknown>): boolean {
    // Same notion as firestore.rules isTest(), plus the seeded test users the Discord route refuses.
    return u.isTestAccount === true || u.testData === true || String(u.team || '').toUpperCase() === 'TEST' || isTestAccount(uid, u);
  }

  /** Approved, active user. Test accounts are flagged, not refused — GET ?mine=1 returns an empty list for them; POST still uses requesterFor. */
  async function signedInRequester(req: NextRequest): Promise<{ uid: string; name: string; db: Firestore; isTest: boolean }> {
    const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    if (!token) fail('Sign in again to request a territory.', 401);
    let uid: string;
    try {
      uid = (await adminAuth().verifyIdToken(token!, true)).uid;
    } catch {
      return fail('Your session expired. Sign in again.', 401);
    }
    const db = adminDb();
    const snap = await db.collection('users').doc(uid).get();
    const user = snap.data() as Record<string, unknown> | undefined;
    if (isDeniedAccount(snap.exists, user)) fail('This account is not approved.', 403);
    const u = user!;
    const name = cleanRequestText(u.name, 80) || cleanRequestText(u.displayName, 80) || 'Rep';
    return { uid, name, db, isTest: accountIsTest(uid, u) };
  }

  /** Any approved, active, non-test user may ask for an area. The requester name always comes from their profile. */
  async function requesterFor(req: NextRequest): Promise<{ uid: string; name: string; db: Firestore }> {
    const who = await signedInRequester(req);
    if (who.isTest) fail('Test accounts cannot request territories.', 403);
    return who;
  }

  async function create(who: { uid: string; name: string; db: Firestore }, body: { id?: unknown; name?: unknown; note?: unknown; polygon?: unknown }) {
    if (typeof body.id !== 'string' || !REQUEST_ID_PATTERN.test(body.id)) fail('Choose a request id (a UUID).');
    let fields;
    try {
      // Validates every corner of the polygon (3 to 80, ranges, no crossing, size) and cleans the text.
      fields = buildRequestFields({ requesterUid: who.uid, requesterName: who.name, name: body.name as string, note: body.note as string, polygon: body.polygon });
    } catch (e) {
      return fail((e as Error).message, 400);
    }
    const ref = who.db.collection(TERRITORY_REQUESTS).doc(body.id);
    return who.db.runTransaction(async (tx) => {
      const existing = await tx.get(ref);
      // A retry of the same request (lost response, remount): the original, not a new request, and not counted against the cap.
      if (existing.exists) {
        if (existing.data()!.requesterUid !== who.uid) fail('That request id is already in use.', 409);
        return { id: ref.id, status: requesterStatus(existing.data()!.status), replayed: true };
      }
      const open = await tx.get(
        who.db.collection(TERRITORY_REQUESTS).where('requesterUid', '==', who.uid).where('status', 'in', ['pending', 'approving']).limit(MAX_PENDING_PER_USER),
      );
      if (open.size >= MAX_PENDING_PER_USER) fail(PENDING_CAP_MESSAGE, 409);
      tx.create(ref, { ...fields, createdAt: FieldValue.serverTimestamp() });
      return { id: ref.id, status: 'pending' as const };
    });
  }

  function errorResponse(error: unknown) {
    const e = error as { status?: number; message?: string };
    if (!e.status) console.error('[territory-requests]', error);
    const status = e.status || 500;
    const message = e.status ? e.message! : 'The request could not be completed. Check your connection and retry.';
    return NextResponse.json(
      { error: message, code: territoryErrorCode(status, message) },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  function serialize(doc: DocumentSnapshot) {
    const d = doc.data()!;
    return {
      id: doc.id,
      requesterUid: d.requesterUid,
      requesterName: d.requesterName ?? 'Rep',
      name: d.name,
      note: d.note ?? '',
      polygon: Array.isArray(d.polygon) ? d.polygon : [],
      status: requesterStatus(d.status),
      createdAt: iso(d.createdAt),
      decidedAt: iso(d.decidedAt),
      denyReason: d.denyReason ?? '',
      territoryId: d.territoryId ?? null,
    };
  }

  function serializeMine(doc: DocumentSnapshot) {
    const row = serialize(doc);
    return {
      id: row.id,
      name: row.name,
      note: row.note,
      polygon: row.polygon,
      status: row.status,
      createdAt: row.createdAt,
      denyReason: row.denyReason,
      territoryId: row.territoryId,
    };
  }

  async function GET(req: NextRequest) {
    try {
      const params = req.nextUrl.searchParams;
      // Any approved, non-test requester may list their own requests. Never the admin queue.
      if (params.get('mine') === '1') {
        const who = await signedInRequester(req);
        // Demo / TEST accounts cannot create requests; they get an empty list (200), not a 403, so the Request screen stays usable for App Store review.
        if (who.isTest) return json({ requests: [], limit: MAX_MINE_REQUESTS });
        const snap = await who.db.collection(TERRITORY_REQUESTS)
          .where('requesterUid', '==', who.uid)
          .orderBy('createdAt', 'desc')
          .limit(MAX_MINE_REQUESTS)
          .get();
        return json({ requests: snap.docs.map(serializeMine), limit: MAX_MINE_REQUESTS });
      }
      const { db } = await adminFor(req);
      if (params.get('countOnly') === '1') {
        const snap = await db.collection(TERRITORY_REQUESTS).where('status', '==', 'pending').limit(MAX_PENDING_COUNT).get();
        return json({ pending: snap.size, capped: snap.size >= MAX_PENDING_COUNT });
      }
      const status = ['pending', 'approving', 'approved', 'denied'].includes(params.get('status') || '') ? params.get('status')! : 'pending';
      const asked = Number(params.get('limit'));
      const limit = Number.isInteger(asked) && asked >= 1 ? Math.min(asked, MAX_REQUEST_LIST) : MAX_REQUEST_LIST;
      const snap = await db.collection(TERRITORY_REQUESTS).where('status', '==', status).orderBy('createdAt', 'desc').limit(limit).get();
      const requests = snap.docs.map(serialize);
      // The saved areas each request would collide with, for the map preview.
      const areas = await db.collection('territories').limit(501).get();
      const overlapsTruncated = areas.size > 500;
      const saved = areas.docs.filter((d) => !d.data().archived && Array.isArray(d.data().polygon));
      const withOverlaps = requests.map((r) => ({
        ...r,
        overlaps: status === 'pending' || status === 'approving'
          ? saved
            .filter((d) => {
              try { return polygonsOverlap(validateRequestPolygon(r.polygon), d.data().polygon); } catch { return false; }
            })
            .map((d) => ({ id: d.id, name: d.data().name ?? 'Territory', userName: d.data().userName ?? '', polygon: d.data().polygon }))
          : [],
      }));
      return json({ requests: withOverlaps, overlapsTruncated, limit });
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function approve(actor: TerritoryMember, db: Firestore, id: string) {
    const ref = db.collection(TERRITORY_REQUESTS).doc(id);
    // 1. Claim. Refused unless the request is still pending (or this admin's own unfinished approval).
    const claim = await db.runTransaction(async (tx) => {
      const fresh = member(await tx.get(db.collection('users').doc(actor.id)));
      if (fresh.role !== 'admin' || !mayManageTerritories(fresh)) fail('Your admin permissions changed.', 403);
      const snap = await tx.get(ref);
      if (!snap.exists) fail('This request no longer exists.', 404);
      const d = snap.data()!;
      if (d.status === 'approved') return { kind: 'replay' as const, territoryId: d.territoryId as string, changed: d.assignedPins ?? 0 };
      if (d.status === 'denied') fail('This request was already denied.', 409);
      if (d.status === 'approving' && d.claimedBy !== actor.id && now() - Number(d.claimedAtMs || 0) < CLAIM_STALE_MS) {
        fail('Another admin is approving this request.', 409);
      }
      if (d.status !== 'pending' && d.status !== 'approving') fail('This request is no longer pending.', 409);
      tx.update(ref, { status: 'approving', claimedBy: actor.id, claimedAtMs: now() });
      return { kind: 'claimed' as const, data: d };
    });
    if (claim.kind === 'replay') return { id, status: 'approved' as const, territoryId: claim.territoryId, changed: claim.changed, replayed: true, done: true };

    const d = claim.data;
    // 2. The existing assignment path. The body is rebuilt from the stored request, so a retry is byte-identical.
    let began = false;
    try {
      let polygon;
      try {
        polygon = validateRequestPolygon(d.polygon);
      } catch (e) {
        return fail((e as Error).message, 400);
      }
      const name = cleanRequestText(d.name, 60);
      type Progress = { done: boolean; changed: number };
      // An admin may have denied it while it was approving. Nothing exists yet, so just stop.
      const recheck = (await ref.get()).data();
      if (recheck?.status === 'denied') fail('This request was denied while it was being approved. Nothing was created.', 409);
      await deps.hooks?.beforeBegin?.();
      let progress = await territoryV2(db, actor, { action: 'begin-assignment', kind: 'create', requestId: id, userId: d.requesterUid, name, polygon }) as Progress;
      began = true;
      await deps.hooks?.afterBegin?.();
      let pages = 0;
      while (!progress.done && pages < MAX_ASSIGNMENT_PAGES) {
        progress = await territoryV2(db, actor, { action: 'continue-assignment', id, operationId: id }) as Progress;
        pages += 1;
      }
      if (!progress.done) {
        // Still scanning. The claim stays; approving again resumes the same assignment.
        return { id, status: 'approving' as const, territoryId: id, changed: progress.changed, done: false };
      }
      // 3. Finish. Only the claimant (or a taker-over of a stale claim) marks it approved.
      const wasDenied = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.data();
        if (cur?.status === 'approved') return false;
        if (cur?.status === 'denied') return true;
        if (cur?.status !== 'approving') fail('This request is no longer pending.', 409);
        tx.update(ref, { status: 'approved', territoryId: id, decidedAt: new Date(now()), decidedBy: actor.id, assignedPins: progress.changed });
        return false;
      });
      if (wasDenied) {
        // The deny landed in the instant between the pre-check and the territory being created. The deny is the
        // admin's decision, so take the area back with the same undo the app uses: pins return to their prior owner.
        const territory = await db.collection('territories').doc(id).get();
        if (territory.exists) {
          await territoryV2(db, actor, { action: 'undo-assignment', requestId: randomUUID(), id, version: revision(territory) });
        }
        fail('This request was denied while it was being approved. The area was removed.', 409);
      }
      return { id, status: 'approved' as const, territoryId: id, changed: progress.changed, done: true };
    } catch (error) {
      // Nothing was created (overlap, invalid polygon, ineligible rep): back to pending so it can be denied or retried.
      if (!began) {
        await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (snap.data()?.status === 'approving' && snap.data()?.claimedBy === actor.id) {
            tx.update(ref, { status: 'pending', claimedBy: null, claimedAtMs: null });
          }
        }).catch(() => {});
      }
      throw error;
    }
  }

  async function deny(actor: TerritoryMember, db: Firestore, id: string, reasonInput: unknown) {
    const reason = cleanRequestText(reasonInput, MAX_DENY_REASON);
    if (typeof reasonInput === 'string' && reasonInput.trim().length > MAX_DENY_REASON) fail(`Keep the reason to ${MAX_DENY_REASON} characters.`);
    const ref = db.collection(TERRITORY_REQUESTS).doc(id);
    return db.runTransaction(async (tx) => {
      const fresh = member(await tx.get(db.collection('users').doc(actor.id)));
      if (fresh.role !== 'admin' || !mayManageTerritories(fresh)) fail('Your admin permissions changed.', 403);
      const snap = await tx.get(ref);
      if (!snap.exists) fail('This request no longer exists.', 404);
      const d = snap.data()!;
      if (d.status === 'denied') return { id, status: 'denied' as const, replayed: true };
      if (d.status === 'approving') {
        // Safe to deny only while nothing has been assigned yet. This read locks the territory doc, so an approval that
        // begins at the same moment either sees "denied" (and stops or rolls back) or makes this deny refuse.
        const started = await tx.get(db.collection('territories').doc(id));
        if (started.exists) fail('This area is already being assigned. Let the approval finish, or undo it, before denying.', 409);
      } else if (d.status !== 'pending') {
        fail(d.status === 'approved' ? 'This request was already approved.' : 'This request is no longer pending.', 409);
      }
      tx.update(ref, { status: 'denied', decidedAt: new Date(now()), decidedBy: actor.id, denyReason: reason, claimedBy: null, claimedAtMs: null });
      return { id, status: 'denied' as const };
    });
  }

  async function POST(req: NextRequest) {
    try {
      let body: { action?: unknown; id?: unknown; reason?: unknown; name?: unknown; note?: unknown; polygon?: unknown };
      try {
        body = await req.json();
      } catch {
        return fail('Invalid request.');
      }
      // Creating is open to any approved non-test user; deciding stays admin-only.
      if (body.action === 'create') return json({ success: true, ...(await create(await requesterFor(req), body)) });
      const { actor, db } = await adminFor(req);
      if (typeof body.id !== 'string' || !REQUEST_ID_PATTERN.test(body.id)) fail('Choose a request.');
      if (body.action === 'approve') return json({ success: true, ...(await approve(actor, db, body.id as string)) });
      if (body.action === 'deny') return json({ success: true, ...(await deny(actor, db, body.id as string, body.reason)) });
      return fail('Unknown action.');
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { GET, POST };
}
