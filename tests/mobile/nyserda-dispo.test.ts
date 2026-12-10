import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Timestamp } from "firebase/firestore";
import LeadDetail from "../../app/components/LeadDetail";
import { knockPatch } from "../../app/field/knockPatch";
import { firestoreValue, mergeReportingPatch, reportingPatch } from "../../app/field/directWrites";
import type { PendingMutation } from "../../app/field/types";
import { groupHouseLeads } from "../../app/homeowners/houseIdentity";
import { matchesMapFilters } from "../../app/mobile/_lib/mapFilters";
import { summarizeActivity } from "../../app/mobile/_lib/metrics";
import {
  NYSERDA_DISPOSITION,
  NYSERDA_DISPOSITION_ID,
  NYSERDA_DISPOSITION_LABEL,
  NYSERDA_PIN_COLOR,
  withNyserdaDisposition,
} from "../../app/mobile/_lib/nyserdaDisposition";
import type { Lead, User, UserRole } from "../../app/types";
import {
  DEFAULT_DISPOSITIONS,
  KNOCK_STATUS_IDS,
} from "../../app/types/disposition";
import { fieldPinArtwork, fieldPinStyle } from "../../app/utils/fieldPin";
import { isCountedKnock } from "../../app/utils/knockCount";

const KNOCK_COUNT_SHA = "a00be3335708b5b54605b08f11bd37fb9fa5ada20e3c0cb428d57b58bf1dd226";
const user = { id: "firebase-rep-uid", name: "Preview Rep", role: "setter" } as User;
const at = new Date("2026-12-10T15:04:00.000Z");
const from = new Date("2026-12-01T00:00:00.000Z");
const until = new Date("2027-01-01T00:00:00.000Z");
const nativeDispositions = withNyserdaDisposition(DEFAULT_DISPOSITIONS);

const SIBLINGS: Array<[string, string, string, boolean]> = [
  ["unclaimed", "Available", "#22c55e", false],
  ["claimed", "My Targets", "#f59e0b", false],
  ["not-home", "Not Home", "#6b7280", true],
  ["interested", "Interested", "#3b82f6", true],
  ["not-interested", "Not Interested", "#ef4444", true],
  ["appointment", "Appointment Set", "#8b5cf6", true],
  ["sale", "Sale!", "#10b981", true],
  ["go-back", "Go Back", "#f59e0b", true],
  ["house-for-sale", "House for Sale", "#0ea5e9", true],
  ["empower-bump", "Empower Bump", "#14b8a6", true],
];

function person(role: UserRole): User {
  return {
    id: "preview-rep",
    name: "Preview Rep",
    email: "preview@example.test",
    color: "#476E88",
    role,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function door(patch: Partial<Lead> = {}): Lead {
  return {
    id: "fixture-door",
    name: "Sample Homeowner",
    address: "18 Fixture Lane",
    city: "Rochester",
    state: "NY",
    zip: "14618",
    status: "not-home",
    lat: 43.16,
    lng: -77.61,
    createdAt: new Date("2026-12-10T15:00:00.000Z"),
    claimedBy: "preview-rep",
    dispositionHistory: [],
    ...patch,
  };
}

function mutation(patch: Partial<Lead>): PendingMutation {
  return {
    id: "local-nyserda",
    userId: user.id,
    userName: user.name,
    leadId: "fixture-door",
    kind: "knock",
    createdAt: at.toISOString(),
    baseStatus: "not-home",
    status: patch.status,
    disposition: patch.dispositionHistory?.[0]?.disposition,
    direct: { patch },
  };
}

function visited(status: string, label: string, id = status): Lead {
  return door({
    id,
    status,
    claimedBy: "rep",
    dispositionedAt: at,
    dispositionHistory: [{
      disposition: label,
      timestamp: at,
      userId: "rep",
      userName: "Rep",
    }],
  });
}

test("the id and label live in one constant and are not copied onto the shared server list", () => {
  assert.equal(NYSERDA_DISPOSITION_ID, "not-solar-used-nyserda");
  assert.equal(NYSERDA_DISPOSITION_LABEL, "Not solar / used NYSERDA");
  assert.equal(NYSERDA_DISPOSITION.id, NYSERDA_DISPOSITION_ID);
  assert.equal(NYSERDA_DISPOSITION.name, NYSERDA_DISPOSITION_LABEL);
  assert.equal(NYSERDA_DISPOSITION.countsAsDoorKnock, true);
  assert.equal(NYSERDA_DISPOSITION.color, NYSERDA_PIN_COLOR);
  assert.equal(DEFAULT_DISPOSITIONS.some((row) => row.id === NYSERDA_DISPOSITION_ID), false);
  assert.equal((KNOCK_STATUS_IDS as readonly string[]).includes(NYSERDA_DISPOSITION_ID), false);
  assert.deepEqual(
    DEFAULT_DISPOSITIONS.map((row) => [row.id, row.name, row.color, row.countsAsDoorKnock]),
    SIBLINGS,
  );
});

test("a missing dispositions doc falls back once, and a server row keeps its own label", () => {
  const added = withNyserdaDisposition(DEFAULT_DISPOSITIONS);
  assert.equal(added.filter((row) => row.id === NYSERDA_DISPOSITION_ID).length, 1);
  assert.equal(added.at(-1)?.name, NYSERDA_DISPOSITION_LABEL);
  assert.equal(added.at(-1)?.countsAsDoorKnock, true);
  assert.equal(withNyserdaDisposition(added).filter((row) => row.id === NYSERDA_DISPOSITION_ID).length, 1);
  const server = { ...NYSERDA_DISPOSITION, name: "Server label from Boris", color: "#111111" };
  const kept = withNyserdaDisposition([...DEFAULT_DISPOSITIONS, server]);
  assert.equal(kept.filter((row) => row.id === NYSERDA_DISPOSITION_ID).length, 1);
  assert.equal(kept.find((row) => row.id === NYSERDA_DISPOSITION_ID)?.name, "Server label from Boris");
  assert.equal(kept.find((row) => row.id === NYSERDA_DISPOSITION_ID)?.color, "#111111");
});

test("the knock writes the sibling shape, keeps prior history, and replays without a second visit", () => {
  const earlier = new Date("2026-12-10T14:00:00.000Z");
  const lead = door({
    dispositionHistory: [{
      disposition: "Not Home",
      timestamp: earlier,
      userId: user.id,
      userName: user.name,
    }],
  });
  const patch = knockPatch(lead, user, user.id, NYSERDA_DISPOSITION, at);
  assert.equal(patch.status, NYSERDA_DISPOSITION_ID);
  assert.equal(patch.dispositionedAt, at);
  assert.equal("knockGpsLat" in patch, false);
  assert.equal(patch.dispositionHistory?.length, 2);
  assert.deepEqual(patch.dispositionHistory?.[0], {
    disposition: NYSERDA_DISPOSITION_LABEL,
    timestamp: at,
    userId: user.id,
    userName: user.name,
  });
  assert.equal(patch.dispositionHistory?.[1]?.disposition, "Not Home");
  assert.equal("claimedBy" in patch, false);
  assert.equal("assignedTo" in patch, false);

  const reported = reportingPatch(mutation(patch), user);
  const written = firestoreValue(reported) as {
    dispositionedAt: Timestamp;
    dispositionHistory: { timestamp: Timestamp }[];
  };
  assert.ok(written.dispositionedAt instanceof Timestamp);
  assert.equal(written.dispositionedAt.toMillis(), at.getTime());
  assert.ok(written.dispositionHistory[0].timestamp instanceof Timestamp);

  const once = mergeReportingPatch(lead, reported);
  assert.equal(once.replayed, false);
  assert.equal(once.patch.dispositionHistory?.length, 2);
  const again = mergeReportingPatch({ ...lead, ...once.patch }, reported);
  assert.equal(again.replayed, true);
  assert.deepEqual(again.patch, {});

  const notInterested = DEFAULT_DISPOSITIONS.find((row) => row.id === "not-interested");
  assert.ok(notInterested);
  const sibling = knockPatch(door(), user, user.id, notInterested!, at);
  assert.equal(sibling.status, "not-interested");
  assert.equal(sibling.dispositionHistory?.[0]?.disposition, "Not Interested");
  assert.equal(sibling.dispositionHistory?.[0]?.userId, user.id);
  assert.equal(sibling.dispositionedAt, at);
});

test("the pin uses the no glyph and rose color, and sibling pins stay on their glyphs", () => {
  const alone = fieldPinStyle({ status: NYSERDA_DISPOSITION_ID } as Lead);
  assert.equal(alone.kind, "no");
  assert.equal(alone.color, NYSERDA_PIN_COLOR);
  const chosen = fieldPinStyle({ status: NYSERDA_DISPOSITION_ID } as Lead, NYSERDA_DISPOSITION);
  assert.equal(chosen.kind, "no");
  assert.equal(chosen.color, NYSERDA_PIN_COLOR);
  assert.equal(chosen.label, NYSERDA_DISPOSITION_LABEL);
  const artwork = fieldPinArtwork({ status: NYSERDA_DISPOSITION_ID } as Lead, NYSERDA_DISPOSITION, 18);
  assert.match(artwork.url, new RegExp(NYSERDA_PIN_COLOR.slice(1), "i"));
  assert.match(artwork.label, /Not solar \/ used NYSERDA/);

  const notInterested = DEFAULT_DISPOSITIONS.find((row) => row.id === "not-interested");
  const plain = fieldPinStyle({ status: "not-interested" } as Lead);
  const colored = fieldPinStyle({ status: "not-interested" } as Lead, notInterested);
  assert.equal(plain.kind, "no");
  assert.equal(plain.color, "#747983");
  assert.equal(colored.color, "#ef4444");
  assert.notEqual(
    fieldPinArtwork({ status: NYSERDA_DISPOSITION_ID } as Lead, NYSERDA_DISPOSITION, 18).url,
    fieldPinArtwork({ status: "not-interested" } as Lead, notInterested, 18).url,
  );
  for (const [status, kind] of [
    ["not-home", "away"],
    ["interested", "interested"],
    ["appointment", "appointment"],
    ["sale", "sale"],
    ["go-back", "return"],
    ["do-not-knock", "stop"],
  ] as const) {
    assert.equal(fieldPinStyle({ status } as Lead).kind, kind, status);
  }
});

test("the map filter is its own chip and the stat bucket matches not-interested", () => {
  const lead = visited(NYSERDA_DISPOSITION_ID, NYSERDA_DISPOSITION_LABEL, "door-nyserda");
  const declined = visited("not-interested", "Not Interested", "door-ni");
  assert.equal(matchesMapFilters(lead, "all", [NYSERDA_DISPOSITION_ID], nativeDispositions), true);
  assert.equal(matchesMapFilters(lead, "all", ["not-interested"], nativeDispositions), false);
  assert.equal(matchesMapFilters(declined, "all", ["not-interested"], nativeDispositions), true);
  assert.equal(matchesMapFilters(declined, "all", [NYSERDA_DISPOSITION_ID], nativeDispositions), false);

  const hash = createHash("sha256").update(readFileSync("app/utils/knockCount.ts")).digest("hex");
  assert.equal(hash, KNOCK_COUNT_SHA);
  assert.equal(isCountedKnock(NYSERDA_DISPOSITION_ID), true);
  assert.equal(isCountedKnock("not-interested"), true);
  assert.equal(isCountedKnock("not-home"), true);
  assert.equal(isCountedKnock("shade-dq"), false);

  const nyserda = summarizeActivity([lead], "rep", nativeDispositions, from, until);
  const notInterested = summarizeActivity([declined], "rep", nativeDispositions, from, until);
  assert.equal(nyserda.knocks, 1);
  assert.equal(nyserda.conversations, 1);
  assert.equal(nyserda.appointments, 0);
  assert.equal(nyserda.sales, 0);
  assert.deepEqual(
    [nyserda.conversations, nyserda.appointments, nyserda.sales],
    [notInterested.conversations, notInterested.appointments, notInterested.sales],
  );
  const away = summarizeActivity([visited("not-home", "Not Home", "door-away")], "rep", nativeDispositions, from, until);
  assert.equal(away.knocks, 1);
  assert.equal(away.conversations, 0);
  const appointment = summarizeActivity([visited("appointment", "Appointment Set", "door-appt")], "rep", nativeDispositions, from, until);
  assert.equal(appointment.conversations, 1);
  assert.equal(appointment.appointments, 1);
  assert.equal(appointment.sales, 0);
  const sale = summarizeActivity([visited("sale", "Sale!", "door-sale")], "rep", nativeDispositions, from, until);
  assert.equal(sale.conversations, 1);
  assert.equal(sale.appointments, 1);
  assert.equal(sale.sales, 1);
});

test("one displayed pin keeps the newest knock and the older visit stays in history", () => {
  const older = door({
    id: "older",
    status: "not-home",
    disposition: "Not Home",
    dispositionedAt: new Date("2026-12-09T15:00:00.000Z"),
    dispositionHistory: [{
      disposition: "Not Home",
      timestamp: new Date("2026-12-09T15:00:00.000Z"),
      userId: "rep",
      userName: "Rep",
    }],
  });
  const newer = door({
    id: "newer",
    status: NYSERDA_DISPOSITION_ID,
    disposition: NYSERDA_DISPOSITION_LABEL,
    dispositionedAt: at,
    dispositionHistory: [{
      disposition: NYSERDA_DISPOSITION_LABEL,
      timestamp: at,
      userId: user.id,
      userName: user.name,
    }],
  });
  const grouped = groupHouseLeads([older, newer]);
  assert.equal(grouped.pins.length, 1);
  assert.equal(grouped.pins[0].id, "newer");
  assert.equal(grouped.pins[0].status, NYSERDA_DISPOSITION_ID);
  assert.equal(grouped.groups[0].length, 2);
  assert.equal(older.dispositionHistory?.[0]?.disposition, "Not Home");
  assert.equal(newer.dispositionHistory?.[0]?.disposition, NYSERDA_DISPOSITION_LABEL);
});

test("the door panel shows the fallback button only after the native list is applied", () => {
  const shown = renderToStaticMarkup(createElement(LeadDetail, {
    lead: door(),
    currentUser: person("setter"),
    onClose: () => {},
    onUpdate: () => {},
    fieldMemory: true,
    dispositionOptions: nativeDispositions,
  }));
  assert.match(shown, /Not solar \/ used NYSERDA/);
  assert.match(shown, /aria-label="NH — Not Home"/);
  assert.match(shown, /Not Interested/);
  const hidden = renderToStaticMarkup(createElement(LeadDetail, {
    lead: door(),
    currentUser: person("setter"),
    onClose: () => {},
    onUpdate: () => {},
    fieldMemory: true,
    dispositionOptions: DEFAULT_DISPOSITIONS,
  }));
  assert.equal(hidden.includes(NYSERDA_DISPOSITION_LABEL), false);
  assert.match(hidden, /aria-label="NH — Not Home"/);
  assert.match(hidden, /Empower Bump/);
});
