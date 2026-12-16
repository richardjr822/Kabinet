const alertsUrl = new URL("/?view=alerts", self.location.origin).href;
const markerLifetime = 8 * 24 * 60 * 60 * 1000;
const timeFormat = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});
const featureNames = {
  task: "Task deadline",
  event: "Calendar event",
  session: "Work session",
  habit: "Habit reminder",
  journal: "Journal prompt",
  subscription: "Subscription payment",
};
const personalFeatures = new Set(["habit", "journal", "subscription"]);

let deliveries = Promise.resolve();

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("push", (event) => {
  let alert;
  try {
    // The browser has already decrypted the Web Push payload.
    alert = event.data?.json();
  } catch {
    return;
  }

  if (!alert || typeof alert !== "object" || typeof alert.id !== "string" || !alert.id ||
      typeof alert.title !== "string" || !alert.title.trim() || typeof alert.feature !== "string" ||
      !Object.hasOwn(featureNames, alert.feature) ||
      typeof alert.starts_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(alert.starts_at) ||
      alert.read_at != null) return;

  const wallTime = new Date(`${alert.starts_at}Z`);
  if (!Number.isFinite(wallTime.getTime()) || wallTime.toISOString().slice(0, 16) !== alert.starts_at) return;
  const startsAt = wallTime.getTime() - 8 * 60 * 60 * 1000;
  if (startsAt <= Date.now()) return;

  // Serialize presentation if the browser delivers several pushes at once.
  deliveries = deliveries.catch(() => {}).then(() => showAlert(alert, startsAt));
  event.waitUntil(deliveries);
});

async function showAlert(alert, startsAt) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(alert.id));
  const tag = `kabinet-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const visible = await self.registration.getNotifications({ tag }).catch(() => []);
  if (visible.length || startsAt <= Date.now()) return;

  let db;
  let claimed = false;
  try {
    try {
      db = await openMarkers();
      claimed = await claimMarker(db, tag);
      if (!claimed) return;
    } catch {
      // The notification tag still protects against visible duplicates if storage is unavailable.
    }

    if (startsAt <= Date.now()) return;
    const personal = personalFeatures.has(alert.feature);
    await self.registration.showNotification(personal ? "Kabinet reminder" : alert.title, {
      body: personal ? "Open Kabinet to view your reminder." : `${featureNames[alert.feature]} · ${timeFormat.format(startsAt)} Manila`,
      icon: "/kabinet-pip-192.png",
      tag,
    });
  } catch (error) {
    if (db && claimed) await removeMarker(db, tag).catch(() => {});
    throw error;
  } finally {
    db?.close();
  }
}

function openMarkers() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("kabinet-push-markers", 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("seen");
      store.createIndex("expires", "expires");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function claimMarker(db, tag) {
  return new Promise((resolve, reject) => {
    const now = Date.now();
    const transaction = db.transaction("seen", "readwrite");
    const store = transaction.objectStore("seen");
    let claimed = false;
    const expired = store.index("expires").getAllKeys(IDBKeyRange.upperBound(now));
    expired.onsuccess = () => {
      for (const key of expired.result) store.delete(key);
      const existing = store.getKey(tag);
      existing.onsuccess = () => {
        if (existing.result !== undefined) return;
        // Store only an opaque delivery fingerprint and a retention deadline.
        store.put({ expires: now + markerLifetime }, tag);
        claimed = true;
      };
    };
    transaction.oncomplete = () => resolve(claimed);
    transaction.onabort = () => reject(transaction.error);
  });
}

function removeMarker(db, tag) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("seen", "readwrite");
    transaction.objectStore("seen").delete(tag);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openAlerts());
});

async function openAlerts() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const alerts = windows.find((client) => client.url === alertsUrl);
  if (alerts && await alerts.focus().catch(() => null)) return;

  const workspace = windows.find((client) => {
    const url = new URL(client.url);
    return url.origin === self.location.origin && url.pathname === "/";
  });
  if (workspace) {
    const navigated = await workspace.navigate(alertsUrl).catch(() => null);
    if (navigated && await navigated.focus().catch(() => null)) return;
  }

  await self.clients.openWindow(alertsUrl);
}
