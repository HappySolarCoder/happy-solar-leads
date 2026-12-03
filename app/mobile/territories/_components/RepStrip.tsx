"use client";

import { repInitials } from "../assignFlow";

export type RepChip = { id: string; name: string; detail?: string };

type Props = {
  recents: RepChip[];
  filterChip?: RepChip | null;
  selectedId: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onBrowse: () => void;
};

export default function RepStrip({
  recents,
  filterChip,
  selectedId,
  disabled = false,
  onSelect,
  onBrowse,
}: Props) {
  return (
    <div className="rt-rep-strip" role="listbox" aria-label="Recent reps">
      {filterChip ? (
        <button
          type="button"
          role="option"
          aria-selected={selectedId === filterChip.id}
          disabled={disabled}
          className={selectedId === filterChip.id ? "is-selected" : ""}
          onClick={() => onSelect(filterChip.id)}
        >
          <span className="rt-rep-avatar" aria-hidden="true">{repInitials(filterChip.name)}</span>
          <span>Filtered: {filterChip.name}</span>
        </button>
      ) : null}
      {recents.map((rep) => (
        <button
          key={rep.id}
          type="button"
          role="option"
          aria-selected={selectedId === rep.id}
          disabled={disabled}
          className={selectedId === rep.id ? "is-selected" : ""}
          onClick={() => onSelect(rep.id)}
        >
          <span className="rt-rep-avatar" aria-hidden="true">{repInitials(rep.name)}</span>
          <span>{rep.name}</span>
        </button>
      ))}
      <button type="button" className="rt-rep-all" disabled={disabled} onClick={onBrowse}>
        All reps…
      </button>
    </div>
  );
}
