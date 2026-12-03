import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SETTINGS_READ_TIMEOUT_MS,
  fallbackOnTimeout,
} from '../../app/components/SchedulingManagerCallButton';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('SchedulingManagerCallButton settings read is bounded', () => {
  it('exports an 8 s bound and shows the not-set note when the read hangs', async () => {
    assert.equal(SETTINGS_READ_TIMEOUT_MS, 8_000);
    const src = read('app/components/SchedulingManagerCallButton.tsx');
    assert.match(src, /getAdminSettingsAsync/);
    assert.match(src, /fallbackOnTimeout\(getAdminSettingsAsync\(\), null\)/);
    assert.match(src, /SCHEDULING_MANAGER_NO_NUMBER_NOTE/);
    const t0 = Date.now();
    const value = await fallbackOnTimeout(new Promise<string>(() => {}), 'timed-out', 30);
    assert.equal(value, 'timed-out');
    assert.ok(Date.now() - t0 < 200, 'the bound cut the hung read off');
  });

  it('a successful or failed read beats the timeout, and a failure falls back like a timeout', async () => {
    assert.equal(await fallbackOnTimeout(Promise.resolve('ok'), 'timed-out', 200), 'ok');
    assert.equal(await fallbackOnTimeout(Promise.reject(new Error('denied')), 'timed-out', 200), 'timed-out');
  });
});

describe('Save Changes no longer claims Send still works during pending field work', () => {
  it('the stale "You can still send the scheduling information" copy is gone', () => {
    const src = read('app/components/LeadEditorModal.tsx');
    assert.doesNotMatch(src, /You can still send the scheduling information/);
    assert.match(src, /before editing contact details or sending to the Scheduling Manager/);
    // Send is blocked the same way, before the key is minted.
    const start = src.indexOf('const handleSendInfo = async () => {');
    const begin = src.indexOf('sendIntents.current.begin(', start);
    const block = src.indexOf('pendingFieldWork', start);
    assert.ok(block > 0 && begin > block, 'the pending-work block sits before the key is minted');
  });
});
