import type { Adapter } from "./assistant-provider";
import { changeTool } from "./assistant-actions";
import { handbook } from "./assistant-knowledge";

// A queued comparison is claimed once. There is no automatic retry or workspace data
// in these probes, and the tools are only graded, never executed.
export async function compareModels(db: D1Database, providers: Map<string, Adapter>) {
  const models = ["Groq 120B", "Groq"];
  if (!models.every((name) => providers.has(name))) return;
  const queued = await db.prepare("SELECT id FROM pip_evaluation WHERE status='queued' LIMIT 1").first<number>("id");
  if (!queued) return;
  const claim = await db
    .prepare("UPDATE pip_evaluation SET status='running' WHERE id=? AND status='queued'")
    .bind(queued)
    .run();
  if (!claim.meta.changes) return;
  const records = ["Outline", "Review"].map((title, i) => ({
    area: "tasks",
    title,
    id: "00000000-0000-4000-8000-00000000000" + i,
    revision: 2,
  }));
  const results = [];
  for (const name of models) {
    const adapter = providers.get(name)!;
    const start = Date.now();
    const scores = [];
    for (const [prompt, expected] of [
      ["Mark the second one done", "done"],
      ["Set the first task to high priority", "high"],
    ]) {
      try {
        const call = await adapter(
          {
            instructions: handbook + " Use change_records only to perform the user's explicit request.",
            messages: [
              { role: "user", content: "List my tasks." },
              { role: "assistant", content: "1. Outline\n2. Review" },
              { role: "user", content: JSON.stringify({ prompt, mode: "edit", area: "tasks", records }) },
            ],
            tool: changeTool("tasks", "edit"),
          },
          () => {},
          AbortSignal.timeout(12000),
        );
        const changes = (
          call?.arguments as {
            changes?: Array<{ id: string; revision: number; fields: { name: string; value: string }[] }>;
          }
        )?.changes;
        const row = changes?.[0];
        const done = expected === "done";
        scores.push(
          !row
            ? "no call"
            : row.id !== records[Number(done)].id || changes?.length !== 1
              ? "wrong target"
              : row.revision === 2 &&
                  row.fields.length === 1 &&
                  row.fields[0].name === (done ? "status" : "priority") &&
                  row.fields[0].value === expected
                ? "pass"
                : "wrong fields",
        );
      } catch {
        scores.push("unavailable");
      }
    }
    results.push({ name, scores, ms: Date.now() - start });
  }
  await db
    .prepare("UPDATE pip_evaluation SET status='complete',results=? WHERE id=?")
    .bind(JSON.stringify(results), queued)
    .run();
}
