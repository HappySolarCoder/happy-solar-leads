"use client";

import BusinessCardTool from "../_components/BusinessCardTool";
import VoiceFeedback from "../_components/VoiceFeedback";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarDays,
  ChartNoAxesCombined,
  LogOut,
  MapPinned,
  MapPlus,
  Settings,
  Users,
  Wrench,
} from "lucide-react";
import AppointmentSyncPanel from "../_components/AppointmentSyncPanel";
import { signOut } from "@/app/utils/auth";
import { openBloom } from "@/app/utils/bloom";
import { canManageUsers, canAssignLeads } from "@/app/types";
import {
  MobileHeader,
  MobileLoading,
  MobileNav,
  MobileNotice,
} from "../_components/MobileShell";
import { useMobileData } from "../_components/useMobileData";
import { auth } from "@/app/utils/firebase";
import { usePendingRequestCount } from "../territories/requests/usePendingRequestCount";
import { fetchPendingCount } from "../territories/requests/model";
import { MOBILE_BUILD_LABEL } from '../_lib/startupDiagnostics';
import { PRIVACY_POLICY_URL, clearUnknownDeletionAttempt } from '../_lib/accountPolicy';
import AccountDeletion from '../_components/AccountDeletion';

const loadPendingRequests = () => fetchPendingCount(async () => auth?.currentUser?.getIdToken());

export default function MorePage() {
  const { user, loading } = useMobileData();
  const isAdmin = user?.role === "admin";
  const { count: pendingRequests } = usePendingRequestCount(loadPendingRequests, isAdmin);
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  if (loading) return <MobileLoading />;
  const links = [
    {
      href: "/mobile/field-tools",
      title: "Field tools",
      text: "Return sweeps, insights and scheduling handoffs",
      icon: Wrench,
    },
    {
      href: "/appointments",
      title: "Appointments & outcomes",
      text: "GHL results and scheduled appointments",
      icon: CalendarDays,
    },
    {
      href: "/setter-stats",
      title: "Team performance",
      text: "See how the team is doing",
      icon: ChartNoAxesCombined,
    },
    {
      href: "/mobile/territories/request",
      title: "Request a territory",
      text: "Draw an area you want to work and send it for approval",
      icon: MapPlus,
      badge: 0,
    },
    ...(isAdmin
      ? [
          {
            href: "/mobile/territories/requests",
            title: "Territory requests",
            text: "Approve or deny areas reps asked for",
            icon: MapPinned,
            badge: pendingRequests ?? 0,
          },
        ]
      : []),
    ...(user && canAssignLeads(user.role)
      ? [
          {
            href: "/mobile/territories",
            title: "Manage territories",
            text: "Draw areas, assign reps, and manage your team",
            icon: MapPinned,
          },
          {
            href: "/mobile/team-map",
            title: "Team map",
            text: "Recent team locations and activity",
            icon: Users,
          },
        ]
      : []),
    ...(user && canManageUsers(user.role)
      ? [
          {
            href: "/mobile/workspace",
            title: "Manage workspace",
            text: "Manage user accounts",
            icon: Settings,
          },
        ]
      : []),
  ];
  async function logout() {
    clearUnknownDeletionAttempt(window.sessionStorage);
    setSigningOut(true);
    try {
      await signOut();
      router.replace("/login");
    } catch {
      setError("Could not sign out. Please try again.");
      setSigningOut(false);
    }
  }
  return (
    <div className="rm-shell">
      <MobileHeader name={user?.name} />
      <main className="rm-content rm-enter">
        <Link className="rm-back" href="/mobile">
          <ArrowLeft size={17} />
          Today
        </Link>
        <div className="rm-page-heading">
          <span className="rm-eyebrow">YOUR WORKSPACE</span>
          <h1>{user?.name || "Account"}</h1>
          <p>Everything you need for a good day in the field.</p>
        </div>
        <div className="rm-agenda">
          <button type="button" className="rm-menu-row rm-bloom-row" onClick={() => { void openBloom(); }}>
            <span className="rm-metric-icon sage">
              <ArrowUpRight size={21} />
            </span>
            <span>
              <strong>Open Bloom</strong>
              <small>Company tools, in a browser you can close</small>
            </span>
            <ArrowUpRight size={19} />
          </button>
          {links.map(({ href, title, text, icon: Icon, ...rest }) => (
            <Link href={href} className="rm-menu-row" key={href}>
              <span className="rm-metric-icon sage">
                <Icon size={21} />
              </span>
              <span>
                <strong>
                  {title}
                  {"badge" in rest && rest.badge ? (
                    <span className="rm-request-badge" style={{ marginLeft: 8 }} aria-label={`${rest.badge} pending`}>
                      {rest.badge}
                    </span>
                  ) : null}
                </strong>
                <small>{text}</small>
              </span>
              <ArrowUpRight size={19} />
            </Link>
          ))}
        </div>
        <BusinessCardTool />
        {user && <VoiceFeedback uid={user.id} admin={user.role === "admin"} />}
        {user && ["admin", "manager"].includes(user.role) && (
          <AppointmentSyncPanel />
        )}
        {error && <MobileNotice>{error}</MobileNotice>}
        <a className="rm-privacy" href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
          Privacy policy
        </a>
        {user && <AccountDeletion user={user} onSignedOut={() => router.replace("/login")} />}
        <button className="rm-signout" onClick={logout} disabled={signingOut}>
          <LogOut size={18} />
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
        <p className="rm-version">{MOBILE_BUILD_LABEL}</p>
      </main>
      <MobileNav />
    </div>
  );
}
