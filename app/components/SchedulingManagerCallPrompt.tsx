'use client';

import { DEMO_SCHEDULING_MANAGER_NOTE } from '@/app/utils/schedulingManagerTel';
import SchedulingManagerCallButton from '@/app/components/SchedulingManagerCallButton';

/** Open the call prompt only after a confirmed successful send. */
export type SchedulingSendResult = 'ok' | 'error' | 'ambiguous';

export function shouldOpenSchedulingCallPrompt(result: SchedulingSendResult): boolean {
  return result === 'ok';
}

export const SCHEDULING_CALL_PROMPT_TITLE = 'Call the Scheduling Manager';
export const SCHEDULING_CALL_PROMPT_BODY =
  'The scheduling manager has been notified. You can call them now.';
export const SCHEDULING_CALL_PROMPT_CLOSE = 'Close';

interface SchedulingManagerCallPromptProps {
  open: boolean;
  isDemo?: boolean;
  onClose: () => void;
  onDialed?: () => void;
}

/**
 * Popup shown after a successful Send Info. The Call button is the shared
 * SchedulingManagerCallButton (tel: only, no auto-dial, no fallback number).
 * Demo accounts never get a tel: link.
 */
export default function SchedulingManagerCallPrompt({
  open,
  isDemo = false,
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
          {isDemo ? (
            <p
              role="status"
              data-testid="scheduling-demo-note"
              className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 text-center"
            >
              {DEMO_SCHEDULING_MANAGER_NOTE}
            </p>
          ) : (
            <SchedulingManagerCallButton onDialed={onDialed} />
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
