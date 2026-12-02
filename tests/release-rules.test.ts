import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Static guard for the release candidate. Behaviour is covered by territory-requests-rules.test.ts and
// server-settings-rules.test.ts, which run against this file with RULES_FILE=firestore.rules.release (emulator).
const LIVE = readFileSync(new URL('./fixtures/live-33b81fcb.rules', import.meta.url), 'utf8');
const RELEASE = readFileSync(new URL('../firestore.rules.release', import.meta.url), 'utf8');
const ADDED_START = '    // ====================== SERVER SETTINGS (added by the territory-requests release) ======================';
const DEFAULT_DENY = '    // ====================== DEFAULT DENY (critical security rule) ======================';

describe('release rules candidate', () => {
  it('the live fixture is the deployed ruleset 33b81fcb (= cbedbfd)', () => {
    assert.equal(createHash('sha256').update(LIVE).digest('hex'), 'c75865b8ebbc55701470a0344b63546a3b6c4bc5cda3676f92df672f343860ce');
  });
  it('is the live ruleset plus exactly the serverSettings and territoryRequests blocks, nothing else', () => {
    const noHeader = RELEASE.split('\n').filter((l, i) => !(i < 5 && l.startsWith('//'))).join('\n');
    const start = noHeader.indexOf(ADDED_START), end = noHeader.indexOf(DEFAULT_DENY);
    assert.ok(start > 0 && end > start);
    assert.equal(noHeader.slice(0, start) + noHeader.slice(end), LIVE);
    const added = noHeader.slice(start, end);
    assert.deepEqual([...added.matchAll(/match (\/[^ ]+)/g)].map((m) => m[1]), ['/serverSettings/{docId}', '/territoryRequests/{requestId}']);
    assert.match(added, /match \/serverSettings\/\{docId\} \{\s+allow read, write: if false;/);
    assert.match(added, /allow create, update, delete: if false;/);
  });
  it('adds no helper functions and no new clauses to an existing match block', () => {
    const noHeader = RELEASE.split('\n').filter((l, i) => !(i < 5 && l.startsWith('//'))).join('\n');
    const added = noHeader.slice(noHeader.indexOf(ADDED_START), noHeader.indexOf(DEFAULT_DENY));
    assert.equal(/function /.test(added), false);
  });
});
