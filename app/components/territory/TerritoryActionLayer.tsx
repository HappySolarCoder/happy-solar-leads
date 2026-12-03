'use client';

import { Check, Loader2 } from 'lucide-react';
import { recentReps, sheetRoster, UNDO_WINDOW_MS, type Rep } from '@/app/utils/territoryUx';
import type { useTerritoryActions } from './useTerritoryActions';

type Actions = ReturnType<typeof useTerritoryActions>;

const ROW = 'w-full min-h-[52px] px-4 flex items-center justify-between gap-3 text-left text-base border-b border-[#EDF2F7]';
const PRIMARY = 'min-h-[48px] px-5 rounded-xl text-base font-semibold';

/** One bottom sheet for assign and transfer, the Undo toast, and the "still finishing" banner. Mobile first. */
export function TerritoryActionLayer({ actions, roster }: { actions: Actions; roster: Rep[] }) {
  const { flow, selectedRep, save, toast, recents, busy, unfinished } = actions;
  const exclude = flow?.kind === 'transfer' ? flow.fromId : undefined;
  const list = sheetRoster(roster, exclude);
  const quick = recentReps(roster, recents, exclude);
  const isAssign = flow?.kind === 'assign';
  const saving = save.phase === 'saving';
  const pick = (id: string) => (isAssign ? actions.setSelectedRep(id) : void actions.submitTransfer(id));

  return (
    <>
      <style>{`@keyframes territory-undo-bar{from{transform:scaleX(1)}to{transform:scaleX(0)}}`}</style>

      {flow && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center" role="dialog" aria-modal="true" aria-labelledby="territory-sheet-title" data-testid="territory-sheet">
          <button type="button" aria-label="Close" className="absolute inset-0 bg-black/40" onClick={actions.closeFlow} disabled={busy} tabIndex={-1} />
          <div className="relative w-full max-w-lg bg-white rounded-t-2xl shadow-2xl max-h-[48vh] sm:max-h-[88vh] flex flex-col" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
            <div className="px-4 pt-4 pb-2">
              <h2 id="territory-sheet-title" className="text-lg font-bold text-[#2D3748]">
                {isAssign ? 'Assign this area' : `Move ${flow.areaName}’s area to…`}
              </h2>
              {isAssign && <p className="text-sm text-[#718096]">{flow.pinCount} pin{flow.pinCount === 1 ? '' : 's'} inside. Pick a rep, then Save.</p>}
              {isAssign && flow.notice && (
                <p className="mt-2 p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900" role="status" data-testid="boundary-notice">{flow.notice}</p>
              )}
            </div>

            {quick.length > 0 && (
              <div className="px-4 pb-2" data-testid="recent-reps">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#718096] mb-1">Recent</p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {quick.map((r) => (
                    <button key={r.id} type="button" disabled={saving} onClick={() => pick(r.id)} data-rep={r.id}
                      className={`shrink-0 min-h-[44px] px-4 rounded-full border text-sm font-semibold ${selectedRep === r.id ? 'bg-[#FF5F5A] border-[#FF5F5A] text-white' : 'bg-white border-[#CBD5E0] text-[#2D3748]'}`}>
                      {r.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="overflow-y-auto flex-1 min-h-[104px] max-h-[22vh] sm:max-h-[34vh] border-t border-[#EDF2F7]" role="listbox" aria-label="Reps">
              {list.length === 0 && <p className="p-4 text-sm text-[#718096]">No active reps on your team to choose from.</p>}
              {list.map((r) => (
                <button key={r.id} type="button" role="option" aria-selected={selectedRep === r.id} disabled={saving} onClick={() => pick(r.id)} data-rep-row={r.id}
                  className={`${ROW} ${selectedRep === r.id ? 'bg-[#FFF5F5] font-semibold' : ''}`}>
                  <span>{r.name}</span>
                  {selectedRep === r.id && <Check className="w-5 h-5 text-[#FF5F5A]" aria-hidden />}
                </button>
              ))}
            </div>

            {saving && (
              <div className="px-4 py-3 bg-[#F7FAFC] border-t border-[#E2E8F0] flex items-center justify-between gap-3" role="status" data-testid="save-progress">
                <span className="flex items-center gap-2 text-sm text-[#2D3748]"><Loader2 className="w-4 h-4 animate-spin" aria-hidden />{save.label}…{save.slow ? ' Taking longer than usual.' : ''}</span>
                {save.slow && <button type="button" onClick={actions.cancelSave} className="min-h-[44px] px-4 rounded-lg border border-[#CBD5E0] text-sm font-semibold" data-testid="cancel-save">Cancel</button>}
              </div>
            )}
            {save.phase === 'error' && (
              <div className="px-4 py-3 bg-red-50 border-t border-red-200 text-sm text-red-900" role="alert" data-testid="save-error">
                <p>{save.message}</p>
                {save.code !== 'overlap' && save.code !== 'validation' && save.code !== 'not_in_team' && save.code !== 'not_manager' && save.code !== 'permissions_changed' && (selectedRep || !isAssign) && (
                  <button type="button" className="mt-2 min-h-[44px] px-4 rounded-lg bg-white border border-red-300 font-semibold" data-testid="retry-save"
                    onClick={() => (isAssign ? void actions.submitAssign() : selectedRep && void actions.submitTransfer(selectedRep))}>Try again</button>
                )}
              </div>
            )}

            <div className="px-4 py-3 flex gap-3 border-t border-[#E2E8F0]">
              {/* During a slow save the progress row already has Cancel; don't show a second one. */}
              {!(saving && save.slow) && (
                <button type="button" onClick={actions.closeFlow} disabled={busy} className={`${PRIMARY} flex-1 border border-[#CBD5E0] text-[#2D3748] disabled:opacity-50`}>Cancel</button>
              )}
              {isAssign && (
                <button type="button" onClick={() => void actions.submitAssign()} disabled={!selectedRep || busy} data-testid="save-territory"
                  className={`${PRIMARY} flex-1 ${!selectedRep || busy ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-[#FF5F5A] text-white'}`}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="fixed left-3 right-3 bottom-4 z-[80] flex flex-col gap-2 items-center pointer-events-none" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        {unfinished > 0 && (
          <div className="pointer-events-auto max-w-md w-full px-4 py-2 rounded-xl bg-amber-50 border border-amber-300 text-sm text-amber-900" role="status" data-testid="unfinished-banner">
            Still assigning pins for {unfinished} area{unfinished === 1 ? '' : 's'}. This updates by itself.
          </div>
        )}
        {toast && (
          <div className="pointer-events-auto relative overflow-hidden max-w-md w-full px-4 py-3 rounded-xl bg-[#2D3748] text-white shadow-xl flex items-center justify-between gap-3" role={toast.kind === 'error' ? 'alert' : 'status'} data-testid={`toast-${toast.kind}`}>
            <span className="text-sm">{toast.message}</span>
            <span className="flex items-center gap-2 shrink-0">
              {toast.kind === 'undo' && <button type="button" onClick={() => void toast.run()} className="min-h-[44px] px-4 rounded-lg bg-white text-[#2D3748] text-sm font-bold" data-testid="undo">Undo</button>}
              {toast.kind === 'error' && toast.retry && <button type="button" onClick={() => void toast.retry!()} className="min-h-[44px] px-4 rounded-lg bg-white text-[#2D3748] text-sm font-bold" data-testid="toast-retry">Try again</button>}
              {toast.kind !== 'working' && <button type="button" onClick={actions.dismissToast} aria-label="Dismiss" className="min-h-[44px] min-w-[44px] text-white/80 text-lg">×</button>}
            </span>
            {toast.kind === 'undo' && <span className="absolute left-0 bottom-0 h-1 w-full bg-[#FF5F5A] origin-left" style={{ animation: `territory-undo-bar ${UNDO_WINDOW_MS}ms linear forwards` }} />}
          </div>
        )}
      </div>
    </>
  );
}
