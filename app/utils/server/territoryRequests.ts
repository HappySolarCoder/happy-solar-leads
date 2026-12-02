import { NextRequest, NextResponse } from 'next/server';
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import type { adminAuth, adminDb } from '../firebase-admin';
import { territoryErrorCode, territoryV2 } from './territoryManagementV2';
import { mayManageTerritories, polygonsOverlap, type TerritoryMember } from '../territoryManager';
import {
  MAX_DENY_REASON,
  MAX_PENDING_COUNT,
  MAX_REQUEST_LIST,
  REQUEST_ID_PATTERN,
  TERRITORY_REQUESTS,
  cleanRequestText,
  requesterStatus,
  validateRequestPolygon,
} from '../territoryRequests';

// Admin API for territory requests. Requesters create and read their own requests straight
// from Firestore (see firestore.rules). Only this route decides a request.
//
// Approve uses the same assignment path admins use today (territoryV2 begin-assignment and
// continue-assignment: overlap check, rep eligibility, read-time pin ownership untouched).
// The territory id IS the request id, so a second approval cannot create a second territory.

/** Pages of the existing assignment scan one approval call may run (200 pins per page). */
const MAX_ASSIGNMENT_PAGES = 10;
/** An `approving` claim older than this can be taken over by any admin. */
const CLAIM_STALE_MS = 2 * 60 * 1000;

type Deps = { adminAuth: typeof adminAuth; adminDb: typeof adminDb; now?: () => number };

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

  async function GET(req: NextRequest) {
    try {
      const { db } = await adminFor(req);
      const params = req.nextUrl.searchParams;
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
      let progress = await territoryV2(db, actor, { action: 'begin-assignment', kind: 'create', requestId: id, userId: d.requesterUid, name, polygon }) as Progress;
      began = true;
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
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.data();
        if (cur?.status === 'approved') return;
        if (cur?.status !== 'approving') fail('This request is no longer pending.', 409);
        tx.update(ref, { status: 'approved', territoryId: id, decidedAt: new Date(now()), decidedBy: actor.id, assignedPins: progress.changed });
      });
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
      if (d.status !== 'pending') fail(d.status === 'approved' ? 'This request was already approved.' : 'This request is being approved.', 409);
      tx.update(ref, { status: 'denied', decidedAt: new Date(now()), decidedBy: actor.id, denyReason: reason });
      return { id, status: 'denied' as const };
    });
  }

  async function POST(req: NextRequest) {
    try {
      const { actor, db } = await adminFor(req);
      let body: { action?: unknown; id?: unknown; reason?: unknown };
      try {
        body = await req.json();
      } catch {
        return fail('Invalid request.');
      }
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
