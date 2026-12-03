/** Account-scoped recent assignees. Ids only — names are read from the live member list. */

export const RECENT_REPS_PREFIX = "raydar.territory.recentReps.v1.";
export const MAX_RECENT_REPS = 6;
const MAX_JSON_BYTES = 1024;
const ID_RE = /^[\w-]{1,128}$/;

export type RecentStorage = Pick<Storage, "getItem" | "setItem"> | null | undefined;

export function recentRepsKey(uid: string) {
  return `${RECENT_REPS_PREFIX}${uid}`;
}

function validId(id: unknown): id is string {
  return typeof id === "string" && ID_RE.test(id);
}

export function readRecents(storage: RecentStorage, uid: string): string[] {
  if (!storage || !uid) return [];
  try {
    const raw = storage.getItem(recentRepsKey(uid));
    if (!raw || raw.length >= MAX_JSON_BYTES) return [];
    const parsed = JSON.parse(raw) as { v?: unknown; ids?: unknown };
    if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.ids)) return [];
    const ids: string[] = [];
    for (const id of parsed.ids) {
      if (!validId(id) || ids.includes(id)) continue;
      ids.push(id);
      if (ids.length >= MAX_RECENT_REPS) break;
    }
    return ids;
  } catch {
    return [];
  }
}

/** Newest first, deduped, capped. A storage throw or an invalid id never throws. */
export function pushRecent(
  storage: RecentStorage,
  uid: string,
  id: string,
  recipients?: { id: string }[],
): string[] {
  try {
    if (!storage || !uid || !validId(id)) return readRecents(storage, uid);
    const next = [id, ...readRecents(storage, uid).filter((item) => item !== id)];
    const ids = recipients ? visibleRecents(next, recipients) : next.slice(0, MAX_RECENT_REPS);
    const json = JSON.stringify({ v: 1, ids });
    if (json.length >= MAX_JSON_BYTES) return readRecents(storage, uid);
    storage.setItem(recentRepsKey(uid), json);
    return ids;
  } catch {
    return [];
  }
}

export function dropRecent(storage: RecentStorage, uid: string, id: string): void {
  try {
    if (!storage || !uid) return;
    const ids = readRecents(storage, uid).filter((item) => item !== id);
    storage.setItem(recentRepsKey(uid), JSON.stringify({ v: 1, ids }));
  } catch {
    // Recents are a suggestion. A failed write must not fail the undo.
  }
}

export function visibleRecents(ids: string[], recipients: { id: string }[]): string[] {
  const allowed = new Set(recipients.map((recipient) => recipient.id));
  const out: string[] = [];
  for (const id of ids) {
    if (!allowed.has(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= MAX_RECENT_REPS) break;
  }
  return out;
}

/** Remember a rep only after the server accepted the assignment. */
export function shouldRememberRep(outcome: "accepted" | "failed" | "timeout"): boolean {
  return outcome === "accepted";
}
