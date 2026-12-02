"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { auth, db } from "@/app/utils/firebase";
import { MobileLoading } from "../../_components/MobileShell";
import RequestTerritoryScreen from "../requests/RequestTerritoryScreen";
import { firestoreRequesterApi, type RequesterApi } from "../requests/model";

/** Like the territory editor, this page does not subscribe to all leads: it needs only the signed-in rep's id. The server takes the name from the profile. */
export default function RequestTerritoryPage() {
  const router = useRouter();
  const [api, setApi] = useState<RequesterApi | null>(null);
  useEffect(() => {
    let active = true;
    (async () => {
      await (auth ? auth.authStateReady() : Promise.resolve());
      const user = auth?.currentUser;
      if (!user || !db) {
        if (active) router.replace("/login");
        return;
      }
      if (active) setApi(firestoreRequesterApi(db, { id: user.uid }, async () => auth?.currentUser?.getIdToken()));
    })();
    return () => {
      active = false;
    };
  }, [router]);
  return api ? <RequestTerritoryScreen api={api} /> : <MobileLoading />;
}
