import type { TerritoryPoint } from "@/app/types/territory";
import { apiFetch as requestApi } from "@/app/utils/apiFetch";

type TokenSource = () => Promise<string | undefined>;

/**
 * Other reps' territory outlines for the request map.
 * GET /api/territory-outlines, once per signed-in session, through native apiFetch.
 * A setter still does not read the territories collection from the phone.
 * A miss (404, 401, 403, any other non-2xx, bad JSON, or the timeout) is an empty list.
 */
export const OUTLINES_PATH = "/api/territory-outlines";
export const OUTLINES_TIMEOUT_MS = 8000;
export const MAX_OUTLINES = 500;

function outlineTimeoutMs(): number {
  // A shorter read is compiled out of production. next start is production.
  if (process.env.NODE_ENV !== "production") {
    try {
      const extra = Number(globalThis.sessionStorage?.getItem("rt-outline-ms"));
      if (Number.isFinite(extra) && extra > 0) return extra;
    } catch { /* private mode */ }
  }
  return OUTLINES_TIMEOUT_MS;
}

export type TerritoryOutline = {
  id: string;
  userName: string;
  userColor: string;
  polygon: TerritoryPoint[];
};

const session = new Map<string, TerritoryOutline[]>();
const inflight = new Map<string, Promise<TerritoryOutline[]>>();

export function cacheOutlines(uid: string, outlines: TerritoryOutline[]) {
  session.set(uid, outlines.slice());
}

export function cachedOutlines(uid: string): TerritoryOutline[] {
  return (session.get(uid) || []).slice();
}

export function resetOutlineCache() {
  session.clear();
  inflight.clear();
}

function point(value: unknown): TerritoryPoint | null {
  if (!value || typeof value !== "object") return null;
  const lat = (value as { lat?: unknown }).lat;
  const lng = (value as { lng?: unknown }).lng;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

/** Keep well-formed outlines only. Drop a short or non-finite ring. Stop at 500. */
export function parseOutlines(body: unknown): TerritoryOutline[] {
  if (!body || typeof body !== "object" || !Array.isArray((body as { outlines?: unknown }).outlines)) return [];
  const outlines: TerritoryOutline[] = [];
  for (const entry of (body as { outlines: unknown[] }).outlines) {
    if (outlines.length >= MAX_OUTLINES) break;
    if (!entry || typeof entry !== "object") continue;
    const row = entry as { id?: unknown; userName?: unknown; userColor?: unknown; polygon?: unknown };
    if (typeof row.id !== "string" || !row.id || typeof row.userName !== "string" || !row.userName) continue;
    if (!Array.isArray(row.polygon)) continue;
    const polygon: TerritoryPoint[] = [];
    let sound = true;
    for (const raw of row.polygon) {
      const next = point(raw);
      if (!next) {
        sound = false;
        break;
      }
      polygon.push(next);
    }
    if (!sound || polygon.length < 3) continue;
    outlines.push({
      id: row.id,
      userName: row.userName,
      userColor: typeof row.userColor === "string" && row.userColor ? row.userColor : "#476E88",
      polygon,
    });
  }
  return outlines;
}

/** The caller's own areas are not "other reps". Match the territory id and the request id. */
export function ownAreaIds(records: { id: string; territoryId?: string | null }[]): string[] {
  const ids: string[] = [];
  for (const record of records) {
    if (record.id) ids.push(record.id);
    if (record.territoryId) ids.push(record.territoryId);
  }
  return ids;
}

export function outlinesForOthers(outlines: TerritoryOutline[], ownIds: Iterable<string>): TerritoryOutline[] {
  const own = new Set(ownIds);
  return outlines.filter((area) => !own.has(area.id));
}

function aborted(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { name?: string }).name === "AbortError";
}

async function readOnce(token: TokenSource, timeoutMs: number): Promise<TerritoryOutline[]> {
  let bearer: string | undefined;
  try {
    bearer = await token();
  } catch {
    return [];
  }
  if (!bearer) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await requestApi(OUTLINES_PATH, {
      method: "GET",
      headers: { Authorization: `Bearer ${bearer}` },
      signal: controller.signal,
    });
    if (!response.ok) return [];
    try {
      return parseOutlines(await response.json());
    } catch {
      return [];
    }
  } catch (error) {
    if (aborted(error) || controller.signal.aborted) return [];
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One read per uid for this session. A second call, including after a remount, reuses the cache.
 * A network failure is tried once more. Anything else, including the timeout, becomes an empty list.
 */
export async function loadSessionOutlines(uid: string, token: TokenSource, timeoutMs?: number): Promise<TerritoryOutline[]> {
  if (!uid) return [];
  const saved = session.get(uid);
  if (saved) return saved.slice();
  const pending = inflight.get(uid);
  if (pending) return pending;
  const flight = (async () => {
    let outlines: TerritoryOutline[] = [];
    try {
      outlines = await readOnce(token, timeoutMs ?? outlineTimeoutMs());
    } catch {
      try {
        outlines = await readOnce(token, timeoutMs ?? outlineTimeoutMs());
      } catch {
        outlines = [];
      }
    }
    cacheOutlines(uid, outlines);
    return outlines;
  })();
  inflight.set(uid, flight);
  try {
    return await flight;
  } finally {
    inflight.delete(uid);
  }
}
