"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Crosshair, Layers } from "lucide-react";
import { getLocation } from "@/app/utils/geolocation";
import type { Place } from "./PlaceSearch";
import { cleanFingerTrace, drawingHint, handleClearance, type ClearanceBox, type DrawingTool } from "./drawing";

/** Controls and pills drawn over the map. A handle must not sit under any of them. */
const MAP_OBSTACLES =
  ".leaflet-control-zoom, .rt-north, .rt-map-actions, .rt-map-hint, .rt-pan-draw, .rt-map-message, .rt-map-drawing-tools";

/** How long after a drawing tap a stray compatibility click is swallowed. */
export const GHOST_CLICK_MS = 350;

/**
 * A touch tap that places a corner fires pointerup first and the compatibility
 * click afterwards, hit-tested again. When that tap closes the boundary the
 * sheet opens in the same frame, so the click would land on whatever the sheet
 * shows there ("Redraw boundary", "Redraw"). Swallow, in the capture phase, a
 * click outside the map that arrives within GHOST_CLICK_MS of the tap. A new
 * pointerdown (a real second tap) disarms the guard at once.
 */
export function swallowGhostClick(map: HTMLElement, ms = GHOST_CLICK_MS) {
  const started = performance.now();
  const stop = () => {
    window.removeEventListener("click", click, true);
    window.removeEventListener("pointerdown", stop, true);
    clearTimeout(timer);
  };
  const click = (event: MouseEvent) => {
    if (performance.now() - started > ms) return stop();
    if (event.target instanceof Node && map.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    stop();
  };
  window.addEventListener("click", click, true);
  window.addEventListener("pointerdown", stop, true);
  const timer = setTimeout(stop, ms);
  return stop;
}

function brandPaint(token: string, fallback: string) {
  const theme = document.querySelector(".raydar-mobile");
  const value = theme ? getComputedStyle(theme).getPropertyValue(token).trim() : "";
  return value || fallback;
}
import { FIT_TOP_188, frameNearbyZoom, hintClearanceShift, labelObstacleRoot, labelOffset, outlineColor, paddingCenterShift, placeOutlineLabels, shouldFitNearby } from "./requests/nearby";
import type { TerritoryPoint } from "@/app/types/territory";
import type {
  ManagedTerritory,
  TerritoryCandidate,
} from "@/app/utils/territoryManager";

type Props = {
  territories: ManagedTerritory[];
  selectedId: string;
  drawing: boolean;
  drawingTool: DrawingTool;
  searchPlace: Place | null;
  onDraw: (points: TerritoryPoint[]) => void;
  points: TerritoryPoint[];
  candidates: TerritoryCandidate[];
  onPoint: (p: TerritoryPoint) => void;
  onEdit: (points: TerritoryPoint[]) => void;
  onSelect: (id: string) => void;
  /** Sheet height in CSS pixels. fitBounds keeps the polygon above it. */
  bottomInset?: number;
  /** False while the phone sheet is folded. Reopening re-checks the closed boundary's handles. */
  sheetOpen?: boolean;
  /** Territory the new boundary overlaps. Drawn so the conflict is visible before the form opens. */
  overlapId?: string;
  mapMessage?: string;
  /** True after the rep closes a boundary. One pan, then no automatic moves. */
  boundaryClosed?: boolean;
  /** Other reps' areas. Outlines and owner names only. Never handles, never selectable. */
  basemap?: ManagedTerritory[];
  /** Skip the first fit of every loaded area. The request screen fits neighbors once instead. */
  deferInitialFit?: boolean;
  /** Own area plus neighbor rings. Framed once when they arrive, and again when nonce changes. */
  nearby?: { token: string; nonce: number; tracing: boolean; own: TerritoryPoint[]; neighbors: TerritoryPoint[][] } | null;
  /** Visible bottom chrome in CSS pixels. The fit reads it once chrome is ready. */
  chrome?: number;
  chromeReady?: boolean;
  onPanChange?: (pan: boolean) => void;
  onStatus?: (message: string) => void;
};
export default function TerritoryMap(props: Props) {
  const root = useRef<HTMLDivElement>(null),
    map = useRef<L.Map | null>(null);
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  }, [props]);
  const [satellite, setSatellite] = useState(true),
    [message, setMessage] = useState("");
  const base = useRef<L.LayerGroup | null>(null),
    overlays = useRef<L.LayerGroup | null>(null),
    draft = useRef<L.LayerGroup | null>(null);
  const [panMode, setPanMode] = useState(false);
  const firstFit = useRef(false),
    selectedFit = useRef("");
  /** A clearance decision was computed for the current closed boundary. */
  const didPan = useRef(false);
  /** The one settle re-check (after the sheet inset changes) has run. */
  const settled = useRef(false);
  const panInset = useRef(0);
  /** The rep dragged, zoomed or moved a handle after the close. No more automatic moves. */
  const handsOff = useRef(false);
  const closed = useRef(false);
  /** True while this component moves the map itself, so it is not mistaken for the rep. */
  const ownMove = useRef(false);
  const userMoved = useRef(false);
  const fittedNearby = useRef("");
  const nearbyNonce = useRef(0);
  const chromeRef = useRef(0);
  const basemapLabels = useRef<{ id: string; polygon: L.Polygon; name: string }[]>([]);
  const refreshLabelsRef = useRef<() => void>(() => {});
  const lastPlace = useRef<Place | null>(null);
  const sheetWasOpen = useRef(props.sheetOpen !== false);
  const inset = props.bottomInset || 0;
  function fitOptions(maxZoom: number, base = 24): L.FitBoundsOptions {
    return {
      paddingTopLeft: [base, base],
      paddingBottomRight: [base, base + inset],
      animate: false,
      maxZoom,
    };
  }
  useEffect(() => {
    if (!root.current) return;
    const m = L.map(root.current, {
      zoomControl: false,
      preferCanvas: true,
      attributionControl: true,
    }).setView([43.1566, -77.6088], 13);
    map.current = m;
    L.control.zoom({ position: "topleft" }).addTo(m);
    base.current = L.layerGroup().addTo(m);
    overlays.current = L.layerGroup().addTo(m);
    draft.current = L.layerGroup().addTo(m);
    // Use the original pointer gesture for corner taps; synthesized touch clicks
    // can be swallowed when switching away from freehand drawing.
    const container = root.current;
    let tap: { id: number; x: number; y: number } | null = null;
    const pointerDown = (e: PointerEvent) => {
      tap = null;
      if (!e.isPrimary) {
        return;
      }
      if (
        e.button !== 0 ||
        (e.target as HTMLElement).closest(".leaflet-control, .rt-edit-corner")
      )
        return;
      tap = { id: e.pointerId, x: e.clientX, y: e.clientY };
    };
    const pointerMove = (e: PointerEvent) => {
      if (
        tap &&
        e.pointerId === tap.id &&
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8
      )
        tap = null;
    };
    const pointerEnd = (e: PointerEvent) => {
      const wasTap =
        tap &&
        e.pointerId === tap.id &&
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 8;
      tap = null;
      if (
        !wasTap ||
        e.type === "pointercancel" ||
        !propsRef.current.drawing ||
        propsRef.current.drawingTool === "freehand"
      )
        return;
      const point = m.mouseEventToContainerPoint(e),
        size = m.getSize();
      if (point.x < 0 || point.y < 0 || point.x > size.x || point.y > size.y)
        return;
      const ll = m.containerPointToLatLng(point);
      swallowGhostClick(container);
      propsRef.current.onPoint({ lat: ll.lat, lng: ll.lng });
    };
    container.addEventListener("pointerdown", pointerDown, true);
    container.addEventListener("pointermove", pointerMove, true);
    container.addEventListener("pointerup", pointerEnd, true);
    container.addEventListener("pointercancel", pointerEnd, true);
    const observer = new ResizeObserver(() => {
      m.invalidateSize();
      refreshLabelsRef.current();
    });
    observer.observe(root.current);
    const noteUserMove = () => {
      if (ownMove.current) return;
      userMoved.current = true;
      if (closed.current) handsOff.current = true;
    };
    m.on("dragstart", noteUserMove);
    m.on("zoomstart", noteUserMove);
    m.on("moveend", () => refreshLabelsRef.current());
    return () => {
      observer.disconnect();
      container.removeEventListener("pointerdown", pointerDown, true);
      container.removeEventListener("pointermove", pointerMove, true);
      container.removeEventListener("pointerup", pointerEnd, true);
      container.removeEventListener("pointercancel", pointerEnd, true);
      m.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    if (props.drawing) map.current?.doubleClickZoom.disable();
    else map.current?.doubleClickZoom.enable();
  }, [props.drawing]);
  useEffect(() => {
    const m = map.current,
      container = root.current;
    if (
      !m ||
      !container ||
      !props.drawing ||
      props.drawingTool !== "freehand" ||
      panMode
    )
      return;
    m.dragging.disable();
    m.touchZoom.disable();
    m.scrollWheelZoom.disable();
    m.boxZoom.disable();
    container.style.touchAction = "none";
    let samples: L.Point[] = [],
      pointer: number | null = null;
    const stroke = L.polyline([], {
      color: "#F0BC18",
      weight: 3,
      interactive: false,
    }).addTo(m);
    function collect(e: PointerEvent) {
      const p = m!.mouseEventToContainerPoint(e);
      const rect = container!.getBoundingClientRect();
      if (p.x < 0 || p.y < 0 || p.x > rect.width || p.y > rect.height) return;
      if (!samples.length || p.distanceTo(samples[samples.length - 1]) >= 4) {
        samples.push(p);
        // Bound work while retaining the entire traced shape.
        if (samples.length > 1600)
          samples = samples.filter((_, i) => i % 2 === 0);
        stroke.setLatLngs(samples.map((p) => m!.containerPointToLatLng(p)));
      }
    }
    function down(e: PointerEvent) {
      if (
        e.button !== 0 ||
        !e.isPrimary ||
        pointer !== null ||
        (e.target as HTMLElement).closest(".leaflet-control, .rt-edit-corner")
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      pointer = e.pointerId;
      samples = [];
      container!.setPointerCapture(pointer);
      collect(e);
    }
    function move(e: PointerEvent) {
      if (e.pointerId === pointer) {
        e.preventDefault();
        collect(e);
      }
    }
    function end(e: PointerEvent) {
      if (e.pointerId !== pointer) return;
      if (e.type !== "pointercancel") {
        collect(e);
        let simplified = L.LineUtil.simplify(cleanFingerTrace(samples).map(p=>L.point(p.x,p.y)), 3);
        if (simplified.length > 80)
          simplified = Array.from(
            { length: 80 },
            (_, i) => simplified[Math.floor((i * (simplified.length - 1)) / 79)]
          );
        if (simplified.length >= 3) {
          swallowGhostClick(container!);
          propsRef.current.onDraw(
            simplified.map((p) => {
              const ll = m!.containerPointToLatLng(p);
              return { lat: ll.lat, lng: ll.lng };
            })
          );
        } else
          setMessage(
            "Draw a larger boundary, then lift your finger to finish."
          );
      }
      pointer = null;
      stroke.setLatLngs([]);
      if (container!.hasPointerCapture(e.pointerId))
        container!.releasePointerCapture(e.pointerId);
    }
    container.addEventListener("pointerdown", down, true);
    container.addEventListener("pointermove", move);
    container.addEventListener("pointerup", end);
    container.addEventListener("pointercancel", end);
    return () => {
      container.removeEventListener("pointerdown", down, true);
      container.removeEventListener("pointermove", move);
      container.removeEventListener("pointerup", end);
      container.removeEventListener("pointercancel", end);
      stroke.remove();
      container.style.touchAction = "";
      m.dragging.enable();
      m.touchZoom.enable();
      m.scrollWheelZoom.enable();
      m.boxZoom.enable();
    };
  }, [props.drawing, props.drawingTool, panMode]);
  useEffect(() => {
    const p = props.searchPlace,
      m = map.current;
    // Fit only when the searched place itself changes. A later sheet resize must
    // not re-fit and undo the closed-boundary pan.
    if (!p || !m || p === lastPlace.current) return;
    lastPlace.current = p;
    if (p.bounds)
      m.fitBounds(p.bounds, fitOptions(15));
    else m.setView([p.lat, p.lng], 14, { animate: false });
    firstFit.current = true;
  }, [props.searchPlace]);
  useEffect(() => {
    if (!base.current) return;
    base.current.clearLayers();
    const tiles = L.tileLayer(
      satellite
        ? "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
        : "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      {
        maxZoom: 20,
        maxNativeZoom: satellite ? 19 : 19,
        attribution: satellite
          ? "Tiles © Esri, Maxar, Earthstar Geographics"
          : "© OpenStreetMap contributors",
      }
    );
    tiles.on("tileerror", () =>
      setMessage(
        "Some map imagery could not load. Check your connection or switch map view."
      )
    );
    tiles.on("load", () => setMessage(""));
    base.current.addLayer(tiles);
    if (satellite)
      base.current.addLayer(
        L.tileLayer(
          "https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}",
          { maxZoom: 20, maxNativeZoom: 19 }
        )
      );
  }, [satellite]);
  useEffect(() => {
    if (!overlays.current || !map.current) return;
    overlays.current.clearLayers();
    const labels: { id: string; polygon: L.Polygon; name: string }[] = [];
    (props.basemap || []).forEach((t) => {
      if (t.polygon.length < 3 || !t.userName) return;
      const polygon = L.polygon(
        t.polygon.map((p) => [p.lat, p.lng]),
        { color: outlineColor(t.userColor || "#476E88"), weight: 2, fillOpacity: 0.12, interactive: false }
      );
      polygon.bindTooltip(t.userName, { permanent: true, direction: "center", className: "rt-owner-label", opacity: 1, interactive: false });
      overlays.current!.addLayer(polygon);
      labels.push({ id: t.id, polygon, name: t.userName });
    });
    basemapLabels.current = labels;
    props.territories.forEach((t) => {
      if (t.polygon.length < 3) return;
      const polygon = L.polygon(
        t.polygon.map((p) => [p.lat, p.lng]),
        {
          color: t.id === props.overlapId ? brandPaint("--rm-accent", "#F0BC18") : t.userColor,
          fillColor: t.id === props.overlapId ? brandPaint("--rm-primary", "#476E88") : undefined,
          weight: t.id === props.selectedId || t.id === props.overlapId ? 4 : 2,
          fillOpacity: t.id === props.overlapId ? 0.28 : t.id === props.selectedId ? 0.2 : 0.07,
          bubblingMouseEvents: false,
          interactive: !props.drawing,
        }
      );
      const label = document.createElement("span");
      label.textContent = `${t.name} · ${t.userName}`;
      polygon.bindTooltip(label, { sticky: true });
      polygon.on("click", () => propsRef.current.onSelect(t.id));
      overlays.current!.addLayer(polygon);
    });
    const t = props.territories.find((t) => t.id === props.selectedId);
    if (t && selectedFit.current !== t.id && !props.drawing) {
      selectedFit.current = t.id;
      map.current.fitBounds(
        L.latLngBounds(t.polygon.map((p) => [p.lat, p.lng])),
        fitOptions(17, 42)
      );
      firstFit.current = true;
    } else if (!props.deferInitialFit && !firstFit.current && props.territories.length) {
      const points = props.territories.flatMap((t) =>
        t.polygon.map((p) => L.latLng(p.lat, p.lng))
      );
      if (points.length)
        map.current.fitBounds(L.latLngBounds(points), fitOptions(15, 32));
      firstFit.current = true;
    }
    if (!props.selectedId) selectedFit.current = "";
    refreshLabelsRef.current();
  }, [props.territories, props.basemap, props.selectedId, props.drawing, props.overlapId, inset, props.deferInitialFit]);
  useEffect(() => {
    if (!draft.current) return;
    draft.current.clearLayers();
    const coords = props.points.map((p) => L.latLng(p.lat, p.lng));
    const outline = coords.length > 1 ? (coords.length > 2
          ? L.polygon(coords, {
              color: "#F0BC18",
              weight: 3,
              fillOpacity: 0.12,
              smoothFactor: 0,
              interactive: false,
            })
          : L.polyline(coords, {
              color: "#F0BC18",
              weight: 3,
              smoothFactor: 0,
              interactive: false,
            })) : null;
    if (outline) draft.current.addLayer(outline);
    coords.forEach((p, i) => {
      const marker = L.marker(p, { draggable: true, title: `Move boundary point ${i + 1}`, alt: `Boundary point ${i + 1}`, icon:L.divIcon({
        className:'rt-edit-corner',html:'<span aria-hidden="true"></span>',iconSize:[44,44],iconAnchor:[22,22],
      }) });
      marker.on('dragstart',()=>{ if (closed.current) handsOff.current = true; });
      marker.on('drag',()=>{ const live = coords.map((point,index)=>index===i?marker.getLatLng():point); outline?.setLatLngs(live); });
      marker.on('dragend',()=>{
        const ll=marker.getLatLng();
        propsRef.current.onEdit(propsRef.current.points.map((point,index)=>index===i?{lat:ll.lat,lng:ll.lng}:point));
      });
      draft.current!.addLayer(marker);
    });
    props.candidates.slice(0,2000).forEach((p) =>
      draft.current!.addLayer(
        L.circleMarker([p.lat, p.lng], {
          radius: 4,
          color: p.eligible ? "#476E88" : "#83919a",
          weight: 1,
          fillColor: p.eligible ? "#F0BC18" : "#fff",
          fillOpacity: 0.95,
          interactive: false,
        })
      )
    );
  }, [props.points, props.candidates, props.drawingTool, inset]);
  useEffect(() => {
    propsRef.current.onPanChange?.(panMode);
  }, [panMode]);
  useEffect(() => {
    propsRef.current.onStatus?.(message);
  }, [message]);
  // A closed (or overlap-rejected) boundary gets one clearance move so every
  // handle can be reached above the open sheet. This runs in the same commit
  // that opened the sheet (no CSS transition, so its layout is final), using
  // this render's points. When the measured sheet inset settles afterwards, the
  // clearance is checked once more; that only moves if a handle is still covered.
  useLayoutEffect(() => {
    closed.current = !!props.boundaryClosed;
    const open = props.sheetOpen !== false;
    const reopened = open && !sheetWasOpen.current;
    sheetWasOpen.current = open;
    if (!props.boundaryClosed) {
      didPan.current = false;
      settled.current = false;
      handsOff.current = false;
      return;
    }
    if (handsOff.current || props.points.length < 3) return;
    // The sheet came back over a closed (or overlap-rejected) boundary. Check
    // once more; this only moves when a handle is covered again, and never after
    // the rep moved the map or a handle (handsOff above).
    if (reopened && didPan.current) {
      clearClosedBoundary(props.points);
      return;
    }
    if (!didPan.current) {
      if (clearClosedBoundary(props.points)) {
        didPan.current = true;
        panInset.current = inset;
      }
      return;
    }
    if (!settled.current && panInset.current !== inset) {
      settled.current = true;
      clearClosedBoundary(props.points);
    }
  }, [props.boundaryClosed, props.points, inset, props.sheetOpen]);
  /** Returns true once a clearance decision was computed for these points. */
  function clearClosedBoundary(pts: TerritoryPoint[]): boolean {
    const m = map.current,
      container = root.current;
    if (!m || !container || pts.length < 3 || handsOff.current) return false;
    ownMove.current = true;
    try {
      m.invalidateSize();
      const box = container.getBoundingClientRect();
      if (!box.width || !box.height) return false;
      const local = (rect: DOMRect): ClearanceBox => ({
        left: rect.left - box.left,
        top: rect.top - box.top,
        right: rect.right - box.left,
        bottom: rect.bottom - box.top,
      });
      const visible: ClearanceBox = { left: 0, top: 0, right: box.width, bottom: box.height };
      // On a phone the sheet (and the draw tools above it) overlay the map from
      // below. Their visible top is the bottom of the usable map.
      const shell = container.closest(".rt-shell");
      if (shell && window.matchMedia("(max-width: 900px)").matches) {
        shell.querySelectorAll(".rt-sheet, .rt-sheet-motion .rt-map-drawing-tools").forEach((node) => {
          const rect = node.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const top = rect.top - box.top;
          if (top > 0 && top < visible.bottom) visible.bottom = top;
        });
      }
      const wrap = container.closest(".rt-map-wrap");
      const scope = wrap?.parentElement || wrap;
      const obstacles: ClearanceBox[] = [];
      scope?.querySelectorAll(MAP_OBSTACLES).forEach((node) => {
        if (node.closest(".rt-sheet-motion, .rt-sheet")) return;
        const rect = node.getBoundingClientRect();
        if (rect.width && rect.height) obstacles.push(local(rect));
      });
      const spots = pts.map((point) => m.latLngToContainerPoint([point.lat, point.lng]));
      const decision = handleClearance({
        spots,
        size: { width: box.width, height: box.height },
        visible,
        obstacles,
      });
      if (decision.kind === "pan") m.panBy(L.point(-decision.x, -decision.y), { animate: false });
      else if (decision.kind === "fit")
        m.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng] as [number, number])), {
          paddingTopLeft: decision.paddingTopLeft,
          paddingBottomRight: decision.paddingBottomRight,
          maxZoom: m.getZoom(),
          animate: false,
        });
      return true;
    } finally {
      ownMove.current = false;
    }
  }
  function refreshLabels() {
    const m = map.current;
    const container = root.current;
    if (!m || !container) return;
    const handles = propsRef.current.points.map((point) => {
      const spot = m.latLngToContainerPoint([point.lat, point.lng]);
      return { x: spot.x, y: spot.y };
    });
    const obstacles: { left: number; top: number; right: number; bottom: number }[] = [];
    const host = labelObstacleRoot(container);
    const shell = container.closest(".rt-shell");
    const base = container.getBoundingClientRect();
    const seen = new Set<Element>();
    const collect = (rootNode: Element | null, selector: string) => {
      rootNode?.querySelectorAll(selector).forEach((node) => {
        if (!(node instanceof HTMLElement) || node.classList.contains("is-hidden") || seen.has(node)) return;
        const rect = node.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        seen.add(node);
        obstacles.push({ left: rect.left - base.left, top: rect.top - base.top, right: rect.right - base.left, bottom: rect.bottom - base.top });
      });
    };
    collect(host, ".rt-map-actions button, .rt-north, .rt-pan-draw, .rt-map-hint, .rt-nearby, .leaflet-control-zoom, .leaflet-control-attribution");
    collect(shell, ".rt-map-drawing-tools button");
    const chrome = Math.max(0, propsRef.current.chrome ?? 0);
    const outlines = basemapLabels.current.flatMap((entry) => {
      const bounds = entry.polygon.getBounds();
      if (!bounds.isValid()) return [];
      const nw = m.latLngToContainerPoint(bounds.getNorthWest());
      const se = m.latLngToContainerPoint(bounds.getSouthEast());
      const element = entry.polygon.getTooltip()?.getElement();
      const wasHidden = element?.classList.contains("is-hidden") ?? false;
      if (wasHidden) element?.classList.remove("is-hidden");
      const width = element?.offsetWidth || 0;
      const height = element?.offsetHeight || 0;
      if (wasHidden) element?.classList.add("is-hidden");
      return [{
        id: entry.id,
        name: entry.name,
        width,
        height,
        box: { left: Math.min(nw.x, se.x), top: Math.min(nw.y, se.y), right: Math.max(nw.x, se.x), bottom: Math.max(nw.y, se.y) },
      }];
    });
    const own = propsRef.current.nearby?.own ?? [];
    const origin = own.length
      ? own.reduce((sum, point) => {
          const spot = m.latLngToContainerPoint([point.lat, point.lng]);
          return { x: sum.x + spot.x, y: sum.y + spot.y };
        }, { x: 0, y: 0 })
      : undefined;
    const shapeOf = (points: { lat: number; lng: number }[]) => {
      if (points.length < 3) return null;
      const spots = points.map((point) => m.latLngToContainerPoint([point.lat, point.lng]));
      return {
        left: Math.min(...spots.map((spot) => spot.x)),
        top: Math.min(...spots.map((spot) => spot.y)),
        right: Math.max(...spots.map((spot) => spot.x)),
        bottom: Math.max(...spots.map((spot) => spot.y)),
      };
    };
    const shapes = [
      ...propsRef.current.territories.map((area) => shapeOf(area.polygon)),
      shapeOf(propsRef.current.points),
    ].filter((shape): shape is { left: number; top: number; right: number; bottom: number } => !!shape);
    const placed = placeOutlineLabels({
      outlines,
      handles,
      obstacles,
      shapes,
      viewport: { left: 0, top: 0, right: container.clientWidth, bottom: Math.max(24, container.clientHeight - chrome) },
      origin: origin && own.length ? { x: origin.x / own.length, y: origin.y / own.length } : undefined,
    });
    for (const label of placed) {
      const entry = basemapLabels.current.find((item) => item.id === label.id);
      const tooltip = entry?.polygon.getTooltip();
      const element = tooltip?.getElement();
      if (!tooltip || !entry || !label.box) {
        element?.classList.toggle("is-hidden", true);
        continue;
      }
      const anchor = m.latLngToContainerPoint(entry.polygon.getCenter());
      const [ox, oy] = labelOffset(label.box, { x: anchor.x, y: anchor.y });
      tooltip.options.offset = L.point(ox, oy);
      tooltip.update();
      tooltip.getElement()?.classList.toggle("is-hidden", label.hidden);
    }
  }
  refreshLabelsRef.current = refreshLabels;
  chromeRef.current = props.chrome ?? 0;
  useEffect(() => {
    refreshLabelsRef.current();
  }, [props.chrome, props.points]);
  async function locate() {
    setMessage("Finding your location…");
    try {
      const pos = await getLocation();
      map.current?.setView([pos.coords.latitude, pos.coords.longitude], 16);
      setMessage("");
    } catch {
      setMessage("Location is unavailable. Move the map to your neighborhood.");
    }
  }
  useEffect(() => {
    const m = map.current;
    const nearby = props.nearby;
    if (!m || !props.chromeReady || !nearby || nearby.own.length < 3) return;
    if (nearby.tracing && nearby.nonce === nearbyNonce.current) {
      fittedNearby.current = nearby.token;
      return;
    }
    const reason = nearby.nonce !== nearbyNonce.current ? "button" : "arrive";
    if (!shouldFitNearby({
      reason,
      tracing: nearby.tracing,
      userMoved: userMoved.current,
      alreadyFit: fittedNearby.current === nearby.token,
    })) return;
    const paddingTopLeft: [number, number] = [24, FIT_TOP_188];
    const paddingBottomRight: [number, number] = [24, Math.max(0, chromeRef.current) + 12];
    const pad = L.point(paddingTopLeft).add(L.point(paddingBottomRight));
    const asBounds = (points: TerritoryPoint[]) => L.latLngBounds(points.map((point) => [point.lat, point.lng] as [number, number]));
    const ownBounds = asBounds(nearby.own);
    if (!ownBounds.isValid()) return;
    const ownZoom = m.getBoundsZoom(ownBounds, false, pad);
    const floor = ownZoom < 12 ? ownZoom : 12;
    let bounds = ownBounds;
    for (const ring of nearby.neighbors) {
      if (ring.length < 3) continue;
      const trial = L.latLngBounds(bounds.getSouthWest(), bounds.getNorthEast());
      for (const point of ring) trial.extend([point.lat, point.lng]);
      if (m.getBoundsZoom(trial, false, pad) + 1e-3 >= floor) bounds = trial;
    }
    const choice = frameNearbyZoom({ ownZoom, boundsZoom: m.getBoundsZoom(bounds, false, pad) });
    const framed = choice.centerOn === "own" ? ownBounds : bounds;
    const shift = paddingCenterShift(paddingTopLeft, paddingBottomRight);
    const sw = m.project(framed.getSouthWest(), choice.zoom);
    const ne = m.project(framed.getNorthEast(), choice.zoom);
    let center = m.unproject(sw.add(ne).divideBy(2).add(L.point(shift)), choice.zoom);
    const hint = root.current?.parentElement?.querySelector(".rt-map-hint");
    const mapTop = root.current?.getBoundingClientRect().top ?? 0;
    const hintBottom = hint instanceof HTMLElement && hint.getBoundingClientRect().height > 0 ? hint.getBoundingClientRect().bottom - mapTop : null;
    if (hintBottom != null) {
      const size = m.getSize();
      const north = L.latLng(ownBounds.getNorth(), ownBounds.getCenter().lng);
      const projectedNorth = m.project(north, choice.zoom);
      const projectedCenter = m.project(center, choice.zoom);
      const ownTop = size.y / 2 + (projectedNorth.y - projectedCenter.y);
      const nudge = hintClearanceShift(ownTop, hintBottom);
      if (nudge > 0) center = m.unproject(L.point(projectedCenter.x, projectedCenter.y - nudge), choice.zoom);
    }
    nearbyNonce.current = nearby.nonce;
    fittedNearby.current = nearby.token;
    ownMove.current = true;
    try {
      m.setView(center, choice.zoom, { animate: false });
    } finally {
      ownMove.current = false;
    }
  }, [props.nearby, props.chromeReady]);
  return (
    <div className={`rt-map-wrap${props.drawing ? " rt-drawing" : ""}`}>
      <div
        ref={root}
        className="rt-map"
        aria-label="Territory map. Drag to move; use plus and minus to zoom. Tap corners while drawing."
      />
      <div className="rt-map-actions">
        <button
          onClick={() => setSatellite((v) => !v)}
          aria-label={
            satellite ? "Switch to street map" : "Switch to satellite imagery"
          }
        >
          <Layers size={18} />
          {satellite ? "Satellite" : "Street"}
        </button>
        <button onClick={locate} aria-label="Center on my location">
          <Crosshair size={20} />
        </button>
      </div>
      <span className="rt-north">N ↑</span>
      {props.drawing && props.drawingTool === "freehand" && (
        <button
          className="rt-pan-draw"
          aria-pressed={panMode}
          onClick={() => setPanMode((v) => !v)}
        >
          {panMode ? "Resume drawing" : "Move map"}
        </button>
      )}
      {props.drawing && (
        <p className={`rt-map-hint${props.drawingTool === "freehand" ? " is-freehand" : ""}`}>{drawingHint(props.drawingTool, props.points.length, panMode)}</p>
      )}
      {props.mapMessage ? (
        <p className="rt-map-message" role="alert">{props.mapMessage}</p>
      ) : message ? (
        <p className="rt-map-message" role="status">{message}</p>
      ) : null}
    </div>
  );
}
