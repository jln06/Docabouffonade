// Notifications de l'appli Android (Firebase Cloud Messaging, API HTTP v1), sans dépendance.
const fs = require("node:fs");
const crypto = require("node:crypto");

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function createFcm(keyFile) {
  if (!keyFile || !fs.existsSync(keyFile)) return null;
  const key = JSON.parse(fs.readFileSync(keyFile, "utf8"));
  let cached = { token: "", expires: 0 };

  async function accessToken() {
    if (Date.now() < cached.expires) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
      iss: key.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`;
    const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), key.private_key).toString("base64url");
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
    });
    if (!response.ok) throw new Error(`Authentification Firebase : ${response.status}`);
    const result = await response.json();
    cached = { token: result.access_token, expires: Date.now() + (result.expires_in - 60) * 1000 };
    return cached.token;
  }

  return {
    async send(token, { message }) {
      const response = await fetch(`https://fcm.googleapis.com/v1/projects/${key.project_id}/messages:send`, {
        method: "POST", signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: { token, notification: { title: "DOCA Bouffonade", body: message },
          android: { priority: "HIGH", ttl: "3600s" } } }),
      });
      if (!response.ok) throw Object.assign(new Error(`Envoi Firebase : ${response.status}`), { statusCode: response.status });
    },
  };
}

module.exports = { createFcm };
