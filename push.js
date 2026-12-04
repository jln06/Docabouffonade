// Web Push : notifications reçues même quand l'application est fermée.
const fs = require("node:fs");
const path = require("node:path");
const webpush = require("web-push");

// Le serveur appelle l'adresse fournie par le client : on se limite aux services de push connus.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

function validSubscription(value) {
  try {
    const url = new URL(value.endpoint);
    return url.protocol === "https:" && !url.port && value.endpoint.length < 1000 &&
      PUSH_HOSTS.some((pattern) => pattern.test(url.hostname)) &&
      [value.keys.p256dh, value.keys.auth].every((item) => typeof item === "string" && item.length < 200);
  } catch { return false; }
}

// Les clés VAPID identifient ce serveur ; les perdre oblige chaque appareil à se réabonner.
function createPush(directory, subject) {
  const file = path.join(directory, "vapid.json");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
  }
  const keys = JSON.parse(fs.readFileSync(file, "utf8"));
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
  return {
    publicKey: keys.publicKey,
    send: (subscription, payload) => webpush.sendNotification(
      { endpoint: subscription.endpoint, keys: subscription.keys }, JSON.stringify(payload),
      { TTL: 3600, urgency: "high", timeout: 10000 }),
  };
}

module.exports = { createPush, validSubscription };
