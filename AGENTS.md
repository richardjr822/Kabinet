# Kabinet

- For local setup, D1 migrations, and isolated browser fixtures, see [Local development](personal-workspace-organizer.md#local-development).
- For Pip, scheduling, and undo terminology, see the [glossary](GLOSSARY.md).
- Verify changes with `npm run check` on Node 24 with `KABINET_EMAIL_FROM` and `KABINET_EMAIL_DESTINATION` unset. The [Worker fixture](tests/workspace-fixture.mjs) loads the compiled app, so `npm test` alone can exercise an older build.
- Before release work, read [Phase 5 readiness](phase5-readiness.md). Its results apply to the [recorded snapshot](phase5-source.sha256). Recheck open blockers against the current revision.
