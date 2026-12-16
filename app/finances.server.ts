import { write } from "./form.server";
import { isCalendarDate } from "./calendar";
import { isId, readInteger } from "./form.server";
import {
  financeMonthEnd, isFinanceMonth, maxCategoryNameLength, maxFinanceNameLength,
  nextSubscriptionPayment, parseFinanceAmount,
} from "./finances";
import type { FinanceBudget, FinanceCategory, FinanceKind, FinanceSubscription, FinanceTransaction } from "./finances";

type RecordKind = "transaction" | "category" | "budget" | "subscription";
type FinancialValue = string | number | null;
type Fields = Record<string, FinancialValue>;
type TotalGuard = { condition: string; values: FinancialValue[] };
type FinanceActionResult = { saved: true } | { error: string; status: number; stale?: true };
type FinanceLocationResult = { month: string | null } | { error: string; status: number };

const tables = {
  transaction: "finance_transactions",
  category: "finance_categories",
  budget: "finance_budgets",
  subscription: "finance_subscriptions",
} as const;
const saved = { saved: true } as const;
const stale = { error: "This record changed while you were editing.", status: 409, stale: true } as const;
const totalLimit = { error: "The monthly total would exceed the supported amount.", status: 400 };

export async function loadFinanceSummary(db: D1Database, today: string) {
  const month = today.slice(0, 7);
  const [transactions, budgets] = await db.batch<{ kind?: FinanceKind; total: number }>([
    db.prepare(`SELECT kind, SUM(amount_minor) AS total FROM finance_transactions
                WHERE posted_on BETWEEN ? AND ? GROUP BY kind`)
      .bind(`${month}-01`, financeMonthEnd(month)),
    db.prepare("SELECT COALESCE(SUM(amount_minor), 0) AS total FROM finance_budgets WHERE month = ?").bind(month),
  ]);
  return {
    income: transactions.results.find((row) => row.kind === "income")?.total ?? 0,
    expenses: transactions.results.find((row) => row.kind === "expense")?.total ?? 0,
    budget: budgets.results[0]?.total ?? 0,
  };
}

export async function loadFinances(db: D1Database, params: URLSearchParams, today: string) {
  const monthParam = params.get("month");
  const month = isFinanceMonth(monthParam) ? monthParam : today.slice(0, 7);
  const monthEnd = financeMonthEnd(month);
  const [transactionRows, categoryRows, budgetRows, subscriptionRows] = await db.batch([
    db.prepare(`SELECT id, kind, name, amount_minor, category_id, posted_on, revision FROM finance_transactions
                WHERE posted_on BETWEEN ? AND ? ORDER BY posted_on DESC, id DESC`).bind(`${month}-01`, monthEnd),
    db.prepare("SELECT id, kind, name, revision FROM finance_categories ORDER BY kind, name_key, id"),
    db.prepare(`SELECT b.id, b.month, b.category_id, b.amount_minor, b.revision
                FROM finance_budgets b JOIN finance_categories c ON c.id = b.category_id
                WHERE b.month = ? ORDER BY c.name_key, b.id`).bind(month),
    db.prepare(`SELECT id, name, amount_minor, category_id, starts_on, recurrence, reminder_time, revision
                FROM finance_subscriptions ORDER BY name COLLATE NOCASE, id`),
  ]);

  const transactions = transactionRows.results as FinanceTransaction[];
  const categories = categoryRows.results as FinanceCategory[];
  const categoriesById = new Map(categories.map((category) => [category.id, category.name]));
  const spending = new Map<string | null, number>();
  const daily = Array.from({ length: Number(monthEnd.slice(8)) }, () => ({ income: 0, expense: 0 }));
  const summary = { income: 0, expenses: 0, budget: 0 };

  for (const transaction of transactions) {
    const { kind, amount_minor: amount, category_id: categoryId, posted_on: date } = transaction;
    daily[Number(date.slice(8)) - 1][kind] += amount;
    if (kind === "income") {
      summary.income += amount;
    } else {
      summary.expenses += amount;
      spending.set(categoryId, (spending.get(categoryId) ?? 0) + amount);
    }
  }

  const budgets = (budgetRows.results as FinanceBudget[]).map((budget) => {
    summary.budget += budget.amount_minor;
    return { ...budget, spent: spending.get(budget.category_id) ?? 0 };
  });
  const spentByCategory = Array.from(spending, ([id, amount]) => ({
    id, name: categoriesById.get(id ?? "") ?? "Uncategorized", amount,
  })).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "en-PH"));
  const subscriptions = (subscriptionRows.results as FinanceSubscription[]).map((subscription) => ({
    ...subscription, next_payment: nextSubscriptionPayment(subscription, today),
  })).sort((a, b) => (a.next_payment ?? "~").localeCompare(b.next_payment ?? "~"));

  return { month, summary, transactions, daily, spentByCategory, categories, budgets, subscriptions };
}

function validName(value: FormDataEntryValue | null, max: number) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= max && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

function invalid(error: string) {
  return { error, status: 400 };
}

async function locateRecord(db: D1Database, form: FormData): Promise<FinanceLocationResult> {
  const kind = form.get("kind");
  const id = form.get("id");
  if ((kind !== "transaction" && kind !== "budget") || !isId(id)) {
    return invalid("Choose a transaction or budget to locate.");
  }

  try {
    const sql = kind === "transaction"
      ? "SELECT substr(posted_on, 1, 7) AS month FROM finance_transactions WHERE id = ?"
      : "SELECT month FROM finance_budgets WHERE id = ?";
    const month = await db.prepare(sql).bind(id).first<string>("month");
    return { month };
  } catch {
    return { error: "The record’s current month could not be checked. Try again.", status: 503 };
  }
}

function transactionGuard(id: string, date: string, kind: FinanceKind, amount: number): TotalGuard {
  const month = date.slice(0, 7);
  return {
    condition: `COALESCE((SELECT SUM(amount_minor) FROM finance_transactions
                 WHERE posted_on BETWEEN ? AND ? AND kind = ? AND id <> ?), 0) <= ?`,
    values: [`${month}-01`, financeMonthEnd(month), kind, id, Number.MAX_SAFE_INTEGER - amount],
  };
}

function budgetGuard(id: string, month: string, amount: number): TotalGuard {
  return {
    condition: `COALESCE((SELECT SUM(amount_minor) FROM finance_budgets WHERE month = ? AND id <> ?), 0) <= ?`,
    values: [month, id, Number.MAX_SAFE_INTEGER - amount],
  };
}

// Every column comes from the validated, server-defined fields in financeAction.
// Total guards run in the write so concurrent edits keep aggregates within safe integer range.
async function saveRecord(
  db: D1Database, form: FormData, kind: RecordKind, id: string, revision: number | null, fields: Fields, guard?: TotalGuard,
): Promise<FinanceActionResult> {
  const table = tables[kind];
  const columns = Object.keys(fields);
  const values = Object.values(fields);

  if (revision !== null) {
    const assignments = columns.map((column) => `${column} = ?`).join(", ");
    const changed = await write(form, db.prepare(
      `UPDATE ${table} SET ${assignments}, revision = revision + 1 WHERE id = ? AND revision = ?
       ${guard ? `AND ${guard.condition}` : ""}`,
    ).bind(...values, id, revision, ...(guard?.values ?? [])));
    if (changed) return saved;
    const current = await db.prepare(`SELECT revision FROM ${table} WHERE id = ?`).bind(id).first<number>("revision");
    return guard && current === revision ? totalLimit : stale;
  }

  const placeholders = columns.map(() => "?").join(", ");
  const changed = await write(form, db.prepare(
    `INSERT INTO ${table} (id, ${columns.join(", ")}) SELECT ?, ${placeholders}
     WHERE ${guard?.condition ?? "1"} ON CONFLICT(id) DO NOTHING`,
  ).bind(id, ...values, ...(guard?.values ?? [])));
  if (changed) return saved;

  const existing = await db.prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE id = ?`)
    .bind(id).first<Fields>();
  if (!existing) return totalLimit;
  if (columns.every((column) => fields[column] === existing[column])) return saved;
  return { error: "This form was already used. Open a new form to add another record.", status: 409 };
}

function constraintError(error: unknown, kind: RecordKind, removing: boolean): FinanceActionResult {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("retired personal ID")) return { error: "This record was deleted on another device.", status: 409 };
  if (message.includes("FOREIGN KEY constraint failed")) {
    return removing
      ? { error: "This category is in use. Change its transactions, budgets and subscriptions before deleting it.", status: 409 }
      : invalid("Choose an existing category for this type.");
  }
  if (message.includes("UNIQUE constraint failed")) {
    if (kind === "category") return { error: "A category with this name already exists for this type.", status: 409 };
    if (kind === "budget") return { error: "This category already has a budget for the month.", status: 409 };
  }
  return { error: `The ${kind} could not be ${removing ? "deleted" : "saved"}. Try again.`, status: 503 };
}

export async function financeAction(db: D1Database, form: FormData): Promise<FinanceActionResult | FinanceLocationResult> {
  const intent = form.get("intent");
  if (intent === "finance-locate-record") return locateRecord(db, form);
  const match = typeof intent === "string" && /^finance-(save|delete)-(transaction|category|budget|subscription)$/.exec(intent);
  if (!match || match[0] !== intent) return invalid("Choose a finance action.");
  const removing = match[1] === "delete";
  const kind = match[2] as RecordKind;
  const id = form.get("id");
  const revisionValue = form.get("revision");
  const revision = readInteger(revisionValue);
  if (!isId(id) || (revision === null && (removing || revisionValue !== null))) {
    return invalid("Refresh the workspace and try again.");
  }

  try {
    if (removing) {
      const changed = await write(form, db.prepare(`DELETE FROM ${tables[kind]} WHERE id = ? AND revision = ?`)
        .bind(id, revision));
      return changed ? saved : stale;
    }

    if (kind === "category") {
      const name = validName(form.get("name"), maxCategoryNameLength);
      const categoryKind = form.get("kind");
      if (!name) return invalid(`Enter a category name up to ${maxCategoryNameLength} characters.`);
      if (revision === null && categoryKind !== "income" && categoryKind !== "expense") {
        return invalid("Choose income or expense.");
      }
      const fields: Fields = { name, name_key: name.normalize("NFKC").toLowerCase() };
      if (revision === null) fields.kind = categoryKind as FinanceKind;
      return await saveRecord(db, form, kind, id, revision, fields);
    }

    const amount = parseFinanceAmount(form.get("amount"));
    if (amount === null) return invalid("Enter a PHP amount from ₱0.01 to ₱999,999,999.99 using up to two decimal places.");
    const categoryValue = form.get("category_id");
    const categoryId = categoryValue === "" ? null : categoryValue;
    if ((categoryId !== null || kind === "budget") && !isId(categoryId)) return invalid("Choose a category.");

    if (kind === "budget") {
      const month = form.get("month");
      if (!isFinanceMonth(month)) return invalid("Choose a valid month.");
      return await saveRecord(db, form, kind, id, revision, {
        month, category_id: categoryId, amount_minor: amount,
      }, budgetGuard(id, month, amount));
    }

    const name = validName(form.get("name"), maxFinanceNameLength);
    if (!name) return invalid(`Enter a name up to ${maxFinanceNameLength} characters.`);
    if (kind === "transaction") {
      const transactionKind = form.get("kind");
      const date = form.get("posted_on");
      if (transactionKind !== "income" && transactionKind !== "expense") return invalid("Choose income or expense.");
      if (!isCalendarDate(date)) return invalid("Enter a valid transaction date.");
      return await saveRecord(db, form, kind, id, revision, {
        kind: transactionKind, name, amount_minor: amount, category_id: categoryId, posted_on: date,
      }, transactionGuard(id, date, transactionKind, amount));
    }

    const firstPayment = form.get("starts_on");
    const recurrence = form.get("recurrence");
    const reminderValue = form.get("reminder_time");
    const reminderTime = reminderValue === "" ? null : reminderValue;
    if (!isCalendarDate(firstPayment)) return invalid("Enter a valid first payment date.");
    if (recurrence !== "weekly" && recurrence !== "monthly" && recurrence !== "yearly") {
      return invalid("Choose a payment frequency.");
    }
    if (reminderTime !== null && (typeof reminderTime !== "string" || reminderTime.length !== 5 ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(reminderTime))) {
      return invalid("Enter a valid Manila reminder time.");
    }
    return await saveRecord(db, form, kind, id, revision, {
      name, amount_minor: amount, category_id: categoryId, starts_on: firstPayment,
      recurrence, reminder_time: reminderTime,
    });
  } catch (error) {
    return constraintError(error, kind, removing);
  }
}
