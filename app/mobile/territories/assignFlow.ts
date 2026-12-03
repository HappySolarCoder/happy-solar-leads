import {
  polygonsOverlap,
  validateTerritoryPolygon,
  type ManagedTerritory,
} from "@/app/utils/territoryManager";
import type { TerritoryPoint } from "@/app/types/territory";

/** A new area never copies the filter, the first recipient, or the signed-in manager. */
export function initialAssignmentRep(_input?: {
  repFilter?: string;
  recipients?: { id: string }[];
  actorId?: string;
}): "" {
  return "";
}

/** Transfer starts with nobody selected. Rename still starts from the current name. */
export function initialTransferRep(): "" {
  return "";
}

export function areaLabel(existingCount: number) {
  const n = Math.max(1, existingCount + 1);
  return `Area ${n}`;
}

export function firstName(name: string) {
  const first = name.trim().split(/\s+/)[0];
  return first || "Rep";
}

export function autoAreaName(repName: string, existingCount: number) {
  return `${firstName(repName)} · ${areaLabel(existingCount)}`;
}

export function resolvedTerritoryName(name: string, existingCount: number) {
  const trimmed = name.trim();
  return trimmed || areaLabel(existingCount);
}

export function assignButtonLabel(input: {
  repName: string;
  busy: boolean;
  failed: boolean;
}) {
  if (input.busy) return "Assigning…";
  if (input.failed) return "Try again";
  if (!input.repName) return "Choose a rep";
  return `Assign to ${input.repName}`;
}

/** One-tap assign only when create Undo can put the pins back. Otherwise the chip only selects. */
export function recentChipCommitsAssign(undoAvailable = false) {
  return undoAvailable === true;
}

/**
 * Once a request may have left the phone, later edits stay on that requestId.
 * A different body does not send until Start over learns the first one was not saved.
 */
export function lockedRequestDecision(
  pending: { key: string; requestId: string } | null,
  locked: boolean,
  bodyKey: string,
): "send-same" | "send-new" | "blocked" {
  if (locked && pending) return pending.key === bodyKey ? "send-same" : "blocked";
  if (pending && pending.key === bodyKey) return "send-same";
  return "send-new";
}

export type AreaOp = "transfer" | "delete" | "rename";

/** Transfer, delete, and rename say what failed. A new area still talks about the boundary. */
export function unconfirmedAreaCopy(action: AreaOp): string {
  if (action === "transfer") return "Couldn't confirm the transfer.";
  if (action === "delete") return "Couldn't confirm the delete.";
  return "Couldn't confirm the rename.";
}

export const AREA_GONE_MESSAGE = "That area no longer exists.";
export const RENAMED_NOTICE = "Territory renamed.";

export type ScreenHold =
  | { scope: "draw"; requestId: string }
  | { scope: "area"; requestId: string; areaId: string; action: AreaOp }
  | null;

/** A held transfer or delete does not block drawing a new area. A held new area does. */
export function newAreaOpens(hold: ScreenHold): boolean {
  return hold?.scope !== "draw";
}

/** Only the area whose request may have landed is locked. Every other area stays usable. */
export function areaStaysUsable(hold: ScreenHold, areaId: string): boolean {
  if (!hold || hold.scope !== "area") return true;
  return hold.areaId !== areaId;
}

export type AreaHoldMap = Record<string, { areaId: string; action: AreaOp; requestId: string }>;

/** A hold is per area. Maple being held does not block Parkside. */
export function areaBlocked(holds: AreaHoldMap, areaId: string): boolean {
  return !!holds[areaId];
}

/** Still saving and Cancel while the request is in flight. Check only after that area is held. */
export function savePanelChrome(input: { slow: boolean; busy: boolean; heldAction: AreaOp | null }): {
  showCancel: boolean;
  showCheck: boolean;
  copy: string;
} {
  return {
    showCancel: input.slow && input.busy,
    showCheck: input.heldAction != null && !input.busy,
    copy: input.heldAction ? unconfirmedAreaCopy(input.heldAction) : "",
  };
}

/** The sheet X closes a locked new area without dropping its pending request. */
export function closeDrawSheet(drawLocked: boolean): "hide" | "clear" {
  return drawLocked ? "hide" : "clear";
}

/**
 * While the result is unknown, Check retries with the request that already left.
 * A new id is minted only after that hold is gone.
 */
export function retryRequestId(pendingId: string | null, unknown: boolean, mint: () => string): { id: string; minted: boolean } {
  if (unknown && pendingId) return { id: pendingId, minted: false };
  return { id: mint(), minted: true };
}

type AssignmentRecord = { targetId?: unknown; id?: unknown; done?: unknown } | null | undefined;
function assignmentFacts(assignment: AssignmentRecord) {
  return {
    targetId: typeof assignment?.targetId === "string" ? assignment.targetId : "",
    assignmentId: typeof assignment?.id === "string" ? assignment.id : "",
    // Only an explicit done:true counts. A missing flag is not proof the pins moved.
    assignmentDone: assignment?.done === true,
  };
}

function areaFacts(body: unknown, areaId: string): {
  found: boolean;
  archived: boolean;
  userId: string;
  name: string;
  targetId: string;
  assignmentId: string;
  assignmentDone: boolean;
} {
  const probe = versionProbe(body, areaId);
  if (!body || typeof body !== "object") {
    return { found: probe.found, archived: probe.archived, userId: "", name: "", ...assignmentFacts(null) };
  }
  const record = body as {
    archived?: unknown;
    userId?: unknown;
    name?: unknown;
    assignment?: AssignmentRecord;
    territories?: { id?: string; userId?: string; name?: string; assignment?: AssignmentRecord }[];
  };
  if (Array.isArray(record.territories)) {
    const area = record.territories.find((item) => item.id === areaId);
    return {
      found: !!area,
      archived: false,
      userId: area?.userId || "",
      name: area?.name || "",
      ...assignmentFacts(area?.assignment),
    };
  }
  return {
    found: probe.found,
    archived: probe.archived || record.archived === true,
    userId: typeof record.userId === "string" ? record.userId : "",
    name: typeof record.name === "string" ? record.name : "",
    ...assignmentFacts(record.assignment),
  };
}

/**
 * Check reads that area's version. A confirmed change or a definite miss clears the hold.
 * Anything else retries the same request.
 */
export function classifyAreaCheck(input: {
  ok: boolean;
  status?: number;
  code?: string;
  body?: unknown;
  areaId: string;
  action: AreaOp;
  targetUserId?: string;
  name?: string;
  /** The transfer request this Check is about. An older assignment to the same rep does not count. */
  requestId?: string;
}): "saved" | "missing" | "retry" {
  if (!input.ok) {
    if (input.status === 404 || input.code === "not_found") return input.action === "delete" ? "saved" : "missing";
    return "retry";
  }
  const area = areaFacts(input.body, input.areaId);
  if (!area.found || area.archived) return input.action === "delete" ? "saved" : "missing";
  if (input.action === "delete") return "retry";
  if (input.action === "transfer") {
    // The owner already being the target means it saved. A landed assignment can
    // still report the previous owner in userId, so assignment.targetId also
    // counts, but only once that assignment is done and is this request (when known).
    const target = input.targetUserId;
    if (!target) return "retry";
    if (area.userId === target) return "saved";
    if (
      area.targetId === target &&
      area.assignmentDone &&
      (!input.requestId || area.assignmentId === input.requestId)
    ) return "saved";
    return "retry";
  }
  if (input.name && area.name === input.name) return "saved";
  return "retry";
}

export function saveNeedsRep(rep: string) {
  return !rep;
}

export function inspectRep(rep: string) {
  if (!rep) throw new Error("Choose the rep who will work this area.");
}

export type OverlapHit = { id: string; name: string };

export function overlappingTerritory(
  points: TerritoryPoint[],
  territories: Pick<ManagedTerritory, "id" | "name" | "polygon">[],
): OverlapHit | null {
  for (const area of territories) {
    if (!Array.isArray(area.polygon) || area.polygon.length < 3) continue;
    if (polygonsOverlap(points, area.polygon)) return { id: area.id, name: area.name };
  }
  return null;
}

export type BoundaryDecision =
  | { ok: true; points: TerritoryPoint[] }
  | { ok: false; points: TerritoryPoint[]; message: string; overlapId: string };

/**
 * Client check before the form opens. A failure opens the sheet with the alert;
 * on an overlap the map pans once so every handle can still be reached.
 * The server overlap check still runs; this only saves a round trip.
 */
export function decideBoundary(
  points: TerritoryPoint[],
  territories: Pick<ManagedTerritory, "id" | "name" | "polygon">[],
): BoundaryDecision {
  let polygon: TerritoryPoint[];
  try {
    polygon = validateTerritoryPolygon(points);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Redraw the boundary and try again.";
    return { ok: false, points, message, overlapId: "" };
  }
  const hit = overlappingTerritory(polygon, territories);
  if (hit) {
    return {
      ok: false,
      points: polygon,
      message: `This boundary overlaps ${hit.name}. Drag the corners off ${hit.name}, or redraw.`,
      overlapId: hit.id,
    };
  }
  return { ok: true, points: polygon };
}

export function versionProbe(body: unknown, id: string): {
  found: boolean;
  version: string;
  archived: boolean;
  assignmentDone: boolean | null;
} {
  if (!body || typeof body !== "object") {
    return { found: false, version: "", archived: false, assignmentDone: null };
  }
  const record = body as {
    id?: unknown;
    version?: unknown;
    archived?: unknown;
    assignment?: { done?: boolean } | null;
    territories?: { id?: string; version?: string; assignment?: { done?: boolean } | null }[];
  };
  if (typeof record.version === "string" && (record.id === id || record.id == null) && !Array.isArray(record.territories)) {
    const assignment = record.assignment;
    return {
      found: true,
      version: record.version,
      archived: record.archived === true,
      assignmentDone: assignment ? assignment.done !== false : null,
    };
  }
  const area = record.territories?.find((item) => item.id === id);
  if (!area) return { found: false, version: "", archived: false, assignmentDone: null };
  return {
    found: true,
    version: typeof area.version === "string" ? area.version : "",
    archived: false,
    assignmentDone: area.assignment ? area.assignment.done !== false : null,
  };
}

/** Start over selects a ghost save. It clears the pending id only when that id is absent. */
export function startOverDecision(probe: { found: boolean; archived: boolean }): "select-saved" | "clear" {
  return probe.found && !probe.archived ? "select-saved" : "clear";
}

export const START_OVER_UNCONFIRMED = "Couldn't confirm. Try again.";

/** A failed version check keeps the pending id unless the server definitely does not have it. */
export function classifyStartOver(result: {
  ok: boolean;
  status?: number;
  code?: string;
  body?: unknown;
  id: string;
}): "select-saved" | "clear" | "keep" {
  if (!result.ok) {
    if (result.status === 404 || result.code === "not_found") return "clear";
    return "keep";
  }
  return startOverDecision(versionProbe(result.body, result.id));
}

/** #212 cheap read: one territory version, not the summary list. */
export function versionReadPath(id: string) {
  return `/api/territory-management?version=${encodeURIComponent(id)}`;
}

export function isCheapVersionRead(body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const record = body as { version?: unknown; territories?: unknown };
  return typeof record.version === "string" && !Array.isArray(record.territories);
}

export const FINISH_CHEAP_POLL_MS = 5_000;
export const FINISH_PROD_POLL_MS = 10_000;
export const FINISH_POLL_CAP_MS = 60_000;
/** Today's server answers ?version= with the full list. Do not read that list more than twice. */
export const FINISH_FULL_LIST_MAX = 2;

export function planFinishPoll(input: {
  elapsedMs: number;
  fullListReads: number;
  lastWasCheap: boolean;
}): { action: "stop" } | { action: "read"; waitAfterMs: number } {
  if (input.elapsedMs >= FINISH_POLL_CAP_MS) return { action: "stop" };
  if (!input.lastWasCheap && input.fullListReads >= FINISH_FULL_LIST_MAX) return { action: "stop" };
  return {
    action: "read",
    waitAfterMs: input.lastWasCheap ? FINISH_CHEAP_POLL_MS : FINISH_PROD_POLL_MS,
  };
}

export function createOfflineRetry() {
  let job: null | (() => Promise<void> | void) = null;
  return {
    arm(fn: () => Promise<void> | void) {
      job = fn;
    },
    abandon() {
      job = null;
    },
    take() {
      const fn = job;
      job = null;
      return fn;
    },
  };
}

export type TapStep = { label: string; keys?: number; tap?: boolean };

export function countTapSteps(steps: TapStep[]) {
  return {
    taps: steps.filter((step) => step.tap !== false).length,
    keys: steps.reduce((sum, step) => sum + (step.keys || 0), 0),
    steps: steps.map((step) => step.label),
  };
}

/** Charles's measured 14.31 path. Counts are summed from the steps, not typed in. */
export function legacyTapSteps(task: "draw-assign" | "transfer" | "delete"): TapStep[] {
  if (task === "draw-assign") {
    return [
      { label: "New area" },
      { label: "First corner" },
      { label: "Opposite corner" },
      { label: "Name field" },
      { label: "Type area name", keys: 9, tap: false },
      { label: "Assign to" },
      { label: "Search field" },
      { label: "Type rep search", keys: 4, tap: false },
      { label: "Pick rep" },
      { label: "Save territory" },
    ];
  }
  if (task === "transfer") {
    return [
      { label: "Territory row" },
      { label: "Transfer" },
      { label: "New rep picker" },
      { label: "Search field" },
      { label: "Type rep search", keys: 6, tap: false },
      { label: "Pick rep" },
      { label: "Transfer area" },
    ];
  }
  return [
    { label: "Territory row" },
    { label: "Delete territory" },
    { label: "Confirm delete" },
  ];
}

export function drawAssignSteps(repInRecents: boolean, undoAvailable = false): TapStep[] {
  const steps: TapStep[] = [
    { label: "New area" },
    { label: "First corner" },
    { label: "Opposite corner" },
  ];
  if (repInRecents && recentChipCommitsAssign(undoAvailable)) {
    steps.push({ label: "Recent rep" });
    return steps;
  }
  if (repInRecents) {
    steps.push({ label: "Recent rep" }, { label: "Assign" });
    return steps;
  }
  steps.push({ label: "All reps…" }, { label: "Pick rep" }, { label: "Assign" });
  return steps;
}

export function transferTapSteps(): TapStep[] {
  return [
    { label: "Territory row" },
    { label: "Reassign" },
    { label: "Recent rep" },
  ];
}

/** Single delete confirms only when restore is unavailable. Delete-all always confirms. */
export function deleteNeedsConfirm(restore: boolean | undefined) {
  return restore !== true;
}

export function deleteTapSteps(restore: boolean | undefined): TapStep[] {
  const steps: TapStep[] = [{ label: "Territory row" }, { label: "Delete territory" }];
  if (deleteNeedsConfirm(restore)) steps.push({ label: "Confirm delete" });
  return steps;
}

export function measureTaps(
  era: "before" | "after",
  task: "draw-assign" | "transfer" | "delete",
  options: { repInRecents?: boolean; restore?: boolean; undo?: boolean } = {},
) {
  if (era === "before") return countTapSteps(legacyTapSteps(task));
  if (task === "draw-assign") return countTapSteps(drawAssignSteps(options.repInRecents !== false, options.undo === true));
  if (task === "transfer") return countTapSteps(transferTapSteps());
  return countTapSteps(deleteTapSteps(options.restore));
}

export function territoryPlural(count: number) {
  return count === 1 ? "territory" : "territories";
}

export function deleteAllTitle(count: number, name: string) {
  return `Delete ${count} ${territoryPlural(count)} for ${name}?`;
}

export function repInitials(name: string) {
  const letters = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase();
  return letters || "?";
}

export function youDetail(actorId: string, memberId: string, detail: string) {
  return actorId && actorId === memberId ? "You" : detail;
}
