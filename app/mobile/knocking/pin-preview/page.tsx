"use client";

import { useMemo, useState } from "react";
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

function fixtureLeads(): Lead[] {
  return Array.from({ length: 6 }, (_, index) => {
    const marked = index === 2;
    const number = 100 + index * 2;
    const status = marked ? "interested" : "not-home";
    const disposition = marked ? "Interested" : "Not Home";
    const lat = latitudeNorth(STREET_LAT, (index - 2.5) * SPACING_METERS);
    return {
      id: `ns-${String(index + 1).padStart(2, "0")}`,
      name: marked ? "Marked house" : `Neighbor ${index + 1}`,
      address: `${number} North Fixture Lane`,
      city: "Rochester",
      state: "NY",
      zip: "14620",
      status,
      disposition,
      lat,
      lng: STREET_LNG,
      createdAt: knockedAt,
      dispositionedAt: knockedAt,
      claimedBy: rep.id,
      testData: true,
      solarCategory: "good",
      dispositionHistory: [{
        disposition,
        timestamp: knockedAt,
        userId: rep.id,
        userName: rep.name,
      }],
    };
  });
}

export default function PinStaggerPreview() {
  const leads = useMemo(fixtureLeads, []);
  const [opened, setOpened] = useState<Lead | null>(null);
  const center: [number, number] = [STREET_LAT, STREET_LNG];
  return (
    <div style={{ height: "100dvh", display: "flex", flexDirection: "column", background: "#173240" }}>
      <p style={{ margin: 0, padding: "6px 10px", color: "#fffcf5", font: "600 12px system-ui" }}>
        Fictional knocking map · no live data
      </p>
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <LeadMap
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
          onLeadClick={(lead) => setOpened(lead)}
        />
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
