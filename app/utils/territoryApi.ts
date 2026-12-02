import type { Territory, TerritoryPoint } from '@/app/types/territory';
import { validateNewTerritoryPolygon } from './territoryManager';

// Web client for /api/territory-management. The browser no longer writes territories or lead ownership directly
// (Firestore rules deny managers and the server applies team scope, overlap, validation and eligibility).

const PATH = '/api/territory-management';
/** Longest a territory request may take before the screen shows an error and a retry. */
export const TERRITORY_API_TIMEOUT_MS = 25_000;
const PAGES_PER_CALL = 200;

export class TerritoryApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type TerritoryApiDeps = {
  token: () => Promise<string | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

async function call<T>(deps: TerritoryApiDeps, summary: boolean, body?: Record<string, unknown>): Promise<T> {
  const token = await deps.token();
  if (!token) throw new TerritoryApiError('Sign in again to manage territories.', 401, 'sign_in');
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(summary ? `${PATH}?summary=1` : PATH, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(deps.timeoutMs ?? TERRITORY_API_TIMEOUT_MS),
    });
  } catch (e) {
    const timedOut = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError';
    throw new TerritoryApiError(
      timedOut ? 'The server is taking too long. Nothing was lost; tap Try again.' : 'No connection. Check your internet and try again.',
      0,
      timedOut ? 'timeout' : 'offline',
    );
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new TerritoryApiError(result.error || `The territory service returned an error (${response.status}).`, response.status, result.code || '');
  return result as T;
}

type SummaryTerritory = Omit<Territory, 'createdAt'> & { name?: string; version: string; assignment?: { done: boolean } | null };

/** Managers and admins: the territories they may manage, newest data from the server. Throws instead of returning []. */
export async function loadManagedTerritories(deps: TerritoryApiDeps): Promise<Territory[]> {
  const result = await call<{ territories: SummaryTerritory[] }>(deps, true);
  return result.territories.map((t) => ({ ...t, leadIds: t.leadIds || [], createdAt: new Date(0) }));
}

function perpendicular(p: TerritoryPoint, a: TerritoryPoint, b: TerritoryPoint) {
  const dx = b.lng - a.lng, dy = b.lat - a.lat;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.lng - a.lng, p.lat - a.lat);
  return Math.abs(dy * (p.lng - a.lng) - dx * (p.lat - a.lat)) / len;
}
function douglasPeucker(points: TerritoryPoint[], tolerance: number): TerritoryPoint[] {
  if (points.length < 3) return points;
  let index = 0, max = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicular(points[i], points[0], points[points.length - 1]);
    if (d > max) { max = d; index = i; }
  }
  if (max <= tolerance) return [points[0], points[points.length - 1]];
  return [...douglasPeucker(points.slice(0, index + 1), tolerance).slice(0, -1), ...douglasPeucker(points.slice(index), tolerance)];
}

/** Tell the user when smoothing moved the boundary by at least this far (meters). A house lot is ~20 m wide, so below
 * this a pin near the edge rarely changes sides; at or above it the saved shape is visibly not what they traced. */
export const BOUNDARY_MOVED_NOTICE_METERS = 25;

const M_PER_DEG_LAT = 111320;
/** Largest distance (meters) from any traced point to the saved outline (edges, not just corners). */
export function maxBoundaryDeviationMeters(traced: TerritoryPoint[], saved: TerritoryPoint[]): number {
  if (saved.length < 3) return 0;
  const lat0 = saved.reduce((a, p) => a + p.lat, 0) / saved.length;
  const kx = M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);
  const xy = (p: TerritoryPoint) => ({ x: p.lng * kx, y: p.lat * M_PER_DEG_LAT });
  const S = saved.map(xy);
  let worst = 0;
  for (const t of traced) {
    const P = xy(t);
    let best = Infinity;
    for (let i = 0; i < S.length; i++) {
      const A = S[i], B = S[(i + 1) % S.length];
      const dx = B.x - A.x, dy = B.y - A.y;
      const len2 = dx * dx + dy * dy;
      const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
      best = Math.min(best, Math.hypot(P.x - (A.x + u * dx), P.y - (A.y + u * dy)));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

export type BoundaryResult = { boundary: TerritoryPoint[]; tracedCorners: number; savedCorners: number; movedMeters: number; notice: string | null };

export function boundaryMovedNotice(movedMeters: number, tracedCorners: number, savedCorners: number): string | null {
  if (savedCorners >= tracedCorners || movedMeters < BOUNDARY_MOVED_NOTICE_METERS) return null;
  const m = Math.round(movedMeters / 5) * 5;
  return `We smoothed your outline to fit (${tracedCorners} points down to ${savedCorners}). The saved edge is up to ${m} m (${Math.round(m * 3.28)} ft) from what you drew, so pins near the edge may have landed on the other side. Undo and redraw with fewer, straighter sides if that matters.`;
}

/** A freehand web trace has hundreds of samples. The server accepts at most 80 corners for a new boundary, so repeated
 * samples and the closing point are dropped and the ring is simplified until it fits, then validated like the server.
 * `boundaryForSaveDetailed` also reports how far smoothing moved the edge so the screen can say so. */
export function boundaryForSaveDetailed(raw: [number, number][] | TerritoryPoint[]): BoundaryResult {
  let ring: TerritoryPoint[] = raw.map((p) => (Array.isArray(p) ? { lat: p[0], lng: p[1] } : { lat: p.lat, lng: p.lng }));
  ring = ring.filter((p, i) => i === 0 || p.lat !== ring[i - 1].lat || p.lng !== ring[i - 1].lng);
  if (ring.length > 1 && ring[0].lat === ring.at(-1)!.lat && ring[0].lng === ring.at(-1)!.lng) ring.pop();
  let lastError: unknown = null;
  let tolerance = 0;
  for (let attempt = 0; attempt < 14; attempt++) {
    const closed = [...ring, ring[0]];
    const simple = tolerance === 0 ? ring : douglasPeucker(closed, tolerance).slice(0, -1);
    if (simple.length <= 80) {
      try {
        const boundary = validateNewTerritoryPolygon(simple);
        const movedMeters = tolerance === 0 ? 0 : maxBoundaryDeviationMeters(ring, boundary);
        return { boundary, tracedCorners: ring.length, savedCorners: boundary.length, movedMeters, notice: boundaryMovedNotice(movedMeters, ring.length, boundary.length) };
      } catch (e) {
        lastError = e;
        if (simple.length <= 80 && tolerance === 0 && ring.length <= 80) break;
      }
    }
    tolerance = tolerance === 0 ? 2e-6 : tolerance * 1.8;
  }
  throw new TerritoryApiError((lastError as Error)?.message || 'Draw a simpler boundary.', 400, 'validation');
}

export function boundaryForSave(raw: [number, number][] | TerritoryPoint[]): TerritoryPoint[] {
  return boundaryForSaveDetailed(raw).boundary;
}

export type CreateProgress = { changed: number; done: boolean };

/** Draw → assign through the same V2 path the phone app uses. Safe to repeat with the same requestId. */
export async function createTerritoryViaApi(
  deps: TerritoryApiDeps,
  input: { requestId?: string; userId: string; name: string; polygon: TerritoryPoint[] },
  onProgress?: (p: CreateProgress) => void,
): Promise<{ id: string; changed: number; skipped: number }> {
  if (!input.userId) throw new TerritoryApiError('Choose a rep first.', 400, 'rep_required');
  const requestId = input.requestId ?? crypto.randomUUID();
  type Progress = { id: string; operationId: string; changed: number; skipped: number; done: boolean };
  let progress = await call<Progress>(deps, false, { action: 'begin-assignment', kind: 'create', requestId, userId: input.userId, name: input.name, polygon: input.polygon });
  onProgress?.({ changed: progress.changed, done: progress.done });
  for (let page = 0; page < PAGES_PER_CALL && !progress.done; page++) {
    progress = await call<Progress>(deps, false, { action: 'continue-assignment', id: requestId, operationId: requestId });
    onProgress?.({ changed: progress.changed, done: progress.done });
  }
  if (!progress.done) throw new TerritoryApiError('Still assigning pins. Tap Try again to continue where it stopped.', 202, 'assignment_unfinished');
  return { id: requestId, changed: progress.changed, skipped: progress.skipped };
}

/** Delete = archive. Pins stay with their rep (same as the phone app); the boundary stops owning them. */
export async function archiveTerritoryViaApi(deps: TerritoryApiDeps, input: { id: string; version: string; requestId?: string }) {
  return call<{ id: string }>(deps, false, { action: 'archive', requestId: input.requestId ?? crypto.randomUUID(), id: input.id, version: input.version });
}
