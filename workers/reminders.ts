import { manilaNow } from "../app/calendar";
import {
  findReminderOccurrences, hasReminderOccurrence, makeReminderAlert, pushEndpoint, shiftReminderTime,
  type ReminderSource,
} from "../app/reminders.server";
import { isPersonalReminderFeature, type Alert, type PushDevice, type ReminderSetting } from "../app/reminders";

type Channel = "email" | "push";
export type SendOutcome = "sent" | "gone" | "retry" | "unknown" | "canceled";
export type ClaimReminder = () => Promise<boolean>;
export type SendReminder = (
  channel: Channel, alert: Alert, device: PushDevice | undefined, claim: ClaimReminder,
) => Promise<SendOutcome>;
type ReminderJob = { token: string };
type Delivery = ReminderSource & Omit<ReminderSetting, "feature" | "revision"> & {
  occurrence_start: string;
  setting_revision: number;
  channel: Channel;
  device_id: string;
  device_version: string | null;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
};

const batchSize = 50;
// Leave headroom for D1 and Queue operations on the free plan.
const maxBatchesPerTick = 8;
const queueLeaseMs = 5 * 60_000;

const incompleteOccurrence = `NOT EXISTS (
  SELECT 1 FROM workspace_reminder_completions AS completion
  WHERE completion.feature = delivery.feature AND completion.source_id = delivery.source_id
    AND completion.day = substr(delivery.starts_at, 1, 10)
)`;
// Editing a personal reminder's time moves that date's job without sending another alert for the same date.
const noPersonalHandoff = `NOT EXISTS (
  SELECT 1 FROM reminder_deliveries AS previous
  WHERE delivery.feature IN ('habit', 'journal', 'subscription')
    AND previous.feature = delivery.feature AND previous.source_id = delivery.source_id
    AND previous.starts_at BETWEEN substr(delivery.starts_at, 1, 10) || 'T00:00'
                               AND substr(delivery.starts_at, 1, 10) || 'T23:59'
    AND previous.channel = delivery.channel AND previous.device_id = delivery.device_id
    AND previous.state <> 'queued'
)`;

function isQuiet(setting: ReminderSetting | Delivery, clock: string): boolean {
  const { quiet_start: start, quiet_end: end } = setting;
  if (start === null || end === null) return false;
  const time = clock.slice(11);
  // Equal endpoints cover the whole day.
  return start < end ? time >= start && time < end : time >= start || time < end;
}

export async function dispatchReminders(db: D1Database, queue: Queue, now = new Date(),
  channels = { push: true, email: true }): Promise<void> {
  const clock = manilaNow(now);
  const { results } = await db.prepare(
    `SELECT feature, in_app, email AND ? AS email, lead_minutes, quiet_start, quiet_end, revision,
       push AND ? AND EXISTS (SELECT 1 FROM reminder_push_devices) AS push
     FROM workspace_reminder_settings WHERE email = 1 OR push = 1`,
  ).bind(Number(channels.email), Number(channels.push)).all<ReminderSetting>();
  const settings = results.filter((setting) => (setting.email || setting.push) && !isQuiet(setting, clock));
  const candidates = await findReminderOccurrences(db, settings, shiftReminderTime(clock, 1), clock);
  if (!candidates.length) return;

  const due: Record<Channel, [string, string, string][]> = { email: [], push: [] };
  for (const { source, setting, startsAt } of candidates) {
    const occurrence: [string, string, string] = [source.kind, source.id, startsAt];
    if (setting.email) due.email.push(occurrence);
    if (setting.push) due.push.push(occurrence);
  }
  // The lease covers a failed or ambiguous queue publication. Only a queued row can be republished.
  const reservedUntil = now.getTime() + queueLeaseMs;
  // Read only the occurrences for each recipient's channel and scan the device table once.
  const reserve = db.prepare(
    `WITH recipients AS (
       SELECT 'email' AS channel, '' AS device_id WHERE ?
       UNION ALL
       SELECT 'push', id FROM reminder_push_devices WHERE ?
     ), targets AS (
       SELECT json_extract(occurrence.value, '$[0]') AS feature,
         json_extract(occurrence.value, '$[1]') AS source_id,
         json_extract(occurrence.value, '$[2]') AS starts_at, channel, device_id
       FROM recipients CROSS JOIN json_each(?, '$.' || channel) AS occurrence
     )
     INSERT INTO reminder_deliveries (feature, source_id, starts_at, channel, device_id, token, state, enqueue_after)
     SELECT delivery.feature, delivery.source_id, delivery.starts_at, delivery.channel, delivery.device_id,
       lower(hex(randomblob(16))), 'queued', ?
     FROM targets AS delivery LEFT JOIN reminder_deliveries AS existing
       USING (feature, source_id, starts_at, channel, device_id)
     WHERE (existing.token IS NULL OR (existing.state = 'queued' AND existing.enqueue_after <= ?))
       AND ${incompleteOccurrence} AND ${noPersonalHandoff}
     ORDER BY delivery.starts_at, delivery.feature, delivery.source_id, delivery.channel, delivery.device_id
     LIMIT ?
     ON CONFLICT (feature, source_id, starts_at, channel, device_id) DO UPDATE
       SET token = excluded.token, enqueue_after = excluded.enqueue_after
     RETURNING token`,
  ).bind(Number(due.email.length > 0), Number(due.push.length > 0), JSON.stringify(due),
    reservedUntil, now.getTime(), batchSize);

  // Newly leased rows no longer qualify, so the next batch can reach the remaining devices.
  for (let batch = 0; batch < maxBatchesPerTick; batch++) {
    const { results: jobs } = await reserve.all<ReminderJob>();
    if (!jobs.length) return;
    const messages = jobs.map((body) => ({ body, contentType: "json" as const }));
    try {
      try {
        await queue.sendBatch(messages);
      } catch {
        // Reuse the tokens so both publications share the same consumer claim.
        await queue.sendBatch(messages);
      }
    } catch (error) {
      // The next cron can recover queued jobs that still hold this publication's lease.
      const nextMinute = (Math.floor(now.getTime() / 60_000) + 1) * 60_000;
      await db.prepare(
        `UPDATE reminder_deliveries SET enqueue_after = ? WHERE state = 'queued' AND enqueue_after = ?
         AND token IN (SELECT value FROM json_each(?))`,
      ).bind(nextMinute, reservedUntil, JSON.stringify(jobs.map(({ token }) => token))).run();
      throw error;
    }
    if (jobs.length < batchSize) return;
  }
}

function isReminderJob(job: unknown): job is ReminderJob {
  return typeof job === "object" && job !== null && "token" in job &&
    typeof job.token === "string" && /^[a-f\d]{32}$/.test(job.token);
}

function isDue(delivery: Delivery, clock: string): boolean {
  const start = delivery.occurrence_start;
  return delivery[delivery.channel] === 1 && clock < start &&
    start <= shiftReminderTime(clock, delivery.lead_minutes) && !isQuiet(delivery, clock);
}

async function discardReservation(db: D1Database, token: string, state: "queued" | "sending" = "queued") {
  await db.prepare("DELETE FROM reminder_deliveries WHERE token = ? AND state = ?").bind(token, state).run();
}

export async function deliverReminder(db: D1Database, job: unknown, send: SendReminder, now?: Date): Promise<void> {
  if (!isReminderJob(job)) return;
  const { token } = job;
  const delivery = await db.prepare(
    `SELECT source.*, setting.in_app, setting.push, setting.email, setting.lead_minutes,
       setting.quiet_start, setting.quiet_end, setting.revision AS setting_revision,
       delivery.starts_at AS occurrence_start, delivery.channel, delivery.device_id,
       device.endpoint, device.p256dh, device.auth, device.version AS device_version
     FROM reminder_deliveries AS delivery
     JOIN workspace_reminder_sources AS source ON source.id = delivery.source_id AND source.kind = delivery.feature
     JOIN workspace_reminder_settings AS setting ON setting.feature = delivery.feature
     LEFT JOIN reminder_push_devices AS device ON device.id = delivery.device_id
     WHERE delivery.token = ? AND delivery.state = 'queued'
       AND ${incompleteOccurrence} AND ${noPersonalHandoff}`,
  ).bind(token).first<Delivery>();
  if (!delivery || !isDue(delivery, manilaNow(now)) || !hasReminderOccurrence(delivery, delivery.occurrence_start)) {
    await discardReservation(db, token);
    return;
  }

  let device: PushDevice | undefined;
  if (delivery.channel === "push") {
    const { endpoint, p256dh, auth } = delivery;
    if (!endpoint || pushEndpoint(endpoint) !== endpoint || !p256dh || !auth) {
      await discardReservation(db, token);
      return;
    }
    device = { endpoint, p256dh, auth };
  }

  let claimed = false;
  const claim = async () => {
    if (!isDue(delivery, manilaNow(now))) {
      await discardReservation(db, token);
      return false;
    }
    // Claim after provider preparation and recheck revisions before the external handoff.
    // A crash after claiming must fail closed.
    const { meta } = await db.prepare(
      `UPDATE reminder_deliveries AS delivery SET state = 'sending'
       WHERE token = ? AND state = 'queued'
         AND EXISTS (SELECT 1 FROM workspace_reminder_sources AS source WHERE source.kind = delivery.feature
                     AND source.id = delivery.source_id AND source.revision = ?
                     AND source.starts_at = ? AND source.recurrence = ?)
         AND EXISTS (SELECT 1 FROM workspace_reminder_settings WHERE feature = delivery.feature AND revision = ?)
         AND ${incompleteOccurrence} AND ${noPersonalHandoff}
         AND (channel = 'email' OR EXISTS (SELECT 1 FROM reminder_push_devices
                     WHERE id = delivery.device_id AND version = ?))`,
    ).bind(token, delivery.revision, delivery.starts_at, delivery.recurrence, delivery.setting_revision,
      delivery.device_version).run();
    claimed = Boolean(meta.changes);
    if (!claimed) {
      const pending = await db.prepare("SELECT 1 FROM reminder_deliveries WHERE token = ? AND state = 'queued'")
        .bind(token).first();
      if (pending) throw new Error("Reminder changed before provider handoff.");
      return false;
    }
    return isDue(delivery, manilaNow(now));
  };

  const alert = makeReminderAlert(delivery, delivery.occurrence_start);
  if (isPersonalReminderFeature(alert.feature)) alert.title = "Kabinet reminder";
  let outcome: SendOutcome;
  try {
    outcome = await send(delivery.channel, alert, device, claim);
  } catch (error) {
    if (!claimed) throw error;
    outcome = "unknown";
  }
  if (!claimed && !isDue(delivery, manilaNow(now))) {
    await discardReservation(db, token);
    return;
  }
  if (outcome === "canceled") {
    if (claimed) await discardReservation(db, token, "sending");
    return;
  }

  if (outcome === "retry" || !claimed) {
    // Only the consumer that claimed the job can release it for another attempt.
    if (claimed) await db.prepare("UPDATE reminder_deliveries SET state = 'queued', enqueue_after = ? WHERE token = ? AND state = 'sending'")
      .bind((now ?? new Date()).getTime() + queueLeaseMs, token).run();
    throw new Error("Reminder delivery failed temporarily.");
  }

  const state = outcome === "sent" || outcome === "gone" ? outcome : "unknown";
  const settle = db.prepare("UPDATE reminder_deliveries SET state = ? WHERE token = ? AND state = 'sending'").bind(state, token);
  if (state === "gone" && device) {
    await db.batch([
      settle,
      db.prepare("DELETE FROM reminder_push_devices WHERE id = ? AND version = ?")
        .bind(delivery.device_id, delivery.device_version),
    ]);
  } else {
    await settle.run();
  }
}
