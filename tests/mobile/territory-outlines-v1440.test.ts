import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resetAttemptMemory, clearAttempt, beginAttempt } from "../../app/mobile/territories/requests/requestSend.ts";
import {
  MAX_OUTLINES,
  OUTLINES_TIMEOUT_MS,
  loadSessionOutlines,
  parseOutlines,
  resetOutlineCache,
} from "../../app/mobile/territories/requests/outlines.ts";
import { serverRequesterApi } from "../../app/mobile/territories/requests/model.ts";
import RequestTerritoryScreen from "../../app/mobile/territories/requests/RequestTerritoryScreen.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
const view = dom.window as unknown as Window & typeof globalThis & Record<string, unknown>;
const target = globalThis as unknown as Record<string, unknown>;
for (const name of ["window", "document", "HTMLElement", "HTMLInputElement", "HTMLButtonElement", "Element", "Node", "Event", "MouseEvent", "MutationObserver", "SVGElement", "getComputedStyle", "sessionStorage", "localStorage"]) {
  target[name] = view[name];
}
Object.defineProperty(globalThis, "navigator", { value: view.navigator, configurable: true });
target.IS_REACT_ACT_ENVIRONMENT = true;
target.self = view;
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

const TOKEN = "raydar-outline-bearer";
const sam = [
  { lat: 43.16, lng: -77.62 },
  { lat: 43.16, lng: -77.61 },
  { lat: 43.15, lng: -77.61 },
  { lat: 43.15, lng: -77.62 },
];
const overSam = [
  { lat: 43.158, lng: -77.618 },
  { lat: 43.158, lng: -77.612 },
  { lat: 43.152, lng: -77.612 },
  { lat: 43.152, lng: -77.618 },
];
const clearArea = [
  { lat: 44.2, lng: -80.2 },
  { lat: 44.2, lng: -80.19 },
  { lat: 44.21, lng: -80.19 },
];
const mineRing = [
  { lat: 42.1, lng: -70.2 },
  { lat: 42.1, lng: -70.19 },
  { lat: 42.11, lng: -70.19 },
  { lat: 42.11, lng: -70.2 },
];

type Mode = "ok" | "404" | "500" | "401" | "403" | "bad" | "timeout" | "network";
const state = {
  mode: "ok" as Mode,
  outlines: [{ id: "sam", userName: "Sam Ortiz", userColor: "#476E88", polygon: sam }] as unknown[],
  requests: [] as unknown[],
  outlineCalls: 0,
  posts: 0,
  logged: "",
};

const realFetch = globalThis.fetch;
const realLog = console.log;
const realInfo = console.info;
const realDebug = console.debug;
const realWarn = console.warn;
const realError = console.error;

function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const note = `${init?.method || "GET"} ${url} ${JSON.stringify(init?.headers || {})}`;
    if (note.includes(TOKEN) || note.includes("Sam Ortiz")) state.logged += "header-seen";
    if (url.includes("/api/territory-outlines")) {
      state.outlineCalls += 1;
      const auth = new Headers(init?.headers).get("authorization");
      assert.equal(auth, `Bearer ${TOKEN}`);
      if (state.mode === "timeout") {
        return await new Promise<Response>((_resolve, reject) => {
          const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (init?.signal?.aborted) fail();
          else init?.signal?.addEventListener("abort", fail, { once: true });
        });
      }
      if (state.mode === "network") throw new TypeError("network down");
      if (state.mode === "bad") return new Response("not-json", { status: 200 });
      if (state.mode !== "ok") return new Response("", { status: Number(state.mode) });
      return new Response(JSON.stringify({ outlines: state.outlines }), { status: 200 });
    }
    if (url.includes("mine=1")) return new Response(JSON.stringify({ requests: state.requests }), { status: 200 });
    if (init?.method === "POST") {
      state.posts += 1;
      return new Response(JSON.stringify({ replayed: false }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  for (const method of ["log", "info", "debug", "warn", "error"] as const) {
    console[method] = (...args: unknown[]) => {
      state.logged += args.map((item) => (typeof item === "string" ? item : "")).join(" ");
    };
  }
}

function quietLogs() {
  assert.equal(state.logged.includes(TOKEN), false);
  assert.equal(state.logged.includes("Sam Ortiz"), false);
}

test.before(() => installFetch());
test.after(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.info = realInfo;
  console.debug = realDebug;
  console.warn = realWarn;
  console.error = realError;
  resetOutlineCache();
  resetAttemptMemory();
});
test.beforeEach(() => {
  resetOutlineCache();
  resetAttemptMemory();
  clearAttempt(localStorage, "rep-1");
  state.mode = "ok";
  state.outlines = [{ id: "sam", userName: "Sam Ortiz", userColor: "#476E88", polygon: sam }];
  state.requests = [];
  state.outlineCalls = 0;
  state.posts = 0;
  state.logged = "";
  sessionStorage.removeItem("rt-outline-ms");
  document.body.replaceChildren();
});

test("parse keeps a sound outline, drops a bad ring, and stops at 500", () => {
  const many = Array.from({ length: MAX_OUTLINES + 5 }, (_, index) => ({
    id: `a-${index}`,
    userName: `Rep ${index}`,
    userColor: "#123456",
    polygon: sam,
  }));
  many.splice(2, 0, { id: "short", userName: "Short", userColor: "#123456", polygon: sam.slice(0, 2) });
  many.splice(3, 0, { id: "nan", userName: "Nan", userColor: "#123456", polygon: [{ lat: Number.NaN, lng: 1 }, { lat: 1, lng: 1 }, { lat: 1, lng: 2 }] } as never);
  const parsed = parseOutlines({ outlines: many });
  assert.equal(parsed.length, MAX_OUTLINES);
  assert.equal(parsed.some((area) => area.id === "short" || area.id === "nan"), false);
  assert.deepEqual(parseOutlines({ outlines: "nope" }), []);
  assert.deepEqual(parseOutlines(null), []);
  assert.equal(OUTLINES_TIMEOUT_MS, 8000);
});

test("a network failure is tried once, and a 401 or 403 is not", async () => {
  state.mode = "network";
  const empty = await loadSessionOutlines("rep-1", async () => TOKEN, 20);
  assert.deepEqual(empty, []);
  assert.equal(state.outlineCalls, 2);
  state.mode = "ok";
  const again = await loadSessionOutlines("rep-1", async () => TOKEN, 20);
  assert.deepEqual(again, []);
  assert.equal(state.outlineCalls, 2);
  resetOutlineCache();
  state.mode = "401";
  assert.deepEqual(await loadSessionOutlines("rep-1", async () => TOKEN, 20), []);
  assert.equal(state.outlineCalls, 3);
  resetOutlineCache();
  state.mode = "403" as Mode;
  assert.deepEqual(await loadSessionOutlines("rep-1", async () => TOKEN, 20), []);
  assert.equal(state.outlineCalls, 4);
  quietLogs();
});

function seed(polygon: typeof clearArea) {
  beginAttempt(localStorage, "rep-1", { name: "North block", note: "", polygon });
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

function mount() {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  const root: Root = createRoot(host);
  const api = serverRequesterApi("rep-1", async () => TOKEN);
  return {
    root,
    async show() {
      await act(async () => {
        root.render(createElement(RequestTerritoryScreen, { api }));
      });
      await settle();
    },
  };
}

async function send() {
  const found = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").includes("Request territory"));
  assert.ok(found instanceof HTMLButtonElement);
  await act(async () => {
    found.click();
  });
  await settle();
}

test("a 200 draws the other area and blocks a request that crosses it", async () => {
  seed(overSam);
  const view = mount();
  await view.show();
  assert.equal(state.outlineCalls, 1);
  assert.match(document.querySelector(".rt-owner-names")?.textContent || "", /Sam Ortiz/);
  await send();
  assert.match(document.body.textContent || "", /overlaps Sam Ortiz/);
  assert.equal(state.posts, 0);
  await act(async () => { view.root.unmount(); });
  const again = mount();
  await again.show();
  assert.equal(state.outlineCalls, 1);
  quietLogs();
  await act(async () => { again.root.unmount(); });
});

test("404, 500, a malformed body and a timeout leave the request flow able to send", async () => {
  sessionStorage.setItem("rt-outline-ms", "30");
  for (const mode of ["404", "500", "bad", "timeout"] as const) {
    resetOutlineCache();
    resetAttemptMemory();
    clearAttempt(localStorage, "rep-1");
    seed(clearArea);
    state.mode = mode;
    state.posts = 0;
    state.outlineCalls = 0;
    const view = mount();
    await view.show();
    assert.equal(document.querySelector(".rt-request-error"), null);
    assert.equal((document.body.textContent || "").includes("could not"), false);
    await send();
    assert.equal(state.posts, 1, mode);
    assert.match(document.body.textContent || "", /Request sent/);
    await act(async () => { view.root.unmount(); });
  }
  quietLogs();
});

test("the caller's own territory is left out of the other-area set", async () => {
  state.outlines = [
    { id: "mine-area", userName: "Casey Ng", userColor: "#587E98", polygon: mineRing },
    { id: "sam", userName: "Sam Ortiz", userColor: "#476E88", polygon: sam },
  ];
  state.requests = [{
    id: "req-1",
    name: "Mine",
    note: "",
    polygon: [],
    status: "approved",
    createdAt: "2026-12-01T00:00:00Z",
    denyReason: "",
    territoryId: "mine-area",
  }];
  seed(mineRing);
  const view = mount();
  await view.show();
  const names = document.querySelector(".rt-owner-names")?.textContent || "";
  assert.match(names, /Sam Ortiz/);
  assert.equal(names.includes("Casey Ng"), false);
  await send();
  assert.equal(state.posts, 1);
  assert.equal((document.body.textContent || "").includes("overlaps"), false);
  await act(async () => { view.root.unmount(); });
  quietLogs();
});
