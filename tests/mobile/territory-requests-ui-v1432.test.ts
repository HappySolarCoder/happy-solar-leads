import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_REQUEST_NAME,
  buildRequestFields,
  requesterStatus,
  validateRequestPolygon,
} from '../../app/utils/territoryRequests.ts';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const square = (d = 0.01) => [{ lat: 43, lng: -77 }, { lat: 43 + d, lng: -77 }, { lat: 43 + d, lng: -77 + d }, { lat: 43, lng: -77 + d }];

describe('request fields the server builds (the app never writes the document itself)', () => {
  it('has exactly the keys the rules allow, pending, and nothing server-owned', () => {
    const doc = buildRequestFields({ requesterUid: 'u1', requesterName: 'Riley', name: '  Maple  ', note: ' hi ', polygon: square() });
    assert.deepEqual(Object.keys(doc).sort(), ['name', 'note', 'polygon', 'requesterName', 'requesterUid', 'status']);
    assert.equal(doc.status, 'pending');
    assert.equal(doc.name, 'Maple');
    assert.equal(doc.note, 'hi');
    for (const forbidden of ['decidedAt', 'decidedBy', 'denyReason', 'territoryId', 'createdAt']) assert.equal(forbidden in doc, false);
  });
  it('leaves note out when empty, caps the name, and refuses blank names and bad areas', () => {
    assert.equal('note' in buildRequestFields({ requesterUid: 'u', requesterName: 'R', name: 'A', note: '  ', polygon: square() }), false);
    assert.equal(buildRequestFields({ requesterUid: 'u', requesterName: 'R', name: 'x'.repeat(200), polygon: square() }).name.length, MAX_REQUEST_NAME);
    assert.throws(() => buildRequestFields({ requesterUid: 'u', requesterName: 'R', name: ' ', polygon: square() }), /name/);
    assert.throws(() => validateRequestPolygon(square(0.5)), /too large/);
    assert.throws(() => validateRequestPolygon([{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, { lat: 0, lng: 1 }, { lat: 1, lng: 0 }]), /cross|itself/i);
  });
  it('the internal approving state reads as pending to a rep', () => {
    assert.equal(requesterStatus('approving'), 'pending');
    assert.equal(requesterStatus('approved'), 'approved');
    assert.equal(requesterStatus('denied'), 'denied');
    assert.equal(requesterStatus(undefined), 'pending');
  });
});

describe('where the entry points live', () => {
  const more = read('app/mobile/more/page.tsx');
  it('Request a territory is in the workspace menu for every role', () => {
    const at = more.indexOf('Request a territory');
    assert.ok(at > 0);
    const gateBefore = more.slice(0, at);
    // Not inside the manager-only or admin-only spreads.
    assert.ok(gateBefore.lastIndexOf('canAssignLeads(user.role)') < gateBefore.lastIndexOf('const links = ['));
  });
  it('the review tile and badge are admin-only', () => {
    assert.match(more, /\.\.\.\(isAdmin\s*\?\s*\[[\s\S]*?Territory requests/);
    assert.match(more, /usePendingRequestCount\(loadPendingRequests, isAdmin\)/);
  });
  it('the territory-request pages do not need the all-leads provider (it is not mounted on those paths)', () => {
    for (const f of ['request/page.tsx', 'requests/page.tsx']) assert.doesNotMatch(read(`app/mobile/territories/${f}`), /useMobileData/);
  });
  it('the review API call is the only authority: 403 text is shown by the screen', () => {
    assert.match(read('app/mobile/territories/requests/model.ts'), /\/api\/territory-requests\?status=pending&limit=50/);
    assert.match(read('app/mobile/territories/requests/RequestReviewScreen.tsx'), /setError\(e instanceof Error/);
  });
  it('requesters create through POST /api/territory-requests, never straight to Firestore (client create is denied in rules)', () => {
    const model = read('app/mobile/territories/requests/model.ts');
    assert.match(model, /createRequestOnServer\(input, \{ token \}\)/);
    assert.doesNotMatch(model, /setDoc|addDoc|updateDoc|deleteDoc|serverTimestamp/);
    assert.match(model, /limit\(MY_REQUESTS_LIMIT\)/);
    assert.match(model, /where\("requesterUid", "==", user\.id\)/);
  });
  it('the screen has no "Pull to retry" text; the list error has a Try again control', () => {
    const screen = read('app/mobile/territories/requests/RequestTerritoryScreen.tsx');
    assert.doesNotMatch(screen, /Pull to retry/i);
    assert.match(screen, /Try again/);
    assert.doesNotMatch(screen, /permission-denied/);
  });
  it('the screen checks offline before sending and saves the attempt before the request goes out', () => {
    const screen = read('app/mobile/territories/requests/RequestTerritoryScreen.tsx');
    assert.ok(screen.indexOf('navigator.onLine === false') < screen.indexOf('beginAttempt('));
    assert.ok(screen.indexOf('beginAttempt(') < screen.indexOf('await api.create('));
  });
});
