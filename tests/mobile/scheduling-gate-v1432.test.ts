// Gate fixes for #211: Save Changes is back (works while Send is disabled), Send never posts unsaved edits, a manual
// re-tap after an ambiguous result reuses the key, Call stays hidden after every unconfirmed outcome, and a non-owner's
// Send says which edits were not saved. Drives the real LeadEditorModal in jsdom with a fake scheduling sender.
process.env.NEXT_PUBLIC_NATIVE_BUILD = "1"; // DIRECT_MOBILE_WRITES: the owner-only contact gate is native-only
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import type React from "react";
import { JSDOM } from "jsdom";
import type { Lead, User } from "../../app/types";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
const view = dom.window as unknown as Record<string, unknown>;
const target = globalThis as unknown as Record<string, unknown>;
for (const name of ["window", "document", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Element", "Node", "Event", "MouseEvent", "MutationObserver", "SVGElement"]) target[name] = view[name];
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: dom.window.localStorage, configurable: true });
target.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.localStorage.setItem("raydar_admin_settings", JSON.stringify({ schedulingManagerPhone: "(555) 010-0123", notificationType: "discord" }));

const owner = { id: "rep-1", name: "Owner Rep", role: "setter", email: "o@example.test" } as unknown as User;
const lead = (patch: Partial<Lead> = {}) => ({ id: "lead-1", name: "Test Homeowner", address: "1 Test St", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0100", email: "t@example.test", notes: "", estimatedBill: 120, status: "claimed", claimedBy: "rep-1", ...patch }) as unknown as Lead;

let createRoot: typeof import("react-dom/client").createRoot;
let LeadEditorModal: React.ComponentType<Record<string, unknown>>;
before(async () => {
  createRoot = (await import("react-dom/client")).createRoot;
  LeadEditorModal = (await import("../../app/components/LeadEditorModal")).default as unknown as React.ComponentType<Record<string, unknown>>;
});

type Outcome = { status: string; message?: string; retryAfterSec?: number };
type Sent = { key: string | undefined };
async function mount(opts: { lead?: Lead; rep?: User; outcomes?: Outcome[]; pendingFieldWork?: boolean; mobileMode?: boolean }) {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  const saves: Array<Record<string, unknown>> = [];
  const sends: Sent[] = [];
  const alerts: string[] = [];
  target.alert = (m: string) => { alerts.push(String(m)); };
  const queue = [...(opts.outcomes ?? [{ status: "sent" }])];
  await act(async () => {
    root.render(createElement(LeadEditorModal, {
      lead: opts.lead ?? lead(),
      signedInRep: opts.rep ?? owner,
      pendingFieldWork: opts.pendingFieldWork ?? false,
      mobileMode: opts.mobileMode ?? false,
      saveLeadPatch: async (p: Record<string, unknown>) => { saves.push(p); },
      sendScheduling: async (_payload: unknown, deps: { idempotencyKey?: string }) => { sends.push({ key: deps.idempotencyKey }); return queue.length > 1 ? queue.shift()! : queue[0]; },
      onClose: () => {}, onSave: () => {}, onInfoSent: async () => {},
    }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); // the admin-settings phone loads from localStorage
  const btn = (re: RegExp) => ([...box.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => re.test(b.textContent || ""));
  const click = async (b: HTMLButtonElement | undefined) => {
    assert.ok(b, "button present");
    await act(async () => { b.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  };
  const setField = async (selector: string, value: string, textarea = false) => {
    const el = box.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement;
    const proto = textarea ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
    await act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  };
  return {
    box, saves, sends, alerts, btn, click, setField,
    send: () => click(btn(/Send Info to Scheduling Manager/)),
    save: () => click(btn(/Save Changes/)),
    callLink: () => box.querySelector('a[href^="tel:"]'),
    text: () => box.textContent || "",
    unmount: async () => { await act(async () => root.unmount()); box.remove(); },
  };
}

test("Call stays hidden after an ambiguous, a blocked and a rate-limited send, and appears only after a confirmed one", async () => {
  for (const outcome of [
    { status: "ambiguous", message: "Not sure it arrived. Check with the scheduler before sending again." },
    { status: "blocked", message: "This account cannot send." },
    { status: "rateLimited", retryAfterSec: 30, message: "slow down" },
  ]) {
    const env = await mount({ outcomes: [outcome] });
    await env.send();
    assert.equal(env.sends.length, 1, outcome.status);
    assert.equal(env.callLink(), null, `no Call link after ${outcome.status}`);
    assert.equal(env.btn(/Info Sent/), undefined);
    await env.unmount();
  }
  const ok = await mount({ outcomes: [{ status: "sent" }] });
  await ok.send();
  const link = ok.callLink();
  assert.ok(link, "Call link after a confirmed send");
  assert.equal(link!.getAttribute("href"), "tel:+15550100123");
  await ok.unmount();
});

test("an empty or undialable configured number shows the exact note and no Call link, even after a confirmed send", async () => {
  dom.window.localStorage.setItem("raydar_admin_settings", JSON.stringify({ schedulingManagerPhone: "", notificationType: "discord" }));
  const env = await mount({ outcomes: [{ status: "sent" }] });
  await env.send();
  assert.equal(env.callLink(), null);
  assert.match(env.text(), /Scheduling Manager number not set, ask an admin\./);
  await env.unmount();
  dom.window.localStorage.setItem("raydar_admin_settings", JSON.stringify({ schedulingManagerPhone: "(555) 010-0123", notificationType: "discord" }));
});

test("a manual re-tap after an ambiguous result reuses the SAME key; an edit mints a new one; a completed send mints a new one", async () => {
  const env = await mount({ outcomes: [{ status: "ambiguous", message: "ambiguous" }, { status: "sent" }] });
  await env.send();
  await env.send();
  assert.equal(env.sends.length, 2);
  assert.ok(env.sends[0].key);
  assert.equal(env.sends[1].key, env.sends[0].key, "same intent, same key");
  await env.unmount();

  const edited = await mount({ outcomes: [{ status: "ambiguous", message: "ambiguous" }] });
  await edited.send();
  await edited.setField('input[type="tel"]', "555-0199");
  await edited.send();
  assert.notEqual(edited.sends[1].key, edited.sends[0].key, "an edit is a new send intent");
  await edited.unmount();

  const done = await mount({ outcomes: [{ status: "sent" }] });
  await done.send();
  assert.ok(done.sends[0].key);
  await done.unmount();
});

test("Save Changes works while Send is disabled (blocked account, rate-limit cooldown) and never posts", async () => {
  for (const outcome of [{ status: "blocked", message: "blocked" }, { status: "rateLimited", retryAfterSec: 60, message: "wait" }]) {
    const env = await mount({ outcomes: [outcome] });
    await env.send();
    const sendBtn = env.btn(/Send Info to Scheduling Manager/);
    assert.equal(sendBtn?.disabled, true, `Send is disabled after ${outcome.status}`);
    const before = env.saves.length;
    await env.setField('input[type="tel"]', "555-0177");
    await env.save();
    assert.equal(env.saves.length, before + 1, "Save Changes wrote the edit");
    assert.equal(env.saves.at(-1)!.phone, "555-0177");
    assert.equal(env.sends.length, 1, "saving posted nothing");
    await env.unmount();
  }
});

test("Send with pending field work posts nothing and says why (never carries unsaved edits); Save Changes keeps its own block", async () => {
  const mobile = await mountMobile();
  await mobile.setField('input[type="tel"]', "555-0166");
  await mobile.send();
  assert.equal(mobile.sends.length, 0, "nothing posted");
  assert.equal(mobile.saves.length, 0, "nothing saved either");
  assert.match(mobile.text(), /Nothing was sent\. This pin has pending field changes/);
  await mobile.save();
  assert.match(mobile.alerts.join("\n"), /pending changes in Field tools/);
  await mobile.unmount();
});
async function mountMobile() { return mount({ pendingFieldWork: true, mobileMode: true, outcomes: [{ status: "sent" }] }); }

test("a non-owner's Send posts once, writes no contact field, and tells the rep which edits were not saved", async () => {
  const stranger = { id: "rep-2", name: "Other Rep", role: "setter", email: "x@example.test" } as unknown as User;
  const env = await mount({ rep: stranger, lead: lead({ claimedBy: "rep-1" }), outcomes: [{ status: "sent" }] });
  await env.setField('input[type="tel"]', "555-0155");
  await env.setField('input[type="email"]', "changed@example.test");
  await env.send();
  assert.equal(env.sends.length, 1, "the form still posts once");
  assert.equal(env.saves.some((p) => "phone" in p || "email" in p), false, "no contact field written");
  assert.match(env.text(), /Not saved to this pin: .*phone.*email/);
  assert.match(env.text(), /Only the pin's owner can change contact details/);
  await env.unmount();
});

test("a demo/TEST account that sends successfully gets the demo note, no tel: link, and can Close the prompt", async () => {
  const demo = { id: "demo-1", name: "Demo", role: "setter", email: "demo@happysolar.com", isTestAccount: true, team: "TEST" } as unknown as User;
  const env = await mount({ outcomes: [{ status: "sent" }], rep: demo });
  await env.send();
  assert.equal(env.callLink(), null, "demo accounts never get a tel: link");
  assert.match(env.text(), /Demo account: calls to the Scheduling Manager are disabled\./);
  assert.match(env.text(), /Call the Scheduling Manager/);
  const close = env.btn(/^Close$/);
  assert.ok(close, "Close button on the prompt");
  await env.click(close);
  assert.equal(env.box.querySelector('[role="dialog"]'), null, "Close dismisses the prompt");
  assert.match(env.text(), /Demo account: calls to the Scheduling Manager are disabled\./);
  await env.unmount();
});

test("the call prompt appears after a confirmed send and not after a failed one; Close dismisses it and leaves the footer Call link", async () => {
  const fail = await mount({ outcomes: [{ status: "ambiguous", message: "Not sure it arrived." }] });
  await fail.send();
  assert.equal(fail.box.querySelector('[role="dialog"]'), null);
  await fail.unmount();

  const ok = await mount({ outcomes: [{ status: "sent" }] });
  await ok.send();
  const dialog = ok.box.querySelector('[role="dialog"]');
  assert.ok(dialog, "prompt opens on success");
  assert.equal(ok.callLink()?.getAttribute("href"), "tel:+15550100123");
  const close = ok.btn(/^Close$/);
  assert.ok(close);
  await ok.click(close);
  assert.equal(ok.box.querySelector('[role="dialog"]'), null);
  assert.equal(ok.callLink()?.getAttribute("href"), "tel:+15550100123", "footer Call remains after Close");
  await ok.unmount();
});

test("a confirmed send with no number opens the prompt with the not-set note, Close, and no Call", async () => {
  dom.window.localStorage.setItem("raydar_admin_settings", JSON.stringify({ schedulingManagerPhone: "   ", notificationType: "discord" }));
  const env = await mount({ outcomes: [{ status: "sent" }] });
  await env.send();
  const dialog = env.box.querySelector('[role="dialog"]');
  assert.ok(dialog, "prompt opens when the send is confirmed");
  assert.equal(dialog!.querySelector('a[href^="tel:"]'), null);
  assert.match(dialog!.textContent || "", /Scheduling Manager number not set, ask an admin\./);
  assert.ok(env.btn(/^Close$/));
  await env.unmount();
  dom.window.localStorage.setItem("raydar_admin_settings", JSON.stringify({ schedulingManagerPhone: "(555) 010-0123", notificationType: "discord" }));
});

test("an ambiguous or failed send does not open the call prompt", async () => {
  for (const outcome of [
    { status: "ambiguous", message: "Not sure it arrived." },
    { status: "blocked", message: "This account cannot send." },
  ]) {
    const env = await mount({ outcomes: [outcome] });
    await env.send();
    assert.equal(env.box.querySelector('[role="dialog"]'), null, outcome.status);
    assert.equal(env.callLink(), null, outcome.status);
    await env.unmount();
  }
});
