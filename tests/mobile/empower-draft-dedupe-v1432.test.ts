import test from "node:test";
import assert from "node:assert/strict";
import { deliverEmpowerBump, EMPOWER_ALREADY_SENT_MESSAGE, EMPOWER_MAYBE_SENT_MESSAGE, empowerSubmitLabel, memoryEmpowerStorage, queuedDraftFor, resetEmpowerFlushForTests, storedEmpowerState } from "../../app/empower/empowerBump";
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

test("a submit during an in-flight send does not create a second draft", async () => {
  resetEmpowerFlushForTests();
  assert.equal(empowerSubmitLabel(true), "Sending… wait for the result");
  assert.equal(empowerSubmitLabel(false), "Save Empower Bump");
  const storage = memoryEmpowerStorage();
  let release: (response: Response) => void = () => {};
  const gate = new Promise<Response>((resolve) => { release = resolve; });
  let posts = 0;
  const deps = {
    uid: "rep-1",
    storage,
    getToken: async () => "token",
    post: async () => {
      posts += 1;
      return gate;
    },
    online: () => true,
  };
  const first = deliverEmpowerBump(payload({ draftId: "draft-race", name: "Ada" }), deps);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = deliverEmpowerBump(payload({ draftId: "draft-race", name: "Bea" }), deps);
  release(json(403));
  await first;
  const waited = await second;
  assert.equal(posts, 1);
  assert.equal(waited.status, "signin");
  assert.match(waited.message, /Your latest edits were not sent/);
  assert.match(waited.message, /Sign in again/);
  assert.equal(queuedDraftFor("rep-1", "door-1", storage)?.payload.name, "Bea");
  assert.equal(queuedDraftFor("rep-1", "door-1", storage)?.draftId, "draft-race");
  assert.equal(storedEmpowerState("draft-race", storage, "rep-1"), "queued");
});

test("sent or unconfirmed in-flight bumps discard newer edits", async () => {
  resetEmpowerFlushForTests();
  const storage = memoryEmpowerStorage();
  let release: (response: Response) => void = () => {};
  const gate = new Promise<Response>((resolve) => { release = resolve; });
  let posts = 0;
  const deps = {
    uid: "rep-1",
    storage,
    getToken: async () => "token",
    post: async () => {
      posts += 1;
      return gate;
    },
    online: () => true,
  };
  const first = deliverEmpowerBump(payload({ draftId: "draft-sent", name: "Ada" }), deps);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = deliverEmpowerBump(payload({ draftId: "draft-sent", name: "Bea" }), deps);
  release(json(200));
  await first;
  const waited = await second;
  assert.equal(posts, 1);
  assert.equal(waited.status, "sent");
  assert.equal(waited.message, EMPOWER_ALREADY_SENT_MESSAGE);
  assert.equal(queuedDraftFor("rep-1", "door-1", storage), null);
  assert.equal(storedEmpowerState("draft-sent", storage, "rep-1"), "sent");
});

test("an ambiguous in-flight send does not queue a second bump", async () => {
  resetEmpowerFlushForTests();
  const storage = memoryEmpowerStorage();
  let release: (response: Response) => void = () => {};
  const gate = new Promise<Response>((resolve) => { release = resolve; });
  let posts = 0;
  const deps = {
    uid: "rep-1",
    storage,
    getToken: async () => "token",
    post: async () => {
      posts += 1;
      return gate;
    },
    online: () => true,
  };
  const first = deliverEmpowerBump(payload({ draftId: "draft-amb", name: "Ada" }), deps);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = deliverEmpowerBump(payload({ draftId: "draft-amb", name: "Bea" }), deps);
  release(json(500));
  await first;
  const waited = await second;
  assert.equal(waited.message, EMPOWER_MAYBE_SENT_MESSAGE);
  assert.equal(posts, 1);
  const again = await deliverEmpowerBump(payload({ draftId: "draft-amb", name: "Ada" }), deps);
  assert.equal(again.status, "ambiguous");
  assert.equal(posts, 1);
  assert.equal(queuedDraftFor("rep-1", "door-1", storage), null);
});

test("a rejection that keeps the form open can replace the same draft", async () => {
  resetEmpowerFlushForTests();
  const storage = memoryEmpowerStorage();
  let release: (response: Response) => void = () => {};
  const gate = new Promise<Response>((resolve) => { release = resolve; });
  let posts = 0;
  const deps = {
    uid: "rep-1",
    storage,
    getToken: async () => "token",
    post: async () => {
      posts += 1;
      return gate;
    },
    online: () => true,
  };
  const first = deliverEmpowerBump(payload({ draftId: "draft-bad", name: "Ada" }), deps);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = deliverEmpowerBump(payload({ draftId: "draft-bad", name: "Bea" }), deps);
  release(json(400));
  await first;
  const waited = await second;
  assert.equal(posts, 1);
  assert.equal(waited.status, "invalid");
  assert.equal(storedEmpowerState("draft-bad", storage, "rep-1"), "rejected");
  const raw = storage.getItem("raydar.empowerBump.queue.v1.rep-1");
  assert.match(String(raw), /Bea/);
  assert.doesNotMatch(String(raw), /draft-other/);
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
