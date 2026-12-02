"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, X, ChevronDown, Check } from "lucide-react";
import MobileDialog from "./MobileDialog";
import {
  assigneeDialogHost,
  chooseSearchedPerson,
} from "../_lib/assigneePicker";
export type PersonOption = { id: string; name: string; detail?: string };

/** Sort once per options change. Filtering must not sort again. */
export function sortPeople<T extends { name: string }>(options: readonly T[]): T[] {
  return [...options].sort((a, b) => a.name.localeCompare(b.name));
}

export function filterPeople<T extends { name: string; detail?: string }>(
  sorted: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...sorted];
  return sorted.filter((person) =>
    `${person.name} ${person.detail || ""}`.toLowerCase().includes(needle),
  );
}

export function recentPeople<T extends { id: string }>(options: readonly T[], recent: readonly string[] | undefined): T[] {
  if (!recent?.length) return [];
  const byId = new Map(options.map((person) => [person.id, person]));
  const picked: T[] = [];
  for (const id of recent) {
    const person = byId.get(id);
    if (!person || picked.some((item) => item.id === person.id)) continue;
    picked.push(person);
    if (picked.length >= 6) break;
  }
  return picked;
}

/** Focus the search field after showModal(), which otherwise focuses Close. */
export function focusPickerSearch(input: { focus(): void } | null | undefined) {
  input?.focus();
}

function blurActiveField() {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
}

export default function PersonPicker({
  label,
  value,
  options,
  onChange,
  disabled = false,
  emptyLabel = "Choose a user",
  allowAll = false,
  recent,
  signalOpen = 0,
}: {
  label: string;
  value: string;
  options: PersonOption[];
  onChange: (id: string) => void;
  disabled?: boolean;
  emptyLabel?: string;
  allowAll?: boolean;
  /** Ids, newest first. Rendered as a Recent section. Unknown ids are skipped. */
  recent?: string[];
  /** Increment to open the dialog from a parent control such as All reps. */
  signalOpen?: number;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(0),
    [host, setHost] = useState<HTMLElement | null>(null);
  const selected = options.find((x) => x.id === value);
  const sorted = useMemo(() => sortPeople(options), [options]);
  const matches = useMemo(() => filterPeople(sorted, query), [sorted, query]);
  const recentOptions = useMemo(() => recentPeople(options, recent), [options, recent]);
  useEffect(() => {
    if (!open) return;
    if (typeof requestAnimationFrame !== "function") {
      focusPickerSearch(inputRef.current);
      return;
    }
    const frame = requestAnimationFrame(() => focusPickerSearch(inputRef.current));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const openedAt = useRef(signalOpen);
  useEffect(() => {
    if (signalOpen === openedAt.current) return;
    openedAt.current = signalOpen;
    setQuery("");
    setPage(0);
    setHost(assigneeDialogHost(anchorRef.current, document.body));
    setOpen(true);
  }, [signalOpen]);
  const close = () => {
    blurActiveField();
    setOpen(false);
  };
  const choose = (id: string) => {
    const next = chooseSearchedPerson(id, onChange);
    blurActiveField();
    setQuery(next.query);
    setPage(0);
    setOpen(next.open);
  };
  // pointerdown only keeps the search field focused. The action runs on
  // click for every detail. Running it on pointerdown closes the dialog
  // before the tap's click, and that click lands on whatever is underneath.
  const dialog =
    open && host ? (
      <MobileDialog title={label} onClose={close}>
        <div className="rm-person-picker">
          <div className="rm-panel-heading">
            <h2>{label}</h2>
            <button
              type="button"
              aria-label={`Close ${label}`}
              onPointerDown={(e) => {
                if (e.isPrimary) e.preventDefault();
              }}
              onClick={close}
            >
              <X size={22} />
            </button>
          </div>
          <label className="rm-search">
            <Search size={18} />
            <input
              ref={inputRef}
              aria-label="Search users"
              placeholder="Search names"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
            />
          </label>
          <div className="rm-person-results">
            {!query && page === 0 && recentOptions.length > 0 && (
              <div className="rm-person-recent">
                <p>Recent</p>
                {recentOptions.map((person) => (
                  <button
                    key={`recent-${person.id}`}
                    type="button"
                    onPointerDown={(e) => {
                      if (e.isPrimary) e.preventDefault();
                    }}
                    onClick={() => choose(person.id)}
                    aria-label={`Select ${person.name}`}
                  >
                    <span>
                      <strong>{person.name}</strong>
                      {person.detail && <small>{person.detail}</small>}
                    </span>
                    {value === person.id && <Check size={18} />}
                  </button>
                ))}
              </div>
            )}
            {allowAll && page === 0 && !query && (
              <button
                type="button"
                onPointerDown={(e) => {
                  if (e.isPrimary) e.preventDefault();
                }}
                onClick={() => choose("")}
              >
                {emptyLabel}
                {!value && <Check size={18} />}
              </button>
            )}
            {matches.slice(page * 25, page * 25 + 25).map((x) => (
              <button
                key={x.id}
                type="button"
                onPointerDown={(e) => {
                  if (e.isPrimary) e.preventDefault();
                }}
                onClick={() => choose(x.id)}
                aria-label={`Select ${x.name}`}
              >
                <span>
                  <strong>{x.name}</strong>
                  {x.detail && <small>{x.detail}</small>}
                </span>
                {value === x.id && <Check size={18} />}
              </button>
            ))}
            {!matches.length && <p>No matching users.</p>}
          </div>
          <div className="rm-directory-paging">
            <button
              type="button"
              disabled={!page}
              onPointerDown={(e) => {
                if (e.isPrimary) e.preventDefault();
              }}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              Previous
            </button>
            <span>
              {matches.length
                ? `${page * 25 + 1}–${Math.min(
                    matches.length,
                    page * 25 + 25
                  )} of ${matches.length}`
                : "0 users"}
            </span>
            <button
              type="button"
              disabled={(page + 1) * 25 >= matches.length}
              onPointerDown={(e) => {
                if (e.isPrimary) e.preventDefault();
              }}
              onClick={() =>
                setPage((p) => ((p + 1) * 25 >= matches.length ? p : p + 1))
              }
            >
              Next
            </button>
          </div>
        </div>
      </MobileDialog>
    ) : null;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="rm-person-trigger"
        disabled={disabled}
        aria-label={`${label}: ${selected?.name || emptyLabel}`}
        aria-haspopup="dialog"
        onClick={() => {
          setQuery("");
          setPage(0);
          setHost(assigneeDialogHost(anchorRef.current, document.body));
          setOpen(true);
        }}
      >
        <span>{selected?.name || emptyLabel}</span>
        <ChevronDown size={16} />
      </button>
      {dialog && host ? createPortal(dialog, host) : null}
    </>
  );
}
