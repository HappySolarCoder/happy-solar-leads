"use client";
import { useEffect, useState } from "react";
import LeadDetail from "@/app/components/LeadDetail";
import LeadEditorModal from "@/app/components/LeadEditorModal";
import { updateNativeConnectivity } from "@/app/utils/connectivity";
import type { Lead, User } from "@/app/types";
import { DEFAULT_DISPOSITIONS } from "@/app/types/disposition";

// Fictional map summaries. No account and no Firestore read.
// Offline keeps the summary panel on screen: these pins are visible from the
// map API, and a rep cannot read the full unclaimed lead document.
if (typeof window !== "undefined") updateNativeConnectivity(false);

const rep = {
  id: "preview-rep",
  name: "Riley Example",
  role: "setter",
  email: "riley@example.test",
  createdAt: new Date(0),
} as User;

const solar = {
  id: "fixture-solar",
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
} as Lead;

const homeData = {
  id: "fixture-home-data",
  name: "Robin Hale",
  address: "88 Culver Rd",
  city: "Rochester",
  state: "NY",
  zip: "14620",
  phone: "(585) 555-0199",
  status: "unclaimed",
  lat: 43.157,
  lng: -77.59,
  createdAt: new Date("2026-06-01T12:00:00.000Z"),
  tags: ["home-data"],
  mobileSummary: true,
} as Lead;

export default function DotDoorPreview() {
  const [pin, setPin] = useState<"solar" | "home">("solar");
  const [sent, setSent] = useState(false);
  useEffect(() => {
    updateNativeConnectivity(false);
    const params = new URLSearchParams(window.location.search);
    if (params.get("pin") === "home") setPin("home");
    if (params.get("sent") === "1") setSent(true);
  }, []);
  const lead = pin === "home" ? homeData : solar;
  return (
    <>
      <LeadDetail
        key={lead.id}
        lead={lead}
        currentUser={rep}
        fieldMemory
        dispositionOptions={DEFAULT_DISPOSITIONS}
        dispositionsLoading={false}
        onClose={() => {}}
        onUpdate={() => {}}
        saveLeadPatch={async () => {}}
      />
      {sent ? (
        <LeadEditorModal
          lead={lead}
          signedInRep={rep}
          mobileMode
          initialInfoSent
          onClose={() => {}}
          onSave={() => {}}
          saveLeadPatch={async () => {}}
        />
      ) : null}
    </>
  );
}
