# A-08 plan: land `sameField` on live rules (DOCUMENT ONLY — no rules change in this PR)

## The bug
Live `ownerLeadUpdate` still uses `unchangedOrMissing()` for `claimedBy`, `assignedTo`, and `territoryId`. That helper treats a **removed** field as unchanged. So a setter who owns a lead through `assignedTo` can `setDoc` the lead without `claimedBy` and wipe another rep's claim, or drop `assignedTo` / `territoryId` and orphan the lead.

Evidence (from the original territory QA): `tests/territory-qa/territory-rules.test.ts` › `BUG-A08`. Against live / `firestore.rules.release` (still `unchangedOrMissing`) those writes are allowed. Against main's development `firestore.rules` they are already denied.

## What is already on main (do not redeploy the whole dev file)
`firestore.rules` already replaces `unchangedOrMissing` in `ownerLeadUpdate` with `sameField`:

```
function sameField(f) {
  return (f in request.resource.data)
    ? (f in resource.data && request.resource.data[f] == resource.data[f])
    : !(f in resource.data);
}

function ownerLeadUpdate() {
  return (leadIsClaimedByMe() || leadIsAssignedToMe() || leadIsManualByMe())
    && (sameField("claimedBy") || (!('claimedBy' in request.resource.data) && resource.data.claimedBy == uid()))
    && sameField("assignedTo")
    && sameField("territoryId")
    && approvedActive()
    && ownerGpsOk();
}
```

`sameField` requires the field to keep the same presence and value. A rep may still drop **their own** `claimedBy`. They cannot drop someone else's claim, or their `assignedTo` / `territoryId`, with a full `setDoc`. `BUG-A08` on main already expects `{ dropOtherRepsClaim: 'deny', dropOwnAssignmentAndTerritory: 'deny' }`.

The 2026-12-02 web release deliberately did **not** ship this. `firestore.rules.release` was live ruleset `33b81fcb` plus only `serverSettings` and `territoryRequests`. Deploying development `firestore.rules` would also land #171 / #187 and other lead-update tightenings, which can break older installed builds.

## How to ship it later (separate rules PR, after Charles reviews)
1. Start from the **current live** ruleset (today `9e09857a`, which is the 12/02 release file), not from development `firestore.rules`.
2. Add only the `sameField` helper and the `ownerLeadUpdate` swap above. No other rules. Diff the result against live; the diff should be this block and nothing else.
3. Do not copy the rest of development `firestore.rules`.
4. Emulator: run `tests/territory-qa/territory-rules.test.ts` and `tests/firestore-rules.test.ts` against the new file (`RULES_FILE=...`). `BUG-A08` must flip to deny. Re-check the expression budget (the comment in `firestore.rules` already avoids `diff()` here for that reason). Confirm a rep can still clear their own claim.
5. Client audit (no behavior change expected after #215): territory assign/transfer/delete already go through `/api/territory-management` (Admin SDK). Remaining client lead updates (editor fills, knocks) must not omit `claimedBy` / `assignedTo` / `territoryId` on an owner `setDoc`. If any path still does a full `setDoc` of a lead, switch it to `updateDoc` of the fields that changed, or keep those three fields in the document.
6. Deploy only that rules file, with Charles's approval, as `firebase deploy --only firestore:rules`. No `--force`. Re-diff the deployed ruleset against the PR file. Indexes and Vercel are unrelated and should not ship with this.

## Out of scope here
This follow-up PR does not touch `firestore.rules`, `firestore.rules.release`, or any Firebase project. The plan is documentation only until Charles opens a rules change.
