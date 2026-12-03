'use client';

import { useEffect, useRef, useState, useMemo } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import 'leaflet.markercluster';
import { Lead, STATUS_COLORS, STATUS_LABELS, User } from '@/app/types';
import { auth } from '@/app/utils/firebase';
import { RouteWaypoint } from './RouteBuilder';
import { Disposition, getDispositionsAsync, isKnockStatus } from '@/app/utils/dispositions';
import AddLeadModal from './AddLeadModal';
import { getTerritoriesAsync } from '@/app/utils/territories';
import { findLeadTerritory } from '@/app/utils/territoryAssignment';
import { attachFreehandDraw, type DrawElement } from '@/app/utils/freehandDraw';
import { formatTimeEST } from '@/app/utils/timezone';
import { colorForTerritory, shouldRenderTerritoryOverlay, type TeamAreaMember } from '@/app/utils/teamAreas';
import { isProximityRequired, PROXIMITY_MAX_DISTANCE_METERS } from '@/app/utils/proximityEnforcement';
import { isAppointmentSetOrSoldLead, pastPinPopupLines } from '@/app/utils/historicalTerritoryPins';
import { SHEET_PANEL_SELECTOR, sheetReservePx, outlineFullyVisibleAboveSheet, clampedBottomPadding } from '@/app/utils/pendingOutlineFit';
import { EXP_GO_BACK, effectiveOwner, isExpiredGoBack, ownerDisplayColor } from '@/app/utils/effectiveOwner';
import { useFieldOwnership } from '@/app/utils/useFieldOwnership';
import { confirmForeignTerritory } from '@/app/utils/confirmForeignTerritory';

/** Display-only ownership for one pin. Present only when fieldOwnership mode is 'territory'. */
type PinDisplay = { expGoBack: boolean; ownerColor?: string; ownerNames?: string[] };

interface UserRoute {
  userId: string;
  userName: string;
  userColor: string;
  waypoints: RouteWaypoint[];
}

interface LeadMapProps {
  leads: Lead[];
  currentUser: User | null;
  users?: User[]; // All users for territory color mapping
  onLeadClick: (lead: Lead) => void;
  selectedLeadId?: string;
  routeWaypoints?: RouteWaypoint[];
  userRoutes?: UserRoute[]; // Multiple routes (one per user) for activity tracking
  center?: [number, number];
  zoom?: number;
  onMapMove?: (center: [number, number], zoom: number) => void; // Callback when map moves
  onMapTypeChange?: (mapType: 'street' | 'satellite') => void; // Callback when map type changes
  assignmentMode?: 'none' | 'manual' | 'territory';
  selectedLeadIdsForAssignment?: string[];
  onTerritoryDrawn?: (leadIds: string[], polygon: [number, number][]) => void;
  userPosition?: [number, number]; // GPS position for blue dot
  viewMode?: 'map' | 'assignments' | 'territory'; // Show territories in assignments/territory view
  territories?: any[]; // Territory polygons to display
  onTerritoryDelete?: (territoryId: string) => void; // Callback when territory deleted
  onTerritoryTransfer?: (territoryId: string) => void; // Callback when a manager taps Transfer in the area popup
  pendingOutline?: { lat: number; lng: number }[] | null; // The outline just drawn, kept on screen while the assign sheet is open
  onLeadAdded?: () => void; // Callback when a new lead is added via map pin drop
  searchLocation?: { lat: number; lng: number } | null; // For address search marker
  heatCells?: { lat: number; lng: number; intensity: number; count: number }[]; // Optional heat overlay
  heatCellRadiusMeters?: number;
  showTeamAreas?: boolean; // User toggle: overlay FMA territories + teammate pins
  teamMembers?: TeamAreaMember[];
  onToggleTeamAreas?: (next: boolean) => void;
}

// Stable default: a fresh `[]` per render would rebuild every pin (users is a marker-effect dependency).
const NO_USERS: User[] = [];

export default function LeadMap({ 
  leads: leadsProp, 
  currentUser,
  users = NO_USERS,
  onLeadClick, 
  selectedLeadId,
  routeWaypoints,
  userRoutes = [],
  center = [43.1566, -77.6088], // Rochester, NY - default for admin oversight
  zoom = 11,
  onMapMove,
  onMapTypeChange,
  assignmentMode = 'none',
  selectedLeadIdsForAssignment = [],
  onTerritoryDrawn,
  userPosition,
  viewMode = 'map',
  territories = [],
  onTerritoryDelete,
  onTerritoryTransfer,
  pendingOutline,
  onLeadAdded,
  searchLocation,
  heatCells = [],
  heatCellRadiusMeters = 180,
  showTeamAreas = false,
  teamMembers = [],
  onToggleTeamAreas,
}: LeadMapProps) {
  const fieldOwnership = useFieldOwnership();
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  // Latest popup callbacks, read at click time, so a new callback identity never rebuilds the territory layers (which would close the popup).
  const territoryActionRef = useRef({ onTerritoryDelete, onTerritoryTransfer });
  territoryActionRef.current = { onTerritoryDelete, onTerritoryTransfer };
  const markersLayerRef = useRef<L.MarkerClusterGroup | null>(null);
  const routeLineRef = useRef<L.Polyline | null>(null);
  const drawControlRef = useRef<any>(null);
  const drawnItemsRef = useRef<L.FeatureGroup | null>(null);
  const userMarkerRef = useRef<L.Marker | null>(null);
  const hasFitBoundsRef = useRef<boolean>(false); // Track if we've already fit bounds for activity routes
  const hasFitRouteBoundsRef = useRef<boolean>(false); // Track if we've already fit bounds for single route mode
  const userInteractedRef = useRef<boolean>(false); // After user pans/zooms, never auto-fit/auto-pan
  const [isClient, setIsClient] = useState(false);
  const [isDrawingEnabled, setIsDrawingEnabled] = useState(false);
  const [dispositions, setDispositions] = useState<Disposition[]>([]);
  const [mapZoom, setMapZoom] = useState(zoom);
  const [zoomTier, setZoomTier] = useState(0); // Tier system to avoid re-rendering on every zoom
  const [viewportKey, setViewportKey] = useState(0); // Trigger re-render on pan/zoom
  const [showAddLeadModal, setShowAddLeadModal] = useState(false);
  const [dropPinLocation, setDropPinLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [dropPinAddress, setDropPinAddress] = useState({ address: '', city: '', state: '', zip: '' });
  const tempPinRef = useRef<L.Marker | null>(null);
  const searchMarkerRef = useRef<L.Marker | null>(null);
  const heatLayerRef = useRef<L.LayerGroup | null>(null);
  const [mapType, setMapType] = useState<'street' | 'satellite'>('satellite'); // Default to satellite
  const baseTileLayerRef = useRef<L.TileLayer | null>(null);
  const labelsTileLayerRef = useRef<L.TileLayer | null>(null);
  const hasFitLeadsBoundsRef = useRef(false); // Prevent constant re-fitting of bounds
  const hasFitTerritoryBoundsRef = useRef(false); // Track territory bounds fitting
  // Past / historical pin popup. One Leaflet popup, keyed by lead id, so a
  // marker rebuild (pan, zoom, idle refetch) updates it instead of closing it.
  const persistentPopupIdRef = useRef<string | null>(null);
  const persistentPopupRef = useRef<L.Popup | null>(null);

  const ensurePersistentPopup = () => {
    if (!persistentPopupRef.current) {
      const popup = L.popup({
        autoPan: false,
        closeButton: true,
        // Map pans, zooms, and marker rebuilds must not dismiss this.
        // A tap on the map (below) or the X button closes it.
        closeOnClick: false,
        autoClose: false,
        maxWidth: 300,
        offset: L.point(0, -20),
        className: 'past-pin-popup',
      });
      popup.on('remove', () => {
        persistentPopupIdRef.current = null;
      });
      persistentPopupRef.current = popup;
    }
    return persistentPopupRef.current;
  };

  const showPersistentPopup = (map: L.Map, lead: Lead) => {
    if (lead.lat == null || lead.lng == null) return;
    const popup = ensurePersistentPopup();
    popup.setLatLng([lead.lat, lead.lng]);
    popup.setContent(createPopupContent(lead));
    if (!popup.isOpen()) popup.openOn(map);
    persistentPopupIdRef.current = lead.id;
  };

  // Use leadsProp directly - parent already handles filtering if needed
  // For large datasets, we only render what's passed in
  const leads = useMemo(() => leadsProp, [leadsProp]);

  // Load dispositions
  useEffect(() => {
    async function loadDispositions() {
      const dispos = await getDispositionsAsync();
      setDispositions(dispos);
    }
    loadDispositions();
  }, []);

  // Reset fitBounds when userRoutes changes (new date/user filter selected)
  useEffect(() => {
    hasFitBoundsRef.current = false;
  }, [userRoutes]);

  // Reset route bounds fitting when routeWaypoints changes (avoid snap-back while panning)
  useEffect(() => {
    hasFitRouteBoundsRef.current = false;
  }, [routeWaypoints]);

  // Heat overlay
  useEffect(() => {
    if (!mapInstanceRef.current || !isClient || !heatLayerRef.current) return;

    const layer = heatLayerRef.current;
    layer.clearLayers();

    if (!heatCells || heatCells.length === 0) return;

    for (const cell of heatCells) {
      const opacity = Math.max(0.08, Math.min(0.45, cell.intensity));
      const circle = L.circle([cell.lat, cell.lng], {
        radius: heatCellRadiusMeters,
        color: '#FF5F5A',
        weight: 0,
        fillColor: '#FF5F5A',
        fillOpacity: opacity,
        interactive: false,
      });
      circle.addTo(layer);
    }
  }, [heatCells, heatCellRadiusMeters, isClient]);

  // Reset lead bounds fitting when leads change significantly
  useEffect(() => {
    hasFitLeadsBoundsRef.current = false;
    hasFitTerritoryBoundsRef.current = false;
  }, [leadsProp]);

  // Fix Leaflet icons
  useEffect(() => {
    // @ts-ignore
    delete L.Icon.Default.prototype._getIconUrl;
    L.Icon.Default.mergeOptions({
      iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png',
      iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png',
      shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png',
    });
    setIsClient(true);
  }, []);

  // Handle map type switching
  useEffect(() => {
    if (!mapInstanceRef.current || !baseTileLayerRef.current || !labelsTileLayerRef.current) return;

    const map = mapInstanceRef.current;

    // Remove old layers
    baseTileLayerRef.current.remove();
    labelsTileLayerRef.current.remove();

    if (mapType === 'satellite') {
      // Satellite imagery
      baseTileLayerRef.current = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 19,
      }).addTo(map);

      // Labels overlay (Esri reference tiles; no API key)
      labelsTileLayerRef.current = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'Labels &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community',
        maxZoom: 19,
        pane: 'shadowPane',
      }).addTo(map);
    } else {
      // Street map
      baseTileLayerRef.current = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 19,
      }).addTo(map);

      // No labels needed for street view (already has them)
      labelsTileLayerRef.current = L.tileLayer('', { maxZoom: 0 }); // Dummy layer
    }
  }, [mapType]);

  // Initialize map
  useEffect(() => {
    if (!isClient || !mapRef.current || mapInstanceRef.current) return;

    const map = L.map(mapRef.current, {
      center,
      zoom,
      zoomControl: true,
      attributionControl: false,
    });

    // Initialize with satellite view
    baseTileLayerRef.current = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri',
      maxZoom: 19,
    }).addTo(map);

    // Add labels overlay for satellite view (Esri reference tiles; no API key)
    labelsTileLayerRef.current = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Labels &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS user community',
      maxZoom: 19,
      pane: 'shadowPane', // Put labels above satellite but below markers
    }).addTo(map);

    // Heat layer (optional overlays)
    heatLayerRef.current = L.layerGroup().addTo(map);

    // Create marker cluster group with optimized clustering for performance
    markersLayerRef.current = L.markerClusterGroup({
      disableClusteringAtZoom: 15, // Show individual pins at zoom 15+ (slightly later for performance)
      maxClusterRadius: 60, // Reduced from default 80 (tighter clusters = fewer markers)
      spiderfyOnMaxZoom: true, // Spread out markers when clicking cluster at max zoom
      showCoverageOnHover: false, // Don't show cluster bounds on hover (cleaner UX + performance)
      zoomToBoundsOnClick: true, // Zoom into cluster when clicked
      chunkedLoading: true, // Better performance for large datasets
      chunkInterval: 50, // Process in 50ms chunks
      chunkDelay: 50, // 50ms delay between chunks
      removeOutsideVisibleBounds: true, // Remove markers outside view (huge performance boost)
    }).addTo(map);
    
    mapInstanceRef.current = map;

    // Mark user interaction to prevent auto-fit snapback
    map.on('dragstart', () => {
      userInteractedRef.current = true;
    });
    map.on('zoomstart', () => {
      userInteractedRef.current = true;
    });

    // Listen for zoom changes - update tier only when crossing thresholds
    map.on('zoomend', () => {
      const currentZoom = map.getZoom();
      const newCenter: [number, number] = [map.getCenter().lat, map.getCenter().lng];
      setMapZoom(currentZoom);
      
      // Calculate zoom tier (only re-render markers when tier changes, not on every zoom)
      // Tiers: 0 (<12), 1 (12-14), 2 (14-16), 3 (>16)
      let newTier = 0;
      if (currentZoom >= 16) newTier = 3;
      else if (currentZoom >= 14) newTier = 2;
      else if (currentZoom >= 12) newTier = 1;
      
      setZoomTier(newTier);
      setViewportKey(prev => prev + 1); // Trigger viewport update on zoom
      
      // Notify parent of map move
      if (onMapMove) {
        onMapMove(newCenter, currentZoom);
      }
    });

    // Listen for map panning - update viewport to load new markers
    map.on('moveend', () => {
      const newCenter: [number, number] = [map.getCenter().lat, map.getCenter().lng];
      const currentZoom = map.getZoom();
      setViewportKey(prev => prev + 1);
      
      // Notify parent of map move
      if (onMapMove) {
        onMapMove(newCenter, currentZoom);
      }
    });

    // Handle right-click to drop pin (desktop)
    map.on('contextmenu', (e: L.LeafletMouseEvent) => {
      handleDropPin(e.latlng);
    });

    // Handle long-press to drop pin (mobile)
    let longPressTimer: NodeJS.Timeout;
    let longPressStartPos: L.LatLng | null = null;
    
    map.on('mousedown', (e: L.LeafletMouseEvent) => {
      longPressStartPos = e.latlng;
      longPressTimer = setTimeout(() => {
        if (longPressStartPos) {
          console.log('[LeadMap] Long press detected, dropping pin');
          handleDropPin(longPressStartPos);
        }
      }, 800); // 800ms for long-press
    });
    
    map.on('touchstart', (e: any) => {
      // Handle touch events - extract latlng from the event
      const latlng = (e as any).latlng || e.latlng;
      if (latlng) {
        longPressStartPos = latlng;
        longPressTimer = setTimeout(() => {
          if (longPressStartPos) {
            console.log('[LeadMap] Touch long press detected, dropping pin');
            fetch('/api/debug-log', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ level: 'info', message: 'Touch long press triggered', data: { lat: longPressStartPos.lat, lng: longPressStartPos.lng } })
            }).catch(() => {});
            handleDropPin(longPressStartPos);
          }
        }, 800);
      }
    });
    
    map.on('mouseup touchend mousemove', () => {
      clearTimeout(longPressTimer);
      longPressStartPos = null;
    });

    // Close the past-pin popup only when the tap is on the map itself.
    // Marker taps, the popup (including X), and zoom controls do not count.
    map.on('click', (event: L.LeafletMouseEvent) => {
      const target = event.originalEvent?.target;
      if (target instanceof Element && target.closest('.leaflet-popup, .leaflet-marker-icon, .marker-cluster, .leaflet-control')) {
        return;
      }
      persistentPopupRef.current?.close();
    });

    return () => {
      if (routeLineRef.current) routeLineRef.current.remove();
      map.remove();
      mapInstanceRef.current = null;
    };
  }, [isClient]);

  // Handle center and zoom changes from parent (e.g., address search)
  useEffect(() => {
    if (!mapInstanceRef.current) return;
    
    const map = mapInstanceRef.current;
    
    // Get current center and zoom
    const currentCenter = map.getCenter();
    const currentZoom = map.getZoom();
    
    // Calculate target values
    const targetLat = center?.[0] ?? 43.1566;
    const targetLng = center?.[1] ?? -77.6088;
    const targetZoom = zoom ?? 11;
    
    // Only fly if there's a significant difference
    const latDiff = Math.abs(currentCenter.lat - targetLat);
    const lngDiff = Math.abs(currentCenter.lng - targetLng);
    const zoomDiff = Math.abs(currentZoom - targetZoom);
    
    // Fly to new center and zoom if needed (threshold: >0.001 lat/lng or >0.5 zoom)
    if (latDiff > 0.001 || lngDiff > 0.001 || zoomDiff > 0.5) {
      console.log('[LeadMap] Flying to:', [targetLat, targetLng], 'zoom:', targetZoom);
      map.flyTo([targetLat, targetLng], targetZoom, { 
        duration: 1.0,
        animate: true,
      });
    }
  }, [center?.[0], center?.[1], zoom]);

  // Handle search marker placement
  useEffect(() => {
    if (!mapInstanceRef.current || !isClient) return;
    
    const map = mapInstanceRef.current;
    
    // Remove existing search marker
    if (searchMarkerRef.current) {
      searchMarkerRef.current.remove();
      searchMarkerRef.current = null;
    }
    
    // If we have a search location, add the marker
    if (searchLocation) {
      // Create a distinct search marker - large pulsing blue circle
      const searchIcon = L.divIcon({
        html: `
          <div style="
            width: 40px;
            height: 40px;
            background: #3B82F6;
            border: 4px solid white;
            border-radius: 50%;
            box-shadow: 0 4px 12px rgba(0,0,0,0.4);
            display: flex;
            align-items: center;
            justify-content: center;
            animation: pulse 1.5s infinite;
          ">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="white">
              <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
            </svg>
          </div>
          <style>
            @keyframes pulse {
              0% { transform: scale(1); }
              50% { transform: scale(1.1); }
              100% { transform: scale(1); }
            }
          </style>
        `,
        className: 'search-marker',
        iconSize: [40, 40],
        iconAnchor: [20, 20],
      });
      
      searchMarkerRef.current = L.marker([searchLocation.lat, searchLocation.lng], {
        icon: searchIcon,
      }).addTo(map);
      
      // Add popup with navigate button
      const popupContent = `
        <div style="text-align: center; padding: 8px;">
          <p style="margin: 0 0 8px 0; font-weight: 600;">Searched Address</p>
          <a href="https://www.google.com/maps/dir/?api=1&destination=${searchLocation.lat},${searchLocation.lng}" 
             target="_blank"
             style="
               display: inline-block;
               background: #3B82F6;
               color: white;
               padding: 8px 16px;
               border-radius: 6px;
               text-decoration: none;
               font-weight: 600;
             ">
            🚀 Navigate
          </a>
        </div>
      `;
      // Prevent auto-pan snap when popup opens
      searchMarkerRef.current.bindPopup(popupContent, { autoPan: false }).openPopup();
    }
  }, [searchLocation, isClient]);

  // Update markers and route (optimized for large datasets - only render when needed)
  useEffect(() => {
    if (!mapInstanceRef.current || !markersLayerRef.current || !isClient) return;

    const map = mapInstanceRef.current;
    const layer = markersLayerRef.current;

    // Performance: Log start time
    const startTime = Date.now();
    console.log(`[LeadMap] Updating ${leads.length} markers...`);

    const pinnedIdAtStart = persistentPopupIdRef.current;

    // Clear existing markers
    layer.clearLayers();
    if (routeLineRef.current) {
      routeLineRef.current.remove();
      routeLineRef.current = null;
    }

    // Get current zoom level for scaling
    const currentZoom = map.getZoom();

    // PERFORMANCE OPTIMIZATION: Viewport-based filtering
    // Only render markers that are within the current map bounds + buffer
    const bounds = map.getBounds();
    const padding = 0.5; // Add 50% buffer around visible area
    const latDiff = bounds.getNorth() - bounds.getSouth();
    const lngDiff = bounds.getEast() - bounds.getWest();
    const paddedBounds = L.latLngBounds([
      [bounds.getSouth() - latDiff * padding, bounds.getWest() - lngDiff * padding],
      [bounds.getNorth() + latDiff * padding, bounds.getEast() + lngDiff * padding]
    ]);

    // Filter leads to only those in viewport
    const visibleLeads = leads.filter(lead => {
      if (!lead.lat || !lead.lng) return false;
      return paddedBounds.contains([lead.lat, lead.lng]);
    });

    console.log(`[LeadMap] Rendering ${visibleLeads.length} of ${leads.length} visible leads (${Math.round(visibleLeads.length / leads.length * 100)}%)`);


    // Show multiple user routes (activity map mode)
    if (userRoutes && userRoutes.length > 0) {
      const allCoords: [number, number][] = [];
      
      userRoutes.forEach(userRoute => {
        const routeCoords = userRoute.waypoints.map(wp => [wp.lat, wp.lng] as [number, number]);
        allCoords.push(...routeCoords);
        
        // Draw route line in user's color (solid line, thicker for visibility)
        L.polyline(routeCoords, {
          color: userRoute.userColor,
          weight: 5,
          opacity: 0.85,
        }).addTo(map);

        // Add numbered markers for each waypoint
        userRoute.waypoints.forEach((wp, index) => {
          const icon = createActivityMarkerIcon(index + 1, userRoute.userColor);
          const marker = L.marker([wp.lat, wp.lng], { icon });
          marker.bindPopup(createActivityPopupContent(wp, userRoute.userName), { maxWidth: 300 });
          marker.on('click', () => onLeadClick(wp.lead));
          marker.addTo(layer);
          
          // Add person icon showing where knocker was standing when dispositioning
          if (wp.lead.knockGpsLat && wp.lead.knockGpsLng) {
            const personIcon = createPersonMarkerIcon(userRoute.userColor);
            const personMarker = L.marker([wp.lead.knockGpsLat, wp.lead.knockGpsLng], { icon: personIcon });
            
            // Add popup showing GPS accuracy
            const distance = wp.lead.knockDistanceFromAddress 
              ? Math.round(wp.lead.knockDistanceFromAddress * 3.281) // Convert meters to feet
              : null;
            personMarker.bindPopup(
              `<div style="padding:8px;font-family:system-ui,-apple-system,sans-serif;">
                <div style="margin:0 0 4px 0;font-size:14px;font-weight:600;color:#1f2937;">Knocker Position</div>
                <div style="font-size:12px;color:#6b7280;">When dispositioning ${wp.lead.name}</div>
                ${distance !== null ? `<div style="margin-top:8px;font-size:12px;color:#10b981;">Distance: ${distance} feet from door</div>` : ''}
                ${wp.lead.knockGpsAccuracy ? `<div style="font-size:11px;color:#9ca3af;">GPS accuracy: ±${Math.round(wp.lead.knockGpsAccuracy)} meters</div>` : ''}
              </div>`,
              { maxWidth: 250 }
            );
            personMarker.addTo(layer);
            
            // Draw line from person position to door (if different)
            if (distance && distance > 10) { // Only draw line if >10 feet apart
              L.polyline(
                [[wp.lead.knockGpsLat, wp.lead.knockGpsLng], [wp.lat, wp.lng]],
                {
                  color: userRoute.userColor,
                  weight: 2,
                  opacity: 0.5,
                  dashArray: '5, 5',
                }
              ).addTo(map);
            }
          }
        });
      });

      // Fit bounds to show all routes (only on first load, not on user zoom)
      if (allCoords.length > 0 && !hasFitBoundsRef.current && !userInteractedRef.current) {
        const bounds = L.latLngBounds(allCoords);
        map.fitBounds(bounds, { padding: [50, 50] });
        hasFitBoundsRef.current = true;
      }
      return;
    }

    // Show single route mode (route builder)
    if (routeWaypoints && routeWaypoints.length > 0) {
      const routeCoords = routeWaypoints.map(wp => [wp.lat, wp.lng] as [number, number]);
      
      routeLineRef.current = L.polyline(routeCoords, {
        color: '#3b82f6',
        weight: 4,
        opacity: 0.8,
        dashArray: '10, 10',
      }).addTo(map);

      routeWaypoints.forEach((wp, index) => {
        const icon = createRouteNumberIcon(index + 1);
        const marker = L.marker([wp.lat, wp.lng], { icon });
        marker.bindPopup(createRoutePopupContent(wp), { maxWidth: 300 });
        marker.on('click', () => onLeadClick(wp.lead));
        marker.addTo(layer);
      });

      if (routeCoords.length > 0 && !hasFitRouteBoundsRef.current && !userInteractedRef.current) {
        const bounds = L.latLngBounds(routeCoords);
        map.fitBounds(bounds, { padding: [50, 50] });
        hasFitRouteBoundsRef.current = true;
      }
      return;
    }

    // Regular lead display - using visible leads only
    // Always show leads with dispositions (they've been knocked)
    visibleLeads.forEach(lead => {
      const hasDisposition = isKnockStatus(lead.status);
      if (!lead.lat || !lead.lng) return;

      const isHistorical = lead.historicalTerritoryPin === true;
      const isAssignedToMe = currentUser != null && lead.assignedTo != null && lead.assignedTo === currentUser.id;
      const isClaimedByMe = currentUser != null && lead.claimedBy != null && lead.claimedBy === currentUser.id;

      // Skip poor solar leads UNLESS:
      // - they have a disposition (already knocked), OR
      // - they are assigned/claimed by the current user (they still need to see their turf)
      // Past Appointment Set / Sold pins from other reps stay visible even on poor roofs.
      if (!isHistorical && lead.solarCategory === 'poor' && !hasDisposition && !isAssignedToMe && !isClaimedByMe) return;

      const isSelected = lead.id === selectedLeadId;
      // isClaimedByMe already computed above
      const canClaim = lead.claimedBy == null || isClaimedByMe;
      const isSelectedForAssignment = selectedLeadIdsForAssignment.includes(lead.id);

      // Find disposition for this lead (prefer current status id, fallback to latest history label)
      const latestHistoryDisposition = String(lead.dispositionHistory?.[0]?.disposition || '').toLowerCase();
      const disposition = dispositions.find(d => d.id === lead.status)
        || dispositions.find(d => String(d.name || '').toLowerCase() === latestHistoryDisposition);

      let display: PinDisplay | undefined;
      if (fieldOwnership.mode === 'territory' && !isHistorical) {
        const nowMs = Date.now();
        const owner = effectiveOwner(lead as unknown as Record<string, unknown>, fieldOwnership.territories, nowMs);
        const colorOf = (id: string) => users.find((u) => u.id === id)?.color;
        display = {
          expGoBack: isExpiredGoBack(lead as unknown as Record<string, unknown>, nowMs),
          ownerColor: ownerDisplayColor(owner.ownerIds, currentUser?.id, colorOf),
          ownerNames: owner.ownerIds.map((id) => users.find((u) => u.id === id)?.name || '').filter(Boolean),
        };
      }

      const icon = createCustomIcon(
        lead,
        users,
        viewMode, // Only show territory colors in assignments view
        lead.solarCategory,
        lead.status,
        Boolean(isSelected || isSelectedForAssignment),
        Boolean(isClaimedByMe),
        Boolean(canClaim),
        Boolean(lead.claimedBy),
        isSelectedForAssignment,
        disposition,
        currentZoom,
        lead.tags, // Pass tags for special styling
        display
      );

      const marker = L.marker([lead.lat!, lead.lng!], {
        icon,
        // Keep past pins under the viewer's own active markers.
        zIndexOffset: isHistorical ? -300 : 0,
      });
      const keepPopupOpen = isPersistentPinPopup(lead);
      if (keepPopupOpen) {
        // Popup lives on the map, keyed by lead id, so clearing this marker
        // layer on pan/zoom/refetch does not unmount it.
        marker.on('click', () => {
          showPersistentPopup(map, lead);
          // Other reps' past pins stay popup-only. Own pins still open the
          // detail sheet; the map popup remains until X or a map tap.
          if (isHistorical) return;
          onLeadClick(lead);
        });
      } else {
        // Prevent Leaflet from auto-panning the map to keep popups in view (this causes "snap back" / lock feeling on mobile).
        marker.bindPopup(createPopupContent(lead, display), { maxWidth: 300, autoPan: false });
        marker.on('click', () => {
          if (persistentPopupRef.current?.isOpen()) persistentPopupRef.current.close();
          onLeadClick(lead);
        });
      }
      // IMPORTANT: Do NOT call openPopup() inside the render loop.
      // LeadMap re-renders on pan/zoom (viewportKey) and would repeatedly open the popup,
      // which can force the map to re-center.
      marker.addTo(layer);
    });

    if (pinnedIdAtStart) {
      const pinned = leads.find((item) => item.id === pinnedIdAtStart);
      if (pinned && isPersistentPinPopup(pinned) && pinned.lat != null && pinned.lng != null) {
        showPersistentPopup(map, pinned);
      } else if (persistentPopupRef.current && !persistentPopupRef.current.isOpen()) {
        persistentPopupRef.current.openOn(map);
        persistentPopupIdRef.current = pinnedIdAtStart;
      }
    }

    // Include leads with dispositions when calculating map bounds (they may not have solar data)
    const hasDisposition = (l: any) => isKnockStatus(l.status);
    
    // Include: good solar leads OR leads with dispositions
    const goodLeads = leads.filter(l => {
      if (!l.lat || !l.lng) return false;
      // Past pins must not pull the camera away from the rep's own doors.
      if (l.historicalTerritoryPin) return false;
      const assignedToMe = currentUser != null && (l as any).assignedTo != null && (l as any).assignedTo === currentUser.id;
      const claimedByMe = currentUser != null && (l as any).claimedBy != null && (l as any).claimedBy === currentUser.id;

      // Include: good solar leads OR leads with dispositions OR leads assigned/claimed to me
      return ((l.solarCategory && l.solarCategory !== 'poor') || hasDisposition(l) || assignedToMe || claimedByMe);
    });
    // Only fit bounds once when leads first load, not on every render/pan/zoom
    // On /mobile/knocking we want to default to GPS location (not last knocked pin / small lead set).
    const preferGpsCenter = currentUser?.role !== 'admin' && Boolean(userPosition);

    if (goodLeads.length > 0 && goodLeads.length <= 50 && !hasFitLeadsBoundsRef.current && !userInteractedRef.current && !preferGpsCenter) {
      const bounds = L.latLngBounds(goodLeads.map(l => [l.lat!, l.lng!]));
      map.fitBounds(bounds, { padding: [50, 50] });
      hasFitLeadsBoundsRef.current = true;
    }

    // Performance: Log completion time
    const duration = Date.now() - startTime;
    console.log(`[LeadMap] Rendered ${visibleLeads.length} markers in ${duration}ms (zoom tier: ${zoomTier})`);
  }, [leads, selectedLeadId, currentUser, onLeadClick, routeWaypoints, isClient, dispositions, zoomTier, viewportKey, userPosition, fieldOwnership, users, viewMode]);
  // Note: Using zoomTier instead of direct mapZoom - only re-renders when crossing zoom thresholds
  // This prevents constant re-renders on every zoom event (just 4 tiers: <12, 12-14, 14-16, >16)

  // Handle territory drawing mode
  useEffect(() => {
    if (!mapInstanceRef.current || !isClient) return;

    const map = mapInstanceRef.current;
    
    if (assignmentMode === 'territory') {
      // CRITICAL: Disable ALL map interactions to allow drawing
      if (map.dragging) map.dragging.disable();
      if (map.touchZoom) map.touchZoom.disable();
      if (map.doubleClickZoom) map.doubleClickZoom.disable();
      if (map.scrollWheelZoom) map.scrollWheelZoom.disable();
      if (map.boxZoom) map.boxZoom.disable();
      if (map.keyboard) map.keyboard.disable();
      
      // Change cursor to crosshair
      if (mapRef.current) {
        mapRef.current.style.cursor = 'crosshair';
      }

      // Territory mode: freeform drawing on pointer events (B-02), so a finger draws as well as a mouse.
      // The map's own click handlers are left alone (B-03); dragging/double-click zoom are disabled above.
      let tempPolygon: L.Polygon | L.Polyline | null = null;
      const container = map.getContainer();
      const showHint = (text: string) => {
        const hint = document.createElement('div');
        hint.textContent = text;
        hint.setAttribute('role', 'status');
        hint.style.cssText = 'position:absolute;left:50%;bottom:24px;transform:translateX(-50%);background:#111827;color:#fff;padding:10px 14px;border-radius:10px;z-index:1200;font:500 14px system-ui;pointer-events:none';
        container.appendChild(hint);
        setTimeout(() => hint.remove(), 2500);
      };
      const draw = (points: L.LatLng[], final: boolean) => {
        if (tempPolygon) tempPolygon.remove();
        tempPolygon = points.length >= 3
          ? L.polygon(points, { color: '#8b5cf6', fillColor: '#8b5cf6', fillOpacity: final ? 0.3 : 0.2, weight: 3 }).addTo(map)
          : L.polyline(points, { color: '#8b5cf6', weight: 3 }).addTo(map);
      };
      const detach = attachFreehandDraw<L.LatLng>({
        element: container as unknown as DrawElement,
        toPoint: (e) => map.mouseEventToLatLng(e as unknown as MouseEvent),
        distance: (a, b) => map.distance(a, b),
        onUpdate: (points) => draw(points, false),
        onTooSmall: () => {
          if (tempPolygon) tempPolygon.remove();
          tempPolygon = null;
          showHint('Draw a larger area: keep your finger down and trace around it.');
        },
        onFinish: (stroke) => {
          // Close the polygon
          const drawingPoints = [...stroke, stroke[0]];
          draw(drawingPoints, true);
          const polygon = L.polygon(drawingPoints);
          const leadsInside = leads.filter(lead => {
            if (!lead.lat || !lead.lng) return false;
            const point = L.latLng(lead.lat, lead.lng);
            return polygon.getBounds().contains(point) && isPointInPolygon(point, drawingPoints);
          });
          if (onTerritoryDrawn) {
            const polygonCoords: [number, number][] = drawingPoints.map(p => [p.lat, p.lng]);
            onTerritoryDrawn(leadsInside.map(l => l.id), polygonCoords);
          }
          // Clean up after delay so user can see the result
          setTimeout(() => {
            if (tempPolygon) tempPolygon.remove();
            tempPolygon = null;
          }, 500);
        },
      });

      return () => {
        detach();

        // Re-enable ALL map controls
        if (map.dragging) map.dragging.enable();
        if (map.touchZoom) map.touchZoom.enable();
        if (map.doubleClickZoom) map.doubleClickZoom.enable();
        if (map.scrollWheelZoom) map.scrollWheelZoom.enable();
        if (map.boxZoom) map.boxZoom.enable();
        if (map.keyboard) map.keyboard.enable();
        
        // Reset cursor
        if (mapRef.current) {
          mapRef.current.style.cursor = '';
        }
        
        if (tempPolygon) tempPolygon.remove();
        
        console.log('[LeadMap] Territory mode disabled - map interactions restored');
      };
    } else {
      // Not in territory mode - ensure map controls are enabled
      if (map.dragging) map.dragging.enable();
      if (map.touchZoom) map.touchZoom.enable();
      if (map.doubleClickZoom) map.doubleClickZoom.enable();
      if (map.scrollWheelZoom) map.scrollWheelZoom.enable();
      if (map.boxZoom) map.boxZoom.enable();
      if (map.keyboard) map.keyboard.enable();
      
      if (mapRef.current) {
        mapRef.current.style.cursor = '';
      }
    }
  }, [assignmentMode, leads, onTerritoryDrawn, isClient]);

  // Update marker styling for selected leads in assignment mode
  useEffect(() => {
    if (!markersLayerRef.current || assignmentMode === 'none') return;

    // Re-render markers with selection highlight
    // This is handled in the main markers effect above
  }, [selectedLeadIdsForAssignment, assignmentMode]);

  // Update user position marker (person icon)
  useEffect(() => {
    if (!mapInstanceRef.current || !isClient) return;

    const map = mapInstanceRef.current;

    if (userPosition) {
      const [lat, lng] = userPosition;

      if (userMarkerRef.current) {
        // Update existing marker position (more performant than remove/recreate)
        userMarkerRef.current.setLatLng([lat, lng]);
      } else {
        // Create person icon (red for high visibility)
        const personIcon = L.divIcon({
          className: 'user-location-marker',
          html: `
            <div style="
              position: relative;
              width: 40px;
              height: 40px;
              display: flex;
              align-items: center;
              justify-content: center;
            ">
              <div style="
                position: absolute;
                width: 40px;
                height: 40px;
                background: rgba(239, 68, 68, 0.2);
                border-radius: 50%;
                animation: pulse 2s infinite;
              "></div>
              <div style="
                position: relative;
                width: 32px;
                height: 32px;
                background: #EF4444;
                border: 3px solid #ffffff;
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                box-shadow: 0 2px 8px rgba(0,0,0,0.3);
                z-index: 1;
              ">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="white">
                  <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
                </svg>
              </div>
            </div>
          `,
          iconSize: [40, 40],
          iconAnchor: [20, 20],
        });

        userMarkerRef.current = L.marker([lat, lng], {
          icon: personIcon,
          zIndexOffset: 1000,
        }).addTo(map);
      }
    } else {
      // Remove marker if no position
      if (userMarkerRef.current) {
        userMarkerRef.current.remove();
        userMarkerRef.current = null;
      }
    }

    return () => {
      if (userMarkerRef.current) {
        userMarkerRef.current.remove();
        userMarkerRef.current = null;
      }
    };
  }, [userPosition, isClient]);

  // Handle manual recenter when center prop changes
  const prevCenterRef = useRef<[number, number] | undefined>(undefined);
  useEffect(() => {
    if (!mapInstanceRef.current || !center) return;
    
    // Only recenter if center actually changed (not just re-rendered with same value)
    const prevCenter = prevCenterRef.current;
    const centerChanged = !prevCenter || 
      prevCenter[0] !== center[0] || 
      prevCenter[1] !== center[1];
    
    if (centerChanged) {
      const map = mapInstanceRef.current;
      map.setView(center, map.getZoom());
      prevCenterRef.current = center;
    }
  }, [center]);

  // Render territory polygons (assignments view only)
  const territoriesLayerRef = useRef<L.LayerGroup | null>(null);
  useEffect(() => {
    if (!mapInstanceRef.current || !isClient) return;

    const map = mapInstanceRef.current;

    // Clear existing territories
    if (territoriesLayerRef.current) {
      territoriesLayerRef.current.clearLayers();
    } else {
      territoriesLayerRef.current = L.layerGroup().addTo(map);
    }

    // Assignments/territory views keep their existing overlay. Field map uses showTeamAreas.
    console.log('[LeadMap] Territory rendering check:', { viewMode, showTeamAreas, territoriesCount: territories.length, currentUserRole: currentUser?.role });
    if (!shouldRenderTerritoryOverlay(viewMode, showTeamAreas)) {
      console.log('[LeadMap] Territory overlay off, skipping territories');
      return;
    }

    // Filter territories: in territory view, show only current user's territory (unless admin/manager).
    // The field toggle shows every assigned FMA area so teammates can see each other.
    let territoriesToRender = territories;
    if (!showTeamAreas && viewMode === 'territory' && currentUser && currentUser.role !== 'admin' && currentUser.role !== 'manager') {
      territoriesToRender = territories.filter(t => t.userId === currentUser.id);
      console.log('[LeadMap] Filtering to user territory:', territoriesToRender.length);
    }

    if (territoriesToRender.length === 0) {
      console.log('[LeadMap] No territories to render');
      return;
    }
    console.log('[LeadMap] Rendering territories:', territoriesToRender);

    territoriesToRender.forEach(territory => {
      if (!territory.polygon || territory.polygon.length < 3) return;

      // Convert TerritoryPoint objects to Leaflet format [lat, lng]
      const leafletCoords: [number, number][] = territory.polygon.map((p: any) => [p.lat, p.lng]);

      const areaColor = colorForTerritory(territory, users);
      const polygon = L.polygon(leafletCoords, {
        color: areaColor,
        fillColor: areaColor,
        fillOpacity: 0.2, // More visible fill
        weight: 4, // Thicker border
        opacity: 1, // Full opacity on border
        interactive: !showTeamAreas, // Field overlay must not steal lead-pin clicks
      });

      // Add permanent label in center of territory
      const bounds = polygon.getBounds();
      const center = bounds.getCenter();
      
      const label = L.marker(center, {
        icon: L.divIcon({
          className: 'territory-label',
          html: `
            <div style="
              background: ${areaColor};
              color: white;
              padding: 8px 16px;
              border-radius: 20px;
              font-weight: bold;
              font-size: 14px;
              white-space: nowrap;
              box-shadow: 0 2px 8px rgba(0,0,0,0.3);
              border: 2px solid white;
              pointer-events: none;
            ">
              ${territory.userName}
            </div>
          `,
          iconSize: [0, 0],
        }),
        interactive: false,
        keyboard: false,
      });

      if (!showTeamAreas) {
        const popupContent = `
          <div style="padding:12px;font-family:system-ui,-apple-system,sans-serif;">
            <h3 style="margin:0 0 8px 0;font-size:16px;font-weight:600;color:${areaColor};">${territory.userName}</h3>
            <p style="margin:0 0 4px 0;font-size:14px;color:#4b5563;">${territory.leadIds.length} leads assigned</p>
            <p style="margin:0 0 12px 0;font-size:12px;color:#6b7280;">Created: ${new Date(territory.createdAt).toLocaleDateString()}</p>
            <button
              id="transfer-territory-${territory.id}"
              style="display:block;width:100%;min-height:44px;margin-bottom:8px;padding:8px 16px;background:#2D3748;color:white;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer;"
            >
              Transfer to another rep
            </button>
            <button
              id="delete-territory-${territory.id}"
              style="display:block;width:100%;min-height:44px;padding:8px 16px;background:#EF4444;color:white;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer;"
            >
              Delete Territory
            </button>
          </div>
        `;

        polygon.bindPopup(popupContent);
        
        // Add delete button handler when popup opens
        polygon.on('popupopen', () => {
          const deleteBtn = document.getElementById(`delete-territory-${territory.id}`);
          if (deleteBtn) {
            // No confirm(): the delete leaves a 10 s Undo toast, which is faster and safer than a modal.
            deleteBtn.addEventListener('click', () => {
              territoryActionRef.current.onTerritoryDelete?.(territory.id);
              map.closePopup();
            });
          }
          const transferBtn = document.getElementById(`transfer-territory-${territory.id}`);
          if (transferBtn) {
            transferBtn.addEventListener('click', () => {
              territoryActionRef.current.onTerritoryTransfer?.(territory.id);
              map.closePopup();
            });
          }
        });
      }

      polygon.addTo(territoriesLayerRef.current!);
      label.addTo(territoriesLayerRef.current!);
    });

    // Auto-fit bounds to show territory in territory view mode (only once).
    // Field toggle must not yank the knocker's current map position.
    if (!showTeamAreas && viewMode === 'territory' && territories.length > 0 && !hasFitTerritoryBoundsRef.current) {
      const allTerritoryCoords: [number, number][] = [];
      territories.forEach(t => {
        if (t.polygon) {
          t.polygon.forEach((p: any) => {
            allTerritoryCoords.push([p.lat, p.lng]);
          });
        }
      });
      if (allTerritoryCoords.length > 0) {
        const territoryBounds = L.latLngBounds(allTerritoryCoords);
        map.fitBounds(territoryBounds, { padding: [50, 50] });
        hasFitTerritoryBoundsRef.current = true;
      }
    }

    return () => {
      if (territoriesLayerRef.current) {
        territoriesLayerRef.current.clearLayers();
      }
    };
  }, [territories, users, viewMode, showTeamAreas, isClient]);

  // The outline just drawn stays visible (dashed) while the assign sheet is open, so the rep choice is about a shape on screen.
  const outlineLayerRef = useRef<L.Polygon | null>(null);
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !isClient) return;
    outlineLayerRef.current?.remove();
    outlineLayerRef.current = null;
    if (!(pendingOutline && pendingOutline.length >= 3)) {
      return () => { outlineLayerRef.current?.remove(); outlineLayerRef.current = null; };
    }

    const layer = L.polygon(pendingOutline.map(p => [p.lat, p.lng] as [number, number]), { color: '#8b5cf6', fillColor: '#8b5cf6', fillOpacity: 0.25, weight: 3, dashArray: '8 6', interactive: false }).addTo(map);
    outlineLayerRef.current = layer;

    // Measure the real sheet height at every width and only re-fit when the outline is
    // not already fully visible above it — a 96px desktop pad hid the shape under a 450–600px sheet.
    let cancelled = false;
    let poll = 0;
    let ro: ResizeObserver | null = null;
    const panel = () => document.querySelector(SHEET_PANEL_SELECTOR) as HTMLElement | null;
    const bounds = L.latLngBounds(pendingOutline.map(p => [p.lat, p.lng] as [number, number]));

    const outlineBox = () => {
      const mapRect = map.getContainer().getBoundingClientRect();
      const sw = map.latLngToContainerPoint(bounds.getSouthWest());
      const ne = map.latLngToContainerPoint(bounds.getNorthEast());
      return {
        top: mapRect.top + Math.min(ne.y, sw.y),
        bottom: mapRect.top + Math.max(ne.y, sw.y),
        mapTop: mapRect.top,
      };
    };

    const fitIfNeeded = () => {
      if (cancelled) return;
      const el = panel();
      if (el) {
        const sheet = el.getBoundingClientRect();
        const box = outlineBox();
        if (outlineFullyVisibleAboveSheet(box, sheet.top, box.mapTop)) return;
      }
      const measured = el ? el.getBoundingClientRect().height : null;
      const reserve = sheetReservePx(measured, window.innerWidth, window.innerHeight) + 12;
      const bottom = clampedBottomPadding(reserve, map.getSize().y);
      map.fitBounds(bounds, {
        paddingTopLeft: [32, 24],
        paddingBottomRight: [32, bottom],
        animate: false,
        // Do not zoom in; pan or zoom out only, so a visible outline does not jump to fill the slot.
        maxZoom: map.getZoom(),
      });
    };

    const attach = () => {
      if (cancelled) return;
      const el = panel();
      if (!el) {
        poll = window.setTimeout(attach, 16);
        return;
      }
      ro = new ResizeObserver(() => fitIfNeeded());
      ro.observe(el);
      fitIfNeeded();
    };
    attach();

    return () => {
      cancelled = true;
      window.clearTimeout(poll);
      ro?.disconnect();
      layer.remove();
      if (outlineLayerRef.current === layer) outlineLayerRef.current = null;
    };
  }, [pendingOutline, isClient]);

  // Named FMA location pins — only while the field toggle is on
  const teamMembersLayerRef = useRef<L.LayerGroup | null>(null);
  useEffect(() => {
    if (!mapInstanceRef.current || !isClient) return;

    const map = mapInstanceRef.current;
    if (teamMembersLayerRef.current) {
      teamMembersLayerRef.current.clearLayers();
    } else {
      teamMembersLayerRef.current = L.layerGroup().addTo(map);
    }

    if (!showTeamAreas || teamMembers.length === 0) return;

    teamMembers.forEach((member) => {
      if (!Number.isFinite(member.lat) || !Number.isFinite(member.lng)) return;

      const marker = L.marker([member.lat, member.lng], {
        icon: L.divIcon({
          className: 'team-area-member-marker',
          html: `
            <div style="position:relative;display:flex;flex-direction:column;align-items:center;pointer-events:none;">
              <div style="
                width:22px;
                height:22px;
                background:${member.color || '#FF5F5A'};
                border:3px solid #ffffff;
                border-radius:50%;
                box-shadow:0 2px 8px rgba(0,0,0,0.35);
              "></div>
              <div style="
                margin-top:4px;
                color:#ffffff;
                font-size:12px;
                font-weight:700;
                text-shadow:0 1px 3px rgba(0,0,0,0.85);
                white-space:nowrap;
              ">${member.name}</div>
            </div>
          `,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 800,
      });

      marker.addTo(teamMembersLayerRef.current!);
    });

    return () => {
      if (teamMembersLayerRef.current) {
        teamMembersLayerRef.current.clearLayers();
      }
    };
  }, [teamMembers, showTeamAreas, isClient]);

  // Handle dropping a pin
  const handleDropPin = async (latlng: L.LatLng) => {
    try {
      if (!mapInstanceRef.current || assignmentMode !== 'none') {
        console.log('[LeadMap] handleDropPin blocked:', { hasMap: !!mapInstanceRef.current, assignmentMode });
        return;
      }

      console.log('[LeadMap] handleDropPin called with latlng:', latlng);
    
    const map = mapInstanceRef.current;

    // Remove existing temp pin if any
    if (tempPinRef.current) {
      tempPinRef.current.remove();
    }

    // Add temporary pin
    const tempPin = L.marker([latlng.lat, latlng.lng], {
      icon: L.divIcon({
        html: '<div style="width:40px;height:40px;background:#FF5F5A;border:4px solid white;border-radius:50%;box-shadow:0 4px 8px rgba(0,0,0,0.3);display:flex;align-items:center;justify-center;"><span style="color:white;font-size:20px;">+</span></div>',
        className: 'temp-pin',
        iconSize: [40, 40],
        iconAnchor: [20, 20],
      }),
    }).addTo(map);

    tempPinRef.current = tempPin;
    console.log('[LeadMap] Temp pin created at', latlng.lat, latlng.lng);

    // Send debug log - temp pin created
    fetch('/api/debug-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'info', message: 'Temp pin created, starting geocode', data: { lat: latlng.lat, lng: latlng.lng } })
    }).catch(() => {});

    // Reverse geocode to get address
    try {
      const response = await fetch(
        `/api/geocode?lat=${latlng.lat}&lng=${latlng.lng}&reverse=true`
      );
      const data = await response.json();
      console.log('[LeadMap] Geocode result:', data);

      if (data.results && data.results[0]) {
        const result = data.results[0];
        const components = result.address_components || [];

        let street = '';
        let city = '';
        let state = '';
        let zip = '';

        components.forEach((component: any) => {
          if (component.types.includes('street_number')) {
            street = component.long_name + ' ' + street;
          }
          if (component.types.includes('route')) {
            street += component.long_name;
          }
          if (component.types.includes('locality')) {
            city = component.long_name;
          }
          if (component.types.includes('administrative_area_level_1')) {
            state = component.short_name;
          }
          if (component.types.includes('postal_code')) {
            zip = component.long_name;
          }
        });

        setDropPinAddress({ address: street.trim(), city, state, zip });
      }
    } catch (error) {
      console.error('Reverse geocoding failed:', error);
      setDropPinAddress({ address: '', city: '', state: '', zip: '' });
    }

    setDropPinLocation({ lat: latlng.lat, lng: latlng.lng });
    setShowAddLeadModal(true);
    console.log('[LeadMap] Modal should show now');
    
    // Send debug log - modal state set
    fetch('/api/debug-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'info', message: 'Modal state set to true', data: { lat: latlng.lat, lng: latlng.lng } })
    }).catch(() => {});
    } catch (error) {
      console.error('[LeadMap] handleDropPin error:', error);
      fetch('/api/debug-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level: 'error', message: 'handleDropPin failed', data: { error: String(error) } })
      }).catch(() => {});
    }
  };

  // Handle saving new lead from dropped pin
  const handleSaveDroppedLead = async (leadData: Partial<Lead>) => {
    try {
      // Foreign-territory warning, every time a rep places a pin (flag-gated).
      const place = { lat: leadData.lat ?? dropPinLocation?.lat, lng: leadData.lng ?? dropPinLocation?.lng };
      if (!(await confirmForeignTerritory(place, currentUser))) return;
      if (isProximityRequired(currentUser) && navigator.geolocation) {
        try {
          const position = await new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, {
              enableHighAccuracy: true,
              timeout: 5000,
              maximumAge: 0,
            });
          });

          const pinLat = typeof leadData.lat === 'number' ? leadData.lat : dropPinLocation?.lat;
          const pinLng = typeof leadData.lng === 'number' ? leadData.lng : dropPinLocation?.lng;

          if (typeof pinLat === 'number' && typeof pinLng === 'number') {
            const R = 6371000;
            const dLat = (pinLat - position.coords.latitude) * Math.PI / 180;
            const dLng = (pinLng - position.coords.longitude) * Math.PI / 180;
            const a =
              Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(position.coords.latitude * Math.PI / 180) *
              Math.cos(pinLat * Math.PI / 180) *
              Math.sin(dLng / 2) * Math.sin(dLng / 2);
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
            const distanceFromPin = R * c;

            if (distanceFromPin > PROXIMITY_MAX_DISTANCE_METERS) {
              const distanceFeet = Math.round(distanceFromPin * 3.281);
              alert(
                `You are not close enough to this pin to create it.\n\n` +
                `Distance: ${distanceFeet} feet away\n` +
                `Required: Within 100 feet\n\n` +
                `Please move closer to the location and try again.`
              );
              return;
            }
          }
        } catch (err) {
          console.warn('[LeadMap] Manual pin GPS capture failed:', err);
        }
      }

      // Generate ID
      const id = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      const firebaseUid = auth?.currentUser?.uid;
      if (!firebaseUid) {
        throw new Error('Auth not ready — please wait 2 seconds and try again.');
      }

      const manualDisposition = typeof leadData.disposition === 'string' ? leadData.disposition : undefined;
      const manualStatus = typeof leadData.status === 'string' ? leadData.status : undefined;
      const historyEntry = manualDisposition
        ? [{
            disposition: manualDisposition,
            timestamp: new Date(),
            userId: currentUser?.id || firebaseUid,
            userName: currentUser?.name || 'User',
          }]
        : undefined;

      const newLead: Lead = {
        ...leadData,
        id,
        status: manualStatus || 'available',
        disposition: manualDisposition,
        dispositionedAt: manualDisposition ? (leadData.dispositionedAt || new Date()) : leadData.dispositionedAt,
        dispositionHistory: (leadData.dispositionHistory as any) || historyEntry,
        createdAt: new Date(),
        // Manual lead ownership: must match Firestore rules (setterId == request.auth.uid)
        setterId: firebaseUid,
        // Also set claimedBy so rep-safe map queries (claimedBy/assignedTo) include it
        claimedBy: firebaseUid,
        claimedAt: new Date(),
        source: 'manually-added', // Mark as manually added via map pin drop
      } as Lead;

      // Save to Firestore (create)
      const { saveLeadAsync, updateLeadAsync } = await import('@/app/utils/storage');
      await saveLeadAsync(newLead);

      // Auto-assign to territory user if within a territory
      // NOTE: This requires write permissions to change assignedTo.
      // Under our Firestore rules, only admins can reassign leads.
      if (currentUser?.role === 'admin' && newLead.lat && newLead.lng) {
        try {
          const territories = await getTerritoriesAsync();
          if (territories.length > 0) {
            const territory = findLeadTerritory(newLead, territories);
            if (territory?.userId) {
              await updateLeadAsync(newLead.id, {
                assignedTo: territory.userId,
                assignedAt: new Date(),
                status: 'assigned',
                territoryId: territory.id,
              });
              console.log('[LeadMap] Auto-assigned lead to territory user:', territory.userId);
            }
          }
        } catch (err) {
          console.warn('[LeadMap] Territory auto-assignment failed:', err);
        }
      }

      // Run Solar API in background
      if (newLead.lat && newLead.lng) {
        fetch('/api/solar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            address: `${newLead.address}, ${newLead.city}, ${newLead.state} ${newLead.zip}`,
            lat: newLead.lat,
            lng: newLead.lng,
          }),
        })
          .then((res) => res.json())
          .then((solarData) => {
            if (solarData.solarScore) {
              // Update lead with solar data (partial update; do not overwrite ownership fields)
              updateLeadAsync(newLead.id, {
                solarScore: solarData.solarScore,
                solarCategory: solarData.solarCategory,
                solarMaxPanels: solarData.maxPanels,
                solarSunshineHours: solarData.sunshineHours,
                hasSouthFacingRoof: solarData.hasSouthFacingRoof,
                solarTestedAt: new Date(),
              }).catch((err: any) => {
                console.error('Solar enrichment update failed:', err);
              });
            }
          })
          .catch((err) => console.error('Solar API error:', err));
      }

      // Remove temp pin
      if (tempPinRef.current) {
        tempPinRef.current.remove();
        tempPinRef.current = null;
      }

      setShowAddLeadModal(false);
      setDropPinLocation(null);

      // Call parent callback to refresh leads (keeps map position)
      if (onLeadAdded) {
        onLeadAdded();
      }
    } catch (error: any) {
      console.error('Error saving dropped lead:', error);
      // Surface the real reason up to UI (permission-denied vs auth-not-ready)
      const msg = error?.message || String(error);
      const code = (error as any)?.code;
      fetch('/api/debug-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level: 'error', message: 'manual lead save failed', data: { code, error: msg } })
      }).catch(() => {});
      const pretty = code ? `[${code}] ${msg}` : msg;
      throw new Error(pretty);
    }
  };

  // Handle GPS locate button click
  const handleLocateMe = () => {
    if (!mapInstanceRef.current || !userPosition) return;
    
    const map = mapInstanceRef.current;
    // Center on GPS location and zoom to street level
    map.setView([userPosition[0], userPosition[1]], 17, {
      animate: true,
      duration: 0.5,
    });
  };

  return (
    <div className="relative w-full h-full">
      <div ref={mapRef} className="w-full h-full min-h-[400px] rounded-xl overflow-hidden shadow-lg" style={{ zIndex: 0 }} />
      
      {/* Map Type Toggle Button */}
      <button
        onClick={() => {
          const newType = mapType === 'satellite' ? 'street' : 'satellite';
          setMapType(newType);
          if (onMapTypeChange) onMapTypeChange(newType);
        }}
        className="absolute top-6 right-6 px-4 py-2 bg-white hover:bg-[#FF5F5A] border-2 border-[#E2E8F0] rounded-lg shadow-lg flex items-center gap-2 text-[#2D3748] hover:text-white transition-all duration-200 hover:scale-105 active:scale-95 z-20 font-medium text-sm"
        title={`Switch to ${mapType === 'satellite' ? 'street' : 'satellite'} view`}
        style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)' }}
      >
        {mapType === 'satellite' ? (
          <>
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 3v18h18" />
              <path d="M7 17h10" />
              <path d="M7 12h10" />
              <path d="M7 7h10" />
            </svg>
            Street
          </>
        ) : (
          <>
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              <path d="M2 12h20" />
            </svg>
            Satellite
          </>
        )}
      </button>

      {onToggleTeamAreas && (
        <button
          type="button"
          onClick={() => onToggleTeamAreas(!showTeamAreas)}
          className={`absolute top-20 right-6 px-4 py-2 border-2 rounded-lg shadow-lg flex items-center gap-2 font-medium text-sm z-20 transition-all duration-200 hover:scale-105 active:scale-95 ${
            showTeamAreas
              ? 'bg-[#FF5F5A] border-[#FF5F5A] text-white'
              : 'bg-white border-[#E2E8F0] text-[#2D3748] hover:bg-[#FF5F5A] hover:text-white'
          }`}
          title={showTeamAreas ? 'Hide team areas' : 'Show team areas'}
          aria-pressed={showTeamAreas}
          style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)' }}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z" />
            <path d="M9 3v15" />
            <path d="M15 6v15" />
          </svg>
          {showTeamAreas ? 'Hide areas' : 'Show team areas'}
        </button>
      )}

      {/* GPS Locate Button */}
      {userPosition && (
        <button
          onClick={handleLocateMe}
          className="absolute bottom-6 right-6 w-12 h-12 bg-white hover:bg-[#FF5F5A] border-2 border-[#E2E8F0] rounded-full shadow-lg flex items-center justify-center text-[#FF5F5A] hover:text-white transition-all duration-200 hover:scale-110 active:scale-95 z-20"
          title="Center on my location"
          style={{ boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)' }}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polygon points="3 11 22 2 13 21 11 13 3 11" />
          </svg>
        </button>
      )}
      
      {/* Drawing Instructions */}
      {assignmentMode === 'territory' && (
        <div className="absolute top-4 left-1/2 transform -translate-x-1/2 bg-purple-500 text-white px-6 py-3 rounded-lg shadow-lg z-10">
          <p className="text-sm font-medium">
            🖊️ Click and drag to draw territory • Release to select leads
          </p>
        </div>
      )}

      {/* Manual Selection Instructions */}
      {assignmentMode === 'manual' && (
        <div className="absolute top-4 left-1/2 transform -translate-x-1/2 bg-blue-500 text-white px-6 py-3 rounded-lg shadow-lg z-10">
          <p className="text-sm font-medium">
            👆 Click leads to select • {selectedLeadIdsForAssignment.length} selected
          </p>
        </div>
      )}

      {/* Add Lead Modal */}
      {dropPinLocation && (
        <AddLeadModal
          isOpen={showAddLeadModal}
          onClose={() => {
            setShowAddLeadModal(false);
            setDropPinLocation(null);
            if (tempPinRef.current) {
              tempPinRef.current.remove();
              tempPinRef.current = null;
            }
          }}
          onSave={handleSaveDroppedLead}
          initialAddress={dropPinAddress.address}
          initialCity={dropPinAddress.city}
          initialState={dropPinAddress.state}
          initialZip={dropPinAddress.zip}
          lat={dropPinLocation.lat}
          lng={dropPinLocation.lng}
        />
      )}
    </div>
  );
}

// Helper function to check if point is inside polygon
function isPointInPolygon(point: L.LatLng, polygon: L.LatLng[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lat, yi = polygon[i].lng;
    const xj = polygon[j].lat, yj = polygon[j].lng;
    
    const intersect = ((yi > point.lng) !== (yj > point.lng))
        && (point.lat < (xj - xi) * (point.lng - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

// Map Lucide icon names to unicode characters for map markers
const ICON_TO_UNICODE: Record<string, string> = {
  'circle': '●',
  'target': '◆',
  'home': '🏠',
  'star': '★',
  'x-circle': '✗',
  'check-circle': '✓',
  'calendar': '📅',
  'phone': '📞',
  'mail': '✉',
  'user': '👤',
  'users': '👥',
  'clock': '🕐',
  'alert-circle': '⚠',
  'help-circle': '?',
  'thumbs-up': '👍',
  'thumbs-down': '👎',
  'flag': '🚩',
  'bookmark': '🔖',
  'heart': '❤',
  'map-pin': '📍',
  'door-open': '🚪',
  'door-closed': '🚪',
  'bell': '🔔',
  'message-square': '💬',
  'file-text': '📄',
  'clipboard': '📋',
  'dollar-sign': '💰',
  'zap': '⚡',
  'sun': '☀',
  'cloud': '☁',
  'umbrella': '☂',
  'car': '🚗',
  'truck': '🚚',
  'building': '🏢',
  'briefcase': '💼',
  'coffee': '☕',
  'gift': '🎁',
  'shield': '🛡',
  'lock': '🔒',
  'unlock': '🔓',
  'key': '🔑',
  'trash': '🗑',
  'archive': '📦',
  'ban': '🚫',
  'slash': '⃠',
  'minus-circle': '⊖',
  'plus-circle': '⊕',
  'info': 'ℹ',
  'x': '✕',
  'check': '✓',
  'arrow-right': '→',
  'arrow-left': '←',
};

function createMutedHistoricalIcon(disposition: Disposition | undefined, zoom: number): L.DivIcon {
  let size = 30;
  let showIcon = true;
  if (zoom < 12) {
    size = 7;
    showIcon = false;
  } else if (zoom < 14) {
    size = 13;
    showIcon = false;
  } else if (zoom < 16) {
    size = 20;
  }

  const color = '#9CA3AF';
  const icon = disposition ? (ICON_TO_UNICODE[disposition.icon] || '●') : '●';

  if (zoom < 14) {
    const html = `<div style="width:${size}px;height:${size}px;background:${color};border:1px solid #6B7280;border-radius:50%;opacity:0.8;box-shadow:0 1px 2px rgba(0,0,0,0.2);"></div>`;
    return L.divIcon({
      html,
      className: 'custom-marker historical-pin',
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -size / 2],
    });
  }

  const fontSize = showIcon ? size * 0.45 : 0;
  const html = `
    <div style="width:${size}px;height:${size}px;background:${color};border:2px solid #6B7280;border-radius:50% 50% 50% 0;transform:rotate(-45deg);opacity:0.82;box-shadow:0 2px 4px rgba(0,0,0,0.25);display:flex;align-items:center;justify-content:center;">
      ${showIcon ? `<span style="transform:rotate(45deg);color:#F9FAFB;font-size:${fontSize}px;font-weight:bold;">${icon}</span>` : ''}
    </div>
  `;
  return L.divIcon({
    html,
    className: 'custom-marker historical-pin',
    iconSize: [size, size],
    iconAnchor: [size / 2, size],
    popupAnchor: [0, -size],
  });
}

function escapePopupText(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createCustomIcon(
  lead: Lead,
  users: User[],
  viewMode: 'map' | 'assignments' | 'territory',
  solarCategory: string | undefined,
  status: string,
  isSelected: boolean,
  isClaimedByMe: boolean,
  canClaim: boolean,
  isClaimed: boolean,
  isSelectedForAssignment: boolean = false,
  disposition?: Disposition,
  zoom: number = 12,
  tags?: string[],
  display?: PinDisplay
): L.DivIcon {
  // Other reps' past Appointment Set / Sold pins. Own pins never take this path.
  if (lead.historicalTerritoryPin) {
    return createMutedHistoricalIcon(disposition, zoom);
  }

  // Customer pins (installed sales/customers)
  const leadType = (lead.leadType === 'sale' ? 'customer' : lead.leadType) || 'prospect';
  const isCustomerPin = leadType === 'customer';

  // Check if this is a manually-added lead (red pins)
  const isManuallyAdded = lead.source === 'manually-added';
  
  // Check if this is a homeowner/home-data lead (subtle gray pins)
  const isHomeownerLead = tags && (tags.includes('homeowner') || tags.includes('home-data'));
  
  // Zoom-based sizing
  // Zoom < 12: Simple dots (8px)
  // Zoom 12-14: Small pins (16px)
  // Zoom 14-16: Medium pins (24px)
  // Zoom > 16: Full pins (36px)
  let baseSize = 36;
  let showIcon = true;
  
  if (zoom < 12) {
    baseSize = 8;
    showIcon = false;
  } else if (zoom < 14) {
    baseSize = 16;
    showIcon = false;
  } else if (zoom < 16) {
    baseSize = 24;
    showIcon = true;
  }

  // Manual pins with dispositions should always show an icon/emoji
  if (isManuallyAdded && disposition) {
    showIcon = true;
    baseSize = Math.max(baseSize, 18);
  }
  
  // Homeowner leads are 70% smaller (more subtle)
  if (isHomeownerLead) {
    baseSize = Math.round(baseSize * 0.7);
  }
  
  const size = isSelected ? baseSize * 1.2 : baseSize;
  
  // For simple dots (zoomed out), use circles instead of teardrops
  const isSimpleDot = zoom < 14;

  // Customer pins: always smiley marker, smaller + non-disposition
  if (isCustomerPin) {
    const customerSize = Math.max(10, Math.round(size * 0.75));
    const html = `
      <div style="width:${customerSize}px;height:${customerSize}px;background:white;border:2px solid #10b981;border-radius:9999px;box-shadow:0 3px 6px rgba(0,0,0,0.25);display:flex;align-items:center;justify-content:center;">
        <span style="font-size:${Math.round(customerSize * 0.55)}px;line-height:1;">🙂</span>
      </div>
    `;
    return L.divIcon({ html, className: 'custom-marker', iconSize: [customerSize, customerSize], iconAnchor: [customerSize / 2, customerSize / 2], popupAnchor: [0, -customerSize / 2] });
  }
  
  const solarColors: Record<string, string> = {
    great: '#10b981',
    good: '#3b82f6',
    solid: '#f59e0b',
  };
  
  // Manually-added leads: red pin (stands out from all other leads)
  // Homeowner leads: gray pin with solar rating as border color
  let color: string;
  let border: string;
  
  if (isManuallyAdded) {
    // Red pin for manually-added leads (via map pin drop)
    color = '#FF5F5A'; // Bright red
    
    if (isSelectedForAssignment) {
      border = '3px solid #8b5cf6'; // Purple for assignment
    } else if (isSelected) {
      border = '3px solid white';
    } else if (isSimpleDot) {
      border = 'none';
    } else {
      border = '3px solid white'; // Thicker white border to stand out
    }
  } else if (isHomeownerLead) {
    // Gray pin body for homeowner/home-data leads
    color = '#6b7280';
    
    // Solar rating determines border color
    const solarBorderColor = solarCategory ? solarColors[solarCategory] : undefined;
    
    if (isSelectedForAssignment) {
      border = '3px solid #8b5cf6'; // Purple for assignment
    } else if (isSelected) {
      border = '2px solid white';
    } else if (solarBorderColor) {
      border = `3px solid ${solarBorderColor}`; // Solar rating color border!
    } else if (isSimpleDot) {
      border = 'none';
    } else {
      border = '2px solid #9ca3af'; // Light gray border if no solar data
    }
  } else {
    // In assignments view: show territory colors
    // In map view: show solar/disposition/status colors
    let territoryColor: string | undefined;
    
    if (viewMode === 'assignments') {
      const assignedUser = lead.assignedTo ? users.find(u => u.id === lead.assignedTo) : null;
      const claimedUser = lead.claimedBy ? users.find(u => u.id === lead.claimedBy) : null;
      territoryColor = assignedUser?.color || claimedUser?.color;
      // Territory mode: color by the effective owner(s), not the stale stamp.
      if (display?.ownerColor) territoryColor = display.ownerColor;
    }
    
    // Solar data leads (or no tags): colorful pins as before.
    // House for Sale keeps its sky pin so it stays distinct from Go Back / solar colors.
    const preferDispositionColor = disposition?.id === 'house-for-sale';
    color = territoryColor
      || (display?.expGoBack ? EXP_GO_BACK.color : undefined)
      || (preferDispositionColor ? disposition?.color : undefined)
      || (solarCategory ? solarColors[solarCategory] : undefined)
      || disposition?.color 
      || (STATUS_COLORS as Record<string, string>)[status] 
      || '#6b7280';
    
    border = isSelectedForAssignment 
      ? '3px solid #8b5cf6'
      : isSelected 
      ? '2px solid white' 
      : isSimpleDot ? 'none' : '2px solid white';
  }
  
  const opacity = isClaimed && !canClaim ? 0.7 : 1;
  
  // Use disposition icon if available, otherwise fallback to default
  const icon = display?.expGoBack
    ? EXP_GO_BACK.icon
    : disposition 
    ? (ICON_TO_UNICODE[disposition.icon] || '●')
    : '●';
  
  // Simple dot for zoomed out
  if (isSimpleDot) {
    const html = `
      <div style="width:${size}px;height:${size}px;background:${color};border:${border};border-radius:50%;opacity:${opacity};box-shadow:0 2px 4px rgba(0,0,0,0.2);"></div>
    `;
    return L.divIcon({ html, className: 'custom-marker', iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] });
  }
  
  // Teardrop pin for zoomed in
  const fontSize = showIcon ? size * 0.5 : 0;
  const iconDisplay = showIcon ? icon : '';
  
  const html = `
    <div style="width:${size}px;height:${size}px;background:${color};border:${border};border-radius:50% 50% 50% 0;transform:rotate(-45deg);opacity:${opacity};box-shadow:0 3px 6px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;">
      ${showIcon ? `<span style="transform:rotate(45deg);color:white;font-size:${fontSize}px;font-weight:bold;">${iconDisplay}</span>` : ''}
    </div>
  `;

  return L.divIcon({ html, className: 'custom-marker', iconSize: [size, size], iconAnchor: [size / 2, size], popupAnchor: [0, -size] });
}

function isPersistentPinPopup(lead: Lead): boolean {
  return lead.historicalTerritoryPin === true || isAppointmentSetOrSoldLead(lead);
}

function pastPinDetailHtml(lead: Lead, alreadyShown?: string): string {
  if (!isPersistentPinPopup(lead)) return '';
  // The status badge already shows this label. Skip a second copy of it.
  const shown = alreadyShown?.trim();
  return pastPinPopupLines(lead)
    .filter((line) => line !== shown)
    .map((line) => `<p style="margin:8px 0 0 0;font-size:12px;color:#4b5563;">${escapePopupText(line)}</p>`)
    .join('');
}

function createPopupContent(lead: Lead, display?: PinDisplay): string {
  if (lead.historicalTerritoryPin) {
    const statusLabel = STATUS_LABELS[lead.status] || lead.disposition || lead.status || 'Past pin';
    return `
      <div data-pin-id="${escapePopupText(lead.id)}" style="padding:8px;font-family:system-ui,-apple-system,sans-serif;">
        <div style="display:inline-block;margin:0 0 8px 0;padding:2px 8px;background:#F3F4F6;color:#4B5563;border-radius:9999px;font-size:11px;font-weight:700;letter-spacing:0.02em;">PAST PIN</div>
        <h3 style="margin:0 0 8px 0;font-size:16px;font-weight:600;color:#374151;">${escapePopupText(lead.name)}</h3>
        <p style="margin:0 0 4px 0;font-size:14px;color:#4b5563;">${escapePopupText(lead.address)}</p>
        <p style="margin:0 0 12px 0;font-size:12px;color:#6b7280;">${escapePopupText(lead.city)}, ${escapePopupText(lead.state)} ${escapePopupText(lead.zip)}</p>
        <div style="display:inline-block;padding:4px 10px;background:#E5E7EB;color:#4B5563;border-radius:9999px;font-size:12px;font-weight:600;">${escapePopupText(statusLabel)}</div>
        ${pastPinDetailHtml(lead, statusLabel)}
        <p style="margin:8px 0 0 0;font-size:11px;color:#6b7280;">Another rep already set or sold this door. Shown because it is inside your territory.</p>
      </div>
    `;
  }

  const leadType = (lead.leadType === 'sale' ? 'customer' : lead.leadType) || 'prospect';
  if (leadType === 'customer') {
    const name = (lead.customerFirstName || lead.customerLastName)
      ? `${lead.customerFirstName || ''} ${lead.customerLastName || ''}`.trim()
      : (lead.name || 'Customer');

    return `
      <div style="padding:8px;font-family:system-ui,-apple-system,sans-serif;">
        <h3 style="margin:0 0 8px 0;font-size:16px;font-weight:600;color:#1f2937;">🙂 ${name}</h3>
        <p style="margin:0 0 4px 0;font-size:14px;color:#4b5563;">${lead.address}</p>
        <p style="margin:0 0 12px 0;font-size:12px;color:#6b7280;">${lead.city}, ${lead.state} ${lead.zip || ''}</p>
        <div style="font-size:12px;color:#4b5563;">
          ${lead.soldByName ? `<div><strong>Sales Rep:</strong> ${lead.soldByName}</div>` : ''}
          ${lead.setByName ? `<div><strong>FMA:</strong> ${lead.setByName}</div>` : ''}
        </div>
        ${lead.phone ? `<p style="margin:8px 0 0 0;font-size:13px;color:#4b5563;">📞 ${lead.phone}</p>` : ''}
      </div>
    `;
  }

  const expGoBack = display?.expGoBack === true;
  const statusColor = expGoBack ? EXP_GO_BACK.color : STATUS_COLORS[lead.status] || '#6b7280';
  const statusLabel = expGoBack ? EXP_GO_BACK.label : STATUS_LABELS[lead.status] || lead.disposition || lead.status;
  const ownerLine = display?.ownerNames?.length
    ? `<p style="margin:8px 0 0 0;font-size:12px;color:#4b5563;">Owner${display.ownerNames.length > 1 ? 's' : ''}: ${escapePopupText(display.ownerNames.join(', '))}</p>`
    : '';
  
  return `
    <div data-pin-id="${escapePopupText(lead.id)}" style="padding:8px;font-family:system-ui,-apple-system,sans-serif;">
      <h3 style="margin:0 0 8px 0;font-size:16px;font-weight:600;color:#1f2937;">${escapePopupText(lead.name)}</h3>
      <p style="margin:0 0 4px 0;font-size:14px;color:#4b5563;">${escapePopupText(lead.address)}</p>
      <p style="margin:0 0 12px 0;font-size:12px;color:#6b7280;">${escapePopupText(lead.city)}, ${escapePopupText(lead.state)} ${escapePopupText(lead.zip)}</p>
      <div style="display:inline-block;padding:4px 10px;background:${statusColor}20;color:${statusColor};border-radius:9999px;font-size:12px;font-weight:500;">${escapePopupText(statusLabel)}</div>
      ${pastPinDetailHtml(lead, statusLabel)}
      ${ownerLine}
      ${lead.phone ? `<p style="margin:8px 0 0 0;font-size:13px;color:#4b5563;">📞 ${escapePopupText(lead.phone)}</p>` : ''}
    </div>
  `;
}

function createRouteNumberIcon(order: number): L.DivIcon {
  const size = 36;
  const html = `
    <div style="width:${size}px;height:${size}px;background:#3b82f6;border:3px solid white;border-radius:50%;box-shadow:0 3px 6px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;">
      <span style="color:white;font-size:16px;font-weight:bold;">${order}</span>
    </div>
  `;
  return L.divIcon({ html, className: 'route-marker', iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

function createRoutePopupContent(wp: RouteWaypoint): string {
  return `
    <div style="padding:8px;font-family:system-ui,-apple-system,sans-serif;">
      <div style="margin:0 0 8px 0;font-size:18px;font-weight:600;color:#1f2937;">Stop #${wp.order}</div>
      <h3 style="margin:0 0 4px 0;font-size:16px;font-weight:600;color:#1f2937;">${wp.lead.name}</h3>
      <p style="margin:0 0 4px 0;font-size:14px;color:#4b5563;">${wp.lead.address}</p>
      <p style="margin:0 0 8px 0;font-size:12px;color:#6b7280;">${wp.lead.city}, ${wp.lead.state} ${wp.lead.zip}</p>
      ${wp.lead.estimatedBill ? `<p style="margin:0 0 8px 0;font-size:14px;color:#3b82f6;font-weight:500;">$${wp.lead.estimatedBill}/mo</p>` : ''}
      ${wp.lead.solarScore ? `<div style="display:inline-block;padding:4px 10px;background:#3b82f620;color:#3b82f6;border-radius:9999px;font-size:12px;font-weight:500;">☀️ Solar Score: ${wp.lead.solarScore}</div>` : ''}
    </div>
  `;
}

function createActivityMarkerIcon(order: number, color: string): L.DivIcon {
  const size = 32;
  const html = `
    <div style="width:${size}px;height:${size}px;background:${color};border:3px solid white;border-radius:50%;box-shadow:0 3px 6px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;">
      <span style="color:white;font-size:14px;font-weight:bold;">${order}</span>
    </div>
  `;
  return L.divIcon({ html, className: 'activity-marker', iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

function createPersonMarkerIcon(color: string): L.DivIcon {
  const size = 24;
  const html = `
    <div style="width:${size}px;height:${size}px;background:${color};border:2px solid white;border-radius:50%;box-shadow:0 2px 4px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="white">
        <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
      </svg>
    </div>
  `;
  return L.divIcon({ html, className: 'person-marker', iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

function createActivityPopupContent(wp: RouteWaypoint, userName: string): string {
  const timeStr = wp.lead.dispositionedAt 
    ? formatTimeEST(wp.lead.dispositionedAt)
    : '';
  
  return `
    <div style="padding:8px;font-family:system-ui,-apple-system,sans-serif;">
      <div style="margin:0 0 8px 0;font-size:16px;font-weight:600;color:#1f2937;">${userName} - Stop #${wp.order}</div>
      ${timeStr ? `<div style="margin:0 0 8px 0;font-size:14px;color:#6b7280;">🕐 ${timeStr} EST</div>` : ''}
      <h3 style="margin:0 0 4px 0;font-size:15px;font-weight:600;color:#1f2937;">${wp.lead.name}</h3>
      <p style="margin:0 0 4px 0;font-size:13px;color:#4b5563;">${wp.lead.address}</p>
      <p style="margin:0 0 8px 0;font-size:12px;color:#6b7280;">${wp.lead.city}, ${wp.lead.state} ${wp.lead.zip}</p>
      ${wp.lead.disposition ? `<div style="display:inline-block;padding:4px 10px;background:#10b98120;color:#10b981;border-radius:9999px;font-size:12px;font-weight:500;">${wp.lead.disposition}</div>` : ''}
    </div>
  `;
}
