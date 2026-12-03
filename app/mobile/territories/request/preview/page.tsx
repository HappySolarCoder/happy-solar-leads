"use client";
import { useMemo, useRef } from "react";
import RequestTerritoryScreen from "../../requests/RequestTerritoryScreen";
import type { RequestRecord, RequesterApi } from "../../requests/model";
import type { TerritoryOutline } from "../../requests/outlines";

const sq = (lat: number, lng: number, d = 0.004) => [
  { lat: lat + d, lng }, { lat: lat + d, lng: lng + d }, { lat, lng: lng + d }, { lat, lng },
];
const seed: RequestRecord[] = [
  { id: "demo-r1", name: "Lakeview Court", note: "", polygon: sq(43.139, -77.64), status: "pending", createdAt: "2026-12-02T16:00:00Z", denyReason: "", territoryId: null },
  { id: "demo-r2", name: "Oak Hill", note: "", polygon: sq(43.17, -77.59), status: "approved", createdAt: "2026-11-30T16:00:00Z", denyReason: "", territoryId: "demo-r2" },
  { id: "demo-r3", name: "Canal Street", note: "", polygon: sq(43.18, -77.63), status: "denied", createdAt: "2026-11-28T16:00:00Z", denyReason: "Already covered by Sam Ortiz", territoryId: null },
];

const others: TerritoryOutline[] = [
  { id: "sam-maple", userName: "Sam Ortiz", userColor: "#476E88", polygon: sq(43.152, -77.615, 0.008) },
  { id: "riley-park", userName: "Riley Chen", userColor: "#587E98", polygon: sq(43.162, -77.595, 0.007) },
];

/** Fictional, memory-only requester screen. No auth, Firestore or company-data requests. */
export default function RequestTerritoryPreview() {
  const store0 = useRef({ list: [...seed] });
  const api = useMemo<RequesterApi>(() => {
    const store = store0.current;
    return {
      uid: "preview",
      async create(input) {
        if (!store.list.some((r) => r.id === input.id))
          store.list = [{ id: input.id, name: input.name, note: input.note, polygon: input.polygon, status: "pending", createdAt: new Date().toISOString(), denyReason: "", territoryId: null }, ...store.list];
      },
      async listMine() {
        return structuredClone(store.list);
      },
    };
  }, []);
  return <RequestTerritoryScreen api={api} preview basemap={others} backHref="/mobile/territories/preview" />;
}
