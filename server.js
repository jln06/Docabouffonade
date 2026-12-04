const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ranking } = require("./ranking");
const { statistics } = require("./statistics");
const { createPush, validSubscription } = require("./push");
const { createFcm } = require("./fcm");
const { createUpdates } = require("./updates");

const PORT = Number(process.env.PORT || 4173);
const DATA_FILE = process.env.BOUFFONADE_DATA || path.join(__dirname, "data", "bouffonades.json");
// BASE_PATH : chemin tel que reçu par ce processus (après un éventuel retrait du préfixe par un proxy).
// PUBLIC_PATH : chemin tel que vu par le navigateur (sert à la balise <base> et à la portée du cookie).
// Les deux diffèrent derrière un proxy qui retire le préfixe (ex. Tailscale Serve --set-path).
const BASE_PATH = (process.env.BASE_PATH || "/").replace(/\/+$/, "") + "/";
const PUBLIC_PATH = (process.env.PUBLIC_PATH || BASE_PATH).replace(/\/+$/, "") + "/";
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || `127.0.0.1:${PORT},localhost:${PORT}`).split(",");
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || `http://127.0.0.1:${PORT},http://localhost:${PORT}`).split(",");
const COOKIE_SECURE = process.env.COOKIE_SECURE !== "false";
const RETENTION = 30 * 24 * 60 * 60 * 1000;
const SESSION_DURATION = 30 * 24 * 60 * 60 * 1000;
const push = createPush(path.dirname(DATA_FILE), process.env.PUSH_SUBJECT || "https://github.com/jln06/Docabouffonade");
const fcm = createFcm(process.env.FCM_KEY_FILE);
const updates = createUpdates(path.join(path.dirname(DATA_FILE), "releases"));
// Empreinte du certificat de l'APK : prouve à Android que l'appli et ce site vont ensemble.
const ASSETLINKS_FILE = path.join(path.dirname(DATA_FILE), "assetlinks.json");
const files = {
  [BASE_PATH + "sw.js"]: ["sw.js", "text/javascript; charset=utf-8"],
  [BASE_PATH + "manifest.webmanifest"]: ["manifest.webmanifest", "application/manifest+json"],
  [BASE_PATH + "icon-192.png"]: ["icon-192.png", "image/png"],
  [BASE_PATH + "icon-512.png"]: ["icon-512.png", "image/png"],
  [BASE_PATH + "styles.css"]: ["styles.css", "text/css; charset=utf-8"],
  [BASE_PATH + "app.js"]: ["app.js", "text/javascript; charset=utf-8"],
};
const indexHtml = fs.readFileSync(path.join(__dirname, "index.html"), "utf8").replace("__BASE_PATH__", PUBLIC_PATH);

function load() {
  if (!fs.existsSync(DATA_FILE)) return { groups: [], accounts: [], events: [], notifications: [], preferences: {}, sessions: [] };
  const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  if (!Array.isArray(parsed.accounts) || !Array.isArray(parsed.events)) {
    throw new Error("Le fichier de données est invalide.");
  }
  if (parsed.notifications === undefined) parsed.notifications = [];
  if (parsed.preferences === undefined) parsed.preferences = {};
  if (parsed.sessions === undefined) parsed.sessions = [];
  if (!Array.isArray(parsed.notifications) || !parsed.preferences || typeof parsed.preferences !== "object" ||
      Array.isArray(parsed.preferences) || !Array.isArray(parsed.sessions)) {
    throw new Error("Les paramètres de notification ou de session sont invalides.");
  }
  migrateGroups(parsed);
  return parsed;
}

// Code de groupe : 8 caractères sans ambiguïté (ni 0/O, ni 1/I/L).
function newGroupCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
}

// Les comptes et bouffonades d'avant les groupes rejoignent un premier groupe « DOCA ».
function migrateGroups(parsed) {
  if (Array.isArray(parsed.groups)) return;
  const group = { id: crypto.randomUUID(), name: "DOCA", code: newGroupCode() };
  parsed.groups = [group];
  for (const item of [...parsed.accounts, ...(parsed.events || [])]) item.groupId = group.id;
}

let data = load();
function save(next) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const temporary = DATA_FILE + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(temporary, DATA_FILE);
  data = next;
}

function initializeAttendance() {
  const next = structuredClone(data);
  let changed = false;
  const now = new Date().toISOString();
  for (const event of next.events) {
    if (!Array.isArray(event.attendance)) {
      event.attendance = Date.parse(event.end) > Date.parse(now)
        ? event.participants.map((person) => ({ name: person, joined: now, left: null }))
        : [];
      changed = true;
    }
  }
  if (changed) save(next);
}

initializeAttendance();
// Fige la migration sur disque : sinon l'identifiant et le code du groupe changeraient à chaque lecture.
if (fs.existsSync(DATA_FILE)) save(data);

function clean() {
  const cutoff = Date.now() - RETENTION;
  const events = data.events.filter((event) => Date.parse(event.end) > cutoff);
  const notifications = data.notifications.filter((item) => Date.parse(item.createdAt) > cutoff);
  const sessions = data.sessions.filter((item) => item.expiresAt > Date.now());
  if (events.length !== data.events.length || notifications.length !== data.notifications.length ||
      sessions.length !== data.sessions.length) {
    save({ ...data, events, notifications, sessions });
  }
}

function key(value) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
}

function preferences(data, person) {
  return data.preferences[key(person)] || { invitations: true, joins: true, pings: true, browser: false };
}

function notify(data, person, type, message) {
  if (!preferences(data, person)[type]) return;
  data.notifications.push({
    id: crypto.randomUUID(), person, type, message,
    createdAt: new Date().toISOString(), read: false,
  });
}

function name(value) {
  if (typeof value !== "string") throw new Error("Nom invalide.");
  const result = value.trim().replace(/\s+/g, " ");
  if (result.length < 3 || result.length > 80 || !result.includes(" ")) {
    throw new Error("Nom invalide (80 caractères maximum).");
  }
  return result;
}

function text(value, max, label, required = false) {
  if (typeof value !== "string") throw new Error(`${label} invalide.`);
  const result = value.trim();
  if (result.length > max || (required && !result)) throw new Error(`${label} invalide.`);
  return result;
}

function minutes(value) {
  if (!Number.isInteger(value) || value < 1 || value > 480) {
    throw new Error("La durée doit être comprise entre 1 et 480 minutes.");
  }
  return value;
}

// Même chose pour les appareils de l'appli Android.
function sendNativeNotifications(before) {
  if (!fcm) return;
  for (const item of data.notifications.filter((entry) => !before.has(entry.id))) {
    if (!preferences(data, item.person).browser) continue;
    for (const device of data.fcmTokens || []) {
      if (!data.sessions.some((session) => session.token === device.session && key(session.name) === key(item.person))) continue;
      fcm.send(device.token, item).catch((error) => {
        if (error.statusCode === 404) {
          const next = load();
          next.fcmTokens = (next.fcmTokens || []).filter((entry) => entry.token !== device.token);
          save(next);
        } else {
          console.error("Firebase impossible :", error.message);
        }
      });
    }
  }
}

// Envoie en push les notifications apparues depuis « before », aux appareils encore connectés.
function pushNewNotifications(before) {
  for (const item of data.notifications.filter((entry) => !before.has(entry.id))) {
    if (!preferences(data, item.person).browser) continue;
    for (const subscription of data.pushSubscriptions || []) {
      if (!data.sessions.some((session) => session.token === subscription.token && key(session.name) === key(item.person))) continue;
      push.send(subscription, { id: item.id, message: item.message }).catch((error) => {
        if (error.statusCode === 404 || error.statusCode === 410) {
          const next = load();
          next.pushSubscriptions = (next.pushSubscriptions || []).filter((entry) => entry.endpoint !== subscription.endpoint);
          save(next);
        } else {
          console.error("Push impossible :", error.statusCode || error.message);
        }
      });
    }
  }
}

function status(event) {
  const now = Date.now();
  if (Date.parse(event.end) <= now) return "finished";
  return Date.parse(event.start) > now ? "planned" : "active";
}

// --- Doublons --------------------------------------------------------------
// Une personne ne peut pas participer à deux bouffonades qui se chevauchent.
// Les invitations en attente ne comptent pas : seule la participation occupe.

const hour = (value) => new Date(value).toLocaleString("fr-FR",
  { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function refuseOverlap(events, people, start, end, ignoredId) {
  const reasons = [];
  for (const person of people) {
    const other = events.find((item) => item.id !== ignoredId && status(item) !== "finished" &&
      Date.parse(item.start) < end && start < Date.parse(item.end) &&
      item.participants.some((participant) => key(participant) === key(person)));
    if (other) {
      reasons.push(`${person} participe déjà à « ${other.title || "Bouffonade"} » (${other.location}, ` +
        `du ${hour(other.start)} au ${hour(other.end)})`);
    }
  }
  if (reasons.length) throw httpError(409, `Impossible : ${reasons.join(" ; ")}.`);
}

// --- Comptes et mots de passe ---------------------------------------------

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 64);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

function verifyPassword(password, account) {
  const salt = Buffer.from(account.salt, "hex");
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(account.hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function groupMembers(storeData, groupId) {
  return storeData.accounts.filter((account) => account.groupId === groupId);
}

function findMember(storeData, groupId, personName) {
  return groupMembers(storeData, groupId).find((account) => key(account.name) === key(personName));
}

const MAX_GROUPS = 100;
// Détermine le groupe d'une inscription : code d'un groupe existant, ou création d'un nouveau.
function resolveGroup(next, body) {
  const code = text(body.groupCode ?? "", 20, "Code de groupe").replace(/[\s-]/g, "").toUpperCase();
  const groupName = text(body.groupName ?? "", 40, "Nom du groupe");
  if (code) {
    const group = next.groups.find((item) => item.code === code);
    if (!group) throw httpError(403, "Code de groupe inconnu.");
    return group;
  }
  if (!groupName) throw httpError(400, "Saisis le code de ton groupe, ou le nom d’un nouveau groupe à créer.");
  if (next.groups.length >= MAX_GROUPS) throw httpError(403, "Nombre maximum de groupes atteint.");
  const group = { id: crypto.randomUUID(), name: groupName, code: newGroupCode() };
  next.groups.push(group);
  return group;
}

function findAccount(storeData, personName) {
  return storeData.accounts.find((account) => key(account.name) === key(personName));
}

// Limiteur de tentatives de connexion, en mémoire (pas de persistance nécessaire).
const loginAttempts = new Map();
function loginDelay(identifier) {
  const record = loginAttempts.get(identifier);
  if (!record) return 0;
  const elapsed = Date.now() - record.last;
  const wait = Math.min(15 * 60 * 1000, 2 ** Math.min(record.count, 10) * 200);
  return Math.max(0, wait - elapsed);
}
function recordLoginFailure(identifier) {
  const record = loginAttempts.get(identifier) || { count: 0, last: 0 };
  record.count += 1;
  record.last = Date.now();
  loginAttempts.set(identifier, record);
}
function clearLoginFailures(identifier) {
  loginAttempts.delete(identifier);
}

// Anti-spam : une seule notification « signe » par couple expéditeur/destinataire toutes les 60 s.
const PING_COOLDOWN = 60 * 1000;
const lastPings = new Map();
function pingCooldown(cooldownKey) {
  const last = lastPings.get(cooldownKey);
  return last ? Math.max(0, PING_COOLDOWN - (Date.now() - last)) : 0;
}
function recordPing(cooldownKey) {
  lastPings.set(cooldownKey, Date.now());
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const cookies = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function sessionCookieHeader(token, maxAgeSeconds) {
  const attributes = [
    `session=${token}`,
    "HttpOnly",
    "SameSite=Strict",
    `Path=${PUBLIC_PATH}`,
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (COOKIE_SECURE) attributes.push("Secure");
  return attributes.join("; ");
}

function currentSession(req) {
  const token = parseCookies(req).session;
  if (!token) return null;
  const session = data.sessions.find((item) => item.token === token);
  if (!session || session.expiresAt <= Date.now()) return null;
  return session;
}

function requireActor(req) {
  const session = currentSession(req);
  if (!session) throw httpError(401, "Connexion requise.");
  const account = findAccount(data, session.name);
  if (!account) throw httpError(401, "Ce compte n'existe plus.");
  touchPresence(account.name);
  return account.name;
}

// Présence en ligne : en mémoire seulement (pas persistée, pas d'intérêt après un redémarrage).
const ONLINE_WINDOW = 45 * 1000;
const presence = new Map();
function touchPresence(personName) {
  presence.set(key(personName), Date.now());
}
function isOnline(personName) {
  const last = presence.get(key(personName));
  return Boolean(last && Date.now() - last < ONLINE_WINDOW);
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=15552000",
};

function response(res, statusCode, value, headers = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(JSON.stringify(value));
}

function createSession(next, accountName, res) {
  const token = crypto.randomBytes(32).toString("hex");
  const csrf = crypto.randomBytes(32).toString("hex");
  const expiresAt = Date.now() + SESSION_DURATION;
  next.sessions.push({ token, csrf, name: accountName, expiresAt });
  res.setHeader("Set-Cookie", sessionCookieHeader(token, Math.floor(SESSION_DURATION / 1000)));
  return { name: accountName, csrf };
}

// Hash factice : utilisé quand le compte n'existe pas, pour que le calcul (et donc le temps de
// réponse) soit le même que pour un vrai compte — sinon le temps de réponse révèle quels noms
// ont un compte (une connexion échouée sur un nom inconnu reviendrait plus vite).
const DUMMY_ACCOUNT = hashPassword(crypto.randomBytes(32).toString("hex"));

function handleLogin(body, res) {
  const requested = name(body.name);
  const identifier = key(requested);
  const wait = loginDelay(identifier);
  if (wait > 0) throw httpError(429, `Trop de tentatives. Réessayez dans ${Math.ceil(wait / 1000)} s.`);
  const account = findAccount(data, requested);
  const password = typeof body.password === "string" ? body.password : "";
  const passwordMatches = verifyPassword(password, account?.hash ? account : DUMMY_ACCOUNT);
  if (!account || !account.hash || !password || !passwordMatches) {
    recordLoginFailure(identifier);
    throw httpError(401, "Nom ou mot de passe incorrect.");
  }
  clearLoginFailures(identifier);
  const next = structuredClone(data);
  const result = createSession(next, account.name, res);
  save(next);
  return result;
}

// Limites globales sur l'inscription : évite qu'un script crée des comptes en boucle
// (chaque inscription réussie réécrit tout le fichier de données sur disque).
const MAX_ACCOUNTS = 500;
const REGISTER_WINDOW = 10 * 60 * 1000;
const MAX_REGISTRATIONS_PER_WINDOW = 20;
let registrationTimestamps = [];
function checkGlobalRegisterLimit() {
  const now = Date.now();
  registrationTimestamps = registrationTimestamps.filter((timestamp) => now - timestamp < REGISTER_WINDOW);
  if (registrationTimestamps.length >= MAX_REGISTRATIONS_PER_WINDOW) {
    throw httpError(429, "Trop de créations de compte récemment sur ce serveur. Réessaie plus tard.");
  }
}

function handleRegister(body, res) {
  checkGlobalRegisterLimit();
  const requested = name(body.name);
  const identifier = "register:" + key(requested);
  const wait = loginDelay(identifier);
  if (wait > 0) throw httpError(429, `Trop de tentatives. Réessayez dans ${Math.ceil(wait / 1000)} s.`);
  const account = findAccount(data, requested);
  if (account?.hash) {
    recordLoginFailure(identifier);
    throw httpError(409, "Ce compte a déjà un mot de passe : utilise « Se connecter ».");
  }
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < 8 || password.length > 200) {
    throw httpError(400, "Le mot de passe doit contenir au moins 8 caractères.");
  }
  const next = structuredClone(data);
  let group;
  try {
    group = resolveGroup(next, body);
  } catch (error) {
    recordLoginFailure(identifier);
    registrationTimestamps.push(Date.now()); // freine aussi la recherche de codes au hasard
    throw error;
  }
  let nextAccount = findAccount(next, requested);
  if (nextAccount && nextAccount.groupId !== group.id) {
    throw httpError(409, "Ce nom est réservé dans un autre groupe.");
  }
  clearLoginFailures(identifier);
  const { salt, hash } = hashPassword(password);
  if (nextAccount) {
    nextAccount.salt = salt;
    nextAccount.hash = hash;
  } else {
    if (next.accounts.length >= MAX_ACCOUNTS) {
      throw httpError(403, "Nombre maximum de comptes atteint. Demande à l'organisateur d'augmenter la limite.");
    }
    nextAccount = { name: requested, salt, hash, groupId: group.id, createdAt: new Date().toISOString() };
    next.accounts.push(nextAccount);
  }
  const result = createSession(next, nextAccount.name, res);
  save(next);
  registrationTimestamps.push(Date.now());
  return result;
}

function handleLogout(req, res) {
  const token = parseCookies(req).session;
  if (token) {
    const next = structuredClone(data);
    next.sessions = next.sessions.filter((item) => item.token !== token);
    save(next);
  }
  res.setHeader("Set-Cookie", sessionCookieHeader("", 0));
  return { ok: true };
}

function handleChangePassword(req, body) {
  const actorName = requireActor(req);
  const account = findAccount(data, actorName);
  const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const next = typeof body.newPassword === "string" ? body.newPassword : "";
  if (!verifyPassword(current, account)) throw httpError(401, "Mot de passe actuel incorrect.");
  if (next.length < 8 || next.length > 200) throw httpError(400, "Le nouveau mot de passe doit contenir au moins 8 caractères.");
  const nextData = structuredClone(data);
  const nextAccount = findAccount(nextData, actorName);
  const { salt, hash } = hashPassword(next);
  nextAccount.salt = salt;
  nextAccount.hash = hash;
  save(nextData);
  return { ok: true };
}

function handlePost(route, body, actor, token) {
  const next = structuredClone(data);
  const { groupId } = findAccount(next, actor);

  if (route === "/api/fcm-register") {
    if (typeof body.token !== "string" || !/^[\w:-]{20,4096}$/.test(body.token)) throw new Error("Appareil invalide.");
    // Un appareil n'appartient qu'à sa dernière session ; les sessions disparues sont purgées.
    next.fcmTokens = (next.fcmTokens || []).filter((entry) => entry.token !== body.token &&
      next.sessions.some((session) => session.token === entry.session));
    next.fcmTokens.push({ token: body.token, session: token });
    save(next);
    return { ok: true };
  }
  if (route === "/api/preferences") {
    const settings = body.preferences;
    if (!settings || ["invitations", "joins", "pings", "browser"].some((item) => typeof settings[item] !== "boolean")) {
      throw new Error("Préférences de notification invalides.");
    }
    next.preferences[key(actor)] = {
      invitations: settings.invitations, joins: settings.joins, pings: settings.pings, browser: settings.browser,
    };
    save(next);
    return { ok: true };
  }
  if (route === "/api/ping") {
    const target = name(body.to);
    if (key(target) === key(actor)) throw new Error("Tu ne peux pas te faire signe à toi-même.");
    if (!findMember(next, groupId, target)) throw new Error(`« ${target} » n'a pas de compte Bouffonade.`);
    const cooldownKey = `${key(actor)}>${key(target)}`;
    const wait = pingCooldown(cooldownKey);
    if (wait > 0) throw new Error(`Attends encore ${Math.ceil(wait / 1000)} s avant de refaire signe à cette personne.`);
    recordPing(cooldownKey);
    notify(next, target, "pings", `${actor} te fait signe ! 👋`);
    save(next);
    return { ok: true };
  }
  if (route === "/api/push-subscribe") {
    if (!validSubscription(body.subscription)) throw new Error("Abonnement aux notifications invalide.");
    const { endpoint, keys } = body.subscription;
    const others = (next.pushSubscriptions || []).filter((item) => item.endpoint !== endpoint &&
      next.sessions.some((session) => session.token === item.token));
    const mine = others.filter((item) => item.token === token);
    next.pushSubscriptions = others.filter((item) => !mine.slice(0, -4).includes(item));
    next.pushSubscriptions.push({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, token });
    save(next);
    return { ok: true };
  }
  if (route === "/api/change-group") {
    const identifier = "group:" + key(actor);
    const wait = loginDelay(identifier);
    if (wait > 0) throw httpError(429, `Trop de tentatives. Réessayez dans ${Math.ceil(wait / 1000)} s.`);
    const code = text(body.groupCode, 20, "Code de groupe").replace(/[\s-]/g, "").toUpperCase();
    const group = next.groups.find((item) => item.code === code);
    if (!group) {
      recordLoginFailure(identifier); // freine la recherche de codes au hasard
      throw httpError(403, "Code de groupe inconnu.");
    }
    clearLoginFailures(identifier);
    if (group.id === groupId) throw httpError(409, "Tu es déjà dans ce groupe.");
    const mine = (person) => key(person) === key(actor);
    const open = next.events.filter((item) => item.groupId === groupId && status(item) !== "finished");
    const busy = open.find((item) => item.participants.some(mine));
    if (busy) {
      throw httpError(409, `Termine ou quitte d’abord « ${busy.title || "Bouffonade"} » (${busy.location}) avant de changer de groupe.`);
    }
    // Les invitations en attente de l'ancien groupe sont refusées ; l'historique y reste.
    for (const item of open) {
      for (const invitation of item.invitees) {
        if (mine(invitation.name) && invitation.status === "pending") invitation.status = "declined";
      }
    }
    findAccount(next, actor).groupId = group.id;
    save(next);
    return { ok: true };
  }
  if (route === "/api/read-notifications") {
    for (const item of next.notifications) {
      if (key(item.person) === key(actor)) item.read = true;
    }
    save(next);
    return { ok: true };
  }
  if (route === "/api/events") {
    const title = text(body.title, 100, "Titre");
    const location = text(body.location, 120, "Lieu", true);
    if (body.type !== undefined && !["cafe", "terrasse", "petanque", "papotage"].includes(body.type)) {
      throw new Error("Choisissez un type de bouffonade.");
    }
    const duration = minutes(body.duration);
    const start = body.start === "now" ? Date.now() : Date.parse(body.start);
    if (!Number.isFinite(start) || start < Date.now() - 60000) throw new Error("Choisissez un début actuel ou à venir.");
    if (!Array.isArray(body.invitees) || body.invitees.length > 30) throw new Error("Liste d'invités invalide.");
    const invitees = [];
    for (const raw of body.invitees) {
      const invitee = name(raw);
      if (!findMember(next, groupId, invitee)) throw new Error(`« ${invitee} » n'a pas de compte Bouffonade.`);
      if (key(invitee) !== key(actor) && !invitees.some((item) => key(item.name) === key(invitee))) {
        invitees.push({ name: invitee, status: "pending" });
      }
    }
    refuseOverlap(next.events, [actor, ...invitees.map((item) => item.name)], start, start + duration * 60000);
    const event = {
      id: crypto.randomUUID(), title, location, organizer: actor,
      start: new Date(start).toISOString(),
      end: new Date(start + duration * 60000).toISOString(),
      groupId, participants: [actor], invitees, type: body.type, participantStatuses: [],
      attendance: [{ name: actor, joined: new Date().toISOString(), left: null }],
    };
    next.events.push(event);
    for (const invitee of invitees) {
      notify(next, invitee.name, "invitations", `${actor} t’invite à une bouffonade : ${location}.`);
    }
    save(next);
    return { ok: true };
  }

  const event = next.events.find((item) => item.id === body.id && item.groupId === groupId);
  if (!event) throw new Error("Cette bouffonade est introuvable.");
  if (status(event) === "finished") throw new Error("Cette bouffonade est terminée.");
  const isOrganizer = key(actor) === key(event.organizer);
  const isParticipant = event.participants.some((item) => key(item) === key(actor));
  const invitation = event.invitees.find((item) => key(item.name) === key(actor));
  if (route === "/api/join") {
    if (!isParticipant) {
      refuseOverlap(next.events, [actor], Date.parse(event.start), Date.parse(event.end), event.id);
      for (const person of event.participants) {
        notify(next, person, "joins", `${actor} rejoint la bouffonade à ${event.location}.`);
      }
      event.participants.push(actor);
      event.attendance.push({ name: actor, joined: new Date().toISOString(), left: null });
    }
    if (invitation) invitation.status = "accepted";
  } else if (route === "/api/leave") {
    if (isOrganizer) throw new Error("L'organisateur doit terminer la bouffonade.");
    event.participants = event.participants.filter((item) => key(item) !== key(actor));
    if (event.participantStatuses) {
      event.participantStatuses = event.participantStatuses.filter((item) => key(item.name) !== key(actor));
    }
    const activeAttendance = event.attendance.find((item) => key(item.name) === key(actor) && item.left === null);
    if (activeAttendance) activeAttendance.left = new Date().toISOString();
    if (invitation) invitation.status = "declined";
  } else if (route === "/api/decline") {
    if (!invitation || invitation.status !== "pending") throw new Error("Invitation introuvable.");
    invitation.status = "declined";
  } else if (route === "/api/participant-status") {
    if (!isParticipant) throw new Error("Il faut participer pour choisir un statut.");
    if (!["", "depart", "five-minutes", "on-site"].includes(body.participantStatus)) {
      throw new Error("Statut invalide.");
    }
    event.participantStatuses = (event.participantStatuses || []).filter((item) => key(item.name) !== key(actor));
    if (body.participantStatus) {
      event.participantStatuses.push({ name: actor, status: body.participantStatus });
    }
  } else if (route === "/api/end") {
    if (!isOrganizer) throw new Error("Seul l'organisateur peut terminer la bouffonade.");
    event.end = new Date().toISOString();
  } else if (route === "/api/extend") {
    if (!isOrganizer) throw new Error("Seul l'organisateur peut prolonger la bouffonade.");
    const end = Date.parse(event.end) + minutes(body.minutes) * 60000;
    // Seul le temps ajouté est contrôlé.
    refuseOverlap(next.events, event.participants, Date.parse(event.end), end, event.id);
    event.end = new Date(end).toISOString();
  } else if (route === "/api/invite") {
    if (!isOrganizer) throw new Error("Seul l'organisateur peut inviter des collègues.");
    const invitee = name(body.invitee);
    if (!findMember(next, groupId, invitee)) throw new Error(`« ${invitee} » n'a pas de compte Bouffonade.`);
    if (key(invitee) === key(actor) || event.participants.some((item) => key(item) === key(invitee))) {
      throw new Error("Cette personne participe déjà.");
    }
    refuseOverlap(next.events, [invitee], Date.parse(event.start), Date.parse(event.end), event.id);
    const previous = event.invitees.find((item) => key(item.name) === key(invitee));
    if (previous?.status === "pending") throw new Error("Cette personne est déjà invitée.");
    if (previous) previous.status = "pending";
    else event.invitees.push({ name: invitee, status: "pending" });
    notify(next, invitee, "invitations", `${actor} t’invite à une bouffonade : ${event.location}.`);
  } else {
    throw new Error("Action inconnue.");
  }
  save(next);
  return { ok: true };
}

const PUBLIC_POST_ROUTES = new Set(["/api/login", "/api/register"]);

const server = http.createServer((req, res) => {
  const host = req.headers.host;
  const origin = req.headers.origin;
  if (!ALLOWED_HOSTS.includes(host) || (origin && !ALLOWED_ORIGINS.includes(origin))) {
    response(res, 403, { error: "Hôte non autorisé." });
    return;
  }
  const url = new URL(req.url, `http://${host}`);
  if (BASE_PATH !== "/" && url.pathname === BASE_PATH.slice(0, -1)) {
    res.writeHead(302, { Location: BASE_PATH + url.search });
    res.end();
    return;
  }
  try {
    data = load();
    clean();
    if (req.method === "GET" && url.pathname === BASE_PATH) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS });
      res.end(indexHtml);
    } else if (req.method === "GET" && url.pathname.endsWith("/.well-known/assetlinks.json") && fs.existsSync(ASSETLINKS_FILE)) {
      res.writeHead(200, { "Content-Type": "application/json", ...SECURITY_HEADERS });
      res.end(fs.readFileSync(ASSETLINKS_FILE));
    } else if (req.method === "GET" && files[url.pathname]) {
      const [filename, mime] = files[url.pathname];
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store", ...SECURITY_HEADERS });
      res.end(fs.readFileSync(path.join(__dirname, filename)));
    } else if (req.method === "GET" && url.pathname === BASE_PATH + "api/version") {
      response(res, 200, updates.latest());
    } else if (req.method === "GET" && url.pathname.startsWith(BASE_PATH + "download/")) {
      if (!updates.send(res, url.pathname.slice((BASE_PATH + "download/").length), SECURITY_HEADERS)) {
        response(res, 404, { error: "Fichier indisponible." });
      }
    } else if (req.method === "GET" && url.pathname === BASE_PATH + "api/state") {
      const actor = requireActor(req);
      const session = currentSession(req);
      const account = findAccount(data, actor);
      const group = data.groups.find((item) => item.id === account.groupId);
      const members = groupMembers(data, group.id).map((item) => item.name);
      const events = data.events.filter((event) => event.groupId === group.id);
      response(res, 200, {
        group: { name: group.name, code: group.code },
        pushKey: push.publicKey,
        name: actor,
        csrf: session.csrf,
        people: members,
        events: events.map((event) => ({ ...event, status: status(event) })),
        ranking: ranking(events),
        statistics: statistics(events),
        notifications: data.notifications.filter((item) => key(item.person) === key(actor)).reverse(),
        preferences: preferences(data, actor),
        onlineUsers: members.filter((personName) => isOnline(personName)),
      });
    } else if (req.method === "POST" && url.pathname.startsWith(BASE_PATH + "api/")) {
      if (!req.headers["content-type"]?.startsWith("application/json")) {
        response(res, 415, { error: "Format de requête invalide." });
        return;
      }
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 65536) req.destroy();
      });
      const route = "/api/" + url.pathname.slice((BASE_PATH + "api/").length);
      req.on("end", () => {
        try {
          const body = JSON.parse(raw);
          let result;
          if (route === "/api/login") {
            result = handleLogin(body, res);
          } else if (route === "/api/register") {
            result = handleRegister(body, res);
          } else if (route === "/api/logout") {
            const session = currentSession(req);
            if (session && req.headers["x-csrf-token"] !== session.csrf) throw httpError(403, "Requête non valide, rechargez la page.");
            result = handleLogout(req, res);
          } else if (route === "/api/change-password") {
            const session = currentSession(req);
            if (!session) throw httpError(401, "Connexion requise.");
            if (req.headers["x-csrf-token"] !== session.csrf) throw httpError(403, "Requête non valide, rechargez la page.");
            result = handleChangePassword(req, body);
          } else {
            const session = currentSession(req);
            if (!session) throw httpError(401, "Connexion requise.");
            if (req.headers["x-csrf-token"] !== session.csrf) throw httpError(403, "Requête non valide, rechargez la page.");
            const account = findAccount(data, session.name);
            if (!account) throw httpError(401, "Ce compte n'existe plus.");
            touchPresence(account.name);
            const before = new Set(data.notifications.map((item) => item.id));
            result = handlePost(route, body, account.name, session.token);
            pushNewNotifications(before);
            sendNativeNotifications(before);
          }
          response(res, 200, result);
        } catch (error) {
          if (!PUBLIC_POST_ROUTES.has(route)) console.error(error);
          response(res, error.statusCode || 400, { error: error.message || "Impossible d'effectuer cette action." });
        }
      });
    } else {
      response(res, 404, { error: "Page introuvable." });
    }
  } catch (error) {
    if (error.statusCode) {
      response(res, error.statusCode, { error: error.message });
    } else {
      console.error(error);
      response(res, 500, { error: "Erreur du serveur. Consultez la console." });
    }
  }
});

// Filet basique contre une rafale de connexions : au-delà, Node refuse les nouvelles connexions
// plutôt que de laisser le processus (et sa mémoire) grossir sans limite.
server.maxConnections = Number(process.env.MAX_CONNECTIONS || 200);

const HOST = process.env.HOST || "127.0.0.1";
server.listen(PORT, HOST, () => {
  console.log(`DOCA Bouffonade : interne http://${HOST}:${PORT}${BASE_PATH}, public attendu sur ${PUBLIC_PATH} (hôtes autorisés : ${ALLOWED_HOSTS.join(", ")})`);
  if (HOST !== "127.0.0.1") {
    console.log("Écoute non restreinte à la boucle locale : l'isolation réseau doit être assurée en amont (mapping de port Docker, pare-feu).");
  }
});
