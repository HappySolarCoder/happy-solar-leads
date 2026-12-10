import { NextRequest, NextResponse } from 'next/server';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { isTestAccount } from './discordNotification';
import { HttpError, isAuthError, requireApprovedUser } from './requireApprovedUser';

/**
 * GET /api/territory-outlines
 *
 * Read-only map overlay for Request Territory on Raydar mobile. Any approved
 * signed-in rep may load every active territory outline (display name + color +
 * polygon only) so they can avoid drawing over an existing area.
 *
 * One bounded Admin SDK read of `territories` (hard limit 500, no listeners).
 * Soft-deleted areas (`archived: true`) are dropped. Display name and color
 * come from the territory doc, overlaid from a bounded users getAll keyed only
 * on those territories' userIds (name / displayName / color only).
 *
 * App Review / TEST accounts get an empty list, same policy as /api/team-areas.
 */

export const TERRITORY_OUTLINE_LIMIT = 500;
export const TERRITORY_OUTLINE_CACHE = 'private, max-age=300';
export const TERRITORY_OUTLINE_ORIGINS = ['capacitor://localhost', 'https://localhost'] as const;
export const TERRITORY_OUTLINE_FIELDS = ['userId', 'userName', 'userColor', 'polygon', 'archived'] as const;
const DEFAULT_COLOR = '#FF5F5A';

export type TerritoryOutline = {
  id: string;
  userName: string;
  userColor: string;
  polygon: Array<{ lat: number; lng: number }>;
};

export type TerritoryOutlinesDeps = {
  adminAuth: () => Auth;
  adminDb: () => Firestore;
};

function isReviewTestAccount(uid: string, user: Record<string, unknown>): boolean {
  return (
    user.isTestAccount === true ||
    user.testData === true ||
    String(user.team || '').toUpperCase() === 'TEST' ||
    isTestAccount(uid, user)
  );
}

export function corsHeaders(origin: string | null | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    'Cache-Control': TERRITORY_OUTLINE_CACHE,
    Vary: 'Origin',
  };
  if (origin && (TERRITORY_OUTLINE_ORIGINS as readonly string[]).includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    headers['Access-Control-Max-Age'] = '300';
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}

function asName(value: unknown, fallback: string): string {
  const name = typeof value === 'string' ? value.trim() : '';
  return name || fallback;
}

function asColor(value: unknown, fallback: string): string {
  const color = typeof value === 'string' ? value.trim() : '';
  return color || fallback;
}

function asPolygon(raw: unknown): Array<{ lat: number; lng: number }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((point) => {
      const row = point && typeof point === 'object' ? (point as Record<string, unknown>) : {};
      return { lat: Number(row.lat), lng: Number(row.lng) };
    })
    .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng));
}

export function createTerritoryOutlinesHandlers(deps: TerritoryOutlinesDeps) {
  const approvedUser = (authorization: string | null) =>
    requireApprovedUser(authorization, {
      verifyIdToken: (token, checkRevoked) => deps.adminAuth().verifyIdToken(token, checkRevoked),
      getUser: async (uid) => {
        const doc = await deps.adminDb().collection('users').doc(uid).get();
        return { exists: doc.exists, data: doc.data() };
      },
    });

  async function GET(request: NextRequest) {
    const headers = corsHeaders(request.headers.get('origin'));
    try {
      const { uid, user } = await approvedUser(request.headers.get('authorization'));
      if (isReviewTestAccount(uid, user)) {
        return NextResponse.json({ outlines: [] as TerritoryOutline[] }, { headers });
      }

      const db = deps.adminDb();
      const snap = await db
        .collection('territories')
        .select(...TERRITORY_OUTLINE_FIELDS)
        .limit(TERRITORY_OUTLINE_LIMIT)
        .get();
      if (snap.size >= TERRITORY_OUTLINE_LIMIT) {
        console.log('[territory-outlines] territories truncated');
      }

      const rows = snap.docs
        .map((doc) => {
          const data = (doc.data() || {}) as Record<string, unknown>;
          return {
            id: doc.id,
            userId: typeof data.userId === 'string' ? data.userId : '',
            userName: asName(data.userName, 'Unknown'),
            userColor: asColor(data.userColor, DEFAULT_COLOR),
            archived: data.archived === true,
            polygon: asPolygon(data.polygon),
          };
        })
        .filter((row) => !row.archived && row.polygon.length >= 3);

      const ownerIds = [...new Set(rows.map((row) => row.userId).filter(Boolean))];
      let directory = new Map<string, { name: string; color: string }>();
      if (ownerIds.length > 0 && typeof db.getAll === 'function') {
        const refs = ownerIds.map((id) => db.collection('users').doc(id));
        const owners = await db.getAll(...refs);
        directory = new Map(
          owners
            .filter((owner) => owner.exists)
            .map((owner) => {
              const data = (owner.data() || {}) as Record<string, unknown>;
              return [
                owner.id,
                {
                  name: asName(data.name, asName(data.displayName, '')),
                  color: asColor(data.color, ''),
                },
              ] as const;
            }),
        );
      }

      const outlines: TerritoryOutline[] = rows.map((row) => {
        const owner = directory.get(row.userId);
        return {
          id: row.id,
          userName: owner?.name || row.userName,
          userColor: owner?.color || row.userColor,
          polygon: row.polygon,
        };
      });

      return NextResponse.json({ outlines }, { headers });
    } catch (error: unknown) {
      if (error instanceof HttpError) {
        return NextResponse.json({ error: error.message }, { status: error.status, headers });
      }
      if (isAuthError(error)) {
        return NextResponse.json({ error: 'Sign in again.' }, { status: 401, headers });
      }
      console.error('[territory-outlines] GET error:', error);
      return NextResponse.json({ error: 'Internal error' }, { status: 500, headers });
    }
  }

  async function OPTIONS(request: NextRequest) {
    return new NextResponse(null, { status: 204, headers: corsHeaders(request.headers.get('origin')) });
  }

  return { GET, OPTIONS };
}
