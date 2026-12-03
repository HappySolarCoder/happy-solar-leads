import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  schedulingManagerTelDigits,
  schedulingManagerTelHref,
  isDemoOrTestAccount,
  schedulingManagerCallState,
  DEMO_SCHEDULING_MANAGER_NOTE,
  UNSET_SCHEDULING_MANAGER_NOTE,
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

describe('demo / TEST scheduling-manager state', () => {
  it('matches the #215 flags (isTestAccount, testData, team TEST) and the shared extras', () => {
    assert.equal(isDemoOrTestAccount(null), false);
    assert.equal(isDemoOrTestAccount({ id: 'rep', email: 'a@happysolar.com', team: 'Rochester' }), false);
    assert.equal(isDemoOrTestAccount({ id: 'd633', isTestAccount: true, team: 'TEST' }), true);
    assert.equal(isDemoOrTestAccount({ id: 'x', testData: true }), true);
    assert.equal(isDemoOrTestAccount({ id: 'x', team: 'TEST' }), true);
    assert.equal(isDemoOrTestAccount({ id: 'x', team: 'test' }), true);
    assert.equal(isDemoOrTestAccount({ id: 'user-test-7' }), true);
    assert.equal(isDemoOrTestAccount({ id: 'x', email: 'reviewer@test.com' }), true);
    assert.equal(isDemoOrTestAccount({ id: 'x', isTest: true }), true);
    assert.equal(isDemoOrTestAccount({ id: 'x', accountType: 'test' }), true);
  });

  it('shows the demo note and never a tel: link, even if a phone were present', () => {
    const state = schedulingManagerCallState({ ready: true, isDemo: true, phone: '(555) 010-0123' });
    assert.deepEqual(state, { kind: 'demo', message: DEMO_SCHEDULING_MANAGER_NOTE, href: null });
    assert.equal(state.kind === 'demo' && state.href, null);
  });

  it('keeps the not-set note for a real account with no number, and a tel: link when a number is set', () => {
    assert.deepEqual(schedulingManagerCallState({ ready: false, isDemo: false, phone: null }), { kind: 'loading' });
    assert.deepEqual(schedulingManagerCallState({ ready: true, isDemo: false, phone: '' }), {
      kind: 'unset', message: UNSET_SCHEDULING_MANAGER_NOTE, href: null,
    });
    assert.deepEqual(schedulingManagerCallState({ ready: true, isDemo: false, phone: '(555) 010-0123' }), {
      kind: 'call', href: 'tel:5550100123',
    });
  });
});
