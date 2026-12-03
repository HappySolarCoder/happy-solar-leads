import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEMO_SCHEDULING_MANAGER_NOTE,
  UNSET_SCHEDULING_MANAGER_NOTE,
  isDemoOrTestAccount,
  schedulingManagerCallState,
  schedulingManagerTelHref,
} from '../app/utils/schedulingManagerTel.ts';
import SchedulingManagerCallPrompt, {
  SCHEDULING_CALL_PROMPT_CALL,
  SCHEDULING_CALL_PROMPT_CLOSE,
  SCHEDULING_CALL_PROMPT_TITLE,
  shouldOpenSchedulingCallPrompt,
} from '../app/components/SchedulingManagerCallPrompt.tsx';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function render(open: boolean, call: ReturnType<typeof schedulingManagerCallState>) {
  return renderToStaticMarkup(
    createElement(SchedulingManagerCallPrompt, { open, call, onClose: () => {} }),
  );
}

describe('shouldOpenSchedulingCallPrompt', () => {
  it('opens only after a confirmed successful send', () => {
    assert.equal(shouldOpenSchedulingCallPrompt('ok'), true);
    assert.equal(shouldOpenSchedulingCallPrompt('error'), false);
    assert.equal(shouldOpenSchedulingCallPrompt('ambiguous'), false);
  });
});

describe('LeadEditorModal send vs save path', () => {
  const src = readFileSync(join(root, 'app/components/LeadEditorModal.tsx'), 'utf8');
  const saveStart = src.indexOf('const handleSave');
  const sendStart = src.indexOf('const handleSendInfo');
  const save = src.slice(saveStart, sendStart);
  const send = src.slice(sendStart, src.indexOf('const schedulingCall'));

  it('keeps Save Changes as save-only: it does not post the Discord alert', () => {
    assert.match(src, /\{isSaving \? 'Saving\.\.\.' : 'Save Changes'\}/);
    assert.equal(save.includes('postDiscordNotification'), false);
    assert.match(save, /updateLeadAsync/);
  });

  it('fires the Discord alert only from Send Info to Scheduling Manager', () => {
    assert.match(src, /\{isSending \? 'Sending\.\.\.' : 'Send Info to Scheduling Manager'\}/);
    assert.equal(send.includes('postDiscordNotification'), true);
    assert.equal(send.includes("kind: 'scheduling'"), true);
    assert.equal(send.includes('shouldOpenSchedulingCallPrompt'), true);
  });
});

describe('SchedulingManagerCallPrompt', () => {
  it('renders nothing when closed', () => {
    const call = schedulingManagerCallState({ ready: true, isDemo: false, phone: '(555) 010-0123' });
    assert.equal(render(false, call), '');
  });

  it('shows a tel: call button and Close after a successful send', () => {
    const href = schedulingManagerTelHref('(555) 010-0123');
    assert.equal(href, 'tel:5550100123');
    const call = schedulingManagerCallState({ ready: true, isDemo: false, phone: '(555) 010-0123' });
    const html = render(true, call);
    assert.match(html, new RegExp(SCHEDULING_CALL_PROMPT_TITLE));
    assert.match(html, /role="dialog"/);
    assert.equal(html.includes(`href="${href}"`), true);
    assert.match(html, new RegExp(SCHEDULING_CALL_PROMPT_CALL));
    assert.match(html, new RegExp(`>${SCHEDULING_CALL_PROMPT_CLOSE}<`));
    assert.equal(html.includes(UNSET_SCHEDULING_MANAGER_NOTE), false);
    assert.equal(html.includes(DEMO_SCHEDULING_MANAGER_NOTE), false);
  });

  it('shows the not-set note and no tel: link when the number is missing', () => {
    const call = schedulingManagerCallState({ ready: true, isDemo: false, phone: '' });
    const html = render(true, call);
    assert.match(html, new RegExp(UNSET_SCHEDULING_MANAGER_NOTE));
    assert.equal(html.includes('href="tel:'), false);
    assert.equal(html.includes('7162729889'), false);
    assert.match(html, new RegExp(`>${SCHEDULING_CALL_PROMPT_CLOSE}<`));
  });

  it('shows the demo state and no tel: link for demo accounts', () => {
    const call = schedulingManagerCallState({ ready: true, isDemo: true, phone: '(555) 010-0123' });
    const html = render(true, call);
    assert.match(html, new RegExp(DEMO_SCHEDULING_MANAGER_NOTE));
    assert.equal(html.includes('href="tel:'), false);
    assert.equal(html.includes('data-testid="scheduling-demo-note"'), true);
    assert.match(html, new RegExp(`>${SCHEDULING_CALL_PROMPT_CLOSE}<`));
  });
});

describe('isDemoOrTestAccount (shared with #217)', () => {
  it('detects isTestAccount, testData, and team TEST', () => {
    assert.equal(isDemoOrTestAccount({ isTestAccount: true }), true);
    assert.equal(isDemoOrTestAccount({ testData: true }), true);
    assert.equal(isDemoOrTestAccount({ team: 'TEST' }), true);
    assert.equal(isDemoOrTestAccount({ team: 'test' }), true);
    assert.equal(isDemoOrTestAccount({ email: 'demo@test.com' }), true);
    assert.equal(isDemoOrTestAccount({ id: 'user-test-1', email: 'a@example.com' }), true);
    assert.equal(isDemoOrTestAccount({ team: 'Buffalo', email: 'rep@happysolar.com' }), false);
    assert.equal(isDemoOrTestAccount(null), false);
  });
});
