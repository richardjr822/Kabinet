# Kabinet Phase 5B UI and browser acceptance

15 December 2026 · Asia/Manila

**Recommendation.** Accept the local UI changes for integration. Keep physical-device and installed-app acceptance open before release sign-off. The browser pass exercised both empty and populated workspaces using disposable loopback fixtures.

## Environment and coverage

- T3 Code’s Chromium 152 preview with independent Default and Incognito profiles on Windows. The populated fixture listened on `127.0.0.1:5397` and the empty fixture on `127.0.0.1:5398`. Each used its own in-memory Miniflare D1, local signed identity, and two offline Assistant configurations. The push setup test used a generated local key and the denied-permission path. All fixture traffic stayed local.
- Production-mode builds and type checking ran in temporary source copies. Copies excluded environment files, existing builds, caches and local D1. They reused the installed dependencies. No Git metadata was available. The browser review included the existing workspace navigation and appearance edits and the concurrent Geist, dashboard landscape and paper assets present in the integrated source snapshot.
- Type checking and the production-mode build passed. The final isolated source passed all 81 automated tests with zero failures or skips. Both fixture listeners were stopped and their preview tabs closed after verification.
- The populated layout sweep loaded all 17 surfaces at each of six viewport sizes. The empty sweep loaded all 17 at 320 × 680 and 1440 × 900. These 136 rendered states covered document and panel overflow, initial control names, and small button candidates. A further 48 renders revisited Tasks, Board, Projects, Calendar, Notes, Bookmarks, Finances and Personalization across the same six sizes. The sweeps supplemented direct clicks, typing, native drag-and-drop and keyboard interaction in top-level tabs.

| Viewport | Direct browser checks |
| --- | --- |
| 1440 × 900 | Desktop navigation, dashboard in light and dark, widget drag, customization save and cancel, calendar drag, Assistant, and second-profile writes |
| 1280 × 800 | Dashboard and sidebar visual review, Alerts settings, notification-denied UI, service worker registration and Focus controls |
| 768 × 1024 | Board movement and focus recovery, milestone completion and Focus timer controls |
| 390 × 844 | Customization, Markdown and notes conflict, tags and folders, finance dialog, habit history, journal focus mode, calendar move and undo, plus a 200% root text-size probe |
| 320 × 680 | Menu, touch-sized appearance controls, task creation and editor, Assistant draft navigation and streaming, Memory and Recovery confirmation, and layout sync |
| 844 × 390 | Landscape calendar and Customize dialogs, Escape and editor scrolling |

## Views reviewed

| Surface | Browser acceptance |
| --- | --- |
| Dashboard | Empty and populated widgets, links, large PHP totals, long project text, sidebar state and both appearances. Inspected the landscape artwork, paper texture and wallpaper controls in context. |
| Personalization | Native widget drag and move buttons, add and remove, width selector, live layout and wallpaper previews, Escape, save and second-profile preference conflict. |
| Tasks | Created a task using Enter, reviewed the 40-record fixture and unbroken titles, opened the editor and verified Escape focus return. Updated a task on the second profile during a Recovery conflict. |
| Kanban board | Changed the lane with the status select and verified the move announcement and focus on the moved task. The select is the pointer and keyboard movement control. |
| Projects | Reviewed an extended project name, linked task and progress. Toggled a milestone and saw the reopen action. |
| Calendar | Arrow-key date navigation, recurring lunch and linked task deadline, native drag into a move preview, landscape Escape, and mobile Move and Undo. Moving the session to 2 PM preserved its 5 PM task deadline. |
| Focus tools | Stopwatch start and pause, timer status and linked-task picker. Selected soft rain, saw the enabled volume control, and returned to Off. |
| Notes | Opened the 16,638-character Markdown preview, returned to Write, and tested second-profile editing with the draft still recoverable. |
| Bookmarks | Applied the tag filter, reviewed the saved link’s new-tab label and used the folder manager without following the synthetic external URL. |
| Finances | Reviewed ₱999,999,999.99 income and expense values, monthly controls, daily-total disclosure and draft dismissal. Saved a synthetic ₱1,234.56 expense and saw the amount and confirmation. |
| Habits | Checked in, verified the pressed state and 1 of 5 weekly progress, and opened the check-in calendar. |
| Journal | Opened a 26,690-character entry, entered and exited writing focus with Escape, saw focus restoration, and verified that leaving with a draft invoked the stay/discard safeguard. |
| Alerts | Reviewed five synthetic reminders, marked one as read, saved 22:00–07:00 Manila quiet hours, and checked both unavailable and denied push states. |
| Assistant | Reviewed the picker, selected records, preserved a draft across views, let a send finish after navigating to Tasks, handled a provider interruption and simulated a browser stream ending mid-record. |
| Memory | Saved a synthetic memory, dismissed Forget with Escape, then confirmed and verified removal. |
| Recovery | Checked two records, exercised a stale batch and later-edit feedback, undid the remaining eligible record, and canceled Clear History from its focused confirmation. |
| Workspace Settings | Switched the provider selector in one profile and continued the same conversation on the other using the second stub. |

## Visual, accessibility and interaction findings

- The dashboard’s monochrome widgets, hierarchy and translucent surfaces hold up in light and dark. Long titles wrap and large totals remain readable. Sampled text tokens measured 5.64:1 for muted text on the light canvas and 8.77:1 on the dark canvas. Field outlines measured 3.19:1 in light and 3.98:1 in dark against their respective field colors. These are token pair measurements. Translucent wallpaper composition also received visual review.
- At 320px the two mobile appearance buttons now measure 44 × 44 CSS pixels. The expanded menu follows visual and keyboard order. Escape returns to Menu and selecting a view moves focus to the named main landmark. The main landmark carries the current page heading.
- Customize previews widget order and widths. Cancelling restores the saved configuration and returns focus to its trigger. At 200% root text size, the original narrow dialog clipped the widget row and header. Calendar and Finances also overflowed. The final build had zero measured horizontal overflow for all three at 390 × 844. Customize also fit at 844 × 390 with a single scroll region and a reachable Cancel button.
- Assistant drafts stay in tab memory when navigating inside Kabinet. Assistant refresh suspends while its view is hidden and resumes on return. An active send may finish while browsing another view. The result log has a keyboard stop, follows new output while the reader is at the end, and has a separate progress announcement. The long reply with a continuous reference wrapped at 320px. Focus returned to the composer after send and moved to the alert on interruption.
- Memory removal and Recovery clearing have named confirmations with Cancel focused first. Escape dismisses them and returns to the trigger. The folder manager returned focus to Manage Folders after Escape. Task creation announces progress and success. Disabling the no-preference media rules in the browser changed Customize’s animation from `enter-dialog` to `none`. Assistant blur now follows the reduced-transparency and increased-contrast preferences.
- Mobile page chrome allows for safe-area insets. Editable text fields retain at least 16px at coarse pointer sizes where the shared rule applies. Browser typing and scrolling were exercised in resized desktop Chromium.

## Cross-client results

| Scenario | Result |
| --- | --- |
| Return refresh and layout synchronization | The second profile kept its unsaved Hills preview, warned about the other profile’s save, and disabled Save. Load Latest showed the saved light appearance, Tide wallpaper and layout. The headless refresh probe exercised the focus-event handler. |
| Note draft during a remote edit | A visibility-event revalidation showed the newer saved note and disabled Save while preserving the local Markdown. Keep Editing My Draft let the user reconcile and save. |
| Provider change and conversation continuity | Both profiles opened the same conversation. The second request received `Stub B · 1 earlier turns` after the other profile selected OpenAI 2. Both labels used local stubs. |
| Interrupted response and draft recovery | A truncated provider response and a synthetic browser-side partial NDJSON response each raised a visible alert and preserved the original message for review. |
| Selective undo after later edit | The stale operation failed as a group. Recovery unchecked and disabled the later-edited task. Retrying with the other task reversed its priority and left the later edit in place. |

## Installed-app readiness and device checklist

The manifest served with standalone display, root start URL and scope, and decodable 192px and 512px icons. The signed fixture loaded and reloaded its launch path, and Chromium registered the same-origin `/push.js` worker. On denied permission, Alerts showed browser settings guidance and hid Turn on Push. The worker is for reminders and notification click-through. Launch and reload require a reachable workspace. The manifest currently supplies general-purpose icons.

- [ ] Install and launch from iPhone and iPad Home Screen and Android Chromium. Verify icon crops, standalone title and theme, navigation from a bookmarked view, sign-in return, and authenticated and expired-session reload.
- [ ] Test keyboard opening and dismissal in the Assistant, journal, long note and calendar form. Verify the caret, focused control, and save action remain reachable through rotation, especially near notches and the home indicator.
- [ ] Check real tap and scroll behavior, including native date/time pickers, momentum, nested log and modal scrolling, widget reorder buttons, and calendar Move in portrait and landscape.
- [ ] Run VoiceOver, TalkBack and a desktop screen reader through nav, dialogs, date controls, live feedback and Recovery. Check native text scaling, reduced motion and increased contrast.
- [ ] Use the separate notification acceptance environment for initial prompt, allow, deny, revocation, repair, and notification tap from a closed app. Verify permission UI in a browser tab and when installed. Keep delivery verification gated on that environment.
- [ ] Check sound start, volume and interruption on a phone, then return after device lock or backgrounding to verify timer and workspace refresh.

## Files changed

| File | Phase 5B changes |
| --- | --- |
| [app/routes/workspace.tsx](/D:/Projects/my-workspace/app/routes/workspace.tsx) and [app/workspace.css](/D:/Projects/my-workspace/app/workspace.css) | Named main landmark, mobile menu and controls, safe-area styles and retained Assistant state. Connect Customize to the in-progress widget layout. |
| [app/root.tsx](/D:/Projects/my-workspace/app/root.tsx) | Enable viewport safe-area inset reporting. |
| [app/Customize.tsx](/D:/Projects/my-workspace/app/Customize.tsx) and [app/dashboard.css](/D:/Projects/my-workspace/app/dashboard.css) | Restore modal focus, preserve usable widget controls under text enlargement and support short viewports. |
| [app/calendar.css](/D:/Projects/my-workspace/app/calendar.css) and [app/finances.css](/D:/Projects/my-workspace/app/finances.css) | Keep the month controls within the enlarged-text layout. |
| [app/AssistantView.tsx](/D:/Projects/my-workspace/app/AssistantView.tsx) and [app/assistant.css](/D:/Projects/my-workspace/app/assistant.css) | Preserve drafts, manage streamed output and focus, add dismissal and confirmation behavior, and honor accessibility preferences. |
| [app/PlanningViews.tsx](/D:/Projects/my-workspace/app/PlanningViews.tsx) and [app/library-editors.tsx](/D:/Projects/my-workspace/app/library-editors.tsx) | Announce task creation and restore focus from library dialogs. |
| [scripts/phase5-ui-fixture.mjs](/D:/Projects/my-workspace/scripts/phase5-ui-fixture.mjs) | Disposable Worker browser fixture with synthetic stress data and guarded local providers. |

To reproduce, build a disposable source copy using Node 24 and the installed dependencies from the integrated tree. Exclude .dev.vars, environment files, local databases, caches and existing builds. Leave both Kabinet email build variables unset. Run `npm.cmd run typecheck`, `npm.cmd run build` and `node --test --test-concurrency=3 tests/*.test.mjs` there. Start `node scripts/phase5-ui-fixture.mjs` for the populated profile and append `--empty` for the separate empty origin. Stop the fixtures with Ctrl+C.

## Remaining limitations and integration requirements

- Browser coverage used Chromium and CSS viewports. The 200% probe enlarged root text in the test document. Native pinch or browser zoom, actual touch gestures, a software keyboard, assistive speech output, OS notification prompts and installed launch still need device evidence.
- Drafts are tab-local. Reload or tab closure can discard them after the browser leave warning. Mobile widget and calendar actions use buttons as the tested alternatives to native drag. Browser render measurements do not establish physical pointer behavior or edge performance.
- Freeze the combined source and lockfile before release. Include the concurrent design assets, configured font package, latest tests, and server-side fixes. Verify whole-host Access for the manifest, icons, fonts and push worker, and authenticated reload in the installed app. [Phase 5C operational report](/D:/Projects/my-workspace/phase5-security-performance-report.md)
- Align the UI for canceling a send, retrying an ambiguous write and explaining what may already have committed with the final Assistant receipt and idempotency contract. Keep workspace form size limits, provider consent and retention, and calendar or recovery write guarantees with the server and integration review. [Phase 5A functional report](/D:/Projects/my-workspace/phase5-functional-report.md) · [Phase 5C operational report](/D:/Projects/my-workspace/phase5-security-performance-report.md)
