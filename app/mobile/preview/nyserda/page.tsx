"use client";

import LeadDetail from "@/app/components/LeadDetail";
import { withNyserdaDisposition } from "@/app/mobile/_lib/nyserdaDisposition";
import type { Lead, User } from "@/app/types";
import { DEFAULT_DISPOSITIONS } from "@/app/types/disposition";

// Fixture only. It does not sign in, read Firestore, or save a lead.
const dispositions = withNyserdaDisposition(DEFAULT_DISPOSITIONS);
const rep = {
  id: "preview-rep",
  name: "Preview Rep",
  email: "preview@example.test",
  color: "#476E88",
  role: "setter",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
} as User;

const lead = {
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
} as Lead;

export default function NyserdaDispositionPreview() {
  return (
    <LeadDetail
      lead={lead}
      currentUser={rep}
      dispositionOptions={dispositions}
      fieldMemory
      onClose={() => {}}
      onUpdate={() => {}}
    />
  );
}
