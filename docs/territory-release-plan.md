# Territory requests release: rules, indexes, webhook (DOCUMENT ONLY, nothing here is deployed)

## Rules: deploy `firestore.rules.release`, not `firestore.rules`
- `firestore.rules` is the tightened development ruleset. It differs from what is live (best-known live ruleset: 8cab5db3, Oct 17 2026, commit 014d33e, 256 lines) in many unrelated places. Deploying it would change dozens of live behaviours at once.
- `firestore.rules.release` = the live ruleset + exactly two blocks, inserted before the default-deny:
  `serverSettings/{docId}` (`allow read, write: if false`) and `territoryRequests/{id}` (own or admin read; create/update/delete false).
  `firestore.rules.release.diff` is the full diff against the live file (the only other change is a 4-line header comment).
- Before deploying, pull the actual live ruleset (Firebase console, Rules, or `firebase firestore:rules:get`) and diff it against `firestore.rules.release` minus the two blocks. If live moved on from 014d33e, re-apply the two blocks onto the real live file.
- `adminSettings/{docId}` stays `allow read: if signedIn()` in the release file (clients keep reading `schedulingManagerPhone`). The webhook is no longer in that doc once migrated.
- Tests: `RULES_FILE=firestore.rules.release` runs `tests/territory-requests-rules.test.ts` and `tests/server-settings-rules.test.ts` against the release file.

## Indexes
- Deploy plan: `firebase deploy --only firestore:indexes` (NO `--force`; `--force` would delete live indexes that are not in the file).
- Adds two composite indexes on `territoryRequests`: (status ASC, createdAt DESC) for the admin review list, (requesterUid ASC, createdAt DESC) for a rep's own list. The cap count (`requesterUid ==`, `status in`) needs no composite index.
- Index builds are asynchronous; wait for READY before releasing the app UI.

## Webhook move (Admin SDK only; Evan rotates the webhook)
1. Deploy rules + Vercel. The server reads env, then `serverSettings/notifications`, then the legacy `adminSettings/global.notificationWebhook`, so nothing breaks before migration.
2. Dry run: `node scripts/notification-webhook-migration/run.mjs` (read-only, masked tails only).
3. Copy: `NOTIFICATION_WEBHOOK_MIGRATION_CONFIRM=yes node scripts/notification-webhook-migration/run.mjs --commit`; then add `--remove-legacy` to delete the legacy field after verifying the copy.
4. Evan rotates the Discord webhook (the old value was readable by every signed-in rep) and sets the new one in Admin settings (POST `/api/admin/settings`, `notificationWebhook`), which writes `serverSettings/notifications` only and never echoes it.
