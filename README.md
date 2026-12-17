<p align="center">
  <img src="public/kabinet-pip-192.png" width="96" height="96" alt="Pip waving from a filing cabinet">
</p>

<h1 align="center">Kabinet</h1>

<p align="center">
  <a href="https://github.com/richardjr822/Kabinet/actions/workflows/check.yml"><img src="https://github.com/richardjr822/Kabinet/actions/workflows/check.yml/badge.svg" alt="GitHub Actions check"></a>
</p>

**Kabinet is a private workspace for one person.** Plan your week, keep notes, and track routines and spending from a customizable dashboard. Kabinet runs on Cloudflare Workers and stores your records in D1.

A task can be due on Friday even if you plan to work on it on Wednesday. Kabinet keeps deadlines and work sessions separate, so you can move Wednesday’s session to Thursday without changing the deadline.

## What you can do

- **Plan work.** Group tasks by project, move cards across the board, and start a focus timer from a task.
- **Manage your calendar.** See events, work sessions, and open deadlines together. Set reminder lead times and quiet hours in Alerts.
- **Keep a library.** Write Markdown notes, organize bookmarks into folders, and search saved material.
- **Track routines and money.** Check in against weekly habit goals, write a daily journal entry, and track income, expenses, budgets, and subscriptions.
- **Ask Pip.** Look up your agenda, find a free hour, or ask the assistant to change a record. You can undo selected changes when later edits and calendar conflicts allow it.

Kabinet uses **Asia/Manila** time, Monday–Sunday weeks, and Philippine pesos (PHP).

## Run locally

Use **Node.js 24** and npm. Development runs with local D1 storage and offline demo providers for Pip. You can get started without a Cloudflare account or AI provider keys.

For a fresh checkout, run these commands in PowerShell.

```powershell
git clone https://github.com/richardjr822/Kabinet.git
cd Kabinet
npm ci
Copy-Item .dev.vars.example .dev.vars
npm run db:migrate
npm run dev
```

On macOS or Linux, use `cp .dev.vars.example .dev.vars` for the copy step.

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Use the numeric address because the development sign-in bypass checks for `127.0.0.1` and `LOCAL_WORKSPACE=enabled`. If you see **Workspace access required**, check both values and restart the dev server.

Local records persist under `.wrangler/`. Run `npm run dev` for later sessions and `npm run db:migrate` whenever new migrations land. For a separate set of sample records, follow the [isolated fixture instructions](personal-workspace-organizer.md#local-development).

### Try a work session

1. Open **Tasks**, enter “Draft proposal,” and set a deadline under **Task details** before adding the task.
2. In **Calendar**, choose **New entry** and select **Work session**. Give it a title, link it to “Draft proposal,” and reserve 45 minutes this week.
3. Use **Move** in the agenda to reschedule the session. The task deadline stays in place.
4. Open **Chat with Pip** and ask “What is my schedule this week?” The offline demo can show your local agenda.

Press <kbd>Ctrl</kbd> + <kbd>K</kbd> or <kbd>⌘</kbd> + <kbd>K</kbd> to jump between views. On small screens, use **More**.

## Verify changes

Leave `KABINET_EMAIL_FROM` and `KABINET_EMAIL_DESTINATION` unset and run the same check as [GitHub Actions](.github/workflows/check.yml).

```sh
npm run check
```

This generates types, runs TypeScript checks, builds the client and Worker, and runs the test suite. The [Worker fixture](tests/workspace-fixture.mjs) loads the compiled app, so `npm test` alone can exercise a stale build.

## How it works

| Area | Implementation |
| --- | --- |
| [Web app](app/) | React 19, React Router 7 with server rendering, and TypeScript |
| [Worker](workers/app.ts) | Cloudflare Access identity checks, request handling, and Pip |
| [Storage](migrations/) | Cloudflare D1 with ordered SQL migrations |
| [Reminders](workers/reminders.ts) | A Cron Trigger checks for due reminders every minute. A Queue consumer handles delivery and retries. |
| [Tests](tests/) | Node.js test runner, temporary databases, and the compiled Worker in Miniflare |

## Production and privacy

> [!IMPORTANT]
> The [Wrangler configuration](wrangler.jsonc) points to an existing workspace. Before deploying a fork, configure your own Worker, D1 database, queue, and [build-time bindings](vite.config.ts). Update the [Worker fixture](tests/workspace-fixture.mjs) to match your resource names and database ID. Keep `LOCAL_WORKSPACE` out of production.

Protect the entire hostname with Cloudflare Access, including static assets. The Worker verifies the Access token against `ACCESS_TEAM_URL`, `ACCESS_AUDIENCE`, and `WORKSPACE_OWNER_EMAIL`. Keep credentials in Worker secrets and local overrides in the ignored `.dev.vars` file.

Kabinet saves Pip conversations. When you enable a [live provider](workers/assistant-provider.ts), it can receive prompts, relevant records, saved preferences, and excerpts from previous chats. Explicit requests can include journal and finance data. The production build also configures Cloudflare Workers AI and Vectorize for search.

Before a release, review the [readiness report](phase5-readiness.md) against its [source snapshot](phase5-source.sha256). Recheck the Access policy, Worker CPU usage, and pending migrations for the revision you intend to deploy. The report's migration list is specific to that snapshot.

See the [glossary](GLOSSARY.md) for scheduling and undo rules and the [workspace guide](personal-workspace-organizer.md) for detailed usage and development notes.
