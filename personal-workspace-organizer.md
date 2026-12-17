# Kabinet

The approved plan and build checks live in the [Personal Workspace Organizer Obsidian note](<D:/Obsidian/10 Projects/Personal Workspace Organizer/Personal Workspace Organizer.md>).

## Local development

Use Node 24. On the first run, open PowerShell in the project folder and run

```powershell
npm ci
Copy-Item .dev.vars.example .dev.vars
npm run db:migrate
npm run dev
```

Open http://127.0.0.1:5173. Start later sessions with `npm run dev`. The development server uses local D1 storage and allows access at 127.0.0.1 when `LOCAL_WORKSPACE=enabled` in `.dev.vars`. Use sample tasks here. Production builds require Cloudflare Access.

After a schema change, run `npm run db:migrate`. Run `npm run check` to typecheck, build the Worker and client, and run the full test suite. GitHub Actions runs the same check on pushes and pull requests. Use `npm test` to repeat the suite against an up-to-date build.

For browser tests with isolated sample records, run the following in a separate PowerShell session. Close the session when finished. The fixture store persists between runs under the ignored Wrangler directory.

```powershell
npx wrangler d1 migrations apply DB --local --persist-to .wrangler/fixtures
$env:KABINET_LOCAL_FIXTURES = "1"
npm run dev -- --port 5187 --strictPort
```

Open http://127.0.0.1:5187/ for these tests. Use a second tab to exercise conflicts. Both tabs use the same local D1 database. Use `node --test tests/phase3.test.mjs tests/library.test.mjs tests/routines.test.mjs` for temporary D1 tests of migration safety, dashboard projections, revision checks, finances, Markdown, bookmarks, habits and journal entries.

Run `node --test tests/reminders.test.mjs` to check scheduling, retries, quiet hours, and rescheduling against temporary local D1 databases with simulated delivery. Kabinet uses Asia/Manila time for deadlines, calendar entries, and quiet hours.

After a production build, run `node --test tests/production-worker.test.mjs`. This loads the generated Worker in Miniflare with a local signing key, temporary D1 and a simulated push service. It checks Access decisions, the linked task deadline through move and undo, and scheduled push through the queue. It never contacts the live workspace or a push provider.

## Phase 4 local development

Phase 3 is live through 0012. Phase 4 adds [0013_assistant.sql](./migrations/0013_assistant.sql) and is for local verification until approved. The Phase 3 rollout instructions below are historical. Do not apply their pending range to a Phase 4 checkout.

See the [Phase 4 acceptance report and production runbook](./phase4-readiness.md) for the verified baseline, private backup and restore checks, provider configuration, rollout gates and rollback.

Use the isolated fixture instructions above with **synthetic data only**. Development always uses two offline adapters, Demo A and Demo B, even when provider secrets exist. They identify the selected configuration and can move a selected session given a Manila timestamp such as `2030-06-01T14:00`. The integration suites exercise the remaining tools using deterministic responses.

### Assistant

- Open Pip from any page. Describe what you want to look up or change. Name the relevant items, such as a task and its project. Pip can use the current view for questions like "What's here?".
- Ask "What is my schedule this week?" for the Monday through Sunday calendar in Manila time. Follow with "How about next week?" and "Check the calendar" to refresh next week's events, work sessions and open deadlines. Pip looks back up to six turns in the same chat. After changing topics, name the day or week again.
- For availability, name a day or week, such as "When am I free next week?" The calendar lookup supplies occupied times only. For a list of event titles, ask for the agenda.
- Shared weekly time ranges show a preview before saving. When Pip adds events, it checks for duplicates in the request and on the calendar. "Studio" and "studio" at the same start time count as a duplicate. If any event conflicts with this rule, Pip saves none of the proposed events.
- Say “Search notes for proposal” to run a literal search without AI. Tasks, projects and bookmarks work too. Open-ended workspace questions can also find related records by meaning. Cloudflare creates embeddings incrementally, up to 12 documents per eligible request. Long documents use excerpts. Search falls back to text when the semantic index is unavailable. Calendar agenda and literal search keep working when Groq reaches a rate limit.
- Follow a list with “Move the second one to Friday.” Pip uses the order shown and rechecks the revision. A date-only move preserves the time. A task without a deadline needs a time. Old replies without linked records require a new lookup.
- Try “Turn my proposal notes into tasks and schedule them next week.” Review up to five tasks, edit titles and Manila session times, then save together. Conflicts stop the whole save. The reply offers grouped Undo, which can be blocked by later edits. “Schedule those next week” can reserve sessions for an existing task list.
- Pip saves clear preference statements like “I prefer mornings for thesis work.” Use “Use afternoons this week” for an exception through Sunday. Review, change or forget preferences in Settings → Assistant. Forgetting excludes the original decision turn from recall and keeps it in chat history.
- A new conversation starts without the prior conversation thread. Relevant saved decisions and excerpts from other chats may still be shared with the selected provider. Expand Related chats to revisit sources. Journal and finance records require an explicit request. Their tables are excluded from the semantic index. Keep sensitive material out of ordinary notes if it should stay out of search.
- Ask directly to create, edit, delete or move records. Confirm deletions in the preview. To delete a named record, give its full name, including punctuation such as the middle dot in "Draft · internal". Include a date like 2030-06-01 to distinguish same-name events. Ambiguous matches require more detail. Use separate commands for task status and task field edits. Pip cannot configure push devices, change provider credentials or enable email.
- Pip checks for conflicts when creating, extending, moving or restoring a work session. If the calendar changes during the check, review the current schedule and try again. A failed change leaves the session, pending reminders and recovery history intact.

### Provider configuration and release checks

In a production build, available configurations come from Worker bindings only. The primary pair is the secret `OPENAI_API_KEY` and `OPENAI_MODEL`. An optional second pair uses `OPENAI_SECONDARY_API_KEY` and `OPENAI_SECONDARY_MODEL`. Groq uses the optional secret `GROQ_API_KEY`. When Groq is the only configured service, new installations default to GPT-OSS 120B. The existing stored label Groq still maps to GPT-OSS 20B. Production builds bind Workers AI as `PIP_AI` and the 384-dimensional cosine Vectorize index `kabinet-pip` as `PIP_INDEX`. Apply migration 0014 before this Worker. Local development uses offline adapters and text search. No fallback automatically switches provider or purchases usage. Keep both accounts on Free for a hard spending limit.

The optional release comparison runs once per explicitly queued row in `pip_evaluation` following reminder dispatch. Each Groq model receives two identical synthetic tool requests. It stores only timing and grades. No proposed actions run. An interrupted run stays claimed to avoid retries.

 Only provider labels reach Workspace Settings at `/?view=settings`. A missing selected configuration disables requests until the owner chooses another one. Switching applies to the next request across clients. The [Responses adapter](./workers/assistant-provider.ts) uses streaming, [function calling](https://developers.openai.com/api/docs/guides/function-calling) and `store: false`. Never put provider secrets in client environment variables. Do not assume provider logs can be erased through Kabinet.

Run with Node 24, email build variables unset and the existing locked dependencies.

```powershell
npm run check
```

The built Worker suite intercepts all outbound calls, including Access, OpenAI and push. It uses independent signed sessions, synthetic credentials and temporary D1. The local D1 tests cover history failure, selective undo, reminder timing, stale writes, recovery clearing and a private synthetic upgrade rehearsal.

Before production use, follow the [Phase 4 runbook](./phase4-readiness.md). Require exactly 0001–0012 applied and only 0013 pending. Keep all assistant data and migrations during Worker rollback.

## Phase 3 usage and data

The dashboard opens at `/`. Use **Jump to** or **Ctrl/⌘ K** to search views and actions. Use the arrow keys and Enter to open a result. On smaller screens, **More** in the bottom bar opens the same switcher.

Add tasks directly on the dashboard. In Tasks and Board, filter by priority, title or project. Drag a card to a different column or choose its status. Calendar switches between month and week views. On the finance chart, use the pointer, touch or arrow keys to read daily amounts.

Use Light or Dark in the navigation or select the red moon on the dashboard to change the workspace appearance on all devices. The workspace follows the device’s reduced motion setting. The moon uses a locally stored [lunar frame](https://svs.gsfc.nasa.gov/vis/a000000/a005100/a005187/frames/730x730_1x1_30p/moon.0595.jpg) from [NASA’s Scientific Visualization Studio, Ernie Wright](https://svs.gsfc.nasa.gov/5187/). Its color is applied in CSS. The image stays at full moon regardless of the current lunar phase.

Customize previews both modes and saves the appearance, built-in wallpaper, selected widgets, order and widths to D1. Drag the rows or use the move buttons. Wide widgets use two columns where space permits. Reset layout restores all ten widgets and keeps the current appearance and wallpaper. The visible workspace rechecks data every 30 seconds and on tab return. Save before closing a tab. Writing drafts stay in memory.

- **Notes and bookmarks** use separate folders. Removing a folder returns its items to Unfiled and advances their revisions. Markdown preview supports headings, lists, quotes, code, emphasis, rules and HTTP(S) links. HTML is escaped and images stay as text. Note and journal text searches use POST to avoid putting search terms in browser history.
- **Finances** uses Philippine peso centavos. Transactions determine income and expenses. Subscriptions forecast payment dates and send optional reminders. Record the actual expense separately. Short months use the final day for a missing payment date and resume the original day when available.
- **Habits** count check-ins against a Monday–Sunday goal. A daily streak ending yesterday stays active until the end of today in Manila. A delete checks both settings and history revisions. **Journal** stores one entry per Manila date. The dashboard shows only dates with entries.
- **Reminders** use the time on the individual habit, journal prompt or subscription and the feature's lead time, channels and quiet hours under Alerts. Personal push text is generic. A completed habit or saved entry cancels the corresponding pending alert. A personal reminder already handed off on a given occurrence date is suppressed on the same channel and device after a time edit. The scheduler reserves up to eight batches of 50 targets per minute. Larger simultaneous bursts may outlast a short lead time. Email remains disabled.

### Historical Phase 3 upgrade and rollback

The expected production baseline is 0001–0006. Require explicit approval for the private preflight, backup and rollout. The exact pending migrations must be 0007 (library), 0008 (finances), 0009 (routines), 0010 (dashboard), 0011 (personal reminders) and 0012 (personal record integrity). Wrangler applies **all** pending migrations. Stop if the list differs. The final migration adds a partial index for habit prompts and records the type and UUID of deleted personal records. Triggers reject delayed create requests for those IDs. They retain no deleted content and do not affect the original task or reminder tables.

**Local release checks** use Node 24 and the locked packages. Leave both email build variables unset. The server build can include a local development variables file. Never upload the build directory manually. Deploy only via the generated Wrangler configuration.

```powershell
npm run db:migrate
npm run typecheck
npm run build
node --test tests/reminders.test.mjs
node --test tests/phase3.test.mjs tests/library.test.mjs tests/routines.test.mjs tests/finance-conflict.test.mjs
node --test tests/production-worker.test.mjs
npx wrangler deploy --dry-run --keep-vars
```

**Rollback** favors the recorded Phase 2 Worker version with the additive schema left intact. Before rollout, check the version is available for [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/), its bindings still exist, and the legacy views and columns work against the rehearsal database. Keep its ID, configuration snapshot and the reviewed release hashes privately. Without a Git baseline, preserve a private copy of the reviewed source excluding credentials, local databases and generated artifacts.

- Stop edits and record the latest bookmark, deployed version, queue backlog and delivery states. Check whether another Cron run could enqueue new work. Prefer a window with no imminent reminders, retries or in-flight deliveries. Let Phase 3 settle its own work before returning to Phase 2. If draining is unsafe, stop and obtain permission for temporary scheduler or consumer changes. Do not purge the queue or manually replay messages.
- When authorized and compatible, use `npx wrangler rollback <previous-version-id>` from the project root. Verify the deployed version, bindings, Access, existing tasks, scheduled handler and queue. Reload open clients to avoid stale asset references. Keep all Phase 3 tables, revisions and delivery records. Phase 2 cannot process personal reminder tokens or expose personal tools. Reconcile outstanding tokens before resuming Phase 3. Treat sending, sent and unknown outcomes as possible handoffs. Never reset these to queued.
- For a partial migration, keep the compatible Worker in place. Inspect the applied history, actual objects, integrity and preserved rows. Identify the failure and rehearse any forward repair on a fresh private copy. Get approval for changed scope. Do not drop tables or edit migration history to force another run.
- Database recovery requires separate explicit approval, including any pause of Cron or Queue consumption. Preserve a new private export and bookmark first. Reconcile post-backup edits, revisions and deliveries before choosing a recovery point. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) replaces the database in place and retains seven days on Free. If a full restore is necessary, rehearse the export and reconciliation in isolation before any remote recovery. Verify history, integrity, all restored records and handoffs before resuming service.

## Cloudflare setup and acceptance checks

The existing Worker is `personal-workspace-organizer` with the `personal-workspace` D1 database. Keep the Worker name, database UUID and Access application stable. Get approval before provisioning resources, changing production bindings, applying remote migrations or deploying.

### Existing production workspace

1. After approval, inspect `npx wrangler whoami`, `npx wrangler deployments status`, `npx wrangler d1 info personal-workspace` and `npx wrangler d1 migrations list DB --remote` privately. Match account, hostname, active version, DB UUID, migration history and actual schema. Compare binding types, dashboard variables and secret names, verify no local bypass or email binding, and check the Access application covers the entire hostname. Static assets such as the manifest and push script rely on edge Access. Stop on any identity, drift or protection failure.
2. Check the current producer and consumer, five-message batch, one-second timeout, three retries, 15-second delay, minute Cron, backlog and errors. Compare with `build/server/wrangler.json`. Require `keep_vars`, disabled preview URLs, no `LOCAL_WORKSPACE`, and no email binding. Check available Free quotas before a quiet editing and delivery window. Ask the owner to save and close all clients during that window. Leave Access, Cron, Queue and secrets unchanged.
3. Save the Worker version and `npx wrangler d1 time-travel info personal-workspace --json` in an owner-only directory outside this workspace and synced folders. Capture CLI output privately, including errors and any signed URL. Export with `npx wrangler d1 export DB --remote --output <private-path>`. Record file size and SHA-256 immediately. Independently compare live table counts and ordered record fingerprints with the export, including task fields, revisions, settings, push devices, reads and delivery states. Never print raw values or place the backup in source control, application logs or the vault.
4. Run `node scripts/rehearse-upgrade.mjs <private-path> <recorded-sha256>` using only a trusted complete D1 SQL export. The script verifies the hash and restores into empty in-memory SQLite. Exports can insert tasks before creating projects, which can fail with a direct Wrangler local import. Only the isolated import defers enforcement by turning foreign keys off. The script re-enables them before checking the six-migration schema, integrity and foreign keys, then applies each reviewed migration in a transaction, rechecks integrity and verifies every original application row. This does not verify the live source independently. Stop on any discrepancy.
5. Recheck version, bookmark, pending files, queue, editing window and baseline immediately before applying `npx wrangler d1 migrations apply DB --remote`. If writes occurred, reconcile and repeat the backup and rehearsal. Verify history through 0012, integrity, foreign keys, original fingerprints and legacy views before changing the Worker.
6. Rebuild the reviewed source, rerun built-Worker tests and dry run, then deploy with `npx wrangler deploy --keep-vars` from the project root. Confirm Wrangler redirects to `build/server/wrangler.json`. Compare version, variables, binding and secret names, Queue, Cron, email absence and Access with preflight. Check [Kabinet](https://personal-workspace-organizer.richardjr822.workers.dev/), static assets, data routes and signed-out responses without inserting test data. Review errors and resource usage before reopening clients. Complete authenticated and device checks below with the owner.

### Free-plan monitoring

Measure CPU for dashboard, sync, Cron and Queue, along with D1 reads, writes, database size, queue operations, backlog and retries. [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) allows 100,000 requests per day and 10 ms CPU per HTTP or Cron invocation. [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) includes five million reads and 100,000 writes daily. [Queues Free](https://developers.cloudflare.com/queues/platform/pricing/) includes 10,000 standard operations daily, typically three per delivery before retries.

The high-load local test uses 200 daily habits, one device and seven days of lead time. With all 1,400 jobs already sent it read 3,022 rows in one tick. Sustained at that rate, Cron alone would use about 4.35 million reads daily. More devices, long lead times and frequent refreshes can exhaust the shared allowance. Prefer shorter practical lead times for recurring prompts. Allow several minutes for larger bursts. Above 400 simultaneous targets, the next tick only handles occurrences still in the future. Check usage before increasing volume. Never enable paid services automatically.

### Fresh installation only

1. Sign in with `npx wrangler login`. Run `npx wrangler d1 create personal-workspace` on the free plan. Set the existing DB binding's `database_id` in `wrangler.jsonc` to the new UUID. Apply the migrations with `npx wrangler d1 migrations apply DB --remote`.
2. Create the `personal-workspace-reminders` queue before deploying. Run `npm run build` and `npx wrangler deploy`. The Worker denies workspace requests until its identity settings are configured. Protect the entire Worker with a [Cloudflare Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/). Use an Allow policy for the owner's exact email and the configured identity provider. The plan proposes [Google sign-in](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/).
3. In the Worker dashboard, add three [secret bindings](https://developers.cloudflare.com/workers/configuration/secrets/). Set `ACCESS_TEAM_URL` to the HTTPS team domain without a trailing slash, `ACCESS_AUDIENCE` to the Access application audience, and `WORKSPACE_OWNER_EMAIL` to the approved email. Deploy these settings.

### Reminder channels

Local development uses the `personal-workspace-reminders` queue simulator and disables external push and email. To invoke the reminder scheduler locally, open `http://127.0.0.1:5173/cdn-cgi/local/scheduled` while the development server is running.

Production uses the `personal-workspace-reminders` Cloudflare Queue for the `REMINDER_QUEUE` binding. The Worker dispatches every minute and the consumer retries up to three times with a 15-second delay per queued message. [Cloudflare Queues configuration](https://developers.cloudflare.com/queues/configuration/configure-queues/)

- **Browser push** requires one P-256 VAPID key pair. Generate it in a private terminal with `npx web-push generate-vapid-keys`. Store the matching base64url keys as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in the Worker settings. Set `VAPID_SUBJECT` to a `mailto:` or HTTPS contact URI. Keep the private key in Worker secrets and out of local development files and logs. Browsers must subscribe again after a VAPID key rotation. [VAPID specification](https://www.rfc-editor.org/rfc/rfc8292.html)
- **Email** is deferred. A default build omits the `EMAIL` binding. After approval, [onboard a sender domain](https://developers.cloudflare.com/email-service/get-started/send-emails/) and verify the destination matching `WORKSPACE_OWNER_EMAIL`. Set the Worker secret `EMAIL_FROM`. For every email-enabled build, set the process variables `KABINET_EMAIL_DESTINATION` to the verified owner and `KABINET_EMAIL_FROM` to the same sender as `EMAIL_FROM`. Verify the generated [email binding](https://developers.cloudflare.com/email-service/configuration/send-bindings/) has a single matching destination and sender. Addresses appear in the generated server configuration and Wrangler output.

### Owner and device acceptance

Use two devices after rollout. Prefer normal edits you already intend to make. Use clearly named samples only where appropriate. Never replace an existing journal entry or change a real financial record just for testing.

- [ ] Sign in on laptop and phone. Check a signed-out profile receives an Access challenge. In a separate profile, verify an unapproved account cannot read or save workspace data.
- [ ] Add a task with a deadline on the phone. On the laptop check Dashboard, Tasks, Board and Calendar on tab return or within 30 seconds while visible. Link a session, move it and undo it. Confirm the task deadline never moves.
- [ ] Resize and reorder widgets, then change appearance and wallpaper. Check the second device and reload. Verify note, bookmark, budget, transaction, habit and journal changes in both directions. Edit the same draft on both devices and confirm the second save requires review.
- [ ] Install the app and open it from the Home Screen on iOS before subscribing. On available iOS and Android devices, test navigation, keyboard, permissions and relaunch. Save the original alert settings, then register each device under Alerts.
- [ ] Set a short Manila quiet window. Schedule one sample session inside it and another just after it, both with alerts due during quiet hours. Check in-app alerts. Close all tabs and installed windows. Only the still-upcoming session should push after quiet hours, once per subscribed device. Tap it to open Alerts. Expect no email.
- [ ] Move a session before its first alert, then undo before the replacement alert. Expect a single alert at the restored time. Complete the task from the laptop and confirm that the phone drops upcoming work. A provider can still deliver a message already handed off.
- [ ] Check generic lock-screen text for a personal prompt. Complete a habit, save a journal entry and reschedule a subscription before their alerts. Verify no obsolete or duplicate pushes. Restore original settings and remove only disposable samples where supported.
