import type { Disposition } from "@/app/types/disposition";

/** Firestore `leads.status` id. Boris owns the shared default and the prod doc. */
export const NYSERDA_DISPOSITION_ID = "not-solar-used-nyserda";

/** Door-panel label until the Firestore dispositions doc supplies one. */
export const NYSERDA_DISPOSITION_LABEL = "Not solar / used NYSERDA";

/** Rose pin. Distinct from Not Interested red so the terminal outcome is recognizable. */
export const NYSERDA_PIN_COLOR = "#e11d48";

/**
 * Native fallback used only when `dispositions/not-solar-used-nyserda` is absent.
 * A row with this id from Firestore wins, including a later label from Boris.
 */
export const NYSERDA_DISPOSITION: Disposition = {
  id: NYSERDA_DISPOSITION_ID,
  name: NYSERDA_DISPOSITION_LABEL,
  color: NYSERDA_PIN_COLOR,
  icon: "ban",
  countsAsDoorKnock: true,
  order: 10,
  isDefault: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

export function withNyserdaDisposition(
  list: readonly Disposition[] | null | undefined,
): Disposition[] {
  const rows = Array.isArray(list) ? [...list] : [];
  if (rows.some((row) => row?.id === NYSERDA_DISPOSITION_ID)) return rows;
  return [...rows, NYSERDA_DISPOSITION];
}
