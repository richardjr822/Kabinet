# Kabinet · Phase 5D release readiness

**15 December 2026, Asia/Manila · Not ready for production release approval.** Phase 3 remains live. The combined Phase 4 and Phase 5 candidate passed the local checks below. Keep 0013 pending, the current Worker serving and live AI disabled.

The immediate reasons to hold are HTTP CPU on Workers Free and incomplete evidence of owner-only Access across the entire origin. Of 66 successful production fetches, the median alone exceeded the published 10 ms budget. The three largest observations all included startup work. Elevated CPU also occurred in requests with zero reported startup CPU. Signed-out challenges agreed with the expected Access team and audience, but the available account session could not establish the effective allow rules. The candidate has never served production traffic.

No production migration, deployment, configuration change, provisioning, record write, export, restore, backup decryption, provider setup, live AI call or notification test was performed. Production observations used authenticated Cloudflare metadata, read-only schema and aggregate queries, and signed-out GETs without following redirects. No production content went into the browser fixtures. The prior archive was left intact.

## Candidate and reproducibility

| Item | Verified result |
| --- | --- |
| Candidate | **5D-7F9C33910306**, identified by [phase5-source.sha256](./phase5-source.sha256). Manifest SHA-256 `7F9C33910306B993D4042EF12891898A89D42CFBB60B8C08639AF768B63D5822`. |
| Scope | 110 files from app, workers, public, migrations, scripts and tests plus six package/build configuration files included in that total. Paths use forward slashes, uppercase SHA-256, two spaces and LF, UTF-8 without BOM. The report and prior documentation are outside the source identity. |
| Prior source drift | Resolved for this candidate. The combined route hash begins `81B37F2A9EE1` and workspace CSS `64F7313E74A9`. Both were built, exercised and included. All 13 migration files matched at intake, clean-copy verification and freeze. No Git history was available to attribute every edit. |
| Lock | npm 11.8.0, Node 24.13.1, lockfile v3 SHA-256 `DA2EBF4E244B827D517A6024D3D43FB9BC033D136B27456F24F4C78FB5349768`. Used a new local directory, clean npm ci and byte-matched sources. The original installation contained three extraneous packages and was left alone. No development or environment files, local state, inherited builds or generated types were copied. |
| Toolchain | React and React DOM 19.3.1, React Router 7.18.5 framework SSR, jose 6.3.1, local Geist 5.3.1, TypeScript 5.9.3, Vite 7.3.8, Cloudflare Vite plugin 1.72.2, Wrangler 4.171.0. The environment API notice and Node punycode deprecation were nonfatal. |
| Snapshot | Owner-only directory `%LOCALAPPDATA%\Kabinet-Phase5D-20261215-2036-20f130ccdb`, file `source.zip.dpapi`, 699,654 encrypted bytes. Ciphertext SHA-256 `051E379DB6CC55707FEF04C79BB9670D2229860A907C283680E2299008B15CAB`. |
| Snapshot proof | Created a new protected directory with one current-user allow rule. Verified owner and ACL on directory and file. Created the ZIP in memory, encrypted using Windows DPAPI CurrentUser, reread and decrypted **only the new source snapshot** in memory, compared the archive digest and verified all 111 members including the manifest. No credentials, environment files, databases, personal content, backups, dependencies, caches, generated declarations or builds included. Test credentials are synthetic. Same-profile recovery only. |

### Combined verification

Use a fresh, nonsynced, empty directory populated only from verified source. The clean build in this assessment is authoritative. Rebuild for release even if a build directory exists in the development workspace. Run these commands one at a time in PowerShell, stopping on any nonzero native exit.

```powershell
$env:KABINET_EMAIL_FROM = $null
$env:KABINET_EMAIL_DESTINATION = $null
$env:WRANGLER_SEND_METRICS = 'false'
npm.cmd ci --no-audit --no-fund --prefer-offline
npm.cmd run typecheck
npm.cmd run build
node --test --test-concurrency=3 tests/*.test.mjs
node scripts/measure-assistant.mjs
.\node_modules\.bin\wrangler.cmd deploy --dry-run --keep-vars
node scripts/phase5-measure.mjs
npm.cmd audit --json --logs-max=0 --fetch-retries=0
```

- Typecheck and both build targets passed. **83 tests passed, zero failed, cancelled or skipped** in 88.38 seconds on the final combined run. Earlier intermediate run passed 81. This includes the functional and security suites, signed built Worker, integration, reminders, conflicts and two restore paths. Registry audit of dependency metadata returned zero known advisories. This is a point-in-time check.
- Both measurement scripts completed. Wrangler followed the root redirect to `build/server/wrangler.json`. Dry run exited successfully with 1,315.24 KiB upload and 266.00 KiB gzip, DB and REMINDER_QUEUE only. It made no deployment.
- Generated config uses `personal-workspace-organizer`, `2026-12-04`, `nodejs_compat`, workers.dev enabled, preview URLs off, keep_vars true, empty vars and send_email, local simulation for D1 and Queue. Bindings and triggers match the live inventory below. Asset-first routing remains in effect.
- Built client scan found no Access or provider credential identifiers, private push key identifier, local opt-in, OpenAI endpoint or bearer string. The built server retained `store: false`. Signed tests reject development opt-in on loopback, unapproved and invalid identities, absent or mismatched origins and unsupported operations. Signed owner and independent-session flows passed. No signed production owner session was used.

## Reconciliation and changes

Reviewed the [approved plan](<D:/Obsidian/10 Projects/Personal Workspace Organizer/Personal Workspace Organizer.md>), dated progress, [project instructions](./personal-workspace-organizer.md), [Phase 4 assessment](./phase4-readiness.md) and all three Phase 5 reports. The older progress note describes an earlier release. Live evidence supersedes it. The original Phase 3 pending range is historical.

| Review | Integration evidence and disposition |
| --- | --- |
| [5A functional](./phase5-functional-report.md) | Retained duration-aware agenda and limited recurrence generation, the batched journal revision read, and calendar occupancy plus clock checks for undo. Rechecked ongoing and expired events, midnight, competing edits, recovery racing another appointment, signed connected views and populated restore fixtures. Closed both identified replay gaps for the new protocol below. |
| [5B UI](./phase5-ui-report.md) | Kept the named main, viewport insets, widget preview, form feedback, dialog handling, enlarged-text rules, Assistant draft lifetime and stream focus. The integrated navigation now uses a sidebar, Jump and mobile More dialog. Earlier references to an expandable menu and mobile appearance buttons do not describe every current control. The manifest now has a maskable icon. The current seeded note is 18,880 characters. Rechecked the actual build including concurrent font, navigation, landscape, texture and icon changes. |
| [5C security and performance](./phase5-security-performance-report.md) | Rechecked claims, origin, provider selection, data projections, response boundaries, recovery, delivery leases, benchmark and generated bindings. Addressed unbounded form parsing, framework error logging, response hardening, stale provider selection, cancel and retry behavior, and unnecessary inbox sorting. Kept CPU, effective Access, retention, lock-screen privacy, delivery reconciliation and device evidence open where applicable. |

No competing live implementation or unresolved merge markers were found in the candidate. The two local browser fixtures have different seed data and overlap intentionally. Keep the larger fixture for responsive testing. The built Worker and offline adapters share the existing application validators. No feature expansion, dependency change, schema edit or infrastructure change was needed. The separate stored palette field and a manual journal delete command were not added.

### Integration fixes and limits

1. **Journal generation.** The loader reads the date's retired revision in the same batch as its current entry. An empty-date draft keeps that generation, and a conditional insert must still match it. A pre-deletion revision-zero request cannot recreate the date. Missing generation is accepted only at generation zero for creation. A conflict keeps the draft for reconciliation. Assistant creation stages the current generation and checks it at commit. The editor reads the post-trigger revision transactionally. Tests cover stale recreation, immediate competing edits, assistant recreation and stale undo. The new loader requires 0013.
2. **Assistant replay.** Each send carries a UUID. The tab reuses it for an unchanged interrupted request in that conversation. A unique, content-free `assistant_send` marker in the existing retired-ID table commits with the turn, any writes and history. A committed replay returns a conflict with its receipt before provider work. Concurrent submissions may both reach the provider, but only one D1 batch can commit. Failed batches leave the key reusable. Clearing Recovery preserves replay protection. Tests cover missing keys, concurrency, history failure and post-clear replay. A changed command, new tab or reload can use a new key. Review Chat and Recovery before repeating an ambiguous operation. The marker adds storage and write cost.
3. **Assistant privacy and interruption.** A settings revision mismatch prevents a stale client sending to a newly selected configuration. The UI explains history carryover and sensitive content, and provides Cancel send outside the disabled controls. Navigation does not cancel. The fixture forwards disconnects. Requests have a 90-second overall abort signal alongside the per-call timeout. Cancellation cannot retract provider disclosures or stop a batch already submitted. Offline tests exercised cancellation before a late tool, retained drafts and truncated events.
4. **Workspace boundaries.** Stream-counted form input is limited to 512 KiB, enough for a 50,000-unit URL-encoded Unicode note. Malformed and oversized requests were rejected in signed built-Worker tests. The server entry replaces default exception logging with a fixed category. Dynamic Router pages set frame-ancestors none, nosniff, no-referrer and private no-store. Assistant and authentication responses keep private no-store. An edge logging/retention audit and forced production error are outside this evidence.
5. **Polling.** Non-inbox loaders now use an aggregate read count and skip timestamp loading and sorting. The badge matched the full inbox after a read. Occurrence expansion and large planning collections still require work. No claim of edge CPU savings follows from local wall time.

## Requirements traceability

Local passes combine browser, signed Worker and automated evidence. An installed device or live service needs separate evidence where indicated.

| Approved area | Candidate evidence | Remaining acceptance |
| --- | --- | --- |
| Dashboard | Ten live widgets, open work, ongoing events, progress, focus, finance totals, habits, links, journal dates and inbox. Completion updates projections. | Check real initial and sync CPU. |
| Personalization | Light and dark theme, built-in wallpaper, add/remove, order and two widths. Saved layout synced, stale preview blocked. | A separate forest/lake/plum value is stored without a user-facing palette selector. Treat light/dark as the available theme control and confirm that interpretation. |
| Tasks and Kanban | Created a high-priority linked task with a deadline, moved its board status, checked the other profile and completed it. Revision and duplicate tests passed. | Physical keyboard/touch and production sync. |
| Projects | Linked task, progress, milestone toggle and validated repository URL storage. | Owner verifies intended repository links without exposing them in logs. |
| Calendar | Manila events and deadlines, daily/weekly/monthly recurrence, work drag, Move, conflict rejection and undo without deadline changes. | Manual overlaps allowed. Only the internal calendar informs Assistant scheduling. |
| Focus tools | Task-linked stopwatch, pause/end and history in Chromium, Pomodoro, break and concurrency controls tested or inspected. Rain selection enabled volume. | Audible output, background timing and lock interruption on hardware. |
| Notes | Markdown preview, escaped HTML, folders, search, long Unicode write and cross-profile save. | In-memory drafts can be lost on reload. |
| Bookmarks | Tagged filter and isolated external link attributes, folder and URL validation tests. | External destinations were not followed. |
| Finances | Income, expenses, budgets, subscriptions, category constraints, centavos, date boundaries and moved-month conflicts. Saved a synthetic expense. | PHP only. Subscription forecasts do not post transactions. |
| Habits | Check-in, daily streak, weekly goal, history revisions, delete and restore. | Physical reminder acceptance. |
| Journal | Writing focus, draft reconciliation, dated search and generation protection. Assistant deletion and recovery tested. | No direct editor delete. Legacy rollback caveat below. |
| AI Assistant | Offline streaming, memory, bounded search, two configurations, selected context, direct validated commands and calendar conflicts. | Live provider, end-to-end model quality, billing and owner privacy approval outstanding. Both production adapters target OpenAI. No external calendar integration. |
| Notifications | In-app reads and quiet settings synced. Test doubles exercised scheduling, claims, retries, quiet hours, expiry, stale jobs, duplicate suppression and moves. | Physical closed-app Web Push unverified. Proposed email deferred and disabled. |
| Recovery | Selective undo, atomic stale rejection, guard failure rollback, restoration and clearing with retained chats. | Live acceptance gated. Never clear real history for a smoke test. |
| Synchronization | Two independent profiles, focus-event refresh, shared preferences, drafts, task status, provider selection and changed records. | Refetch on return and roughly 30 seconds while visible. No guaranteed instantaneous or offline synchronization. |
| Access and privacy | Signed fixture rejects wrong owner, issuer, audience, missing claims, expiration and foreign origins. Signed-out production probes reached Access. | Effective owner-only policy and real account retest remain blockers. |
| Mobile and installed app | Small-screen controls, modal focus, text enlargement, standalone manifest, icons and service worker registration passed locally. | Real installation, Access re-entry, touch, assistive technology and notification delivery outstanding. Online launch required. |

## Independent browser acceptance

Used the final clean production build with [the Phase 5 fixture](./scripts/phase5-ui-fixture.mjs) on loopback, temporary Miniflare D1, locally signed requests, generated push keys and intercepted providers. Default and Incognito had independent browser storage and shared only the synthetic workspace. No production cookies or data were needed. The service worker was unregistered after checking activation, the tabs closed and the fixture stopped.

| CSS viewport | Checks |
| --- | --- |
| 1440 × 900 | Dashboard appearance, wallpaper, resize, reorder, remove/add and save. Linked task and board workflow, desktop journal conflict peer, native calendar drag and move confirmation. |
| 1280 × 800 | Render and navigation sweep, dialog, workspace views, Assistant sections and settings. |
| 768 × 1024 | Assistant continuity and move, conflict and Recovery, focus controls, milestone, task completion, alert settings, manifest and push worker. |
| 390 × 844 | Stale layout preview, Load latest, journal focus, draft conflict and reconciliation. Calendar, finance and Customize also fit at 200% root text size. |
| 320 × 680 | Streaming cancellation, interruption, settings change, task and calendar checks, manual undo, habit, note, bookmark, finance, mobile More and keyboard focus. |

- The populated sweep covered 14 route views plus Customize, Memory and Recovery at each size, **85 states**. No document overflow or missing named main landmark was detected. A simple control-name probe flagged buttons inside collapsed sections whose text was present in markup. It is not a screen reader audit. Escape returned focus to More, selecting Calendar focused main, and Customize cancellation returned focus to its focused trigger. Desktop resizing cannot prove native touch, zoom, keyboard or standalone behavior.
- A linked task moved to Doing, appeared under its project and on the other profile's December 16 agenda, then disappeared from upcoming deadlines on completion. An Assistant attempt at 12:30 hit the recurring lunch. A 14:00 move synced with the original 17:00 task deadline. Undo restored 10:00. A separate desktop drag to the following day was confirmed and reversed on small mobile.
- The mobile user kept an unsaved journal draft when desktop saved, reviewed the conflict and saved the reconciled draft. A stale Customize save was disabled until Load latest. A Markdown edit appeared on the other profile. Habit progress became 1 of 5. The maps tag filtered bookmarks. A 123.45 PHP expense saved. A linked stopwatch generated history. One alert read and 22:00–07:00 quiet settings appeared on the peer with email unavailable.
- Stub A produced the initial turn. Changing the configuration on the second profile led to Stub B receiving one earlier turn. A long reply streamed before Cancel, the draft stayed, and the cancelled chat was absent on refresh. A truncated provider event raised an error without discarding the prompt. Tab-local navigation preserved a draft. Saved and forgot a memory. In a two-task command a later manual change caused atomic rejection, disabled the changed row and allowed undo of the other. The peer showed high and medium priorities respectively. Clear confirmation focused Cancel first. Clearing disposable Recovery retained chat and records.
- The local manifest requested standalone mode. Both general icons and the maskable icon decoded at 192, 512 and 512 pixels respectively. Successful service worker registration and activation do not prove push permission or delivery.

## Live infrastructure and privacy

Read-only preflight on 15 December, with a second version and migration check after local acceptance. Authentication succeeded via the existing Wrangler session. A single account was available. Its workers.dev subdomain, named Worker, exact version, Queue and D1 UUID matched the recorded deployment. Account identifiers, owner, audience, contact details and secret values are omitted.

| Check | Independent result |
| --- | --- |
| Worker and traffic | `personal-workspace-organizer`, 100% on **47c22083-ebaa-4058-8849-9bd93ceda826**, deployment created 14 December 14:03:32 UTC. The version was listed and directly retrievable with the required bindings. It is the intended post-upgrade rollback target. No rollback executed. |
| Hostname | Production workers.dev enabled. Exact hostname matched the private project runbook. Preview URLs disabled. Zero custom Worker domains returned for this service. Zone routes, aliases, edge cache policy and Access precedence still require owner inspection. |
| D1 | `DB` → `personal-workspace`, UUID `466de3d7-cdb3-4ccf-9fae-f9e3dd9c3226`. 360,448 bytes. Ordered history exactly 0001–0012. Only `0013_assistant.sql` pending. All 67 application schema definitions matched in-memory 0012 after whitespace normalization, including 24 application tables. |
| Integrity | Remote quick_check returned ok and foreign_key_check had no rows. D1 rejected full integrity_check with API code 7500. Full integrity passed on the synthetic restores only during 5D. Repeat on a newly authorized private restore before release. |
| Identity bindings | ACCESS_TEAM_URL, ACCESS_AUDIENCE and WORKSPACE_OWNER_EMAIL exist as **plain_text**, not secrets as an older setup section suggests. The configured team URL shape and nonempty pairing were checked privately. VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are **secret_text**. DB is d1 and REMINDER_QUEUE is queue. No LOCAL_WORKSPACE, email, OpenAI or other live bindings. Settings and version inventory agreed. No email-enabled reminder settings. |
| Access probes | 16 signed-out requests covering root, data, settings, Assistant, manifest, three icons, public artwork, push worker, asset prefix and candidate JS/CSS/font paths all produced 302 login challenges with the expected team and audience. Candidate hashes are path probes only. Their files are not deployed. No redirect followed, no authenticated content captured. Application and policy list endpoints returned no usable entries. Organization metadata was denied with HTTP 403. The effective owner-only policy cannot be inferred from challenges. |
| Cron | Exactly `* * * * *`. Scheduled event detail returned 1,333 distinct successful minute runs across the 1,336-minute window below. A separate adaptive series reported 1,332. Narrow queries for each of the three missing detail minutes each reported one invocation, zero errors. The hour ending 12:35 UTC had 60/60 successes. Treat these as different telemetry sources, with no corroborated missed tick. |
| Queue | `personal-workspace-reminders`, one producer and one consumer, both the named Worker. Batch 5, wait 1,000 ms, three retries, delay 15 s, retention 86,400 s, no dead-letter queue. Two checks found zero messages and zero backlog bytes. No oldest pending message to age. |
| Delivery | Aggregate D1 counts were zero in queued, sending, unknown, sent and gone. No current pending or ambiguous handoff appeared. Earlier Queue operations were successful but cannot establish a push reached a device. No consumer invocation appeared under the current version during the measured window. |

Dynamic requests verify the Access assertion using RS256, configured issuer and audience, expiry, nonempty subject and case-normalized owner email. POST requires an exact Origin. Static files can bypass this application check through asset-first routing. Whole-host [Cloudflare Access coverage](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) is essential. The email identity is not pinned to a particular subject. Plain-text identity configuration is visible to authorized control-plane readers. Verify their access and logging restrictions privately. No binding type was changed.

Credentials remain server-side. Both configured production labels would call the OpenAI Responses endpoint. A send shares the prompt, selected records and memories, and up to six previous turns, even after changing configurations. Start a new chat to omit prior turns. Search can add a second call with up to ten results or busy intervals. The current 32,000-byte input limit, 4,000-unit prompt, 65,000-unit serialized context, 20 selected records, ten memories, 4 MiB event stream per call and 4,096 output-token request do not bound total spend. History and instructions add input. No automatic model retry or application-wide spend cutoff exists. [Provider data controls](https://developers.openai.com/api/docs/guides/your-data/) explain why disabling storage does not guarantee zero retention. Default abuse monitoring may retain content for up to 30 days, subject to exceptions.

Successful chats persist without an expiry or individual chat delete action. Forget removes active memory only. Clearing history removes assistant recovery snapshots and associated assistant calendar moves. Current records, chats, memory, manual move history, replay markers, some soft-deleted data and earlier backups can remain. Neither undo nor clear recalls disclosures. Personal push titles are generic. Planning titles can appear on the lock screen. Preserve ambiguous delivery states to prevent duplicate handoffs.

## Capacity and cost

Cloudflare GraphQL aggregate window **14 December 14:04 to 15 December 12:20 UTC**, ending before inspection probes. Filtered by Worker, event type and version. Converted CPU microseconds to milliseconds. All recorded HTTP statuses were 200. Aggregate data may be sampled. No route, prompt, query string, identity or private request logs were collected.

| Production measurement | Count | Median CPU ms | p95 ms | p99 ms | Max ms | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Phase 3 HTTP | 66 | 10.587 | 26.919 | 142.444 | 142.444 | 0 |
| Phase 3 Cron, adaptive | 1,332 | 1.284 | 2.880 | 3.968 | 4.802 | 0 |
| Phase 3 Queue | 0 | — | — | — | — | No sample |
| Earlier version Queue, extended window from 14 December 00:00 UTC | 1 | 4.922 | — | — | 4.922 | 0 |

**HTTP investigation.** The earlier 97.78 ms tail was independently located as a single 97.778 ms success accompanied by 13.951 ms of reported startup CPU. The two higher observations were 112.455 and 142.444 ms, paired with 38.785 and 45.415 ms startup CPU. These are associated metrics, not additive components. Of 59 per-second/status groups, 33 had a maximum over 10 ms. Only three showed positive startup CPU. The largest zero-startup group reached 26.919 ms. Startup alone therefore does not account for the distribution. Available metrics cannot isolate SSR, JWT, D1 conversion or a particular path. No CPU-limit failure was recorded. Successful requests above the nominal allowance do not establish sustained capacity. Do not generate production load without approval.

| Resource | Observed use | Assessment against published Free limits |
| --- | --- | --- |
| Worker invocations | Account aggregates 800 on December 14 UTC, 793 on December 15 through 12:20 UTC. All success. | Low volume relative to [100,000 requests/day](https://developers.cloudflare.com/workers/platform/limits/). The **10 ms CPU** budget is the concern. Invocation counts include different event types. |
| D1 rows | Account and DB agreed. Dec 14 UTC 6,626 read / 211 written. Dec 15 partial 8,654 / 0. Rolling 24 hours 14,779 / 132. | Under 0.3% each of [5 million reads and 100,000 writes daily](https://developers.cloudflare.com/d1/platform/pricing/) in the rolling window. Quotas reset by UTC day. |
| Storage | 360,448 bytes, unchanged from last assessment. | Below 0.1% of the [500 MB database limit](https://developers.cloudflare.com/d1/platform/limits/). Account storage and actual subscription entitlement should be confirmed in Billing. |
| Queue | From Dec 14 00:00 UTC through Dec 15 12:20 UTC, two writes, two reads and two successful deletes. All six billable operations fell on Dec 14. No additional reads or failed outcomes observed. | 0.06% of [10,000 operations/day](https://developers.cloudflare.com/queues/platform/pricing/). No evidence of retries in those counts. Too few events to estimate a retry rate or current consumer CPU. |

The API reported standard usage and no matching Workers subscription in the queried list. This does not independently certify every account plan or limit. No billing or resource settings were changed.

### Local synthetic results

Miniflare and workerd on Windows with stubbed outbound traffic. These elapsed medians are from seven serial warm samples while other checks were running. Node timing excludes edge execution. The fixture names describe test data sizes, not the owner's usage.

| Measure | Typical | Large stress |
| --- | ---: | ---: |
| Tasks / chat turns / recovery commands | 150 / 300 / 75 | 5,000 / 10,000 / 10,000 |
| Database bytes | 3,076,096 | 80,273,408 |
| Dashboard document / sync elapsed ms | 48.66 / 30.56 | 103.15 / 76.00 |
| Tasks / calendar document elapsed ms | 83.38 / 36.18 | 2,005.10 / 155.44 |
| 256-delta stub stream elapsed ms | 42.98 | 23.87 |
| Dashboard rows read per refresh | 461 | 10,080 |
| Tasks / calendar rows | 368 / 399 | 9,435 / 9,836 |
| Changed chat / unchanged chat rows | 705 / 3 | 12,103 / 3 |
| First / deep Recovery page rows | 38 / 108 | 38 / 10,033 |
| Recovery clear writes | 151 | 20,001 |
| First due Cron tick reads / writes | 2,383 / 405 | 176,088 / 1,200 |
| Non-due tick reads | 30 | 215 |
| First five simulated handoffs, rows read | 5,937 | 48,585 |

The empty database measured 409,600 bytes and 43 dashboard reads. At 30-second intervals two typical dashboard tabs over eight hours project to 885,120 reads before other work. One large tab would use 9,676,800, exceeding the entire daily allowance. The separate heavy scheduler fixture read 3,022 rows per tick, about 4.35 million per day if sustained. A minute can reserve at most 400 delivery targets. Bursts and retries can exhaust quota or lead time. The 5,000-task document was about 9.15 MB. Prior fixture results used a different source state and time-dependent data, so differences cannot be attributed solely to the badge change.

The growth script added 1,421,312 bytes for 1,000 synthetic turns and 1,871,872 bytes for 1,000 single-change commands. Directory read 1,200 rows, marker query one, clear 2,000 writes. It seeds tables directly, excluding new receipt markers and real content variability. Plan for larger histories and index writes. Keep the app on Free and investigate route-specific costs, refresh coalescing, bounded planning collections and history pagination before scaling.

## Backup, upgrade and rollback readiness

- The prior private guide records a 21,460-byte production export, comparison of 24 application tables plus migration and sequence fingerprints, stable bookmark, restore through 0013, twelve legacy loader views and four reminder views. This is **historical evidence**. 5D inspected the artifact inventory, left the original encrypted material untouched and did not verify its contents or assume its bookmark is current.
- [Restore rehearsal](./scripts/rehearse-upgrade.mjs) ran via [the synthetic test](./tests/rehearsal.test.mjs) against both 0006 and a populated 0012 export. Validated export hashes, rejected wrong checksums, restored into memory, re-enabled foreign keys, compared schema and ordered typed application row fingerprints, applied migrations transactionally and checked integrity and the four reminder views. The revised rehearsal checks the exact 0013 file before use and compares the resulting schema after each step. It does not independently compare a production export to its source.
- The unchanged reviewed migration is [0013_assistant.sql](./migrations/0013_assistant.sql), SHA-256 **C33B6D1E3F0CA7225D152CA8AD39DF9B4740A6D90FF7F29CABEBD931CDCE0000**. Eight tables, two explicit indexes, sixteen triggers. Existing UUID retirement is extended and journal/calendar guards are additive. Synthetic D1 exercised settings, clock, recovery guard, linkage and legacy SQL behavior.
- **Rollback caveat remains.** After a deletion at journal revision 7, the old insert can report 1 while the trigger stores 8. Edits at 1 and 7 affected zero rows. Reloading 8 allowed the next edit at 9. This is a legacy SQL reproduction, not execution of an archived Worker binary. Phase 3 also lacks the empty-date generation precondition. On rollback, suspend journal recreation, discard old pending submissions, reload and verify stored revisions before editing. Preserve 0013 and all history. The new candidate cannot run on 0012.

## Outstanding findings

| Classification | Disposition before sign-off |
| --- | --- |
| **Blocker** | Prove effective owner-only Access across every production hostname, route and static path. Resolve policy visibility and retest approved, signed-out and rejected identities. Stop for any mismatch. |
| **Blocker** | HTTP median and tail exceed the Free allowance. Investigate signed HTML, data refresh, authentication and startup separately. Demonstrate sufficient headroom on representative workloads before normal release. A controlled production evaluation of candidate-only paths requires its own explicit approval and rollback plan. |
| **Blocker** | No migration or deployment approval. Before mutation obtain a fresh authorized backup and verified reconciliation in a quiet window, recheck all identities, rollback version, candidate and schema. Any drift stops the sequence. |
| **High** | Keep AI unconfigured until the owner approves provider projects, model, history sharing, sensitive data, retention and enforceable cost/rate limits. No live AI acceptance. |
| **High** | Large planning loads, polling and bursts can exceed Free capacity. Limit usage to measured bounds. Resolve scaling before heavy use. Verify independent recovery options or explicitly accept current-profile DPAPI dependence. |
| **Medium** | Legacy journal revision and recreation protocol on rollback. Ambiguous sends can commit after cancellation. Concurrent sends may incur provider cost twice. No automatic aged-lease reconciliation. No current-version Queue CPU sample. Monitor these before relying on delivery. |
| **Low** | Generated tool warnings, manual journal delete absent, no separate palette selector. Verify controls against owner expectations. Template and older documentation references to navigation, icon purpose and old binding types are superseded here. |
| **Deferred** | Email, additional provider families, paid capacity, external calendars, offline launch, new storage or sync infrastructure. No approval implied. |
| **Requires owner verification** | Exact identity and dashboard policy, cache/log settings, plan entitlements, push key custody and device inventory, lock-screen title exposure, provider decisions, physical acceptance and final post-release validation. |

### Owner-only checklist

- [ ] In Zero Trust inspect the effective account, Worker, hostname and path applications, their precedence, reusable rules, session duration and IdP. Require only the approved account. Exclude permissive groups, domain-wide grants, bypass and unintended service policies. Match issuer, audience and owner privately. Review domain routes, previews, cache rules, logs, retention and control-plane readers.
- [ ] Check approved owner access and denial of signed-out and unapproved profiles on HTML, actual hashed JS/CSS/fonts, manifest, icons, push script, data requests and Assistant. Never record tokens or payloads. Confirm private mutation denial under separately approved live checks.
- [ ] Confirm Free entitlements, capacity evidence, quiet window, no imminent delivery, key custody and ability to recover after loss of the Windows profile. Approve a separate recovery copy only if needed. Keep the original archive intact.
- [ ] Decide whether finance, journal, earlier chats and memories may leave Kabinet. Record approved provider configurations, data retention, spend ceiling and enforcement, alert thresholds, permitted test content and per-call budget. Keep keys off clients and out of the workspace.

### Physical-device checklist

- [ ] Use owner laptop, phone and tablet. Install from iPhone/iPad Home Screen and Android Chromium. Check icon crop, standalone launch, sign-in return, expiration, reload, rotation, notches, zoom, keyboard, touch scrolling and reachable dismissal/save controls.
- [ ] Exercise VoiceOver, TalkBack and desktop screen reader focus, live announcements, reduced motion and contrast. Check actual audio, volume, background timer and recovery after lock.
- [ ] Using only authorized disposable data, verify sync after tab return and within a visible poll, stale draft protection, board and calendar movement, unchanged deadlines, layout, assistant streaming and selective undo across devices.
- [ ] With separate delivery authorization, test permission request, deny, allow, revoke and repair, closed-app push, notification tap to Alerts, overnight Manila quiet hours and expiry. Move then undo before due, complete a habit and journal entry, and reschedule a subscription. Expect no stale or duplicate handoff and no email. Restore original settings and remove only approved samples.

## Production procedure after separate authorization

**Do not execute under the 5D assessment authorization.** Work privately with transcripts and debug logging off. Capture command output, errors, signed locations and bookmarks in memory or approved protected storage only. Never put raw responses, secrets or records in a report. Check every exit and stop on an error or discrepancy.

1. Close the Access and CPU gates, establish the owner-approved scope and window, have all clients save and close, and confirm no near-term reminder, retry, ambiguous handoff or unreviewed source change. Use the verified candidate in a new private directory. To recover the source if necessary, verify the ciphertext hash, unprotect the **source** file with DPAPI CurrentUser on the original profile, open the ZIP in memory, reject absolute or escaping paths and extract into a new empty directory. Verify the manifest and reject missing or extra inputs. Reproduce the combined verification above. Use this check before building and again immediately before remote actions.

```powershell
$w = '.\node_modules\.bin\wrangler.cmd'
$previous = '47c22083-ebaa-4058-8849-9bd93ceda826'
$expected = '7F9C33910306B993D4042EF12891898A89D42CFBB60B8C08639AF768B63D5822'
if ((Get-FileHash -LiteralPath phase5-source.sha256).Hash -ne $expected) { throw 'Manifest changed' }
$lines = @(Get-Content -LiteralPath phase5-source.sha256)
if ($lines.Count -ne 110) { throw 'Unexpected source count' }
foreach ($line in $lines) {
  if ((Get-FileHash -LiteralPath $line.Substring(66) -ErrorAction Stop).Hash -cne $line.Substring(0,64)) {
    throw 'Source drift'
  }
}
$allSql = @(Get-ChildItem -LiteralPath migrations -File -Filter '*.sql')
if ($allSql.Count -ne 13) { throw 'Unexpected migration set' }
```

2. Refresh private preflight using the locked CLI. Inspect the following individually with captured output. Match the deployment, hostname, traffic, exact binding types, secret names, policy, queue, schedules, recent errors, quota and D1 identity to this report. Require exactly 0001–0012 in order, just 0013 pending, matching schema, quick check ok, zero FK violations and the rollback version selectable. If production has moved, stop and reassess.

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

3. **Separate backup and private comparison authorization.** Use a fresh owner-only encrypted local working location outside all synced directories. Verify ACLs and encryption before export. Set `$backup` to a new, nonexistent SQL filename there. Capture and protect a before bookmark, the export and recorded hash. An export can interfere with traffic. Never overwrite prior files.

```powershell
if (Test-Path -LiteralPath $backup) { throw 'New backup path required' }
$before = & $w d1 time-travel info personal-workspace --json
if ($LASTEXITCODE) { throw 'Bookmark failed' }
$exportResult = & $w d1 export DB --remote --output $backup 2>&1
if ($LASTEXITCODE) { throw 'Backup failed' }
$sha = (Get-FileHash -LiteralPath $backup -Algorithm SHA256 -ErrorAction Stop).Hash
node scripts/rehearse-upgrade.mjs $backup $sha --phase4
if ($LASTEXITCODE) { throw 'Rehearsal failed' }
```

   Record length, checksum, bookmarks and comparison evidence in protected storage. Independently compare counts and ordered typed SHA-256 fingerprints for all 24 tables, migration history and sequence state against production. Include settings, revisions, delivery records, reads, devices and markers. Verify legacy loader and reminder views, the eight new tables, indexes, triggers, guard, settings and clock in isolation. Prove encrypted archive round-trip before disposing of temporary SQL, logs and extracted comparison material under the owner's protected media procedure. Preserve recovery evidence on partial failure. Recheck the bookmark and fingerprints. Investigate any change, reconcile and repeat if necessary. No approval to decrypt old records is implied.

4. **Separate migration authorization.** Repeat the manifest, deployment, pending list, queue and quiet-window checks. Wrangler applies every pending file. Only with exactly 0013 pending run `& $w d1 migrations apply DB --remote` once. Keep Phase 3 serving. Repeat step 2 and require 0001–0013 with no pending migration, unchanged original rows, expected history and sequence advancement, rehearsed schema, integrity, FK and legacy compatibility. Do not deploy if validation fails.
5. **Separate deployment authorization.** Recheck the frozen candidate, build, signed Worker tests, dry run and redirect. For an explicitly approved release with AI disabled use `& $w deploy --keep-vars`. This does not satisfy live Assistant acceptance. If provider setup is separately approved for the release, use **one** additive deployment instead, `& $w deploy --keep-vars --secrets-file $providerFile`. Use a restricted JSON file outside the repo containing only OPENAI_API_KEY and OPENAI_MODEL, optionally the corresponding OPENAI_SECONDARY_API_KEY and OPENAI_SECONDARY_MODEL pair. Dispose of it under the approved credential procedure. No email variables, manual asset upload, resource creation, scheduler edits or Access changes. Record the new version privately.
6. Before reopening, verify the expected new version at 100%, unchanged hostname, owner protection on actual built assets and data, exact bindings, no bypass or email, fresh clients, migration health, minute Cron, Queue and CPU. First inspect without model sends or writes. Obtain **separate** permission for production samples, live AI and live notifications. Test only disposable authorized material, starting with a new chat and no private records. Check usage, continuity, conflicts, linked movement, unchanged deadlines, later edits, selective undo and both device checklists. Never clear real history as a test.

### Monitoring and stop conditions

At cutover, after 15 minutes, after one hour, at the first complete UTC day and weekly during early use, review version-filtered request/error counts, CPU distributions, cold starts, D1 rows and bytes, Queue operations, retries, age and backlog, Cron success and aggregate delivery outcomes. Separate initial HTML, refresh, Assistant state, stub or approved live streams, Recovery and scheduler/consumer events wherever telemetry permits. Never log raw URLs, prompts, identifiers, endpoint details or responses. Check provider costs independently.

Proposed operating targets are at least 100 representative samples per common path, zero CPU terminations and sustained p95 below 8 ms on 10 ms paths with tail review. These are engineering targets, not vendor guarantees. Review capacity at 70% of a daily quota. Stop expansion on sustained CPU pressure, failed queries, rising retries, backlog approaching lead time or unexplained missing ticks. Stop sends and edits immediately for identity drift, leakage, corruption, unexpected cost, duplicate handoffs or failed atomicity. Preserve state and seek incident-specific authorization.

### Rollback and recovery

- Save the active and previous version IDs, bookmark, migration status, queued work, in-flight and uncertain delivery counts privately. Check Chat and Recovery before retrying any interrupted command. Freeze edits and sends. Obtain explicit rollback permission and separate permission for any scheduler, consumer or credential change. Never purge or blindly replay the Queue.
- For a serving-code regression, recheck version availability and bindings. After approval run `& $w rollback $previous`. [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) changes the serving version. Leave 0013, chat, history, retirement markers, revisions and deliveries in D1. Confirm traffic, Access, secrets by name, legacy views, Cron and Queue. Reload every client. Phase 3 hides Assistant data and may edit underlying records. Follow the journal restriction above and reconcile on return.
- For partial migration, keep the compatible Worker serving. Compare applied history, actual schema, integrity and preserved fingerprints. Rehearse a forward repair privately and obtain approval for changed scope. Do not drop tables, force migration rows or rerun blindly.
- Database recovery requires separate approval. Capture another verified private export and bookmark first. Reconcile later edits, check-ins, moves, history and possible handoffs in isolation. Secure approval for any required pause. [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) replaces the database in place and covers seven days on Free. Only for an approved point and compatible Worker use `& $w d1 time-travel restore personal-workspace --bookmark $approvedBookmark`. Recheck schema, history, integrity, FK, fingerprints, policy, delivery reconciliation and Worker compatibility before resuming. Treat sent, sending and unknown outcomes as possible prior handoffs.

**Final disposition.** The prior source drift is closed for this hash. CPU is now a measured concern. Full Access policy verification and the Phase 3 rollback caveat remain open. Preserve the local candidate for review. Production release and final project acceptance remain outstanding.
