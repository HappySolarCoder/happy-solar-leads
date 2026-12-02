import test, { before } from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import type React from "react";
import { JSDOM } from "jsdom";
import {
  SCHEDULING_MANAGER_NO_NUMBER_NOTE,
  schedulingManagerE164,
  schedulingManagerTelHref,
} from "../../app/utils/schedulingManagerTel";
import { contactSaveFields } from "../../app/components/contactPatch";
import type { Lead, User } from "../../app/types";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
const view = dom.window as unknown as Record<string, unknown>;
const target = globalThis as unknown as Record<string, unknown>;
for (const name of ["window", "document", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Element", "Node", "Event", "MouseEvent", "MutationObserver", "SVGElement"]) {
  target[name] = view[name];
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: dom.window.localStorage, configurable: true });
target.IS_REACT_ACT_ENVIRONMENT = true;

const rep = { id: "rep-1", name: "Test Rep", role: "setter", email: "rep@example.test" } as unknown as User;

function lead(patch: Partial<Lead> = {}): Lead {
  return {
    id: "lead-1",
    name: "Test Homeowner",
    address: "1 Test St",
    city: "Buffalo",
    state: "NY",
    zip: "14201",
    phone: "555-0100",
    email: "t@example.test",
    notes: "keep these notes",
    estimatedBill: 120,
    status: "claimed",
    claimedBy: "rep-1",
    ...patch,
  } as unknown as Lead;
}

// QA hook: LEAD_EDITOR_MODAL_PATH points the same driver at the pre-change file.
const modalPath = process.env.LEAD_EDITOR_MODAL_PATH || "../../app/components/LeadEditorModal";
let LeadEditorModal: React.ComponentType<Record<string, unknown>>;
let createRoot: typeof import("react-dom/client").createRoot;
// Loaded after the jsdom globals exist: react-dom reads them when it first loads.
before(async () => {
  createRoot = (await import("react-dom/client")).createRoot;
  LeadEditorModal = (await import(modalPath)).default;
});

type Env = { saves: Array<Record<string, unknown>>; posts: number; closed: number; saved: number; box: HTMLElement; unmount: () => Promise<void> };

async function mount(opts: { lead: Lead; failSave?: boolean }): Promise<Env> {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  const env = { saves: [] as Array<Record<string, unknown>>, posts: 0, closed: 0, saved: 0, box, unmount: async () => { await act(async () => root.unmount()); box.remove(); } };
  await act(async () => {
    root.render(createElement(LeadEditorModal, {
      lead: opts.lead,
      signedInRep: rep,
      saveLeadPatch: async (patch: Record<string, unknown>) => {
        env.saves.push(patch);
        if (opts.failSave) throw new Error("save-boom");
      },
      onClose: () => { env.closed++; },
      onSave: () => { env.saved++; },
    }));
  });
  return env;
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

async function edit(env: Env, which: "name" | "zip" | "phone" | "email" | "bill" | "notes", value: string) {
  const el = which === "notes"
    ? env.box.querySelector("textarea")!
    : which === "bill"
      ? env.box.querySelector('input[type="number"]')!
      : which === "phone" ? env.box.querySelector('input[type="tel"]')!
      : which === "email" ? env.box.querySelector('input[type="email"]')!
      : which === "zip" ? [...env.box.querySelectorAll("input")][4]
      : [...env.box.querySelectorAll("input")][0];
  await act(async () => setValue(el as HTMLInputElement, value));
}

function primary(env: Env): HTMLButtonElement {
  const buttons = [...env.box.querySelectorAll("button")] as HTMLButtonElement[];
  const found = buttons.find((b) => /Send Info to Scheduling Manager/.test(b.textContent || ""));
  assert.ok(found, "primary button");
  return found;
}

function saveOnly(env: Env): HTMLButtonElement {
  const found = ([...env.box.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => /Save Changes/.test(b.textContent || ""));
  assert.ok(found, "Save Changes button");
  return found;
}

async function tap(env: Env) {
  const button = primary(env);
  await act(async () => { button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

const alerts: string[] = [];
target.alert = (m: string) => { alerts.push(String(m)); };
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = (async () => { fetchCalls++; return new Response("{}", { status: 200 }); }) as typeof fetch;

const sending = !/LeadEditorModal\.before/.test(modalPath);

test("Send is the primary button; Save Changes is a separate save-only action", async () => {
  const env = await mount({ lead: lead() });
  const labels = [...env.box.querySelectorAll("button")].map((b) => (b.textContent || "").trim()).filter(Boolean);
  if (sending) {
    assert.equal(labels.filter((l) => /Save Changes/.test(l)).length, 1);
    assert.equal(labels.filter((l) => /Send Info to Scheduling Manager/.test(l)).length, 1);
    assert.equal(env.box.querySelector('a[href^="tel:"]'), null, "no call link before a send");
  }
  await env.unmount();
});

// Exact payloads the save writes. The first row of each pair is what Save Changes wrote.
const cases: Array<{ name: string; edits: Array<["name" | "zip" | "phone" | "email" | "bill" | "notes", string]>; expected: Record<string, unknown> }> = [
  { name: "no edit", edits: [], expected: { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0100", email: "t@example.test", estimatedBill: 120 } },
  { name: "zip only", edits: [["zip", "14202"]], expected: { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14202", phone: "555-0100", email: "t@example.test", estimatedBill: 120 } },
  { name: "phone only", edits: [["phone", "555-0199"]], expected: { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0199", email: "t@example.test", estimatedBill: 120 } },
  { name: "email only", edits: [["email", "new@example.test"]], expected: { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0100", email: "new@example.test", estimatedBill: 120 } },
  { name: "bill only", edits: [["bill", "250"]], expected: { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0100", email: "t@example.test", estimatedBill: 250 } },
  { name: "notes only", edits: [["notes", "new notes"]], expected: { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0100", email: "t@example.test", estimatedBill: 120, notes: "new notes" } },
  { name: "notes plus a contact field", edits: [["notes", "n2"], ["phone", "555-0111"]], expected: { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0111", email: "t@example.test", estimatedBill: 120, notes: "n2" } },
];

for (const row of cases) {
  test(`save payload is exact: ${row.name}`, async () => {
    const env = await mount({ lead: lead() });
    for (const [which, value] of row.edits) await edit(env, which, value);
    await tap(env);
    assert.equal(env.saves.length, 1);
    assert.deepEqual(env.saves[0], row.expected);
    assert.equal("notes" in env.saves[0], row.edits.some(([k]) => k === "notes"), "notes only when edited");
    await env.unmount();
  });
}

test("the save payload equals contactSaveFields for the same form", async () => {
  const env = await mount({ lead: lead() });
  await edit(env, "zip", "14203");
  await tap(env);
  const form = { name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14203", phone: "555-0100", email: "t@example.test", estimatedBill: 120, notes: "keep these notes" };
  assert.deepEqual(env.saves[0], contactSaveFields(lead(), form));
  await env.unmount();
});

test("an untouched note is never blanked and whitespace-only notes are not written", async () => {
  const env = await mount({ lead: lead() });
  await tap(env);
  assert.equal("notes" in env.saves[0], false);
  await edit(env, "notes", "   ");
  await tap(env);
  const last = env.saves[env.saves.length - 1];
  assert.equal("notes" in last, false, "whitespace notes must not overwrite the note");
  await env.unmount();
});

if (sending) {
  test("a failed save does not send and shows the error", async () => {
    alerts.length = 0;
    fetchCalls = 0;
    const env = await mount({ lead: lead(), failSave: true });
    await edit(env, "zip", "14204");
    await tap(env);
    assert.equal(env.saves.length, 1);
    assert.equal(fetchCalls, 0, "nothing posted");
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /could not be saved, so nothing was sent\. save-boom/);
    assert.equal(env.box.querySelector('a[href^="tel:"]'), null);
    await env.unmount();
  });

  test("saved but send failed says so, and a retry of the same form does not save again", async () => {
    fetchCalls = 0;
    const env = await mount({ lead: lead() });
    await edit(env, "zip", "14205");
    await tap(env); // no signed-in Firebase user in node: the send is refused before any post
    assert.equal(env.saves.length, 1);
    assert.equal(fetchCalls, 0);
    assert.match(env.box.textContent || "", /Your changes are saved, but the info was not sent\. Sign in again, then send\./);
    assert.equal(env.box.querySelector('a[href^="tel:"]'), null, "no call link until a send succeeds");
    await tap(env);
    assert.equal(env.saves.length, 1, "unchanged form is not saved twice");
    await edit(env, "zip", "14206");
    await tap(env);
    assert.equal(env.saves.length, 2, "an edited form is saved again");
    await env.unmount();
  });
}

test("a validation failure saves nothing and sends nothing", async () => {
  alerts.length = 0;
  const env = await mount({ lead: lead() });
  await edit(env, "zip", "abc");
  await tap(env);
  if (sending) {
    assert.equal(env.saves.length, 0);
    assert.match(alerts.join("\n"), /ZIP/);
  }
  await env.unmount();
});

test("tel href is E.164, hides on an undialable or blank number (no built-in fallback number)", () => {
  assert.equal(schedulingManagerE164("(555) 010-0123"), "+15550100123");
  assert.equal(schedulingManagerE164("1 555 010 0123"), "+15550100123");
  assert.equal(schedulingManagerE164("+44 20 7946 0958"), "+442079460958");
  assert.equal(schedulingManagerE164("555-0100"), null);
  assert.equal(schedulingManagerE164("555 010 0123 ext 2"), null);
  assert.equal(schedulingManagerTelHref("(555) 010-0123"), "tel:+15550100123");
  assert.equal(schedulingManagerTelHref(""), null, "blank hides the button (no built-in number)");
  assert.equal(schedulingManagerTelHref(undefined), null);
  assert.equal(schedulingManagerTelHref("555-0100"), null, "never dials a different number than the one set");
  assert.equal(SCHEDULING_MANAGER_NO_NUMBER_NOTE, "Scheduling Manager number not set, ask an admin.");
});

test.after(() => { globalThis.fetch = realFetch; });
