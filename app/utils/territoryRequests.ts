// Shared by the rules tests, the admin API and the apps. Pure: no Firebase imports.
import type { TerritoryPoint } from '@/app/types/territory';
import { validateNewTerritoryPolygon } from './territoryManager';

export const TERRITORY_REQUESTS = 'territoryRequests';
export const MAX_REQUEST_NAME = 60;
export const MAX_REQUEST_NOTE = 200;
export const MAX_DENY_REASON = 200;
/** Widest a requested area may be, in degrees of latitude or longitude (about 39 km). */
export const MAX_REQUEST_SPAN_DEG = 0.35;
export const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Admin list and badge reads never return more than this many requests. */
export const MAX_REQUEST_LIST = 50;
/** A requester listing their own requests (GET ?mine=1). */
export const MAX_MINE_REQUESTS = 20;
export const MAX_PENDING_COUNT = 100;
/** Open requests (pending, or being approved) one user may have at a time. Enforced by POST /api/territory-requests. */
export const MAX_PENDING_PER_USER = 3;
export const PENDING_CAP_MESSAGE = 'You have 3 pending territory requests. Wait for an admin to review them before sending another.';

/** `approving` exists only while an admin approval is running on the server. */
export type TerritoryRequestStatus = 'pending' | 'approving' | 'approved' | 'denied';
export type RequesterStatus = 'pending' | 'approved' | 'denied';

export function requesterStatus(status: unknown): RequesterStatus {
  if (status === 'approved' || status === 'denied') return status;
  return 'pending';
}

/** The territory rules plus a size cap. Throws a message the rep can read. */
export function validateRequestPolygon(value: unknown): TerritoryPoint[] {
  const polygon = validateNewTerritoryPolygon(value);
  const lats = polygon.map((p) => p.lat);
  const lngs = polygon.map((p) => p.lng);
  const latSpan = Math.max(...lats) - Math.min(...lats);
  const lngSpan = Math.max(...lngs) - Math.min(...lngs);
  if (latSpan > MAX_REQUEST_SPAN_DEG || lngSpan > MAX_REQUEST_SPAN_DEG) {
    throw new Error('That area is too large. Draw a smaller neighborhood.');
  }
  return polygon;
}

export function cleanRequestText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** The document a requester writes. Timestamps come from the server clock (the rules check request.time). */
export function buildRequestFields(input: { requesterUid: string; requesterName: string; name: string; note?: string; polygon: unknown }) {
  const polygon = validateRequestPolygon(input.polygon).map((p) => ({ lat: p.lat, lng: p.lng }));
  const name = cleanRequestText(input.name, MAX_REQUEST_NAME);
  if (!name) throw new Error('Give this area a name.');
  const note = cleanRequestText(input.note, MAX_REQUEST_NOTE);
  return {
    requesterUid: input.requesterUid,
    requesterName: cleanRequestText(input.requesterName, 80) || 'Rep',
    name,
    ...(note ? { note } : {}),
    polygon,
    status: 'pending' as const,
  };
}
