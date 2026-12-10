# Territory requests release: rules, indexes, webhook (DOCUMENT ONLY, nothing here is deployed)

Evidence of what is live (read-only checks, 2026-12-02): `/workspace/pr212-qa/evidence/rules/live-readonly-findings-20261202.md`.

## Rules: deploy `firestore.rules.release`, not `firestore.rules`
- LIVE ruleset: `33b81fcb` (created 2026-10-17 8:41 AM AZ), byte-identical to `cbedbfd` (#165). It is NOT 014d33e. The #171 and #187 rules are not live.
- `firestore.rules` (main) is the development ruleset: live + #171 + #187 + more (756 lines vs 441 live). Deploying it would change dozens of live behaviours at once, so it is left alone.
- `firestore.rules.release` = `tests/fixtures/live-33b81fcb.rules` (sha256 c75865b8...60ce) + exactly two blocks inserted before the default-deny, + a 5-line header comment.
  `firestore.rules.release.diff` is the full diff against the live file (19 added lines, 0 removed). `tests/release-rules.test.ts` proves "live + these two blocks, nothing else".
  1. `serverSettings/{docId}`: `allow read, write: if false`. Why: the notification webhook moves here (Admin SDK only). The default-deny would already block clients, but the explicit block documents it and keeps the rules test honest.
  2. `territoryRequests/{requestId}`: read own (`approvedActive()` and `requesterUid == uid()`) or admin; create/update/delete false. Why: creation moves behind POST `/api/territory-requests` (cap 3 needs a transaction, which rules cannot do). The native request screen lists the requester's own requests via GET `/api/territory-requests?mine=1` (bearer, limit 20, newest first) and no longer reads Firestore from `app/mobile/territories/`. The admin review screen still uses the admin GET. Rules still allow a requester to read their own docs if an older client does so.
- #171 and #187 pieces deliberately NOT included. Each was checked against what the new builds do on the client:
  - `fieldKnockEvents` deny-all (#187): written only by `/api/field/dispo` through the Admin SDK; the live default-deny already blocks clients. Not needed.
  - Field ownership by territory / counts-only knocks (#187) and dispositions without GPS (#171): these change rep knock/disposition updates. Territory create/transfer/undo/restore run through `/api/territory-management` (Admin SDK) and the new request flow through `/api/territory-requests`, so no new client lead write exists. Not needed.
  - Dispo notes / GPS / contact-fill / photo helpers (#171): not touched by these builds. Not needed.
- Before deploying, re-pull the live ruleset and confirm it is still 33b81fcb.
- Clients keep reading `schedulingManagerPhone` from `adminSettings/global` (live rule: `approvedActive() && !isTest()`), which no longer holds the webhook after migration.
- Tests: `RULES_FILE=firestore.rules.release` runs `tests/territory-requests-rules.test.ts` and `tests/server-settings-rules.test.ts` against the release file (emulator). `tests/firestore-rules.test.ts` asserts main's tightened matrix, so it is skipped when `RULES_FILE` is set.

## Indexes (additive)
- `firestore.indexes.json` is the UNION of live (29 READY) and the composite indexes from main plus the two territoryRequests indexes: 33 indexes. `leads` (lat ASC) is omitted: the Firestore API rejects single-field composites ("not necessary, use single field index controls"); automatic single-field indexes already cover `lat`. `firestore.indexes.release.diff` is the diff against the live list (0 removed). `tests/indexes-additive.test.ts` fails if any live index is missing from the file, and fails if a single-field composite is added.
- Added vs live (4): `leads` (claimedBy ASC, createdAt DESC); `fieldSyncReports` (reasonCode ASC, createdAt DESC); `territoryRequests` (status ASC, createdAt DESC) for the admin list; `territoryRequests` (requesterUid ASC, createdAt DESC) for a rep's own list. The 24 live-only indexes (19 powerline_leads, 2 powerline_call_history, 3 leads) are kept so a deploy offers no deletes.
- Deploy plan: `firebase deploy --only firestore:indexes` (NEVER `--force`). If the CLI prompts to delete anything, answer no and stop. Builds are async; wait for READY before the UI ships.
- The request cap query (`requesterUid ==`, `status in`) needs no composite index.

## Webhook move (Admin SDK only; Evan rotates the webhook)
`adminSettings/global.notificationWebhook` is confirmed present in prod and readable by every approved rep under the live rules.
1. Deploy `firestore.rules.release` together with `firestore.indexes.json` (additive, never `--force`), then Vercel. The server reads env, then `serverSettings/notifications`, then the legacy `adminSettings/global.notificationWebhook`, so nothing breaks before migration. The legacy webhook stays readable by every approved rep until `migrate --remove-legacy` AND Evan rotates it.
2. Dry run: `node scripts/notification-webhook-migration/run.mjs` (read-only, masked tails only).
3. Copy: `NOTIFICATION_WEBHOOK_MIGRATION_CONFIRM=yes node scripts/notification-webhook-migration/run.mjs --commit`; then add `--remove-legacy` to delete the legacy field after verifying the copy.
4. Evan rotates the Discord webhook (the old value was readable by reps) and sets the new one in Admin settings (POST `/api/admin/settings`, `notificationWebhook`), which writes `serverSettings/notifications` only and never echoes it.
