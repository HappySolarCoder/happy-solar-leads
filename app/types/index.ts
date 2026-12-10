// Lead and User Types
import { DEFAULT_DISPOSITIONS } from './disposition';
import type { GpsUnverifiedReason } from '@/app/utils/gpsRule';

// LeadStatus is now dynamic - can be any disposition ID from Firestore
export type LeadStatus = string;

// Re-export disposition history types
export type { DispositionHistoryEntry, DispositionHistoryFilters } from './dispositionHistory';

export type UserRole = 
  | 'setter'
  | 'closer'
  | 'manager'
  | 'admin';

export type ApprovalStatus = 'approved' | 'pending';

/**
 * Optional per-user feature flags on the Firestore `users/{uid}` doc.
 * Missing keys keep the historical default (proximity ON).
 */
export interface UserFeatures {
  /** When explicitly false, skip the ~50m GPS proximity gate. Default ON. */
  proximityEnforcement?: boolean;
}

export interface User {
  id: string;
  name: string;
  email: string;
  color: string; // For map pin color
  role: UserRole; // Current active permission level
  requestedRole?: UserRole; // What they originally asked for
  approved?: boolean; // false if awaiting approval for elevated role
  approvalStatus?: ApprovalStatus;
  approvalRequestedAt?: Date;
  createdAt: Date;
  features?: UserFeatures;
  // Auto-assignment fields
  assignedLeadCount?: number;
  isActive?: boolean; // Can receive auto-assigned leads
  // Optional user metadata
  status?: string;
  lastLogin?: Date;
  // Territory (for lead assignment - DO NOT confuse with Team)
  territory?: string;
  // Set when Bloom provisions a temporary password. The signed-in user may set this to false only.
  mustChangePassword?: boolean;
  // Team (for user organization - e.g., Rochester, Buffalo)
  team?: string;
  /** App Review and other synthetic accounts. Omitted from real team totals. */
  isTestAccount?: boolean;
  testData?: boolean;
  // Last published field GPS (users.currentLocation) — used by team map / area overlay
  currentLocation?: {
    lat: number;
    lng: number;
    timestamp?: Date;
  };
}

export type LeadTag = 'solar-data' | 'homeowner' | 'home-data';
export type PropertyType = 'house' | 'apartment' | 'commercial' | 'unknown';

// Lead type: prospect (default) vs customer (installed sale/customer record)
// Back-compat: older docs may contain leadType==='sale' (treat as customer).
export type LeadType = 'prospect' | 'customer' | 'sale';

export interface Lead {
  id: string;
  /** Snapshot of the imported home, retained with this visit; import stays read-only. */
  homeowner?: import('@/app/homeowners/model').Homeowner;
  leadType?: LeadType; // default: prospect
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  phone?: string;
  email?: string;
  estimatedBill?: number;  // Monthly electric bill estimate
  setterId?: string;  // User who uploaded/assigned this lead
  lat?: number;
  lng?: number;
  status: LeadStatus;
  claimedBy?: string;
  claimedAt?: Date;
  /** Present only on /api/mobile-leads rows while ownership mode is territory. */
  ownedByMe?: boolean;
  owners?: Array<{ uid: string; name: string | null }>;
  ownerSource?: string;
  expiredGoBack?: boolean;
  inOtherUsersTerritory?: boolean;
  /** Viewport row for a closer outside their territory: pin fields only. */
  contactRedacted?: boolean;
  disposition?: string;       // Disposition name (from dispositions collection)
  dispositionedAt?: Date;
  notes?: string;
  source?: string;
  /** Synthetic lead or knock. Omitted from real team totals. */
  testData?: boolean;
  createdAt: Date;
  // Tags (admin only)
  tags?: LeadTag[];
  // Property type (from Geocoding API)
  propertyType?: PropertyType;

  // Sales pins (customers) — used when leadType === 'sale'
  customerFirstName?: string;
  customerLastName?: string;
  soldByName?: string; // Sales Rep last name (v1)
  setByName?: string;  // FMA last name (v1)
  soldDate?: Date;
  // Solar data (populated when available)
  solarScore?: number;        // 0-100 score
  solarCategory?: 'poor' | 'solid' | 'good' | 'great';
  solarMaxPanels?: number;
  solarSunshineHours?: number;
  hasSouthFacingRoof?: boolean;
  solarTestedAt?: Date;
  // Auto-assignment fields
  assignedTo?: string;        // Setter ID auto-assigned to
  assignedAt?: Date;          // When auto-assigned
  territoryId?: string;       // Territory that last assigned this pin (server-written; web reassignment clears or restamps it)
  territoryAssignedBy?: string;
  autoAssigned?: boolean;     // Was this lead auto-assigned?
  lastAssignedTo?: string;    // Previous assignee (for stale reassignment)
  // Objection tracking
  objectionType?: ObjectionType;
  objectionNotes?: string;
  objectionRecordedAt?: Date;
  objectionRecordedBy?: string; // User ID who recorded the objection
  // GPS knock verification
  knockGpsLat?: number;          // GPS latitude when knocked
  knockGpsLng?: number;          // GPS longitude when knocked
  knockGpsAccuracy?: number;     // GPS accuracy in meters
  knockGpsTimestamp?: Date;      // Timestamp of GPS capture
  knockDistanceFromAddress?: number; // Distance from address in meters
  /** Written by the dispo route and direct knocks. Reps do not see this.
   *  Clients send other only for a usable fix whose lead has no coordinates.
   */
  gpsVerified?: boolean;
  gpsUnverifiedReason?: GpsUnverifiedReason;
  /** Meters from the point the map showed, when a fix exists. */
  gpsDistanceM?: number;
  // Easter Eggs
  hasEasterEgg?: boolean;        // HIDDEN - only for hidden pin eggs
  easterEggId?: string;          // Which egg is hidden here
  // Go Back scheduling
  goBackScheduledDate?: Date | null; // Null when the reminder has been removed
  goBackScheduledTime?: string;  // Optional time (e.g., "2:00 PM")
  goBackNotes?: string;          // Go back specific notes
  goBackScheduledBy?: string;    // User ID who scheduled it
  // Disposition history (simplified inline tracking)
  dispositionHistory?: LeadDispositionHistoryEntry[];  // Track all disposition changes
  // Appointment feedback loop (Raydar ↔ CRM)
  appointmentDateTime?: Date;
  ghlStatus?: string;
  ghlOpportunityId?: string;
  ghlContactId?: string;
  pipelineStageId?: string;
  appointmentOutcome?: string;
  dispositionNotes?: string;
  ghlLastUpdatedAt?: Date;

  // Photos & Attachments
  photos?: LeadPhoto[];  // Photos attached to this lead

  /**
   * Client-only. Past Appointment Set / Sold pin from another user, drawn
   * inside the viewer's territory. Never written to Firestore.
   */
  historicalTerritoryPin?: boolean;
  /** Client-only setter display name for a past pin. Never a user id. */
  historicalSetByName?: string;
  /**
   * When the appointment was set. Taken from the appointment-set history
   * entry, otherwise dispositionedAt. A date only — not a user id.
   */
  appointmentSetAt?: Date;
  fieldDoor?: import("@/app/field/types").FieldDoorData;
  fieldHandoff?: import("@/app/field/types").FieldHandoff;
  fieldRecovery?: {requestedAt:string; phone:string; consentVersion:string; callbackRequested:boolean};
}

/**
 * Public map payload for another rep's past Appointment Set / Sold pin.
 * Setter is a display name. Other reps' user ids and customer contact
 * fields are not included.
 */
export interface HistoricalTerritoryPin {
  id: string;
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  lat?: number;
  lng?: number;
  status: string;
  createdAt: Date;
  disposition?: string;
  dispositionedAt?: Date;
  appointmentSetAt?: Date;
  historicalSetByName?: string;
  historicalTerritoryPin: true;
}

export interface LeadPhoto {
  id: string;
  url: string;
  caption?: string;
  type: 'roof' | 'meter' | 'electrical' | 'roofing' | 'other';
  uploadedBy: string;
  uploadedAt: Date;
}

export interface LeadDispositionHistoryEntry {
  disposition: string;      // Disposition name at time of change
  timestamp: Date;          // When the disposition was set
  userId: string;           // User who set the disposition
  userName: string;         // User's name at time (preserved even if user deleted)
  /** Bounded copy of the GPS flag. Hidden from the rep. Same shape as PR #170 gpsFlagOf. */
  gpsFlag?: {
    gpsVerified: boolean;
    gpsUnverifiedReason?: GpsUnverifiedReason;
    gpsDistanceM?: number;
  };
  field?: import("@/app/field/types").FieldObservation;
}

export type ObjectionType = 
  | 'too-expensive'
  | 'bad-credit'
  | 'roof-issues'
  | 'moving-soon'
  | 'not-owner'
  | 'already-has-solar'
  | 'too-complicated'
  | 'need-to-think'
  | 'not-interested-in-solar'
  | 'other';

export interface CSVRow {
  name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  phone?: string;
  email?: string;
  estimatedBill?: number;  // Monthly electric bill estimate

  // Sales pins (upload columns)
  salesRep?: string; // last name string
  fma?: string;      // last name string
  soldDate?: string; // raw date string from CSV
}

// Derived from DEFAULT_DISPOSITIONS so new pins (e.g. House for Sale) stay in sync
export const STATUS_LABELS: Record<string, string> = Object.fromEntries(
  DEFAULT_DISPOSITIONS.map((d) => [d.id, d.name])
);

export const STATUS_COLORS: Record<string, string> = Object.fromEntries(
  DEFAULT_DISPOSITIONS.map((d) => [d.id, d.color])
);

// Get status label based on user role (for managers/admins who see all leads)
// DEPRECATED: Use getDispositionByIdAsync() from utils/dispositions instead
export function getStatusLabel(status: LeadStatus, userRole?: UserRole): string {
  if (status === 'claimed') {
    // Managers and admins see "Claimed" since they view all users' leads
    if (userRole === 'manager' || userRole === 'admin') {
      return 'Claimed';
    }
    // Setters/closers see "My Targets" since they only see their own
    return 'My Targets';
  }
  return STATUS_LABELS[status] || status;
}

export const DEFAULT_COLORS = [
  '#ef4444', // Red
  '#f97316', // Orange
  '#f59e0b', // Amber
  '#84cc16', // Lime
  '#22c55e', // Green
  '#14b8a6', // Teal
  '#06b6d4', // Cyan
  '#3b82f6', // Blue
  '#6366f1', // Indigo
  '#8b5cf6', // Violet
  '#a855f7', // Purple
  '#d946ef', // Fuchsia
  '#ec4899', // Pink
];

export const OBJECTION_LABELS: Record<ObjectionType, string> = {
  'too-expensive': 'Too Expensive',
  'bad-credit': 'Bad Credit / Financing Concerns',
  'roof-issues': 'Roof Condition Issues',
  'moving-soon': 'Moving Soon',
  'not-owner': 'Not the Homeowner',
  'already-has-solar': 'Already Has Solar',
  'too-complicated': 'Too Complicated / Confusing',
  'need-to-think': 'Need to Think About It',
  'not-interested-in-solar': 'Not Interested in Solar',
  'other': 'Other / Custom Objection',
};

export const OBJECTION_COLORS: Record<ObjectionType, string> = {
  'too-expensive': '#ef4444',           // Red
  'bad-credit': '#f97316',              // Orange
  'roof-issues': '#f59e0b',             // Amber
  'moving-soon': '#a855f7',             // Purple
  'not-owner': '#ec4899',               // Pink
  'already-has-solar': '#6b7280',       // Gray
  'too-complicated': '#06b6d4',         // Cyan
  'need-to-think': '#84cc16',           // Lime
  'not-interested-in-solar': '#ef4444', // Red
  'other': '#9ca3af',                   // Gray-400
};

// User Roles
export const ROLE_LABELS: Record<UserRole, string> = {
  'setter': 'Setter',
  'closer': 'Closer',
  'manager': 'Manager',
  'admin': 'Admin',
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  'setter': 'Can use app, see own/unclaimed leads, disposition',
  'closer': 'Same as setter (for tracking purposes)',
  'manager': 'Setter + assign leads + team data',
  'admin': 'Full access: upload, reassign, delete, permissions',
};

// Permission Helpers
export function canUploadLeads(role: UserRole): boolean {
  return role === 'admin';
}

export function canAssignLeads(role: UserRole): boolean {
  return role === 'manager' || role === 'admin';
}

export function canSeeAllLeads(role: UserRole): boolean {
  return role === 'manager' || role === 'admin';
}

export function canManageUsers(role: UserRole): boolean {
  return role === 'admin';
}

export function canSeeTeamData(role: UserRole): boolean {
  return role === 'manager' || role === 'admin';
}

export function canReassignLeads(role: UserRole): boolean {
  return role === 'admin';
}

export function canDeleteUsers(role: UserRole): boolean {
  return role === 'admin';
}

export function canChangePermissions(role: UserRole): boolean {
  return role === 'admin';
}

export function requiresRoleApproval(role: UserRole): boolean {
  return role === 'manager' || role === 'admin';
}

// Lead Tags
export const LEAD_TAG_LABELS: Record<LeadTag, string> = {
  'solar-data': 'Solar Data Leads',
  'homeowner': 'Homeowner Leads',
  'home-data': 'Home Data Leads',
};

export const LEAD_TAG_COLORS: Record<LeadTag, string> = {
  'solar-data': '#f59e0b',  // Amber - sun/solar
  'homeowner': '#3b82f6',   // Blue - home/property
  'home-data': '#10b981',   // Green - data/info
};

export const LEAD_TAG_DESCRIPTIONS: Record<LeadTag, string> = {
  'solar-data': 'Leads with solar panel analysis and roof data',
  'homeowner': 'Verified homeowner contact information',
  'home-data': 'Property details, square footage, home characteristics',
};
