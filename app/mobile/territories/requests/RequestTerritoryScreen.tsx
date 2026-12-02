"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowLeft, Check, Send, Undo2 } from "lucide-react";
import type { TerritoryPoint } from "@/app/types/territory";
import type { ManagedTerritory } from "@/app/utils/territoryManager";
import { MAX_REQUEST_NAME, MAX_REQUEST_NOTE, validateRequestPolygon } from "@/app/utils/territoryRequests";
import PlaceSearch, { type Place } from "../PlaceSearch";
import TerritorySheet from "../TerritorySheet";
import { rectangleCorners, type DrawingTool } from "../drawing";
import type { RequestRecord, RequesterApi } from "./model";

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
}: {
  api: RequesterApi;
  preview?: boolean;
  backHref?: string;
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
  const [place, setPlace] = useState<Place | null>(null);
  // One id per drawn area: a retry after a lost reply reuses it and cannot create a second request.
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const lock = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setMine(await api.listMine());
      setListError("");
    } catch {
      setListError("Your requests could not be loaded. Pull to retry in a moment.");
    }
  }, [api]);
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const again = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", again);
    return () => {
      clearTimeout(first);
      document.removeEventListener("visibilitychange", again);
    };
  }, [refresh]);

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

  function finish(next: TerritoryPoint[]) {
    try {
      if (next.length < 3) return;
      setPoints(validateRequestPolygon(next));
      setComplete(true);
      setError("");
      setCollapsed(false);
    } catch (e) {
      setPoints(next);
      setTool("corners");
      setComplete(false);
      setError(e instanceof Error ? e.message : "Redraw the boundary and try again.");
      setCollapsed(false);
    }
  }
  function addPoint(p: TerritoryPoint) {
    if (complete || busy) return;
    if (tool === "rectangle" && points.length === 1) finish(rectangleCorners(points[0], p));
    else setPoints((prev) => (tool === "rectangle" ? [p] : prev.length < 80 ? [...prev, p] : prev));
  }
  function redraw(next: DrawingTool = tool) {
    setTool(next);
    setPoints([]);
    setComplete(false);
    setError("");
    setNotice("");
    setCollapsed(true);
  }
  async function send() {
    if (lock.current) return;
    setError("");
    try {
      const polygon = validateRequestPolygon(points);
      if (!name.trim()) throw new Error("Give this area a short name.");
      const key = JSON.stringify({ polygon, name: name.trim(), note: note.trim() });
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      lock.current = true;
      setBusy(true);
      await api.create({ id: attempt.current.id, name: name.trim(), note: note.trim(), polygon });
      attempt.current = null;
      setNotice("Request sent. An admin will review it — you can watch the status below.");
      setPoints([]);
      setComplete(false);
      setName("");
      setNote("");
      setTool("rectangle");
      setCollapsed(false);
      await refresh();
    } catch (e) {
      const code = (e as { code?: string }).code;
      setError(
        e instanceof Error && !code
          ? e.message
          : code === "permission-denied"
          ? "This request was not accepted. Redraw a smaller area, check the name, and try again."
          : "The request could not be sent. Check your connection and tap Request again — it will not be sent twice."
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="rt-shell">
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
          <PlaceSearch preview={preview} disabled={busy} onSelect={(p) => setPlace({ ...p })} />
          <TerritoryMap
            searchPlace={place}
            drawingTool={tool}
            onDraw={finish}
            territories={mapAreas}
            selectedId={selected}
            drawing={!busy && !complete}
            points={points}
            candidates={NO_CANDIDATES}
            onPoint={addPoint}
            onEdit={finish}
            onSelect={setSelected}
          />
          {!complete && (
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
                <span aria-live="polite">
                  {tool === "rectangle" ? (points.length ? "Tap opposite corner" : "Tap first corner") : tool === "corners" ? `${points.length} corners` : "Trace & lift to finish"}
                </span>
                {tool === "corners" && (
                  <button className="rt-primary" disabled={points.length < 3 || busy} onClick={() => finish(points)}>
                    Done <Check size={16} />
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
        <TerritorySheet collapsed={collapsed} onCollapse={setCollapsed} title={complete ? "Send your request" : `Your requests${mine?.some((r) => r.status === "pending") ? ` · ${mine.filter((r) => r.status === "pending").length} pending` : ""}`}>
          {complete ? (
            <div className="rt-request-form">
              <div className="rt-boundary-summary">
                <p>Boundary ready ({points.length} corners). An admin reviews it before it becomes your territory.</p>
                <button disabled={busy} onClick={() => redraw()}>
                  Redraw
                </button>
              </div>
              <label className="rt-field">
                <span>Area name</span>
                <input value={name} maxLength={MAX_REQUEST_NAME} placeholder="e.g. Maple Street North" onChange={(e) => setName(e.target.value)} disabled={busy} />
              </label>
              <label className="rt-field">
                <span>Note for the admin (optional)</span>
                <input value={note} maxLength={MAX_REQUEST_NOTE} placeholder="Why this area?" onChange={(e) => setNote(e.target.value)} disabled={busy} />
              </label>
              {error && <p className="rt-request-error" role="alert">{error}</p>}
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
              <RequestList items={mine} error={listError} selected={selected} onSelect={setSelected} />
            </>
          )}
        </TerritorySheet>
      </div>
    </div>
  );
}

function RequestList({ items, error, selected, onSelect }: { items: RequestRecord[] | null; error: string; selected: string; onSelect: (id: string) => void }) {
  if (error) return <p className="rt-request-error" role="alert">{error}</p>;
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
