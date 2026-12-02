import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEDULING_MANAGER_NO_NUMBER_NOTE,
  schedulingManagerE164,
  schedulingManagerTelDigits,
  schedulingManagerTelHref,
} from '../app/utils/schedulingManagerTel.ts';

describe('scheduling manager tel (one shared helper, no built-in number)', () => {
  it('a blank or unreadable setting gives no number', () => {
    for (const v of [null, undefined, '', '   ', 'not-a-phone']) {
      assert.equal(schedulingManagerTelDigits(v as never), '', String(v));
      assert.equal(schedulingManagerTelHref(v as never), null, String(v));
    }
    assert.equal(schedulingManagerTelHref('555-0100'), null, 'never dials a different number than the one set');
  });

  it('the old built-in number is gone from the helper and its exports', async () => {
    const mod = await import('../app/utils/schedulingManagerTel.ts') as Record<string, unknown>;
    assert.equal('FALLBACK_SCHEDULING_MANAGER_PHONE' in mod, false);
    assert.equal('SCHEDULING_MANAGER_FALLBACK_ENABLED' in mod, false);
    const { readFileSync } = await import('node:fs');
    assert.equal(/272.?9889/.test(readFileSync(new URL('../app/utils/schedulingManagerTel.ts', import.meta.url), 'utf8')), false);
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
