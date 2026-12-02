import type { Territory } from '@/app/types/territory';
import type { Lead } from '@/app/types';
import { insideTerritory } from '@/app/utils/territoryManager';

// A-06: one point-in-polygon for web and server (even-odd, edge counts as inside). The old bounding-box /
// 100 m "zigzag" fallback put houses outside the boundary into the territory and disagreed with the server.

/**
 * Find which territory (if any) a lead belongs to
 * Returns the territory or null
 */
export function findLeadTerritory(lead: Lead, territories: Territory[]): Territory | null {
  if (!lead.lat || !lead.lng) return null;
  
  // Check each territory to see if lead is inside
  for (const territory of territories) {
    if (territory.polygon && territory.polygon.length >= 3) {
      if (insideTerritory(lead.lat, lead.lng, territory.polygon)) {
        return territory;
      }
    }
  }
  
  return null;
}

/**
 * Auto-assign leads based on territories
 * Returns array of leads that were updated
 */
export function autoAssignLeadsByTerritories(
  leads: Lead[],
  territories: Territory[]
): { lead: Lead; territory: Territory }[] {
  const assignments: { lead: Lead; territory: Territory }[] = [];
  
  for (const lead of leads) {
    const territory = findLeadTerritory(lead, territories);
    if (territory) {
      // Only assign if not already assigned to someone else
      if (!lead.assignedTo || lead.assignedTo !== territory.userId) {
        assignments.push({ lead, territory });
      }
    }
  }
  
  return assignments;
}
