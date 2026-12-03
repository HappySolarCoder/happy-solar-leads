import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEMO_SCHEDULING_MANAGER_NOTE,
  isDemoOrTestAccount,
} from '../../app/utils/schedulingManagerTel.ts';
import SchedulingManagerCallPrompt, {
  SCHEDULING_CALL_PROMPT_CLOSE,
  SCHEDULING_CALL_PROMPT_TITLE,
  shouldOpenSchedulingCallPrompt,
} from '../../app/components/SchedulingManagerCallPrompt.tsx';

function render(props: { open: boolean; isDemo?: boolean }) {
  return renderToStaticMarkup(
    createElement(SchedulingManagerCallPrompt, { ...props, onClose: () => {} }),
  );
}

describe('shouldOpenSchedulingCallPrompt', () => {
  it('opens only after a confirmed successful send', () => {
    assert.equal(shouldOpenSchedulingCallPrompt('ok'), true);
    assert.equal(shouldOpenSchedulingCallPrompt('error'), false);
    assert.equal(shouldOpenSchedulingCallPrompt('ambiguous'), false);
  });
});

describe('SchedulingManagerCallPrompt (native)', () => {
  it('renders nothing when closed', () => {
    assert.equal(render({ open: false }), '');
  });

  it('shows Close and the demo note with no tel: link for a demo account', () => {
    const html = render({ open: true, isDemo: true });
    assert.match(html, new RegExp(SCHEDULING_CALL_PROMPT_TITLE));
    assert.match(html, /role="dialog"/);
    assert.match(html, new RegExp(DEMO_SCHEDULING_MANAGER_NOTE));
    assert.equal(html.includes('href="tel:'), false);
    assert.match(html, new RegExp(`>${SCHEDULING_CALL_PROMPT_CLOSE}<`));
  });
});

describe('isDemoOrTestAccount', () => {
  it('matches isTestAccount, testData, and team TEST', () => {
    assert.equal(isDemoOrTestAccount({ isTestAccount: true }), true);
    assert.equal(isDemoOrTestAccount({ testData: true }), true);
    assert.equal(isDemoOrTestAccount({ team: 'TEST' }), true);
    assert.equal(isDemoOrTestAccount({ id: 'rep-1', email: 'o@example.test' }), false);
  });
});
