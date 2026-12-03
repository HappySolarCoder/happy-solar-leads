import type { TerritoryPoint } from "@/app/types/territory";

/**
 * Other reps' territory outlines for the request map.
 *
 * A setter cannot read /territories for another user. firestore.rules allows
 * that read only when role == "admin" or resource.data.userId == uid.
 * GET /api/territory-management is manager/admin only (mayManageTerritories).
 * GET /api/team-areas?summary=1 returns only the caller's own areas for a setter.
 * This module does not query Firestore from the phone, and it does not relax rules.
 *
 * The bounded read that would unblock the live screen, for Boris:
 * GET /api/territory-outlines, any approved signed-in rep, Admin SDK, one
 * territories query, response { outlines: { id, userName, polygon }[] }.
 * userName is the rep display name only. Cache that response for the session.
 */
export type TerritoryOutline = {
  id: string;
  userName: string;
  userColor: string;
  polygon: TerritoryPoint[];
};

const session = new Map<string, TerritoryOutline[]>();

export function cacheOutlines(uid: string, outlines: TerritoryOutline[]) {
  session.set(uid, outlines);
}

export function cachedOutlines(uid: string): TerritoryOutline[] {
  return session.get(uid) || [];
}
