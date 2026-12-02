'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { withManualAssignment } from '@/app/utils/leadOwnership';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { ArrowLeft, Trash2, Users, MapPin, Pencil } from 'lucide-react';
import { getUsersAsync, saveLeadAsync } from '@/app/utils/storage';
import { getAllUsers, getLeadsInBounds, getLeadsInBoundsForUser, getLeadsForUserLimited } from '@/app/utils/firestore';
import { getCurrentAuthUser } from '@/app/utils/auth';
import { Lead, User, canSeeAllLeads } from '@/app/types';
import { ensureUserColors } from '@/app/utils/userColors';
import { buildAssignableUsersFromPageData, loadUsersWithRosterRetry } from '@/app/utils/assignableUsersFallback';
import { auth } from '@/app/utils/firebase';
import { boundaryForSaveDetailed, loadManagedTerritories, territoryErrorMessage, type TerritoryApiDeps } from '@/app/utils/territoryApi';
import { TerritoryActionLayer } from '@/app/components/territory/TerritoryActionLayer';
import { useTerritoryActions, type ManagedTerritory } from '@/app/components/territory/useTerritoryActions';
import { Territory } from '@/app/types/territory';
import {
  DEFAULT_LEAD_MANAGEMENT_CENTER,
  DEFAULT_LEAD_MANAGEMENT_ZOOM,
  leadManagementBoundsFromView,
  loadLeadManagementPins,
  withLoadTimeout,
} from '@/app/utils/leadManagementPins';

const PIN_LOADERS = {
  getLeadsInBounds,
  getLeadsInBoundsForUser,
  getLeadsForUserLimited,
};

const LeadMap = dynamic(() => import('@/app/components/LeadMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-[#F7FAFC]">
      <div className="text-center">
        <div className="w-8 h-8 border-4 border-[#FF5F5A] border-t-transparent rounded-full animate-spin mx-auto mb-2" />
        <p className="text-sm text-[#718096]">Loading map...</p>
      </div>
    </div>
  ),
});

const territoryApi: TerritoryApiDeps = { token: async () => auth?.currentUser?.getIdToken() };
const territoryErrorText = (e: unknown, fallback: string) => territoryErrorMessage(e, fallback);

export default function LeadManagementPage() {
  const router = useRouter();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [selectedLeads, setSelectedLeads] = useState<Set<string>>(new Set());
  const [userFilter, setUserFilter] = useState<string>('all');
  const [isLoading, setIsLoading] = useState(true);
  const [isDeleting, setIsDeleting] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [mode, setMode] = useState<'assign' | 'unclaim'>('assign');
  const [drawingMode, setDrawingMode] = useState(false);
  const [viewMode, setViewMode] = useState<'map' | 'assignments'>('map');
  const [territories, setTerritories] = useState<ManagedTerritory[]>([]);
  const [territoryError, setTerritoryError] = useState<string | null>(null);
  const [territoryNotice, setTerritoryNotice] = useState<string | null>(null);
  const [operationType, setOperationType] = useState<'assigning' | 'unclaiming' | 'deleting'>('unclaiming');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [usersLoadError, setUsersLoadError] = useState<string | null>(null);
  const [mapCenter, setMapCenter] = useState<[number, number]>(DEFAULT_LEAD_MANAGEMENT_CENTER);
  const [mapZoom, setMapZoom] = useState(DEFAULT_LEAD_MANAGEMENT_ZOOM);

  // Debug logging
  useEffect(() => {
    console.log('[Lead Management] State updated:', {
      viewMode,
      territoriesCount: territories.length,
      territories,
    });
  }, [viewMode, territories]);

  const refreshPins = useCallback(async (user: User, center: [number, number], zoom: number) => {
    const bounds = leadManagementBoundsFromView(center, zoom);
    const loaded = await withLoadTimeout(
      loadLeadManagementPins(user, bounds, PIN_LOADERS),
      'loadLeadManagementPins',
    );
    setLeads(prev => (loaded.length > 0 ? loaded : prev));
    return loaded;
  }, []);

  useEffect(() => {
    async function loadData() {
      let stayOnPage = false;
      try {
        const user = await getCurrentAuthUser();
        if (!user) {
          router.push('/login');
          return;
        }

        // Check permission - managers and admins only
        if (!canSeeAllLeads(user.role)) {
          router.push('/mobile/knocking');
          return;
        }

        stayOnPage = true;
        setCurrentUser(user);

        // Do not await getLeadsAsync() — that was the hung await (unbounded
        // getAllLeads for admin / unbounded getLeadsForUser for manager).
        // Users: authenticated getUsersAsync, then one getAllUsers retry if
        // empty. getAllUsers throws on failure so we can surface it.
        const [roster, loadedTerritories] = await withLoadTimeout(
          Promise.all([
            loadUsersWithRosterRetry(getUsersAsync, getAllUsers),
            loadManagedTerritories(territoryApi).catch((e) => { setTerritoryError(territoryErrorText(e, 'Territories could not be loaded.')); return [] as Territory[]; }),
          ]),
          'getUsersAsync/loadManagedTerritories',
        );
        const loadedUsers = roster.users;
        setUsersLoadError(roster.error);

        if (loadedUsers.length === 0) {
          const fallbackUsers = buildAssignableUsersFromPageData(user, loadedTerritories, []);
          console.warn('[Lead Management] users collection empty; using on-page fallback', {
            fallbackUsers: fallbackUsers.length,
            territories: loadedTerritories.length,
          });
        }

        setUsers(loadedUsers);
        setTerritories(loadedTerritories);
        console.log('[Lead Management] Loaded data:', {
          users: loadedUsers.length,
          territories: loadedTerritories.length,
        });
        console.log('[Lead Management] Territories:', loadedTerritories);
      } catch (error) {
        stayOnPage = true;
        const message = error instanceof Error ? error.message : String(error);
        console.error('[Lead Management] loadData failed:', error);
        setLoadError(message);
      } finally {
        if (stayOnPage) setIsLoading(false);
      }
    }

    loadData();
  }, [router]);

  // Pins load after the page leaves Loading, so a pin-query hang cannot
  // trap the isLoading shell. Empty fetches must not wipe pins already shown.
  useEffect(() => {
    if (!currentUser) return;
    let canceled = false;
    const timer = setTimeout(async () => {
      try {
        const loaded = await refreshPins(currentUser, mapCenter, mapZoom);
        if (!canceled && loaded.length > 0) setLoadError(null);
      } catch (error) {
        if (canceled) return;
        const message = error instanceof Error ? error.message : String(error);
        console.error('[Lead Management] Pin load failed:', error);
        setLoadError(message);
      }
    }, 450);
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [currentUser, mapCenter, mapZoom, refreshPins]);

  const handleUpdate = async () => {
    setSelectedLeads(new Set());
    try {
      const loadedTerritories = await loadManagedTerritories(territoryApi).catch((e) => { setTerritoryError(territoryErrorText(e, 'Territories could not be loaded.')); return null; });
      if (loadedTerritories) setTerritories(loadedTerritories);
      if (currentUser) {
        await refreshPins(currentUser, mapCenter, mapZoom);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[Lead Management] handleUpdate failed:', error);
      setLoadError(message);
    }
  };

  const handleTerritoryDrawn = async (leadIds: string[], polygon: [number, number][]) => {
    setDrawingMode(false);

    // Assign mode: one sheet (pick a rep, Save). The server call path is the same as the phone app: it validates the
    // boundary, checks overlap, scopes to the manager's team and only moves pins that are still unworked.
    if (mode === 'assign') {
      setSelectedLeads(new Set());
      if (polygon.length < 3) return;
      try {
        const detailed = boundaryForSaveDetailed(polygon);
        setTerritoryError(null);
        actions.startAssign(detailed.boundary, detailed.notice, leadIds.length);
      } catch (error) {
        setTerritoryError(territoryErrorText(error, 'That outline is not valid.') + ' Draw it again.');
      }
      return;
    }
    setSelectedLeads(new Set(leadIds));
  };

  // If getAllUsers stayed empty, keep Assign To / Filter names from data
  // already on the page (currentUser + visible territories + viewport pins).
  const sourceUsers = users.length > 0
    ? users
    : buildAssignableUsersFromPageData(currentUser, territories, leads);

  // LeadMap rebuilds every pin when its `users` prop changes identity, so the
  // colored list must be stable across unrelated renders (same as app/page.tsx).
  // Only a real change to the roster or to the page data it falls back on makes a new array.
  const coloredUsers = useMemo(
    () => ensureUserColors(users.length > 0 ? users : buildAssignableUsersFromPageData(currentUser, territories, leads)),
    [users, currentUser, territories, leads],
  );

  const activeAssignableUsers = sourceUsers.filter(u => {
    const ux = u as any;
    return !ux.deleted && ux.isActive !== false;
  });

  const territoryRoster = activeAssignableUsers.map(u => ({ id: u.id, name: u.name }));
  const refreshTerritories = useCallback(async () => {
    setTerritories(await loadManagedTerritories(territoryApi));
  }, []);
  const actions = useTerritoryActions({ api: territoryApi, roster: territoryRoster, territories, reload: handleUpdate, refreshTerritories });

  // Filter leads by selected user
  const filteredLeads = userFilter === 'all' 
    ? leads 
    : leads.filter(lead => lead.assignedTo === userFilter || lead.claimedBy === userFilter);

  // Get lead counts per user (active users only for assignment UX)
  const userLeadCounts = activeAssignableUsers.map(user => ({
    user,
    count: leads.filter(lead => lead.assignedTo === user.id || lead.claimedBy === user.id).length,
  }));

  const deselectAll = () => {
    setSelectedLeads(new Set());
  };

  const handleBulkUnclaim = async () => {
    if (selectedLeads.size === 0) return;
    
    const confirmed = confirm(
      `Are you sure you want to unclaim ${selectedLeads.size} lead(s)?`
    );
    
    if (!confirmed) return;

    setOperationType('unclaiming');
    setIsDeleting(true);
    const leadIds = Array.from(selectedLeads);
    setProgress({ current: 0, total: leadIds.length });

    try {
      const batchSize = 30; // Reduced batch size for better reliability
      let processed = 0;
      let failed = 0;

      // Process in batches to avoid rate limits
      for (let i = 0; i < leadIds.length; i += batchSize) {
        const batch = leadIds.slice(i, i + batchSize);
        
        // Process batch with individual error handling
        const results = await Promise.allSettled(
          batch.map(async (leadId) => {
            try {
              const lead = leads.find(l => l.id === leadId);
              if (!lead) throw new Error('Lead not found');
              
              // Preserve the last disposition status if lead was knocked
              // Only change to 'unclaimed' if it was never knocked (status was 'assigned' or 'unclaimed')
              const wasNeverKnocked = lead.status === 'assigned' || lead.status === 'unclaimed';
              const newStatus = wasNeverKnocked ? 'unclaimed' : lead.status;
              
              const updatedLead: Lead = withManualAssignment({
                ...lead,
                claimedBy: undefined,
                claimedAt: undefined,
                assignedTo: undefined,
                assignedAt: undefined,
                status: newStatus,
              });
              
              await saveLeadAsync(updatedLead);
              return true;
            } catch (err) {
              console.error(`Failed to unclaim lead ${leadId}:`, err);
              return false;
            }
          })
        );

        // Count successes and failures
        results.forEach(result => {
          if (result.status === 'fulfilled' && result.value) {
            processed++;
          } else {
            failed++;
          }
        });

        // Update progress
        setProgress({ current: processed + failed, total: leadIds.length });

        // Delay between batches (increased to 200ms for reliability)
        if (i + batchSize < leadIds.length) {
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      }

      await handleUpdate();
      
      if (failed > 0) {
        alert(`Unclaimed ${processed} lead(s). ${failed} failed - please try those again.`);
      } else {
        alert(`Successfully unclaimed all ${processed} lead(s)!`);
      }
    } catch (error) {
      console.error('Error unclaiming leads:', error);
      alert('Operation failed. Please try again.');
    } finally {
      setIsDeleting(false);
      setDrawingMode(false);
      setProgress({ current: 0, total: 0 });
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F7FAFC] flex items-center justify-center">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-[#FF5F5A] border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-[#718096]">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-white overflow-hidden">
      {/* Header */}
      <header className="bg-white border-b border-[#E2E8F0] px-2 py-3 flex-shrink-0">
        <div className="flex flex-col items-center gap-2">
          {/* Top Row: Back + Title + Logo */}
          <div className="flex items-center justify-between w-full">
            <button
              onClick={() => router.push('/tools')}
              className="p-2 text-[#718096] hover:text-[#FF5F5A] transition-colors"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h1 className="text-lg font-bold text-[#2D3748]">Lead Management</h1>
            <img 
              src="/raydar-icon.png" 
              alt="Raydar" 
              className="h-8 w-8 object-contain"
            />
          </div>

          {/* View Mode Toggle */}
          <div className="flex gap-1 bg-[#F7FAFC] rounded-lg p-1">
            <button
              onClick={() => setViewMode('map')}
              className={`px-3 py-1.5 text-sm rounded-md font-medium transition-colors flex items-center gap-1 ${
                viewMode === 'map'
                  ? 'bg-white text-[#FF5F5A] shadow-sm'
                  : 'text-[#718096] hover:text-[#2D3748]'
              }`}
            >
              <MapPin className="w-4 h-4" />
              <span className="hidden xs:inline">Map</span>
            </button>
            <button
              onClick={() => setViewMode('assignments')}
              className={`px-3 py-1.5 text-sm rounded-md font-medium transition-colors flex items-center gap-1 ${
                viewMode === 'assignments'
                  ? 'bg-white text-[#FF5F5A] shadow-sm'
                  : 'text-[#718096] hover:text-[#2D3748]'
              }`}
            >
              <Users className="w-4 h-4" />
              <span className="hidden xs:inline">Assignments</span>
            </button>
          </div>

          {/* Mode Toggle (only show in assignments view) */}
          {viewMode === 'assignments' && (
            <div className="flex gap-1 bg-[#F7FAFC] rounded-lg p-1">
              <button
                onClick={() => {
                  setMode('assign');
                  deselectAll();
                  setDrawingMode(false);
                }}
                className={`px-2 py-1.5 text-xs sm:text-sm rounded-md font-medium transition-colors whitespace-nowrap ${
                  mode === 'assign'
                    ? 'bg-white text-[#FF5F5A] shadow-sm'
                    : 'text-[#718096] hover:text-[#2D3748]'
                }`}
              >
                Assign Territory
              </button>
              <button
                onClick={() => {
                  setMode('unclaim');
                  deselectAll();
                  setDrawingMode(false);
                }}
                className={`px-2 py-1.5 text-xs sm:text-sm rounded-md font-medium transition-colors whitespace-nowrap ${
                  mode === 'unclaim'
                    ? 'bg-white text-[#FF5F5A] shadow-sm'
                    : 'text-[#718096] hover:text-[#2D3748]'
                }`}
              >
                Remove Territory
              </button>
              <button
                onClick={() => {
                  setDrawingMode(!drawingMode);
                  if (drawingMode) deselectAll();
                }}
                className={`px-2 py-1.5 text-xs sm:text-sm rounded-lg font-medium transition-colors whitespace-nowrap ${
                  drawingMode
                    ? 'bg-gray-200 text-[#2D3748]'
                    : 'bg-[#FF5F5A] text-white hover:bg-[#E54E49]'
                }`}
              >
                {drawingMode ? 'Cancel' : 'Draw'}
              </button>
            </div>
          )}
        </div>

        {/* Floating Draw Button - Mobile */}
        {viewMode === 'assignments' && (
          <button
            onClick={() => {
              setDrawingMode(!drawingMode);
              if (drawingMode) deselectAll();
            }}
            className="fixed bottom-6 right-6 z-50 sm:hidden bg-[#FF5F5A] hover:bg-[#E54E49] text-white rounded-full p-4 shadow-lg"
          >
            <Pencil className="w-6 h-6" />
          </button>
        )}

        {/* User Filter (only show in assignments view when drawing/managing) */}
        {viewMode === 'assignments' && (
          <div className="space-y-2">
          <div className="flex items-center gap-2 mb-2">
            <Users className="w-4 h-4 text-[#718096]" />
            <label className="text-sm font-medium text-[#2D3748]">Filter by User</label>
          </div>
          {usersLoadError && (
            <p className="text-sm text-red-600" role="alert">
              Could not load users: {usersLoadError}. Assign To / Filter are using names already on this page.
            </p>
          )}
          <select
            value={userFilter}
            onChange={(e) => {
              setUserFilter(e.target.value);
              deselectAll();
            }}
            className="w-full px-4 py-2 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A] focus:border-transparent"
          >
            <option value="all">All Users ({leads.length} leads)</option>
            {userLeadCounts
              .filter(({ count }) => count > 0)
              .map(({ user, count }) => (
                <option key={user.id} value={user.id}>
                  {user.name} ({count} leads)
                </option>
              ))}
          </select>

          {/* Drawing Instructions */}
          {drawingMode && (
            <div className="mt-2 p-3 bg-blue-50 border border-blue-200 rounded-lg">
              <p className="text-sm text-blue-800 font-medium">
                🖊️ Draw a polygon on the map to select leads
              </p>
              <p className="text-xs text-blue-600 mt-1">
                Press and drag around the area, then lift your finger
              </p>
            </div>
          )}

          {/* Selected Leads Count & Action Button */}
          {mode === 'unclaim' && selectedLeads.size > 0 && (
            <div className="mt-2 space-y-2">
              <div className="flex items-center justify-between p-2 bg-[#F7FAFC] rounded-lg">
                <span className="text-sm font-medium text-[#2D3748]">
                  {selectedLeads.size} lead{selectedLeads.size !== 1 ? 's' : ''} selected
                </span>
                <button
                  onClick={deselectAll}
                  className="text-sm text-[#718096] hover:text-[#2D3748] font-medium"
                >
                  Clear
                </button>
              </div>

              <button
                onClick={handleBulkUnclaim}
                disabled={isDeleting}
                className={`w-full px-4 py-2.5 rounded-lg text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
                  isDeleting
                    ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                    : 'bg-[#FF5F5A] text-white hover:bg-[#E54E49]'
                }`}
              >
                <Trash2 className="w-4 h-4" />
                Unclaim {selectedLeads.size} Lead{selectedLeads.size !== 1 ? 's' : ''}
              </button>
            </div>
          )}
          </div>
        )}
      </header>

      {territoryError && (
        <div className="px-3 py-2 bg-red-50 border-b border-red-200 text-sm text-red-800 flex items-center justify-between gap-3 flex-shrink-0" role="alert">
          <span>{territoryError}</span>
          <button type="button" onClick={() => setTerritoryError(null)} className="shrink-0 px-3 py-2 rounded bg-white border border-red-300 text-red-900">Dismiss</button>
        </div>
      )}
      {territoryNotice && (
        <div className="px-3 py-2 bg-green-50 border-b border-green-200 text-sm text-green-800 flex items-center justify-between gap-3 flex-shrink-0" role="status">
          <span>{territoryNotice}</span>
          <button type="button" onClick={() => setTerritoryNotice(null)} className="shrink-0 px-3 py-2 rounded bg-white border border-green-300 text-green-900">OK</button>
        </div>
      )}
      {loadError && (
        <div className="px-3 py-2 bg-amber-50 border-b border-amber-200 text-sm text-amber-800 flex items-center justify-between gap-3 flex-shrink-0" role="alert">
          <span>Could not finish loading leads: {loadError}. The page is usable — retry or pan the map.</span>
          {currentUser && (
            <button
              type="button"
              onClick={() => {
                refreshPins(currentUser, mapCenter, mapZoom)
                  .then((loaded) => { if (loaded.length > 0) setLoadError(null); })
                  .catch((error) => {
                    const message = error instanceof Error ? error.message : String(error);
                    setLoadError(message);
                  });
              }}
              className="shrink-0 px-2 py-1 rounded bg-white border border-amber-300 text-amber-900"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Map View */}
      <div className="flex-1 relative">
        <LeadMap
          leads={filteredLeads}
          currentUser={currentUser}
          users={coloredUsers}
          onLeadClick={(lead) => {}}
          center={mapCenter}
          zoom={mapZoom}
          onMapMove={(center, zoom) => {
            setMapCenter(center);
            setMapZoom(zoom);
          }}
          assignmentMode={drawingMode ? 'territory' : 'none'}
          selectedLeadIdsForAssignment={Array.from(selectedLeads)}
          onTerritoryDrawn={handleTerritoryDrawn}
          viewMode={viewMode}
          territories={territories}
          onTerritoryDelete={actions.deleteTerritory}
          onTerritoryTransfer={actions.startTransfer}
          pendingOutline={actions.flow?.kind === 'assign' ? actions.flow.boundary : null}
          onLeadAdded={handleUpdate}
        />
      </div>

      <TerritoryActionLayer actions={actions} roster={territoryRoster} />

      {/* Progress Modal */}
      {isDeleting && progress.total > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white rounded-lg shadow-xl p-6 max-w-sm w-full mx-4">
            <h3 className="text-lg font-semibold text-[#2D3748] mb-4">
              {operationType === 'assigning' && 'Assigning Leads...'}
              {operationType === 'unclaiming' && 'Unclaiming Leads...'}
              {operationType === 'deleting' && 'Deleting Territory...'}
            </h3>
            <div className="mb-2">
              <div className="w-full bg-[#E2E8F0] rounded-full h-3 overflow-hidden">
                <div
                  className="h-full bg-[#FF5F5A] transition-all duration-300"
                  style={{ width: `${(progress.current / progress.total) * 100}%` }}
                />
              </div>
            </div>
            <p className="text-sm text-[#718096] text-center">
              {progress.current} of {progress.total} leads processed
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
