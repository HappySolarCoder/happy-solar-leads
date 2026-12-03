"use client";
import { useCallback, useEffect, useState } from "react";

export const PENDING_COUNT_REFRESH_MS = 60_000;

/** Pending-request count for the admin badge. Refreshes on mount, on return to the app and on a slow timer (no reload needed). */
export function usePendingRequestCount(load: () => Promise<number>, enabled: boolean) {
  const [count, setCount] = useState<number | null>(null);
  const refresh = useCallback(async () => {
    try {
      setCount(await load());
    } catch {
      /* Keep the last count; the badge is a hint, never an error. */
    }
  }, [load]);
  useEffect(() => {
    if (!enabled) return;
    const first = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), PENDING_COUNT_REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, refresh]);
  return { count, refresh, setCount };
}
