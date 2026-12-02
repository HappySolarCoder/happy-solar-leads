"use client";
import { useMemo, useRef } from "react";
import RequestReviewScreen from "../RequestReviewScreen";
import type { AdminApi, AdminRequest } from "../model";

const sq = (lat: number, lng: number, d = 0.008) => [
  { lat: lat + d, lng }, { lat: lat + d, lng: lng + d }, { lat, lng: lng + d }, { lat, lng },
];
const existing = { id: "demo-north", name: "Maple Street North", userName: "Taylor Reed", polygon: sq(43.155, -77.614, 0.007) };
const seed: AdminRequest[] = [
  { id: "demo-q1", requesterUid: "u1", requesterName: "Jordan Lee", name: "Maple Heights", note: "I live two blocks away and knock here every evening.", polygon: sq(43.158, -77.618), status: "pending", createdAt: "2026-12-02T16:00:00Z", denyReason: "", territoryId: null, overlaps: [existing] },
  { id: "demo-q2", requesterUid: "u2", requesterName: "Sam Ortiz", name: "Lakeview Court", note: "", polygon: sq(43.139, -77.64), status: "pending", createdAt: "2026-12-02T15:00:00Z", denyReason: "", territoryId: null, overlaps: [] },
  { id: "demo-q3", requesterUid: "u3", requesterName: "Casey Park", name: "Orchard Row", note: "", polygon: sq(43.17, -77.59), status: "pending", createdAt: "2026-12-01T15:00:00Z", denyReason: "", territoryId: null, overlaps: [] },
];

/** Fictional, memory-only review screen. No auth or company-data requests. */
export default function RequestReviewPreview() {
  const store0 = useRef({ list: structuredClone(seed) });
  const api = useMemo<AdminApi>(() => {
    const store = store0.current;
    return {
      async list() {
        return { requests: structuredClone(store.list), overlapsTruncated: false };
      },
      async approve(id) {
        const r = store.list.find((x) => x.id === id);
        if (r?.overlaps.length) throw Object.assign(new Error("That area overlaps a saved territory. Adjust it or deny the request."), { status: 409 });
        store.list = store.list.filter((x) => x.id !== id);
        return { done: true, changed: 17 };
      },
      async deny(id) {
        store.list = store.list.filter((x) => x.id !== id);
      },
    };
  }, []);
  return <RequestReviewScreen api={api} preview backHref="/mobile/territories/preview" />;
}
