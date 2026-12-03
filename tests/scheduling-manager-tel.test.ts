import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  schedulingManagerTelDigits,
  schedulingManagerTelHref,
} from '../app/utils/schedulingManagerTel.ts';

describe('scheduling manager tel digits', () => {
  it('returns empty when the number is missing or not dialable; there is no fallback', () => {
    assert.equal(schedulingManagerTelDigits(null), '');
    assert.equal(schedulingManagerTelDigits(undefined), '');
    assert.equal(schedulingManagerTelDigits(''), '');
    assert.equal(schedulingManagerTelDigits('   '), '');
    assert.equal(schedulingManagerTelDigits('not-a-phone'), '');
    assert.equal(schedulingManagerTelHref(null), null);
    assert.equal(schedulingManagerTelHref(''), null);
    assert.equal(schedulingManagerTelHref('123'), null);
  });

  it('strips formatting without dropping a country code', () => {
    assert.equal(schedulingManagerTelDigits('(555) 010-0123'), '5550100123');
    assert.equal(schedulingManagerTelDigits('+1 (555) 010-0123'), '15550100123');
    assert.equal(schedulingManagerTelHref('(555) 010-0123'), 'tel:5550100123');
    assert.equal(schedulingManagerTelHref('+1 (555) 010-0123'), 'tel:15550100123');
  });
});
