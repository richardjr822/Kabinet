# Kabinet Phase 5A functional verification

15 December 2026 · Asia/Manila

**Readiness recommendation.** Proceed to integration with the three fixes below. Treat Phase 4 as pending release acceptance until the integration thread resolves or explicitly accepts the two replay gaps. The last verified production checkpoint remains 0012, with 0013 pending. This audit used Node 24.13.1, temporary synthetic Miniflare D1 and in-memory SQLite. Provider and notification responses were simulated. Production access, backups, live AI, external notification handoffs, shared D1 and deployment were outside the audit.

## Feature acceptance matrix

| Approved feature | Result | Evidence and boundaries |
| --- | --- | --- |
| Dashboard | Pass after fix | Open tasks, project progress, agenda, focus history, finance totals, notes, bookmarks, habit check-ins, journal dates and reminders follow stored data. Completing the linked task removes its upcoming projections and retains progress and history. Ongoing multi-day entries now appear in the agenda. |
| Personalization | Pass for saved settings | Widget add, remove, reorder and standard/wide layout are wired to validated preferences. A second client reads the saved layout, appearance and wallpaper. A stale write is rejected. Light and dark appearance are selectable. The separate stored theme field has no manual selector in the inspected UI. |
| Tasks and Kanban | Pass | List, board, project and dashboard use the same task ID. Title, priority, deadline and project changes use revision checks. A repeated status submission preserves the revision. Completion and reopening use the same task record. |
| Projects and milestones | Pass | Projects persist a repository URL. Milestones require an existing project. Repeated milestone toggles with the same revision cannot reverse the first toggle. Project completion counts track task mutations. |
| Calendar | Pass after fixes | Manila deadlines, events, recurring series, linked sessions, manual movement and undo all use the shared records. Monthly event recurrence skips invalid days. The assistant checks overlap when it places or restores work. Manual scheduling permits overlaps. Drag-and-drop wiring was inspected. |
| Focus tools | Pass for server behavior | Only one timer can be active. Pause and end use revisions, and history retains the linked task and measured elapsed time. Pomodoro, break and stopwatch are implemented. Ambient sound uses client-side Web Audio and was inspected in source. |
| Notes | Pass | Markdown survives round trips and supports private full-text search. Folder removal unfiles items and advances their revisions. Rendering tests cover formatting, escaped HTML and external images remaining text. |
| Bookmarks | Pass | Separate folders, tag normalization, compound filtering, pagination and HTTP(S) validation passed. Duplicate or stale mutations preserve the current record. |
| Finances | Pass | PHP income, expenses, budgets and subscriptions use integer centavos. Category type and reference constraints hold. Month moves and stale draft lookups passed. Leap days, year rollover and weekly, monthly and yearly payment dates passed. |
| Habits | Pass | Goals, check-in revisions, best and current streaks, Monday rollover and removal with check-in-history guards passed. Completed dates suppress pending reminders. |
| Journal | Pass with a replay gap | Manila-date validation, create, edit, search, reminders, Assistant delete, recreation and draft conflicts passed. Positive stale revisions remain blocked. A delayed revision-zero create can recreate a deleted date. Direct manual delete is absent from the journal editor. |
| AI Assistant | Pass after fix with a replay gap | Scoped context, continuity, configuration switching, authorized writes, transactional history, selective undo, restoration and cancellation passed with offline adapters. An identical retried create can commit twice. |

Browser interaction and audio playback belong to the UI verification thread. The local Worker tests exercise signed HTTP requests and server-rendered output. The approved plan and Phase 4 notes supply the acceptance baseline. [Approved requirements](</D:/Obsidian/10 Projects/Personal Workspace Organizer/Personal Workspace Organizer.md>) · [Phase 4 readiness](/D:/Projects/my-workspace/phase4-readiness.md)

## Connected workflows and data integrity

- Two independent clients submitted the same task create concurrently. Both received success and exactly one task existed. Competing edits at the same revision produced one success and one conflict. A repeated board status request acknowledged the original transition without incrementing the revision again.
- The shared task appeared in the dashboard, list, board, project and calendar deadline flow. A linked session moved from 10:00 to 14:00 Manila and back. Its reminder changed from 09:45 to 13:45 and back. The 17:00 deadline stayed on the task throughout. Completing the task removed its future session, deadline and reminders while project progress increased.
- Two focus starts raced and only one became active. A stale end after a pause was rejected. The later end preserved the selected task and one minute of history, which appeared in the Manila-day dashboard total.
- Across note, bookmark, finance and habit tests, duplicate inserts, stale edits and deletes, and delayed UUID creates were rejected or acknowledged without a second row. Folder unlinking and deletion shared a batch. A forced guard failure rolled back both an attempted task deletion and its retirement marker. D1 rejected orphaned references.
- Calendar tests covered recurring and overnight overlaps, exact start and end boundaries, and competing schedule writes at commit time. The 31st did not repeat in February. The finance projection selected December through 15:59:59 UTC and January from 16:00 UTC on New Year’s Eve. Journal dates, weekly habit progress and reminder quiet hours were also checked against Manila time.
- Server draft guards preserve the winning journal body, finance edits that move between months and saved layout preferences. The current client revalidates active views on return and periodically. Local tests verify independent refetches and revision checks. Physical-device behavior and unsaved text retention in the browser remain integration checks.

## AI Assistant and recovery

| Check | Result |
| --- | --- |
| Authorized changes and validation | Read-only requests reject writes. Writes require an allowed operation and area, the selected current record and revisions where applicable, and matching selected references for linked records. Invalid tool shapes and stale selections leave records and history intact. |
| Context and continuity | Local search and explicit targets limit shared data. Search shares a bounded set of matches or occupied intervals. Selected memory and previous turns carry across configured adapters. A missing selection cannot silently switch credentials. Settings and provider choice sync independently of chat and recovery. |
| Conflict and atomicity | Recurring and overnight overlaps block work scheduling. A calendar change between availability check and commit aborts the batch. Forced history failure leaves the session, move history, pending reminder, command, change snapshots and chat turn consistent. |
| Selective undo | Five changes were grouped. A later manual edit invalidated its selected change. A stale selection failed atomically. Retrying with the remaining records reversed those records and preserved the later manual edit. Calendar recovery also rechecks availability before it restores occupancy. |
| Restoration and clearing | Deleted notes and habit check-ins restored with higher revisions. Journal recovery uses the date retirement revision to reject an older generation. Clearing removes Assistant recovery snapshots and linked Assistant move history while preserving live records, chat, memory, manual move history and replay markers. |
| Interruption | Offline tests covered progressive deltas, cancellation, partial tool output, malformed provider responses and truncated streams. Cancellation before a D1 batch leaves no write. An interruption after a batch starts can leave an unknown result at the client. Chat and Recovery show the committed state. |

## Reminder verification

| Scenario | Simulated result |
| --- | --- |
| Cron, Queue and retries | Minute scheduling and Queue execution worked with the workspace closed in the harness. Retryable failures remained eligible, and jobs whose occurrence had started expired without a new handoff. A synthetic batch reached 400 targets and eligible remaining targets were picked up on the next tick. |
| Duplicate and uncertain delivery | Concurrent consumers handling the same token claimed it once. An ambiguous Queue publication reused its token. A provider handoff marked uncertain was retained and never replayed. |
| Quiet hours | Overnight Manila quiet hours held push and email. In-app alerts remained visible. On release, only still-due jobs could reach the simulated provider. |
| Moves, undo and cancellation | The current source, start, settings, device version and completion state are checked again before handoff. Stale work was suppressed when the session moved during push preparation. Rescheduling and undo recalculated reminders. |
| Personal reminders | Habit and journal completion suppressed queued notifications and in-app occurrences. Subscription reminders followed weekly dates and clamped monthly and annual dates. Changing a personal reminder time after a handoff did not produce a second handoff on the same date and recipient. |
| Failed publication | When both publication attempts failed, the next cron tick recovered the eligible lease. An obsolete token could not take the new reservation. |

Both channel paths used simulated delivery. Live email remains a deferred feature in the project checkpoint. [Reminder suite](/D:/Projects/my-workspace/tests/reminders.test.mjs)

## Migration and rollback compatibility

- The restore rehearsal imported synthetic SQL, checked its SHA-256 and exact baseline schema, and upgraded to 0013 with foreign keys enforced. The expanded 0012 fixture has records in every original application table, including linked records, revisions, reminder reads, devices, delivery outcomes and pending-replay markers. Ordered fingerprints matched after migration. Integrity and foreign-key checks passed. A wrong checksum failed before import. The 0006-to-0012 rehearsal also passed.
- Temporary D1 verified the new assistant settings, recovery guard and calendar clock. Task completion advanced the clock. A conflicting write failed without leaving a retirement marker. Both old personal UUID retirement and new task retirement blocked delayed inserts. Legacy reminder views and normal planning and journal reads and writes worked with 0013 present.
- A legacy journal insert can submit and report revision `1` although the 0013 trigger stores a higher revision. The test seeded a date at revision `7`, deleted it and recreated it using the legacy SQL. `RETURNING` reported `1`, while a loader returned `8`. Edits at revisions `1` and `7` affected zero rows. An edit using the reloaded `8` advanced the row to `9`. This reproduces the legacy statement and client revision assumption without using an archived Worker binary.
- For a Worker-only rollback, preserve 0013 and its retirement state. The legacy UI can continue using the actual revision from a fresh loader response. Any caller that caches the revision-one assumption must refresh before editing the recreated date. Phase 3 cannot read Assistant and Recovery UI data. The legacy revision-zero create protocol remains a distinct replay gap.
- The SHA-256 for `0013_assistant.sql` matched the reviewed value `C33B6D1E3F0CA7225D152CA8AD39DF9B4740A6D90FF7F29CABEBD931CDCE0000`. Existing migration files and the rehearsal script were outside the edit scope. [Restore rehearsal](/D:/Projects/my-workspace/scripts/rehearse-upgrade.mjs) · [Synthetic restore test](/D:/Projects/my-workspace/tests/rehearsal.test.mjs)

## Defects fixed

| Defect and impact | Root cause and fix | Regression |
| --- | --- | --- |
| Calendar recovery could restore work over a later appointment. The undo could also remove the only recovery point for the move. | Undo checked the selected entry revision and task eligibility, but ignored other calendar occupancy. When recovery restores or extends a work interval, it now checks the current calendar and guards the calendar clock inside the undo batch. | A later recurring overnight appointment blocks undo. A second test path inserts it after the free-time check and the batch fails. In both cases the moved session and recovery entry remain usable. Removing the event allows undo and preserves the deadline. |
| Journal recreation could return a conflict or the wrong revision after committing. | The revision read ran separately after the insert. A second client could edit before that read. Creation now batches the insert with the post-trigger revision read. Assistant actions still stage a single insert and capture the resulting row in their transaction. | Another client edits immediately after the batch. The first caller receives the revision it committed, the second edit survives, and a delayed write from before the deletion fails. |
| Dashboard omitted ongoing sessions or events that started before yesterday. | A one-day lookback excluded valid long entries. The agenda now determines overlap from each entry’s duration and caps recurrence expansion to the starts needed for the four-item agenda. | An expired event is excluded at its exact end, while longer single and recurring events remain visible across Manila New Year. |

## Unresolved issues and integration handoff

| Severity | Finding | Integration action |
| --- | --- | --- |
| Medium | A delayed revision-zero journal create can recreate the contents of a deleted entry at a higher revision. Reproduced using two D1 clients. The request contains no expected generation for an empty date and is identical to a legitimate recreation request. | Coordinate a date-generation precondition across journal loading, draft state and mutation paths. Include legacy-client behavior when designing the rollout. Recheck deletion, recreation and replay using both device clients. |
| Medium | Sequential submission of an identical Assistant create request produced two records and two turns. The protocol has no client command key to distinguish a transport retry from a second intended request. | Coordinate a stable key in the Assistant client and transactional deduplication on the server, including behavior after interrupted responses and history clearing. Until then, verify Chat and Recovery before repeating an interrupted command. |
| Low | The Journal editor has no direct delete command. Assistant deletion and recovery were verified. Personalization offers appearance and wallpaper while the separate persisted theme palette has no selector. | Have the UI and integration threads confirm whether manual journal delete and a distinct theme palette are part of the release acceptance. If manual journal deletion is added, include the date-generation guard in that workflow. |

The infrastructure and UI threads own their combined release checks. Re-run the repository typecheck, full suite and authoritative build on the final combined tree. Include the signed-owner and unapproved-account flows, desktop and phone sync, drag-and-drop, audio playback, installed-app and closed-app push, production migration approval and rollout gates in the relevant acceptance steps. [Phase 4 acceptance gates](/D:/Projects/my-workspace/phase4-readiness.md)

## Tests and files changed

- Added five functional tests covering concurrent planning and focus workflows, a journal post-commit race, recovery and calendar-clock races, 0012-to-0013 guards and legacy journal SQL, and ongoing agenda and Manila New Year boundaries. [Functional suite](/D:/Projects/my-workspace/tests/phase5-functional.test.mjs)
- Expanded the existing signed-Worker linked task test to read the dashboard, list, Kanban, projects and calendar from a second signed session. Populated all original tables in the existing 0012 restore rehearsal. [Worker suite](/D:/Projects/my-workspace/tests/production-worker.test.mjs) · [Restore suite](/D:/Projects/my-workspace/tests/rehearsal.test.mjs)
- The pre-change source suite passed 65 tests. The final focused source run passed all six tests across the new functional suite and restore rehearsal. Two additional synthetic reproductions confirmed the journal and Assistant replay limitations.
- A temporary copy passed `npm run build`, `npm run typecheck` and the full test directory with `node --test --test-concurrency=3`, for **81 passed, zero failed and zero skipped**. That count includes three tests added by another thread before the copy. The build used the locked dependencies available at copy time and wrote generated output in the temporary directory. The integration build will cover later concurrent changes.
- Phase 5A implementation files were [calendar.server.ts](/D:/Projects/my-workspace/app/calendar.server.ts), [calendar.ts](/D:/Projects/my-workspace/app/calendar.ts), [routines.server.ts](/D:/Projects/my-workspace/app/routines.server.ts) and [assistant-recovery.ts](/D:/Projects/my-workspace/workers/assistant-recovery.ts). The three test files linked above and this report are the remaining Phase 5A changes.
