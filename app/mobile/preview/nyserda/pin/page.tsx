"use client";

import {
  NYSERDA_DISPOSITION,
  NYSERDA_DISPOSITION_ID,
  NYSERDA_DISPOSITION_LABEL,
} from "@/app/mobile/_lib/nyserdaDisposition";
import type { Lead } from "@/app/types";
import { fieldPinArtwork } from "@/app/utils/fieldPin";

// The pin after the fixture door is marked Not solar / used NYSERDA.
// No account and no Firestore write.
const lead = {
  id: "fixture-door",
  name: "Sample Homeowner",
  address: "18 Fixture Lane",
  city: "Rochester",
  state: "NY",
  zip: "14618",
  status: NYSERDA_DISPOSITION_ID,
  disposition: NYSERDA_DISPOSITION_LABEL,
  lat: 43.16,
  lng: -77.61,
  createdAt: new Date("2026-12-10T15:00:00.000Z"),
  dispositionedAt: new Date("2026-12-10T15:04:00.000Z"),
} as Lead;

export default function NyserdaPinPreview() {
  const pin = fieldPinArtwork(lead, NYSERDA_DISPOSITION, 18, true);
  return (
    <main
      style={{
        minHeight: "100vh",
        margin: 0,
        background: "#e7eedf",
        color: "#173240",
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        padding: 24,
      }}
    >
      <p style={{ margin: 0, fontSize: 12, letterSpacing: "0.08em", fontWeight: 700 }}>
        FIXTURE · AFTER SELECTING
      </p>
      <img src={pin.url} alt={pin.label} width={pin.size * 3} height={pin.height * 3} />
      <h1 style={{ margin: 0, fontSize: 22, textAlign: "center" }}>{NYSERDA_DISPOSITION_LABEL}</h1>
      <p style={{ margin: 0, textAlign: "center" }}>18 Fixture Lane · Rochester, NY</p>
    </main>
  );
}
