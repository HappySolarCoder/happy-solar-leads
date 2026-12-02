import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Firestore,
} from "firebase/firestore";
import type { TerritoryPoint } from "@/app/types/territory";
import { apiFetch } from "@/app/utils/apiFetch";
import {
  TERRITORY_REQUESTS,
  buildRequestFields,
  requesterStatus,
  type RequesterStatus,
} from "@/app/utils/territoryRequests";

export type RequestRecord = {
  id: string;
  name: string;
  note: string;
  polygon: TerritoryPoint[];
  status: RequesterStatus;
  createdAt: string | null;
  denyReason: string;
  territoryId: string | null;
};
export type RequestOverlap = { id: string; name: string; userName: string; polygon: TerritoryPoint[] };
export type AdminRequest = RequestRecord & {
  requesterUid: string;
  requesterName: string;
  overlaps: RequestOverlap[];
};
export type ApproveResult = { done: boolean; changed: number; replayed?: boolean };

/** What the requester screen needs. Firestore in the app, memory in the preview. */
export type RequesterApi = {
  /** `id` is the document id. Reusing it on a retry can never create a second request. */
  create(input: { id: string; name: string; note: string; polygon: TerritoryPoint[] }): Promise<void>;
  listMine(): Promise<RequestRecord[]>;
};
export type AdminApi = {
  list(): Promise<{ requests: AdminRequest[]; overlapsTruncated: boolean }>;
  approve(id: string): Promise<ApproveResult>;
  deny(id: string, reason: string): Promise<void>;
};

const MY_REQUESTS_LIMIT = 20;
const iso = (v: unknown) => {
  const t = v as { toDate?: () => Date } | null;
  return t && typeof t.toDate === "function" ? t.toDate().toISOString() : null;
};

export function firestoreRequesterApi(db: Firestore, user: { id: string; name: string }): RequesterApi {
  return {
    async create({ id, name, note, polygon }) {
      const fields = buildRequestFields({ requesterUid: user.id, requesterName: user.name, name, note, polygon });
      const ref = doc(db, TERRITORY_REQUESTS, id);
      try {
        await setDoc(ref, { ...fields, createdAt: serverTimestamp() });
      } catch (error) {
        // A retry after a lost acknowledgement: the first write landed, so this is a success, not a duplicate.
        const existing = await getDoc(ref).catch(() => null);
        if (existing?.exists()) return;
        throw error;
      }
    },
    async listMine() {
      const snap = await getDocs(
        query(
          collection(db, TERRITORY_REQUESTS),
          where("requesterUid", "==", user.id),
          orderBy("createdAt", "desc"),
          limit(MY_REQUESTS_LIMIT)
        )
      );
      return snap.docs.map((d) => {
        const v = d.data();
        return {
          id: d.id,
          name: String(v.name || "Territory"),
          note: String(v.note || ""),
          polygon: Array.isArray(v.polygon) ? (v.polygon as TerritoryPoint[]) : [],
          status: requesterStatus(v.status),
          createdAt: iso(v.createdAt),
          denyReason: String(v.denyReason || ""),
          territoryId: typeof v.territoryId === "string" ? v.territoryId : null,
        };
      });
    },
  };
}

export type TokenSource = () => Promise<string | undefined>;

async function call<T>(token: TokenSource, path: string, body?: unknown): Promise<T> {
  const t = await token();
  if (!t) throw new Error("Sign in again to review territory requests.");
  const response = await apiFetch(path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${t}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => ({ error: "The territory service is unavailable. Please try again." }));
  if (!response.ok) throw Object.assign(new Error(result.error || `Request failed (HTTP ${response.status}).`), { status: response.status });
  return result as T;
}

export function serverAdminApi(token: TokenSource): AdminApi {
  return {
    list: () => call(token, "/api/territory-requests?status=pending&limit=50"),
    approve: (id) => call(token, "/api/territory-requests", { action: "approve", id }),
    deny: async (id, reason) => {
      await call(token, "/api/territory-requests", { action: "deny", id, reason });
    },
  };
}

export async function fetchPendingCount(token: TokenSource): Promise<number> {
  const result = await call<{ pending: number }>(token, "/api/territory-requests?countOnly=1");
  return result.pending;
}
