import {
  polygonsOverlap,
  validateTerritoryPolygon,
  type ManagedTerritory,
} from "@/app/utils/territoryManager";
import type { TerritoryPoint } from "@/app/types/territory";

/** A new area never copies the filter, the first recipient, or the signed-in manager. */
export function initialAssignmentRep(_input?: {
  repFilter?: string;
  recipients?: { id: string }[];
  actorId?: string;
}): "" {
  return "";
}

/** Transfer starts with nobody selected. Rename still starts from the current name. */
export function initialTransferRep(): "" {
  return "";
}

export function areaLabel(existingCount: number) {
  const n = Math.max(1, existingCount + 1);
  return `Area ${n}`;
}

export function firstName(name: string) {
  const first = name.trim().split(/\s+/)[0];
  return first || "Rep";
}

export function autoAreaName(repName: string, existingCount: number) {
  return `${firstName(repName)} · ${areaLabel(existingCount)}`;
}

export function resolvedTerritoryName(name: string, existingCount: number) {
  const trimmed = name.trim();
  return trimmed || areaLabel(existingCount);
}

export function assignButtonLabel(input: {
  repName: string;
  busy: boolean;
  failed: boolean;
}) {
  if (input.busy) return "Assigning…";
  if (input.failed) return "Try again";
  if (!input.repName) return "Choose a rep";
  return `Assign to ${input.repName}`;
}

/** The recent-rep chip is the assign action, so draw + assign stays four taps. */
export function recentChipCommitsAssign() {
  return true;
}

export function saveNeedsRep(rep: string) {
  return !rep;
}

export function inspectRep(rep: string) {
  if (!rep) throw new Error("Choose the rep who will work this area.");
}

export type OverlapHit = { id: string; name: string };

export function overlappingTerritory(
  points: TerritoryPoint[],
  territories: Pick<ManagedTerritory, "id" | "name" | "polygon">[],
): OverlapHit | null {
  for (const area of territories) {
    if (!Array.isArray(area.polygon) || area.polygon.length < 3) continue;
    if (polygonsOverlap(points, area.polygon)) return { id: area.id, name: area.name };
  }
  return null;
}

export type BoundaryDecision =
  | { ok: true; points: TerritoryPoint[] }
  | { ok: false; points: TerritoryPoint[]; message: string; overlapId: string };

/**
 * Client check before the form opens. A failure keeps the sheet collapsed.
 * The server overlap check still runs; this only saves a round trip.
 */
export function decideBoundary(
  points: TerritoryPoint[],
  territories: Pick<ManagedTerritory, "id" | "name" | "polygon">[],
): BoundaryDecision {
  let polygon: TerritoryPoint[];
  try {
    polygon = validateTerritoryPolygon(points);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Redraw the boundary and try again.";
    return { ok: false, points, message, overlapId: "" };
  }
  const hit = overlappingTerritory(polygon, territories);
  if (hit) {
    return {
      ok: false,
      points: polygon,
      message: `This boundary overlaps ${hit.name}. Adjust it before assigning.`,
      overlapId: hit.id,
    };
  }
  return { ok: true, points: polygon };
}

export function versionProbe(body: unknown, id: string): {
  found: boolean;
  version: string;
  archived: boolean;
  assignmentDone: boolean | null;
} {
  if (!body || typeof body !== "object") {
    return { found: false, version: "", archived: false, assignmentDone: null };
  }
  const record = body as {
    id?: unknown;
    version?: unknown;
    archived?: unknown;
    assignment?: { done?: boolean } | null;
    territories?: { id?: string; version?: string; assignment?: { done?: boolean } | null }[];
  };
  if (typeof record.version === "string" && (record.id === id || record.id == null) && !Array.isArray(record.territories)) {
    const assignment = record.assignment;
    return {
      found: true,
      version: record.version,
      archived: record.archived === true,
      assignmentDone: assignment ? assignment.done !== false : null,
    };
  }
  const area = record.territories?.find((item) => item.id === id);
  if (!area) return { found: false, version: "", archived: false, assignmentDone: null };
  return {
    found: true,
    version: typeof area.version === "string" ? area.version : "",
    archived: false,
    assignmentDone: area.assignment ? area.assignment.done !== false : null,
  };
}

/** Start over selects a ghost save. It clears the pending id only when that id is absent. */
export function startOverDecision(probe: { found: boolean; archived: boolean }): "select-saved" | "clear" {
  return probe.found && !probe.archived ? "select-saved" : "clear";
}

export type TapStep = { label: string; keys?: number; tap?: boolean };

export function countTapSteps(steps: TapStep[]) {
  return {
    taps: steps.filter((step) => step.tap !== false).length,
    keys: steps.reduce((sum, step) => sum + (step.keys || 0), 0),
    steps: steps.map((step) => step.label),
  };
}

/** Charles's measured 14.31 path. Counts are summed from the steps, not typed in. */
export function legacyTapSteps(task: "draw-assign" | "transfer" | "delete"): TapStep[] {
  if (task === "draw-assign") {
    return [
      { label: "New area" },
      { label: "First corner" },
      { label: "Opposite corner" },
      { label: "Name field" },
      { label: "Type area name", keys: 9, tap: false },
      { label: "Assign to" },
      { label: "Search field" },
      { label: "Type rep search", keys: 4, tap: false },
      { label: "Pick rep" },
      { label: "Save territory" },
    ];
  }
  if (task === "transfer") {
    return [
      { label: "Territory row" },
      { label: "Transfer" },
      { label: "New rep picker" },
      { label: "Search field" },
      { label: "Type rep search", keys: 6, tap: false },
      { label: "Pick rep" },
      { label: "Transfer area" },
    ];
  }
  return [
    { label: "Territory row" },
    { label: "Delete territory" },
    { label: "Confirm delete" },
  ];
}

export function drawAssignSteps(repInRecents: boolean): TapStep[] {
  const steps: TapStep[] = [
    { label: "New area" },
    { label: "First corner" },
    { label: "Opposite corner" },
  ];
  if (repInRecents && recentChipCommitsAssign()) {
    steps.push({ label: "Recent rep" });
    return steps;
  }
  steps.push({ label: "All reps…" }, { label: "Pick rep" }, { label: "Assign" });
  return steps;
}

export function transferTapSteps(): TapStep[] {
  return [
    { label: "Territory row" },
    { label: "Reassign" },
    { label: "Recent rep" },
  ];
}

/** Single delete confirms only when restore is unavailable. Delete-all always confirms. */
export function deleteNeedsConfirm(restore: boolean | undefined) {
  return restore !== true;
}

export function deleteTapSteps(restore: boolean | undefined): TapStep[] {
  const steps: TapStep[] = [{ label: "Territory row" }, { label: "Delete territory" }];
  if (deleteNeedsConfirm(restore)) steps.push({ label: "Confirm delete" });
  return steps;
}

export function measureTaps(
  era: "before" | "after",
  task: "draw-assign" | "transfer" | "delete",
  options: { repInRecents?: boolean; restore?: boolean } = {},
) {
  if (era === "before") return countTapSteps(legacyTapSteps(task));
  if (task === "draw-assign") return countTapSteps(drawAssignSteps(options.repInRecents !== false));
  if (task === "transfer") return countTapSteps(transferTapSteps());
  return countTapSteps(deleteTapSteps(options.restore));
}

export function territoryPlural(count: number) {
  return count === 1 ? "territory" : "territories";
}

export function deleteAllTitle(count: number, name: string) {
  return `Delete ${count} ${territoryPlural(count)} for ${name}?`;
}

export function repInitials(name: string) {
  const letters = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase();
  return letters || "?";
}

export function youDetail(actorId: string, memberId: string, detail: string) {
  return actorId && actorId === memberId ? "You" : detail;
}
