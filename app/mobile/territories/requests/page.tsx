"use client";
import { useMemo } from "react";
import { auth } from "@/app/utils/firebase";
import RequestReviewScreen from "./RequestReviewScreen";
import { serverAdminApi } from "./model";

/** The API decides who is an admin (403 for everyone else); the screen shows its message. */
export default function TerritoryRequestsPage() {
  const api = useMemo(() => serverAdminApi(async () => auth?.currentUser?.getIdToken()), []);
  return <RequestReviewScreen api={api} />;
}
