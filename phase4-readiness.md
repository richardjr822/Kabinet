# Kabinet Phase 4 acceptance and release

**15 December 2026, Manila · Ready for approval review.** Phase 3 is still live. No production backup, migration, provider setup, deployment or live model call was performed. Authorization for a release does not imply permission to send a live prompt, provision anything or restore production data.

## Verified baseline

Read-only Wrangler checks found Worker `personal-workspace-organizer` at `47c22083-ebaa-4058-8849-9bd93ceda826` with 100% of traffic. Binding `DB` matched the existing `personal-workspace` database UUID in [wrangler.jsonc](./wrangler.jsonc). Its applied migration names matched 0001–0012 in order. Only [0013_assistant.sql](./migrations/0013_assistant.sql) was pending. Reviewed SHA-256 is `C33B6D1E3F0CA7225D152CA8AD39DF9B4740A6D90FF7F29CABEBD931CDCE0000`.

The active version had the expected Access, owner, D1, Queue and VAPID binding names. No local bypass, AI or email binding was present. The reminder queue reported one producer and one consumer, both the expected Worker. Signed-out GETs to the root, manifest, push script, workspace data and Assistant API redirected to Access. These probes do not verify the complete Access policy, an authenticated session, Cron execution, queue health or physical push delivery.

## Reproduce local acceptance

Use Node 24 and the locked dependencies in the project root. Clear the two email build variables in this process. Stop on any nonzero exit.

```powershell
$env:KABINET_EMAIL_FROM = $null
$env:KABINET_EMAIL_DESTINATION = $null
npm.cmd run typecheck
npm.cmd run build
node --test --test-concurrency=3 tests/*.test.mjs
node scripts/measure-assistant.mjs
.\node_modules\.bin\wrangler.cmd deploy --dry-run --keep-vars
node scripts/assistant-acceptance.mjs
```

The [browser harness](./scripts/assistant-acceptance.mjs) runs the built client and Worker on `http://127.0.0.1:5194/?view=assistant`. Use separate normal and private profiles. It signs local requests, seeds disposable D1 and intercepts outbound requests. The OpenAI labels here represent two stubs. Stop with Ctrl+C. Restarting creates a fresh fixture. Never expose the harness to the network or connect it to persistent storage.

| Check | Observed result |
| --- | --- |
| Build and migration | Typecheck, production build, 72 tests and dry run passed. One run hit an Undici bad-port error on a Miniflare pagination test. The full rerun passed with no skips. Dry run used the generated server configuration and reported 257.01 KiB gzip. |
| Upgrade and failure safety | The synthetic Phase 3 export passed checksum, schema, integrity, foreign keys, ordered row fingerprints and reminder view checks through 0013. A wrong checksum was rejected. Temporary D1 also upgraded populated Phase 3 state. Forced history failure left no partial move, reminder, chat or recovery write. |
| Browsers | Tested at 1440 × 900 and 390 × 844, with a further 320 × 680 recovery check. Loading, empty search and recovery, provider error, truncated provider response and a browser stream ending mid-message were exercised. The interrupted draft stayed available. |
| Calendar and reminders | Select Draft work in Move session. Send `2030-06-01T12:30` to exercise the recurring lunch conflict, then `2030-06-01T14:00`. The second profile showed 2 PM and the original 5 PM task deadline. Moving to ten minutes from the Manila clock produced one in-app alert with the default 15-minute lead. Undo removed it. D1 tests also checked 13:44 versus 13:45 for 14:00 and suppressed the old 09:45 alert. |
| Continuity | Save a memory, select it, switch configuration in Workspace Settings on the other client, then continue the conversation. Stub B received the earlier turn and selected memory. Switching conversations restored each draft separately. Forget removed the memory. |
| Conflict and recovery | Edit marks selected tasks high priority. Change one task manually in the second profile after checking it for undo. The stale group failed atomically. The later edit became disabled and unchecked. Retrying reversed only the remaining checked task. Delete and restore the sample note, then clear history. The restored note, current tasks, chats and memory remained. |

For the error cases, send `Error` or `Interrupt` to the harness. The browser-only disconnect test used a one-request local fetch replacement returning a partial NDJSON line. The regular adapter tests additionally reject missing SSE delimiters, malformed calls and post-cancellation writes. No live model, external push or physical phone was used.

## Operating limits and cost

- [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) allows 100,000 requests per day and 10 ms CPU per HTTP invocation. Waiting for an upstream response differs from CPU spent decoding events, checking identity, parsing JSON, expanding recurrences and rendering. Local elapsed time cannot establish edge CPU headroom. Measure cold and warm requests, long streams, two-step searches, Recovery, sync, minute Cron and Queue consumers. Stop rollout on CPU-limit errors, failed batches or deteriorating delivery. Investigate sustained CPU close to the limit before increasing use.
- [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) and [limits](https://developers.cloudflare.com/d1/platform/limits/) give 5 million rows read and 100,000 written daily, 500 MB per Free database, 50 queries per invocation and a 2 MB row limit. During preflight the database reported 360,448 bytes, 9,909 rows read and 195 written over the prior 24 hours. Check account totals and UTC reset separately. The synthetic heavy scheduler still read 3,022 rows per minute, about 4.35 million daily if sustained. [Queues Free](https://developers.cloudflare.com/queues/platform/pricing/) includes 10,000 operations daily. A successful small delivery usually needs a write, read and delete, plus any retries.
- [Synthetic D1 measurements](./scripts/measure-assistant.mjs) showed 1,421,312 bytes added by 1,000 turns across 100 chats with 200-byte prompts and 1,000-byte replies. Another 1,000 single-change commands with two roughly 450-byte snapshots added 1,871,872 bytes. Reading the chat list took 1,200 rows. An unchanged refresh checks one row for the latest sequence instead of rereading the chat list and transcript. Settings and memory still cost reads. Clearing the synthetic commands touched 2,000 rows locally. Production indexes, move links, long notes and check-ins can cost more. Deletes may leave allocated pages for reuse.
- There is no automatic expiry. Review size and row use after the first day and weekly during initial use. Check for growth before large history clears. The chat view loads the latest 100 turns of a conversation. The chat directory, saved memories and visible calendar can grow without a page limit. Recovery pages contain five commands. Clearing removes assistant snapshots and corresponding move history. Chats, saved memories, manual moves, Phase 3 soft-deleted calendar rows and replay markers remain. Clearing cannot recall provider data or rewrite backups.
- A normal send makes at most one model request. Search can make two. Each has a 60-second timeout and 4,096 output-token cap. Up to six previous turns, 20 record selections and ten memories can be included. The current serialized context is limited to 65,000 JavaScript string units, separate from previous turns and instructions. Text length is not a token count. No automatic model retry, paid fallback or application-wide spend cutoff is provided. Recovery and the local picker use no model calls.
- Before enabling a configuration, agree on the exact model, permitted data, project spend limit, alerts and rate limits. Review [model pricing](https://developers.openai.com/api/docs/pricing) against actual input, cached input and output usage for **both** calls. [Project alerts](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform) alone do not stop requests. Confirm the chosen controls actually block excess spend if a hard limit is required. Withhold credentials if the controls are unacceptable. OpenAI uses `store: false`. [Provider retention](https://developers.openai.com/api/docs/guides/your-data) can still include abuse-monitoring logs.

## Production sequence after authorization

Run from the reviewed project root. Use the locked Wrangler executable. Work privately with transcripts, debug logging and screen sharing off. Capture outputs including CLI errors in memory or an owner-only encrypted directory outside the workspace, vault and synced folders. Never print credentials, signed URLs, exports, raw records or provider bodies. Check every exit code and stop at the first mismatch.

1. **Confirm release scope and identity.** Obtain approval for the private backup and rehearsal. Confirm the owner, account, workers.dev hostname, exact primary model and any optional secondary configuration. No new resource is required. Preserve a private source snapshot and hashes of app, workers, migrations, public assets, scripts, tests, lockfile and build configuration. Exclude environment files, generated builds, caches, credentials and local D1. Re-run local checks above, excluding the interactive harness unless retesting. Compare the migration hash and generated bindings again.

2. **Refresh preflight.** Set `$w = '.\node_modules\.bin\wrangler.cmd'` and `$previous = '47c22083-ebaa-4058-8849-9bd93ceda826'`. Inspect the following privately. Require the same 100% version, available rollback target, matched DB UUID and migration history, only 0013 pending, successful quick check and empty foreign-key check.

   ```powershell
   & $w whoami
   & $w deployments status
   & $w versions view $previous --json
   & $w d1 info personal-workspace --json
   & $w d1 migrations list DB --remote
   & $w d1 execute DB --remote --command "SELECT name FROM d1_migrations ORDER BY id" --json
   & $w d1 execute DB --remote --command "PRAGMA quick_check" --json
   & $w d1 execute DB --remote --command "PRAGMA foreign_key_check" --json
   & $w queues info personal-workspace-reminders
   ```

   Compare Access policy coverage of the entire host, including assets, and exact owner allow-list. Check issuer, audience and owner settings privately. Confirm preview URLs off, `keep_vars` true, no local bypass, no email, existing push keys unchanged and minute Cron healthy. Confirm the same Queue producer and consumer, batch 5, timeout 1 second, 3 retries, 15-second delay, backlog, errors and recent runs in Cloudflare. Stop for quota, policy, health or binding drift. Arrange a quiet window with saved and closed clients and no pending handoffs. Do not disable Cron or purge messages.

3. **Back up and prove restoration.** Set `$private` to a fresh owner-only encrypted release directory with verified ACLs. Use a new filename. The export can temporarily interfere with database traffic. Keep all CLI output private. Record the bookmark, export length, SHA-256 and release hashes there.

   ```powershell
   $backup = Join-Path $private 'phase3-before-0013.sql'
   $bookmark = & $w d1 time-travel info personal-workspace --json
   if ($LASTEXITCODE -ne 0) { throw 'Bookmark unavailable' }
   $bookmark | Set-Content -LiteralPath (Join-Path $private 'bookmark.json') -Encoding utf8
   if (Test-Path -LiteralPath $backup) { throw 'Use a new backup path' }
   $exportResult = & $w d1 export DB --remote --output $backup 2>&1
   if ($LASTEXITCODE -ne 0) { throw 'Export failed' }
   $sha = (Get-FileHash -LiteralPath $backup -Algorithm SHA256).Hash
   $sha | Set-Content -LiteralPath (Join-Path $private 'phase3.sha256')
   node scripts/rehearse-upgrade.mjs $backup $sha --phase4
   ```

   Use only a trusted complete SQL export. The rehearsal checks the imported schema, migration list, integrity, foreign keys, original application rows and reminder views. Independently compare live and restored counts and SHA-256 fingerprints for every original table. Process ordered rows privately with stable primary-key order, identical column order, typed values and null handling. Include settings, revisions, push subscriptions, deliveries, reads, personal ID markers and move history. Capture only comparison results. The script alone cannot establish whether the export matches live data. Recheck the bookmark and fingerprints just before migration. Reconcile any intervening writes and repeat the backup and rehearsal if needed.

4. **Migrate only with explicit production migration approval.** Recheck version, migration hash and `& $w d1 migrations list DB --remote` immediately beforehand. Wrangler applies every pending file. Require exactly `0013_assistant.sql`. Run `& $w d1 migrations apply DB --remote` once. Keep Phase 3 serving. Repeat step 2's D1 checks, expect 0001–0013 and no pending files. Match all original fingerprints and the rehearsed schema including triggers, singleton settings, calendar clock and guard. Check legacy reads and reminder views. Stop if anything differs.

5. **Configure and deploy only when both are approved.** Use an owner-approved server-only project key with Responses and strict function calling available on the chosen model. Prepare a restricted JSON file outside the project containing only `OPENAI_API_KEY` and `OPENAI_MODEL`, optionally both `OPENAI_SECONDARY_API_KEY` and `OPENAI_SECONDARY_MODEL`. Never put values on the command line. Use the approved secret channel. Do not create a project or key without approval. Primary is the initial choice. A secondary-only configuration requires explicit selection. Missing selected configurations block sends.

   Repeat build, built-Worker tests and dry run. Confirm Wrangler redirects to `build/server/wrangler.json` and the reviewed source and migration hashes still match. Use one [additive secrets upload with deployment](https://developers.cloudflare.com/workers/configuration/secrets/) to avoid intermediate secret-only deployments. Set `$providerFile` to the protected file and run `& $w deploy --keep-vars --secrets-file $providerFile`. Keep existing bindings, Access, push, Queue and Cron. Never upload the build folder manually. Dispose of the temporary credential file under the owner's credential-handling procedure. Record the new version privately.

6. **Verify before reopening.** Confirm 100% traffic, binding names, migration state and checks in step 2, no email or local bypass, and unchanged Access challenges. Verify an unapproved profile is denied and the owner can open Settings, Assistant, Memory, Recovery, Calendar and Alerts on phone and laptop. Check browser requests, responses and assets for credential leakage without recording payloads. Verify Cron, Queue, error rates, CPU and D1 usage. No send is necessary for these checks.

   Obtain separate permission for live model calls and any production sample writes. Agree on a small call budget and disposable content. Start with a new chat and no private records. Confirm streaming and model usage, then a linked session move, unchanged deadline, lead time, visibility on the other device, later manual edit and selective undo. Verify context and switching only across approved configurations. Check physical closed-app push in an agreed window. Never clear real history as a smoke test. Record aggregate outcomes and costs only. If live testing is deferred, keep it explicitly outstanding.

## Rollback and recovery

- Stop new sends and editing on anomalies, failed health checks, credential exposure or unexpected spend. Record the version, current D1 bookmark, queue state and uncertain in-flight operations privately. Check Chat and Recovery before retrying any interrupted command. Obtain approval for rollback and any necessary credential revocation or scheduler changes.
- For a Worker regression, verify the previous version and all bindings still exist. Run `& $w rollback $previous` after approval. [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) changes serving code, not D1. Leave 0013, current records, turns, history, revisions and delivery states intact. Verify version, Access, secrets by name, bindings, legacy views, Cron, Queue and push. Reload clients to discard stale assets. Phase 3 cannot display Assistant data. It can still edit underlying records, so recheck revisions on return to Phase 4.
- If migration fails or is partial, keep the compatible Worker serving. Inspect history, actual schema, integrity and preserved rows privately. Rehearse a forward repair on an isolated copy and obtain fresh approval. Do not force migration history, drop tables or rerun blindly.
- A database restore requires separate authorization. Capture another backup and bookmark first. Reconcile all later edits, check-ins, moves, assistant actions and possible delivery handoffs. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) replaces the database in place and covers seven days on Free. Rehearse the chosen point and reconciliation in isolation. Only after authorization use `& $w d1 time-travel restore personal-workspace --bookmark $approvedBookmark`. Check integrity, fingerprints, applicable Worker version and delivery states before resuming. Never replay sent, sending or unknown outcomes as pending work.
