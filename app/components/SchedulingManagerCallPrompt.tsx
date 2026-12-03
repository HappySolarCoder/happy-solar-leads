'use client';

import { Phone } from 'lucide-react';
import {
  DEMO_SCHEDULING_MANAGER_NOTE,
  UNSET_SCHEDULING_MANAGER_NOTE,
  type SchedulingManagerCallState,
} from '@/app/utils/schedulingManagerTel';

/** Open the call prompt only after a confirmed successful send. */
export type SchedulingSendResult = 'ok' | 'error' | 'ambiguous';

export function shouldOpenSchedulingCallPrompt(result: SchedulingSendResult): boolean {
  return result === 'ok';
}

export const SCHEDULING_CALL_PROMPT_TITLE = 'Call the Scheduling Manager';
export const SCHEDULING_CALL_PROMPT_BODY =
  'The scheduling manager has been notified. You can call them now.';
export const SCHEDULING_CALL_PROMPT_CLOSE = 'Close';
export const SCHEDULING_CALL_PROMPT_CALL = 'Call Scheduling Manager';

interface SchedulingManagerCallPromptProps {
  open: boolean;
  call: SchedulingManagerCallState;
  onClose: () => void;
  onDialed?: () => void;
}

/**
 * Popup shown after a successful Send Info. The tel: link only opens the
 * dialer, pre-filled; it never places the call. Demo accounts and a missing
 * number never get a tel: link. Call-state kinds match #217 so the two merge cleanly.
 */
export default function SchedulingManagerCallPrompt({
  open,
  call,
  onClose,
  onDialed,
}: SchedulingManagerCallPromptProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/50"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="scheduling-call-prompt-title"
        className="relative z-[131] bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6"
      >
        <h2
          id="scheduling-call-prompt-title"
          className="text-xl font-bold text-[#2D3748] text-center"
        >
          {SCHEDULING_CALL_PROMPT_TITLE}
        </h2>
        <p className="mt-2 text-sm text-[#718096] text-center">
          {SCHEDULING_CALL_PROMPT_BODY}
        </p>

        <div className="mt-5 space-y-3">
          {call.kind === 'demo' && (
            <p
              role="status"
              data-testid="scheduling-demo-note"
              className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 text-center"
            >
              {DEMO_SCHEDULING_MANAGER_NOTE}
            </p>
          )}
          {call.kind === 'call' && (
            <a
              href={call.href}
              onClick={() => onDialed?.()}
              aria-label={SCHEDULING_CALL_PROMPT_CALL}
              className="w-full px-4 py-3 bg-[#48BB78] hover:bg-[#38A169] text-white rounded-lg font-semibold no-underline transition-colors flex items-center justify-center gap-2"
            >
              <Phone className="w-5 h-5" />
              {SCHEDULING_CALL_PROMPT_CALL}
            </a>
          )}
          {call.kind === 'unset' && (
            <p
              role="status"
              className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 text-center"
            >
              {UNSET_SCHEDULING_MANAGER_NOTE}
            </p>
          )}

          <button
            type="button"
            onClick={onClose}
            className="w-full px-4 py-3 bg-[#EDF2F7] hover:bg-[#E2E8F0] text-[#2D3748] rounded-lg font-semibold transition-colors"
          >
            {SCHEDULING_CALL_PROMPT_CLOSE}
          </button>
        </div>
      </div>
    </div>
  );
}
