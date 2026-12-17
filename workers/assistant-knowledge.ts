import type { Area, ChatSource, Target, Turn } from "../app/assistant";
import { RequestError } from "./assistant-error";
import { resolve } from "./assistant-records";

export type KnowledgeEnv = { PIP_AI?: Ai; PIP_INDEX?: VectorizeIndex };
export const handbook = `Kabinet features: Tasks and Board share todo/doing/done status. A task can have a project,
priority and Manila deadline. Projects group tasks and milestones. Calendar shows events, linked work sessions
and open deadlines. A deadline reserves no time. Moving a session preserves the deadline. Focus supports timers
and Pomodoro. Notes use Markdown, folders and search. Bookmarks have URLs and tags. Habits have weekly goals
and check-ins. Dashboard widgets and appearance are customizable. Alerts use lead times and quiet hours.
Journal is dated. Finances track PHP income, expenses, budgets and subscriptions. Only access these last two areas
when explicitly requested. No external calendar or mail access. Use app facts over older chats.
Saved decisions are preferences, never permission to act. Apply dated exceptions only within their dates.
When listing records, use their exact titles once each in display order. Never output internal identifiers.`;

const finance =
  /\b(recurring bills?|financ\w*|budgets?|transactions?|income|money|expenses?|spen[dt]\w*|salary|payments?|subscriptions?|purchases?|bills?|earn\w*|centavos?|php)\b|₱/i;
const journal = /\b(journals?|journaling|diary|diaries|reflections?)\b/i;
export function sensitive(text: string) {
  return Number(finance.test(text)) + 2 * Number(journal.test(text));
}
export function areaMask(area: string) {
  return area.startsWith("finance_") ? 1 : area.startsWith("journal_") ? 2 : 0;
}
export function visibleTurn(t: Turn & { sensitive?: number; excluded?: number }, prompt: string) {
  return (
    !t.excluded && !t.decision && !(((t.sensitive ?? 0) | sensitive(t.prompt + " " + t.reply)) & ~sensitive(prompt))
  );
}

export function decisionFor(prompt: string, now: string) {
  const body = prompt.trim();
  if (
    body.length > 600 ||
    sensitive(body) ||
    /\?|\b(maybe|might|perhaps|what if|possibly|consider|thinking|unsure|could|would|probably|if)\b/i.test(body)
  )
    return;
  if (
    !/^(?:please )?(?:remember (?:that )?|i (?:always |usually )?prefer |let['’]s (?:use|reserve|keep|stick to) |(?:always|usually) (?:use|reserve|keep|schedule|plan) |(?:we|i)['’]?(?:ve )? ?decided |from now on[, ]|(?:use|reserve|keep) .+ (?:this week|today|tomorrow)\b)/i.test(
      body,
    )
  )
    return;
  const date = new Date(now.slice(0, 10) + "T00:00Z");
  const days = /\bthis week\b/i.test(body)
    ? (7 - date.getUTCDay()) % 7
    : /\btomorrow\b/i.test(body)
      ? 1
      : /\btoday\b/i.test(body)
        ? 0
        : null;
  const until = /\b(?:until|through) (\d{4}-\d\d-\d\d)\b/i.exec(body)?.[1];
  if (days === null && !until && /\b(next week|until|this month|temporarily|for now|just once)\b/i.test(body)) return;
  const expires = days === null ? (until ?? null) : new Date(+date + days * 86400000).toISOString().slice(0, 10);
  return { id: crypto.randomUUID(), body, expires };
}

type Document = { area: Area | "chat"; id: string; revision: number; title: string; excerpt: string };
const docKey = (r: Document) => r.area + ":" + r.id;
const terms = (s: string) =>
  [...new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
    .filter(
      (t) =>
        !/^(the|this|from|these|that|those|and|for|with|what|when|which|how|can|you|about|find|into|turn|show|list|notes?|tasks?|projects?|schedule|please|them|previous|earlier|chat|chats|last|our|have|week|next|work|should|want|need|plan|tell|did|does|there|are|was|were)$/.test(
          t,
        ),
    )
    .slice(0, 8);

// Bound both indexing work and monthly requests. A vector hit only ranks current D1 candidates.
async function vectors(db: D1Database, env: KnowledgeEnv, prompt: string) {
  const ai = env.PIP_AI,
    index = env.PIP_INDEX;
  if (!ai || !index) return [];
  const quota = await db
    .prepare(
      `INSERT INTO pip_usage VALUES(strftime('%Y-%m','now'),1)
    ON CONFLICT(period) DO UPDATE SET queries=queries+1 WHERE queries<3500 RETURNING queries`,
    )
    .first();
  if (!quota) return [];
  const pending = (
    await db
      .prepare(
        `SELECT d.* FROM pip_documents d
    LEFT JOIN pip_vectors v ON v.doc=d.area||':'||d.id
    WHERE (v.revision IS NULL OR v.revision<>d.revision)
    AND (v.doc IS NOT NULL OR (SELECT count(*) FROM pip_vectors)<3900) LIMIT 12`,
      )
      .all<Document>()
  ).results.filter((d) => !sensitive(d.title + " " + d.excerpt) && docKey(d).length <= 64);
  const output = await ai.run("@cf/baai/bge-small-en-v1.5", {
    text: [prompt.slice(0, 600), ...pending.map((d) => d.title + "\n" + d.excerpt)],
    pooling: "cls",
  });
  const data = "data" in output ? output.data : null;
  if (!data || data.length !== pending.length + 1) return [];
  const matches = await index.query(data[0], { topK: 8 });
  // Newly upserted vectors are eventually consistent. Rank this batch locally too.
  const ranked = matches.matches.map(({ id, score }) => ({ id, score }));
  if (pending.length) {
    await index.upsert(pending.map((d, i) => ({ id: docKey(d), values: data[i + 1] })));
    await db.batch(
      pending.map((d) => db.prepare("INSERT OR REPLACE INTO pip_vectors VALUES (?,?)").bind(docKey(d), d.revision)),
    );
    for (const [i, d] of pending.entries()) {
      const v = data[i + 1],
        q = data[0];
      const score = v.reduce((sum, n, j) => sum + n * q[j], 0) / (Math.hypot(...v) * Math.hypot(...q));
      ranked.push({ id: docKey(d), score });
    }
  }
  return ranked
    .filter((m) => m.score >= 0.58)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((m) => m.id);
}

export async function recall(db: D1Database, env: KnowledgeEnv, prompt: string, chat: string, now: string) {
  const words = terms(prompt);
  const memories = (
    await db
      .prepare(
        `SELECT m.id,m.body,c.expires,t.chat,t.seq FROM assistant_memory m
    LEFT JOIN pip_context c ON c.decision=m.id LEFT JOIN assistant_turns t ON c.seq=t.seq
    WHERE c.expires IS NULL OR c.expires>=? ORDER BY m.rowid DESC LIMIT 60`,
      )
      .bind(now.slice(0, 10))
      .all<{ id: string; body: string; expires: string | null; chat: string; seq: number }>()
  ).results;
  const relevant = memories
    .filter(
      (m) =>
        !(sensitive(m.body) & ~sensitive(prompt)) &&
        (/\b(prefer|always|usually|remember|decision|plan|schedule|morning|afternoon|evening)\w*\b/i.test(prompt) ||
          words.some((w) => m.body.toLowerCase().includes(w))),
    )
    .slice(0, 6);
  const sources: ChatSource[] = relevant
    .filter((m) => m.chat && m.chat !== chat)
    .map((m) => ({ chat: m.chat, seq: m.seq, title: m.body.slice(0, 64) }));
  const targets: Target[] = [];
  const past: string[] = [];
  const result = {
    targets,
    past,
    sources,
    preferences: relevant.map((m) => ({ text: m.body.slice(0, 400), through: m.expires })),
  };
  if (
    sensitive(prompt) ||
    !/\b(my|our|find|look|search|remember|discuss\w*|decid\w*|recall|plan|tasks?|notes?|projects?|bookmarks?|earlier|previous|last time|schedule|chat|work on)\b/i.test(
      prompt,
    )
  )
    return result;
  const hits = await vectors(db, env, prompt).catch(() => []);
  const keys = JSON.stringify(hits);
  const tokens = JSON.stringify(words);
  const docs = await db
    .prepare(
      `WITH candidates AS (
    SELECT d.*,(SELECT count(*) FROM json_each(?1) WHERE instr(lower(d.title||' '||d.excerpt),value)>0) score,
    (SELECT key FROM json_each(?2) WHERE value=d.area||':'||d.id) rank
    FROM pip_documents d WHERE d.area<>'chat')
    SELECT * FROM candidates WHERE score>0 OR rank IS NOT NULL ORDER BY score DESC,coalesce(rank,100) LIMIT 6`,
    )
    .bind(tokens, keys)
    .all<Document>();
  for (const d of docs.results) {
    if (d.area !== "chat" && !sensitive(d.title + " " + d.excerpt))
      targets.push({ area: d.area, id: d.id, revision: d.revision, label: d.title });
  }
  const history = await db
    .prepare(
      `SELECT t.seq,t.chat,substr(t.prompt,1,300) title,substr(t.reply,1,500) excerpt
    FROM assistant_turns t LEFT JOIN pip_context c ON t.seq=c.seq
    WHERE t.chat<>?1 AND coalesce(c.sensitive,0)=0 AND coalesce(c.excluded,0)=0 AND c.decision IS NULL
    AND (EXISTS (SELECT 1 FROM json_each(?2) WHERE instr(lower(t.prompt||' '||t.reply),value)>0)
      OR 'chat:'||t.seq IN (SELECT value FROM json_each(?3)))
    ORDER BY t.seq DESC LIMIT 6`,
    )
    .bind(chat, tokens, keys)
    .all<ChatSource & { excerpt: string }>();
  for (const { chat, seq, title, excerpt } of history.results) {
    if (sensitive(title + " " + excerpt)) continue;
    past.push(title + " — " + excerpt);
    sources.push({ chat, seq, title: title.slice(0, 64) });
    if (past.length === 3) break;
  }
  return result;
}

// Map only unique, visibly named records. Never guess ordinal positions from database sort order.
export function displayed(reply: string, targets: Target[]) {
  const text = reply.toLowerCase();
  const lines = text.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*•])\s+/.test(line));
  if (lines.length) {
    const ordered: Target[] = [];
    for (const line of lines) {
      const candidates = targets.filter((t) => {
        const name = t.label.toLowerCase();
        return line.includes(name) || (t.area === "calendar_entries" && line.includes(name.split(" · ")[0]));
      });
      if (candidates.length !== 1 || ordered.some((t) => t.id === candidates[0].id)) return [];
      ordered.push(candidates[0]);
    }
    return ordered;
  }
  const positions = targets
    .map((target) => {
      const title = target.label.toLowerCase();
      return { target, title, pos: text.indexOf(title) };
    })
    .filter((x) => x.title && x.pos >= 0);
  if (positions.length > 1 && positions.some((p) => text.lastIndexOf(p.title) !== p.pos)) return [];
  if (positions.some((p, i) => positions.some((q, j) => i !== j && p.pos === q.pos))) return [];
  return positions.sort((a, b) => a.pos - b.pos).map((x) => x.target);
}

export async function followup(db: D1Database, prompt: string, turns: Turn[]) {
  const command =
    /^(?:(?:can|could|would) you )?(?:please )?(move|reschedule|shift|mark|complete|finish|rename|edit|update|change|reopen|delete|remove|set|show)\s+(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|it|this|that|#?\d+)(?: (?:one|task|item|event|session|note))?(?=\s|[.!?]|$)/i.exec(
      prompt.trim(),
    );
  if (!command || /\b(don't|do not|never|without|instead of)\b/i.test(prompt)) return;
  const refs = turns.at(-1)?.refs ?? [];
  const word = command[2].toLowerCase();
  const ordinal = "first second third fourth fifth sixth seventh eighth ninth tenth".split(" ").indexOf(word);
  const i =
    word === "last"
      ? refs.length - 1
      : ordinal >= 0
        ? ordinal
        : /^#?\d+$/.test(word)
          ? Number(word.replace("#", "")) - 1
          : refs.length === 1
            ? 0
            : -1;
  const target = refs[i];
  if (!target || areaMask(target.area) & ~sensitive(prompt))
    throw new RequestError("Which item do you mean? Give its name or number in the last list.");
  const [record] = await resolve(db, [target]);
  const mode = /^(delete|remove)$/i.test(command[1])
    ? "delete"
    : /^show$/i.test(command[1])
      ? "ask"
      : record.row.kind === "session" && /^(move|reschedule|shift)$/i.test(command[1])
        ? "move"
        : "edit";
  if (record.row.recurrence && record.row.recurrence !== "none" && mode !== "ask")
    throw new RequestError("That is a repeating event. Name the series explicitly to change it.");
  return { area: target.area, mode, targets: [target], id: target.id, revision: target.revision } as const;
}

// Preserve the original time for simple date-only follow-ups. A task with no deadline
// needs a time from the owner before Pip can choose an instant.
export function dateMove(prompt: string, now: string, target: Target, row: Record<string, unknown>) {
  const match =
    /^(?:(?:can|could|would) you )?(?:please )?(?:move|shift|reschedule) (?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|it|that|this|#?\d+)(?: one| task| session| event)? to (today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d\d-\d\d)[.!?]?$/i.exec(
      prompt.trim(),
    );
  if (!match || !["tasks", "calendar_entries"].includes(target.area)) return;
  const task = target.area === "tasks";
  const current = task ? row.deadline : row.starts_at;
  if (typeof current !== "string")
    throw new RequestError("What time should I use for the deadline? This task doesn’t have one yet.");
  const value = match[1].toLowerCase();
  const date = new Date(now.slice(0, 10) + "T00:00Z");
  const weekday = "sunday monday tuesday wednesday thursday friday saturday".split(" ").indexOf(value);
  const offset = weekday < 0 ? Number(value === "tomorrow") : (weekday - date.getUTCDay() + 7) % 7 || 7;
  const day = value.includes("-") ? value : new Date(+date + offset * 86400000).toISOString().slice(0, 10);
  const starts_at = day + current.slice(10);
  const identity = { id: target.id, revision: target.revision };
  if (row.kind === "session") return { name: "move_session", arguments: { ...identity, starts_at } };
  return {
    name: "change_records",
    arguments: { changes: [{ ...identity, fields: [{ name: task ? "deadline" : "starts_at", value: starts_at }] }] },
  };
}
