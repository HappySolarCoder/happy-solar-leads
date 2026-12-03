"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  MapPinned,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Undo2,
  X,
} from "lucide-react";
import type { TerritoryPoint } from "@/app/types/territory";
import {
  mayReceiveTerritory,
  validateTerritoryPolygon,
  type ManagedTerritory,
  type TerritoryMember,
  type TerritoryReview,
} from "@/app/utils/territoryManager";
import PlaceSearch, { type Place } from "./PlaceSearch";
import { rectangleCorners, type DrawingTool } from "./drawing";
import PersonPicker from "../_components/PersonPicker";
import TerritorySheet from "./TerritorySheet";
import MobileDialog from "../_components/MobileDialog";
import {
  retryTerritoryAssignment,
  saveTerritoryAssignment,
  territoryErrorCode,
  TerritoryAssignmentPaused,
} from './assignAction';
import { deleteUserTerritories } from './deleteTerritories';
import { isDeviceOnline } from '@/app/utils/connectivity';
import {
  areaLabel,
  assignButtonLabel,
  autoAreaName,
  decideBoundary,
  deleteAllTitle,
  deleteNeedsConfirm,
  initialAssignmentRep,
  initialTransferRep,
  inspectRep,
  areaBlocked,
  classifyAreaCheck,
  savePanelChrome,
  classifyStartOver,
  closeDrawSheet,
  lockedRequestDecision,
  newAreaOpens,
  AREA_GONE_MESSAGE,
  RENAMED_NOTICE,
  unconfirmedAreaCopy,
  type AreaOp,
  createOfflineRetry,
  FINISH_CHEAP_POLL_MS,
  FINISH_POLL_CAP_MS,
  FINISH_PROD_POLL_MS,
  isCheapVersionRead,
  planFinishPoll,
  recentChipCommitsAssign,
  resolvedTerritoryName,
  territoryPlural,
  START_OVER_UNCONFIRMED,
  versionProbe,
  youDetail,
} from './assignFlow';
import { dropRecent, pushRecent, readRecents, shouldRememberRep, visibleRecents, type RecentStorage } from './recentReps';
import { shouldLockAfterError, STILL_SAVING_MESSAGE, territoryFailure, TERRITORY_STILL_SAVING_MS } from './territoryTransport';
import {
  buildUndoBody,
  canUndoAction,
  classifyUndoError,
  freezeBody,
  MOVED_BACK_LABEL,
  parseFrozenBody,
  postUntilDone,
  toastLabel,
  toastWhenPollEnds,
  UNDO_AFTER_FINISH_LABEL,
  UNDO_TOAST_MS,
  type UndoToastModel,
} from './undoAction';
import RepStrip from './_components/RepStrip';
import UndoToast from './_components/UndoToast';
import { placeTerritoryToast } from './toastAnchor';
const TerritoryMap = dynamic(() => import("./TerritoryMap"), {
  ssr: false,
  loading: () => (
    <div className="rt-map-wrap rt-loading">Loading your map…</div>
  ),
});
export type TerritoryData = {
  capabilities?: {pagedAssignments?: boolean; backgroundAssignments?: boolean; undo?: boolean; restore?: boolean};
  actor: TerritoryMember;
  members: TerritoryMember[];
  territories: ManagedTerritory[];
};
export type TerritoryRequestOptions = { signal?: AbortSignal; version?: string };
export type TerritoryRequest = <T = TerritoryData>(
  body?: Record<string, unknown>,
  options?: TerritoryRequestOptions,
) => Promise<T>;
type SaveContext = {
  actorId: string;
  actedAt: string;
  previousOwnerId: string;
  repName: string;
  polygon: TerritoryPoint[];
  targetId: string;
};
type HeldSave = {
  key: string;
  requestId: string;
  scope: "draw" | "area";
  areaId: string;
  action: "create" | AreaOp;
  targetUserId?: string;
  name?: string;
  areaName: string;
  body: Record<string, unknown>;
  context?: SaveContext;
};
const NO_CANDIDATES: TerritoryReview["candidates"] = [];
export default function TerritoryWorkspace({
  initialData,
  request,
  preview = false,
}: {
  initialData: TerritoryData;
  request: TerritoryRequest;
  preview?: boolean;
}) {
  const [data, setData] = useState(initialData),
    [selected, setSelected] = useState(""),
    [filter, setFilter] = useState(""),
    [repFilter, setRepFilter] = useState("");
  const [mode, setMode] = useState<"list" | "draw" | "review">("list"),
    [points, setPoints] = useState<TerritoryPoint[]>([]);
  const [name, setName] = useState(""),
    [rep, setRep] = useState(""),
    [review, setReview] = useState<TerritoryReview | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<
      "rename" | "transfer" | "archive" | null
    >(null),
    [editValue, setEditValue] = useState("");
  const [drawingTool, setDrawingTool] = useState<DrawingTool>("rectangle");
  const [territoryPage, setTerritoryPage] = useState(0);
  const [deleteAll, setDeleteAll] = useState(false);
  const deleteOperations = useRef(new Map<string, string>());
  const [collapsed, setCollapsed] = useState(false);
  const [boundaryComplete, setBoundaryComplete] = useState(false);
  const [searchPlace, setSearchPlace] = useState<Place | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  const [mapError, setMapError] = useState("");
  const [overlapId, setOverlapId] = useState("");
  const [reassigning, setReassigning] = useState(false);
  const [pickerSignal, setPickerSignal] = useState(0);
  const [transferPicker, setTransferPicker] = useState(0);
  const [slow, setSlow] = useState(false);
  const [offline, setOffline] = useState(false);
  const [drawLocked, setDrawLocked] = useState(false);
  const [areaHolds, setAreaHolds] = useState<Record<string, { areaId: string; action: AreaOp; requestId: string }>>({});
  const [failedSave, setFailedSave] = useState(false);
  const [toast, setToast] = useState<UndoToastModel | null>(null);
  const [outcomeToast, setOutcomeToast] = useState<string | null>(null);
  const undoAfterFinish = useRef(false);
  const [pollNonce, setPollNonce] = useState(0);
  const [recents, setRecents] = useState<string[]>([]);
  const [bottomInset, setBottomInset] = useState(0);
  const drawOp = useRef<HeldSave | null>(null),
    areaOps = useRef<Record<string, HeldSave>>({}),
    inflightScope = useRef<"draw" | "area" | null>(null),
    inflightAreaId = useRef(""),
    lock = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const offlineRetry = useRef(createOfflineRetry());
  const autoRetried = useRef(false);
  const fullListPolls = useRef(0);
  const selectedArea = data.territories.find((t) => t.id === selected);
  const recipients = useMemo(
    () => data.members.filter(mayReceiveTerritory),
    [data.members]
  );
  const repOptions = useMemo(
    () =>
      recipients.map((m) => ({
        id: m.id,
        name: m.name,
        detail: youDetail(data.actor.id, m.id, m.team || m.role || ""),
      })),
    [recipients, data.actor.id]
  );
  const userOptions = useMemo(() => {
    const counts = new Map<string, number>();
    data.territories.forEach((t) =>
      counts.set(t.userId, (counts.get(t.userId) || 0) + 1)
    );
    return data.members.map((m) => ({
      id: m.id,
      name: m.name,
      detail: youDetail(
        data.actor.id,
        m.id,
        `${counts.get(m.id) || 0} ${territoryPlural(counts.get(m.id) || 0)} · ${m.team || m.role || "Team member"}`,
      ),
    }));
  }, [data.members, data.territories, data.actor.id]);
  const mapAreas = useMemo(
    () => data.territories.filter((t) => !repFilter || t.userId === repFilter),
    [data.territories, repFilter]
  );
  const visibleRecentIds = useMemo(
    () => visibleRecents(recents, recipients),
    [recents, recipients],
  );
  const visibleRecentChips = useMemo(
    () => visibleRecentIds.flatMap((id) => {
      const member = recipients.find((item) => item.id === id);
      return member ? [{ id, name: member.name, detail: youDetail(data.actor.id, id, member.team || member.role || "") }] : [];
    }),
    [visibleRecentIds, recipients, data.actor.id],
  );
  const filterUser = data.members.find((m) => m.id === repFilter);
  const filterChip = filterUser && recipients.some((member) => member.id === filterUser.id)
    ? { id: filterUser.id, name: filterUser.name }
    : null;
  const areas = useMemo(
    () =>
      data.territories
        .filter(
          (t) =>
            (!repFilter || t.userId === repFilter) &&
            `${t.name} ${t.userName}`
              .toLowerCase()
              .includes(filter.toLowerCase())
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data.territories, filter, repFilter]
  );
  function storage(): RecentStorage {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }
  function liveRequest<T>(body?: Record<string, unknown>, options?: TerritoryRequestOptions) {
    return request<T>(body, { ...options, signal: options?.signal ?? abortRef.current?.signal });
  }
  function armSlow() {
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = setTimeout(() => setSlow(true), TERRITORY_STILL_SAVING_MS);
  }
  function clearSlow() {
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = null;
    setSlow(false);
  }
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    abortRef.current = controller;
    armSlow();
    let offlineHit = false;
    try {
      await fn();
    } catch (e) {
      setCollapsed(false);
      const code = territoryErrorCode(e);
      if (code !== "aborted" && inflightScope.current !== "area") setFailedSave(true);
      if (code === "offline" && !autoRetried.current) {
        offlineHit = true;
        offlineRetry.current.arm(() => run(fn));
      }
      const sentDraw = shouldLockAfterError(e) && inflightScope.current === "draw" && drawOp.current;
      const sentOp = inflightAreaId.current ? areaOps.current[inflightAreaId.current] : undefined;
      const sentArea = shouldLockAfterError(e) && inflightScope.current === "area" && sentOp && sentOp.action !== "create";
      if (sentDraw) setDrawLocked(true);
      if (sentArea && sentOp && sentOp.action !== "create") {
        const action = sentOp.action;
        setAreaHolds((prev) => ({
          ...prev,
          [sentOp.areaId]: { areaId: sentOp.areaId, action, requestId: sentOp.requestId },
        }));
        setDialog(null);
        setReassigning(false);
      }
      if (!sentArea) setError(e instanceof Error ? e.message : "Please try again.");
      if (e instanceof TerritoryAssignmentPaused) {
        setNotice("");
        setDialog(null);
        if (e.progress.id) setSelected(e.progress.id);
        try { await reload(); } catch { /* The saved boundary stays; the drawing stays on screen. */ }
      }
    } finally {
      lock.current = false;
      setBusy(false);
      clearSlow();
      if (abortRef.current === controller) abortRef.current = null;
      if (offlineHit && isDeviceOnline() && !autoRetried.current) {
        const retry = offlineRetry.current.take();
        if (retry) {
          autoRetried.current = true;
          queueMicrotask(() => { void retry(); });
        }
      }
    }
  }
  function userRun(fn: () => Promise<void>) {
    autoRetried.current = false;
    return run(fn);
  }
  async function reload() {
    setData(await liveRequest());
  }
  function start() {
    offlineRetry.current.abandon();
    const hold = drawLocked
      ? { scope: "draw" as const, requestId: drawOp.current?.requestId || "" }
      : null;
    if (!newAreaOpens(hold)) {
      setMode("draw");
      setCollapsed(false);
      setReassigning(false);
      return;
    }
    setCollapsed(true);
    setBoundaryComplete(false);
    setSelected("");
    setDrawingTool("rectangle");
    setMode("draw");
    setPoints([]);
    setReview(null);
    setName("");
    setNameTouched(false);
    setRep(initialAssignmentRep({ repFilter, recipients, actorId: data.actor.id }));
    setError("");
    setMapError("");
    setOverlapId("");
    setNotice("");
    setDrawLocked(false);
    setFailedSave(false);
    setReassigning(false);
    drawOp.current = null;
  }
  function cancel() {
    offlineRetry.current.abandon();
    if (closeDrawSheet(drawLocked) === "hide") {
      setMode("list");
      setCollapsed(false);
      setReassigning(false);
      return;
    }
    setTerritoryPage(0);
    setCollapsed(false);
    setBoundaryComplete(false);
    setMode("list");
    setPoints([]);
    setReview(null);
    setError("");
    setMapError("");
    setOverlapId("");
    setDrawLocked(false);
    setFailedSave(false);
    setReassigning(false);
    drawOp.current = null;
  }
  function redraw(tool = drawingTool) {
    offlineRetry.current.abandon();
    if (drawLocked) return;
    setDrawingTool(tool);
    setMode("draw");
    setBoundaryComplete(false);
    setPoints([]);
    setReview(null);
    setError("");
    setMapError("");
    setOverlapId("");
    setCollapsed(true);
    drawOp.current = null;
  }
  function finishBoundary(next = points) {
    if (drawLocked || next.length < 3) return;
    const decision = decideBoundary(next, data.territories);
    setPoints(decision.points);
    if (!decision.ok) {
      setBoundaryComplete(false);
      setCollapsed(true);
      setMapError(decision.message);
      setOverlapId(decision.overlapId);
      setError("");
      if (!decision.overlapId) setDrawingTool("corners");
      return;
    }
    setMapError("");
    setOverlapId("");
    setBoundaryComplete(true);
    setError("");
    setCollapsed(false);
  }
  function addPoint(p: TerritoryPoint) {
    if (drawLocked || boundaryComplete || busy) return;
    if (drawingTool === "rectangle" && points.length === 1) {
      finishBoundary(rectangleCorners(points[0], p));
    } else
      setPoints((prev) =>
        drawingTool === "rectangle"
          ? [p]
          : prev.length < 80
          ? [...prev, p]
          : prev
      );
  }
  function dropAreaHold(areaId: string) {
    delete areaOps.current[areaId];
    setAreaHolds((prev) => {
      if (!prev[areaId]) return prev;
      const next = { ...prev };
      delete next[areaId];
      return next;
    });
  }
  function capturedContext(userId: string, previousOwnerId = ""): SaveContext {
    return {
      actorId: data.actor.id,
      actedAt: new Date().toISOString(),
      previousOwnerId,
      repName: recipients.find((member) => member.id === userId)?.name || "Rep",
      polygon: points.map((point) => ({ ...point })),
      targetId: userId,
    };
  }
  async function assignTo(userId: string, explicitName?: string) {
    const count = data.territories.length;
    const typed = explicitName ?? (nameTouched ? name : autoAreaName(
      recipients.find((member) => member.id === userId)?.name || "Rep",
      count,
    ));
    const finalName = resolvedTerritoryName(typed, count);
    const context = capturedContext(userId);
    await userRun(async () => {
      if (!boundaryComplete) throw new Error("Finish your boundary on the map first.");
      validateTerritoryPolygon(points);
      inspectRep(userId);
      await mutate({ action: "create", name: finalName, userId, polygon: points }, context);
    });
  }
  async function inspect() {
    await assignTo(rep, nameTouched ? name : undefined);
  }
  function showOutcomeToast(message: string) {
    setNotice("");
    setError("");
    setToast(null);
    setOutcomeToast(message);
  }
  function publishToast(
    kind: UndoToastModel["kind"],
    context: { actorId: string; actedAt: string; previousOwnerId: string; repName: string; polygon: TerritoryPoint[]; targetId: string },
    saved: { id: string; name: string; changed: number; version: string; finishing: boolean; operationId: string },
    capabilities: TerritoryData["capabilities"],
  ) {
    undoAfterFinish.current = false;
    setOutcomeToast(null);
    setToast({
      kind,
      label: toastLabel(kind, saved.name, context.repName, saved.changed, !(saved.finishing && saved.changed === 0)),
      expiresAt: Date.now() + UNDO_TOAST_MS,
      undo: {
        id: saved.id,
        name: saved.name,
        polygon: context.polygon,
        previousOwnerId: context.previousOwnerId,
        targetId: context.targetId,
        assignmentOperationId: saved.operationId,
        version: saved.version,
        changed: saved.changed,
        actorId: context.actorId,
        actedAt: context.actedAt,
      },
      undoRequestId: crypto.randomUUID(),
      pendingUndoBody: null,
      undoing: false,
      error: "",
      canUndo: canUndoAction(kind, capabilities),
      finishing: saved.finishing,
      refreshOnly: false,
    });
  }
  async function finishAreaSave(input: {
    areaId: string;
    action: AreaOp;
    name: string;
    version: string;
    changed: number;
    finishing: boolean;
    operationId: string;
    context?: SaveContext;
    selectId: string;
  }) {
    dropAreaHold(input.areaId);
    setDialog(null);
    setReassigning(false);
    setError("");
    setFailedSave(false);
    setMode("list");
    setCollapsed(true);
    setSelected(input.selectId);
    let fresh = data;
    try {
      fresh = await request();
      setData(fresh);
    } catch {
      setError("Saved successfully, but the list could not refresh. Tap Refresh to see the saved territory.");
    }
    if (input.action === "rename") {
      showOutcomeToast(RENAMED_NOTICE);
      return;
    }
    if (input.context) {
      const area = fresh.territories.find((item) => item.id === input.areaId);
      publishToast(input.action, input.context, {
        id: input.areaId,
        name: area?.name || input.name,
        changed: input.changed,
        version: area?.version || input.version,
        finishing: input.finishing,
        operationId: input.operationId,
      }, fresh.capabilities || data.capabilities);
    }
  }
  async function mutate(
    body: Record<string, unknown>,
    context?: { actorId: string; actedAt: string; previousOwnerId: string; repName: string; polygon: TerritoryPoint[]; targetId: string },
  ) {
    const key = JSON.stringify(body);
    const action: HeldSave["action"] = body.action === "archive"
      ? "delete"
      : body.action === "transfer"
        ? "transfer"
        : body.action === "rename"
          ? "rename"
          : "create";
    const scope = action === "create" ? "draw" : "area";
    const areaId = String(body.id || "");
    const pending = scope === "draw" ? drawOp.current : (areaOps.current[areaId] ?? null);
    const held = scope === "draw" ? drawLocked : areaBlocked(areaHolds, areaId);
    const decision = lockedRequestDecision(pending, held, key);
    if (decision === "blocked") {
      throw new Error(scope === "draw"
        ? "This save already left the phone. Use Start over after it is confirmed."
        : unconfirmedAreaCopy(action as AreaOp));
    }
    const nextOp: HeldSave = decision === "send-new" || !pending
      ? {
          key,
          requestId: crypto.randomUUID(),
          scope,
          areaId,
          action,
          targetUserId: typeof body.userId === "string" ? body.userId : undefined,
          name: typeof body.name === "string" ? body.name : undefined,
          areaName: selectedArea?.name || String(body.name || "Area"),
          body,
          context,
        }
      : { ...pending, context: context ?? pending.context, body };
    if (scope === "draw") drawOp.current = nextOp;
    else areaOps.current[areaId] = nextOp;
    inflightScope.current = scope;
    inflightAreaId.current = areaId;
    if (!isDeviceOnline()) throw territoryFailure("offline");
    const requestId = (scope === "draw" ? drawOp.current : areaOps.current[areaId])!.requestId;
    if (body.action === "create" || body.action === "transfer") {
      const outcome = await saveTerritoryAssignment(
        liveRequest,
        body.action === "create"
          ? {
              kind: "create",
              name: String(body.name || ""),
              userId: String(body.userId || ""),
              polygon: body.polygon,
              requestId,
            }
          : {
              kind: "transfer",
              id: String(body.id || ""),
              version: String(body.version || ""),
              userId: String(body.userId || ""),
              requestId,
            },
        {
          onSummary: (summary) => setData(summary as TerritoryData),
          onProgress: (progress) => {
            armSlow();
            setNotice(
              body.action === "transfer"
                ? `Reassigning on this phone… ${progress.changed} pins saved. Keep this screen open.`
                : `Assigning on this phone… ${progress.changed} pins saved. Keep this screen open. Your boundary is kept.`
            );
          },
        }
      );
      if (context && shouldRememberRep("accepted")) {
        setRecents(pushRecent(storage(), context.actorId, String(body.userId || ""), recipients));
      }
      setDialog(null);
      setReassigning(false);
      if (body.action === "transfer" && repFilter) setRepFilter(String(body.userId));
      const savedId = outcome.id;
      const savedName = String(body.name || selectedArea?.name || "Area");
      if (scope === "area" && action === "transfer") {
        await finishAreaSave({
          areaId,
          action,
          name: savedName,
          version: String(body.version || ""),
          changed: outcome.changed,
          finishing: false,
          operationId: requestId,
          context,
          selectId: savedId,
        });
        return;
      }
      if (scope === "area") dropAreaHold(areaId);
      else {
        drawOp.current = null;
        setDrawLocked(false);
      }
      cancel();
      setError("");
      setCollapsed(true);
      setSelected(savedId);
      let fresh = data;
      try {
        fresh = await liveRequest();
        setData(fresh);
      } catch {
        setError(
          "Saved successfully, but the list could not refresh. Tap Refresh to see the saved territory."
        );
      }
      const area = fresh.territories.find((item) => item.id === savedId);
      if (context) {
        publishToast(
          "create",
          context,
          {
            id: savedId,
            name: area?.name || savedName,
            changed: outcome.changed,
            version: area?.version || String(body.version || ""),
            finishing: !!area?.assignment && area.assignment.done === false,
            operationId: requestId,
          },
          fresh.capabilities || data.capabilities,
        );
      }
      return;
    }
    const result = await liveRequest<{ id: string; changed: number; skipped?: number }>({
      ...body,
      requestId,
    });
    if (action === "delete" || action === "rename") {
      await finishAreaSave({
        areaId,
        action,
        name: selectedArea?.name || "Area",
        version: String(body.version || ""),
        changed: 0,
        finishing: false,
        operationId: requestId,
        context: context
          ? { ...context, previousOwnerId: context.previousOwnerId || selectedArea?.userId || "" }
          : undefined,
        selectId: action === "delete" ? "" : String(result.id || areaId),
      });
      return;
    }
    setNotice("Saved.");
  }
  async function performUndo(source?: UndoToastModel) {
    const current = source ?? toast;
    if (!current || !current.canUndo || current.undoing || current.finishing || lock.current) return;
    const undoRequestId = current.undoRequestId;
    const remaining = Math.max(0, current.expiresAt - Date.now());
    setToast({ ...current, undoing: true, error: "", refreshOnly: false });
    await run(async () => {
      let frozen = current.pendingUndoBody;
      if (!frozen) {
        let version = current.undo.version;
        try {
          const probeBody = await liveRequest(undefined, { version: current.undo.id });
          const probe = versionProbe(probeBody, current.undo.id);
          if (probe.version) version = probe.version;
          if (current.kind === "transfer" && probe.assignmentDone === false) {
            undoAfterFinish.current = true;
            setToast((item) => item && item.undoRequestId === undoRequestId
              ? {
                  ...item,
                  undoing: false,
                  finishing: true,
                  label: UNDO_AFTER_FINISH_LABEL,
                  expiresAt: Date.now() + remaining,
                }
              : item);
            setPollNonce((nonce) => nonce + 1);
            return;
          }
        } catch {
          // The version captured when the action succeeded is the fallback.
        }
        frozen = freezeBody(buildUndoBody(current, version), null);
      }
      const body = parseFrozenBody(frozen!);
      setToast((item) => item && item.undoRequestId === undoRequestId ? { ...item, pendingUndoBody: frozen } : item);
      try {
        const result = await postUntilDone(
          (payload) => liveRequest(payload),
          body,
          current.kind,
        );
        if (current.kind === "create") {
          dropRecent(storage(), current.undo.actorId, current.undo.targetId);
          setRecents(readRecents(storage(), current.undo.actorId));
        }
        if (current.kind === "transfer") showOutcomeToast(MOVED_BACK_LABEL(result.changed));
        else setToast(null);
        try { await reload(); } catch {
          setError("Undone, but the list could not refresh. Tap Refresh.");
        }
      } catch (error) {
        const failure = classifyUndoError(error);
        if (failure.removeUndo) {
          setToast(null);
          setError(failure.message);
          return;
        }
        setToast((item) => item && item.undoRequestId === undoRequestId ? {
          ...item,
          undoing: false,
          error: failure.message,
          refreshOnly: failure.refreshOnly,
          pendingUndoBody: frozen,
          expiresAt: Date.now() + Math.max(remaining, 1000),
        } : item);
      }
    });
  }
  async function checkHeld(areaId: string) {
    const op = areaOps.current[areaId];
    if (!op || op.action === "create" || lock.current) return;
    lock.current = true;
    setBusy(true);
    let decision: "saved" | "missing" | "retry" = "retry";
    try {
      try {
        const body = await request(undefined, { version: op.areaId });
        decision = classifyAreaCheck({
          ok: true,
          body,
          areaId: op.areaId,
          action: op.action,
          targetUserId: op.targetUserId,
          name: op.name,
        });
      } catch (error) {
        const status = error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number"
          ? (error as { status: number }).status
          : undefined;
        decision = classifyAreaCheck({
          ok: false,
          status,
          code: territoryErrorCode(error),
          areaId: op.areaId,
          action: op.action,
        });
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
    if (decision === "missing" && (op.action === "transfer" || op.action === "rename")) {
      dropAreaHold(op.areaId);
      setDialog(null);
      setReassigning(false);
      setCollapsed(true);
      setMode("list");
      showOutcomeToast(AREA_GONE_MESSAGE);
      return;
    }
    if (decision === "saved" || decision === "missing") {
      await finishAreaSave({
        areaId: op.areaId,
        action: op.action,
        name: op.areaName,
        version: op.body.version ? String(op.body.version) : "",
        changed: 0,
        finishing: false,
        operationId: op.requestId,
        context: op.context,
        selectId: op.action === "delete" ? "" : op.areaId,
      });
      return;
    }
    await userRun(() => mutate(op.body, op.context));
  }
  async function startOver() {
    const id = drawOp.current?.requestId;
    if (!id) {
      setDrawLocked(false);
      setFailedSave(false);
      return;
    }
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      let decision: "select-saved" | "clear" | "keep" = "keep";
      try {
        const body = await request(undefined, { version: id });
        decision = classifyStartOver({ ok: true, body, id });
      } catch (error) {
        const status = error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number"
          ? (error as { status: number }).status
          : undefined;
        const code = territoryErrorCode(error);
        decision = classifyStartOver({ ok: false, status, code, id });
      }
      if (decision === "select-saved") {
        setNotice("It was saved");
        setSelected(id);
        setMode("list");
        setBoundaryComplete(false);
        setCollapsed(true);
        setDrawLocked(false);
        setFailedSave(false);
        setError("");
        drawOp.current = null;
        try { setData(await request()); } catch { /* The saved area stays selected. */ }
      } else if (decision === "clear") {
        drawOp.current = null;
        setDrawLocked(false);
        setFailedSave(false);
        setError("");
      } else {
        setDrawLocked(true);
        setError(START_OVER_UNCONFIRMED);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function removeAll() {
    await userRun(async () => {
      const targets = data.territories.filter((t) => t.userId === repFilter);
      try { await deleteUserTerritories(repFilter, targets, (body) => liveRequest(body), deleteOperations.current, (id, removed) => {
        setData((d) => ({
          ...d,
          territories: d.territories.filter((t) => t.id !== id),
        }));
        setNotice(`${removed} of ${targets.length} territories deleted. Pin history is kept.`);
        setSelected("");
        setTerritoryPage(0);
      });
      } catch(e) { try { await reload(); } catch {/* Keep failed items for retry. */} throw e; }
      setDeleteAll(false);
    });
  }
  function openEdit(kind: "rename" | "transfer" | "archive") {
    if (selectedArea && areaBlocked(areaHolds, selectedArea.id)) return;
    setError("");
    if (kind === "transfer") {
      setEditValue(initialTransferRep());
      setReassigning(true);
      setDialog(null);
      return;
    }
    setEditValue(kind === "rename" ? selectedArea?.name || "" : selectedArea?.userId || "");
    setDialog(kind);
  }
  function onRecentRep(userId: string) {
    if (drawLocked || busy || offline) return;
    const count = data.territories.length;
    const person = recipients.find((member) => member.id === userId);
    const nextName = nameTouched ? name : autoAreaName(person?.name || "Rep", count);
    setRep(userId);
    if (!nameTouched) setName(nextName);
    if (recentChipCommitsAssign(data.capabilities?.undo === true)) void assignTo(userId, nextName);
  }
  function onPickedRep(userId: string) {
    if (drawLocked || !userId) return;
    setRep(userId);
    if (!nameTouched) {
      const person = recipients.find((member) => member.id === userId);
      setName(autoAreaName(person?.name || "Rep", data.territories.length));
    }
  }
  useEffect(() => {
    setRecents(readRecents(storage(), data.actor.id));
  }, [data.actor.id]);
  useEffect(() => {
    const sync = () => {
      const on = isDeviceOnline();
      setOffline(!on);
      if (on && !autoRetried.current) {
        const retry = offlineRetry.current.take();
        if (retry) {
          autoRetried.current = true;
          void retry();
        }
      }
    };
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    window.addEventListener("raydar-network-change", sync);
    sync();
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
      window.removeEventListener("raydar-network-change", sync);
    };
  }, []);
  useEffect(() => {
    const node = document.querySelector(".rt-shell .rt-sheet");
    if (!(node instanceof HTMLElement)) return;
    const measure = () => {
      const compact = window.matchMedia("(max-width: 900px)").matches;
      setBottomInset(compact ? Math.round(node.getBoundingClientRect().height) : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [collapsed, mode, boundaryComplete, reassigning]);
  useEffect(() => {
    const shell = document.querySelector(".rt-shell");
    if (!(shell instanceof HTMLElement)) return;
    let frame = 0;
    let later = 0;
    let laterStill = 0;
    const raf = window.requestAnimationFrame?.bind(window) ?? ((fn: () => void) => window.setTimeout(fn, 16));
    const caf = window.cancelAnimationFrame?.bind(window) ?? ((id: number) => window.clearTimeout(id));
    const apply = () => { try { placeTerritoryToast(shell); } catch { /* The shell is not laid out yet. */ } };
    const schedule = () => {
      caf(frame);
      frame = raf(apply);
      window.clearTimeout(later);
      window.clearTimeout(laterStill);
      later = window.setTimeout(apply, 320);
      laterStill = window.setTimeout(apply, 700);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    const watch = () => {
      observer.observe(shell);
      for (const node of shell.querySelectorAll(".rt-sheet, .rt-map-drawing-tools, .rt-map-hint, .rt-map-message, .rt-header, .rt-edit-corner")) {
        if (node instanceof HTMLElement) observer.observe(node);
      }
    };
    watch();
    const mutations = new MutationObserver(() => { watch(); schedule(); });
    mutations.observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"] });
    shell.addEventListener("transitionend", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      caf(frame);
      window.clearTimeout(later);
      window.clearTimeout(laterStill);
      observer.disconnect();
      mutations.disconnect();
      shell.removeEventListener("transitionend", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [mode, collapsed, boundaryComplete, drawingTool, points.length, toast, outcomeToast, mapError]);
  useEffect(() => {
    if (!toast || toast.undoing || toast.error || toast.finishing) return;
    const left = toast.expiresAt - Date.now();
    if (left <= 0) {
      setToast(null);
      return;
    }
    const timer = setTimeout(() => {
      setToast((current) => current && current.undoRequestId === toast.undoRequestId && !current.undoing && !current.error && !current.finishing ? null : current);
    }, left);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!outcomeToast) return;
    const timer = setTimeout(() => setOutcomeToast(null), UNDO_TOAST_MS);
    return () => clearTimeout(timer);
  }, [outcomeToast]);
  useEffect(() => {
    if (!toast?.finishing) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const id = toast.undo.id;
    const token = toast.undoRequestId;
    const snapshot = toast;
    fullListPolls.current = 0;
    // Today's server has no cheap read, so the first gap is the slow interval.
    let lastWasCheap = false;
    const stopWithoutResult = () => {
      undoAfterFinish.current = false;
      const end = toastWhenPollEnds(false);
      setToast((current) => current && current.undoRequestId === token ? {
        ...current,
        finishing: end.finishing,
        canUndo: false,
        label: end.label || current.label,
        error: "",
        expiresAt: Date.now() + UNDO_TOAST_MS,
      } : current);
    };
    const tick = async () => {
      const elapsed = Date.now() - started;
      const plan = planFinishPoll({ elapsedMs: elapsed, fullListReads: fullListPolls.current, lastWasCheap });
      if (stopped) return;
      if (plan.action === "stop" || elapsed > FINISH_POLL_CAP_MS) {
        stopWithoutResult();
        return;
      }
      try {
        const body = await request(undefined, { version: id });
        lastWasCheap = isCheapVersionRead(body);
        if (!lastWasCheap) fullListPolls.current += 1;
        const probe = versionProbe(body, id);
        if (probe.assignmentDone !== false) {
          if (stopped) return;
          if (undoAfterFinish.current) {
            if (lock.current) {
              timer = setTimeout(() => { void tick(); }, FINISH_CHEAP_POLL_MS);
              return;
            }
            undoAfterFinish.current = false;
            void performUndo({ ...snapshot, finishing: false, undoing: false });
            return;
          }
          const end = toastWhenPollEnds(true);
          setToast((current) => current && current.undoRequestId === token ? {
            ...current,
            finishing: end.finishing,
            expiresAt: Date.now() + UNDO_TOAST_MS,
          } : current);
          return;
        }
      } catch {
        lastWasCheap = true;
      }
      const next = planFinishPoll({
        elapsedMs: Date.now() - started,
        fullListReads: fullListPolls.current,
        lastWasCheap,
      });
      if (stopped) return;
      if (next.action === "stop") {
        stopWithoutResult();
        return;
      }
      timer = setTimeout(() => { void tick(); }, next.waitAfterMs);
    };
    const firstWait = planFinishPoll({ elapsedMs: 0, fullListReads: 0, lastWasCheap: false });
    timer = setTimeout(() => { void tick(); }, firstWait.action === "read" ? firstWait.waitAfterMs : FINISH_PROD_POLL_MS);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [toast?.finishing, toast?.undoRequestId, toast?.undo.id, request, pollNonce]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      if (!toast?.canUndo || toast.undoing || toast.finishing || toast.error) return;
      event.preventDefault();
      void performUndo(toast);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toast]);
  function stillSavingBanner() {
    if (!slow || !busy) return null;
    return (
      <div className="rt-still">
        <p>{STILL_SAVING_MESSAGE}</p>
        <button type="button" className="rt-secondary" onClick={() => abortRef.current?.abort()}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="rt-shell">
      <header className="rt-header">
        <Link href="/mobile/more" aria-label="Back to workspace">
          <ArrowLeft size={22} />
        </Link>
        <div>
          <span className="rm-eyebrow">
            TEAM WORKSPACE{preview ? " · DEMO" : ""}
          </span>
          <h1>Territories</h1>
        </div>
        <button
          onClick={() => run(reload)}
          disabled={busy || mode !== "list"}
          aria-label="Refresh territories"
        >
          <RefreshCw size={20} />
        </button>
      </header>
      <div className={`rt-body${collapsed ? " rt-details-collapsed" : ""}`}>
        <section className="rt-map-section">
          <PlaceSearch
            preview={preview}
            disabled={busy}
            onSelect={(p) => {
              setSearchPlace({ ...p });
              setSelected("");
            }}
          />
          <TerritoryMap
            searchPlace={searchPlace}
            drawingTool={drawingTool}
            onDraw={finishBoundary}
            territories={mapAreas}
            selectedId={selected}
            drawing={mode === "draw" && !busy && !boundaryComplete}
            points={points}
            candidates={review?.candidates || NO_CANDIDATES}
            onPoint={addPoint}
            onEdit={finishBoundary}
            bottomInset={bottomInset}
            overlapId={overlapId}
            mapMessage={mapError}
            onSelect={(id) => {
              if (mode === "list") {
                setSelected(id);
                setCollapsed(false);
                setError("");
              }
            }}
          />
          {mode === "draw" && !boundaryComplete && (
            <div className="rt-map-drawing-tools">
              <div
                className="rt-draw-tools"
                role="group"
                aria-label="Boundary tool"
              >
                {(
                  [
                    ["rectangle", "Rectangle"],
                    ["corners", "Corners"],
                    ["freehand", "Draw"],
                  ] as const
                ).map(([tool, label]) => (
                  <button
                    key={tool}
                    aria-pressed={drawingTool === tool}
                    disabled={busy}
                    onClick={() => redraw(tool)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="rt-drawing-actions">
                <button
                  aria-label={
                    drawingTool === "corners" ? "Undo corner" : "Clear area"
                  }
                  disabled={!points.length || busy}
                  onClick={() =>
                    setPoints((p) =>
                      drawingTool === "corners" ? p.slice(0, -1) : []
                    )
                  }
                >
                  <Undo2 size={16} />
                  {drawingTool === "corners" ? "Undo" : "Clear"}
                </button>
                <span aria-live="polite">
                  {drawingTool === "rectangle"
                    ? points.length
                      ? "Tap opposite corner"
                      : "Tap first corner"
                    : drawingTool === "corners"
                    ? `${points.length} corners`
                    : "Trace & lift to finish"}
                </span>
                {drawingTool === "corners" && (
                  <button
                    className="rt-primary"
                    disabled={points.length < 3 || busy}
                    onClick={() => finishBoundary()}
                  >
                    Done <Check size={16} />
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
        <TerritorySheet
          collapsed={collapsed}
          onCollapse={setCollapsed}
          className={mode === "draw" && boundaryComplete ? "rt-sheet-assign" : ""}
          title={
            mode === "list"
              ? "Team territories"
              : mode === "review"
              ? "Review & assign"
              : boundaryComplete
              ? "Boundary ready · Assign or redraw"
              : "Territory details"
          }
        >
          {error && !(mode === "draw" && boundaryComplete) ? (
            <div className="rt-alert" role="alert">
              {error}
            </div>
          ) : null}
          {!data.capabilities?.pagedAssignments && <p className="rt-help">A company server update is needed for large territory assignments and resumable saves. Existing territory tools remain available.</p>}
          {notice && (
            <div className="rt-success" role="status">
              <Check size={18} />
              {notice}
            </div>
          )}
          {mode === "list" ? (
            <>
              <div className="rt-panel-heading">
                <div>
                  <h2>Your team’s areas</h2>
                  <p>Assign, reassign, rename, or remove areas for your team.</p>
                  <p>
                    {data.territories.length} {territoryPlural(data.territories.length)} · {recipients.length}{" "}
                    available reps
                  </p>
                </div>
                <button
                  className="rt-primary"
                  onClick={start}
                  disabled={busy || !recipients.length}
                >
                  <Plus size={18} />
                  New area
                </button>
              </div>
              {!data.actor.team && data.actor.role === "manager" && (
                <p className="rt-help">
                  Only your areas are shown. Ask an admin to set your Team in
                  your user profile to manage other reps.
                </p>
              )}
              <div className="rt-filters">
                <label className="rt-search">
                  <Search size={18} />
                  <input
                    aria-label="Search territories"
                    placeholder="Find a territory or rep"
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                      setTerritoryPage(0);
                    }}
                  />
                </label>
                <PersonPicker
                  label="Choose territory user"
                  value={repFilter}
                  options={userOptions}
                  emptyLabel="All team members"
                  allowAll
                  onChange={(id) => {
                    setRepFilter(id);
                    setSelected("");
                    setTerritoryPage(0);
                  }}
                />
              </div>
              {filterUser && (
                <div className="rt-owner-summary">
                  <strong>{filterUser.name}’s territories</strong>
                  <span>{mapAreas.length} areas</span>
                  <button
                    disabled={busy || !mapAreas.length}
                    onClick={() => {
                      setError("");
                      setNotice("");
                      setDeleteAll(true);
                    }}
                  >
                    Delete all territories
                  </button>
                </div>
              )}
              {selectedArea && (
                <div className="rt-selected">
                  <span className="rm-eyebrow">SELECTED AREA</span>
                  <h3>{selectedArea.name}</h3>
                  <p>
                    {selectedArea.userName} ·{" "}
                    {selectedArea.leadCount ?? selectedArea.leadIds.length}{" "}
                    assigned pins at last save
                  </p>
                  {!dialog && savePanelChrome({
                    slow,
                    busy,
                    heldAction: areaHolds[selectedArea.id]?.action ?? null,
                  }).showCancel ? stillSavingBanner() : null}
                  {areaHolds[selectedArea.id] ? (
                    <div className="rt-alert" role="alert">
                      <p>{unconfirmedAreaCopy(areaHolds[selectedArea.id].action)}</p>
                      <button type="button" onClick={() => { void checkHeld(selectedArea.id); }} disabled={busy}>Check</button>
                    </div>
                  ) : null}
                  {selectedArea.assignment && !selectedArea.assignment.done && <div className="rt-pending">
                    <p>Assignment in progress · {selectedArea.assignment.changed} pins saved. Tap Refresh for progress. If it stops, retry below. Your boundary is kept.</p>
                    <button className="rt-primary" disabled={busy} onClick={() => {
                      const area = selectedArea;
                      if (!area.assignment || area.assignment.done) return;
                      void run(async () => {
                        const outcome = await retryTerritoryAssignment(request, area, {
                          onSummary: (summary) => setData(summary as TerritoryData),
                          onProgress: (progress) => setNotice(`Continuing assignment on this phone… ${progress.changed} pins saved. Keep this screen open. Your boundary is kept.`),
                        });
                        setNotice(outcome.message);
                        try { await reload(); } catch {
                          setError("Assignment continued, but the list could not refresh. Tap Refresh.");
                        }
                      });
                    }}>Retry assignment</button>
                  </div>}
                  <div className="rt-row-actions">
                    <button onClick={() => openEdit("rename")} disabled={busy || areaBlocked(areaHolds, selectedArea.id) || !!selectedArea.assignment && !selectedArea.assignment.done}>
                      <Pencil size={15} />
                      Rename
                    </button>
                    <button
                      onClick={() => openEdit("transfer")}
                      disabled={busy || areaBlocked(areaHolds, selectedArea.id) || !!selectedArea.assignment && !selectedArea.assignment.done}
                    >
                      <ArrowRight size={15} />
                      Reassign
                    </button>
                    <button
                      onClick={() => {
                        if (!selectedArea) return;
                        if (deleteNeedsConfirm(data.capabilities?.restore)) {
                          openEdit("archive");
                          return;
                        }
                        const context = capturedContext(selectedArea.userId, selectedArea.userId);
                        void userRun(() => mutate(
                          { action: "archive", id: selectedArea.id, version: selectedArea.version },
                          context,
                        ));
                      }}
                      disabled={busy || areaBlocked(areaHolds, selectedArea.id)}
                    >
                      Delete territory
                    </button>
                  </div>
                  {reassigning && (
                    <div className="rt-reassign">
                      <p>Choose who gets this area. Nothing is selected until you tap a rep.</p>
                      <RepStrip
                        recents={visibleRecentChips}
                        filterChip={filterChip}
                        selectedId=""
                        disabled={busy || offline || !!(selectedArea && areaBlocked(areaHolds, selectedArea.id))}
                        onSelect={(id) => {
                          if (!selectedArea || id === selectedArea.userId || areaBlocked(areaHolds, selectedArea.id)) return;
                          const context = capturedContext(id, selectedArea.userId);
                          void userRun(() => mutate({
                            action: "transfer",
                            id: selectedArea.id,
                            version: selectedArea.version,
                            userId: id,
                          }, context));
                        }}
                        onBrowse={() => setTransferPicker((value) => value + 1)}
                      />
                      <div className="rt-picker-proxy">
                        <PersonPicker
                          label="New rep"
                          value=""
                          options={repOptions}
                          recent={visibleRecentIds}
                          signalOpen={transferPicker}
                          disabled={busy || areaBlocked(areaHolds, selectedArea?.id || "")}
                          onChange={(id) => {
                            if (!selectedArea || !id || id === selectedArea.userId || areaBlocked(areaHolds, selectedArea.id)) return;
                            const context = capturedContext(id, selectedArea.userId);
                            void userRun(() => mutate({
                              action: "transfer",
                              id: selectedArea.id,
                              version: selectedArea.version,
                              userId: id,
                            }, context));
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
              <div className="rt-list">
                {areas.length ? (
                  areas
                    .slice(territoryPage * 30, territoryPage * 30 + 30)
                    .map((t) => (
                      <button
                        className={`rt-area${
                          selected === t.id ? " selected" : ""
                        }`}
                        key={t.id}
                        onClick={() => {
                          setSelected(t.id);
                          setCollapsed(false);
                        }}
                        aria-pressed={selected === t.id}
                      >
                        <span
                          className="rt-area-icon"
                          style={{ color: t.userColor }}
                        >
                          <MapPinned size={22} />
                        </span>
                        <span>
                          <strong>{t.name}</strong>
                          <small>
                            {t.userName} · {t.leadCount ?? t.leadIds.length}{" "}
                            pins at last save
                          </small>
                        </span>
                        <ArrowRight size={18} />
                      </button>
                    ))
                ) : (
                  <div className="rt-empty">
                    <MapPinned size={30} />
                    <h3>
                      {data.territories.length
                        ? "No matching areas"
                        : "Give every rep a clear area"}
                    </h3>
                    <p>
                      {data.territories.length
                        ? "Try a different name or rep."
                        : "No areas yet. Tap New area and draw around a neighborhood to give a rep their turf."}
                    </p>
                  </div>
                )}
              </div>
              {areas.length > 30 && (
                <div className="rm-directory-paging">
                  <button
                    disabled={!territoryPage}
                    onClick={() => setTerritoryPage((p) => p - 1)}
                  >
                    Previous
                  </button>
                  <span>
                    {territoryPage + 1} / {Math.ceil(areas.length / 30)}
                  </span>
                  <button
                    disabled={(territoryPage + 1) * 30 >= areas.length}
                    onClick={() => setTerritoryPage((p) => p + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
              <p className="rt-help">
                Select an area to see it on the map. Your live pin outcomes stay
                intact.
              </p>
            </>
          ) : (
            <>
              <div className="rt-panel-heading">
                <div>
                  <span className="rm-eyebrow">
                    {mode === "draw"
                      ? boundaryComplete
                        ? "2 · TERRITORY DETAILS"
                        : "1 · DRAW YOUR AREA"
                      : "3 · REVIEW & ASSIGN"}
                  </span>
                  <h2>
                    {mode === "draw"
                      ? boundaryComplete
                        ? "Name & assign"
                        : "Mark the neighborhood"
                      : name}
                  </h2>
                </div>
                <button
                  onClick={cancel}
                  aria-label="Cancel new territory"
                  disabled={busy}
                >
                  <X size={20} />
                </button>
              </div>
              {mode === "draw" ? (
                <>
                  <div className="rt-boundary-summary">
                    <p>
                      {boundaryComplete
                        ? `${points.length} corners · Boundary ready`
                        : "Draw your boundary on the full map, then choose a rep."}
                    </p>
                    <button
                      onClick={() =>
                        boundaryComplete ? redraw() : setCollapsed(true)
                      }
                      disabled={busy || drawLocked}
                    >
                      {boundaryComplete ? "Redraw boundary" : "Open full map"}
                    </button>
                  </div>
                  {boundaryComplete ? (
                    <>
                      <RepStrip
                        recents={visibleRecentChips}
                        filterChip={filterChip}
                        selectedId={rep}
                        disabled={busy || drawLocked || offline}
                        onSelect={onRecentRep}
                        onBrowse={() => setPickerSignal((value) => value + 1)}
                      />
                      <div className="rt-picker-proxy">
                        <PersonPicker
                          label="Assign to"
                          value={rep}
                          options={repOptions}
                          recent={visibleRecentIds}
                          signalOpen={pickerSignal}
                          onChange={onPickedRep}
                          disabled={busy || drawLocked}
                        />
                      </div>
                      <div className="rt-form">
                        <label>
                          Territory name
                          <input
                            maxLength={60}
                            placeholder={areaLabel(data.territories.length)}
                            value={name}
                            onChange={(event) => {
                              setNameTouched(true);
                              setName(event.target.value);
                            }}
                            disabled={busy || drawLocked}
                          />
                        </label>
                      </div>
                      {offline ? <p className="rt-alert" role="status">{territoryFailure("offline").message}</p> : null}
                      {error ? <div className="rt-alert" role="alert">{error}</div> : null}
                      <div className="rt-assign-bar">
                        {slow && busy ? stillSavingBanner() : null}
                        <button
                          className="rt-primary rt-assign"
                          onClick={() => { void assignTo(rep, nameTouched ? name : undefined); }}
                          disabled={!boundaryComplete || points.length < 3 || !rep || busy || offline}
                        >
                          {assignButtonLabel({
                            repName: recipients.find((member) => member.id === rep)?.name || "",
                            busy,
                            failed: failedSave && !busy,
                          })}
                          {busy ? null : <ArrowRight size={18} />}
                        </button>
                        {drawLocked ? (
                          <button type="button" className="rt-secondary" onClick={() => { void startOver(); }}>
                            Start over
                          </button>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <p className="rt-help">
                      {drawingTool === "rectangle"
                        ? "Tap two opposite corners to make a rectangle with four corners. Drag the map to move or pinch to zoom."
                        : drawingTool === "freehand"
                        ? "Trace with one finger and lift. The boundary closes automatically. Drag a corner to adjust the outline."
                        : "Tap at least 3 corners around your area. Drag to move or pinch to zoom."}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="rt-review-owner">
                    For{" "}
                    <strong>
                      {recipients.find((m) => m.id === rep)?.name}
                    </strong>
                  </p>
                  <div className="rt-counts">
                    <div>
                      <strong>{review?.eligible || 0}</strong>
                      <span>available pins</span>
                    </div>
                    <div>
                      <strong>{review?.skipped || 0}</strong>
                      <span>left unchanged</span>
                    </div>
                  </div>
                  <p className="rt-help">
                    Yellow dots are available. Claimed, worked, customer, and
                    other reps’ pins keep their owners and outcomes. This saves
                    the boundary and assigns only the reviewed available pins.
                  </p>
                  {review?.truncated && (
                    <p className="rt-alert" role="alert">
                      Your company server needs the v14.6 territory update to review this entire area. Nothing has been assigned. Keep the boundary and retry after that update.
                    </p>
                  )}
                  <div className="rt-actions">
                    <button onClick={() => redraw()} disabled={busy}>
                      Redraw boundary
                    </button>
                    <button
                      className="rt-primary"
                      disabled={busy || !review || review.truncated}
                      onClick={() =>
                        run(() =>
                          mutate({
                            action: "create",
                            name: name.trim(),
                            userId: rep,
                            polygon: points,
                            candidates: review!.candidates
                              .filter((c) => c.eligible)
                              .map((c) => ({ id: c.id, version: c.version })),
                          })
                        )
                      }
                    >
                      {busy
                        ? "Saving…"
                        : review?.eligible
                        ? `Assign ${review.eligible} pins`
                        : "Save empty area"}
                      <Check size={18} />
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </TerritorySheet>
      </div>
      {deleteAll && filterUser && (
        <MobileDialog
          title="Delete all territories"
          onClose={() => {
            if (!busy) setDeleteAll(false);
          }}
        >
          <div className="rt-dialog">
            <h3>
              {deleteAllTitle(mapAreas.length, filterUser.name)}
            </h3>
            <p>
              Removes this user’s territory boundaries. Door-knocking history,
              pin statuses, notes and appointments are kept.
            </p>
            {stillSavingBanner()}
            {notice && <p role="status">{notice}</p>}
            {error && (
              <p role="alert">
                {error} Any remaining territories are still listed; retry to
                finish.
              </p>
            )}
            <div className="rt-actions">
              <button disabled={busy} onClick={() => setDeleteAll(false)}>
                Cancel
              </button>
              <button
                className="rt-danger"
                disabled={busy || !mapAreas.length}
                onClick={removeAll}
              >
                {busy ? "Deleting…" : "Delete all territories"}
              </button>
            </div>
          </div>
        </MobileDialog>
      )}
      {dialog && dialog !== "transfer" && selectedArea && (
        <MobileDialog
          title={dialog === "rename" ? "Rename territory" : "Delete this territory"}
          onClose={() => {
            if (!busy) setDialog(null);
          }}
        >
          <div className="rt-dialog">
            <h3>{selectedArea.name}</h3>
            {dialog === "rename" ? (
              <label>
                Territory name
                <input
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  maxLength={60}
                  disabled={busy}
                />
              </label>
            ) : (
              <p>
                Only the boundary is removed. No leads are deleted or
                unassigned. {selectedArea.userName} keeps the pin history.
              </p>
            )}
            {error && (
              <p role="alert" className="rt-alert">
                {error}
              </p>
            )}
            {stillSavingBanner()}
            <div className="rt-actions">
              <button onClick={() => setDialog(null)} disabled={busy}>
                Cancel
              </button>
              <button
                className={dialog === "archive" ? "rt-danger" : "rt-primary"}
                disabled={busy || (dialog === "rename" && !editValue.trim())}
                onClick={() => {
                  if (dialog === "archive") {
                    const context = capturedContext(selectedArea.userId, selectedArea.userId);
                    void userRun(() => mutate(
                      { action: "archive", id: selectedArea.id, version: selectedArea.version },
                      context,
                    ));
                    return;
                  }
                  void userRun(() => mutate({
                    action: "rename",
                    id: selectedArea.id,
                    version: selectedArea.version,
                    name: editValue.trim(),
                  }));
                }}
              >
                {busy ? "Saving…" : dialog === "rename" ? "Save name" : "Delete territory"}
              </button>
            </div>
          </div>
        </MobileDialog>
      )}
      {outcomeToast && !toast ? (
        <div className="rt-undo" role="status" aria-live="polite">
          <p>{outcomeToast}</p>
        </div>
      ) : null}
      {toast ? (
        <>
        {stillSavingBanner()}
        <UndoToast
          label={toast.label}
          error={toast.error}
          canUndo={toast.canUndo}
          finishing={toast.finishing}
          undoing={toast.undoing}
          refreshOnly={toast.refreshOnly}
          onUndo={() => { void performUndo(toast); }}
          onRetry={() => { void performUndo(toast); }}
          onRefresh={() => { void userRun(reload); }}
          onDismiss={() => setToast(null)}
        />
        </>
      ) : null}
    </div>
  );
}
