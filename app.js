const $ = (selector) => document.querySelector(selector);
const key = (value) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);
const same = (a, b) => key(a) === key(b);
const types = {
  cafe: ["☕", "Café"], terrasse: ["🌿", "Terrasse"],
  petanque: ["🎯", "Pétanque"], papotage: ["💬", "Papotage"],
};
const participantStatuses = {
  "": "Non précisé", depart: "Je pars maintenant",
  "five-minutes": "J’arrive dans 5 min", "on-site": "Je suis déjà sur place",
};
let profile = "";
let csrfToken = "";
let state = null;
let page = "home";
let authMode = "login";
// « Quoi de neuf » : changer NEWS_ID à chaque évolution pour le réafficher une fois.
const NEWS_ID = "2026-12-04-b";
const NEWS = [
  "Tu peux changer de groupe depuis la page « Mon groupe », avec le code du nouveau.",
  "Plus de doublons : on ne peut pas être dans deux bouffonades en même temps. La raison est indiquée.",
  "La page « Mon groupe » explique le groupe et permet d’inviter un collègue.",
  "La connexion et la création de compte sont séparées.",
  "Notifications : chaque appareil affiche son état et peut être activé.",
];
let noticeTimer;

function showError(message) {
  $("#message").textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $("#message").textContent = ""; }, 8000);
}

async function request(url, body) {
  const options = body === undefined ? { credentials: "same-origin" } : {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(url === "api/login" ? {} : { "X-CSRF-Token": csrfToken }) },
    body: JSON.stringify(body),
  };
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || `Erreur HTTP ${response.status}`);
    error.statusCode = response.status;
    throw error;
  }
  return result;
}

let retryTimer;

async function refresh() {
  try {
    clearTimeout(retryTimer);
    state = await request("api/state");
    profile = state.name;
    csrfToken = state.csrf;
    $("#login").hidden = true;
    $("#application").hidden = false;
    await checkDevice();
    if (!pushActive) await subscribePush();
    deliverNotifications();
    render();
    if (localStorage.getItem("bouffonade-news") !== NEWS_ID) showNews();
  } catch (error) {
    // Seul un refus du serveur (401) déconnecte. Une coupure (réveil du téléphone, serveur qui
    // redémarre) ne doit pas afficher la connexion : on garde l'écran et on réessaie.
    if (error.statusCode !== 401) {
      showError(`Impossible de charger les données : ${error.message}`);
      clearTimeout(retryTimer);
      retryTimer = setTimeout(refresh, 3000);
      return;
    }
    profile = "";
    state = null;
    pushActive = false;
    $("#login").hidden = false;
    $("#application").hidden = true;
  }
}

let pushActive = false;

// Présent uniquement dans l'appli Android (Capacitor).
const nativePush = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins.PushNotifications : null;
let nativeListening = false;

// État des notifications sur CET appareil (la préférence « browser », elle, suit le compte) :
// granted, prompt, denied, install (iPhone : site pas ouvert depuis l'écran d'accueil) ou unsupported.
let deviceStatus = "prompt";
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

async function checkDevice() {
  if (nativePush) {
    const { receive } = await nativePush.checkPermissions().catch(() => ({ receive: "prompt" }));
    deviceStatus = receive === "granted" || receive === "denied" ? receive : "prompt";
  } else if (!("Notification" in window)) {
    deviceStatus = isIos && !navigator.standalone ? "install" : "unsupported";
  } else {
    deviceStatus = Notification.permission === "default" ? "prompt" : Notification.permission;
  }
}

// Doit être appelée directement depuis un clic : iOS refuse sinon d'afficher la demande.
async function askDevicePermission() {
  if (!nativePush && !("Notification" in window)) {
    await checkDevice();
    showError(deviceStatus === "install"
      ? "Sur iPhone, ajoute d’abord Bouffonade à l’écran d’accueil, puis ouvre-la depuis l’icône."
      : "Cet appareil ne prend pas en charge les notifications.");
    return false;
  }
  try {
    const permission = nativePush ? (await nativePush.requestPermissions()).receive
      : await Notification.requestPermission();
    await checkDevice();
    if (permission === "granted") return true;
    showError("Les notifications n’ont pas été autorisées sur cet appareil.");
  } catch (error) {
    showError(`Impossible de demander l’autorisation : ${error.message}`);
  }
  return false;
}

function deviceNotice() {
  if (deviceStatus === "granted") return '<p class="hint">✓ Notifications actives sur cet appareil.</p>';
  if (deviceStatus === "prompt") {
    return '<button type="button" class="secondary" data-enable-device>🔔 Activer les notifications sur cet appareil</button>';
  }
  if (deviceStatus === "denied") {
    return `<p class="hint">Les notifications sont bloquées sur cet appareil. ${isIos
      ? "Réactive-les dans Réglages → Notifications → Bouffonade."
      : "Réactive-les dans les réglages du navigateur pour ce site, puis recharge la page."}</p>`;
  }
  if (deviceStatus === "install") {
    return "<p class=\"hint\">Sur iPhone, les notifications ne marchent que dans l’appli : dans Safari, touche Partager → « Sur l’écran d’accueil », puis ouvre Bouffonade depuis l’icône.</p>";
  }
  return '<p class="hint">Cet appareil ne prend pas en charge les notifications.</p>';
}

async function registerNative() {
  if (!state.preferences.browser || (await nativePush.checkPermissions()).receive !== "granted") return;
  if (!nativeListening) {
    nativeListening = true;
    await nativePush.addListener("registration", async ({ value }) => {
      try {
        await request("api/fcm-register", { token: value });
      } catch (error) {
        pushActive = false;
        showError(`Notifications non enregistrées : ${error.message}`);
      }
    });
    await nativePush.addListener("registrationError", () => {
      pushActive = false;
      showError("Impossible d’activer les notifications sur cet appareil.");
    });
  }
  pushActive = true;
  await nativePush.register();
}

// Abonne cet appareil au Web Push (sans effet là où il n'existe pas, par exemple dans l'EXE).
async function subscribePush() {
  if (nativePush) {
    await registerNative().catch((error) => console.warn("Notifications natives :", error.message));
    return;
  }
  if (!state.preferences.browser || !("serviceWorker" in navigator) || !("PushManager" in window) ||
      !("Notification" in window) || Notification.permission !== "granted") return;
  try {
    await navigator.serviceWorker.register("sw.js");
    const registration = await navigator.serviceWorker.ready;
    const base64 = state.pushKey.replace(/-/g, "+").replace(/_/g, "/");
    const applicationServerKey = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const subscription = await registration.pushManager.getSubscription() ||
      await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    await request("api/push-subscribe", { subscription: subscription.toJSON() });
    pushActive = true;
  } catch (error) {
    console.warn("Web Push indisponible :", error.message);
  }
}

function deliverNotifications() {
  if (nativePush || pushActive) return;
  if (!state.preferences.browser || !("Notification" in window) || Notification.permission !== "granted") return;
  const storageKey = `bouffonade-notified:${key(profile)}`;
  const delivered = (localStorage.getItem(storageKey) || "").split(",").filter(Boolean);
  for (const notification of state.notifications) {
    if (notification.read || !state.preferences[notification.type] || delivered.includes(notification.id)) continue;
    try {
      new Notification("DOCA Bouffonade", { body: notification.message, tag: notification.id });
      delivered.push(notification.id);
      localStorage.setItem(storageKey, delivered.slice(-500).join(","));
    } catch (error) {
      showError(`Notification du navigateur impossible : ${error.message}`);
      break;
    }
  }
}

function dateTime(iso) {
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}

function formatDuration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min` : `${minutes} min`;
}

// Même règle que le serveur (qui tranche) : sert à prévenir avant de valider.
function overlap(person, start, end, ignoredId) {
  return state.events.find((item) => item.id !== ignoredId && Date.parse(item.end) > Date.now() &&
    Date.parse(item.start) < end && start < Date.parse(item.end) &&
    item.participants.some((participant) => same(participant, person)));
}

function overlapReason(subject, other) {
  return `${subject} déjà à « ${other.title || "Bouffonade"} » (${other.location}, ` +
    `${dateTime(other.start)} → ${dateTime(other.end)})`;
}

function checkCreateConflicts() {
  if (!state) return;
  const start = $("#start-mode").value === "now" ? Date.now() : Date.parse($("#start").value);
  const end = start + Number($("#duration").value) * 60000;
  const reasons = [profile, ...selectedInvitees].map((person) => {
    const other = overlap(person, start, end);
    return other && overlapReason(same(person, profile) ? "Tu participes" : `${person} participe`, other);
  }).filter(Boolean);
  $("#create-warning").textContent = reasons.length ? `Impossible : ${reasons.join(" ; ")}.` : "";
  $("#create-form button[type=submit]").disabled = reasons.length > 0;
}

function card(event) {
  const organizer = same(event.organizer, profile);
  const participant = event.participants.some((person) => same(person, profile));
  const invitation = event.invitees.find((item) => same(item.name, profile));
  const label = { active: "En cours", planned: "À venir", finished: "Terminée" }[event.status];
  const type = types[event.type] || ["💬", "Type non précisé"];
  const action = (actionName, text, extra = "", minutes = "") => `<button type="button" class="secondary ${extra}" data-action="${actionName}" data-id="${escapeHtml(event.id)}" ${minutes ? `data-minutes="${minutes}"` : ""}>${text}</button>`;
  let buttons = "";
  let blocked = "";
  if (event.status !== "finished") {
    if (organizer) {
      buttons = action("invite", "Inviter") + [5, 10, 15].map((value) => action("extend", `+ ${value} min`, "", value)).join("") + action("end", "Terminer", "danger");
    } else if (participant) {
      buttons = action("leave", "Quitter");
    } else {
      const other = overlap(profile, Date.parse(event.start), Date.parse(event.end), event.id);
      if (other) blocked = `<p class="conflict">Tu ne peux pas rejoindre : ${escapeHtml(overlapReason("tu participes", other))}.</p>`;
      buttons = other ? '<button type="button" class="secondary" disabled>Rejoindre</button>' : action("join", "Rejoindre");
      if (invitation?.status === "pending") buttons += action("decline", "Décliner");
    }
  }
  const statuses = event.participantStatuses || [];
  const currentStatus = statuses.find((item) => same(item.name, profile))?.status || "";
  const people = event.participants.map((person) => {
    const status = statuses.find((item) => same(item.name, person))?.status;
    return `${escapeHtml(person)}${status ? ` — ${escapeHtml(participantStatuses[status])}` : ""}`;
  }).join("<br>");
  const statusControl = participant && event.status !== "finished" ? `<label class="status-control">Mon statut
    <select data-participant-status="${escapeHtml(event.id)}">${Object.entries(participantStatuses).map(([value, text]) =>
      `<option value="${value}"${value === currentStatus ? " selected" : ""}>${escapeHtml(text)}</option>`).join("")}</select></label>` : "";
  const playful = event.status === "planned" ? `<p class="playful">Une bouffonade se prépare à ${escapeHtml(event.location)} !</p>` : "";
  return `<article class="card">
    <div class="card-top"><div class="card-title"><span class="place-icon" aria-hidden="true">${type[0]}</span>
      <div><h3>${escapeHtml(event.title || "Bouffonade")}</h3><p class="place">${escapeHtml(type[1])} · ${escapeHtml(event.location)}</p></div></div>
      <span class="pill ${event.status}">${label}</span></div>
    ${playful}
    <div class="details"><span>◷ ${escapeHtml(dateTime(event.start))} → ${escapeHtml(dateTime(event.end))}</span>
      <span>Organisée par ${escapeHtml(event.organizer)}</span></div>
    <div class="card-bottom"><span class="people participant-list">Participants :<br>${people}</span>
      <div class="actions">${buttons}</div></div>
    ${blocked}${statusControl}
    </article>`;
}

function section(title, events, empty) {
  return `<div class="section-heading"><h2>${title}</h2><span class="count">${events.length} bouffonade${events.length === 1 ? "" : "s"}</span></div>
    ${events.length ? `<div class="cards">${events.map(card).join("")}</div>` : `<div class="empty">${empty}</div>`}`;
}

function render() {
  $("#profile-name").textContent = profile;
  $("#profile-top").textContent = profile;
  $("#group-title").textContent = `Groupe ${state.group.name}`;
  $("#more-profile-name").textContent = `Connecté·e en tant que ${profile}`;
  const pending = state.events.filter((event) => event.status !== "finished" &&
    event.invitees.some((item) => same(item.name, profile) && item.status === "pending"));
  $("#invite-count").textContent = pending.length ? `(${pending.length})` : "";
  $("#mobile-invite-count").textContent = pending.length ? `(${pending.length})` : "";
  const unread = state.notifications.filter((item) => !item.read).length;
  $("#notification-count").textContent = unread ? `(${unread})` : "";
  $("#mobile-notification-count").textContent = unread ? `(${unread})` : "";
  const onlineOthers = state.onlineUsers.filter((person) => !same(person, profile));
  $("#online-count").textContent = onlineOthers.length ? `(${onlineOthers.length})` : "";
  $("#mobile-online-count").textContent = onlineOthers.length ? `(${onlineOthers.length})` : "";
  document.querySelectorAll("[data-page]").forEach((button) => button.classList.toggle("active", button.dataset.page === page));
  $("#filters").hidden = page !== "home";
  $("#weekly-summary").hidden = page !== "home";
  if (page === "invitations") {
    $("#page-title").textContent = "Mes invitations ✉";
    $("#page-description").textContent = "Les collègues qui t’attendent pour une pause.";
    $("#content").innerHTML = section("Invitations en attente", pending, "Aucune invitation en attente pour le moment.");
  } else if (page === "history") {
    $("#page-title").textContent = "Historique ◷";
    $("#page-description").textContent = "Les bouffonades terminées sont conservées pendant 30 jours.";
    const finished = state.events.filter((event) => event.status === "finished").sort((a, b) => b.end.localeCompare(a.end));
    $("#content").innerHTML = section("Bouffonades terminées", finished, "Aucune bouffonade terminée pour le moment.");
  } else if (page === "ranking") {
    $("#page-title").textContent = "Top 10 des bouffonneurs 🏆";
    $("#page-description").textContent = "Le temps déclaré depuis lundi, actualisé pendant les bouffonades.";
    $("#content").innerHTML = state.ranking.length
      ? `<div class="winner">🏆 Roi ou reine de la bouffonade cette semaine : <strong>${escapeHtml(state.ranking[0].name)}</strong> !</div>
        <ol class="ranking">${state.ranking.map((person, index) => `<li class="ranking-item">
          <span class="rank-number">${index + 1}</span><strong>${escapeHtml(person.name)}</strong>
          <span class="rank-duration">${escapeHtml(formatDuration(person.milliseconds))}</span></li>`).join("")}</ol>`
      : '<div class="empty">Le classement apparaîtra dès que des bouffonades auront commencé.</div>';
  } else if (page === "colleagues") {
    $("#page-title").textContent = "Mon groupe 👥";
    $("#page-description").textContent = "Fais-leur signe ou ajoute-les directement à une bouffonade en cours.";
    const others = state.people.filter((person) => !same(person, profile));
    const online = others.filter((person) => state.onlineUsers.some((item) => same(item, person)));
    const offline = others.filter((person) => !state.onlineUsers.some((item) => same(item, person)));
    const colleagueCard = (personName, isOnline) => `<article class="card">
      <div class="card-top"><div class="card-title"><span class="place-icon" aria-hidden="true">${isOnline ? "🟢" : "⚪"}</span>
        <div><h3>${escapeHtml(personName)}</h3><p class="place">${isOnline ? "En ligne" : "Hors ligne"}</p></div></div></div>
      <div class="card-bottom"><span></span><div class="actions">
        <button type="button" class="secondary" data-action="ping" data-target="${escapeHtml(personName)}">👋 Faire signe</button>
        <button type="button" class="secondary" data-action="add-to-bouffonade" data-target="${escapeHtml(personName)}">+ Ajouter à une bouffonade</button>
      </div></div></article>`;
    $("#content").innerHTML = `
      <section class="card settings"><h2>${escapeHtml(state.group.name)} · ${state.people.length} membre${state.people.length > 1 ? "s" : ""}</h2>
        <p class="hint">Ton groupe est un espace privé : seuls ses membres voient ses bouffonades, son classement, et peuvent s’inviter.</p>
        <p>Code du groupe : <strong class="group-code">${escapeHtml(state.group.code)}</strong></p>
        <div class="actions"><button type="button" class="secondary" data-copy="code">Copier le code</button>
          <button type="button" class="secondary" data-copy="invite">Copier un message d’invitation</button>
          <button type="button" class="secondary" data-change-group>Changer de groupe</button></div></section>
      <div class="section-heading"><h2>En ligne</h2><span class="count">${online.length}</span></div>
      ${online.length ? `<div class="cards">${online.map((person) => colleagueCard(person, true)).join("")}</div>` : '<div class="empty">Personne d’autre n’est en ligne pour le moment.</div>'}
      <div class="section-heading"><h2>Hors ligne</h2><span class="count">${offline.length}</span></div>
      ${offline.length ? `<div class="cards">${offline.map((person) => colleagueCard(person, false)).join("")}</div>` : '<div class="empty">Tout le monde est en ligne !</div>'}`;
  } else if (page === "notifications") {
    $("#page-title").textContent = "Mes notifications ♧";
    $("#page-description").textContent = "Choisis ce qui mérite de te déranger pendant une pause.";
    const settings = state.preferences;
    const check = (id, label, value) => `<label class="check"><input type="checkbox" data-preference="${id}"${value ? " checked" : ""}>${label}</label>`;
    const notifications = state.notifications.map((item) => `<article class="card alert-item${item.read ? "" : " unread"}">
      <span>${escapeHtml(item.message)}</span><span class="count">${escapeHtml(dateTime(item.createdAt))}${item.read ? "" : " · Non lue"}</span></article>`).join("");
    $("#content").innerHTML = `<section class="card settings"><h2>Mes préférences</h2>
      ${check("invitations", "Invitations reçues", settings.invitations)}
      ${check("joins", "Collègues qui rejoignent une bouffonade à laquelle je participe", settings.joins)}
      ${check("pings", "Collègues qui me font signe", settings.pings)}
      ${check("browser", "Notifier aussi mes appareils", settings.browser)}
      ${settings.browser ? deviceNotice() : ""}
      <p class="hint">Les alertes nécessitent ton autorisation. Sur Android, iPhone et dans un navigateur, elles arrivent même application fermée ; sur Windows, laisse l’application près de l’horloge.</p>
      </section>
      <section class="card settings"><h2>Mon mot de passe</h2>
      <form id="password-form">
        <label for="current-password">Mot de passe actuel</label>
        <input id="current-password" type="password" autocomplete="current-password" required minlength="8" maxlength="200">
        <label for="new-password">Nouveau mot de passe</label>
        <input id="new-password" type="password" autocomplete="new-password" required minlength="8" maxlength="200">
        <button class="primary" type="submit">Changer le mot de passe</button>
      </form>
      </section>
      <div class="section-heading"><h2>Notifications reçues</h2>
      ${unread ? '<button type="button" class="secondary" data-read-notifications>Tout marquer comme lu</button>' : ""}</div>
      ${notifications ? `<div class="cards">${notifications}</div>` : '<div class="empty">Aucune notification pour le moment.</div>'}`;
    $("#password-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const currentPassword = $("#current-password").value;
      const newPassword = $("#new-password").value;
      try {
        await request("api/change-password", { currentPassword, newPassword });
        $("#password-form").reset();
        showError("Mot de passe changé.");
      } catch (error) { showError(error.message); }
    });
  } else {
    $("#page-title").textContent = `Bonjour ${profile.split(" ")[0]} ! 👋`;
    $("#page-description").textContent = "Une pause, une rencontre, et c’est parti pour la bouffonade.";
    const favorites = state.statistics.favoriteLocations;
    $("#weekly-summary").innerHTML = `<div class="weekly-summary">
      <div class="weekly-tile"><span class="count">Bouffonades commencées cette semaine</span><strong>${state.statistics.count}</strong></div>
      <div class="weekly-tile"><span class="count">Lieu${favorites.length > 1 ? "x" : ""} préféré${favorites.length > 1 ? "s" : ""}</span><strong>${favorites.length ? favorites.map(escapeHtml).join(" · ") : "À découvrir !"}</strong></div></div>`;
    const building = $("#filter-building").value;
    const location = key($("#filter-location").value);
    const person = key($("#filter-person").value);
    const filterStatus = $("#filter-status").value;
    const filtered = state.events.filter((event) => {
      const eventLocation = key(event.location);
      const buildingMatch = !building || (building === "Autre"
        ? !eventLocation.startsWith("iéna") && !eventLocation.startsWith("wagram")
        : eventLocation.startsWith(key(building)));
      return event.status !== "finished" && buildingMatch && eventLocation.includes(location) &&
        (!filterStatus || event.status === filterStatus) &&
        event.participants.some((participant) => key(participant).includes(person));
    }).sort((a, b) => a.start.localeCompare(b.start));
    const active = filtered.filter((event) => event.status === "active");
    const planned = filtered.filter((event) => event.status === "planned");
    const unreadList = state.notifications.filter((item) => !item.read);
    const banner = unreadList.length ? `<div class="cards notice-banner">${unreadList.slice(0, 5).map((item) => `
      <article class="card alert-item unread"><span>${escapeHtml(item.message)}</span>
        <div class="actions">
          ${item.type === "invitations" ? '<button type="button" class="secondary" data-action="goto-invitations">Voir mes invitations</button>' : ""}
          <button type="button" class="secondary" data-read-notifications>Marquer comme lu</button>
        </div></article>`).join("")}</div>` : "";
    $("#content").innerHTML = banner +
      section("En cours", active, "Personne ne bouffonne ici pour le moment.") +
      section("À venir", planned, "Aucune bouffonade prévue avec ces filtres.");
  }
}

function setAuthMode(mode) {
  authMode = mode;
  const register = mode === "register";
  document.querySelectorAll("[data-auth]").forEach((button) => {
    button.classList.toggle("active", button.dataset.auth === mode);
    button.setAttribute("aria-pressed", String(button.dataset.auth === mode));
  });
  $("#register-fields").hidden = !register;
  $("#password-hint").hidden = !register;
  $("#password").autocomplete = register ? "new-password" : "current-password";
  $("#auth-submit").textContent = register ? "Créer mon compte" : "Se connecter";
}
document.querySelectorAll("[data-auth]").forEach((button) => button.addEventListener("click", () => setAuthMode(button.dataset.auth)));

const joining = () => $('input[name="group-mode"]:checked').value === "join";
document.querySelectorAll('input[name="group-mode"]').forEach((input) => input.addEventListener("change", () => {
  $("#join-field").hidden = !joining();
  $("#create-field").hidden = joining();
}));

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const account = { name: $("#full-name").value, password: $("#password").value };
  if (authMode === "register") {
    if (!account.name.trim().includes(" ")) return showError("Indique ton prénom et ton nom.");
    const groupCode = joining() ? $("#group-code").value.trim() : "";
    const groupName = joining() ? "" : $("#group-name").value.trim();
    if (!groupCode && !groupName) return showError(joining() ? "Saisis le code du groupe." : "Donne un nom à ton groupe.");
    Object.assign(account, { groupCode, groupName });
  }
  try {
    await request(authMode === "register" ? "api/register" : "api/login", account);
    $("#password").value = "";
    setAuthMode("login");
    await refresh();
  } catch (error) { showError(error.message); }
});

$("#content").addEventListener("click", (event) => {
  if (!event.target.closest("[data-change-group]")) return;
  $("#group-form").reset();
  $("#group-warning").textContent = "";
  $("#group-dialog").showModal();
});

$("#group-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await request("api/change-group", { groupCode: $("#new-group-code").value });
    $("#group-dialog").close();
    await refresh();
    showError(`Tu as rejoint le groupe ${state.group.name}.`);
  } catch (error) { $("#group-warning").textContent = error.message; }
});

function showNews() {
  $("#news-list").innerHTML = NEWS.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  localStorage.setItem("bouffonade-news", NEWS_ID);
  if (!$("#news-dialog").open) $("#news-dialog").showModal();
}
document.querySelectorAll("[data-news]").forEach((button) => button.addEventListener("click", () => {
  $("#more-menu").close();
  showNews();
}));

$("#content").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-copy]");
  if (!button) return;
  const text = button.dataset.copy === "code" ? state.group.code :
    `Rejoins-moi sur DOCA Bouffonade : ${document.baseURI}\nChoisis « Créer un compte » puis « Rejoindre mes collègues », avec le code ${state.group.code}.`;
  try {
    await navigator.clipboard.writeText(text);
    showError("Copié.");
  } catch {
    showError("Copie impossible : recopie le code à la main.");
  }
});

async function logout() {
  try {
    await request("api/logout", {});
  } catch (error) { /* la session côté client est de toute façon réinitialisée. */ }
  pushActive = false;
  profile = "";
  state = null;
  $("#full-name").value = "";
  $("#password").value = "";
  await refresh();
}
$("#change-profile").addEventListener("click", logout);
document.querySelectorAll("[data-page]").forEach((button) => button.addEventListener("click", () => {
  page = button.dataset.page;
  render();
}));
$("#mobile-more").addEventListener("click", () => $("#more-menu").showModal());
document.querySelectorAll("#more-menu [data-page]").forEach((button) => button.addEventListener("click", () => $("#more-menu").close()));
$("#mobile-logout").addEventListener("click", async () => {
  $("#more-menu").close();
  await logout();
});
document.querySelectorAll("#filters input, #filters select").forEach((input) => input.addEventListener("input", render));
$("#open-create").addEventListener("click", () => $("#create-dialog").showModal());
document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => $(`#${button.dataset.close}`).close()));

const locationInput = $("#location");
const locationPicker = $(".location-picker");
const locationOptions = $("#location-options");
const locationToggle = $("#location-toggle");
const locationChoices = [...locationOptions.querySelectorAll("[data-location]")];
let activeLocation = -1;

function showLocations(open) {
  locationOptions.hidden = !open;
  locationInput.setAttribute("aria-expanded", String(open));
  locationToggle.setAttribute("aria-expanded", String(open));
  if (!open) {
    activeLocation = -1;
    locationInput.removeAttribute("aria-activedescendant");
    locationChoices.forEach((choice) => choice.removeAttribute("aria-selected"));
  }
}

function filterLocations() {
  const search = key(locationInput.value).normalize("NFD").replace(/[̀-ͯ]/g, "");
  for (const choice of locationChoices) {
    const value = key(choice.dataset.location).normalize("NFD").replace(/[̀-ͯ]/g, "");
    choice.hidden = !value.includes(search);
    choice.removeAttribute("aria-selected");
  }
  activeLocation = -1;
  locationInput.removeAttribute("aria-activedescendant");
  $(".location-empty").hidden = locationChoices.some((choice) => !choice.hidden);
}

function chooseLocation(choice) {
  locationInput.value = choice.dataset.location;
  showLocations(false);
  locationInput.focus();
}

locationInput.addEventListener("focus", () => {
  filterLocations();
  showLocations(true);
});
locationInput.addEventListener("input", () => {
  filterLocations();
  showLocations(true);
});
locationInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !locationOptions.hidden) {
    event.preventDefault();
    event.stopPropagation();
    showLocations(false);
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (locationOptions.hidden) {
      filterLocations();
      showLocations(true);
    }
    const visible = locationChoices.filter((choice) => !choice.hidden);
    if (!visible.length) return;
    activeLocation = event.key === "ArrowDown"
      ? (activeLocation + 1) % visible.length
      : (activeLocation <= 0 ? visible.length - 1 : activeLocation - 1);
    locationChoices.forEach((choice) => choice.removeAttribute("aria-selected"));
    visible[activeLocation].setAttribute("aria-selected", "true");
    locationInput.setAttribute("aria-activedescendant", visible[activeLocation].id);
    visible[activeLocation].scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && !locationOptions.hidden && activeLocation >= 0) {
    event.preventDefault();
    chooseLocation(locationChoices.filter((choice) => !choice.hidden)[activeLocation]);
  }
});
locationToggle.addEventListener("click", () => {
  const open = locationOptions.hidden;
  locationInput.focus();
  if (open) filterLocations();
  showLocations(open);
});
locationOptions.addEventListener("mousedown", (event) => event.preventDefault());
locationOptions.addEventListener("click", (event) => {
  const choice = event.target.closest("[data-location]");
  if (choice) chooseLocation(choice);
});
document.addEventListener("click", (event) => {
  if (!locationPicker.contains(event.target)) showLocations(false);
});
locationPicker.addEventListener("focusout", (event) => {
  if (!locationPicker.contains(event.relatedTarget)) showLocations(false);
});
$("#create-dialog").addEventListener("close", () => showLocations(false));

let selectedInvitees = [];
const inviteeInput = $("#invitees");
const inviteePicker = $("#invitee-picker");
const inviteeOptions = $("#invitee-options");
const inviteeChips = $("#invitee-chips");

function renderInviteeChips() {
  inviteeChips.innerHTML = selectedInvitees.map((personName) => `<span class="chip">${escapeHtml(personName)}
    <button type="button" data-remove-invitee="${escapeHtml(personName)}" aria-label="Retirer ${escapeHtml(personName)}">×</button></span>`).join("");
}

function showInviteeOptions(open) {
  inviteeOptions.hidden = !open;
  inviteeInput.setAttribute("aria-expanded", String(open));
}

function unaccent(value) {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function filterInvitees() {
  const search = unaccent(key(inviteeInput.value));
  const candidates = state.people.filter((personName) =>
    !same(personName, profile) &&
    !selectedInvitees.some((chosen) => same(chosen, personName)) &&
    unaccent(key(personName)).includes(search));
  if (!candidates.length) {
    inviteeOptions.innerHTML = '<div class="location-empty">Aucun collègue trouvé.</div>';
    return;
  }
  inviteeOptions.innerHTML = candidates.map((personName) => `<button type="button" role="option" data-invitee="${escapeHtml(personName)}">
    <span class="location-marker" aria-hidden="true">👤</span><strong>${escapeHtml(personName)}</strong></button>`).join("");
}

function chooseInvitee(personName) {
  selectedInvitees.push(personName);
  renderInviteeChips();
  checkCreateConflicts();
  inviteeInput.value = "";
  showInviteeOptions(false);
  inviteeInput.focus();
}

inviteeInput.addEventListener("focus", () => {
  filterInvitees();
  showInviteeOptions(true);
});
inviteeInput.addEventListener("input", () => {
  filterInvitees();
  showInviteeOptions(true);
});
inviteeInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    showInviteeOptions(false);
  } else if (event.key === "Enter") {
    event.preventDefault();
    const first = inviteeOptions.querySelector("[data-invitee]");
    if (first) chooseInvitee(first.dataset.invitee);
  }
});
inviteeOptions.addEventListener("mousedown", (event) => event.preventDefault());
inviteeOptions.addEventListener("click", (event) => {
  const choice = event.target.closest("[data-invitee]");
  if (choice) chooseInvitee(choice.dataset.invitee);
});
inviteeChips.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-invitee]");
  if (!button) return;
  selectedInvitees = selectedInvitees.filter((personName) => personName !== button.dataset.removeInvitee);
  renderInviteeChips();
  checkCreateConflicts();
});
document.addEventListener("click", (event) => {
  if (!inviteePicker.contains(event.target)) showInviteeOptions(false);
});
inviteePicker.addEventListener("focusout", (event) => {
  if (!inviteePicker.contains(event.relatedTarget)) showInviteeOptions(false);
});
$("#create-dialog").addEventListener("close", () => {
  selectedInvitees = [];
  renderInviteeChips();
  showInviteeOptions(false);
});

$("#start-mode").addEventListener("change", () => {
  const later = $("#start-mode").value === "later";
  $("#start-wrapper").hidden = !later;
  $("#start").required = later;
});

$("#create-form").addEventListener("input", checkCreateConflicts);
$("#create-form").addEventListener("change", checkCreateConflicts);
$("#open-create").addEventListener("click", checkCreateConflicts);

$("#create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const start = $("#start-mode").value === "now" ? "now" : new Date($("#start").value).toISOString();
    await request("api/events", {
      title: $("#title").value, type: $("#type").value, location: $("#location").value,
      duration: Number($("#duration").value), start,
      invitees: selectedInvitees,
    });
    $("#create-dialog").close();
    $("#create-form").reset();
    selectedInvitees = [];
    renderInviteeChips();
    $("#start-wrapper").hidden = true;
    $("#start").required = false;
    page = "home";
    await refresh();
  } catch (error) {
    // La fenêtre masque le message général : la raison s'affiche dans le formulaire.
    $("#create-warning").textContent = error.message;
  }
});

// prompt() n'existe pas dans l'appli Windows (Electron) : on choisit dans une fenêtre de la page.
function choose(title, items, label) {
  const dialog = $("#choose-dialog");
  $("#choose-title").textContent = title;
  $("#choose-list").innerHTML = items.map((item, index) =>
    `<button type="button" class="secondary wide" data-choice="${index}">${escapeHtml(label(item))}</button>`).join("");
  return new Promise((resolve) => {
    let chosen = null;
    $("#choose-list").onclick = (click) => {
      const button = click.target.closest("[data-choice]");
      if (!button) return;
      chosen = items[Number(button.dataset.choice)];
      dialog.close();
    };
    dialog.addEventListener("close", () => resolve(chosen), { once: true });
    dialog.showModal();
  });
}

async function addToBouffonade(targetName) {
  const mine = state.events.filter((event) => event.status !== "finished" && same(event.organizer, profile));
  if (!mine.length) {
    showError("Tu n’organises aucune bouffonade en cours. Crée-en une d’abord.");
    return;
  }
  const chosen = mine.length > 1 ? await choose("Quelle bouffonade ?", mine,
    (event) => `${event.title || "Bouffonade"} — ${event.location} · ${dateTime(event.start)}`) : mine[0];
  if (!chosen) return;
  try {
    await request("api/invite", { id: chosen.id, invitee: targetName });
    await refresh();
    showError(`${targetName} invité·e à « ${chosen.title || "Bouffonade"} ».`);
  } catch (error) { showError(error.message); }
}

$("#content").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  if (action === "goto-invitations") {
    page = "invitations";
    render();
    return;
  }
  if (action === "add-to-bouffonade") {
    await addToBouffonade(button.dataset.target);
    return;
  }
  const payload = action === "ping" ? { to: button.dataset.target } : { id: button.dataset.id };
  if (action === "extend") {
    payload.minutes = Number(button.dataset.minutes);
  }
  if (action === "invite") {
    const target = state.events.find((item) => item.id === button.dataset.id);
    const candidates = state.people.filter((person) => !same(person, profile) &&
      !target.participants.some((item) => same(item, person)) &&
      !target.invitees.some((item) => same(item.name, person) && item.status === "pending"));
    if (!candidates.length) return showError("Tout le groupe participe déjà ou est déjà invité.");
    const value = await choose("Qui inviter ?", candidates, (person) => person);
    if (value === null) return;
    payload.invitee = value;
  }
  if (action === "end" && !confirm("Terminer cette bouffonade ?")) return;
  button.disabled = true;
  try {
    await request(`api/${action}`, payload);
    await refresh();
    if (action === "ping") showError(`Signe envoyé à ${button.dataset.target}.`);
  } catch (error) {
    button.disabled = false;
    showError(error.message);
  }
});

$("#content").addEventListener("change", async (event) => {
  const target = event.target;
  if (target.matches("[data-participant-status]")) {
    try {
      await request("api/participant-status", { id: target.dataset.participantStatus, participantStatus: target.value });
      await refresh();
    } catch (error) {
      showError(error.message);
      render();
    }
  } else if (target.matches("[data-preference]")) {
    const setting = target.dataset.preference;
    if (setting === "browser" && target.checked && !(await askDevicePermission())) {
      target.checked = false;
      return;
    }
    const updated = { ...state.preferences, [setting]: target.checked };
    try {
      await request("api/preferences", { preferences: updated });
      await refresh();
    } catch (error) {
      showError(error.message);
      render();
    }
  }
});

$("#content").addEventListener("click", async (event) => {
  const enable = event.target.closest("[data-enable-device]");
  if (!enable) return;
  enable.disabled = true;
  if (await askDevicePermission()) {
    pushActive = false;
    await refresh();
  } else {
    render();
  }
});

$("#content").addEventListener("click", async (event) => {
  if (!event.target.closest("[data-read-notifications]")) return;
  try {
    await request("api/read-notifications", {});
    await refresh();
  } catch (error) { showError(error.message); }
});

// Version de l'enveloppe installée, lue dans le user-agent. Dans un navigateur : aucune.
function installedApp() {
  const agent = navigator.userAgent;
  if (window.Capacitor?.isNativePlatform?.()) {
    // L'APK 2.0.0 n'annonce pas sa version.
    return { platform: "android", version: agent.match(/BouffonadeAndroid\/([\d.]+)/)?.[1] || "2.0.0" };
  }
  if (/Electron\//.test(agent)) {
    return { platform: "windows", version: agent.match(/bouffonade\/([\d.]+)/i)?.[1] || "2.0.0" };
  }
  return null;
}

function isNewer(candidate, current) {
  return candidate.localeCompare(current, undefined, { numeric: true }) > 0;
}

async function checkUpdate() {
  const installed = installedApp();
  if (!installed) return;
  try {
    const release = (await request("api/version"))[installed.platform];
    const available = Boolean(release) && isNewer(release.version, installed.version);
    $("#update-banner").hidden = !available;
    if (!available) return;
    $("#update-text").textContent = `Mise à jour ${release.version} disponible.`;
    $("#update-link").href = "https://github.com/jln06/Docabouffonade/releases/download/" +
      `v${release.version}/${encodeURIComponent(release.file)}`;
    // L'appli Android n'ouvre pas de nouvelle fenêtre : un lien d'un autre domaine part dans le navigateur.
    if (installed.platform === "android") $("#update-link").removeAttribute("target");
  } catch (error) {
    console.warn("Vérification de mise à jour impossible :", error.message);
  }
}

refresh();
setInterval(() => { if (profile) refresh(); }, 15000);
checkUpdate();
setInterval(checkUpdate, 60 * 60 * 1000);
