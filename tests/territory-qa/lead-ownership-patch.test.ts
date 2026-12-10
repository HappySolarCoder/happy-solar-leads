import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withManualAssignment, withTerritoryAssignment } from '../../app/utils/leadOwnership';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('A-07: web reassignment never leaves a stale territoryId', () => {
  it('a manual (panel/bulk) assignment drops territoryId and territoryAssignedBy, keeps everything else', () => {
    const before = { id: 'L', assignedTo: 'old', territoryId: 'T1', territoryAssignedBy: 'mgr', status: 'assigned' } as never;
    const after = withManualAssignment({ ...(before as object), assignedTo: 'new' }) as Record<string, unknown>;
    assert.equal(after.assignedTo, 'new'); assert.equal(after.territoryId, undefined); assert.equal(after.territoryAssignedBy, undefined);
    assert.ok('territoryId' in after, 'present-but-undefined so the full-document save drops the stored value');
    assert.equal(after.status, 'assigned');
  });
  it('a territory assignment (upload, pin drop) stamps the territory', () => {
    const after = withTerritoryAssignment({ id: 'L', assignedTo: 'u' }, { id: 'T9' });
    assert.equal(after.territoryId, 'T9');
  });
  it('every web assignment writer uses them', () => {
    assert.match(read('app/components/LeadAssignmentPanel.tsx'), /withManualAssignment\(/);
    // Assign now goes through /api/territory-management (server), so only bulk unassign still writes ownership in the browser.
    assert.equal((read('app/lead-management/page.tsx').match(/withManualAssignment\(/g) || []).length, 1, 'bulk unassign only');
    assert.match(read('app/components/UploadModal.tsx'), /withTerritoryAssignment\(/);
    assert.match(read('app/components/LeadMap.tsx'), /territoryId: territory\.id/);
  });
});
