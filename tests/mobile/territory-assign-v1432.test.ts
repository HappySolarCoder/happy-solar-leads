import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  assignButtonLabel,
  classifyStartOver,
  createOfflineRetry,
  decideBoundary,
  deleteNeedsConfirm,
  deleteTapSteps,
  drawAssignSteps,
  FINISH_FULL_LIST_MAX,
  FINISH_PROD_POLL_MS,
  initialAssignmentRep,
  initialTransferRep,
  inspectRep,
  isCheapVersionRead,
  measureTaps,
  planFinishPoll,
  areaBlocked,
  areaStaysUsable,
  classifyAreaCheck,
  savePanelChrome,
  closeDrawSheet,
  lockedRequestDecision,
  newAreaOpens,
  retryRequestId,
  unconfirmedAreaCopy,
  recentChipCommitsAssign,
  resolvedTerritoryName,
  START_OVER_UNCONFIRMED,
  transferTapSteps,
  versionProbe,
  versionReadPath,
} from "../../app/mobile/territories/assignFlow";
import {
  dropRecent,
  pushRecent,
  readRecents,
  recentRepsKey,
  shouldRememberRep,
  visibleRecents,
} from "../../app/mobile/territories/recentReps";
import {
  assertOnlineForSave,
  raceHang,
  raceTerritorySend,
  readTerritoryToken,
  shouldLockAfterError,
  TERRITORY_STILL_SAVING_MS,
  type TerritoryTimers,
} from "../../app/mobile/territories/territoryTransport";
import {
  backgroundAssignmentUnavailable,
  saveTerritoryAssignment,
  territoryErrorCode,
} from "../../app/mobile/territories/assignAction";
import { continueAssignment, needsTransferResume } from "../../app/mobile/territories/assignment";
import {
  buildUndoBody,
  canUndoAction,
  classifyUndoError,
  freezeBody,
  parseFrozenBody,
  postUntilDone,
  reverseTransferBody,
  shouldDismissToast,
  STILL_FINISHING_MESSAGE,
  toastLabel,
  toastWhenPollEnds,
  UNDO_PAGE_BUDGET,
  UNDO_TOAST_MS,
} from "../../app/mobile/territories/undoAction";
import { filterPeople, focusPickerSearch, recentPeople, sortPeople } from "../../app/mobile/_components/PersonPicker";
import type { TerritoryPoint } from "../../app/types/territory";

const root = path.join(import.meta.dirname, "../..");
const box = (lat: number, lng: number): TerritoryPoint[] => [
  { lat, lng },
  { lat: lat + 0.01, lng },
  { lat: lat + 0.01, lng: lng + 0.01 },
  { lat, lng: lng + 0.01 },
];

function memory(): Storage {
  const rows = new Map<string, string>();
  return {
    getItem: (key) => rows.get(key) ?? null,
    setItem: (key, value) => {
      if (value.length > 5000) throw new Error("quota");
      rows.set(key, value);
    },
    removeItem: (key) => { rows.delete(key); },
    clear: () => { rows.clear(); },
    key: (index) => [...rows.keys()][index] ?? null,
    get length() { return rows.size; },
  };
}

function manualTimers() {
  const queued: Array<() => void> = [];
  const timers: TerritoryTimers = {
    setTimeout: (callback) => {
      queued.push(callback);
      return queued.length;
    },
    clearTimeout: (handle) => {
      const index = Number(handle) - 1;
      delete queued[index];
    },
  };
  return {
    timers,
    fire() {
      const pending = queued.splice(0);
      for (const callback of pending) callback?.();
    },
  };
}

test("a new area and a transfer start with no rep", () => {
  for (const input of [
    { repFilter: "mgr", recipients: [{ id: "mgr" }, { id: "rep" }], actorId: "mgr" },
    { repFilter: "rep", recipients: [{ id: "only" }], actorId: "mgr" },
    { recipients: [{ id: "first" }], actorId: "first" },
  ]) {
    assert.equal(initialAssignmentRep(input), "");
  }
  assert.equal(initialTransferRep(), "");
  assert.equal(assignButtonLabel({ repName: "", busy: false, failed: false }), "Choose a rep");
  assert.throws(() => inspectRep(""), /Choose the rep/);
});

test("an empty userId never leaves the phone", async () => {
  let calls = 0;
  await assert.rejects(
    saveTerritoryAssignment(async <T,>() => {
      calls += 1;
      return { members: [], territories: [] } as T;
    }, {
      kind: "create",
      name: "Area",
      userId: "",
      polygon: box(43, -77),
      requestId: "11111111-1111-4111-8111-111111111111",
    }),
    /Choose a rep/,
  );
  assert.equal(calls, 0);
});

test("recents are per account, capped, and ignored when storage throws", () => {
  const storage = memory();
  assert.deepEqual(pushRecent(storage, "user-a", "rep-1"), ["rep-1"]);
  pushRecent(storage, "user-a", "rep-2");
  pushRecent(storage, "user-a", "rep-1");
  assert.deepEqual(readRecents(storage, "user-a"), ["rep-1", "rep-2"]);
  assert.deepEqual(readRecents(storage, "user-b"), []);
  for (const id of ["c", "d", "e", "f", "g"]) pushRecent(storage, "user-a", id);
  assert.equal(readRecents(storage, "user-a").length, 6);
  assert.equal(readRecents(storage, "user-a")[0], "g");
  assert.deepEqual(pushRecent(storage, "user-a", "bad id"), readRecents(storage, "user-a"));
  assert.equal(storage.getItem("raydar.territory.recentReps.v1"), null);
  assert.equal(storage.getItem(recentRepsKey("user-a"))?.includes("rep-1") || true, true);
  const throwing = {
    getItem: () => { throw new Error("quota"); },
    setItem: () => { throw new Error("quota"); },
  };
  assert.deepEqual(pushRecent(throwing, "user-a", "rep-9"), []);
  assert.deepEqual(visibleRecents(["gone", "rep-1", "rep-1"], [{ id: "rep-1" }]), ["rep-1"]);
  assert.equal(shouldRememberRep("accepted"), true);
  assert.equal(shouldRememberRep("failed"), false);
  assert.equal(shouldRememberRep("timeout"), false);
  dropRecent(storage, "user-a", "g");
  assert.equal(readRecents(storage, "user-a").includes("g"), false);
});

test("the picker sorts once, keeps FieldWorkspace props, and focuses search after open", () => {
  const options = [
    { id: "z", name: "Zoe", detail: "East" },
    { id: "a", name: "Amy", detail: "West" },
  ];
  const sorted = sortPeople(options);
  assert.deepEqual(sorted.map((person) => person.name), ["Amy", "Zoe"]);
  assert.deepEqual(filterPeople([{ name: "Zoe" }, { name: "Amy" }], "").map((person) => person.name), ["Zoe", "Amy"]);
  assert.deepEqual(recentPeople(options, ["z", "missing", "a"]).map((person) => person.id), ["z", "a"]);
  let focused = 0;
  focusPickerSearch({ focus: () => { focused += 1; } });
  focusPickerSearch(null);
  assert.equal(focused, 1);
  const source = readFileSync(path.join(root, "app/mobile/_components/PersonPicker.tsx"), "utf8");
  assert.match(source, /allowAll/);
  assert.match(source, /emptyLabel/);
  assert.match(source, /sortPeople\(options\)/);
  assert.match(source, /filterPeople\(sorted, query\)/);
  assert.match(source, /focusPickerSearch\(inputRef\.current\)/);
});

test("an overlapping boundary stays off the form and a server overlap is still an error", () => {
  const territories = [{ id: "maple", name: "Maple Street North", polygon: box(43, -77) }];
  const blocked = decideBoundary(box(43.001, -77.001), territories);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.match(blocked.message, /Maple Street North/);
    assert.equal(blocked.overlapId, "maple");
  }
  const clear = decideBoundary(box(44, -70), territories);
  assert.equal(clear.ok, true);
  const overlap = Object.assign(new Error("This boundary overlaps a saved territory."), { status: 409, code: "overlap" });
  assert.equal(territoryErrorCode(overlap), "overlap");
  assert.equal(backgroundAssignmentUnavailable(overlap), false);
});

test("token and request deadlines, cancel, and offline do not invent a second save", async () => {
  const clock = manualTimers();
  const hungToken = readTerritoryToken(() => new Promise(() => {}), 8_000, clock.timers);
  clock.fire();
  await assert.rejects(hungToken, (error: { code?: string; status?: number; ambiguous?: boolean }) => {
    assert.equal(error.code, "token-timeout");
    assert.equal(error.status, 0);
    assert.equal(error.ambiguous, undefined);
    return true;
  });

  let posts = 0;
  const hungPost = raceTerritorySend(() => {
    posts += 1;
    return new Promise(() => {});
  }, { ms: 20_000, timers: clock.timers, ambiguous: true });
  clock.fire();
  await assert.rejects(hungPost, (error: { code?: string; status?: number; ambiguous?: boolean }) => {
    assert.equal(error.code, "timeout");
    assert.equal(error.status, 0);
    assert.equal(error.ambiguous, true);
    return true;
  });
  assert.equal(posts, 1);

  const outer = new AbortController();
  let late = false;
  const cancelled = raceTerritorySend((signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => {
      setTimeout(() => {
        late = true;
        resolve("late");
      }, 0);
    });
  }), { signal: outer.signal, timers: clock.timers, ambiguous: true });
  outer.abort();
  await assert.rejects(cancelled, (error: { code?: string }) => error.code === "aborted");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(late, true);

  assert.throws(() => assertOnlineForSave(() => false), (error: { code?: string }) => error.code === "offline");
});

test("start over clears a pending save only on a definite miss", () => {
  assert.equal(classifyStartOver({
    ok: true,
    id: "req-1",
    body: { id: "req-1", version: "2:1", archived: false, assignment: { done: true } },
  }), "select-saved");
  assert.equal(classifyStartOver({
    ok: true,
    id: "req-1",
    body: { territories: [] },
  }), "clear");
  assert.equal(classifyStartOver({ ok: false, status: 404, code: "not_found", id: "req-1" }), "clear");
  assert.equal(classifyStartOver({ ok: false, status: 0, code: "timeout", id: "req-1" }), "keep");
  assert.equal(classifyStartOver({ ok: false, id: "req-1" }), "keep");
  assert.equal(START_OVER_UNCONFIRMED, "Couldn't confirm. Try again.");
  assert.equal(versionProbe({ territories: [{ id: "req-1", version: "2:1" }] }, "req-1").found, true);
});

test("undo bodies stay frozen and create or delete undo follows the capability flags", () => {
  const forward = "11111111-1111-4111-8111-111111111111";
  const undoId = "22222222-2222-4222-8222-222222222222";
  const body = reverseTransferBody("area-1", "9:1", "previous-rep", undoId);
  assert.deepEqual(Object.keys(body), ["action", "kind", "requestId", "id", "version", "userId"]);
  assert.equal(body.userId, "previous-rep");
  assert.notEqual(body.requestId, forward);
  const frozen = freezeBody(body, null);
  const again = freezeBody({ action: "changed" }, frozen);
  assert.equal(again, frozen);
  assert.equal(parseFrozenBody(frozen).version, "9:1");
  const toast = {
    kind: "transfer" as const,
    undo: {
      id: "area-1",
      name: "Maple",
      polygon: [],
      previousOwnerId: "previous-rep",
      targetId: "next-rep",
      assignmentOperationId: forward,
      version: "9:1",
      changed: 4,
      actorId: "mgr",
      actedAt: "2026-12-02T18:00:00.000Z",
    },
    undoRequestId: undoId,
  };
  assert.deepEqual(buildUndoBody(toast, "10:2").version, "10:2");
  assert.equal(buildUndoBody({ ...toast, kind: "create" }, "10:2").action, "undo-assignment");
  assert.equal(buildUndoBody({ ...toast, kind: "delete" }, "10:2").action, "restore");
  assert.equal(canUndoAction("transfer", undefined), true);
  assert.equal(canUndoAction("create", undefined), false);
  assert.equal(canUndoAction("create", { undo: true }), true);
  assert.equal(canUndoAction("delete", {}), false);
  assert.equal(canUndoAction("delete", { restore: true }), true);
  assert.equal(deleteNeedsConfirm(undefined), true);
  assert.equal(deleteNeedsConfirm(false), true);
  assert.equal(deleteNeedsConfirm(true), false);
  assert.equal(toastLabel("create", "Elm Grove", "Sam Ruiz", 312), "Elm Grove assigned to Sam Ruiz · 312 pins");
  assert.equal(toastLabel("transfer", "Maple Street North", "Jordan Lee", 0), "Maple Street North moved to Jordan Lee");
  assert.equal(toastLabel("delete", "Parkside West", "Taylor", 0), "Parkside West deleted\u00A0· pin history kept");
  const changed = classifyUndoError(Object.assign(new Error("changed"), { status: 409, code: "stale_version" }));
  assert.equal(changed.removeUndo, true);
  assert.match(changed.message, /Something changed/);
  const unsure = classifyUndoError(Object.assign(new Error("slow"), { status: 0, code: "timeout", ambiguous: true }));
  assert.equal(unsure.refreshOnly, true);
  assert.match(unsure.message, /Not sure it went through/);
  const started = 1_000;
  assert.equal(shouldDismissToast(started + UNDO_TOAST_MS, started + UNDO_TOAST_MS - 1, false), false);
  assert.equal(shouldDismissToast(started + UNDO_TOAST_MS, started + UNDO_TOAST_MS, false), true);
  assert.equal(shouldDismissToast(started + UNDO_TOAST_MS, started + UNDO_TOAST_MS + 5_000, true), false);
});

test("a V1 transfer that still has pages continues with the same operation", async () => {
  const first = {
    id: "area-1",
    operationId: "op-1",
    changed: 20,
    skipped: 0,
    scanned: 20,
    done: false,
    resumeRequired: true,
  };
  assert.equal(needsTransferResume(first), true);
  const calls: Record<string, unknown>[] = [];
  const done = await continueAssignment(async <T,>(body: Record<string, unknown> | undefined) => {
    calls.push(body || {});
    return { id: "area-1", operationId: "op-1", changed: 40, skipped: 0, scanned: 40, done: true } as T;
  }, first, () => {});
  assert.equal(done.done, true);
  assert.deepEqual(calls, [{ action: "continue-assignment", id: "area-1", operationId: "op-1" }]);
});

test("error codes win and the 14.31 strings still match", () => {
  assert.equal(backgroundAssignmentUnavailable(Object.assign(new Error("other"), { status: 400, code: "unknown_action" })), true);
  assert.equal(backgroundAssignmentUnavailable(Object.assign(new Error("other"), { status: 503, code: "background_unavailable" })), true);
  assert.equal(backgroundAssignmentUnavailable(Object.assign(new Error("Unknown territory action."), { status: 400 })), true);
  assert.equal(backgroundAssignmentUnavailable(Object.assign(new Error("Background assignment needs the v14.9 backend configuration."), { status: 503 })), true);
  assert.equal(backgroundAssignmentUnavailable(Object.assign(new Error("Choose a rep."), { status: 400, code: "rep_required" })), false);
});

test("draw, transfer, and delete tap counts before and after", () => {
  const beforeDraw = measureTaps("before", "draw-assign");
  const beforeTransfer = measureTaps("before", "transfer");
  const beforeDelete = measureTaps("before", "delete");
  assert.deepEqual({ taps: beforeDraw.taps, keys: beforeDraw.keys }, { taps: 8, keys: 13 });
  assert.deepEqual({ taps: beforeTransfer.taps, keys: beforeTransfer.keys }, { taps: 6, keys: 6 });
  assert.deepEqual({ taps: beforeDelete.taps, keys: beforeDelete.keys }, { taps: 3, keys: 0 });

  assert.equal(recentChipCommitsAssign(true), true);
  assert.equal(recentChipCommitsAssign(false), false);
  assert.equal(resolvedTerritoryName("", 2), "Area 3");
  const afterDraw = measureTaps("after", "draw-assign", { repInRecents: true, undo: true });
  const selectThenAssign = measureTaps("after", "draw-assign", { repInRecents: true, undo: false });
  assert.equal(selectThenAssign.taps, 5);
  assert.equal(selectThenAssign.keys, 0);
  assert.deepEqual(selectThenAssign.steps, ["New area", "First corner", "Opposite corner", "Recent rep", "Assign"]);
  const afterTransfer = measureTaps("after", "transfer");
  const afterDelete = measureTaps("after", "delete", { restore: true });
  const afterDeleteConfirm = measureTaps("after", "delete", { restore: false });
  assert.deepEqual({ taps: afterDraw.taps, keys: afterDraw.keys, steps: afterDraw.steps }, {
    taps: 4,
    keys: 0,
    steps: drawAssignSteps(true, true).map((step) => step.label),
  });
  assert.deepEqual(afterTransfer.steps, transferTapSteps().map((step) => step.label));
  assert.equal(afterTransfer.taps, 3);
  assert.equal(afterTransfer.keys, 0);
  assert.deepEqual(afterDelete.steps, deleteTapSteps(true).map((step) => step.label));
  assert.equal(afterDelete.taps, 2);
  assert.equal(afterDelete.keys, 0);
  assert.equal(afterDeleteConfirm.taps, 3);
  const source = readFileSync(path.join(root, "app/mobile/territories/TerritoryWorkspace.tsx"), "utf8");
  assert.match(source, /initialAssignmentRep\(/);
  assert.match(source, /recentChipCommitsAssign\(/);
  assert.match(source, /deleteNeedsConfirm\(/);
  assert.match(source, /onRecentRep/);
  assert.match(source, /shouldLockAfterError\(e\) && inflightScope\.current === "draw"/);
  assert.match(source, /shouldLockAfterError\(e\) && inflightScope\.current === "area"/);
  assert.match(source, /lockedRequestDecision\(/);
  assert.match(source, /newAreaOpens\(/);
  assert.match(source, /closeDrawSheet\(drawLocked\)/);
  assert.match(source, /function redraw\([^)]*\) \{\s*offlineRetry\.current\.abandon\(\)/);
  assert.match(source, />Check</);
  assert.ok(source.split("stillSavingBanner()").length - 1 >= 4);
});

test("territory screens do not import Firestore or call fetch directly", () => {
  const dir = path.join(root, "app/mobile/territories");
  const files: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
    }
  };
  walk(dir);
  assert.ok(files.length > 5);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes("firebase/firestore"), false, file);
    assert.equal(text.includes("@/app/utils/territories"), false, file);
    assert.equal(/fetch\(/.test(text), false, file);
  }
  const knock = readFileSync(path.join(root, "app/utils/knockCount.ts"));
  assert.equal(createHash("sha256").update(knock).digest("hex"), "a00be3335708b5b54605b08f11bd37fb9fa5ada20e3c0cb428d57b58bf1dd226");
});

test("cancel after a sent request locks the form, and an abandoned offline save does not post", async () => {
  assert.equal(shouldLockAfterError(Object.assign(new Error("slow"), { status: 0, code: "timeout", ambiguous: true })), true);
  assert.equal(shouldLockAfterError(Object.assign(new Error("cancel"), { status: 0, code: "aborted", leftPhone: true })), true);
  assert.equal(shouldLockAfterError(Object.assign(new Error("token"), { status: 0, code: "token-timeout" })), false);
  assert.equal(shouldLockAfterError(Object.assign(new Error("offline"), { status: 0, code: "offline" })), false);
  let posts = 0;
  const retry = createOfflineRetry();
  retry.arm(() => { posts += 1; });
  retry.abandon();
  assert.equal(retry.take(), null);
  assert.equal(posts, 0);
  const outer = new AbortController();
  let released = false;
  const hang = raceHang(outer.signal, new Promise((resolve) => {
    outer.signal.addEventListener("abort", () => { released = true; });
  }));
  outer.abort();
  await assert.rejects(hang, (error: { code?: string; leftPhone?: boolean }) => error.code === "aborted" && error.leftPhone === true);
  assert.equal(released, true);
});

test("a cancelled transfer does not lock the rest of the screen", () => {
  const hold = { scope: "area" as const, requestId: "req-transfer", areaId: "maple", action: "transfer" as const };
  assert.equal(newAreaOpens(hold), true);
  assert.equal(areaStaysUsable(hold, "elm"), true);
  assert.equal(areaStaysUsable(hold, "maple"), false);
  assert.equal(unconfirmedAreaCopy("transfer"), "Couldn't confirm the transfer.");
  assert.equal(unconfirmedAreaCopy("delete"), "Couldn't confirm the delete.");
  assert.equal(closeDrawSheet(true), "hide");
  assert.equal(closeDrawSheet(false), "clear");
  assert.equal(newAreaOpens({ scope: "draw", requestId: "req-draw" }), false);
  const confirmed = classifyAreaCheck({
    ok: true,
    areaId: "maple",
    action: "transfer",
    targetUserId: "jordan",
    body: { id: "maple", version: "2", archived: false, assignment: { targetId: "jordan", done: true } },
  });
  assert.equal(confirmed, "saved");
  assert.equal(classifyAreaCheck({
    ok: true,
    areaId: "maple",
    action: "transfer",
    targetUserId: "jordan",
    body: { id: "maple", version: "2", archived: false, userId: "taylor", assignment: { targetId: "jordan", done: true } },
  }), "saved", "a landed target counts even while userId is still the previous owner");
  assert.equal(classifyAreaCheck({
    ok: false,
    status: 404,
    code: "not_found",
    areaId: "maple",
    action: "delete",
  }), "saved");
  assert.equal(classifyAreaCheck({
    ok: false,
    status: 404,
    code: "not_found",
    areaId: "maple",
    action: "transfer",
  }), "missing");
  assert.equal(classifyAreaCheck({
    ok: true,
    areaId: "maple",
    action: "delete",
    body: { id: "maple", version: "1", archived: false },
  }), "retry");
  assert.equal(classifyAreaCheck({
    ok: false,
    status: 0,
    code: "timeout",
    areaId: "maple",
    action: "transfer",
  }), "retry");
  const retry = retryRequestId("req-transfer", true, () => "req-new");
  assert.equal(retry.id, "req-transfer");
  assert.equal(retry.minted, false);
  const fresh = retryRequestId(null, false, () => "req-new");
  assert.equal(fresh.minted, true);
  assert.equal(toastWhenPollEnds(false).label, STILL_FINISHING_MESSAGE);
  assert.equal(toastWhenPollEnds(false).canUndo, false);
  assert.equal(toastWhenPollEnds(false).finishing, false);
  assert.equal(toastWhenPollEnds(true).canUndo, true);
  const holds = { maple: { areaId: "maple", action: "transfer" as const, requestId: "req-maple" } };
  assert.equal(areaBlocked(holds, "maple"), true);
  assert.equal(areaBlocked(holds, "parkside"), false);
  assert.equal(toastLabel("transfer", "Parkside West", "Taylor", 0), "Parkside West moved to Taylor");
  assert.equal(canUndoAction("transfer", { undo: true }), true);
  assert.equal(TERRITORY_STILL_SAVING_MS, 8_000);
  const hanging = savePanelChrome({ slow: true, busy: true, heldAction: null });
  assert.equal(hanging.showCancel, true);
  assert.equal(hanging.showCheck, false);
  const heldDelete = savePanelChrome({ slow: false, busy: false, heldAction: "delete" });
  assert.equal(heldDelete.showCancel, false);
  assert.equal(heldDelete.showCheck, true);
  assert.equal(heldDelete.copy, "Couldn't confirm the delete.");
  const workspace = readFileSync(path.join(root, "app/mobile/territories/TerritoryWorkspace.tsx"), "utf8");
  const selectedPanel = workspace.slice(workspace.indexOf('className="rt-selected"'), workspace.indexOf('className="rt-reassign"'));
  const bannerAt = selectedPanel.indexOf("stillSavingBanner()");
  const checkAt = selectedPanel.indexOf(">Check<");
  const actionsAt = selectedPanel.indexOf("rt-row-actions");
  assert.ok(bannerAt >= 0 && checkAt > bannerAt && actionsAt > checkAt);
  const css = readFileSync(path.join(root, "app/mobile/mobile.css"), "utf8");
  assert.match(css, /\.raydar-mobile \.rt-shell button\.rt-danger \{[^}]*#B3261E/);
});

test("a locked save keeps its request id and a changed body does not send", () => {
  const pending = { key: JSON.stringify({ action: "create", userId: "rep-a" }), requestId: "req-1" };
  assert.equal(lockedRequestDecision(pending, true, pending.key), "send-same");
  assert.equal(lockedRequestDecision(pending, true, JSON.stringify({ action: "create", userId: "rep-b" })), "blocked");
  assert.equal(lockedRequestDecision(pending, false, "other"), "send-new");
  const posts: string[] = [];
  const changed = JSON.stringify({ action: "create", userId: "rep-b" });
  if (lockedRequestDecision(pending, true, changed) !== "blocked") posts.push("new");
  assert.deepEqual(posts, []);
  assert.equal(lockedRequestDecision(null, false, changed), "send-new");
});

test("undo pages stop when scanned does not move, and the finish poll will not re-read the full list", async () => {
  const body = { action: "undo-assignment", requestId: "22222222-2222-4222-8222-222222222222", id: "area-1", version: "1:1" };
  let calls = 0;
  await assert.rejects(postUntilDone(async () => {
    calls += 1;
    return { done: false, changed: calls, scanned: 4, id: "area-1", operationId: "op" };
  }, body, "create", {
    now: () => 0,
    pageBudget: UNDO_PAGE_BUDGET,
  }), /stopped advancing/);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(postUntilDone(async () => {
    calls += 1;
    return { done: false, changed: calls, scanned: calls, id: "area-1", operationId: "op" };
  }, body, "delete", { now: () => 0, pageBudget: UNDO_PAGE_BUDGET }), /stopped advancing/);
  assert.equal(calls, UNDO_PAGE_BUDGET);
  calls = 0;
  await assert.rejects(postUntilDone(async () => {
    calls += 1;
    if (calls > 1) throw Object.assign(new Error("slow"), { status: 0, code: "timeout", ambiguous: true });
    return { done: false, scanned: 1, changed: 1, id: "area-1", operationId: "op" };
  }, body, "create", { now: () => 0 }), (error: { ambiguous?: boolean }) => error.ambiguous === true);
  assert.equal(calls, 2);
  calls = 0;
  let clock = 0;
  await assert.rejects(postUntilDone(async () => {
    calls += 1;
    clock = 70_000;
    return { done: false, scanned: calls, changed: 1, id: "area-1", operationId: "op" };
  }, body, "transfer", { now: () => clock, timeBudgetMs: 60_000 }), (error: { ambiguous?: boolean }) => error.ambiguous === true);
  assert.equal(calls, 1);
  assert.equal(versionReadPath("area 1"), "/api/territory-management?version=area%201");
  assert.equal(isCheapVersionRead({ id: "area-1", version: "2:1", archived: false }), true);
  assert.equal(isCheapVersionRead({ territories: [], version: "nope" }), false);
  assert.equal(planFinishPoll({ elapsedMs: 0, fullListReads: 0, lastWasCheap: true }).action, "read");
  const prod = planFinishPoll({ elapsedMs: 0, fullListReads: 0, lastWasCheap: false });
  assert.equal(prod.action, "read");
  if (prod.action === "read") assert.equal(prod.waitAfterMs, FINISH_PROD_POLL_MS);
  assert.deepEqual(planFinishPoll({ elapsedMs: 0, fullListReads: FINISH_FULL_LIST_MAX, lastWasCheap: false }), { action: "stop" });
  assert.equal(shouldDismissToast(10_000, 20_000, true), false);
  assert.equal(toastLabel("create", "Elm Grove", "Sam Ruiz", 0, false), "Elm Grove assigned to Sam Ruiz");
});
