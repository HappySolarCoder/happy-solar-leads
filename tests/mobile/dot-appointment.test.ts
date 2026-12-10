// CSM on a great-solar or home-data map pin must open Scheduling Manager.
// Those pins stay map summaries: a rep can knock them, but rules do not let the
// phone read the full lead, so the old CSM control was disabled with no message.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, act } from "react";
import type React from "react";
import { JSDOM } from "jsdom";
import type { Lead, User } from "../../app/types";
import { DEFAULT_DISPOSITIONS } from "../../app/types/disposition";
import {
  claimOnlyPatch,
  resetUnreadPinSchedulingForTests,
  schedulingDraftId,
  setUnreadPinUpdateForTests,
  submitUnreadPinScheduling,
  unreadSchedulingDraft,
  unreadSchedulingStorageKey,
} from "../../app/field/unreadPinScheduling";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
const view = dom.window as unknown as Record<string, unknown>;
const target = globalThis as unknown as Record<string, unknown>;
for (const name of ["window", "document", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLButtonElement", "Element", "Node", "Event", "MouseEvent", "MutationObserver", "SVGElement", "getComputedStyle"]) {
  target[name] = view[name];
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: dom.window.localStorage, configurable: true });
target.IS_REACT_ACT_ENVIRONMENT = true;

const rep = { id: "rep-rochester", name: "Riley Example", role: "setter", email: "riley@example.test", createdAt: new Date(0) } as User;

/** Upload shape from UploadModal, plus the mobile map summary flag from mobileLeads.ts. */
function uploaded(patch: Partial<Lead> & { mobileSummary?: boolean } = {}): Lead {
  return {
    id: "solar-maplewood",
    name: "Unknown",
    address: "214 Maplewood Ave",
    city: "Rochester",
    state: "NY",
    zip: "14620",
    phone: "(585) 555-0148",
    status: "unclaimed",
    lat: 43.156,
    lng: -77.605,
    createdAt: new Date("2026-06-01T12:00:00.000Z"),
    tags: ["solar-data"],
    solarCategory: "great",
    solarScore: 89,
    mobileSummary: true,
    ...patch,
  } as Lead;
}

let createRoot: typeof import("react-dom/client").createRoot;
let LeadDetail: React.ComponentType<Record<string, unknown>>;
let LeadEditorModal: React.ComponentType<Record<string, unknown>>;
let online = true;
before(async () => {
  Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, get: () => online });
  createRoot = (await import("react-dom/client")).createRoot;
  LeadDetail = (await import("../../app/components/LeadDetail")).default as unknown as React.ComponentType<Record<string, unknown>>;
  LeadEditorModal = (await import("../../app/components/LeadEditorModal")).default as unknown as React.ComponentType<Record<string, unknown>>;
});
after(() => { online = true; resetUnreadPinSchedulingForTests(); });

async function openCsm(lead: Lead) {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => {
    root.render(createElement(LeadDetail, {
      lead,
      currentUser: rep,
      fieldMemory: true,
      dispositionOptions: DEFAULT_DISPOSITIONS,
      dispositionsLoading: false,
      onClose: () => {},
      onUpdate: () => {},
      saveLeadPatch: async () => {},
    }));
  });
  const button = (re: RegExp) => ([...box.querySelectorAll("button")] as HTMLButtonElement[]).find(item => re.test(`${item.getAttribute("aria-label") || ""} ${item.textContent || ""}`));
  const csm = button(/Call Scheduling Manager/);
  assert.ok(csm, "CSM quick action is on the panel");
  assert.equal(csm!.disabled, false, "CSM tap must not be swallowed");
  const knocked = button(/Not Home|Appointment Set/);
  assert.ok(knocked);
  assert.equal(knocked!.disabled, false);
  await act(async () => { csm!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  assert.match(box.textContent || "", /Scheduling Manager/);
  assert.match(box.textContent || "", /Send Info to Scheduling Manager/);
  await act(async () => root.unmount());
  box.remove();
}

test("CSM on a great-solar map summary and a home-data map summary opens Scheduling Manager", async () => {
  online = false; // The full lead read cannot replace the summary. The panel still opens.
  await openCsm(uploaded());
  await openCsm(uploaded({
    id: "home-data-culver",
    name: "Robin Hale",
    address: "88 Culver Rd",
    phone: "(585) 555-0199",
    tags: ["home-data"],
    solarCategory: undefined,
    solarScore: undefined,
  }));
});

const DISPOSITION_KEYS = new Set([
  "status", "disposition", "dispositionedAt", "dispositionHistory",
  "knockGpsLat", "knockGpsLng", "knockGpsAccuracy", "knockGpsTimestamp", "knockDistanceFromAddress",
]);
const CLAIM_KEYS = new Set(["status", "claimedBy", "claimedAt"]);

function rulesBoundary(seed: Record<string, unknown>) {
  const doc = { ...seed };
  const writes: string[][] = [];
  const reads: number[] = [];
  const posts: unknown[] = [];
  return {
    doc, writes, reads, posts,
    async read() {
      reads.push(1);
      const mine = doc.claimedBy === rep.id || doc.assignedTo === rep.id
        || (doc.source === "manually-added" && doc.setterId === rep.id);
      if (!mine) throw Object.assign(Error("Missing or insufficient permissions."), { code: "permission-denied" });
      return { ...doc };
    },
    async update(_id: string, patch: Record<string, unknown>) {
      const keys = Object.keys(patch);
      writes.push(keys);
      const owned = doc.claimedBy === rep.id;
      const claimOnly = !doc.claimedBy && patch.claimedBy === rep.id && keys.every((key) => CLAIM_KEYS.has(key));
      const knockOnly = keys.every((key) => DISPOSITION_KEYS.has(key));
      const ownerWrite = owned && patch.claimedBy !== "someone-else" && !("assignedTo" in patch);
      if (!(claimOnly || knockOnly || ownerWrite)) {
        throw Object.assign(Error("Missing or insufficient permissions."), { code: "permission-denied" });
      }
      Object.assign(doc, patch);
    },
  };
}

async function sendForm(lead: Lead, send: (payload: unknown, deps?: { idempotencyKey?: string }) => Promise<{ status: string; message?: string }>) {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => {
    root.render(createElement(LeadEditorModal, {
      lead,
      signedInRep: rep,
      onClose: () => {},
      onSave: () => {},
      sendScheduling: send,
    }));
  });
  const sendButton = [...box.querySelectorAll("button")].find((item) => /Send Info to Scheduling Manager/.test(item.textContent || "")) as HTMLButtonElement;
  assert.ok(sendButton);
  await act(async () => { sendButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return {
    text: () => box.textContent || "",
    sendButton,
    unmount: async () => { await act(async () => root.unmount()); box.remove(); },
  };
}

test("submitting CSM claims an unclaimed summary, writes the pin, and sends scheduling once", async () => {
  for (const lead of [
    uploaded({ mobileSummary: true }),
    uploaded({
      id: "home-data-culver",
      name: "Robin Hale",
      address: "88 Culver Rd",
      phone: "(585) 555-0199",
      tags: ["home-data"],
      solarCategory: undefined,
      solarScore: undefined,
      mobileSummary: true,
    }),
  ]) {
    const boundary = rulesBoundary(lead as unknown as Record<string, unknown>);
    setUnreadPinUpdateForTests(boundary.update);
    const env = await sendForm(lead, async (payload) => {
      boundary.posts.push(payload);
      return { status: "sent" };
    });
    assert.equal(boundary.reads.length, 0, "the denied read is not required");
    assert.deepEqual(boundary.writes[0]?.slice().sort(), ["claimedAt", "claimedBy", "status"]);
    assert.equal(boundary.doc.claimedBy, rep.id);
    assert.equal(boundary.doc.name, lead.name);
    assert.equal(boundary.doc.phone, lead.phone);
    assert.equal(boundary.doc.address, lead.address);
    assert.equal(boundary.posts.length, 1);
    const posted = boundary.posts[0] as { phone?: string; address?: string; solarScore?: number };
    assert.equal(posted.phone, lead.phone);
    assert.equal(posted.address, lead.address);
    if (lead.tags?.includes("solar-data")) assert.equal(posted.solarScore, 89);
    assert.match(env.text(), /Info Sent Successfully/);
    assert.equal(unreadSchedulingDraft(schedulingDraftId(rep.id, lead.id)), null);
    await env.unmount();
  }
});

test("a scheduling error stays visible, keeps the draft, and does not send again", async () => {
  const lead = uploaded({ id: "solar-fail", mobileSummary: true });
  const boundary = rulesBoundary(lead as unknown as Record<string, unknown>);
  setUnreadPinUpdateForTests(boundary.update);
  const env = await sendForm(lead, async (payload) => {
    boundary.posts.push(payload);
    return { status: "invalid", message: "Scheduler refused this pin." };
  });
  assert.match(env.text(), /Scheduler refused this pin/);
  assert.equal(boundary.posts.length, 1);
  assert.equal(boundary.doc.claimedBy, rep.id);
  const kept = unreadSchedulingDraft(schedulingDraftId(rep.id, lead.id));
  assert.equal(kept?.sendAttempted, true);
  assert.equal(kept?.saved, true);
  assert.equal(kept?.retry, "hold");
  const stored = localStorage.getItem(unreadSchedulingStorageKey(rep.id, lead.id));
  assert.ok(stored, "the draft is kept for this account");
  assert.equal(localStorage.getItem(unreadSchedulingStorageKey("other-rep", lead.id)), null);
  assert.match(stored || "", new RegExp(rep.id));
  await act(async () => { env.sendButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.equal(boundary.posts.length, 1);
  assert.equal(boundary.writes.length, 2, "a refused send does not write the pin again");
  await env.unmount();

  const denied = rulesBoundary(uploaded({ id: "solar-denied" }) as unknown as Record<string, unknown>);
  setUnreadPinUpdateForTests(async (id, patch) => {
    if (Object.keys(patch).includes("phone")) {
      throw Object.assign(Error("Missing or insufficient permissions."), { code: "permission-denied" });
    }
    return denied.update(id, patch);
  });
  const blocked = await sendForm(uploaded({ id: "solar-denied", mobileSummary: true }), async (payload) => {
    denied.posts.push(payload);
    return { status: "sent" };
  });
  assert.match(blocked.text(), /nothing was sent/);
  assert.equal(denied.posts.length, 0);
  const parked = unreadSchedulingDraft(schedulingDraftId(rep.id, "solar-denied"));
  assert.ok(parked);
  assert.equal(parked?.saved, false);
  assert.equal(parked?.sendAttempted, false);
  await blocked.unmount();
});

test("an ambiguous scheduling response is not retried on its own, and the next tap reuses the key", async () => {
  const lead = uploaded({ id: "solar-ambiguous", mobileSummary: true });
  const boundary = rulesBoundary(lead as unknown as Record<string, unknown>);
  setUnreadPinUpdateForTests(boundary.update);
  const keys: string[] = [];
  let calls = 0;
  const env = await sendForm(lead, async (payload, deps) => {
    boundary.posts.push(payload);
    keys.push(deps?.idempotencyKey || "");
    calls += 1;
    if (calls === 1) return { status: "ambiguous", message: "Couldn't confirm it was sent. Tap Send Info again. It will not post twice." };
    return { status: "sent" };
  });
  assert.equal(boundary.posts.length, 1);
  assert.match(env.text(), /Tap Send Info again/);
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  assert.equal(boundary.posts.length, 1, "an ambiguous response does not post again by itself");
  const kept = unreadSchedulingDraft(schedulingDraftId(rep.id, lead.id));
  assert.equal(kept?.retry, "same-key");
  assert.equal(kept?.saved, true);
  await act(async () => { env.sendButton.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.equal(boundary.posts.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.ok(keys[0]);
  assert.equal(boundary.writes.length, 2, "the pin was already saved");
  assert.match(env.text(), /Info Sent Successfully/);
  await env.unmount();
});

test("a knocked pin keeps its status when it is claimed, and an unworked pin becomes claimed", async () => {
  const at = new Date("2026-06-02T15:04:00.000Z");
  assert.deepEqual(claimOnlyPatch(rep.id, at, "not-home"), { claimedBy: rep.id, claimedAt: at });
  assert.deepEqual(claimOnlyPatch(rep.id, at, "appointment"), { claimedBy: rep.id, claimedAt: at });
  assert.deepEqual(claimOnlyPatch(rep.id, at, "unclaimed"), { status: "claimed", claimedBy: rep.id, claimedAt: at });
  assert.deepEqual(claimOnlyPatch(rep.id, at, ""), { status: "claimed", claimedBy: rep.id, claimedAt: at });
  assert.deepEqual(claimOnlyPatch(rep.id, at, undefined), { status: "claimed", claimedBy: rep.id, claimedAt: at });

  for (const status of ["not-home", "appointment", "unclaimed"] as const) {
    resetUnreadPinSchedulingForTests();
    const writes: Record<string, unknown>[] = [];
    const posts: unknown[] = [];
    const lead = uploaded({ id: `claim-${status}`, status, mobileSummary: true });
    const result = await submitUnreadPinScheduling({
      lead,
      form: {
        name: lead.name,
        address: lead.address,
        city: lead.city,
        state: lead.state,
        zip: lead.zip,
        phone: lead.phone || "",
        email: "",
        estimatedBill: "",
        notes: "",
      },
      actor: rep,
      at,
      post: async (payload) => {
        posts.push(payload);
        return { status: "sent" };
      },
      io: { update: async (_id, patch) => { writes.push({ ...patch }); } },
    });
    assert.equal(result.posted, 1, status);
    assert.equal(result.sent, true, status);
    assert.equal(posts.length, 1, status);
    assert.equal(writes[0].claimedBy, rep.id, status);
    assert.equal(writes[0].claimedAt, at, status);
    assert.equal("dispositionHistory" in writes[0], false, status);
    assert.equal("lat" in writes[0], false, status);
    if (status === "unclaimed") assert.equal(writes[0].status, "claimed");
    else assert.equal("status" in writes[0], false, status);
    assert.equal(writes.length, 2, status);
  }
});

test("claimTransitionByMe allows a claim that does not rewrite status", () => {
  const rules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
  const start = rules.indexOf("function claimTransitionByMe()");
  const end = rules.indexOf("function testAccountClaimOrUnclaim()");
  assert.ok(start > 0 && end > start);
  const fn = rules.slice(start, end);
  assert.match(fn, /changedKeys\(\)\.hasOnly\(\[\s*"claimedBy",\s*"claimedAt",\s*"status"\s*\]\)/);
  assert.equal(/status\s*==\s*['"]claimed['"]/.test(fn), false);
  assert.match(rules, /allow update: if claimTransitionByMe\(\);/);
});

test("CSM on a regular claimed pin still opens Scheduling Manager", async () => {
  online = true;
  await openCsm(uploaded({
    id: "regular-claimed",
    name: "Casey Reed",
    address: "46 Oakwood Dr",
    phone: "(585) 555-0100",
    status: "claimed",
    claimedBy: rep.id,
    tags: undefined,
    solarCategory: undefined,
    solarScore: undefined,
    mobileSummary: undefined,
  }));
});
