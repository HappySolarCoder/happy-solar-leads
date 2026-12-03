"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowLeft, Check, Send, Undo2 } from "lucide-react";
import type { TerritoryPoint } from "@/app/types/territory";
import type { ManagedTerritory } from "@/app/utils/territoryManager";
import { MAX_REQUEST_NAME, MAX_REQUEST_NOTE } from "@/app/utils/territoryRequests";
import PlaceSearch, { type Place } from "../PlaceSearch";
import TerritorySheet from "../TerritorySheet";
import { decideBoundary } from "../assignFlow";
import { cornerCountLabel, rectangleCorners, type DrawingTool } from "../drawing";
import { attributionPlacement, bottomChromePx, centroid, selectNearby } from "./nearby";
import { cachedOutlines, loadSessionOutlines, outlinesForOthers, ownAreaIds, type TerritoryOutline } from "./outlines";
import { isDeviceOnline } from "@/app/utils/connectivity";
import type { RequestRecord, RequesterApi } from "./model";
import { RequestSendError, beginAttempt, clearAttempt, defaultStore, isDefinitive, loadAttempt, requestErrorMessage } from "./requestSend";

const TerritoryMap = dynamic(() => import("../TerritoryMap"), {
  ssr: false,
  loading: () => <div className="rt-map-wrap rt-loading">Loading your map…</div>,
});

const STATUS_LABEL = { pending: "Pending review", approved: "Approved", denied: "Denied" } as const;
const NO_CANDIDATES: never[] = [];
const COLORS = { pending: "#B28437", approved: "#3F8F63", denied: "#B4534A" } as const;

/** Any signed-in rep: draw an area, send it for approval, then watch its status. */
export default function RequestTerritoryScreen({
  api,
  preview = false,
  backHref = "/mobile/more",
  basemap = [],
}: {
  api: RequesterApi;
  preview?: boolean;
  backHref?: string;
  /** Preview outlines. The live screen loads GET /api/territory-outlines instead. */
  basemap?: TerritoryOutline[];
}) {
  const [tool, setTool] = useState<DrawingTool>("rectangle");
  const [points, setPoints] = useState<TerritoryPoint[]>([]);
  const [complete, setComplete] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [collapsed, setCollapsed] = useState(true);
  const [mine, setMine] = useState<RequestRecord[] | null>(null);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState("");
  const [overlapId, setOverlapId] = useState("");
  const [remote, setRemote] = useState<TerritoryOutline[]>(() => (basemap.length ? [] : cachedOutlines(api.uid)));
  const [place, setPlace] = useState<Place | null>(null);
  // One id per drawn area, saved on the phone BEFORE the request goes out: a retry after a lost reply, a timeout, or
  // closing and reopening this screen reuses it and cannot create a second request.
  const lock = useRef(false);
  const store = useRef(defaultStore());
  const [locked, setLocked] = useState(false);
  const [nearbyNonce, setNearbyNonce] = useState(0);
  const [chromePx, setChromePx] = useState(0);
  const [chromeReady, setChromeReady] = useState(false);
  const [credit, setCredit] = useState("");
  const [creditInSheet, setCreditInSheet] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      setMine(await api.listMine());
      setListError("");
    } catch {
      setListError("Your requests could not be loaded.");
    }
  }, [api]);
  useEffect(() => {
    const first = setTimeout(() => {
      void refresh();
      // A send that never got an answer last time: put the area back in the form. Tapping send reuses the saved id.
      const saved = loadAttempt(store.current, api.uid);
      if (saved && !preview) {
        setPoints(saved.polygon);
        setName(saved.name);
        setNote(saved.note);
        setTool("corners");
        setComplete(true);
        setCollapsed(false);
        setLocked(true);
        setNotice("Your last request may not have gone through. The area is locked so a retry cannot create a second request. Tap Request territory to send it again.");
      }
    }, 0);
    const again = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", again);
    return () => {
      clearTimeout(first);
      document.removeEventListener("visibilitychange", again);
    };
  }, [refresh, api, preview]);
  useEffect(() => {
    if (preview || basemap.length > 0 || !api.token) return;
    let live = true;
    void loadSessionOutlines(api.uid, api.token).then((list) => {
      if (live) setRemote(list);
    });
    return () => {
      live = false;
    };
  }, [api, preview, basemap.length]);
  useEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    const shownTop = (node: Element | null) => {
      if (!(node instanceof HTMLElement)) return null;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return null;
      const rect = node.getBoundingClientRect();
      if (rect.height < 1 || rect.width < 1) return null;
      return rect.top;
    };
    const apply = () => {
      const toolsTop = shownTop(root.querySelector(".rt-map-drawing-tools"));
      const sheetTop = shownTop(root.querySelector(".rt-sheet"));
      const px = bottomChromePx({ viewportHeight: window.innerHeight, toolsTop, sheetTop });
      const tops = [toolsTop, sheetTop].filter((value): value is number => value != null);
      const chromeTop = tops.length ? Math.min(...tops) : window.innerHeight;
      root.style.setProperty("--rt-bottom-chrome", `${px}px`);
      setChromePx((prev) => (Math.abs(prev - px) > 1 ? px : prev));
      setChromeReady(true);
      const button = root.querySelector(".rt-nearby");
      const section = root.querySelector(".rt-map-section");
      if (button instanceof HTMLElement && section) {
        const height = button.offsetHeight || 44;
        const sectionTop = section.getBoundingClientRect().top;
        button.style.top = `${Math.round(chromeTop - 8 - height - sectionTop)}px`;
        button.style.bottom = "auto";
      }
      const attrWrap = root.querySelector(".leaflet-bottom.leaflet-right");
      const attr = root.querySelector(".leaflet-control-attribution");
      const map = root.querySelector(".rt-map");
      const header = root.querySelector(".rt-header");
      const controls = root.querySelector(".rt-map-actions");
      if (attrWrap instanceof HTMLElement && attr instanceof HTMLElement && map) {
        const mapRect = map.getBoundingClientRect();
        const height = Math.max(13, Math.round(attr.getBoundingClientRect().height) || 13);
        const place = attributionPlacement({
          chromeTop,
          mapTop: mapRect.top,
          mapBottom: mapRect.bottom,
          viewportHeight: window.innerHeight,
          headerBottom: header?.getBoundingClientRect().bottom ?? mapRect.top,
          controlsBottom: controls?.getBoundingClientRect().bottom ?? mapRect.top,
          height,
        });
        setCreditInSheet(place.inSheet);
        setCredit(attr.textContent?.replace(/\s+/g, " ").trim() || "");
        attrWrap.style.bottom = place.inSheet ? "" : `${place.bottom}px`;
      }
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(root);
    for (const node of root.querySelectorAll(".rt-sheet, .rt-map-drawing-tools, .rt-map")) observer.observe(node);
    const section = root.querySelector(".rt-map-section");
    const mutations = new MutationObserver(apply);
    if (section) mutations.observe(section, { childList: true });
    const sheet = root.querySelector(".rt-sheet");
    sheet?.addEventListener("transitionend", apply);
    return () => {
      observer.disconnect();
      mutations.disconnect();
      sheet?.removeEventListener("transitionend", apply);
    };
  }, [complete, collapsed, tool]);

  const mapAreas: ManagedTerritory[] = useMemo(
    () =>
      (mine || [])
        .filter((r) => r.status !== "denied" && r.polygon.length >= 3)
        .map((r) => ({
          id: r.id,
          name: r.name,
          userId: "",
          userName: STATUS_LABEL[r.status],
          userColor: COLORS[r.status],
          polygon: r.polygon,
          leadIds: [],
          version: r.id,
        })),
    [mine]
  );
  const outlines = useMemo(() => {
    if (basemap.length) return basemap;
    if (!mine && !listError) return [];
    return outlinesForOthers(remote, ownAreaIds(mine || []));
  }, [basemap, mine, listError, remote]);

  const tracing = !complete && (tool === "freehand" || points.length > 0);
  const nearby = useMemo(() => {
    const owned = mapAreas.flatMap((area) => area.polygon);
    const origin = owned.length >= 3 ? centroid(owned) : { lat: 43.1566, lng: -77.6088 };
    const own = owned.length >= 3
      ? owned
      : [
          { lat: origin.lat + 0.004, lng: origin.lng - 0.004 },
          { lat: origin.lat + 0.004, lng: origin.lng + 0.004 },
          { lat: origin.lat - 0.004, lng: origin.lng + 0.004 },
          { lat: origin.lat - 0.004, lng: origin.lng - 0.004 },
        ];
    if (!outlines.length && owned.length < 3) return null;
    const neighbors = selectNearby(origin, outlines).map((area) => area.polygon);
    const token = `${origin.lat.toFixed(3)},${origin.lng.toFixed(3)}:${outlines.map((area) => area.id).sort().join(",")}`;
    return { token, nonce: nearbyNonce, tracing, own, neighbors };
  }, [mapAreas, outlines, nearbyNonce, tracing]);

  const reference = useMemo(
    () => [
      ...outlines.map((area) => ({ id: area.id, name: area.userName, polygon: area.polygon })),
      ...mapAreas.map((area) => ({ id: area.id, name: area.name, polygon: area.polygon })),
    ],
    [outlines, mapAreas]
  );
  function finish(next: TerritoryPoint[]) {
    if (next.length < 3) return;
    const decision = decideBoundary(next, reference);
    setPoints(decision.points);
    setOverlapId(decision.ok ? "" : decision.overlapId);
    if (!decision.ok) {
      setTool("corners");
      setComplete(false);
      setError(decision.message);
      setCollapsed(decision.overlapId ? false : true);
      return;
    }
    setComplete(true);
    setError("");
    setCollapsed(false);
  }
  function addPoint(p: TerritoryPoint) {
    if (complete || busy) return;
    if (tool === "rectangle" && points.length === 1) finish(rectangleCorners(points[0], p));
    else setPoints((prev) => (tool === "rectangle" ? [p] : prev.length < 80 ? [...prev, p] : prev));
  }
  function redraw(next: DrawingTool = tool) {
    if (locked) return;
    setTool(next);
    setPoints([]);
    setComplete(false);
    setError("");
    setNotice("");
    setOverlapId("");
    setCollapsed(true);
  }
  async function send() {
    if (lock.current) return;
    setError("");
    setNotice("");
    try {
      const decision = decideBoundary(points, reference);
      if (!decision.ok) {
        setPoints(decision.points);
        setOverlapId(decision.overlapId);
        setComplete(false);
        setError(decision.message);
        return;
      }
      const polygon = decision.points;
      if (!name.trim()) throw new Error("Give this area a short name.");
      // Offline: say so before anything is saved or sent. The area stays on screen.
      if (!preview && !isDeviceOnline()) {
        setError(requestErrorMessage("offline"));
        return;
      }
      const attempt = preview
        ? { id: crypto.randomUUID(), name: name.trim(), note: note.trim(), polygon }
        : beginAttempt(store.current, api.uid, { name, note, polygon });
      // If a previous attempt is locked, send its fields even if the form was edited.
      setName(attempt.name);
      setNote(attempt.note);
      setPoints(attempt.polygon);
      lock.current = true;
      setBusy(true);
      await api.create({ id: attempt.id, name: attempt.name, note: attempt.note, polygon: attempt.polygon });
      clearAttempt(store.current, api.uid);
      setLocked(false);
      setNotice("Request sent. An admin will review it — you can watch the status below.");
      setPoints([]);
      setComplete(false);
      setName("");
      setNote("");
      setTool("rectangle");
      setCollapsed(false);
      await refresh();
    } catch (e) {
      // Definitive answers (cap, validation, test account, not approved) drop the saved id. Ambiguous outcomes lock the fields.
      if (isDefinitive(e)) {
        clearAttempt(store.current, api.uid);
        setLocked(false);
      } else if (!preview) {
        const saved = loadAttempt(store.current, api.uid);
        if (saved) {
          setLocked(true);
          setName(saved.name);
          setNote(saved.note);
          setPoints(saved.polygon);
        }
      }
      if (e instanceof RequestSendError) setError(e.message);
      else if (e instanceof Error && !(e as { code?: string }).code) setError(e.message);
      else setError(requestErrorMessage("unknown"));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className={`rt-shell rt-request${tool === "freehand" && !complete ? " is-drawing-freehand" : ""}${creditInSheet ? " rt-credit-in-sheet" : ""}`} ref={shellRef}>
      <header className="rt-header">
        <Link href={backHref} aria-label="Back">
          <ArrowLeft size={22} />
        </Link>
        <div>
          <span className="rm-eyebrow">TERRITORY{preview ? " · DEMO" : ""}</span>
          <h1>Request a territory</h1>
        </div>
      </header>
      <div className={`rt-body${collapsed ? " rt-details-collapsed" : ""}`}>
        <section className="rt-map-section">
          <PlaceSearch preview={preview} disabled={busy || locked} onSelect={(p) => setPlace({ ...p })} />
          <TerritoryMap
            searchPlace={place}
            drawingTool={tool}
            onDraw={finish}
            territories={mapAreas}
            selectedId={selected}
            drawing={!busy && !locked && !complete}
            points={points}
            candidates={NO_CANDIDATES}
            onPoint={addPoint}
            onEdit={finish}
            overlapId={overlapId}
            basemap={outlines.map((area) => ({
              id: area.id,
              name: area.userName,
              userId: area.id,
              userName: area.userName,
              userColor: area.userColor,
              polygon: area.polygon,
              leadIds: [],
              version: area.id,
            }))}
            onSelect={setSelected}
            deferInitialFit
            nearby={nearby}
            chrome={chromePx}
            chromeReady={chromeReady}
          />
          <button type="button" className="rt-nearby" disabled={tracing} onClick={() => setNearbyNonce((value) => value + 1)}>
            Show nearby
          </button>
          <ul className="rt-owner-names" aria-label="Other territories">
            {outlines.map((area) => <li key={area.id}>{area.userName}</li>)}
          </ul>
        </section>
        <TerritorySheet
          collapsed={collapsed || (!complete && tool === "freehand")}
          onCollapse={(next) => {
            if (!complete && tool === "freehand" && !next) return;
            setCollapsed(next);
          }}
          lead={!complete ? (
            <div className="rt-map-drawing-tools">
              <div className="rt-draw-tools" role="group" aria-label="Boundary tool">
                {([["rectangle", "Rectangle"], ["corners", "Corners"], ["freehand", "Draw"]] as const).map(([t, label]) => (
                  <button key={t} aria-pressed={tool === t} disabled={busy} onClick={() => redraw(t)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="rt-drawing-actions">
                <button
                  aria-label={tool === "corners" ? "Undo corner" : "Clear area"}
                  disabled={!points.length || busy}
                  onClick={() => setPoints((p) => (tool === "corners" ? p.slice(0, -1) : []))}
                >
                  <Undo2 size={16} />
                  {tool === "corners" ? "Undo" : "Clear"}
                </button>
                {tool === "corners" && (
                  <button className="rt-primary" disabled={points.length < 3 || busy} onClick={() => finish(points)}>
                    Done <Check size={16} />
                  </button>
                )}
              </div>
            </div>
          ) : null}
          title={complete ? "Send your request" : `Your requests${mine?.some((r) => r.status === "pending") ? ` · ${mine.filter((r) => r.status === "pending").length} pending` : ""}`}
        >
          {complete ? (
            <div className="rt-request-form">
              <div className="rt-boundary-summary">
                <p>Boundary ready ({cornerCountLabel(points.length)}). An admin reviews it before it becomes your territory.</p>
                <button disabled={busy || locked} onClick={() => redraw()}>
                  Redraw
                </button>
              </div>
              <label className="rt-field">
                <span>Area name</span>
                <input value={name} maxLength={MAX_REQUEST_NAME} placeholder="e.g. Maple Street North" onChange={(e) => setName(e.target.value)} disabled={busy || locked} />
              </label>
              <label className="rt-field">
                <span>Note for the admin (optional)</span>
                <input value={note} maxLength={MAX_REQUEST_NOTE} placeholder="Why this area?" onChange={(e) => setNote(e.target.value)} disabled={busy || locked} />
              </label>
              {error && <p className="rt-request-error" role="alert">{error}</p>}
              {locked && !error && <p className="rt-request-notice" role="status">This area is locked so a retry cannot create a second request.</p>}
              <button className="rt-primary rt-request-send" disabled={busy || !name.trim()} onClick={send}>
                <Send size={18} />
                {busy ? "Sending…" : "Request territory"}
              </button>
            </div>
          ) : (
            <>
              <button className="rt-primary rt-request-send" onClick={() => redraw()}>
                Draw a new area
              </button>
              {error && <p className="rt-request-error" role="alert">{error}</p>}
              {notice && <p className="rt-request-notice" role="status">{notice}</p>}
              {!notice && !mine?.length && <p className="rt-help">Draw the neighborhood you want to work on the map, then tap Request territory.</p>}
              <RequestList items={mine} error={listError} selected={selected} onSelect={setSelected} onRetry={() => void refresh()} />
            </>
          )}
          {creditInSheet && credit ? <p className="rt-map-credit">{credit}</p> : null}
        </TerritorySheet>
      </div>
    </div>
  );
}

function RequestList({ items, error, selected, onSelect, onRetry }: { items: RequestRecord[] | null; error: string; selected: string; onSelect: (id: string) => void; onRetry: () => void }) {
  if (error) {
    return (
      <div className="rt-request-error" role="alert">
        <p>{error}</p>
        <button type="button" className="rt-primary rt-request-send" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  if (!items) return <p className="rt-help">Loading your requests…</p>;
  if (!items.length) return null;
  return (
    <ul className="rt-request-list" aria-label="Your territory requests">
      {items.map((r) => (
        <li key={r.id} className={`rt-request-card is-${r.status}${selected === r.id ? " is-selected" : ""}`}>
          <button type="button" onClick={() => onSelect(r.id)} aria-label={`${r.name}, ${STATUS_LABEL[r.status]}`}>
            <span className="rt-request-name">{r.name}</span>
            <span className={`rt-status rt-status-${r.status}`}>{STATUS_LABEL[r.status]}</span>
          </button>
          {r.status === "denied" && <p className="rt-request-reason">{r.denyReason ? `Reason: ${r.denyReason}` : "No reason was given."}</p>}
          {r.status === "approved" && <p className="rt-request-reason">This area is now yours. It is on your map.</p>}
        </li>
      ))}
    </ul>
  );
}
