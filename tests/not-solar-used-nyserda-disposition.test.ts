import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Lead } from '../app/types/index.ts';
import {
  DEFAULT_DISPOSITIONS,
  KNOCK_STATUS_IDS,
  NOT_SOLAR_USED_NYSERDA_DISPOSITION_ID,
  findMissingDefaultDispositions,
  getDefaultDispositionColor,
  getDefaultDispositionLabel,
  isKnockStatus,
  mergeMissingDefaultDispositions,
} from '../app/types/disposition.ts';
import {
  EXCLUDED_KNOCK_KEYS,
  NON_KNOCK_KEYS,
  collectKnockEvents,
  countKnocks,
  isCountedKnock,
  normalizeDispoKey,
} from '../app/utils/knockCount.ts';
import { mobileStatusBuckets, setterStatusBuckets } from '../app/utils/statusBuckets.ts';

const ID = 'not-solar-used-nyserda';
const NAME = 'Not Solar / Used NYSERDA';

describe('Not Solar / Used NYSERDA disposition', () => {
  it('is a default that counts as a door knock, red family with the Not Interested glyph', () => {
    assert.equal(NOT_SOLAR_USED_NYSERDA_DISPOSITION_ID, ID);
    const row = DEFAULT_DISPOSITIONS.find((d) => d.id === ID);
    const notInterested = DEFAULT_DISPOSITIONS.find((d) => d.id === 'not-interested');
    assert.ok(row);
    assert.equal(row.name, NAME);
    assert.equal(row.countsAsDoorKnock, true);
    assert.equal(row.isDefault, true);
    assert.equal(row.icon, notInterested?.icon);
    assert.notEqual(row.color, notInterested?.color);
    assert.equal(getDefaultDispositionLabel(ID), NAME);
    assert.equal(getDefaultDispositionColor(ID), row.color);
    assert.equal(new Set(DEFAULT_DISPOSITIONS.map((d) => d.id)).size, DEFAULT_DISPOSITIONS.length);
    assert.equal(new Set(DEFAULT_DISPOSITIONS.map((d) => d.name.toLowerCase())).size, DEFAULT_DISPOSITIONS.length);
  });

  it('is in KNOCK_STATUS_IDS', () => {
    assert.ok((KNOCK_STATUS_IDS as readonly string[]).includes(ID));
    assert.equal(isKnockStatus(ID), true);
  });

  it('merges into an existing Firestore list once, without duplicating by id or name', () => {
    const existing = DEFAULT_DISPOSITIONS.filter((d) => d.id !== ID);
    assert.equal(findMissingDefaultDispositions(existing).some((d) => d.id === ID), true);
    const merged = mergeMissingDefaultDispositions(existing);
    assert.equal(merged.filter((d) => d.id === ID).length, 1);
    assert.equal(mergeMissingDefaultDispositions(merged).length, merged.length);
  });

  it('knockCount counts it as a knock with its semantics unchanged', () => {
    assert.equal(isCountedKnock(ID), true);
    assert.deepEqual([...EXCLUDED_KNOCK_KEYS].sort(), ['already-has-solar', 'has-solar', 'shade-dq']);
    assert.deepEqual([...NON_KNOCK_KEYS].sort(), ['', 'assigned', 'available', 'claimed', 'my-targets', 'new', 'not-knocked', 'unassigned', 'unclaimed']);
    assert.equal(normalizeDispoKey(NAME, DEFAULT_DISPOSITIONS), ID);
    assert.equal(normalizeDispoKey(ID, DEFAULT_DISPOSITIONS), ID);
    const at = new Date(2026, 9, 6, 15);
    const lead = {
      id: 'lead-1',
      status: ID,
      disposition: NAME,
      dispositionedAt: at,
      dispositionHistory: [{ disposition: NAME, timestamp: at, userId: 'rep-1', userName: 'Rep' }],
    } as unknown as Lead;
    assert.equal(countKnocks([lead], DEFAULT_DISPOSITIONS, { userId: 'rep-1' }), 1);
    assert.equal(collectKnockEvents([lead], DEFAULT_DISPOSITIONS).length, 1);
  });

  it('is a conversation in Setter Stats without touching the not-interested column', () => {
    assert.deepEqual(setterStatusBuckets(ID), { conversations: 1, appointments: 0, sales: 0, notHome: 0, notInterested: 0 });
    assert.deepEqual(setterStatusBuckets('not-interested'), { conversations: 1, appointments: 0, sales: 0, notHome: 0, notInterested: 1 });
  });

  it('is a conversation in Mobile Stats', () => {
    assert.deepEqual(mobileStatusBuckets(ID), { conversations: 1, appointments: 0, sales: 0 });
  });

  it('leaves every other status bucket as it was', () => {
    const zero = { conversations: 0, appointments: 0, sales: 0, notHome: 0, notInterested: 0 };
    assert.deepEqual(setterStatusBuckets('not-home'), { ...zero, notHome: 1 });
    assert.deepEqual(setterStatusBuckets('interested'), { ...zero, conversations: 1 });
    assert.deepEqual(setterStatusBuckets('appointment'), { ...zero, conversations: 1, appointments: 1 });
    assert.deepEqual(setterStatusBuckets('sale'), { ...zero, conversations: 1, appointments: 1, sales: 1 });
    for (const status of ['go-back', 'house-for-sale', 'renter', 'dq-credit', 'shade-dq', 'claimed', 'unclaimed', '', undefined, null]) {
      assert.deepEqual(setterStatusBuckets(status), zero, String(status));
      assert.deepEqual(mobileStatusBuckets(status), { conversations: 0, appointments: 0, sales: 0 }, String(status));
    }
    // Mobile Stats never counted not-interested as a conversation; this change does not alter that.
    assert.deepEqual(mobileStatusBuckets('not-interested'), { conversations: 0, appointments: 0, sales: 0 });
    assert.deepEqual(mobileStatusBuckets('interested'), { conversations: 1, appointments: 0, sales: 0 });
    assert.deepEqual(mobileStatusBuckets('appointment'), { conversations: 1, appointments: 1, sales: 0 });
    assert.deepEqual(mobileStatusBuckets('sale'), { conversations: 1, appointments: 1, sales: 1 });
  });
});
