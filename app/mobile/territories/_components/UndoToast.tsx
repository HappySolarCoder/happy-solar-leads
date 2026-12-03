"use client";

type Props = {
  label: string;
  error?: string;
  canUndo: boolean;
  finishing?: boolean;
  undoing?: boolean;
  refreshOnly?: boolean;
  onUndo: () => void;
  onRetry: () => void;
  onRefresh: () => void;
  onDismiss: () => void;
};

/** One toast. It does not take focus; the Undo button is in the tab order. */
export default function UndoToast({
  label,
  error = "",
  canUndo,
  finishing = false,
  undoing = false,
  refreshOnly = false,
  onUndo,
  onRetry,
  onRefresh,
  onDismiss,
}: Props) {
  const text = error || label;
  return (
    <div className="rt-undo" role="status" aria-live="polite">
      <p>{text}</p>
      <div className="rt-undo-actions">
        {error && refreshOnly ? (
          <button type="button" onClick={onRefresh}>
            Refresh
          </button>
        ) : null}
        {error && !refreshOnly ? (
          <button type="button" onClick={onRetry} disabled={undoing}>
            Retry
          </button>
        ) : null}
        {!error && canUndo ? (
          <button
            type="button"
            className="rt-undo-button"
            onClick={onUndo}
            disabled={undoing || finishing}
            aria-keyshortcuts="Control+Z Meta+Z"
          >
            {finishing ? "Finishing…" : undoing ? "Undoing…" : "Undo"}
          </button>
        ) : null}
        {!error && !canUndo ? (
          <button type="button" onClick={onDismiss}>
            Done
          </button>
        ) : null}
        {error ? (
          <button type="button" onClick={onDismiss}>
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}
