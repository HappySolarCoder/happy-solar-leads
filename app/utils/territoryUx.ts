// Pure helpers for the web territory screen: recent reps, timing, roster ordering. No React, no DOM beyond a Storage-like.

export const RECENT_REPS_KEY = 'raydar.territory.recentReps';
export const MAX_RECENT_REPS = 5;
/** Undo stays on screen this long after a create, transfer or delete. */
export const UNDO_WINDOW_MS = 10_000;
/** A save that is still running after this long shows a Cancel button. */
export const SAVE_CANCEL_AFTER_MS = 8_000;
/** Summary polling while an assignment is unfinished: first wait, growth, ceiling. */
export const POLL_FIRST_MS = 5_000;
export const POLL_MAX_MS = 30_000;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
export type Rep = { id: string; name: string };

const browserStorage = (): StorageLike | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};

export function readRecentReps(storage: StorageLike | null = browserStorage()): string[] {
  try {
    const parsed = JSON.parse(storage?.getItem(RECENT_REPS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, MAX_RECENT_REPS) : [];
  } catch { return []; }
}

/** Most recent first, no duplicates, capped. Never throws (private mode, full storage). */
export function rememberRep(id: string, storage: StorageLike | null = browserStorage()): string[] {
  const next = [id, ...readRecentReps(storage).filter((x) => x !== id)].slice(0, MAX_RECENT_REPS);
  try { storage?.setItem(RECENT_REPS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  return next;
}

/** Recents that are still assignable reps, in recent order. A rep who left the roster simply drops out. */
export function recentReps(roster: Rep[], ids: string[], exclude?: string): Rep[] {
  const byId = new Map(roster.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is Rep => Boolean(r) && r!.id !== exclude);
}

/** Roster for the sheet: alphabetical, never the excluded rep (the current owner on a transfer). */
export function sheetRoster(roster: Rep[], exclude?: string): Rep[] {
  return roster.filter((r) => r.id !== exclude).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** 5 s, 8 s, 12.8 s, 20.5 s, then 30 s. */
export function pollDelayMs(attempt: number): number {
  return Math.min(POLL_MAX_MS, Math.round(POLL_FIRST_MS * 1.6 ** Math.max(0, attempt)));
}
