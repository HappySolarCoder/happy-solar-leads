import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FALLBACK_SCHEDULING_MANAGER_PHONE,
  SCHEDULING_MANAGER_FALLBACK_ENABLED,
  SCHEDULING_MANAGER_NO_NUMBER_NOTE,
  schedulingManagerE164,
  schedulingManagerTelDigits,
  schedulingManagerTelHref,
} from '../app/utils/schedulingManagerTel.ts';

describe('scheduling manager tel (one shared helper, one switch)', () => {
  it('the fallback switch is off: a blank or unreadable setting gives no number', () => {
    assert.equal(SCHEDULING_MANAGER_FALLBACK_ENABLED, false);
    for (const v of [null, undefined, '', '   ', 'not-a-phone']) {
      assert.equal(schedulingManagerTelDigits(v as never), '', String(v));
      assert.equal(schedulingManagerTelHref(v as never), null, String(v));
    }
    assert.equal(schedulingManagerTelHref('555-0100'), null, 'never dials a different number than the one set');
  });

  it('the historical number is still reachable only by passing it explicitly (what flipping the switch does)', () => {
    assert.equal(FALLBACK_SCHEDULING_MANAGER_PHONE, '(716) 272-9889');
    assert.equal(schedulingManagerTelHref('', FALLBACK_SCHEDULING_MANAGER_PHONE), 'tel:+17162729889');
  });

  it('formats a configured number without dropping a country code', () => {
    assert.equal(schedulingManagerTelDigits('(555) 010-0123'), '5550100123');
    assert.equal(schedulingManagerTelDigits('+1 (555) 010-0123'), '15550100123');
    assert.equal(schedulingManagerTelHref('(555) 010-0123'), 'tel:+15550100123');
    assert.equal(schedulingManagerE164('+44 20 7946 0958'), '+442079460958');
  });

  it('the exact note text', () => {
    assert.equal(SCHEDULING_MANAGER_NO_NUMBER_NOTE, 'Scheduling Manager number not set, ask an admin.');
  });
});
