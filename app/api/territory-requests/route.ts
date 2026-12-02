import { NextRequest } from 'next/server';
import { adminAuth, adminDb } from '@/app/utils/firebase-admin';
import { createTerritoryRequestHandlers } from '@/app/utils/server/territoryRequests';
import { invalidateTerritoryCache } from '@/app/utils/server/fieldOwnership';
import { invalidateMobileTerritoryCache } from '@/app/utils/server/mobileOwnership';

export const runtime = 'nodejs';
const handlers = createTerritoryRequestHandlers({ adminAuth, adminDb });

export const GET = handlers.GET;

// An approval changes who owns pins, so clear this instance's polygon caches like /api/territory-management does.
export async function POST(req: NextRequest) {
  const response = await handlers.POST(req);
  if (response.ok) {
    invalidateTerritoryCache();
    invalidateMobileTerritoryCache();
  }
  return response;
}
