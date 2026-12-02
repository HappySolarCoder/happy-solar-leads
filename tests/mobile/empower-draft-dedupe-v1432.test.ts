import test from "node:test";
import assert from "node:assert/strict";
import { deliverEmpowerBump, memoryEmpowerStorage, queuedDraftFor } from "../../app/empower/empowerBump";
import type { EmpowerBumpPayload } from "../../app/empower/bumpLogic";

function payload(patch: Partial<EmpowerBumpPayload> = {}): EmpowerBumpPayload {
  return {
    draftId: "draft-new",
    actedAt: "2026-12-02T18:00:00.000Z",
    leadId: "door-1",
    name: "Ada Lovelace",
    phone: "5555550100",
    email: "ada@example.test",
    address: "10 Main St",
    city: "Buffalo",
    state: "NY",
    zip: "14201",
    county: "Erie",
    householdSize: 1,
    estimatedBand: "tier3",
    assistanceNone: true,
    ...patch,
  };
}

function json(status: number) {
  return new Response(JSON.stringify({ error: "no" }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("three reopens after a 403 keep one queued draft and the latest payload", async () => {
  const storage = memoryEmpowerStorage();
  let posts = 0;
  const post = async () => {
    posts += 1;
    return json(403);
  };
  const ids: string[] = [];
  for (const name of ["Ada", "Bea", "Cora"]) {
    const existing = queuedDraftFor("rep-1", "door-1", storage);
    const draftId = existing?.draftId ?? crypto.randomUUID();
    ids.push(draftId);
    await deliverEmpowerBump(payload({ draftId, name }), {
      uid: "rep-1",
      storage,
      getToken: async () => "token",
      post,
      online: () => true,
    });
  }
  assert.equal(posts, 3);
  assert.equal(ids[0], ids[1]);
  assert.equal(ids[1], ids[2]);
  const queued = queuedDraftFor("rep-1", "door-1", storage);
  assert.ok(queued);
  assert.equal(queued?.payload.name, "Cora");
  assert.equal(queued?.state, "queued");
  const otherLead = queuedDraftFor("rep-1", "door-2", storage);
  assert.equal(otherLead, null);
  await deliverEmpowerBump(payload({ draftId: crypto.randomUUID(), leadId: "door-2", name: "Door Two" }), {
    uid: "rep-1",
    storage,
    getToken: async () => "token",
    post,
    online: () => true,
  });
  assert.equal(queuedDraftFor("rep-1", "door-2", storage)?.payload.name, "Door Two");
  assert.equal(queuedDraftFor("rep-1", "door-1", storage)?.payload.name, "Cora");
  assert.equal(queuedDraftFor("rep-2", "door-1", storage), null);
});

test("sent, ambiguous, and rejected drafts are not reused", async () => {
  const storage = memoryEmpowerStorage();
  const send = async (status: number, draftId: string, leadId = "door-1") => {
    await deliverEmpowerBump(payload({ draftId, leadId }), {
      uid: "rep-1",
      storage,
      getToken: async () => "token",
      post: async () => json(status),
      online: () => true,
    });
  };
  await send(200, "sent-id");
  assert.equal(queuedDraftFor("rep-1", "door-1", storage), null);
  await send(500, "ambiguous-id", "door-3");
  assert.equal(queuedDraftFor("rep-1", "door-3", storage), null);
  await send(400, "rejected-id", "door-4");
  assert.equal(queuedDraftFor("rep-1", "door-4", storage), null);
});
