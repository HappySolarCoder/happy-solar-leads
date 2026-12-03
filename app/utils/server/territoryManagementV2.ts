import type { TerritoryPoint } from '@/app/types/territory';
import { FieldPath, FieldValue, type Firestore, type DocumentSnapshot, type Query } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { assignableTerritoryLead, inManagerTeam, insideTerritory, mayManageTerritories, mayReceiveTerritory, polygonsOverlap, territoryBounds, validateNewTerritoryPolygon, validateTerritoryPolygon, type TerritoryMember } from '../territoryManager';
import { assignmentStamp } from '../territoryAssigneeHistory';
// Work limits are per request, never per territory. No unbounded leadIds array.
export const TERRITORY_PAGE_SIZE = 200;
type Cursor = {
    lat: number;
    id: string;
};
type Operation = {
    id: string;
    kind: 'create' | 'transfer';
    actorId: string;
    targetId: string;
    fromId: string;
    cursor: Cursor | null;
    changed: number;
    skipped: number;
    scanned: number;
    done: boolean;
};
/** Stable machine-readable reason for an error response. The `error` text is unchanged (14.31 phones match it). */
export function territoryErrorCode(status: number, message: string): string {
    if (status === 401) return 'sign_in';
    if (/pending territory requests/.test(message)) return 'request_cap';
    if (/Test accounts cannot/.test(message)) return 'test_account';
    if (/account is not approved/.test(message)) return 'not_approved';
    if (/request id is already in use|was denied while/.test(message)) return 'request_conflict';
    if (/already being assigned/.test(message)) return 'approval_in_progress';
    if (/Choose a rep/.test(message)) return 'rep_required';
    if (/overlaps a saved (territory|area)/.test(message)) return 'overlap';
    if (/already used for another assignment/.test(message)) return 'request_conflict';
    if (/backend configuration/.test(message)) return 'background_unavailable';
    if (/Unknown territory action/.test(message)) return 'unknown_action';
    if (/Resume the unfinished|Finish the unfinished/.test(message)) return 'unfinished_assignment';
    if (/already undone|nothing to restore/i.test(message)) return 'nothing_to_undo';
    if (/permissions changed/.test(message)) return 'permissions_changed';
    if (status === 403 && /Only approved managers/.test(message)) return 'not_manager';
    if (status === 403 && /team|rep/i.test(message)) return 'not_in_team';
    if (status === 409 && /changed|Refresh|no longer available|already exists/.test(message)) return 'stale_version';
    if (status === 400 || (status === 409 && /boundary is damaged/.test(message))) return 'validation';
    return status >= 500 ? 'server_error' : 'conflict';
}
function fail(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
/** New boundaries get the strict rules (3-80 corners, no repeats, no crossings). */
function strictPolygon(value: unknown): TerritoryPoint[] {
    try {
        return validateNewTerritoryPolygon(value);
    }
    catch (e) {
        return fail((e as Error).message);
    }
}
/** A boundary that is already saved only needs to be readable. Live web-drawn areas have hundreds of
 * freehand samples, repeated points and a closing point, and must still transfer. */
export function storedPolygon(value: unknown): TerritoryPoint[] {
    const ok = Array.isArray(value) && value.length >= 3 && value.length <= 5000 && value.every((p: any) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180);
    if (!ok)
        fail('This territory boundary is damaged. Ask an admin to redraw it.', 409);
    return (value as TerritoryPoint[]).map((p) => ({ lat: p.lat, lng: p.lng }));
}
export const validTerritoryId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && Buffer.byteLength(v, 'utf8') <= 1500 && !v.includes('/') && v !== '.' && v !== '..';
export const revision = (d: DocumentSnapshot) => d.updateTime ? `${d.updateTime.seconds}:${d.updateTime.nanoseconds}` : '';
function person(d: DocumentSnapshot): TerritoryMember { const v = d.data() || {}; return { ...v, id: d.id, name: v.name || 'Unnamed rep', color: /^#[0-9a-f]{6}$/i.test(v.color) ? v.color : '#587E98' }; }
function cursor(value: unknown): Cursor | null { if (value == null)
    return null; const c = value as Cursor; if (!Number.isFinite(c.lat) || !validTerritoryId(c.id))
    fail('Invalid territory page.'); return { lat: c.lat, id: c.id }; }
function scan(db: Firestore, polygon: TerritoryPoint[], after: Cursor | null): Query {
    const bounds = territoryBounds(polygon);
    let query = db.collection('leads').where('lat', '>=', bounds.south).where('lat', '<=', bounds.north).orderBy('lat').orderBy(FieldPath.documentId()).limit(TERRITORY_PAGE_SIZE);
    if (after)
        query = query.startAfter(after.lat, after.id);
    return query;
}
/** Pages after the first re-read a boundary that was strictly validated when created; tolerate legacy shape. */
function strictOrStored(value: unknown): TerritoryPoint[] {
    try {
        return validateTerritoryPolygon(value);
    }
    catch {
        return storedPolygon(value);
    }
}
function nextCursor(docs: DocumentSnapshot[]): Cursor | null { const last = docs.at(-1); return last ? { lat: last.data()!.lat, id: last.id } : null; }
function progress(id: string, op: Operation) { return { success: true, id, operationId: op.id, changed: op.changed, skipped: op.skipped, scanned: op.scanned, done: op.done }; }
/** Paged preview and resumable assignment. Every batch rechecks role, team,
 * ownership, current lead status, and job cursor inside its transaction. */
export async function territoryV2(db: Firestore, actor: TerritoryMember, body: Record<string, any>) {
    const action = body.action;
    if (action === 'preview-v2') {
        const polygon = strictPolygon(body.polygon);
        if (!validTerritoryId(body.userId))
            fail('Choose a rep.');
        const target = person(await db.collection('users').doc(body.userId).get());
        if (!inManagerTeam(actor, target) || !mayReceiveTerritory(target))
            fail('Choose an active rep on your team.', 403);
        const result = await scan(db, polygon, cursor(body.cursor)).get();
        const candidates = result.docs.filter(d => insideTerritory(d.data().lat, d.data().lng, polygon)).map(d => ({ id: d.id, lat: d.data().lat, lng: d.data().lng, version: revision(d), eligible: assignableTerritoryLead(d.data(), target.id) }));
        const eligible = candidates.filter(d => d.eligible).length;
        return { candidates, eligible, skipped: candidates.length - eligible, truncated: false, scanned: result.size, nextCursor: result.size === TERRITORY_PAGE_SIZE ? nextCursor(result.docs) : null };
    }
    if (!validTerritoryId(body.id || body.requestId))
        fail('Choose a territory.');
    const id = String(body.id || body.requestId), ref = db.collection('territories').doc(id);
    if (action === 'begin-assignment') {
        if (!/^[\da-f-]{36}$/i.test(body.requestId) || !['create', 'transfer'].includes(body.kind))
            fail('Invalid assignment request.');
        if (!validTerritoryId(body.userId))
            fail('Choose a rep.');
        const fingerprint = createHash('sha256').update(JSON.stringify(body)).digest('hex');
        return db.runTransaction(async (tx) => {
            const freshActor = person(await tx.get(db.collection('users').doc(actor.id)));
            if (!mayManageTerritories(freshActor))
                fail('Your territory permissions changed.', 403);
            const existing = await tx.get(ref), data = existing.data();
            const target = person(await tx.get(db.collection('users').doc(body.userId)));
            if (!mayReceiveTerritory(target) || !inManagerTeam(freshActor, target))
                fail('Choose an active rep on your team.', 403);
            if (data && data.assignment?.id === body.requestId) {
                if (data.assignment.actorId !== actor.id || data.assignmentHash !== fingerprint)
                    fail('This request was already used for another assignment.', 409);
                return progress(id, data.assignment);
            }
            if (body.kind === 'create' && existing.exists)
                fail('This territory already exists. Refresh your list.', 409);
            if (body.kind === 'transfer' && (!existing.exists || data?.archived || revision(existing) !== body.version))
                fail('This territory changed. Refresh before transferring.', 409);
            if (data?.assignment && !data.assignment.done)
                fail('Resume the unfinished assignment first.', 409);
            if (existing.exists) {
                const owner = person(await tx.get(db.collection('users').doc(data!.userId)));
                if (!inManagerTeam(freshActor, owner))
                    fail('This territory belongs to another team.', 403);
            }
            const polygon = body.kind === 'create' ? strictPolygon(body.polygon) : storedPolygon(data?.polygon);
            const name = body.kind === 'create' ? String(body.name || '').trim() : data?.name;
            if (body.kind === 'create' && (!name || name.length > 60))
                fail('Use a territory name of 1–60 characters.');
            if (body.kind === 'create') {
                const areas = await tx.get(db.collection('territories'));
                if (areas.docs.some(d => !d.data().archived && Array.isArray(d.data().polygon) && polygonsOverlap(polygon, d.data().polygon)))
                    fail('This boundary overlaps a saved territory. Adjust the boundary before assigning.', 409);
            }
            const operation: Operation = { id: body.requestId, kind: body.kind, actorId: actor.id, targetId: target.id, fromId: body.kind === 'transfer' ? data!.userId : '', cursor: null, changed: 0, skipped: 0, scanned: 0, done: false };
            const metadata = { assignment: operation, assignmentHash: fingerprint, updatedAt: new Date().toISOString(), updatedBy: actor.id };
            if (body.kind === 'create')
                tx.create(ref, { ...metadata, name, polygon, userId: target.id, userName: target.name, userColor: target.color, leadIds: [], leadCount: 0, createdAt: new Date().toISOString(), createdBy: actor.id, ...assignmentStamp(undefined, target.id, actor.id) });
            else
                tx.update(ref, metadata);
            return progress(id, operation);
        });
    }
    if (action === 'undo-assignment')
        return undoAssignment(db, actor, body);
    if (action === 'restore')
        return restoreTerritory(db, actor, body);
    if (action !== 'continue-assignment')
        fail('Unknown territory action.');
    const initial = await ref.get(), starting = initial.data(), op = starting?.assignment as Operation | undefined;
    if (!op || op.id !== body.operationId)
        fail('This assignment is no longer available. Refresh your list.', 409);
    // Scope check precedes the range query as well as each write transaction.
    const [ownerDoc, targetDoc] = await Promise.all([db.collection('users').doc(starting!.userId).get(), db.collection('users').doc(op.targetId).get()]);
    if (!inManagerTeam(actor, person(ownerDoc)) || !inManagerTeam(actor, person(targetDoc)))
        fail('This territory belongs to another team.', 403);
    if (op.done)
        return progress(id, op);
    const polygon = op.kind === 'create' ? strictOrStored(starting!.polygon) : storedPolygon(starting!.polygon);
    const page = await scan(db, polygon, op.cursor).get();
    return db.runTransaction(async (tx) => {
        const freshActor = person(await tx.get(db.collection('users').doc(actor.id)));
        const fresh = await tx.get(ref), data = fresh.data(), current = data?.assignment as Operation | undefined;
        if (!mayManageTerritories(freshActor))
            fail('Your territory permissions changed.', 403);
        if (!current || current.id !== op.id || data?.archived)
            fail('The territory changed. Refresh before continuing.', 409);
        const owner = person(await tx.get(db.collection('users').doc(data!.userId)));
        const target = person(await tx.get(db.collection('users').doc(current.targetId)));
        if (!inManagerTeam(freshActor, owner) || !inManagerTeam(freshActor, target) || !mayReceiveTerritory(target))
            fail('The assignment permissions changed. Ask your manager to review it.', 403);
        if (current.done || JSON.stringify(current.cursor) !== JSON.stringify(op.cursor))
            return progress(id, current);
        const docs = page.docs.length ? await tx.getAll(...page.docs.map(d => d.ref)) : [];
        let changed = 0, skipped = 0;
        for (const doc of docs) {
            const lead = doc.data();
            if (!lead || !insideTerritory(lead.lat, lead.lng, polygon))
                continue;
            // A transfer moves every still-unworked pin the old rep holds inside the boundary, whether or not it carries
            // this territory's id: web bulk assign, CSV upload and pin drops never stamped one. assignableTerritoryLead
            // below still excludes claimed, worked, Go Back, customer and manually assigned pins.
            const belongs = current.kind === 'create' || lead.assignedTo === current.fromId;
            if (!belongs || !assignableTerritoryLead(lead, target.id, current.kind === 'transfer' ? current.fromId : undefined)) {
                skipped++;
                continue;
            }
            tx.update(doc.ref, { assignedTo: target.id, assignedAt: new Date().toISOString(), autoAssigned: false, ...(lead.status === 'unclaimed' ? { status: 'assigned' } : {}), ...(lead.assignedTo ? { lastAssignedTo: lead.assignedTo } : {}), territoryAssignedBy: actor.id, territoryId: id, priorAssignedTo: lead.assignedTo ?? null, priorStatus: lead.status ?? null });
            changed++;
        }
        const next: Operation = { ...current, cursor: nextCursor(page.docs) || current.cursor, changed: current.changed + changed, skipped: current.skipped + skipped, scanned: current.scanned + page.size, done: page.size < TERRITORY_PAGE_SIZE };
        const metadata = { assignment: next, updatedAt: new Date().toISOString(), updatedBy: actor.id };
        tx.update(ref, next.done ? { ...metadata, userId: target.id, userName: target.name, userColor: target.color, leadIds: [], leadCount: next.changed, lastChangedCount: next.changed, ...(next.kind === 'transfer' && data!.userId !== target.id ? assignmentStamp(data!.assignmentHistory, target.id, actor.id) : {}) } : metadata);
        return progress(id, next);
    });
}

/** Pages one undo call may run (200 pins each). The client repeats the same request until done. */
const UNDO_PAGES_PER_CALL = 10;
type UndoOperation = { id: string; of: string; kind: 'create' | 'transfer'; fromId: string; targetId: string; actorId: string; cursor: Cursor | null; changed: number; scanned: number; done: boolean };
const undoProgress = (id: string, u: UndoOperation, extra: Record<string, unknown> = {}) => ({ success: true, id, operationId: u.id, changed: u.changed, scanned: u.scanned, done: u.done, ...extra });

/** Undo the last finished create or transfer of a territory: put every still-unworked pin back where it was
 * (using the prior owner and status recorded when it moved), then remove (create) or hand back (transfer) the boundary.
 * Idempotent per requestId, version-checked on the first call, and resumable. */
async function undoAssignment(db: Firestore, actor: TerritoryMember, body: Record<string, any>) {
    if (!/^[\da-f-]{36}$/i.test(String(body.requestId)))
        fail('Invalid undo request.');
    const id = String(body.id), ref = db.collection('territories').doc(id), archivedRef = db.collection('archived_territories').doc(id);
    const begun = await db.runTransaction(async (tx) => {
        const freshActor = person(await tx.get(db.collection('users').doc(actor.id)));
        if (!mayManageTerritories(freshActor))
            fail('Your territory permissions changed.', 403);
        const snap = await tx.get(ref);
        if (!snap.exists) {
            const archived = (await tx.get(archivedRef)).data();
            if (archived?.undo && archived.undo.id === body.requestId && archived.undo.done)
                return { replay: undoProgress(id, archived.undo, { replayed: true }) };
            return fail('This territory is no longer available. Refresh your list.', 409);
        }
        const data = snap.data()!;
        if (data.archived)
            fail('This territory is no longer available. Refresh your list.', 409);
        const owner = person(await tx.get(db.collection('users').doc(data.userId)));
        if (!inManagerTeam(freshActor, owner))
            fail('This territory belongs to another team.', 403);
        if (data.undo?.id === body.requestId)
            return { replay: data.undo.done ? undoProgress(id, data.undo, { replayed: true }) : null };
        if (!data.assignment || !data.assignment.done)
            fail('Finish the unfinished assignment before undoing it.', 409);
        if (data.undo?.done && data.undo.of === data.assignment.id)
            fail('This assignment was already undone.', 409);
        if (revision(snap) !== body.version)
            fail('This territory changed. Refresh before undoing.', 409);
        if (data.assignment.fromId && !inManagerTeam(freshActor, person(await tx.get(db.collection('users').doc(data.assignment.fromId)))))
            fail('This territory belongs to another team.', 403);
        const undo: UndoOperation = { id: body.requestId, of: data.assignment.id, kind: data.assignment.kind, fromId: data.assignment.fromId || '', targetId: data.userId, actorId: actor.id, cursor: null, changed: 0, scanned: 0, done: false };
        tx.update(ref, { undo, updatedAt: new Date().toISOString(), updatedBy: actor.id });
        return { replay: null };
    });
    if (begun.replay)
        return begun.replay;
    for (let page = 0; page < UNDO_PAGES_PER_CALL; page++) {
        const initial = (await ref.get()).data();
        const op = initial?.undo as UndoOperation | undefined;
        if (!op || op.id !== body.requestId)
            fail('The territory changed. Refresh before continuing.', 409);
        if (op.done)
            return undoProgress(id, op);
        const polygon = storedPolygon(initial!.polygon);
        const result = await scan(db, polygon, op.cursor).get();
        const outcome = await db.runTransaction(async (tx) => {
            const freshActor = person(await tx.get(db.collection('users').doc(actor.id)));
            const fresh = await tx.get(ref), data = fresh.data(), current = data?.undo as UndoOperation | undefined;
            if (!mayManageTerritories(freshActor))
                fail('Your territory permissions changed.', 403);
            if (!current || current.id !== op.id || data?.archived)
                fail('The territory changed. Refresh before continuing.', 409);
            if (current.done || JSON.stringify(current.cursor) !== JSON.stringify(op.cursor))
                return current;
            const docs = result.docs.length ? await tx.getAll(...result.docs.map(d => d.ref)) : [];
            // Every read happens before the first write.
            const back = current.kind === 'transfer' ? person(await tx.get(db.collection('users').doc(current.fromId))) : null;
            const now = new Date().toISOString();
            let changed = 0;
            for (const doc of docs) {
                const lead = doc.data();
                if (!lead || lead.territoryId !== id || lead.assignedTo !== current.targetId || !insideTerritory(lead.lat, lead.lng, polygon) || !assignableTerritoryLead(lead, current.targetId))
                    continue;
                if (current.kind === 'transfer')
                    tx.update(doc.ref, { assignedTo: current.fromId, assignedAt: now, lastAssignedTo: current.targetId, territoryAssignedBy: actor.id, priorAssignedTo: FieldValue.delete(), priorStatus: FieldValue.delete() });
                else {
                    const prior = lead.priorAssignedTo ?? null;
                    tx.update(doc.ref, { assignedTo: prior ?? FieldValue.delete(), assignedAt: prior ? now : FieldValue.delete(), status: lead.priorStatus ?? (lead.status === 'assigned' ? 'unclaimed' : lead.status), territoryId: FieldValue.delete(), territoryAssignedBy: FieldValue.delete(), priorAssignedTo: FieldValue.delete(), priorStatus: FieldValue.delete(), autoAssigned: FieldValue.delete() });
                }
                changed++;
            }
            const next: UndoOperation = { ...current, cursor: nextCursor(result.docs) || current.cursor, changed: current.changed + changed, scanned: current.scanned + result.size, done: result.size < TERRITORY_PAGE_SIZE };
            if (!next.done) {
                tx.update(ref, { undo: next, updatedAt: now, updatedBy: actor.id });
                return next;
            }
            if (next.kind === 'create') {
                tx.set(archivedRef, { ...data, undo: next, archived: true, undone: true, updatedAt: now, updatedBy: actor.id });
                tx.delete(ref);
            }
            else {
                tx.update(ref, { undo: next, userId: back!.id, userName: back!.name, userColor: back!.color, leadCount: Math.max(0, (data!.leadCount || 0)), updatedAt: now, updatedBy: actor.id, ...assignmentStamp(data!.assignmentHistory, back!.id, actor.id) });
            }
            return next;
        });
        if (outcome.done)
            return undoProgress(id, outcome);
    }
    return undoProgress(id, ((await ref.get()).data()?.undo || { id: body.requestId, of: '', kind: 'create', fromId: '', targetId: '', actorId: actor.id, cursor: null, changed: 0, scanned: 0, done: false }) as UndoOperation);
}

/** Bring an archived (deleted or undone) territory back. If it was undone, its pins are re-assigned through the normal
 * paged path (`done:false` + operationId; continue-assignment finishes it). Overlaps are refused like a new create. */
async function restoreTerritory(db: Firestore, actor: TerritoryMember, body: Record<string, any>) {
    if (!/^[\da-f-]{36}$/i.test(String(body.requestId)))
        fail('Invalid restore request.');
    const id = String(body.id), ref = db.collection('territories').doc(id), archivedRef = db.collection('archived_territories').doc(id);
    return db.runTransaction(async (tx) => {
        const freshActor = person(await tx.get(db.collection('users').doc(actor.id)));
        if (!mayManageTerritories(freshActor))
            fail('Your territory permissions changed.', 403);
        const archivedSnap = await tx.get(archivedRef), live = await tx.get(ref);
        if (!archivedSnap.exists) {
            if (live.exists && live.data()?.restore?.id === body.requestId)
                return live.data()!.assignment && !live.data()!.assignment.done ? progress(id, live.data()!.assignment) : { success: true, id, operationId: body.requestId, changed: 0, skipped: 0, scanned: 0, done: true, replayed: true };
            return fail('There is nothing to restore for this territory.', 409);
        }
        if (live.exists)
            fail('This territory already exists. Refresh your list.', 409);
        if (revision(archivedSnap) !== body.version)
            fail('This territory changed. Refresh before restoring.', 409);
        const data = archivedSnap.data()!;
        const owner = person(await tx.get(db.collection('users').doc(data.userId)));
        if (!inManagerTeam(freshActor, owner))
            fail('This territory belongs to another team.', 403);
        if (!mayReceiveTerritory(owner))
            fail('Choose an active rep on your team.', 403);
        const polygon = storedPolygon(data.polygon);
        const areas = await tx.get(db.collection('territories'));
        if (areas.docs.some(d => !d.data().archived && Array.isArray(d.data().polygon) && polygonsOverlap(polygon, d.data().polygon)))
            fail('This boundary overlaps a saved territory. Adjust the boundary before assigning.', 409);
        const reassign = data.undone === true;
        const now = new Date().toISOString();
        const operation: Operation | null = reassign ? { id: body.requestId, kind: 'create', actorId: actor.id, targetId: owner.id, fromId: '', cursor: null, changed: 0, skipped: 0, scanned: 0, done: false } : null;
        const { archived: _a, undone: _u, undo: _undo, lastOperation: _l, lastOperationBy: _lb, lastOperationHash: _lh, ...kept } = data;
        void _a; void _u; void _undo; void _l; void _lb; void _lh;
        tx.create(ref, { ...kept, userId: owner.id, userName: owner.name, userColor: owner.color, polygon, restore: { id: body.requestId, by: actor.id, at: now }, ...(operation ? { assignment: operation, assignmentHash: `restore:${body.requestId}` } : {}), updatedAt: now, updatedBy: actor.id });
        tx.delete(archivedRef);
        return operation ? progress(id, operation) : { success: true, id, operationId: body.requestId, changed: 0, skipped: 0, scanned: 0, done: true };
    });
}
