import { adminAuth, adminDb } from '@/app/utils/firebase-admin';
import { createTerritoryOutlinesHandlers } from '@/app/utils/server/territoryOutlines';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handlers = createTerritoryOutlinesHandlers({ adminAuth, adminDb });

export const GET = handlers.GET;
export const OPTIONS = handlers.OPTIONS;
