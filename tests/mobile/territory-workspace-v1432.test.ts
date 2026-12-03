import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AREA_GONE_MESSAGE, RENAMED_NOTICE } from "../../app/mobile/territories/assignFlow";
import { UNDO_AFTER_FINISH_LABEL } from "../../app/mobile/territories/undoAction";
import TerritoryWorkspace, { type TerritoryData, type TerritoryRequest } from "../../app/mobile/territories/TerritoryWorkspace";
import type { ManagedTerritory, TerritoryMember } from "../../app/utils/territoryManager";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
const view = dom.window as unknown as Window & typeof globalThis & Record<string, unknown>;
const target = globalThis as unknown as Record<string, unknown>;
for (const name of ["window", "document", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLButtonElement", "Element", "Node", "Event", "MouseEvent", "MutationObserver", "SVGElement", "getComputedStyle"]) {
  target[name] = view[name];
}
Object.defineProperty(globalThis, "navigator", { value: view.navigator, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: view.localStorage, configurable: true });
target.IS_REACT_ACT_ENVIRONMENT = true;
target.self = view;
if (!view.requestIdleCallback) {
  view.requestIdleCallback = ((cb: IdleRequestCallback) => view.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline), 0)) as typeof requestIdleCallback;
  view.cancelIdleCallback = ((id: number) => view.clearTimeout(id)) as typeof cancelIdleCallback;
}
target.requestIdleCallback = view.requestIdleCallback;
target.cancelIdleCallback = view.cancelIdleCallback;
view.matchMedia = ((query: string) => ({
  matches: query.includes("900"),
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent() { return false; },
})) as unknown as typeof window.matchMedia;
if (!view.ResizeObserver) {
  view.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
target.ResizeObserver = view.ResizeObserver;
const dialogProto = view.HTMLDialogElement?.prototype;
if (dialogProto && !dialogProto.showModal) {
  dialogProto.showModal = function showModal(this: HTMLDialogElement) { this.open = true; };
  dialogProto.close = function close(this: HTMLDialogElement) { this.open = false; };
}

const polygon = [
  { lat: 43, lng: -77 },
  { lat: 43, lng: -76.99 },
  { lat: 43.01, lng: -76.99 },
];
const jordan: TerritoryMember = { id: "jordan", name: "Jordan Lee", color: "#246", role: "setter", isActive: true, approved: true };
const taylor: TerritoryMember = { id: "taylor", name: "Taylor", color: "#842", role: "setter", isActive: true, approved: true };
const alex: TerritoryMember = { id: "alex", name: "Alex", color: "#204", role: "manager", isActive: true, approved: true };

function area(id: string, name: string, owner: TerritoryMember): ManagedTerritory {
  return {
    id,
    name,
    userId: owner.id,
    userName: owner.name,
    userColor: owner.color,
    polygon,
    leadIds: ["pin-1"],
    leadCount: 4,
    version: "1",
  };
}

type Sent = Record<string, unknown>;

function screen() {
  const areas = [area("maple", "Maple Street North", taylor), area("parkside", "Parkside West", jordan)];
  let hang = true;
  let assignmentPending = false;
  let landedTarget = "";
  const assignmentIds = new Map<string, string>();
  let missing = new Set<string>();
  const sent: Sent[] = [];
  const request = ((body, options) => {
    if (options?.version) {
      if (missing.has(options.version)) {
        return Promise.reject(Object.assign(new Error("missing"), { status: 404, code: "not_found" }));
      }
      const found = areas.find((item) => item.id === options.version);
      if (!found) return Promise.reject(Object.assign(new Error("missing"), { status: 404, code: "not_found" }));
      return Promise.resolve({
        id: found.id,
        version: found.version,
        archived: false,
        userId: found.userId,
        name: found.name,
        // Like the server, the assignment record carries the id of the request that started it.
        assignment: { id: assignmentIds.get(found.id), targetId: landedTarget || found.userId, done: !assignmentPending },
      });
    }
    if (body?.action === "begin-assignment" && body.kind === "transfer" && typeof body.requestId === "string") {
      assignmentIds.set(String(body.id), body.requestId);
    }
    if (!body) {
      return Promise.resolve({
        capabilities: { pagedAssignments: true, undo: true, restore: true },
        actor: alex,
        members: [alex, jordan, taylor],
        territories: areas.map((item) => ({ ...item, polygon: item.polygon.map((point) => ({ ...point })) })),
      } satisfies TerritoryData);
    }
    const apply = () => {
      sent.push(body);
      if (body.action === "begin-assignment" && body.kind === "transfer") {
        const row = areas.find((item) => item.id === body.id);
        const owner = [jordan, taylor, alex].find((member) => member.id === body.userId);
        if (row && owner) {
          row.userId = owner.id;
          row.userName = owner.name;
          row.version = "2";
        }
      }
      if (body.action === "archive") {
        const index = areas.findIndex((item) => item.id === body.id);
        if (index >= 0) areas.splice(index, 1);
      }
      if (body.action === "rename") {
        const row = areas.find((item) => item.id === body.id);
        if (row && typeof body.name === "string") row.name = body.name;
      }
      return { id: String(body.id || body.requestId || ""), changed: 2, done: true, operationId: body.requestId, skipped: 0 };
    };
    if (body.action === "restore" || !hang) return Promise.resolve(apply());
    return new Promise((resolve, reject) => {
      const fail = () => reject(Object.assign(new Error("Save cancelled. Your boundary is kept. Try again."), { status: 0, code: "aborted", leftPhone: true }));
      if (options?.signal?.aborted) {
        fail();
        return;
      }
      options?.signal?.addEventListener("abort", fail, { once: true });
    });
  }) as TerritoryRequest;
  localStorage.setItem("raydar.territory.recentReps.v1.alex", JSON.stringify({ v: 1, ids: ["jordan", "taylor"] }));
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  const root: Root = createRoot(host);
  return {
    sent,
    areas,
    request,
    async mount() {
      await act(async () => {
        root.render(createElement(TerritoryWorkspace, { initialData: await request() as TerritoryData, request }));
      });
    },
    release() { hang = false; },
    holdAssignment() { assignmentPending = true; },
    landTarget(target: string) { landedTarget = target; },
    settleAssignment() { assignmentPending = false; },
    lose(id: string) { missing.add(id); },
    async unmount() {
      await act(async () => { root.unmount(); });
    },
  };
}

function buttonNamed(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").includes(text));
  assert.ok(found instanceof HTMLButtonElement, text);
  return found;
}

async function click(text: string) {
  const found = buttonNamed(text);
  await act(async () => { found.click(); });
}

function assertVisibleOutcome(message: string) {
  const region = document.querySelector(".rt-undo");
  assert.ok(region instanceof HTMLElement, "toast region");
  assert.equal(region.querySelector("button"), null, "no Undo button");
  const text = [...region.querySelectorAll("p")].find((node) => (node.textContent || "").includes(message));
  assert.ok(text, message);
  assert.ok(text.closest(".rt-sheet-handle"), "in the sheet title row");
  assert.equal(text.closest("[inert]"), null, "not inside an inert ancestor");
  let node: Element | null = text;
  while (node) {
    assert.notEqual(node.getAttribute("aria-hidden"), "true");
    const style = getComputedStyle(node);
    assert.notEqual(style.display, "none");
    assert.notEqual(style.visibility, "hidden");
    node = node.parentElement;
  }
  const sheet = document.querySelector(".rt-sheet");
  assert.ok(sheet?.classList.contains("is-collapsed"), "sheet is collapsed");
  const hidden = document.querySelector(".rt-sheet-content");
  assert.equal(hidden?.hasAttribute("inert"), true);
  assert.equal(hidden?.contains(text), false);
}

async function waitFor(label: string, ms = 12000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if ((document.body.textContent || "").includes(label)) return;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  }
  assert.fail(`timed out waiting for ${label}: ${(document.body.textContent || "").slice(0, 400)}`);
}

async function holdMaple() {
  await click("Maple Street North");
  await click("Reassign");
  await click("Jordan Lee");
  await waitFor("Still saving");
  await click("Cancel");
  await waitFor("Couldn't confirm the transfer.");
}

test("a held Maple transfer does not block a Parkside transfer", async () => {
  const ui = screen();
  await ui.mount();
  await holdMaple();
  ui.release();
  await click("Parkside West");
  await click("Reassign");
  await click("Taylor");
  await waitFor("Parkside West moved to Taylor");
  assert.equal(buttonNamed("Undo").disabled, false);
  await ui.unmount();
});

test("a hung delete shows Cancel, then the held state, then Check", async () => {
  const ui = screen();
  await ui.mount();
  await click("Maple Street North");
  await click("Delete territory");
  await waitFor("Still saving");
  assert.equal(document.querySelectorAll(".rt-still").length, 1);
  await click("Cancel");
  await waitFor("Couldn't confirm the delete.");
  assert.ok(buttonNamed("Check"));
  assert.equal(document.querySelector(".rt-still"), null);
  await ui.unmount();
});

test("Check on an already-landed transfer collapses the sheet and Undo sends", async () => {
  const ui = screen();
  await ui.mount();
  await holdMaple();
  const maple = ui.areas.find((item) => item.id === "maple");
  assert.ok(maple);
  maple.userId = "jordan";
  maple.userName = "Jordan Lee";
  maple.version = "2";
  await click("Check");
  await waitFor("Maple Street North moved to Jordan Lee");
  const sheet = document.querySelector(".rt-sheet");
  assert.ok(sheet?.classList.contains("is-collapsed"));
  assert.equal((document.body.textContent || "").includes("Choose who gets this area"), false);
  assert.match(document.body.textContent || "", /Jordan Lee/);
  ui.release();
  const before = ui.sent.length;
  await click("Undo");
  await waitFor("Moved back");
  assertVisibleOutcome("Moved back");
  const undo = ui.sent.slice(before).find((body) => body.action === "begin-assignment");
  assert.ok(undo);
  assert.equal(undo.kind, "transfer");
  assert.equal(undo.userId, "taylor");
  await ui.unmount();
});

test("Check shows the Undo toast when the assignment target landed and userId is still the previous rep", async () => {
  const ui = screen();
  await ui.mount();
  await holdMaple();
  ui.landTarget("jordan");
  await click("Check");
  await waitFor("Maple Street North moved to Jordan Lee");
  assert.ok(buttonNamed("Undo"));
  await ui.unmount();
});

test("Check on an already-landed delete collapses the sheet and Undo restores", async () => {
  const ui = screen();
  await ui.mount();
  await click("Maple Street North");
  await click("Delete territory");
  await waitFor("Still saving");
  await click("Cancel");
  await waitFor("Couldn't confirm the delete.");
  ui.lose("maple");
  await click("Check");
  await waitFor("deleted");
  assert.ok(document.querySelector(".rt-sheet")?.classList.contains("is-collapsed"));
  const before = ui.sent.length;
  await click("Undo");
  const restore = ui.sent.slice(before).find((body) => body.action === "restore");
  assert.ok(restore);
  assert.equal(restore.id, "maple");
  await ui.unmount();
});

test("Check shows that a missing transfer area no longer exists", async () => {
  const ui = screen();
  await ui.mount();
  await holdMaple();
  ui.lose("maple");
  await click("Check");
  await waitFor(AREA_GONE_MESSAGE);
  assertVisibleOutcome(AREA_GONE_MESSAGE);
  await ui.unmount();
});

test("a plain rename shows Territory renamed in the toast outside the collapsed sheet", async () => {
  const ui = screen();
  await ui.mount();
  ui.release();
  await click("Maple Street North");
  await click("Rename");
  const input = document.querySelector("input");
  assert.ok(input instanceof HTMLInputElement);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "Maple Grove");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Save name");
  await waitFor(RENAMED_NOTICE);
  assertVisibleOutcome(RENAMED_NOTICE);
  assert.equal(document.querySelector(".rt-sheet-content")?.textContent?.includes(RENAMED_NOTICE), false);
  await ui.unmount();
});

test("one Undo tap while a transfer is still finishing sends the undo when it finishes", async () => {
  const ui = screen();
  await ui.mount();
  ui.release();
  await click("Maple Street North");
  await click("Reassign");
  await click("Jordan Lee");
  await waitFor("Maple Street North moved to Jordan Lee");
  ui.holdAssignment();
  const before = ui.sent.length;
  await click("Undo");
  await waitFor(UNDO_AFTER_FINISH_LABEL);
  assert.equal(ui.sent.slice(before).some((body) => body.action === "begin-assignment"), false);
  assert.equal(buttonNamed("Finishing…").disabled, true);
  ui.settleAssignment();
  await waitFor("Moved back", 20000);
  assertVisibleOutcome("Moved back");
  const undo = ui.sent.slice(before).filter((body) => body.action === "begin-assignment");
  assert.equal(undo.length, 1);
  assert.equal(undo[0].userId, "taylor");
  await ui.unmount();
});

test("rename shows one Still saving banner, and Cancel closes the dialog onto Check", async () => {
  const ui = screen();
  await ui.mount();
  await click("Maple Street North");
  await click("Rename");
  const input = document.querySelector("input");
  assert.ok(input instanceof HTMLInputElement);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "Maple Grove");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Save name");
  await waitFor("Still saving");
  assert.equal(document.querySelectorAll(".rt-still").length, 1);
  assert.ok(document.querySelector("dialog"));
  await click("Cancel");
  await waitFor("Couldn't confirm the rename.");
  assert.equal(document.querySelector("dialog"), null);
  assert.ok(buttonNamed("Check"));
  await ui.unmount();
});
