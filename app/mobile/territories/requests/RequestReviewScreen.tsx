"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowLeft, Check, RefreshCw, X } from "lucide-react";
import type { ManagedTerritory } from "@/app/utils/territoryManager";
import { MAX_DENY_REASON } from "@/app/utils/territoryRequests";
import TerritorySheet from "../TerritorySheet";
import type { AdminApi, AdminRequest } from "./model";

const TerritoryMap = dynamic(() => import("../TerritoryMap"), {
  ssr: false,
  loading: () => <div className="rt-map-wrap rt-loading">Loading your map…</div>,
});
const NO_POINTS: never[] = [];
const REQUEST_COLOR = "#F0BC18";
const noop = () => {};

/** Admins: pending requests, a map preview with the areas they would collide with, Approve or Deny. */
export default function RequestReviewScreen({
  api,
  preview = false,
  backHref = "/mobile/territories",
  onCountChange,
}: {
  api: AdminApi;
  preview?: boolean;
  backHref?: string;
  onCountChange?: (count: number) => void;
}) {
  const [items, setItems] = useState<AdminRequest[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [selected, setSelected] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false);

  const load = useCallback(async () => {
    try {
      const result = await api.list();
      setItems(result.requests);
      setTruncated(result.overlapsTruncated);
      onCountChange?.(result.requests.length);
      setSelected((cur) => (result.requests.some((r) => r.id === cur) ? cur : result.requests[0]?.id || ""));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Requests could not be loaded.");
    }
  }, [api, onCountChange]);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  const current = items?.find((r) => r.id === selected) || null;
  const mapAreas: ManagedTerritory[] = useMemo(() => {
    if (!current) return [];
    return [
      ...current.overlaps.map((o) => ({
        id: `overlap-${o.id}`, name: o.name, userId: "", userName: o.userName || "Existing area", userColor: "#B4534A", polygon: o.polygon, leadIds: [], version: o.id,
      })),
      { id: current.id, name: current.name, userId: current.requesterUid, userName: current.requesterName, userColor: REQUEST_COLOR, polygon: current.polygon, leadIds: [], version: current.id },
    ];
  }, [current]);

  async function act(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(e instanceof Error ? e.message : "That did not go through. Try again.");
      // Someone else decided it, or it is gone: show the real list.
      if (status === 404 || (status === 409 && !/overlap/i.test((e as Error).message))) await load();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const approve = (r: AdminRequest) =>
    act(async () => {
      const result = await api.approve(r.id);
      if (!result.done) {
        setNotice("Still assigning pins. Tap Approve again to finish.");
        return;
      }
      setNotice(result.replayed ? `${r.name} was already approved.` : `Approved. ${result.changed} pin${result.changed === 1 ? "" : "s"} now belong to ${r.requesterName}.`);
      setDenying(false);
      await load();
    });
  const deny = (r: AdminRequest) =>
    act(async () => {
      await api.deny(r.id, reason.trim());
      setNotice(`Denied ${r.name}.`);
      setDenying(false);
      setReason("");
      await load();
    });

  return (
    <div className="rt-shell">
      <header className="rt-header">
        <Link href={backHref} aria-label="Back">
          <ArrowLeft size={22} />
        </Link>
        <div>
          <span className="rm-eyebrow">TERRITORY{preview ? " · DEMO" : ""}</span>
          <h1>
            Territory requests
            {items && items.length > 0 && <span className="rt-count-badge" aria-label={`${items.length} pending`}>{items.length}</span>}
          </h1>
        </div>
        <button onClick={() => void act(load)} disabled={busy} aria-label="Refresh requests">
          <RefreshCw size={20} />
        </button>
      </header>
      <div className={`rt-body rt-split${collapsed ? " rt-details-collapsed" : ""}`}>
        <section className="rt-map-section">
          <TerritoryMap
            searchPlace={null}
            drawingTool="rectangle"
            onDraw={noop}
            territories={mapAreas}
            selectedId={current?.id || ""}
            drawing={false}
            points={NO_POINTS}
            candidates={NO_POINTS}
            onPoint={noop}
            onEdit={noop}
            onSelect={noop}
          />
        </section>
        <TerritorySheet collapsed={collapsed} onCollapse={setCollapsed} title={items ? `${items.length} pending request${items.length === 1 ? "" : "s"}` : "Territory requests"}>
          {error && <p className="rt-request-error" role="alert">{error}</p>}
          {notice && <p className="rt-request-notice" role="status">{notice}</p>}
          {!items && !error && <p className="rt-help">Loading requests…</p>}
          {items && !items.length && <p className="rt-help">No pending requests. New ones appear here and on the badge.</p>}
          {items && items.length > 0 && (
            <ul className="rt-request-list" aria-label="Pending territory requests">
              {items.map((r) => (
                <li key={r.id} className={`rt-request-card${r.id === selected ? " is-selected" : ""}`}>
                  <button type="button" onClick={() => { setSelected(r.id); setDenying(false); setNotice(""); }} aria-pressed={r.id === selected}>
                    <span className="rt-request-name">{r.name}</span>
                    <span className="rt-request-by">{r.requesterName}</span>
                  </button>
                  {r.id === selected && (
                    <div className="rt-request-detail">
                      {r.note && <p className="rt-request-reason">“{r.note}”</p>}
                      {r.overlaps.length > 0 ? (
                        <p className="rt-request-warning" role="note">
                          Overlaps {r.overlaps.map((o) => `${o.name}${o.userName ? ` (${o.userName})` : ""}`).join(", ")} (red on the map). Approving is refused until that is resolved.
                        </p>
                      ) : (
                        <p className="rt-request-clear">No overlap with saved territories{truncated ? " (checked the first 500 areas)" : ""}.</p>
                      )}
                      {denying ? (
                        <>
                          <label className="rt-field">
                            <span>Reason (optional, shown to {r.requesterName})</span>
                            <input value={reason} maxLength={MAX_DENY_REASON} onChange={(e) => setReason(e.target.value)} disabled={busy} placeholder="e.g. Already covered by Sam" />
                          </label>
                          <div className="rt-request-actions">
                            <button disabled={busy} onClick={() => setDenying(false)}>Cancel</button>
                            <button className="rt-danger" disabled={busy} onClick={() => deny(r)}>
                              <X size={18} />
                              {busy ? "Denying…" : "Deny request"}
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="rt-request-actions">
                          <button disabled={busy} onClick={() => setDenying(true)}>
                            <X size={18} />
                            Deny
                          </button>
                          <button className="rt-primary" disabled={busy} onClick={() => approve(r)}>
                            <Check size={18} />
                            {busy ? "Approving…" : "Approve"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </TerritorySheet>
      </div>
    </div>
  );
}
