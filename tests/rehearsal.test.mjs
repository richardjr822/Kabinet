import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("rehearse both supported baselines privately and reject checksum drift", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kabinet-synthetic-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = (await readdir("migrations")).filter((f) => f.endsWith(".sql")).sort();
  for (const count of [6, 12]) {
    const statements = ["CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT UNIQUE);"];
    for (const file of files.slice(0, count)) {
      statements.push(
        await readFile(join("migrations", file), "utf8"),
        `INSERT INTO d1_migrations(name) VALUES ('${file}');`,
      );
    }
    statements.push("INSERT INTO tasks(id,title,revision) VALUES ('sample','Sample',42);");
    if (count === 12) {
      // Populate every application table, including linked records and reminder state.
      statements.push(`
        INSERT INTO projects VALUES ('project','Sample project','https://example.invalid/repo',3);
        UPDATE tasks SET project_id='project', priority='high', deadline='2025-01-01T17:00' WHERE id='sample';
        INSERT INTO milestones(id,project_id,title,revision) VALUES ('milestone','project','Sample milestone',2);
        INSERT INTO calendar_entries(id,kind,title,task_id,starts_at,duration,recurrence,revision)
          VALUES ('session','session','Sample work','sample','2025-01-01T10:00',30,'none',4);
        INSERT INTO calendar_moves(id,entry_id,previous_start,new_start,entry_revision)
          VALUES ('move','session','2025-01-01T09:00','2025-01-01T10:00',4);
        INSERT INTO focus_sessions(id,task_id,kind,started_at,elapsed_ms,ended_at,revision)
          VALUES ('focus','sample','stopwatch',1000,3000,4000,2);
        UPDATE reminder_settings SET push=1,revision=2 WHERE feature='session';
        INSERT INTO reminder_reads VALUES ('sample-alert','2025-01-01T00:00:00Z');
        INSERT INTO reminder_push_devices VALUES ('device','https://example.invalid/push','sample','sample','v1');
        INSERT INTO reminder_deliveries VALUES ('session','session','2025-01-01T10:00','push','device','sample-token','unknown',0);
        INSERT INTO library_folders VALUES ('notes','note','Sample notes','sample notes',2),
          ('bookmarks','bookmark','Sample links','sample links',1);
        INSERT INTO library_notes VALUES ('note','notes','Sample Markdown','# Sample',1,2);
        INSERT INTO library_bookmarks VALUES ('bookmark','bookmarks','Sample link','https://example.invalid','Synthetic','["sample"]',1,3);
        INSERT INTO finance_categories VALUES ('food','expense','Sample food','sample food',5);
        INSERT INTO finance_transactions VALUES ('transaction','expense','Sample expense',1234,'food','2025-01-01',6);
        INSERT INTO finance_budgets VALUES ('budget','expense','2025-01','food',5000,4);
        INSERT INTO finance_subscriptions VALUES ('subscription','expense','Sample renewal',2000,'food','2025-01-31','monthly','07:00',3);
        INSERT INTO habits VALUES ('habit','Sample habit',3,'2025-01-01',1,'08:00',1);
        INSERT INTO habit_checkins VALUES ('habit','2025-01-01',1,3);
        INSERT INTO journal_entries VALUES ('2025-01-01','Synthetic',1,7);
        UPDATE journal_settings SET prompt_time='20:00',revision=3;
        UPDATE personal_reminder_settings SET push=1,revision=4 WHERE feature='journal';
        UPDATE workspace_preferences SET appearance='dark',layout='[{"id":"journal","wide":true}]',revision=2;
        INSERT INTO retired_personal_ids VALUES ('library_notes','retired');
      `);
    }
    const exportPath = join(dir, "fixture.sql");
    const sql = statements.join("\n");
    await writeFile(exportPath, sql);
    const sha = createHash("sha256").update(sql).digest("hex");
    const run = (hash) =>
      spawnSync(
        process.execPath,
        ["scripts/rehearse-upgrade.mjs", exportPath, hash, ...(count === 12 ? ["--phase4"] : [])],
        { encoding: "utf8", windowsHide: true },
      );
    const result = run(sha);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, count === 12 ? /0013/ : /0012/);
    assert.equal(run("0".repeat(64)).status, 1);
  }
});
