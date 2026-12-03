import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSendIntents, newSendKey, SEND_INTENT_HEADER } from "../../app/utils/schedulingSendIntent";
import { sendSchedulingNotification, type SchedulingPayload } from "../../app/utils/schedulingNotification";

const payload = (over: Partial<SchedulingPayload> = {}): SchedulingPayload => ({
  kind: "scheduling", name: "Ada", address: "1 Main", city: "Buffalo", state: "NY", zip: "14201", phone: "555-0100", ...over,
});

/** Same contract as the server's claim doc: one Discord post per key; a replay of a delivered key answers 200 without posting. */
function fakeServer(opts: { dropFirstResponse?: boolean } = {}) {
  const claims = new Map<string, "sent">();
  const log = { discordPosts: 0, keys: [] as string[], requests: 0 };
  let dropped = false;
  const post = async (_path: string, init: RequestInit): Promise<Response> => {
    log.requests++;
    const key = (init.headers as Record<string, string>)[SEND_INTENT_HEADER];
    log.keys.push(key);
    if (key && claims.get(key) === "sent") return new Response(JSON.stringify({ success: true, duplicate: true }), { status: 200 });
    log.discordPosts++;
    if (key) claims.set(key, "sent");
    if (opts.dropFirstResponse && !dropped) {
      dropped = true;
      // The post went through but the phone never hears back.
      await new Promise((_r, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
    }
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };
  return { post, log };
}
const deps = (post: (p: string, i: RequestInit) => Promise<Response>, idempotencyKey: string, timeoutMs = 30) => ({
  post, idempotencyKey, timeoutMs, getToken: async () => "tok",
});

test("keys are UUIDs and unique", () => {
  const a = newSendKey(), b = newSendKey();
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a, b);
});

test("a timeout followed by a retry with the same key produces ONE Discord post", async () => {
  const server = fakeServer({ dropFirstResponse: true });
  const intents = createSendIntents();
  const p = payload();
  const first = await sendSchedulingNotification(p, deps(server.post, intents.begin(p)));
  assert.equal(first.status, "ambiguous", "timeout is ambiguous");
  const second = await sendSchedulingNotification(p, deps(server.post, intents.begin(p)));
  assert.equal(second.status, "sent");
  assert.equal(server.log.discordPosts, 1, "one post for one send intent");
  assert.equal(server.log.requests, 2);
  assert.equal(server.log.keys[0], server.log.keys[1], "the retry reused the key");
});

test("a network failure then a retry reuses the key; a double tap sends the same key twice and posts once", async () => {
  const server = fakeServer();
  const intents = createSendIntents();
  const p = payload();
  let n = 0;
  const flaky = async (path: string, init: RequestInit) => { if (n++ === 0) throw new Error("network"); return server.post(path, init); };
  assert.equal((await sendSchedulingNotification(p, deps(flaky, intents.begin(p)))).status, "ambiguous");
  assert.equal((await sendSchedulingNotification(p, deps(server.post, intents.begin(p)))).status, "sent");
  assert.equal(server.log.discordPosts, 1);
  // double tap on a fresh intent
  const q = payload({ name: "Grace" }), key = intents.begin(q);
  await Promise.all([sendSchedulingNotification(q, deps(server.post, key)), sendSchedulingNotification(q, deps(server.post, intents.begin(q)))]);
  assert.equal(server.log.discordPosts, 2, "the Grace send posted once (plus the earlier Ada post)");
});

test("a genuine second send after an edit, or after a completed send, gets a new key and posts again", async () => {
  const server = fakeServer();
  const intents = createSendIntents();
  const p = payload();
  const k1 = intents.begin(p);
  assert.equal(intents.begin(p), k1, "same content, unfinished: same key");
  assert.equal((await sendSchedulingNotification(p, deps(server.post, k1))).status, "sent");
  intents.complete();
  const k2 = intents.begin(p);
  assert.notEqual(k2, k1, "new send after completion");
  const edited = payload({ phone: "555-0199" });
  const k3 = intents.begin(edited);
  assert.notEqual(k3, k2, "edit makes a new intent");
  assert.equal((await sendSchedulingNotification(edited, deps(server.post, k3))).status, "sent");
  assert.equal(server.log.discordPosts, 2);
});

test("the key is sent on every attempt, including the token-refresh retry after a 401", async () => {
  const seen: Array<string | undefined> = [];
  let n = 0;
  const post = async (_p: string, init: RequestInit) => {
    seen.push((init.headers as Record<string, string>)[SEND_INTENT_HEADER]);
    return new Response("{}", { status: n++ === 0 ? 401 : 200 });
  };
  const out = await sendSchedulingNotification(payload(), { post, getToken: async () => "t", idempotencyKey: "k-1" });
  assert.equal(out.status, "sent");
  assert.deepEqual(seen, ["k-1", "k-1"]);
  const none: Array<string | undefined> = [];
  await sendSchedulingNotification(payload(), { post: async (_p, i) => { none.push((i.headers as Record<string, string>)[SEND_INTENT_HEADER]); return new Response("{}", { status: 200 }); }, getToken: async () => "t" });
  assert.deepEqual(none, [undefined], "no key, no header (older callers are unchanged)");
});

test("the sheet mints the key at tap time, before the first await, and reuses it until the send completes", () => {
  const src = readFileSync(new URL("../../app/components/LeadEditorModal.tsx", import.meta.url), "utf8");
  const start = src.indexOf("const handleSendInfo = async () => {");
  const body = src.slice(start).replace(/\/\/.*$/gm, "");
  const mint = body.indexOf("sendIntents.current.begin(");
  const firstAwait = body.indexOf("await ");
  assert.ok(mint > 0 && firstAwait > 0 && mint < firstAwait, "begin() runs before any await (GPS, user lookup, save, token)");
  assert.match(body, /idempotencyKey,\n\s+getToken/);
  assert.match(body, /outcome\.status === 'sent'\) \{\n\s+delivered = true;\n\s+sendIntents\.current\.complete\(\)/);
});

test("intents survive closing and reopening the sheet for the same pin", async () => {
  const { sendIntentsFor } = await import("../../app/utils/schedulingSendIntent");
  const p = payload();
  const k = sendIntentsFor("u1", "lead-x").begin(p);
  assert.equal(sendIntentsFor("u1", "lead-x").begin(p), k);
  assert.notEqual(sendIntentsFor("u1", "lead-y").begin(p), k);
  assert.notEqual(sendIntentsFor("u2", "lead-x").begin(p), k, "a different account does not share the key");
});

test("a restart after an ambiguous send reuses the persisted key for that account and lead", async () => {
  const { createSendIntents, resetSendIntents, sendIntentsFor, SEND_INTENT_TTL_MS } = await import("../../app/utils/schedulingSendIntent");
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
  const p = payload();
  let n = 0;
  const mint = () => `key-${++n}`;
  const clock = { now: Date.now() };
  const first = createSendIntents(mint, { store, uid: "u1", leadId: "lead-x", now: () => clock.now });
  const k = first.begin(p);
  assert.equal(k, "key-1");
  // App kill: memory is gone, storage is not. sendIntentsFor hydrates from the same store.
  resetSendIntents();
  const afterRestart = sendIntentsFor("u1", "lead-x", store);
  assert.equal(afterRestart.begin(p), "key-1", "the restart reused the stored key");
  assert.equal(n, 1, "no new key was minted");
  // A confirmed send drops the stored key, so the next send is new.
  afterRestart.complete();
  resetSendIntents();
  const next = createSendIntents(mint, { store, uid: "u1", leadId: "lead-x", now: () => clock.now });
  assert.equal(next.begin(p), "key-2");
  // Past the 1 h claim TTL, a restart mints a new key.
  const stale = createSendIntents(mint, { store, uid: "u1", leadId: "lead-y", now: () => clock.now });
  assert.equal(stale.begin(p), "key-3");
  clock.now += SEND_INTENT_TTL_MS;
  const expired = createSendIntents(mint, { store, uid: "u1", leadId: "lead-y", now: () => clock.now });
  assert.equal(expired.begin(p), "key-4");
});
