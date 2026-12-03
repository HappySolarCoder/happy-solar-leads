"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
if (process.env.NODE_ENV !== "test") delete (globalThis as unknown as Record<string, unknown>).L;
import { Crosshair, Layers } from "lucide-react";
import { getLocation } from "@/app/utils/geolocation";
import type { Place } from "./PlaceSearch";
import { cleanFingerTrace, drawingHint, type DrawingTool } from "./drawing";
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
  /** Territory the new boundary overlaps. Drawn so the conflict is visible before the form opens. */
  overlapId?: string;
  mapMessage?: string;
  /** True after the rep closes a boundary. One pan, then no automatic moves. */
  boundaryClosed?: boolean;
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
  const didPan = useRef(false);
  const handsOff = useRef(false);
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
      propsRef.current.onPoint({ lat: ll.lat, lng: ll.lng });
    };
    container.addEventListener("pointerdown", pointerDown, true);
    container.addEventListener("pointermove", pointerMove, true);
    container.addEventListener("pointerup", pointerEnd, true);
    container.addEventListener("pointercancel", pointerEnd, true);
    const observer = new ResizeObserver(() => m.invalidateSize());
    observer.observe(root.current);
    const noteUserMove = () => {
      if (didPan.current) handsOff.current = true;
    };
    m.on("dragstart", noteUserMove);
    m.on("zoomstart", noteUserMove);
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
        if (simplified.length >= 3)
          propsRef.current.onDraw(
            simplified.map((p) => {
              const ll = m!.containerPointToLatLng(p);
              return { lat: ll.lat, lng: ll.lng };
            })
          );
        else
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
    if (!p || !m) return;
    if (p.bounds)
      m.fitBounds(p.bounds, fitOptions(15));
    else m.setView([p.lat, p.lng], 14, { animate: false });
    firstFit.current = true;
  }, [props.searchPlace, inset]);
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
    props.territories.forEach((t) => {
      if (t.polygon.length < 3) return;
      const polygon = L.polygon(
        t.polygon.map((p) => [p.lat, p.lng]),
        {
          color: t.id === props.overlapId ? "#B3261E" : t.userColor,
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
    } else if (!firstFit.current && props.territories.length) {
      const points = props.territories.flatMap((t) =>
        t.polygon.map((p) => L.latLng(p.lat, p.lng))
      );
      if (points.length)
        map.current.fitBounds(L.latLngBounds(points), fitOptions(15, 32));
      firstFit.current = true;
    }
    if (!props.selectedId) selectedFit.current = "";
  }, [props.territories, props.selectedId, props.drawing, props.overlapId, inset]);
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
  useLayoutEffect(() => {
    if (!props.boundaryClosed) {
      didPan.current = false;
      handsOff.current = false;
      return;
    }
    if (didPan.current || handsOff.current) return;
    didPan.current = true;
    panClosedBoundary();
  }, [props.boundaryClosed]);
  function panClosedBoundary() {
    const m = map.current;
    const pts = propsRef.current.points;
    if (!m || pts.length < 3 || handsOff.current) return;
    const box = m.getContainer().getBoundingClientRect();
    const shell = document.querySelector(".rt-shell");
    const sheet = document.querySelector(".rt-sheet");
    if (!(shell instanceof HTMLElement) || !(sheet instanceof HTMLElement)) return;
    const shellRect = shell.getBoundingClientRect();
    const openTop = shellRect.bottom - sheet.offsetHeight;
    const pad = 22;
    const spots = pts.map((point) => {
      const at = m.latLngToContainerPoint([point.lat, point.lng]);
      return { x: box.left + at.x, y: box.top + at.y };
    });
    const blocks = [".leaflet-control-zoom", ".rt-map-actions", ".rt-header"]
      .map((selector) => document.querySelector(selector))
      .filter((node): node is HTMLElement => node instanceof HTMLElement)
      .map((node) => node.getBoundingClientRect());
    const hits = (x: number, y: number, rect: { left: number; top: number; right: number; bottom: number }) =>
      x + pad > rect.left && x - pad < rect.right && y + pad > rect.top && y - pad < rect.bottom;
    const sheetRect = { left: shellRect.left, top: openTop, right: shellRect.right, bottom: shellRect.bottom };
    if (!spots.some((spot) => hits(spot.x, spot.y, sheetRect) || blocks.some((rect) => hits(spot.x, spot.y, rect)))) return;
    let limitTop = box.top + pad + 8;
    for (const rect of blocks) {
      if (rect.bottom > box.top && rect.top < box.bottom) limitTop = Math.max(limitTop, rect.bottom + pad + 8);
    }
    const limitBottom = openTop - pad - 8;
    if (limitBottom - limitTop < 8) return;
    const minX = Math.min(...spots.map((spot) => spot.x));
    const maxX = Math.max(...spots.map((spot) => spot.x));
    const minY = Math.min(...spots.map((spot) => spot.y));
    const maxY = Math.max(...spots.map((spot) => spot.y));
    const halfW = (maxX - minX) / 2 + pad;
    const halfH = (maxY - minY) / 2 + pad;
    const midX = box.left + box.width / 2;
    const midY = (limitTop + limitBottom) / 2;
    let targetX = midX;
    let targetY = midY;
    if (halfW * 2 <= box.width - 16) {
      targetX = Math.min(box.right - 8 - halfW, Math.max(box.left + 8 + halfW, midX));
    }
    if (halfH * 2 <= limitBottom - limitTop) {
      targetY = Math.min(limitBottom - halfH, Math.max(limitTop + halfH, midY));
    }
    m.panBy(L.point((minX + maxX) / 2 - targetX, (minY + maxY) / 2 - targetY), { animate: false });
  }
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
        <p className="rt-map-hint">{drawingHint(props.drawingTool, props.points.length, panMode)}</p>
      )}
      {props.mapMessage ? (
        <p className="rt-map-message" role="alert">{props.mapMessage}</p>
      ) : message ? (
        <p className="rt-map-message" role="status">{message}</p>
      ) : null}
    </div>
  );
}
