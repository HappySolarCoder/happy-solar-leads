import { isDeviceOnline } from "@/app/utils/connectivity";

/** Token read deadline. Nothing has been sent, so this is not ambiguous. */
export const TERRITORY_TOKEN_TIMEOUT_MS = 8_000;
/** Per request deadline. The native transport cannot cancel, so a timeout is ambiguous. */
export const TERRITORY_REQUEST_TIMEOUT_MS = 20_000;
export const TERRITORY_STILL_SAVING_MS = 8_000;

export const TOKEN_TIMEOUT_MESSAGE = "Sign-in is slow. Your boundary is kept. Try again.";
export const REQUEST_TIMEOUT_MESSAGE = "No response from the server. Your boundary is kept. Try again.";
export const SAVE_CANCELLED_MESSAGE = "Save cancelled. Your boundary is kept. Try again.";
export const OFFLINE_SAVE_MESSAGE =
  "You're offline. Your boundary is kept. We'll retry when you're back online.";
export const STILL_SAVING_MESSAGE = "Still saving… Keep Raydar open.";

export type TerritoryTimers = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const defaultTimers: TerritoryTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function territoryFailure(
  kind: "token-timeout" | "timeout" | "aborted" | "offline",
  ambiguous = false,
) {
  if (kind === "token-timeout") {
    return Object.assign(new Error(TOKEN_TIMEOUT_MESSAGE), { status: 0, code: "token-timeout" });
  }
  if (kind === "aborted") {
    return Object.assign(new Error(SAVE_CANCELLED_MESSAGE), { status: 0, code: "aborted" });
  }
  if (kind === "offline") {
    return Object.assign(new Error(OFFLINE_SAVE_MESSAGE), { status: 0, code: "offline" });
  }
  return Object.assign(new Error(REQUEST_TIMEOUT_MESSAGE), {
    status: 0,
    code: "timeout",
    ...(ambiguous ? { ambiguous: true } : {}),
  });
}

export function isAmbiguousTerritoryError(error: unknown) {
  return !!error && typeof error === "object" && (error as { ambiguous?: unknown }).ambiguous === true;
}

/** Lock the form when the server may already have the body. A token timeout or an offline pre-check has not left the phone. */
export function shouldLockAfterError(error: unknown) {
  if (isAmbiguousTerritoryError(error)) return true;
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "aborted" && (error as { leftPhone?: unknown }).leftPhone === true;
}

export async function readTerritoryToken(
  getToken: () => Promise<string | undefined>,
  ms = TERRITORY_TOKEN_TIMEOUT_MS,
  timers: TerritoryTimers = defaultTimers,
): Promise<string> {
  let handle: unknown;
  try {
    const token = await Promise.race([
      getToken(),
      new Promise<string>((_, reject) => {
        handle = timers.setTimeout(() => reject(territoryFailure("token-timeout")), ms);
      }),
    ]);
    if (!token) throw new Error("Sign in again to manage territories.");
    return token;
  } finally {
    timers.clearTimeout(handle);
  }
}

/**
 * Race a request that the native transport cannot cancel. Abort rejects this wait
 * immediately and the signal makes a late result throw inside apiFetch.
 * A POST that hits the deadline is ambiguous: the server may already have saved.
 */
export async function raceTerritorySend<T>(
  send: (signal: AbortSignal) => Promise<T>,
  options: {
    ms?: number;
    signal?: AbortSignal;
    timers?: TerritoryTimers;
    /** True for a mutation. A summary GET timeout has not saved anything. */
    ambiguous?: boolean;
    now?: () => number;
    listen?: (type: string, listener: () => void) => () => void;
  } = {},
): Promise<T> {
  const ms = options.ms ?? TERRITORY_REQUEST_TIMEOUT_MS;
  const timers = options.timers ?? defaultTimers;
  const now = options.now ?? Date.now;
  const controller = new AbortController();
  const outer = options.signal;
  const onOuter = () => controller.abort();
  if (outer?.aborted) controller.abort();
  else outer?.addEventListener("abort", onOuter, { once: true });

  const started = now();
  const alreadyAborted = options.signal?.aborted === true;
  let handle: unknown;
  let unlisten = () => {};
  try {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (run: () => void) => {
        if (settled) return;
        settled = true;
        run();
      };
      const timeout = () => {
        controller.abort();
        finish(() => reject(territoryFailure("timeout", options.ambiguous === true)));
      };
      handle = timers.setTimeout(timeout, ms);
      if (outer) {
        controller.signal.addEventListener("abort", () => {
          if (!outer.aborted) return;
          const error = territoryFailure("aborted");
          if (!alreadyAborted) Object.assign(error, { leftPhone: true });
          finish(() => reject(error));
        });
      }
      const onVisible = () => {
        if (now() - started >= ms) timeout();
      };
      if (options.listen) unlisten = options.listen("visibilitychange", onVisible);
      else if (typeof document !== "undefined") {
        const listener = () => {
          if (document.visibilityState === "visible") onVisible();
        };
        document.addEventListener("visibilitychange", listener);
        unlisten = () => document.removeEventListener("visibilitychange", listener);
      }
      send(controller.signal).then(
        (value) => {
          if (controller.signal.aborted) return;
          finish(() => resolve(value));
        },
        (error) => {
          if (settled) return;
          if (controller.signal.aborted && !outer?.aborted) {
            finish(() => reject(territoryFailure("timeout", options.ambiguous === true)));
            return;
          }
          if (controller.signal.aborted && outer?.aborted && !alreadyAborted) {
            finish(() => reject(Object.assign(territoryFailure("aborted"), { leftPhone: true })));
            return;
          }
          finish(() => reject(error));
        },
      );
    });
  } finally {
    timers.clearTimeout(handle);
    outer?.removeEventListener("abort", onOuter);
    unlisten();
  }
}

/** Hang until the preview releases the save, or Cancel aborts it. */
export function raceHang(signal: AbortSignal | undefined, released: Promise<void>): Promise<void> {
  if (signal?.aborted) return Promise.reject(Object.assign(territoryFailure("aborted"), { leftPhone: true }));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(Object.assign(territoryFailure("aborted"), { leftPhone: true }));
    };
    const onRelease = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort);
    released.then(onRelease, onAbort);
  });
}

export function assertOnlineForSave(online: () => boolean = isDeviceOnline) {
  if (!online()) throw territoryFailure("offline");
}
