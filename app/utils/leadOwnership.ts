import type { Lead } from '@/app/types';

/**
 * A-07: a pin's territoryId says "the owner of that territory may also knock this pin" (dual-owner rule in
 * firestore.rules). Any web write that hands a pin to someone else must clear or restamp it, otherwise the previous
 * territory owner keeps rights over a pin that is no longer theirs.
 */
const STALE_TERRITORY_FIELDS = { territoryId: undefined, territoryAssignedBy: undefined } as const;

/** Reassign by hand (panel, bulk): the old territory stamp no longer describes who owns the pin. */
export function withManualAssignment<T extends Partial<Lead>>(lead: T): T & typeof STALE_TERRITORY_FIELDS {
  return { ...lead, ...STALE_TERRITORY_FIELDS };
}

/** Assign because the pin falls inside a territory: stamp that territory. */
export function withTerritoryAssignment<T extends Partial<Lead>>(lead: T, territory: { id: string }): T & { territoryId: string } {
  return { ...lead, territoryId: territory.id, territoryAssignedBy: undefined } as T & { territoryId: string };
}
