import type { TerritoryPoint } from "@/app/types/territory";
import { apiFetch as requestApi } from "@/app/utils/apiFetch";
import { isDeviceOnline } from "@/app/utils/connectivity";

/** One bounded attempt. The server answers in well under this; past it the result is "unknown", never "failed". */
export const CREATE_TIMEOUT_MS = 20_000;
export const CREATE_PATH = "/api/territory-requests";

export type SendFailureCode =
  | "offline"
  | "timeout"
  | "network"
  | "sign_in"
  | "request_cap"
  | "test_account"
  | "not_approved"
  | "validation"
  | "request_conflict"
  | "server_error"
  | "unknown";

/** `ambiguous`: the server may have created the request. Retry with the SAME id; it can never create a second one. */
export class RequestSendError extends Error {
  readonly code: SendFailureCode;
  readonly status: number;
  readonly ambiguous: boolean;
  constructor(code: SendFailureCode, message: string, status = 0, ambiguous = false) {
    super(message);
    this.name = "RequestSendError";
    this.code = code;
    this.status = status;
    this.ambiguous = ambiguous;
  }
}

const COPY: Record<Exclude<SendFailureCode, "request_cap" | "validation" | "test_account" | "not_approved">, string> = {
  offline: "You're offline. Your area is saved on this screen. Reconnect, then tap Request territory.",
  timeout: "That took too long and may or may not have gone through. Tap Request territory again; it will not be sent twice.",
  network: "The connection dropped. Tap Request territory again; it will not be sent twice.",
  sign_in: "Your session ended. Sign in again, then come back and tap Request territory.",
  request_conflict: "That request could not be saved. Redraw the area and send it again.",
  server_error: "The server had a problem. Tap Request territory again; it will not be sent twice.",
  unknown: "The request could not be sent. Tap Request territory again; it will not be sent twice.",
};

/** The server's own text is shown for the codes where it tells the rep what to do (cap, validation, test account, approval). */
export function requestErrorMessage(code: SendFailureCode, serverMessage?: string): string {
  if (code === "request_cap" || code === "validation" || code === "test_account" || code === "not_approved") {
    return serverMessage || "The request was not accepted.";
  }
  return COPY[code];
}

/** A definitive answer from the server (it did NOT create the request): the saved attempt can be dropped. */
export function isDefinitive(error: unknown): boolean {
  return error instanceof RequestSendError && !error.ambiguous && error.code !== "offline";
}

export type CreateInput = { id: string; name: string; note: string; polygon: TerritoryPoint[] };

type Deps = {
  token: () => Promise<string | undefined>;
  fetcher?: (path: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  online?: () => boolean;
};

/** POST /api/territory-requests {action:'create'}. Bounded, never hangs, and every failure carries a code. */
export async function createRequestOnServer(input: CreateInput, deps: Deps): Promise<{ replayed: boolean }> {
  const online = deps.online ?? isDeviceOnline;
  if (!online()) throw new RequestSendError("offline", requestErrorMessage("offline"));
  const controller = new AbortController();
  const timeoutMs = deps.timeoutMs ?? CREATE_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    // The token wait is inside the bound too: a stuck token refresh must not hang the button.
    const token = await Promise.race([
      deps.token(),
      new Promise<undefined>((resolve) => controller.signal.addEventListener("abort", () => resolve(undefined), { once: true })),
    ]);
    if (timedOut) throw new RequestSendError("timeout", requestErrorMessage("timeout"), 0, false);
    if (!token) throw new RequestSendError("sign_in", requestErrorMessage("sign_in"), 401);
    const response = await Promise.race([
      (deps.fetcher ?? requestApi)(CREATE_PATH, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", ...input }),
        signal: controller.signal,
      }),
      // Native HTTP cannot be cancelled in flight, so the bound is enforced here as well.
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })),
    ]);
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string; replayed?: boolean };
    if (response.ok) return { replayed: body.replayed === true };
    const code = (["sign_in", "request_cap", "test_account", "not_approved", "validation", "request_conflict", "server_error"] as const).find((c) => c === body.code) ?? (response.status >= 500 ? "server_error" : "unknown");
    // A 5xx may have happened after the write: the same id makes a retry safe, and it is not definitive.
    throw new RequestSendError(code, requestErrorMessage(code, body.error), response.status, response.status >= 500);
  } catch (error) {
    if (error instanceof RequestSendError) throw error;
    // Aborted by the bound, or the transport failed: the server may have received it.
    if (timedOut) throw new RequestSendError("timeout", requestErrorMessage("timeout"), 0, true);
    throw new RequestSendError("network", requestErrorMessage("network"), 0, true);
  } finally {
    clearTimeout(timer);
  }
}

/** The unfinished attempt, kept across closing and reopening the screen so the same request id is reused. */
export type SavedAttempt = { key: string; id: string; name: string; note: string; polygon: TerritoryPoint[] };
export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const slot = (uid: string) => `raydar.territoryRequestAttempt.${uid}`;

export function defaultStore(): KeyValueStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
export function attemptKey(input: { name: string; note: string; polygon: TerritoryPoint[] }): string {
  return JSON.stringify({ polygon: input.polygon, name: input.name.trim(), note: input.note.trim() });
}
function asAttempt(value: unknown): SavedAttempt | null {
  const v = value as SavedAttempt;
  return v && typeof v.id === "string" && typeof v.key === "string" && Array.isArray(v.polygon) ? v : null;
}

export function loadAttempt(store: KeyValueStore | null, uid: string): SavedAttempt | null {
  try {
    const raw = store?.getItem(slot(uid));
    const fromStore = raw ? asAttempt(JSON.parse(raw)) : null;
    if (fromStore) {
      memory.set(uid, fromStore);
      return fromStore;
    }
  } catch {
    /* corrupt storage: fall through to memory */
  }
  return memory.get(uid) ?? null;
}

/** For tests that simulate an app restart against the same storage. */
export function resetAttemptMemory(): void {
  memory.clear();
}
const memory = new Map<string, SavedAttempt>();

function remember(uid: string, value: SavedAttempt | null, store: KeyValueStore | null) {
  if (value) memory.set(uid, value);
  else memory.delete(uid);
  try {
    if (value) store?.setItem(slot(uid), JSON.stringify(value));
    else store?.removeItem(slot(uid));
  } catch {
    /* storage full or blocked: the in-memory attempt still protects this session */
  }
}

/** Same content as the saved attempt reuses its id; anything else gets a new one. Saved BEFORE the request goes out. */
export function beginAttempt(store: KeyValueStore | null, uid: string, input: { name: string; note: string; polygon: TerritoryPoint[] }, mint: () => string = () => crypto.randomUUID()): SavedAttempt {
  // An unfinished attempt (ambiguous result or a remount after one) locks name, note and polygon
  // to the persisted id. Editing cannot mint a second request; a retry sends the locked fields.
  const saved = loadAttempt(store, uid);
  if (saved) return saved;
  const next: SavedAttempt = { key: attemptKey(input), id: mint(), name: input.name.trim(), note: input.note.trim(), polygon: input.polygon };
  remember(uid, next, store);
  return next;
}
export function clearAttempt(store: KeyValueStore | null, uid: string): void {
  remember(uid, null, store);
}
