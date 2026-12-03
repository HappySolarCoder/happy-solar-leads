import type { TerritoryPoint } from "@/app/types/territory";
import { apiFetch as requestApi } from "@/app/utils/apiFetch";
import { requesterStatus, type RequesterStatus } from "@/app/utils/territoryRequests";
import { createRequestOnServer } from "./requestSend";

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

/** What the requester screen needs. The live app talks to the server; the preview is memory-only. */
export type RequesterApi = {
  /** `id` is the document id. Reusing it on a retry can never create a second request. */
  create(input: { id: string; name: string; note: string; polygon: TerritoryPoint[] }): Promise<void>;
  /** Whose unfinished attempt is remembered on this phone. */
  uid: string;
  /** Bearer for the same apiFetch path as listMine. Absent on the memory-only preview. */
  token?: TokenSource;
  listMine(): Promise<RequestRecord[]>;
};
export type AdminApi = {
  list(): Promise<{ requests: AdminRequest[]; overlapsTruncated: boolean }>;
  approve(id: string): Promise<ApproveResult>;
  deny(id: string, reason: string): Promise<void>;
};

export type TokenSource = () => Promise<string | undefined>;

export const MINE_REQUESTS_PATH = "/api/territory-requests?mine=1";

function asRecord(value: unknown): RequestRecord {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    id: String(v.id || ""),
    name: String(v.name || "Territory"),
    note: String(v.note || ""),
    polygon: Array.isArray(v.polygon) ? (v.polygon as TerritoryPoint[]) : [],
    status: requesterStatus(v.status),
    createdAt: typeof v.createdAt === "string" ? v.createdAt : null,
    denyReason: String(v.denyReason || ""),
    territoryId: typeof v.territoryId === "string" ? v.territoryId : null,
  };
}

/** Create and list both go through the server. Client Firestore writes and reads are not used. */
export function serverRequesterApi(uid: string, token: TokenSource): RequesterApi {
  return {
    uid,
    token,
    async create(input) {
      await createRequestOnServer(input, { token });
    },
    async listMine() {
      const t = await token();
      if (!t) throw new Error("Sign in again to see your territory requests.");
      const response = await requestApi(MINE_REQUESTS_PATH, {
        method: "GET",
        headers: { Authorization: `Bearer ${t}` },
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string; requests?: unknown };
      if (!response.ok) {
        throw Object.assign(new Error(result.error || `Request failed (HTTP ${response.status}).`), { status: response.status });
      }
      return (Array.isArray(result.requests) ? result.requests : []).map(asRecord);
    },
  };
}

async function call<T>(token: TokenSource, path: string, body?: unknown): Promise<T> {
  const t = await token();
  if (!t) throw new Error("Sign in again to review territory requests.");
  const response = await requestApi(path, {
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
