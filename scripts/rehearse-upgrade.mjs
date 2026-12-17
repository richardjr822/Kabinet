// Run only against a trusted D1 export. Never log SQL, records, or database errors.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const migrations = new URL("../migrations/", import.meta.url);
const approved = [
  "0001_tasks.sql", "0002_task_revision.sql", "0003_planning.sql", "0004_calendar.sql",
  "0005_focus.sql", "0006_reminders.sql", "0007_library.sql", "0008_finances.sql",
  "0009_routines.sql", "0010_dashboard.sql", "0011_personal_reminders.sql", "0012_personal_integrity.sql",
];
const sql = (name) => readFileSync(new URL(name, migrations), "utf8");
const history = (db) => db.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map(row => row.name);
const schema = (db) => db.prepare(`
  SELECT type, name, sql FROM sqlite_schema
  WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations'
  ORDER BY type, name`).all().map(({ type, name, sql }) => [type, name, sql?.replace(/\s+/g, " ").trim()]);

function verify(condition) {
  if (!condition) throw new Error();
}

function check(db, count) {
  verify(db.prepare("PRAGMA foreign_keys").get().foreign_keys === 1);
  verify(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok");
  verify(!db.prepare("PRAGMA foreign_key_check").get());
  verify(JSON.stringify(history(db)) === JSON.stringify(approved.slice(0, count)));
}

function fingerprints(db, tables) {
  return tables.map(name => {
    const hash = createHash("sha256");
    const order = name === "retired_personal_ids" ? "resource, id" : "rowid";
    const statement = db.prepare('SELECT * FROM "' + name + '" ORDER BY ' + order);
    statement.setReadBigInts(true);
    for (const row of statement.iterate()) {
      hash.update(JSON.stringify(row, (_, value) => typeof value === "bigint" ? { integer: String(value) } : value));
      hash.update("\n");
    }
    return hash.digest("hex");
  });
}

let stage = "export checksum and approved migration list";
try {
  const [file, expected, mode] = process.argv.slice(2);
  verify(!mode || mode === "--phase4" || mode === "--pip");
  const baseline = mode === "--pip" ? 13 : mode ? 12 : 6;
  const dump = readFileSync(file === "-" ? 0 : file);
  verify(dump.length > 0 && createHash("sha256").update(dump).digest("hex") === expected.toLowerCase());
  const files = [...approved,"0013_assistant.sql","0014_pip_context.sql"];
  verify(JSON.stringify(readdirSync(migrations).filter(n => n.endsWith(".sql")).sort()) === JSON.stringify(files));
  if (mode) {
    const assistant = "0013_assistant.sql";
    verify(createHash("sha256").update(readFileSync(new URL(assistant, migrations))).digest("hex") ===
      "c33b6d1e3f0ca7225d152ca8ad39df9b4740a6d90ff7f29cabebd931cdce0000");
    approved.push(assistant);
    if (mode === "--pip") approved.push(files[13]);
  }
  stage = "isolated restore";
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  const reference = new DatabaseSync(":memory:");
  // Exported child rows can precede their parent table. Only this disposable import
  // runs without FK enforcement. Every migration runs with enforcement enabled.
  db.exec("PRAGMA temp_store=MEMORY; BEGIN;");
  db.exec(dump.toString("utf8"));
  db.exec("COMMIT; PRAGMA foreign_keys=ON;");
  stage = "baseline integrity, foreign keys, history and schema";
  check(db, baseline);
  for (const name of approved.slice(0, baseline)) reference.exec(sql(name));
  verify(JSON.stringify(schema(db)) === JSON.stringify(schema(reference)));
  const tables = schema(reference).filter(([type]) => type === "table").map(([, name]) => name);
  const before = fingerprints(db, tables);
  for (const [index, name] of approved.entries()) {
    if (index < baseline) continue;
    stage = name;
    db.exec("BEGIN;");
    db.exec(sql(name));
    db.prepare("INSERT INTO d1_migrations(name) VALUES (?)").run(name);
    db.exec("COMMIT;");
    check(db, index + 1);
    reference.exec(sql(name));
    verify(JSON.stringify(schema(db)) === JSON.stringify(schema(reference)));
  }
  stage = "record preservation and reminder view compatibility";
  verify(JSON.stringify(before) === JSON.stringify(fingerprints(db, tables)));
  for (const view of ["reminder_sources", "workspace_reminder_sources", "workspace_reminder_settings", "workspace_reminder_completions"]) {
    db.prepare("SELECT * FROM " + view + " LIMIT 0").all();
  }
  db.close();
  reference.close();
  console.log("Verified export, baseline schema, upgrade through " + approved.at(-1).slice(0,4) + ", integrity, foreign keys and original application rows.");
} catch {
  console.error("Rehearsal stopped during " + stage + ". Inspect privately before proceeding.");
  process.exitCode = 1;
}
