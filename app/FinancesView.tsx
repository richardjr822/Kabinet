import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Link, useFetcher, useNavigation, useRevalidator } from "react-router";
import { Icon } from "./Icon";
import type { loadFinances } from "./finances.server";
import {
  amountInputValue, formatFinanceDate, formatFinanceMonth, formatMoney, maxCategoryNameLength,
  maxFinanceNameLength, shiftFinanceMonth,
} from "./finances";
import type { FinanceBudget, FinanceCategory, FinanceKind, FinanceSubscription, FinanceTransaction } from "./finances";
import "./finances.css";

type FinanceData = Awaited<ReturnType<typeof loadFinances>>;
type Selection =
  | { kind: "transaction"; record?: FinanceTransaction }
  | { kind: "budget"; record?: FinanceBudget }
  | { kind: "subscription"; record?: FinanceSubscription }
  | { kind: "category"; record?: FinanceCategory };
type Editor = { selection: Selection; id: string; month: string; date: string };
type ActionResult = { saved: true } | { error: string; stale?: true };
type LocationResult = { month: string | null } | { error: string };

const typeLabels = { income: "Income", expense: "Expense" } as const;
const frequencyLabels = { weekly: "Weekly", monthly: "Monthly", yearly: "Yearly" } as const;

function monthHref(month?: string) {
  return month ? `?view=finances&month=${month}` : "?view=finances";
}

function MonthNavigation({ month, today }: { month: string; today: string }) {
  const navigation = useNavigation();
  const previous = shiftFinanceMonth(month, -1);
  const next = shiftFinanceMonth(month, 1);
  const pending = navigation.location && new URLSearchParams(navigation.location.search).get("view") === "finances";

  return (
    <nav className="fin-month-navigation" aria-label="Finance months" aria-busy={Boolean(pending)}>
      <div className="fin-month-picker">
        {previous ? (
          <Link to={monthHref(previous)} preventScrollReset aria-label={`Previous month, ${formatFinanceMonth(previous)}`}>
            <span className="fin-chevron fin-chevron-back" aria-hidden="true" />
          </Link>
        ) : <span className="fin-month-spacer" />}
        <span className="fin-month-label" aria-live="polite">{formatFinanceMonth(month)}</span>
        {next ? (
          <Link to={monthHref(next)} preventScrollReset aria-label={`Next month, ${formatFinanceMonth(next)}`}>
            <span className="fin-chevron" aria-hidden="true" />
          </Link>
        ) : <span className="fin-month-spacer" />}
      </div>
      {month !== today.slice(0, 7) && <Link className="fin-button" to={monthHref()} preventScrollReset>This month</Link>}
    </nav>
  );
}

function SectionHead({ title, id, children }: { title: string; id: string; children?: ReactNode }) {
  return (
    <header className="fin-section-head">
      <h2 id={id}>{title}</h2>
      {children}
    </header>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="fin-empty">{children}</p>;
}

function Overview({ summary }: { summary: FinanceData["summary"] }) {
  const net = summary.income - summary.expenses;
  return (
    <dl className="task-panel fin-overview" aria-label="Monthly finance summary">
      <div className="fin-net">
        <dt>Net cash flow</dt>
        <dd className={net < 0 ? "fin-negative" : undefined}>{formatMoney(net)}</dd>
      </div>
      <div>
        <dt>Income</dt>
        <dd>{formatMoney(summary.income)}</dd>
      </div>
      <div>
        <dt>Expenses</dt>
        <dd>{formatMoney(summary.expenses)}</dd>
      </div>
      <div>
        <dt>Budgeted</dt>
        <dd>{formatMoney(summary.budget)}</dd>
      </div>
    </dl>
  );
}

function CashFlowChart({ month, daily }: Pick<FinanceData, "month" | "daily">) {
  const [selection, setSelection] = useState<number | null>(null);
  const day = selection ?? Math.max(1, daily.findLastIndex(row => row.income || row.expense) + 1);
  const point = daily[day - 1];
  const date = month + "-" + String(day).padStart(2, "0");
  const maximum = Math.max(...daily.map(({ income, expense }) => Math.max(income, expense)));
  const activeDays = daily.flatMap(({ income, expense }, index) => income || expense
    ? [{ income, expense, date: `${month}-${String(index + 1).padStart(2, "0")}` }]
    : []);

  return (
    <section className="task-panel fin-panel" aria-labelledby="fin-cash-flow">
      <SectionHead title="Daily cash flow" id="fin-cash-flow">
        {maximum > 0 && <ul className="fin-chart-key" aria-label="Chart legend">
          <li><span className="fin-key-income" />Income</li>
          <li><span className="fin-key-expense" />Expenses</li>
        </ul>}
      </SectionHead>
      {maximum > 0 ? (
        <>
          <div className="fin-chart">
            <div className="fin-chart-scale" aria-hidden="true">
              <span>{formatMoney(maximum)}</span>
              <span>0</span>
              <span>{formatMoney(-maximum)}</span>
            </div>
            <div className="fin-chart-content">
              <div className="fin-chart-plot">
                {daily.map(({ income, expense }, index) => (
                  <div className="fin-chart-day" key={index} data-selected={index + 1 === day || undefined}>
                    <i className="fin-chart-income" style={{ height: `${income / maximum * 50}%` }} />
                    <i className="fin-chart-expense" style={{ height: `${expense / maximum * 50}%` }} />
                  </div>
                ))}
                <input type="range" min={1} max={daily.length} value={day} aria-label="Explore daily cash flow"
                  aria-valuetext={`${formatFinanceDate(date)}, ${formatMoney(point.income)} income, ${formatMoney(point.expense)} expenses`}
                  onChange={e => setSelection(e.currentTarget.valueAsNumber)}
                  onPointerMove={e => {
                    if (e.pointerType !== "mouse" || e.buttons) return;
                    const box = e.currentTarget.getBoundingClientRect();
                    setSelection(Math.max(1, Math.min(daily.length, Math.floor((e.clientX - box.left) / box.width * daily.length) + 1)));
                  }} />
              </div>
              <div className="fin-chart-ticks" style={{ gridTemplateColumns: `repeat(${daily.length}, minmax(0, 1fr))` }}>
                {[1, 10, 20, daily.length].map((day) => <span key={day} style={{ gridColumn: day }}>{day}</span>)}
              </div>
            </div>
          </div>
          <div className="day-readout">
            <time dateTime={date}>{formatFinanceDate(date)}</time>
            <span>In <strong>{formatMoney(point.income)}</strong></span>
            <span>Out <strong>{formatMoney(point.expense)}</strong></span>
          </div>
          <details className="fin-daily-details">
            <summary>Daily totals</summary>
            <table className="fin-daily-table">
              <thead><tr><th scope="col">Date</th><th scope="col">Income</th><th scope="col">Expenses</th></tr></thead>
              <tbody>
                {activeDays.map(({ income, expense, date }) => (
                  <tr key={date}>
                    <th scope="row"><time dateTime={date}>{formatFinanceDate(date)}</time></th>
                    <td>{formatMoney(income)}</td><td>{formatMoney(expense)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : <Empty>Add a transaction to see your daily cash flow.</Empty>}
    </section>
  );
}

function SpendingChart({ spending, expenses }: { spending: FinanceData["spentByCategory"]; expenses: number }) {
  return (
    <section className="task-panel fin-panel" aria-labelledby="fin-spending">
      <SectionHead title="Spending by category" id="fin-spending" />
      {spending.length ? (
        <ul className="fin-spending-list">
          {spending.map(({ id, name, amount }) => (
            <li key={id ?? "uncategorized"}>
              <div className="fin-spending-caption"><span>{name}</span><strong>{formatMoney(amount)}</strong></div>
              <span className="fin-spending-track" aria-hidden="true">
                <span style={{ width: `${amount / expenses * 100}%` }} />
              </span>
            </li>
          ))}
        </ul>
      ) : <Empty>No expenses recorded this month.</Empty>}
    </section>
  );
}

function CategorySelect({ categories, kind, value, onChange, required = false }: {
  categories: FinanceCategory[]; kind: FinanceKind; value: string; onChange: (value: string) => void; required?: boolean;
}) {
  const options = categories.filter((category) => category.kind === kind);
  const missing = value !== "" && !options.some((category) => category.id === value);

  return (
    <label>
      <span>Category</span>
      <select name="category_id" value={value} onChange={(event) => onChange(event.target.value)} required={required}>
        <option value="">{required ? "Choose a category" : "Uncategorized"}</option>
        {missing && <option value={value}>Category removed</option>}
        {options.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
      </select>
    </label>
  );
}

function NameField({ value, maxLength = maxFinanceNameLength, label = "Name" }: {
  value?: string; maxLength?: number; label?: string;
}) {
  return (
    <label className="fin-field-wide">
      <span>{label}</span>
      <input name="name" defaultValue={value} maxLength={maxLength} required />
    </label>
  );
}

function AmountField({ amount, label = "Amount (PHP)" }: { amount?: number; label?: string }) {
  return (
    <label>
      <span>{label}</span>
      <input type="text" inputMode="decimal" name="amount" autoComplete="off" placeholder="0.00"
        defaultValue={amount === undefined ? undefined : amountInputValue(amount)}
        maxLength={12} pattern="[0-9]{1,9}(\.[0-9]{1,2})?" required />
    </label>
  );
}

function DateField({ name, label, ...input }: { name: string; label: string } &
  Pick<ComponentProps<"input">, "value" | "defaultValue" | "onChange">) {
  return (
    <label>
      <span>{label}</span>
      <input type="date" name={name} min="0001-01-01" max="9999-12-31" required {...input} />
    </label>
  );
}

function KindSelect({ kind, onChange }: { kind: FinanceKind; onChange?: (kind: FinanceKind) => void }) {
  return (
    <label>
      <span>Type</span>
      <select name="kind" defaultValue={kind} onChange={(event) => onChange?.(event.target.value as FinanceKind)}>
        <option value="income">Income</option>
        <option value="expense">Expense</option>
      </select>
    </label>
  );
}

function EditorFields({ selection, categories, month, today, transactionDate, onTransactionDateChange }: {
  selection: Selection; categories: FinanceCategory[]; month: string; today: string;
  transactionDate: string; onTransactionDateChange: (date: string) => void;
}) {
  const record = selection.record;
  const [type, setType] = useState(record && "kind" in record ? record.kind : "expense");
  const [category, setCategory] = useState(record && "category_id" in record ? record.category_id ?? "" : "");

  if (selection.kind === "category") {
    return <>
      <NameField value={selection.record?.name} maxLength={maxCategoryNameLength} label="Category name" />
      {selection.record
        ? <p className="fin-field-note">{typeLabels[selection.record.kind]} category</p>
        : <KindSelect kind="expense" />}
      {selection.record && <input type="hidden" name="kind" value={selection.record.kind} />}
    </>;
  }

  if (selection.kind === "budget") {
    return <>
      <input type="hidden" name="month" value={month} />
      <CategorySelect categories={categories} kind="expense" value={category} onChange={setCategory} required />
      <AmountField amount={selection.record?.amount_minor} label="Monthly limit (PHP)" />
      <p className="fin-field-note">Budget for {formatFinanceMonth(month)}</p>
    </>;
  }

  if (selection.kind === "subscription") {
    const subscription = selection.record;
    return <>
      <NameField value={subscription?.name} label="Subscription name" />
      <AmountField amount={subscription?.amount_minor} label="Payment (PHP)" />
      <CategorySelect categories={categories} kind="expense" value={category} onChange={setCategory} />
      <DateField name="starts_on" defaultValue={subscription?.starts_on ?? today} label="First payment date" />
      <label>
        <span>Frequency</span>
        <select name="recurrence" defaultValue={subscription?.recurrence ?? "monthly"}>
          {Object.entries(frequencyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="fin-field-wide">
        <span>Reminder time <small>(Manila, optional)</small></span>
        <input name="reminder_time" type="time" defaultValue={subscription?.reminder_time ?? ""} />
      </label>
      <Link className="fin-field-note" to="/?view=alerts" target="_blank" rel="noopener noreferrer">
        Reminder delivery settings ↗<span className="visually-hidden"> (opens in a new tab)</span></Link>
    </>;
  }

  const transaction = selection.record;
  return <>
    <NameField value={transaction?.name} label="Description" />
    <KindSelect kind={type} onChange={(value) => {
      setType(value);
      setCategory("");
    }} />
    <AmountField amount={transaction?.amount_minor} />
    <DateField name="posted_on" value={transactionDate} label="Transaction date"
      onChange={(event) => onTransactionDateChange(event.target.value)} />
    <CategorySelect categories={categories} kind={type} value={category} onChange={setCategory} />
  </>;
}

function currentSelection(data: FinanceData, selection: Selection): Selection {
  const id = selection.record?.id;
  switch (selection.kind) {
    case "transaction": return { kind: "transaction", record: data.transactions.find((record) => record.id === id) };
    case "budget": return { kind: "budget", record: data.budgets.find((record) => record.id === id) };
    case "subscription": return { kind: "subscription", record: data.subscriptions.find((record) => record.id === id) };
    case "category": return { kind: "category", record: data.categories.find((record) => record.id === id) };
  }
}

function selectionMonth(selection: Selection) {
  if (selection.kind === "transaction") return selection.record?.posted_on.slice(0, 7);
  if (selection.kind === "budget") return selection.record?.month;
}

function FinanceEditor({ data, editor, today, onClose, onSave }: {
  data: FinanceData; editor: Editor; today: string; onClose: () => void; onSave: (message: string) => void;
}) {
  const fetcher = useFetcher<ActionResult>();
  const lookup = useFetcher<LocationResult>();
  const { revalidate } = useRevalidator();
  const dialog = useRef<HTMLDialogElement>(null);
  const submitted = useRef(false);
  const headingId = useId();
  const [id, setId] = useState(editor.id);
  const [baseline, setBaseline] = useState(editor.selection);
  const [fieldSource, setFieldSource] = useState(editor.selection);
  const [transactionDate, setTransactionDate] = useState(
    editor.selection.kind === "transaction" ? editor.selection.record?.posted_on ?? editor.date : editor.date,
  );
  const [fieldVersion, setFieldVersion] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [dismissedResult, setDismissedResult] = useState<ActionResult>();
  const [lookupRetry, setLookupRetry] = useState(0);
  const { kind, record } = baseline;
  const latest = currentSelection(data, baseline);
  const missing = Boolean(record && !latest.record);
  const monthScoped = kind === "transaction" || kind === "budget";
  const missingId = missing && monthScoped ? id : undefined;
  const baselineMonth = selectionMonth(baseline);
  const savedMonth = selectionMonth(latest);
  const monthChanged = savedMonth && savedMonth !== baselineMonth;
  const changed = Boolean(record && latest.record && (record.revision !== latest.record.revision || monthChanged));
  const busy = fetcher.state !== "idle";
  const error = !busy && fetcher.data !== dismissedResult && fetcher.data && "error" in fetcher.data ? fetcher.data : null;
  const blocked = missing || changed || error?.stale;
  const location = lookup.state === "idle" ? lookup.data : undefined;

  const locate = useEffectEvent(() => {
    if (missingId) void lookup.submit({ intent: "finance-locate-record", kind, id: missingId }, { method: "post" });
  });

  useEffect(() => locate(), [missingId, data, lookupRetry]);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    if (busy || !submitted.current) return;
    submitted.current = false;
    if (fetcher.data && "saved" in fetcher.data) {
      dialog.current?.close();
      const label = kind[0].toUpperCase() + kind.slice(1);
      onSave(`${label} ${deleting ? "deleted" : "saved"}.`);
    } else if (fetcher.data && "stale" in fetcher.data) {
      void revalidate();
    }
  }, [busy, deleting, fetcher.data, kind, onSave, revalidate]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  function acceptLatest(replaceDraft: boolean) {
    setBaseline(latest);
    setDismissedResult(fetcher.data);
    if (baseline.kind === "transaction" && latest.kind === "transaction" && latest.record &&
        (replaceDraft || (monthChanged && transactionDate === baseline.record?.posted_on))) {
      setTransactionDate(latest.record.posted_on);
    }
    if (replaceDraft) {
      setFieldSource(latest);
      setFieldVersion((version) => version + 1);
    }
  }

  return (
    <dialog ref={dialog} className="finances fin-dialog" aria-labelledby={headingId} onCancel={(event) => {
      event.preventDefault();
      if (!busy) close();
    }}>
      <h2 id={headingId}>{deleting ? "Delete" : record ? "Edit" : "Add"} {kind}{deleting ? "?" : ""}</h2>
      <fetcher.Form method="post" className="fin-editor" aria-busy={busy} onSubmit={(event) => {
        if (submitted.current || blocked || busy) event.preventDefault();
        else submitted.current = true;
      }}>
        <input type="hidden" name="intent" value={`finance-${deleting ? "delete" : "save"}-${kind}`} />
        <input type="hidden" name="id" value={id} />
        {record && <input type="hidden" name="revision" value={record.revision} />}
        <fieldset key={fieldVersion} className="fin-fields" disabled={busy || deleting} hidden={deleting}>
          <EditorFields selection={fieldSource} categories={data.categories} month={baselineMonth ?? editor.month}
            today={today} transactionDate={transactionDate} onTransactionDateChange={setTransactionDate} />
        </fieldset>
        {deleting && <p className="fin-delete-copy">Remove this {kind} from your workspace?</p>}
        {error && (!error.stale || (!changed && !missing)) && <p className="error" role="alert">{error.error}</p>}
        {!busy && changed && (
          <div className="fin-conflict" role="status">
            <p>{monthChanged ? `This ${kind} moved to ${formatFinanceMonth(savedMonth)}.` : `This ${kind} was updated on another device.`}
              {deleting ? " Review the updated record before deleting." : " Your draft is still here."}</p>
            <div>
              <button type="button" className="fin-button" onClick={() => {
                acceptLatest(true);
                setDeleting(false);
              }}>Load saved values</button>
              {!deleting && <button type="button" className="fin-button" onClick={() => acceptLatest(false)}>Keep draft for next save</button>}
            </div>
          </div>
        )}
        {!busy && missing && (monthScoped ? (
          <div className="fin-conflict" role="status">
            {!location ? <p>Checking this {kind}’s current month…</p> : "error" in location ? <>
              <p>{location.error}</p>
              <button type="button" className="fin-button" onClick={() => setLookupRetry((attempt) => attempt + 1)}>Check again</button>
            </> : location.month && location.month !== data.month ? <>
              <p>This {kind} is now in {formatFinanceMonth(location.month)}. Your draft will stay open.</p>
              <Link className="fin-button" to={monthHref(location.month)} preventScrollReset>Open {formatFinanceMonth(location.month)}</Link>
            </> : location.month ? <>
              <p>This {kind} is still in {formatFinanceMonth(location.month)}. Refresh the month to review it.</p>
              <button type="button" className="fin-button" onClick={() => void revalidate()}>Refresh month</button>
            </> : <p>This {kind} was deleted. {deleting ? "It has already been removed." : "Your draft is still here."}</p>}
          </div>
        ) : (
          <div className="fin-conflict" role="status">
            <p>This {kind} is no longer in this view.</p>
            {!deleting && <button type="button" className="fin-button" onClick={() => {
              setId(crypto.randomUUID());
              setBaseline({ kind });
              setDismissedResult(fetcher.data);
            }}>Keep draft as new {kind}</button>}
          </div>
        ))}
        {!busy && error?.stale && !changed && !missing && (
          <button type="button" className="fin-button fin-refresh" onClick={() => void revalidate()}>Check for changes</button>
        )}
        <div className="fin-editor-actions">
          {record && !deleting && <button type="button" className="fin-button fin-delete" disabled={busy || Boolean(blocked)}
            onClick={() => { setDismissedResult(fetcher.data); setDeleting(true); }}>Delete</button>}
          <button type="button" className="fin-button" disabled={busy} onClick={() => {
            if (deleting) { setDeleting(false); setDismissedResult(fetcher.data); }
            else close();
          }}>{deleting ? "Back" : "Cancel"}</button>
          <button type="submit" className={`add-button${deleting ? " fin-confirm-delete" : ""}`} disabled={busy || Boolean(blocked)}>
            {deleting ? busy ? "Deleting…" : "Delete" : busy ? "Saving…" : record ? "Save changes" : `Add ${kind}`}
          </button>
        </div>
      </fetcher.Form>
    </dialog>
  );
}

export function FinancesView({ data, today }: { data: FinanceData; today: string }) {
  const [editor, setEditor] = useState<Editor>();
  const [notice, setNotice] = useState("");
  const categories = new Map(data.categories.map((category) => [category.id, category.name]));
  const hasExpenseCategory = data.categories.some(({ kind }) => kind === "expense");
  const transactionDate = today.slice(0, 7) === data.month ? today : `${data.month}-01`;

  function openEditor(selection: Selection) {
    setNotice("");
    setEditor({ selection, month: data.month, date: transactionDate, id: selection.record?.id ?? crypto.randomUUID() });
  }

  return (
    <div className="finances fin-layout">
      <div className="fin-toolbar">
        <MonthNavigation month={data.month} today={today} />
        <button className="add-button" type="button" onClick={() => openEditor({ kind: "transaction" })}>
          <Icon name="plus" size={17} />Add transaction
        </button>
      </div>
      <p className={notice ? "fin-notice" : "visually-hidden"} role="status">{notice}</p>
      <Overview summary={data.summary} />
      <div className="fin-columns fin-insights">
        <CashFlowChart key={data.month} month={data.month} daily={data.daily} />
        <SpendingChart spending={data.spentByCategory} expenses={data.summary.expenses} />
      </div>
      <div className="fin-columns fin-records">
        <section className="task-panel fin-panel" aria-labelledby="fin-transactions">
          <SectionHead title="Transactions" id="fin-transactions" />
          {data.transactions.length > 0 ? (
            <ul className="fin-list">
              {data.transactions.map((record) => (
                <li key={record.id} className="fin-transaction-row" data-kind={record.kind}>
                  <div className="fin-row-copy">
                    <strong>{record.name}</strong>
                    <span><time dateTime={record.posted_on}>{formatFinanceDate(record.posted_on)}</time>
                      {` · ${typeLabels[record.kind]} · ${categories.get(record.category_id ?? "") ?? "Uncategorized"}`}</span>
                  </div>
                  <strong className="fin-amount">
                    {formatMoney(record.kind === "expense" ? -record.amount_minor : record.amount_minor)}
                  </strong>
                  <button type="button" className="fin-button" aria-label={`Edit transaction ${record.name}`}
                    onClick={() => openEditor({ kind: "transaction", record })}>Edit</button>
                </li>
              ))}
            </ul>
          ) : <Empty>No transactions recorded this month.</Empty>}
        </section>

        <div className="fin-rail">
          <section className="task-panel fin-panel" aria-labelledby="fin-budgets">
            <SectionHead title="Monthly budgets" id="fin-budgets">
              <button type="button" className="fin-button"
                onClick={() => openEditor({ kind: hasExpenseCategory ? "budget" : "category" })}>
                {hasExpenseCategory ? "Add budget" : "Add category"}
              </button>
            </SectionHead>
            {data.budgets.length > 0 ? (
              <ul className="fin-list fin-budget-list">
                {data.budgets.map((record) => {
                  const name = categories.get(record.category_id) ?? "Category";
                  const remaining = record.amount_minor - record.spent;
                  return (
                    <li key={record.id}>
                      <div className="fin-budget-header">
                        <strong>{name}</strong>
                        <button type="button" className="fin-button" aria-label={`Edit budget for ${name}`}
                          onClick={() => openEditor({ kind: "budget", record })}>Edit</button>
                      </div>
                      <div className="fin-budget-amount"><strong>{formatMoney(record.spent)}</strong> of {formatMoney(record.amount_minor)}</div>
                      <progress className={remaining < 0 ? "fin-over-budget" : undefined} value={Math.min(record.spent, record.amount_minor)}
                        max={record.amount_minor} aria-label={`${name} budget used`} />
                      <div className={remaining < 0 ? "fin-negative fin-budget-status" : "fin-budget-status"}>
                        {remaining < 0 ? `${formatMoney(-remaining)} over budget` : `${formatMoney(remaining)} left`}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : <Empty>{hasExpenseCategory ? "Set a spending limit for an expense category." : "Add an expense category to set a budget."}</Empty>}
          </section>

          <section className="task-panel fin-panel" aria-labelledby="fin-subscriptions">
            <SectionHead title="Subscriptions" id="fin-subscriptions">
              <button type="button" className="fin-button" onClick={() => openEditor({ kind: "subscription" })}>Add subscription</button>
            </SectionHead>
            {data.subscriptions.length > 0 ? (
              <ul className="fin-list">
                {data.subscriptions.map((record) => (
                  <li key={record.id} className="fin-subscription-row">
                    <div className="fin-row-copy">
                      <strong>{record.name}</strong>
                      <span>{formatMoney(record.amount_minor)} · {frequencyLabels[record.recurrence]}</span>
                      <span>{record.next_payment ? <>Next <time dateTime={record.next_payment}>
                        {formatFinanceDate(record.next_payment, record.next_payment.slice(0, 4) !== today.slice(0, 4))}
                      </time></> : "No upcoming payment"}</span>
                    </div>
                    <button type="button" className="fin-button" aria-label={`Edit subscription ${record.name}`}
                      onClick={() => openEditor({ kind: "subscription", record })}>Edit</button>
                  </li>
                ))}
              </ul>
            ) : <Empty>Add a recurring payment to track its next due date.</Empty>}
          </section>
        </div>
      </div>

      <details className="task-panel fin-panel fin-categories">
        <summary>Categories</summary>
        <div className="fin-category-content">
          <button type="button" className="fin-button fin-add-category"
            onClick={() => openEditor({ kind: "category" })}>Add category</button>
          <div className="fin-category-groups">
            {(["expense", "income"] as const).map((kind) => {
              const group = data.categories.filter((category) => category.kind === kind);
              return (
                <section aria-labelledby={`fin-category-${kind}`} key={kind}>
                  <h2 id={`fin-category-${kind}`}>{typeLabels[kind]}</h2>
                  {group.length > 0 ? <ul className="fin-list">
                    {group.map((record) => (
                      <li key={record.id} className="fin-category-row">
                        <strong>{record.name}</strong>
                        <button type="button" className="fin-button" aria-label={`Edit category ${record.name}`}
                          onClick={() => openEditor({ kind: "category", record })}>Edit</button>
                      </li>
                    ))}
                  </ul> : <Empty>No {kind} categories yet.</Empty>}
                </section>
              );
            })}
          </div>
        </div>
      </details>
      {editor && <FinanceEditor editor={editor} data={data} today={today} onClose={() => setEditor(undefined)} onSave={(message) => {
        setEditor(undefined);
        setNotice(message);
      }} />}
    </div>
  );
}
