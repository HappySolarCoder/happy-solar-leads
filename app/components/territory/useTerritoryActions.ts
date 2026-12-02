'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Territory, TerritoryPoint } from '@/app/types/territory';
import {
  archiveTerritoryViaApi, createTerritoryViaApi, restoreTerritoryViaApi, TerritoryApiError, territoryErrorMessage,
  transferTerritoryViaApi, undoAssignmentViaApi, type TerritoryApiDeps, type TerritoryAssignmentState,
} from '@/app/utils/territoryApi';
import { pollDelayMs, readRecentReps, rememberRep, SAVE_CANCEL_AFTER_MS, UNDO_WINDOW_MS, type Rep } from '@/app/utils/territoryUx';

export type ManagedTerritory = Territory & { assignment?: TerritoryAssignmentState };

export type Flow =
  | { kind: 'assign'; boundary: TerritoryPoint[]; notice: string | null; pinCount: number }
  | { kind: 'transfer'; territoryId: string; areaName: string; fromId: string; version: string };

export type SaveState = { phase: 'idle' | 'saving' | 'error'; slow: boolean; message: string; code: string; label: string };
export type ToastState =
  | { kind: 'undo'; message: string; run: () => Promise<void> }
  | { kind: 'working'; message: string }
  | { kind: 'error'; message: string; retry: (() => Promise<void>) | null }
  | { kind: 'info'; message: string };

const IDLE: SaveState = { phase: 'idle', slow: false, message: '', code: '', label: '' };

type Options = {
  api: TerritoryApiDeps;
  roster: Rep[];
  territories: ManagedTerritory[];
  /** Reload territories and pins after a change. */
  reload: () => Promise<unknown>;
  /** Cheap reload of the territory summary only (used by polling). */
  refreshTerritories: () => Promise<unknown>;
  storage?: Parameters<typeof readRecentReps>[0];
};

/**
 * One owner for the three territory writes a manager does on the web (assign, transfer, delete) and their Undo.
 * - No default rep. Assign saves only after a rep is picked. Transfer commits on the rep tap.
 * - Every save is bounded: the request times out on its own (api.timeoutMs), a Cancel appears after 8 s, and a retry
 *   reuses the same requestId, so a slow success followed by Try again can not double-assign.
 * - Create, transfer and delete each leave a 10 s Undo toast. Undo fetches the version first and re-sends one requestId.
 * - While any territory reports assignment.done === false the summary is polled (5 s, backing off to 30 s).
 */
export function useTerritoryActions({ api, roster, territories, reload, refreshTerritories, storage }: Options) {
  const [flow, setFlow] = useState<Flow | null>(null);
  const [selectedRep, setSelectedRep] = useState<string>('');
  const [save, setSave] = useState<SaveState>(IDLE);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [recents, setRecents] = useState<string[]>([]);
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const busy = save.phase === 'saving';

  useEffect(() => { setRecents(readRecentReps(storage)); }, [storage]);
  useEffect(() => () => {
    mounted.current = false;
    abort.current?.abort();
    if (slowTimer.current) clearTimeout(slowTimer.current);
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const clearToastTimer = () => { if (toastTimer.current) { clearTimeout(toastTimer.current); toastTimer.current = null; } };
  const showToast = useCallback((next: ToastState | null, autoDismissMs?: number) => {
    clearToastTimer();
    setToast(next);
    if (next && autoDismissMs) toastTimer.current = setTimeout(() => setToast(null), autoDismissMs);
  }, []);

  /** Runs one bounded save. Returns the result, or null after showing the error (sheet stays open for Try again). */
  const guarded = useCallback(async <T,>(label: string, fn: (deps: TerritoryApiDeps) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> => {
    const controller = new AbortController();
    abort.current = controller;
    setSave({ phase: 'saving', slow: false, message: '', code: '', label });
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = setTimeout(() => { if (mounted.current) setSave((s) => (s.phase === 'saving' ? { ...s, slow: true } : s)); }, SAVE_CANCEL_AFTER_MS);
    try {
      const value = await fn({ ...api, signal: controller.signal });
      if (mounted.current) setSave(IDLE);
      return { ok: true, value };
    } catch (error) {
      const code = error instanceof TerritoryApiError ? error.code : '';
      if (mounted.current) setSave({ phase: 'error', slow: false, message: territoryErrorMessage(error), code, label });
      return { ok: false, error };
    } finally {
      if (slowTimer.current) { clearTimeout(slowTimer.current); slowTimer.current = null; }
      if (abort.current === controller) abort.current = null;
    }
  }, [api]);

  const cancelSave = useCallback(() => { abort.current?.abort(); }, []);

  const closeFlow = useCallback(() => {
    if (busy) return;
    setFlow(null); setSelectedRep(''); setSave(IDLE); attempt.current = null;
  }, [busy]);

  const remember = useCallback((id: string) => setRecents(rememberRep(id, storage)), [storage]);

  const undoFor = useCallback((verb: string, run: (requestId: string) => Promise<{ changed?: number }>): ToastState => {
    // One requestId per Undo intent; a failed or timed-out Undo keeps it for Try again, so it can never apply twice.
    const requestId = crypto.randomUUID();
    let inFlight = false;
    const run1 = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      showToast({ kind: 'working', message: `Undoing ${verb}…` });
      try {
        await run(requestId);
        await reload();
        showToast({ kind: 'info', message: `Undone: ${verb}.` }, 6000);
      } catch (error) {
        showToast({ kind: 'error', message: `Could not undo. ${territoryErrorMessage(error)}`, retry: run1 });
      } finally {
        inFlight = false;
      }
    };
    return { kind: 'undo', message: verb, run: run1 };
  }, [reload, showToast]);

  // ---- assign ----
  const startAssign = useCallback((boundary: TerritoryPoint[], notice: string | null, pinCount: number) => {
    if (busy) return;
    setFlow({ kind: 'assign', boundary, notice, pinCount });
    setSelectedRep(''); setSave(IDLE); attempt.current = null; showToast(null);
  }, [busy, showToast]);

  const submitAssign = useCallback(async () => {
    if (!flow || flow.kind !== 'assign' || !selectedRep || busy) return;
    const rep = roster.find((r) => r.id === selectedRep);
    if (!rep) { setSave({ phase: 'error', slow: false, message: 'That rep is no longer available. Pick another.', code: 'rep_required', label: '' }); return; }
    const key = JSON.stringify([rep.id, flow.boundary]);
    const same = attempt.current?.key === key ? attempt.current : null;
    const current = same ?? { key, requestId: crypto.randomUUID() };
    attempt.current = current;
    const result = await guarded('Saving this area', (deps) => createTerritoryViaApi(deps, { requestId: current.requestId, userId: rep.id, name: `${rep.name}’s area`, polygon: flow.boundary }));
    if (!result.ok) { if ((result.error as TerritoryApiError)?.code === 'overlap' || (result.error as TerritoryApiError)?.code === 'stale_version') await reload().catch(() => {}); return; }
    attempt.current = null;
    remember(rep.id);
    setFlow(null); setSelectedRep('');
    await reload().catch(() => {});
    const created = result.value;
    showToast({ ...undoFor('the new area', (requestId) => undoAssignmentViaApi(api, { id: created.id, requestId })), message: `Assigned ${created.changed} pin${created.changed === 1 ? '' : 's'} to ${rep.name}.` }, UNDO_WINDOW_MS);
  }, [flow, selectedRep, busy, roster, guarded, reload, remember, showToast, undoFor, api]);

  // ---- transfer (a rep tap commits it) ----
  const startTransfer = useCallback((territoryId: string) => {
    if (busy) return;
    const t = territories.find((x) => x.id === territoryId);
    if (!t) return;
    if (!t.version) { showToast({ kind: 'error', message: 'This territory is out of date. Reload the page and try again.', retry: null }); return; }
    if (t.assignment && t.assignment.done === false) { showToast({ kind: 'error', message: 'This territory is still finishing its last assignment. Wait a moment, then try again.', retry: null }); return; }
    setFlow({ kind: 'transfer', territoryId, areaName: t.userName, fromId: t.userId, version: t.version });
    setSelectedRep(''); setSave(IDLE); attempt.current = null; showToast(null);
  }, [busy, territories, showToast]);

  const submitTransfer = useCallback(async (repId: string) => {
    if (!flow || flow.kind !== 'transfer' || busy) return;
    const rep = roster.find((r) => r.id === repId);
    if (!rep) return;
    setSelectedRep(rep.id);
    const key = JSON.stringify([flow.territoryId, flow.version, rep.id]);
    const same = attempt.current?.key === key ? attempt.current : null;
    const current = same ?? { key, requestId: crypto.randomUUID() };
    attempt.current = current;
    const result = await guarded(`Moving this area to ${rep.name}`, (deps) => transferTerritoryViaApi(deps, { requestId: current.requestId, id: flow.territoryId, version: flow.version, userId: rep.id }));
    if (!result.ok) { if ((result.error as TerritoryApiError)?.code === 'stale_version') await reload().catch(() => {}); return; }
    attempt.current = null;
    remember(rep.id);
    setFlow(null); setSelectedRep('');
    await reload().catch(() => {});
    const done = result.value;
    showToast({ ...undoFor('the transfer', (requestId) => undoAssignmentViaApi(api, { id: done.id, requestId })), message: `Moved ${flow.areaName}’s area to ${rep.name} (${done.changed} pin${done.changed === 1 ? '' : 's'}).` }, UNDO_WINDOW_MS);
  }, [flow, busy, roster, guarded, reload, remember, showToast, undoFor, api]);

  // ---- delete ----
  const deleteRequest = useRef<{ id: string; requestId: string } | null>(null);
  const deleteTerritory = useCallback(async (territoryId: string) => {
    if (busy) return;
    const t = territories.find((x) => x.id === territoryId);
    if (!t) return;
    if (!t.version) { showToast({ kind: 'error', message: 'This territory is out of date. Reload the page and try again.', retry: null }); return; }
    const same = deleteRequest.current?.id === territoryId ? deleteRequest.current : null;
    const current = same ?? { id: territoryId, requestId: crypto.randomUUID() };
    deleteRequest.current = current;
    showToast({ kind: 'working', message: `Deleting ${t.userName}’s area…` });
    const result = await guarded('Deleting this area', (deps) => archiveTerritoryViaApi(deps, { id: territoryId, version: t.version!, requestId: current.requestId }));
    if (!result.ok) {
      const msg = territoryErrorMessage(result.error);
      showToast({ kind: 'error', message: `${msg} Nothing was changed.`, retry: () => deleteTerritory(territoryId) });
      if ((result.error as TerritoryApiError)?.code === 'stale_version') await reload().catch(() => {});
      setSave(IDLE);
      return;
    }
    deleteRequest.current = null;
    await reload().catch(() => {});
    showToast({ ...undoFor('the delete', (requestId) => restoreTerritoryViaApi(api, { id: territoryId, requestId })), message: `Deleted ${t.userName}’s area. Pins stay with their rep.` }, UNDO_WINDOW_MS);
  }, [busy, territories, guarded, reload, showToast, undoFor, api]);

  // ---- poll the summary while any assignment is unfinished ----
  const unfinished = territories.filter((t) => t.assignment && t.assignment.done === false).length;
  useEffect(() => {
    if (unfinished === 0) return;
    let attemptNo = 0;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      await refreshTerritories().catch(() => {});
      attemptNo += 1;
      if (!stopped) timer = setTimeout(tick, pollDelayMs(attemptNo));
    };
    timer = setTimeout(tick, pollDelayMs(0));
    return () => { stopped = true; clearTimeout(timer); };
  }, [unfinished, refreshTerritories]);

  return {
    flow, selectedRep, setSelectedRep, save, toast, recents, busy, unfinished,
    startAssign, submitAssign, startTransfer, submitTransfer, deleteTerritory,
    cancelSave, closeFlow, dismissToast: () => showToast(null),
  };
}
