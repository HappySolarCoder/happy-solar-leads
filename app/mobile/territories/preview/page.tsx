"use client";
import { useEffect, useRef, useState } from "react";
import TerritoryWorkspace, {
  type TerritoryData,
  type TerritoryRequest,
} from "../TerritoryWorkspace";
import type { TerritoryPoint } from "@/app/types/territory";
import {
  insideTerritory,
  type ManagedTerritory,
} from "@/app/utils/territoryManager";
import { raceHang } from "../territoryTransport";

const manager = {
  id: "demo-manager",
  name: "Alex Morgan",
  color: "#587E98",
  role: "manager",
  team: "Demo team",
};
const reps = [
  {
    id: "demo-rep",
    name: "Taylor Reed",
    color: "#B28437",
    role: "setter",
    team: "Demo team",
  },
  {
    id: "demo-rep-2",
    name: "Jordan Lee",
    color: "#6A8D80",
    role: "setter",
    team: "Demo team",
  },
];
/** Reps are listed before the manager so a silent default cannot look like "you". */
const members = [
  ...reps,
  manager,
  ...Array.from({ length: 1000 }, (_, i) => ({
    id: `demo-large-${i}`,
    name: `Sample Rep ${String(i + 1).padStart(4, "0")}`,
    color: "#587E98",
    role: "setter",
    team: "Demo team",
  })),
];
const areas: ManagedTerritory[] = [
  {
    id: "demo-north",
    name: "Maple Street North",
    userId: "demo-rep",
    userName: "Taylor Reed",
    userColor: "#B28437",
    polygon: [
      { lat: 43.162, lng: -77.614 },
      { lat: 43.162, lng: -77.604 },
      { lat: 43.155, lng: -77.604 },
      { lat: 43.155, lng: -77.614 },
    ],
    leadIds: Array.from({ length: 42 }, (_, i) => `demo-${i}`),
    version: "demo-v1",
  },
  {
    id: "demo-west",
    name: "Parkside West",
    userId: "demo-rep-2",
    userName: "Jordan Lee",
    userColor: "#6A8D80",
    polygon: [
      { lat: 43.154, lng: -77.628 },
      { lat: 43.154, lng: -77.617 },
      { lat: 43.147, lng: -77.617 },
      { lat: 43.147, lng: -77.628 },
    ],
    leadIds: Array.from({ length: 28 }, (_, i) => `demo-b-${i}`),
    version: "demo-v1",
  },
];

/** Explicitly fictional, memory-only workspace. No auth or company-data requests. */
export default function TerritoryPreview() {
  const [undoOn, setUndoOn] = useState(true);
  const [restoreOn, setRestoreOn] = useState(true);
  const [hang, setHang] = useState(false);
  const hangRef = useRef(false);
  const waiting = useRef<Array<() => void>>([]);
  hangRef.current = hang;
  const data = useRef<TerritoryData>({
    capabilities: { pagedAssignments: true, backgroundAssignments: true, undo: true, restore: true },
    actor: manager,
    members,
    territories: structuredClone(areas),
  });
  const archived = useRef<ManagedTerritory[]>([]);
  useEffect(() => {
    data.current.capabilities = {
      pagedAssignments: true,
      backgroundAssignments: true,
      undo: undoOn,
      restore: restoreOn,
    };
  }, [undoOn, restoreOn]);
  useEffect(() => {
    if (hang) return;
    const pending = waiting.current.splice(0);
    pending.forEach((release) => release());
  }, [hang]);

  const request: TerritoryRequest = async <T,>(
    body?: Record<string, unknown>,
    options?: { version?: string; signal?: AbortSignal },
  ): Promise<T> => {
    if (body && hangRef.current) {
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      waiting.current.push(release);
      try {
        await raceHang(options?.signal, released);
      } catch (error) {
        waiting.current = waiting.current.filter((item) => item !== release);
        throw error;
      }
    }
    if (options?.version) {
      const id = options.version;
      const live = data.current.territories.find((area) => area.id === id);
      if (live) {
        if (live.assignment && live.assignment.done === false) {
          const landed = members.find((member) => member.id === live.assignment?.targetId);
          if (landed) {
            live.userId = landed.id;
            live.userName = landed.name;
            live.userColor = landed.color;
          }
          live.assignment = {
            ...live.assignment,
            done: true,
            changed: live.leadCount || live.leadIds.length || 12,
          };
          live.version = `${live.version}-done`;
        }
        return {
          id,
          version: live.version,
          archived: false,
          userId: live.userId,
          name: live.name,
          assignment: live.assignment ?? null,
        } as T;
      }
      const gone = archived.current.find((area) => area.id === id);
      if (gone) {
        return { id, version: gone.version, archived: true, assignment: gone.assignment ?? null } as T;
      }
      throw Object.assign(new Error("This territory is no longer available. Refresh your list."), {
        status: 404,
        code: "stale_version",
      });
    }
    if (!body) return structuredClone(data.current) as T;
    if (body.action === "undo-assignment") {
      const area = data.current.territories.find((item) => item.id === body.id);
      if (!area) return { success: true, id: String(body.id), done: true, changed: 0, replayed: true } as T;
      if (area.version !== body.version) {
        throw Object.assign(new Error("This territory changed. Refresh before undoing."), { status: 409, code: "stale_version" });
      }
      archived.current.push({ ...area, version: `${area.version}-undo` });
      data.current.territories = data.current.territories.filter((item) => item.id !== area.id);
      return { success: true, id: area.id, done: true, changed: area.leadIds.length, operationId: String(body.requestId) } as T;
    }
    if (body.action === "restore") {
      const gone = archived.current.find((item) => item.id === body.id);
      if (!gone) {
        throw Object.assign(new Error("There is nothing to restore for this territory."), { status: 409, code: "nothing_to_undo" });
      }
      if (gone.version !== body.version) {
        throw Object.assign(new Error("This territory changed. Refresh before restoring."), { status: 409, code: "stale_version" });
      }
      archived.current = archived.current.filter((item) => item.id !== gone.id);
      const restored = { ...gone, version: `${gone.version}-back` };
      data.current.territories.push(restored);
      return { success: true, id: restored.id, done: true, changed: 0, operationId: String(body.requestId) } as T;
    }
    if (body.action === "save-background-assignment" || body.action === "begin-assignment") {
      const background = body.action === "save-background-assignment";
      const user = members.find((m) => m.id === body.userId);
      if (!user) throw Object.assign(new Error("Choose an active, approved rep on your team."), { status: 403, code: "not_in_team" });
      if (body.kind === "create") {
        const id = String(body.requestId);
        let area = data.current.territories.find((t) => t.id === id);
        if (!area) {
          area = {
            id,
            name: String(body.name),
            userId: user.id,
            userName: user.name,
            userColor: user.color,
            polygon: body.polygon as TerritoryPoint[],
            leadIds: [],
            leadCount: 12,
            version: "demo-saved",
            assignment: { id, done: false, changed: 0, scanned: 0, targetId: user.id },
          };
          data.current.territories.push(area);
        }
        return { id, operationId: id, changed: 0, skipped: 0, scanned: 0, done: false, background, queued: background, queueError: "" } as T;
      }
      const area = data.current.territories.find((t) => t.id === body.id);
      if (!area || !Array.isArray(area.polygon)) throw Object.assign(new Error("This territory is no longer in your list."), { status: 404 });
      if (area.version !== body.version) {
        throw Object.assign(new Error("This territory changed. Refresh before transferring."), { status: 409, code: "stale_version" });
      }
      area.assignment = { id: String(body.requestId), done: false, changed: area.leadIds.length, scanned: 0, targetId: user.id };
      area.version = "demo-transfer";
      return { id: area.id, operationId: String(body.requestId), changed: area.leadIds.length, skipped: 0, scanned: 0, done: false, background, queued: background, queueError: "" } as T;
    }
    if (body.action === "continue-assignment" || body.action === "retry-background-assignment") {
      const area = data.current.territories.find((t) => t.id === body.id);
      if (!area?.assignment) throw Object.assign(new Error("Assignment not found."), { status: 404 });
      const user = members.find((m) => m.id === area.assignment?.targetId) || members.find((m) => m.id === area.userId);
      if (user) {
        area.userId = user.id;
        area.userName = user.name;
        area.userColor = user.color;
      }
      area.assignment = { ...area.assignment, done: true, changed: area.leadIds.length || 12 };
      area.version = `${area.version}-done`;
      return { id: area.id, operationId: area.assignment.id, changed: area.assignment.changed, skipped: 0, scanned: area.assignment.scanned, done: true, background: body.action === "retry-background-assignment", queued: true, queueError: "" } as T;
    }
    if (body.action === "preview") {
      const polygon = body.polygon as TerritoryPoint[];
      const lat = polygon.reduce((s, p) => s + p.lat, 0) / polygon.length,
        lng = polygon.reduce((s, p) => s + p.lng, 0) / polygon.length;
      const candidates = Array.from({ length: 12 }, (_, i) => ({
        id: `preview-${i}`,
        lat: lat + ((i % 3) - 1) * 0.0002,
        lng: lng + (Math.floor(i / 3) - 1.5) * 0.0002,
        version: "preview-v1",
        eligible: i < 9,
      })).filter((p) => insideTerritory(p.lat, p.lng, polygon));
      return {
        candidates,
        eligible: candidates.filter((c) => c.eligible).length,
        skipped: candidates.filter((c) => !c.eligible).length,
        truncated: false,
      } as T;
    }
    if (body.action === "archive-many") {
      const ids = new Set((body.territories as { id: string }[]).map((t) => t.id));
      data.current.territories = data.current.territories.filter((t) => !ids.has(t.id));
      return { removed: ids.size } as T;
    }
    if (body.action === "create") {
      const user = members.find((m) => m.id === body.userId)!;
      const area = {
        id: String(body.requestId),
        name: String(body.name),
        userId: user.id,
        userName: user.name,
        userColor: user.color,
        polygon: body.polygon as TerritoryPoint[],
        leadIds: (body.candidates as { id: string }[]).map((c) => c.id),
        version: "demo-v1",
      };
      data.current.territories.push(area);
      return { id: area.id, changed: area.leadIds.length } as T;
    }
    const area = data.current.territories.find((t) => t.id === body.id);
    if (!area) throw Object.assign(new Error("This territory is no longer in your list."), { status: 404 });
    if (body.action === "rename") area.name = String(body.name);
    if (body.action === "transfer") {
      const user = members.find((m) => m.id === body.userId)!;
      Object.assign(area, { userId: user.id, userName: user.name, userColor: user.color });
    }
    if (body.action === "archive") {
      archived.current.push({ ...area, version: `${area.version}-arch` });
      data.current.territories = data.current.territories.filter((t) => t.id !== area.id);
    }
    return { id: area.id, changed: body.action === "transfer" ? area.leadIds.length : 0 } as T;
  };

  const initial: TerritoryData = {
    capabilities: { pagedAssignments: true, backgroundAssignments: true, undo: undoOn, restore: restoreOn },
    actor: manager,
    members,
    territories: data.current.territories,
  };
  return (
    <>
      <div className="rt-preview-bar">
        <label><input type="checkbox" checked={undoOn} onChange={(event) => setUndoOn(event.target.checked)} /> Undo</label>
        <label><input type="checkbox" checked={restoreOn} onChange={(event) => setRestoreOn(event.target.checked)} /> Restore</label>
        <label><input type="checkbox" checked={hang} onChange={(event) => setHang(event.target.checked)} /> Hang saves</label>
        <button type="button" onClick={() => {
          data.current.territories = data.current.territories.filter((area) => area.id !== "demo-north");
          archived.current = archived.current.filter((area) => area.id !== "demo-north");
        }}>Forget Maple</button>
        <button type="button" onClick={() => {
          const area = data.current.territories.find((item) => item.id === "demo-west");
          if (area) Object.assign(area, { userId: "demo-rep", userName: "Taylor Reed", userColor: "#B28437" });
        }}>Land Parkside on Taylor</button>
      </div>
      <TerritoryWorkspace key={`${undoOn}-${restoreOn}`} initialData={initial} request={request} preview />
    </>
  );
}
