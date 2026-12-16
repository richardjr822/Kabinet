import { base64url, SignJWT } from "jose";
import { isCalendarStart } from "../app/calendar";
import { pushEndpoint } from "../app/reminders.server";
import type { Alert, PushDevice } from "../app/reminders";
import type { ClaimReminder, SendOutcome, SendReminder } from "./reminders";

export type ReminderProviderEnv = {
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  WORKSPACE_OWNER_EMAIL?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
};

type VapidConfig = { publicKey: string; key: JsonWebKey; subject: string };
type EmailConfig = { binding: SendEmail; from: string; to: string };

const encoder = new TextEncoder();
const webPushInfo = encoder.encode("WebPush: info\0");
const contentKeyInfo = new Uint8Array(encoder.encode("Content-Encoding: aes128gcm\0"));
const nonceInfo = new Uint8Array(encoder.encode("Content-Encoding: nonce\0"));
const p256 = { name: "ECDH", namedCurve: "P-256" };
const recordSize = 4096;
const maxPushTtlSeconds = 60;

function emailAddress(value?: string) {
  const address = value?.trim();
  return address && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(address) ? address : null;
}

function readKey(value: string, byteLength: number) {
  if (value.length !== Math.ceil(byteLength * 8 / 6) || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  const bytes = base64url.decode(value);
  return base64url.encode(bytes) === value ? new Uint8Array(bytes) : null;
}

function vapidConfig(env: ReminderProviderEnv): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;

  const contact = URL.parse(subject);
  const validContact = (contact?.protocol === "https:" && !contact.username && !contact.password) ||
    (contact?.protocol === "mailto:" && !contact.search && !contact.hash && emailAddress(contact.pathname));
  const point = readKey(publicKey, 65);
  if (!validContact || !point || point[0] !== 4 || !readKey(privateKey, 32)) return null;

  const key: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    d: privateKey,
    x: base64url.encode(point.subarray(1, 33)),
    y: base64url.encode(point.subarray(33)),
  };
  return { publicKey, key, subject };
}

function joinBytes(...parts: Uint8Array[]) {
  const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

async function encryptPush(payload: Uint8Array, receiverPoint: Uint8Array<ArrayBuffer>, auth: Uint8Array<ArrayBuffer>) {
  // RFC 8291 uses a new ECDH key and salt for each aes128gcm message.
  const receiverKey = await crypto.subtle.importKey("raw", receiverPoint, p256, false, []);
  const senderKeys = await crypto.subtle.generateKey(p256, true, ["deriveBits"]) as CryptoKeyPair;
  const senderPoint = new Uint8Array(await crypto.subtle.exportKey("raw", senderKeys.publicKey) as ArrayBuffer);
  const agreement = { name: "ECDH", public: receiverKey };
  const shared = await crypto.subtle.deriveBits(agreement, senderKeys.privateKey, 256);
  const sharedKey = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const keyInfo = joinBytes(webPushInfo, receiverPoint, senderPoint);
  const input = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: auth, info: keyInfo }, sharedKey, 256);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const inputKey = await crypto.subtle.importKey("raw", input, "HKDF", false, ["deriveKey", "deriveBits"]);
  const hkdf = { name: "HKDF", hash: "SHA-256", salt };
  const key = await crypto.subtle.deriveKey(
    { ...hkdf, info: contentKeyInfo }, inputKey,
    { name: "AES-GCM", length: 128 }, false, ["encrypt"],
  );
  const iv = await crypto.subtle.deriveBits({ ...hkdf, info: nonceInfo }, inputKey, 96);
  const plaintext = joinBytes(payload, Uint8Array.of(2));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);

  // The single record is preceded by salt, record size, key length, and sender point.
  const header = new Uint8Array(5);
  new DataView(header.buffer).setUint32(0, recordSize);
  header[4] = senderPoint.length;
  return joinBytes(salt, header, senderPoint, new Uint8Array(ciphertext));
}

async function sendPush(
  config: VapidConfig, alert: Alert, device: PushDevice, deadline: number, claim: ClaimReminder,
): Promise<SendOutcome> {
  const endpoint = pushEndpoint(device.endpoint);
  const point = readKey(device.p256dh, 65);
  const auth = readKey(device.auth, 16);
  if (!endpoint || !point || point[0] !== 4 || !auth) return "retry";

  const { id, title, starts_at, feature, read_at } = alert;
  const payload = encoder.encode(JSON.stringify({ id, title, starts_at, feature, read_at }));
  if (payload.length > 3993) return "retry";

  let token: string;
  let body: Uint8Array<ArrayBuffer>;
  try {
    const signingKey = await crypto.subtle.importKey("jwk", config.key, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    token = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256" })
      .setAudience(new URL(endpoint).origin)
      .setSubject(config.subject)
      .setExpirationTime("1h")
      .sign(signingKey);
    body = await encryptPush(payload, point, auth);
  } catch {
    return "retry";
  }

  if (!await claim()) return "canceled";
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return "canceled";
  try {
    const ttl = Math.min(maxPushTtlSeconds, Math.floor(remainingMs / 1000));
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `vapid t=${token}, k=${config.publicKey}`,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(ttl),
      },
      body,
    });
    await response.body?.cancel().catch(() => {});
    if (response.ok) return "sent";
    if (response.status === 404 || response.status === 410) return "gone";
    // Explicit throttling or unavailability can be retried. Gateway failures leave acceptance uncertain.
    if (response.status === 429 || response.status === 503) return "retry";
    return "unknown";
  } catch {
    // A timeout or lost response can follow acceptance by the push service.
    return "unknown";
  }
}

async function sendEmail(config: EmailConfig, alert: Alert, deadline: number, claim: ClaimReminder): Promise<SendOutcome> {
  if (!await claim() || deadline <= Date.now()) return "canceled";
  try {
    await config.binding.send({
      from: config.from,
      to: config.to,
      subject: "Kabinet reminder",
      text: `${alert.title}\n${alert.starts_at.replace("T", " ")} (Asia/Manila)`,
    });
    return "sent";
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "E_RATE_LIMIT_EXCEEDED" || code === "E_DAILY_LIMIT_EXCEEDED" || code === "E_EMAIL_SENDING_NOT_READY") {
      return "retry";
    }
    return "unknown";
  }
}

export function reminderProviders(env: ReminderProviderEnv, externalDelivery: boolean) {
  const push = externalDelivery ? vapidConfig(env) : null;
  const from = emailAddress(env.EMAIL_FROM);
  const to = emailAddress(env.WORKSPACE_OWNER_EMAIL);
  const email = externalDelivery && env.EMAIL && from && to ? { binding: env.EMAIL, from, to } : null;

  const send: SendReminder = async (channel, alert, device, claim) => {
    if (!isCalendarStart(alert.starts_at)) return "canceled";
    const deadline = Date.parse(`${alert.starts_at}:00+08:00`);
    if (deadline <= Date.now()) return "canceled";

    if (channel === "email") return email ? sendEmail(email, alert, deadline, claim) : "retry";
    return push && device ? sendPush(push, alert, device, deadline, claim) : "retry";
  };
  return {
    pushPublicKey: push?.publicKey ?? null,
    emailAvailable: email !== null,
    send,
  };
}
