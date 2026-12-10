import { NOT_SOLAR_USED_NYSERDA_DISPOSITION_ID } from '../types/disposition';

/**
 * Latest-status buckets for the web Setter Stats and Mobile Stats pages.
 * Pure so the pages and the tests share one definition. Knock totals are NOT
 * decided here; they come from knockCount / isKnockStatus.
 */
export type StatusBuckets = {
  conversations: number;
  appointments: number;
  sales: number;
  notHome: number;
  notInterested: number;
};

const NONE: StatusBuckets = { conversations: 0, appointments: 0, sales: 0, notHome: 0, notInterested: 0 };

/** Setter Stats: not-interested is a conversation and its own column. Not Solar / Used NYSERDA is a conversation only. */
export function setterStatusBuckets(status: string | null | undefined): StatusBuckets {
  switch (status) {
    case 'not-home':
      return { ...NONE, notHome: 1 };
    case 'not-interested':
      return { ...NONE, notInterested: 1, conversations: 1 };
    case NOT_SOLAR_USED_NYSERDA_DISPOSITION_ID:
      return { ...NONE, conversations: 1 };
    case 'interested':
      return { ...NONE, conversations: 1 };
    case 'appointment':
      return { ...NONE, appointments: 1, conversations: 1 };
    case 'sale':
      return { ...NONE, sales: 1, appointments: 1, conversations: 1 };
    default:
      return { ...NONE };
  }
}

/** Mobile Stats: conversations / appointments / sales from the latest status. */
export function mobileStatusBuckets(status: string | null | undefined): Pick<StatusBuckets, 'conversations' | 'appointments' | 'sales'> {
  switch (status) {
    case 'interested':
    case NOT_SOLAR_USED_NYSERDA_DISPOSITION_ID:
      return { conversations: 1, appointments: 0, sales: 0 };
    case 'appointment':
      return { conversations: 1, appointments: 1, sales: 0 };
    case 'sale':
      return { conversations: 1, appointments: 1, sales: 1 };
    default:
      return { conversations: 0, appointments: 0, sales: 0 };
  }
}
