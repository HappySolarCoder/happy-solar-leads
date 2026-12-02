"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { doc, getDoc } from "firebase/firestore";
import { auth, db } from "@/app/utils/firebase";
import { MobileLoading } from "../../_components/MobileShell";
import RequestTerritoryScreen from "../requests/RequestTerritoryScreen";
import { firestoreRequesterApi, type RequesterApi } from "../requests/model";

/** Like the territory editor, this page does not subscribe to all leads: it needs only the signed-in rep's id and name. */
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
      const profile = await getDoc(doc(db, "users", user.uid)).catch(() => null);
      const name = String(profile?.data()?.name || user.displayName || user.email || "Rep");
      if (active) setApi(firestoreRequesterApi(db, { id: user.uid, name }));
    })();
    return () => {
      active = false;
    };
  }, [router]);
  return api ? <RequestTerritoryScreen api={api} /> : <MobileLoading />;
}
