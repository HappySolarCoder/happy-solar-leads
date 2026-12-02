import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/app/utils/firebase-admin';
import { membersFromTerritories } from '@/app/utils/teamAreas';
import { requireApprovedRequestUser } from '@/app/utils/server/requireApprovedUser';
import type { Territory } from '@/app/types/territory';

export const TEAM_AREA_TERRITORY_LIMIT = 200;

export function withTerritoryTruncation<T extends Record<string, unknown>>(
  body: T,
  count: number,
): T & { truncated?: true } {
  if (count >= TEAM_AREA_TERRITORY_LIMIT) return { ...body, truncated: true };
  return body;
}

function serializeTerritory(id: string, data: Record<string, unknown>): Territory {
  const polygonRaw = Array.isArray(data.polygon) ? data.polygon : [];
  const polygon = polygonRaw
    .map((point: any) => ({
      lat: Number(point?.lat),
      lng: Number(point?.lng),
    }))
    .filter((point: { lat: number; lng: number }) =>
      Number.isFinite(point.lat) && Number.isFinite(point.lng)
    );

  return {
    id,
    userId: String(data.userId || ''),
    userName: String(data.userName || 'Unknown'),
    userColor: String(data.userColor || '#FF5F5A'),
    polygon,
    leadIds: Array.isArray(data.leadIds) ? data.leadIds : [],
    createdAt: data.createdAt ? new Date(String(data.createdAt)) : new Date(0),
    createdBy: String(data.createdBy || ''),
  };
}

/** Same notion as firestore.rules isTest(): the App Review demo account must never see real territories. */
function isTestAccount(user: Record<string, unknown>): boolean {
  return user.isTestAccount === true || user.testData === true || String(user.team || '').toUpperCase() === 'TEST';
}

const TEAM_QUERY_CHUNK = 30;
const TEAM_QUERY_MAX_CHUNKS = 5;

export async function GET(request: NextRequest) {
  try {
    const { uid, role, user } = await requireApprovedRequestUser(request);
    // A-09: every caller gets the summary projection (no leadIds, no live locations). `?summary=1` is accepted and ignored.
    if (isTestAccount(user as Record<string, unknown>)) {
      return NextResponse.json({ territories: [], members: [] });
    }
    const db = adminDb();
    const everyone = role === 'admin';
    const team = typeof user.team === 'string' ? user.team.trim() : '';
    const fields = ['userId', 'userName', 'userColor', 'polygon', 'archived', 'createdAt', 'createdBy', 'leadCount'];

    // Who this caller may see: admin = all; manager = own team (self only without a team); everyone else = self.
    let scopeIds: string[] | null = null;
    let userDocs: { id: string; data: Record<string, unknown> }[];
    if (everyone) {
      userDocs = (await db.collection('users').select('name', 'color').get()).docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }));
    } else if (role === 'manager' && team) {
      userDocs = (await db.collection('users').where('team', '==', team).select('name', 'color').get()).docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }));
      if (!userDocs.some((u) => u.id === uid)) userDocs.push({ id: uid, data: user as Record<string, unknown> });
      scopeIds = userDocs.map((u) => u.id);
    } else {
      userDocs = [{ id: uid, data: user as Record<string, unknown> }];
      scopeIds = [uid];
    }

    let territoryDocs: { id: string; data: Record<string, unknown> }[] = [];
    let capped = false;
    if (scopeIds === null) {
      const snap = await db.collection('territories').select(...fields).limit(TEAM_AREA_TERRITORY_LIMIT).get();
      territoryDocs = snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }));
      capped = snap.size >= TEAM_AREA_TERRITORY_LIMIT;
    } else {
      const chunks: string[][] = [];
      for (let i = 0; i < scopeIds.length; i += TEAM_QUERY_CHUNK) chunks.push(scopeIds.slice(i, i + TEAM_QUERY_CHUNK));
      if (chunks.length > TEAM_QUERY_MAX_CHUNKS) capped = true;
      const snaps = await Promise.all(chunks.slice(0, TEAM_QUERY_MAX_CHUNKS).map((ids) =>
        db.collection('territories').where('userId', 'in', ids).select(...fields).limit(TEAM_AREA_TERRITORY_LIMIT).get()));
      for (const snap of snaps) {
        if (snap.size >= TEAM_AREA_TERRITORY_LIMIT) capped = true;
        territoryDocs.push(...snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> })));
      }
      if (territoryDocs.length > TEAM_AREA_TERRITORY_LIMIT) { territoryDocs = territoryDocs.slice(0, TEAM_AREA_TERRITORY_LIMIT); capped = true; }
    }

    const users = userDocs.map(({ id, data }) => ({
      id,
      name: String(data.name || 'Unknown'),
      color: typeof data.color === 'string' ? data.color : undefined,
      // currentLocation is never returned: members are placed at their territory centroid.
    }));

    const territories = territoryDocs
      .filter((doc) => !doc.data.archived)
      .map((doc) => serializeTerritory(doc.id, { ...doc.data, leadIds: [] }))
      .filter((territory) => territory.polygon.length >= 3)
      .map((territory) => {
        const owner = users.find((u) => u.id === territory.userId);
        return { ...territory, userColor: owner?.color || territory.userColor, userName: owner?.name || territory.userName };
      });

    const members = membersFromTerritories(territories, users);
    if (capped) console.log('[team-areas] territories truncated');
    const body = { territories, members };
    return NextResponse.json(capped ? { ...body, truncated: true as const } : body);
  } catch (error: any) {
    const status = error?.status || (error?.code === 'auth/argument-error' ? 401 : 500);
    if (status === 500) {
      console.error('[team-areas] GET error:', error);
    }
    return NextResponse.json(
      { error: error?.message || 'Internal error' },
      { status }
    );
  }
}
