/** Undo bodies are built here so the JSON key order stays the server fingerprint. */

export const UNDO_TOAST_MS = 10_000;
export const UNDO_FINISH_WAIT_MS = 60_000;
/** Each undo-assignment / restore POST already pages on the server (10). Re-send until done. */

export const UNDO_CHANGED_MESSAGE = "Something changed. Refresh and try again.";
export const UNDO_UNSURE_MESSAGE = "Not sure it went through. Check the list.";
export const STILL_FINISHING_MESSAGE = "Still finishing. Check the area in a moment.";
export const UNDO_AFTER_FINISH_LABEL = "Undoing after it finishes…";

/** Polling stopped without a result. Drop Undo so the toast cannot spin forever. */
export function toastWhenPollEnds(settled: boolean): { finishing: boolean; canUndo: boolean; label: string | null } {
  if (settled) return { finishing: false, canUndo: true, label: null };
  return { finishing: false, canUndo: false, label: STILL_FINISHING_MESSAGE };
}
export const MOVED_BACK_LABEL = (pins: number) => `Moved back · ${pins} pins`;

export type UndoKind = "create" | "transfer" | "delete";

export type UndoSnapshot = {
  id: string;
  name: string;
  polygon: { lat: number; lng: number }[];
  previousOwnerId: string;
  targetId: string;
  assignmentOperationId: string;
  version: string;
  changed: number;
  actorId: string;
  actedAt: string;
};

export type UndoToastModel = {
  kind: UndoKind;
  label: string;
  expiresAt: number;
  undo: UndoSnapshot;
  undoRequestId: string;
  /** Frozen JSON of the first attempt. Retries parse this and do not rebuild. */
  pendingUndoBody: string | null;
  undoing: boolean;
  error: string;
  canUndo: boolean;
  /** Transfer undo waits until the forward assignment is done. */
  finishing: boolean;
  refreshOnly: boolean;
};

export function toastLabel(kind: UndoKind, name: string, rep: string, pins: number, counting = true) {
  if (kind === "create") {
    if (!counting) return `${name} assigned to ${rep}`;
    return `${name} assigned to ${rep} · ${pins} pins`;
  }
  if (kind === "transfer") return `${name} moved to ${rep}`;
  return `${name} deleted\u00A0· pin history kept`;
}

export function canUndoAction(kind: UndoKind, capabilities: { undo?: boolean; restore?: boolean } | undefined) {
  if (kind === "transfer") return true;
  if (kind === "create") return capabilities?.undo === true;
  return capabilities?.restore === true;
}

export function undoAssignmentBody(id: string, version: string, requestId: string) {
  return { action: "undo-assignment", requestId, id, version };
}

export function restoreBody(id: string, version: string, requestId: string) {
  return { action: "restore", requestId, id, version };
}

/** Reverse transfer. Same key order as transferBody in assignAction. */
export function reverseTransferBody(id: string, version: string, previousOwnerId: string, requestId: string) {
  return { action: "begin-assignment", kind: "transfer", requestId, id, version, userId: previousOwnerId };
}

export function buildUndoBody(toast: Pick<UndoToastModel, "kind" | "undo" | "undoRequestId">, version: string) {
  if (toast.kind === "create") return undoAssignmentBody(toast.undo.id, version, toast.undoRequestId);
  if (toast.kind === "delete") return restoreBody(toast.undo.id, version, toast.undoRequestId);
  return reverseTransferBody(toast.undo.id, version, toast.undo.previousOwnerId, toast.undoRequestId);
}

export function freezeBody(body: Record<string, unknown>, frozen: string | null) {
  if (frozen) return frozen;
  return JSON.stringify(body);
}

export function parseFrozenBody(frozen: string): Record<string, unknown> {
  return JSON.parse(frozen) as Record<string, unknown>;
}

/** The clock pauses while Undo is in flight or the forward save is still finishing. */
export function shouldDismissToast(expiresAt: number, now: number, hold: boolean) {
  if (hold) return false;
  return now >= expiresAt;
}

export function resumeExpiry(remainingMs: number, now: number) {
  return now + remainingMs;
}

type Progress = {
  done?: boolean;
  changed?: number;
  scanned?: number;
  id?: string;
  operationId?: string;
  replayed?: boolean;
  resumeRequired?: boolean;
};

/** Matches the server: at most 10 pages inside one call, then the client may send the same body again. */
export const UNDO_PAGE_BUDGET = 10;
export const UNDO_TIME_BUDGET_MS = 60_000;

function undoBudgetError() {
  return Object.assign(new Error("No response from the server. Your boundary is kept. Try again."), {
    status: 0,
    code: "timeout",
    ambiguous: true,
  });
}

export async function postUntilDone(
  request: (body: Record<string, unknown>) => Promise<Progress>,
  firstBody: Record<string, unknown>,
  mode: UndoKind,
  options: { now?: () => number; pageBudget?: number; timeBudgetMs?: number } = {},
): Promise<{ done: boolean; changed: number }> {
  const now = options.now ?? Date.now;
  const started = now();
  const pageBudget = options.pageBudget ?? UNDO_PAGE_BUDGET;
  const timeBudget = options.timeBudgetMs ?? UNDO_TIME_BUDGET_MS;
  const expired = () => now() - started > timeBudget;
  if (expired()) throw undoBudgetError();
  let page: Progress;
  let pages = 0;
  try {
    page = await request(firstBody);
    pages += 1;
  } catch (error) {
    throw error;
  }
  while (page.done === false && pages < pageBudget) {
    if (expired()) throw undoBudgetError();
    const before = page.scanned;
    const nextBody = mode === "create" || mode === "delete"
      ? firstBody
      : {
          action: "continue-assignment",
          id: String(page.id || firstBody.id || ""),
          operationId: String(page.operationId || firstBody.requestId || ""),
        };
    try {
      page = await request(nextBody);
      pages += 1;
    } catch (error) {
      throw error;
    }
    if (page.done === false && typeof before === "number" && page.scanned === before) {
      throw new Error("The undo stopped advancing. Please retry.");
    }
  }
  if (page.done === false) throw new Error("The undo stopped advancing. Please retry.");
  return { done: true, changed: page.changed || 0 };
}

export function classifyUndoError(error: unknown): { message: string; removeUndo: boolean; refreshOnly: boolean } {
  const status = error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number"
    ? (error as { status: number }).status
    : undefined;
  const code = error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : "";
  const ambiguous = !!error && typeof error === "object" && (error as { ambiguous?: unknown }).ambiguous === true;
  if (ambiguous || code === "timeout") {
    return { message: UNDO_UNSURE_MESSAGE, removeUndo: false, refreshOnly: true };
  }
  if (status === 409 || code === "stale_version" || code === "overlap" || code === "nothing_to_undo") {
    return { message: UNDO_CHANGED_MESSAGE, removeUndo: true, refreshOnly: false };
  }
  const message = error instanceof Error && error.message ? error.message : "Please try again.";
  return { message, removeUndo: false, refreshOnly: false };
}
