"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { STATUS_LABELS, type Lead, type User } from "@/app/types";
import { DEFAULT_DISPOSITIONS } from "@/app/types/disposition";
import { latitudeNorth } from "@/app/utils/pinStagger";

const LeadMap = dynamic(() => import("@/app/components/LeadMap"), { ssr: false });

// Fictional doors for the overlap screenshot. Nothing here is loaded from
// Firestore or tied to a real rep account.
// Greenleaf Street, Rochester: a residential road that runs north-south.
const STREET_LAT = 43.15778;
const STREET_LNG = -77.57163;
const SPACING_METERS = 10;
const rep = {
  id: "fixture-rep",
  name: "Fixture Rep",
  email: "fixture@example.test",
  color: "#476E88",
  role: "setter",
  createdAt: new Date("2026-01-01T00:00:00Z"),
} as User;

const knockedAt = new Date("2026-10-10T15:00:00Z");
const markedAt = new Date("2026-10-10T16:00:00Z");

function house(id: string, name: string, address: string, lat: number, lng: number, marked: boolean): Lead {
  const at = marked ? markedAt : knockedAt;
  const status = marked ? "interested" : "not-home";
  const disposition = marked ? "Interested" : "Not Home";
  return {
    id,
    name,
    address,
    city: "Rochester",
    state: "NY",
    zip: "14620",
    status,
    disposition,
    lat,
    lng,
    createdAt: at,
    dispositionedAt: at,
    claimedBy: rep.id,
    testData: true,
    solarCategory: "good",
    dispositionHistory: [{ disposition, timestamp: at, userId: rep.id, userName: rep.name }],
  };
}

function fixtureLeads(): Lead[] {
  return Array.from({ length: 6 }, (_, index) => {
    const marked = index === 2;
    const number = 100 + index * 2;
    const lat = latitudeNorth(STREET_LAT, (index - 2.5) * SPACING_METERS);
    return house(
      `ns-${String(index + 1).padStart(2, "0")}`,
      marked ? "Marked house" : `Neighbor ${index + 1}`,
      `${number} North Fixture Lane`,
      lat,
      STREET_LNG,
      marked,
    );
  });
}

function duplicateLeads(): Lead[] {
  return [
    house("dup-1", "Same point A", "12 Oak Lane", STREET_LAT, STREET_LNG, false),
    house("dup-2", "Same point B", "14 Oak Lane", STREET_LAT, STREET_LNG, false),
  ];
}

type FixtureCase = "row" | "dupes" | "off";

function readCase(): FixtureCase {
  if (typeof window === "undefined") return "row";
  const value = new URLSearchParams(window.location.search).get("case");
  return value === "dupes" || value === "off" ? value : "row";
}

export default function PinStaggerPreview() {
  const [fixture, setFixture] = useState<FixtureCase>("row");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setFixture(readCase());
    setReady(true);
  }, []);
  const leads = useMemo(() => fixture === "dupes" ? duplicateLeads() : fixtureLeads(), [fixture]);
  const [opened, setOpened] = useState<Lead | null>(null);
  const center: [number, number] = [STREET_LAT, STREET_LNG];
  return (
    <div data-fixture={ready ? fixture : "loading"} style={{ height: "100dvh", display: "flex", flexDirection: "column", background: "#173240" }}>
      <p style={{ margin: 0, padding: "6px 10px", color: "#fffcf5", font: "600 12px system-ui" }}>
        Fictional knocking map · no live data
      </p>
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        {ready && <LeadMap
          leads={leads}
          currentUser={rep}
          users={[rep]}
          dispositionOptions={DEFAULT_DISPOSITIONS}
          center={center}
          zoom={18}
          autoFitLeads={false}
          showZoomControl={false}
          showLocateControl={false}
          showHomeowners={false}
          hotLeads={[]}
          spreadPins={fixture !== "off"}
          selectedLeadId={opened?.id}
          onLeadClick={(lead) => setOpened(lead)}
        />}
      </div>
      {opened && (
        <div role="dialog" aria-label="House info" data-pin-info={opened.id} style={{
          padding: "12px 14px 18px",
          background: "#fffcf5",
          color: "#173240",
          fontFamily: "system-ui",
        }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{opened.address}</h2>
          <p style={{ margin: "4px 0 0", fontSize: 14 }}>{opened.name} · {STATUS_LABELS[opened.status] || opened.disposition}</p>
        </div>
      )}
    </div>
  );
}
