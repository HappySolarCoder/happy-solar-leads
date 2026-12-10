// CSM on a great-solar or home-data map pin must open Scheduling Manager.
// Those pins stay map summaries: a rep can knock them, but rules do not let the
// phone read the full lead, so the old CSM control was disabled with no message.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import type React from "react";
import { JSDOM } from "jsdom";
import type { Lead, User } from "../../app/types";
import { DEFAULT_DISPOSITIONS } from "../../app/types/disposition";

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
let online = true;
before(async () => {
  Object.defineProperty(dom.window.navigator, "onLine", { configurable: true, get: () => online });
  createRoot = (await import("react-dom/client")).createRoot;
  LeadDetail = (await import("../../app/components/LeadDetail")).default as unknown as React.ComponentType<Record<string, unknown>>;
});
after(() => { online = true; });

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
