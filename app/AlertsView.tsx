import { useEffect, useId, useState } from "react";
import { Link, useFetcher, useRevalidator } from "react-router";
import type { Alert, ReminderSetting } from "./reminders";
import "./alerts.css";

type ActionResult = { saved: true } | { error: string };
type Channel = "in_app" | "push" | "email";
type SettingFields = Record<Channel, number> & {
  lead_minutes: string;
  quiet_start: string;
  quiet_end: string;
};
type SettingsDraft = {
  base: ReminderSetting;
  edits: Partial<SettingFields>;
};

const features = {
  task: { label: "Tasks", alert: "Task deadline", timing: "Before the deadline" },
  event: { label: "Calendar events", alert: "Calendar event", timing: "Before the event starts" },
  session: { label: "Work sessions", alert: "Work session", timing: "Before the session starts" },
  habit: { label: "Habits", alert: "Habit reminder", timing: "Before the reminder time set for each habit" },
  journal: { label: "Journal", alert: "Journal prompt", timing: "Before the writing reminder set in Journal" },
  subscription: { label: "Subscriptions", alert: "Subscription payment", timing: "Before the payment reminder time set in Finances" },
} satisfies Record<ReminderSetting["feature"], { label: string; alert: string; timing: string }>;

const channels: { name: Channel; label: string }[] = [
  { name: "in_app", label: "In-app" },
  { name: "push", label: "Device push" },
  { name: "email", label: "Email" },
];

const manilaTime = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});

function settingFields(setting: ReminderSetting): SettingFields {
  return {
    in_app: setting.in_app,
    push: setting.push,
    email: setting.email,
    lead_minutes: String(setting.lead_minutes),
    quiet_start: setting.quiet_start ?? "",
    quiet_end: setting.quiet_end ?? "",
  };
}

function ReminderSettings({ setting, pushAvailable, emailAvailable }: {
  setting: ReminderSetting;
  pushAvailable: boolean;
  emailAvailable: boolean;
}) {
  const fetcher = useFetcher<ActionResult>();
  const { revalidate } = useRevalidator();
  const id = useId();
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [submission, setSubmission] = useState<{ previous: ActionResult | undefined } | null>(null);
  const [feedback, setFeedback] = useState<{ error: string } | { saved: true } | null>(null);
  const base = draft?.base ?? setting;
  const fields = { ...settingFields(base), ...draft?.edits };
  const busy = submission !== null;
  const conflict = draft !== null && base.revision !== setting.revision;

  useEffect(() => {
    if (!submission || fetcher.state !== "idle" || fetcher.data === submission.previous || !fetcher.data) return;
    if ("saved" in fetcher.data) setDraft(null);
    else void revalidate();
    setFeedback(fetcher.data);
    setSubmission(null);
  }, [fetcher.data, fetcher.state, revalidate, submission]);

  function updateField<K extends keyof SettingFields>(name: K, value: SettingFields[K]) {
    setDraft((current) => {
      const currentBase = current?.base ?? setting;
      const edits = { ...current?.edits };
      if (value === settingFields(currentBase)[name]) delete edits[name];
      else edits[name] = value;
      return Object.keys(edits).length ? { base: currentBase, edits } : null;
    });
    setFeedback(null);
  }

  function keepEdits() {
    if (!draft) return;
    const latest = settingFields(setting);
    const edits = { ...draft.edits };
    for (const name of Object.keys(edits) as (keyof SettingFields)[]) {
      if (edits[name] === latest[name]) delete edits[name];
    }
    setDraft(Object.keys(edits).length ? { base: setting, edits } : null);
    setFeedback(null);
  }

  function unavailable(channel: Channel) {
    return (channel === "email" && !emailAvailable) || (channel === "push" && !pushAvailable);
  }

  const feature = features[setting.feature];

  return (
    <form className="alerts-card alerts-settings-card" aria-labelledby={`${id}-title`} onSubmit={(event) => {
      event.preventDefault();
      if (!draft || busy || conflict) return;
      setFeedback(null);
      setSubmission({ previous: fetcher.data });
      void fetcher.submit({
        intent: "reminder-settings",
        feature: setting.feature,
        revision: String(base.revision),
        ...fields,
        lead_minutes: String(Number(fields.lead_minutes)),
        in_app: String(fields.in_app),
        push: String(fields.push),
        email: String(fields.email),
      }, { method: "post", preventScrollReset: true });
    }}>
      <h3 id={`${id}-title`}>{feature.label}</h3>
      <p className="alerts-muted">{feature.timing}</p>

      <fieldset className="alerts-channels" disabled={busy}>
        <legend>Delivery channels</legend>
        {channels.map(({ name, label }) => {
          const disabled = unavailable(name);
          return (
            <label key={name} className="alerts-channel" data-unavailable={disabled || undefined}>
              <span>{label}</span>
              {disabled && <small>Unavailable</small>}
              <input type="checkbox" name={name} checked={fields[name] === 1} disabled={disabled}
                onChange={(event) => updateField(name, Number(event.currentTarget.checked))} />
            </label>
          );
        })}
      </fieldset>

      <fieldset className="alerts-timing" disabled={busy}>
        <legend>Timing</legend>
        <label className="alerts-field alerts-lead">
          <span>Lead time <small>(minutes)</small></span>
          <input type="number" inputMode="numeric" name="lead_minutes" min="1" max="10080" step="1" required
            value={fields.lead_minutes} onChange={(event) => updateField("lead_minutes", event.currentTarget.value)} />
        </label>
        <div role="group" aria-labelledby={`${id}-quiet-hours`} aria-describedby={`${id}-quiet-help`}>
          <p id={`${id}-quiet-hours`} className="alerts-field-label">Quiet hours <small>(Manila)</small></p>
          <div className="alerts-quiet-fields">
            <label className="alerts-field">
              <span>Start</span>
              <input type="time" name="quiet_start" value={fields.quiet_start} required={fields.quiet_end !== ""}
                onChange={(event) => updateField("quiet_start", event.currentTarget.value)} />
            </label>
            <label className="alerts-field">
              <span>End</span>
              <input type="time" name="quiet_end" value={fields.quiet_end} required={fields.quiet_start !== ""}
                onChange={(event) => updateField("quiet_end", event.currentTarget.value)} />
            </label>
          </div>
          <p id={`${id}-quiet-help`} className="alerts-muted">
            {fields.quiet_start && fields.quiet_start === fields.quiet_end
              ? "Matching times pause push and email all day."
              : "Leave both blank for no quiet hours."}
          </p>
          {(fields.quiet_start || fields.quiet_end) && (
            <button type="button" className="alerts-clear-quiet" onClick={() => {
              updateField("quiet_start", "");
              updateField("quiet_end", "");
            }}>Clear quiet hours</button>
          )}
        </div>
      </fieldset>

      <div className="alerts-settings-footer">
        {conflict && !busy ? (
          <div className="alerts-conflict">
            <p role="status">These settings changed while you were editing. Review your edits against the latest settings before saving.</p>
            <div className="alerts-actions">
              <button type="button" className="alerts-button" onClick={keepEdits}>Keep my edits</button>
              <button type="button" className="alerts-button" onClick={() => { setDraft(null); setFeedback(null); }}>Discard edits</button>
            </div>
          </div>
        ) : (
          <button type="submit" className="alerts-button alerts-button-primary" disabled={!draft || busy}>
            {busy ? "Saving…" : "Save settings"}
          </button>
        )}
        {feedback && "error" in feedback && <p className="alerts-error" role="alert">{feedback.error}</p>}
        {feedback && "saved" in feedback && <p className="alerts-muted" role="status">Settings saved.</p>}
      </div>
    </form>
  );
}

function AlertRow({ alert }: { alert: Alert }) {
  const fetcher = useFetcher<ActionResult>();
  const busy = fetcher.state !== "idle";
  const result = fetcher.data;
  const read = alert.read_at !== null || Boolean(result && "saved" in result);
  const startsAt = `${alert.starts_at}+08:00`;

  return (
    <li className="alerts-row" data-unread={!read || undefined}>
      <div className="alerts-row-content">
        <div className="alerts-row-meta">
          <span>{features[alert.feature].alert}</span>
          <time dateTime={startsAt}>{manilaTime.format(new Date(startsAt))} Manila</time>
        </div>
        <p className="alerts-row-title">{alert.title}</p>
      </div>
      <div className="alerts-row-action">
        {(!read || busy || result) ? (
          <fetcher.Form method="post" preventScrollReset onSubmit={(event) => {
            if (read || busy) event.preventDefault();
          }}>
            <input type="hidden" name="intent" value="reminder-read" />
            <input type="hidden" name="id" value={alert.id} />
            <button className="alerts-button" type="submit" aria-disabled={read || busy}
              aria-label={`${read ? "Read" : busy ? "Marking as read" : "Mark as read"}: ${alert.title}`}>
              {read ? "Read" : busy ? "Marking…" : "Mark as read"}
            </button>
          </fetcher.Form>
        ) : <span className="alerts-muted">Read</span>}
      </div>
      {!read && !busy && result && "error" in result && <p className="alerts-error" role="alert">{result.error}</p>}
    </li>
  );
}

type DeviceState =
  | { status: "checking" | "insecure" | "install" | "unsupported" | "failed" }
  | { status: "ready"; registration: ServiceWorkerRegistration | null; subscription: PushSubscription | null };

type PendingPush = {
  kind: "subscribe" | "unsubscribe";
  subscription: PushSubscription;
  previous: ActionResult | undefined;
};

function needsHomeScreen() {
  const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone;
  return appleMobile && !standalone;
}

function subscriptionMatchesKey(subscription: PushSubscription | null, publicKey: string | null) {
  const browserKey = subscription?.options.applicationServerKey;
  if (!browserKey || !publicKey) return true;
  const encoded = btoa(String.fromCharCode(...new Uint8Array(browserKey)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return encoded === publicKey;
}

function deviceDescription(device: DeviceState, configured: boolean, repair: boolean, keyChanged: boolean) {
  if (!configured) return "Push delivery is currently unavailable.";
  switch (device.status) {
    case "checking": return "Checking push support on this device…";
    case "insecure": return "Open Kabinet over HTTPS to use device push.";
    case "install": return "On iPhone or iPad, choose Add to Home Screen from the Share menu. Open Kabinet from its new icon, then turn on push here.";
    case "unsupported": return "This browser or device doesn’t support push notifications.";
    case "failed": return "Push setup couldn’t load. Try checking this device again.";
    case "ready":
      if (Notification.permission === "denied") return "Notifications are blocked. Allow them in your browser or device settings and check again.";
      if (keyChanged) return "Push setup changed. Turn off push on this device, then turn it back on.";
      if (repair) return "Finish connecting this device to receive push reminders.";
      if (device.subscription) return "Push is enabled on this device for the reminders you select below.";
      return "Get the reminders you select below even when Kabinet is closed.";
  }
}

function DevicePush({ publicKey }: { publicKey: string | null }) {
  const fetcher = useFetcher<ActionResult>();
  const [device, setDevice] = useState<DeviceState>({ status: "checking" });
  const [check, setCheck] = useState(0);
  const [working, setWorking] = useState(false);
  const [pending, setPending] = useState<PendingPush | null>(null);
  const [repair, setRepair] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;

    async function prepare() {
      let result: DeviceState;
      if (!window.isSecureContext) result = { status: "insecure" };
      else if (needsHomeScreen()) result = { status: "install" };
      else if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
        result = { status: "unsupported" };
      } else {
        let registration = await navigator.serviceWorker.getRegistration();
        if (publicKey) {
          // Have an active worker before the click that can trigger the permission prompt.
          registration = await navigator.serviceWorker.register("/push.js");
          if (!registration.active) registration = await navigator.serviceWorker.ready;
        }
        result = {
          status: "ready",
          registration: registration ?? null,
          subscription: await registration?.pushManager.getSubscription() ?? null,
        };
      }
      if (active) setDevice(result);
    }

    void prepare().catch(() => { if (active) setDevice({ status: "failed" }); });
    return () => { active = false; };
  }, [check, publicKey]);

  useEffect(() => {
    if (!pending || fetcher.state !== "idle" || !fetcher.data || fetcher.data === pending.previous) return;
    const { kind, subscription } = pending;
    const result = fetcher.data;

    async function finish() {
      if ("error" in result) {
        setError(result.error);
      } else if (kind === "unsubscribe") {
        // Remove server delivery first so a failed request can be retried with the same endpoint.
        try {
          await subscription.unsubscribe();
          setDevice((current) => current.status === "ready" ? { ...current, subscription: null } : current);
          setRepair(false);
          setMessage("Push is off on this device.");
        } catch {
          setError("Delivery was turned off. Try again to remove the subscription from this browser.");
        }
      } else {
        setRepair(false);
        setMessage("Push is on for this device.");
      }
      setPending(null);
      setWorking(false);
    }

    void finish();
  }, [fetcher.data, fetcher.state, pending]);

  async function enablePush() {
    if (working || !publicKey || device.status !== "ready" || !device.registration) return;
    setWorking(true);
    setError("");
    setMessage("");

    try {
      const subscription = await device.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKey,
      });
      setDevice({ ...device, subscription });
      setRepair(true);
      const { keys } = subscription.toJSON();
      if (!keys?.p256dh || !keys.auth) throw new Error("Subscription keys unavailable");
      setPending({ kind: "subscribe", subscription, previous: fetcher.data });
      await fetcher.submit({
        intent: "reminder-subscribe",
        endpoint: subscription.endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
      }, { method: "post", preventScrollReset: true });
    } catch {
      setError(Notification.permission === "denied" ? "Notification permission is blocked on this device." : "Push setup couldn’t finish. Try again.");
      setPending(null);
      setWorking(false);
    }
  }

  function disablePush() {
    if (working || device.status !== "ready" || !device.subscription) return;
    setWorking(true);
    setError("");
    setMessage("");
    const subscription = device.subscription;
    setPending({ kind: "unsubscribe", subscription, previous: fetcher.data });
    void fetcher.submit({ intent: "reminder-unsubscribe", endpoint: subscription.endpoint }, {
      method: "post",
      preventScrollReset: true,
    }).catch(() => {
      setError("Push couldn’t be turned off. Try again.");
      setPending(null);
      setWorking(false);
    });
  }

  function checkAgain() {
    setDevice({ status: "checking" });
    setError("");
    setMessage("");
    setCheck((current) => current + 1);
  }

  const subscribed = device.status === "ready" && Boolean(device.subscription);
  const blocked = device.status === "ready" && Notification.permission === "denied";
  const keyChanged = device.status === "ready" && !subscriptionMatchesKey(device.subscription, publicKey);
  const canEnable = publicKey && device.status === "ready" && device.registration && !blocked && !keyChanged;

  return (
    <section className="alerts-card alerts-device" aria-labelledby="alerts-device-title">
      <h2 id="alerts-device-title">Device push</h2>
      <p className="alerts-muted" role="status">{deviceDescription(device, Boolean(publicKey), repair, keyChanged)}</p>
      <div className="alerts-actions">
        {canEnable && (
          <button className={`alerts-button${!subscribed || repair ? " alerts-button-primary" : ""}`} type="button" disabled={working}
            onClick={() => { void enablePush(); }}>
            {subscribed ? (repair ? "Finish setup" : "Reconnect") : "Turn on push"}
          </button>
        )}
        {subscribed && (
          <button className="alerts-button" type="button" disabled={working} onClick={disablePush}>Turn off push</button>
        )}
        {publicKey && (device.status === "failed" || blocked) && (
          <button className="alerts-button" type="button" disabled={working} onClick={checkAgain}>Check again</button>
        )}
      </div>
      {working && <p className="alerts-muted" role="status">{pending?.kind === "unsubscribe" ? "Turning off push…" : "Connecting this device…"}</p>}
      {error && <p className="alerts-error" role="alert">{error}</p>}
      {message && <p className="alerts-muted" role="status">{message}</p>}
    </section>
  );
}

export function AlertsView({ settings, alerts, pushPublicKey, emailAvailable, page, pages, unread, settingsOnly, active = true }: {
  settingsOnly?: boolean;
  active?: boolean;
  page: number;
  pages: number;
  unread: number;
  settings: ReminderSetting[];
  alerts: Alert[];
  pushPublicKey: string | null;
  emailAvailable: boolean;
}) {
  // Keep unsaved reminder edits between categories, but only prepare push after a visit.
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  if (!active && !visited) return null;
  return (
    <div className="alerts-view">
      <div className={settingsOnly ? undefined : "alerts-overview"}>
        {!settingsOnly && <section className="alerts-card alerts-inbox" aria-labelledby="alerts-inbox-title">
          <div className="alerts-inbox-heading">
            <h2 id="alerts-inbox-title">Inbox</h2>
            <span className="alerts-unread-count" role="status">{unread} unread</span>
          </div>
          {alerts.length ? (
            <ul className="alerts-list">
              {alerts.map((alert) => <AlertRow key={alert.id} alert={alert} />)}
            </ul>
          ) : (
            <div className="alerts-inbox-empty">
              <p>No alerts yet</p>
              <p className="alerts-muted">In-app reminders will appear here when they’re due.</p>
            </div>
          )}
          {pages > 1 && <nav className="alerts-actions" aria-label="Inbox pages">
            {page > 1 && <Link className="text-button" to={"?view=alerts&page=" + (page - 1)}>Previous</Link>}
            <span className="alerts-muted">Page {page} of {pages}</span>
            {page < pages && <Link className="text-button" to={"?view=alerts&page=" + (page + 1)}>Next</Link>}
          </nav>}
        </section>}
        <DevicePush publicKey={pushPublicKey} />
      </div>

      <section aria-labelledby="alerts-settings-title">
        <div className="alerts-section-heading">
          <h2 id="alerts-settings-title">Reminder settings</h2>
          <p className="alerts-muted">Quiet hours pause push and email. In-app reminders still appear in your inbox.</p>
        </div>
        {settings.length ? (
          <div className="alerts-settings-grid">
            {settings.map((setting) => (
              <ReminderSettings key={setting.feature} setting={setting} pushAvailable={Boolean(pushPublicKey)} emailAvailable={emailAvailable} />
            ))}
          </div>
        ) : <p className="alerts-muted">Reminder settings are unavailable.</p>}
      </section>
    </div>
  );
}
