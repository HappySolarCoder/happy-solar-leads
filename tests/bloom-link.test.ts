import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveBloomUrl } from '../app/utils/bloom.ts';

describe('Open Bloom link', () => {
  it('defaults to bloom.happyslr.com', () => {
    assert.equal(resolveBloomUrl(undefined), 'https://bloom.happyslr.com');
    assert.equal(resolveBloomUrl(''), 'https://bloom.happyslr.com');
    assert.equal(resolveBloomUrl('   '), 'https://bloom.happyslr.com');
  });

  it('accepts an https override and refuses anything else', () => {
    assert.equal(resolveBloomUrl('https://bloom-preview.example.test/app'), 'https://bloom-preview.example.test/app');
    for (const bad of ['http://bloom.example.test', 'javascript:alert(1)', 'data:text/html,x', 'not a url', 'https://user:pw@bloom.example.test']) {
      assert.equal(resolveBloomUrl(bad), 'https://bloom.happyslr.com', bad);
    }
  });

  it('the menu link is for every user, opens a new tab with noopener, and is pinned in the header', () => {
    const menu = readFileSync(new URL('../app/components/AppMenu.tsx', import.meta.url), 'utf8');
    const at = menu.indexOf('href={BLOOM_URL}');
    const link = menu.slice(menu.lastIndexOf('<a', at), menu.indexOf('</a>', at));
    assert.match(link, /target="_blank"/);
    assert.match(link, /rel="noopener noreferrer"/);
    assert.doesNotMatch(link, /canManageUsers|canAssignLeads|canSeeAllLeads/);
    assert.ok(menu.indexOf('href={BLOOM_URL}') < menu.indexOf('{/* Menu Items */}'), 'in the header, above the scrolling list');
    assert.doesNotMatch(menu, /router\.push\([^)]*bloom/i, 'never replaces the Raydar view');
  });
});
