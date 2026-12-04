#!/usr/bin/env node
// Gestion des comptes Bouffonade, hors serveur web (à exécuter sur l'hôte, pas exposé en HTTP).
// L'inscription est désormais ouverte dans l'appli (n'importe qui avec le lien peut créer son
// compte avec son prénom/nom). Ce script reste utile pour la gestion manuelle :
// Usage :
//   node scripts/manage-accounts.js invite "Prénom Nom"
//     → réserve un nom à l'avance (évite qu'un tiers le prenne avant la personne concernée).
//   node scripts/manage-accounts.js add "Prénom Nom" "mot de passe"
//     → crée directement le compte avec un mot de passe choisi par toi.
//   node scripts/manage-accounts.js reset-password "Prénom Nom" "nouveau mot de passe"
//   node scripts/manage-accounts.js remove "Prénom Nom"
//   node scripts/manage-accounts.js list
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DATA_FILE = process.env.BOUFFONADE_DATA || path.join(__dirname, "..", "data", "bouffonades.json");

function load() {
  if (!fs.existsSync(DATA_FILE)) return { accounts: [], events: [], notifications: [], preferences: {}, sessions: [] };
  return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
}

function save(data) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const temporary = DATA_FILE + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temporary, DATA_FILE);
}

function key(value) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

function requireName(value) {
  if (!value || value.trim().length < 3 || !value.trim().includes(" ")) {
    throw new Error("Indique un prénom et un nom (ex. \"Camille Martin\").");
  }
  return value.trim().replace(/\s+/g, " ");
}

function requirePassword(value) {
  if (!value || value.length < 8) throw new Error("Le mot de passe doit contenir au moins 8 caractères.");
  return value;
}

const [, , command, arg1, arg2] = process.argv;
const data = load();
if (!Array.isArray(data.accounts)) data.accounts = [];

// « invite » et « add » prennent le code du groupe en dernier argument.
function requireGroup(code) {
  const group = (data.groups || []).find((item) => item.code === code);
  if (!group) throw new Error("Code de groupe inconnu (voir la commande « groups »).");
  return group.id;
}

if (command === "invite") {
  const accountName = requireName(arg1);
  if (data.accounts.some((account) => key(account.name) === key(accountName))) {
    throw new Error(`Un compte "${accountName}" existe déjà.`);
  }
  data.accounts.push({ name: accountName, salt: null, hash: null, groupId: requireGroup(arg2), createdAt: new Date().toISOString() });
  save(data);
  console.log(`Invitation créée pour : ${accountName}. Cette personne crée son mot de passe dans l'appli (« Première connexion »).`);
} else if (command === "add") {
  const accountName = requireName(arg1);
  const password = requirePassword(arg2);
  if (data.accounts.some((account) => key(account.name) === key(accountName))) {
    throw new Error(`Un compte "${accountName}" existe déjà.`);
  }
  const { salt, hash } = hashPassword(password);
  data.accounts.push({ name: accountName, salt, hash, groupId: requireGroup(process.argv[5]), createdAt: new Date().toISOString() });
  save(data);
  console.log(`Compte créé : ${accountName}`);
} else if (command === "reset-password") {
  const accountName = requireName(arg1);
  const password = requirePassword(arg2);
  const account = data.accounts.find((item) => key(item.name) === key(accountName));
  if (!account) throw new Error(`Aucun compte "${accountName}".`);
  const { salt, hash } = hashPassword(password);
  account.salt = salt;
  account.hash = hash;
  save(data);
  console.log(`Mot de passe réinitialisé pour : ${account.name}`);
} else if (command === "remove") {
  const accountName = requireName(arg1);
  const before = data.accounts.length;
  data.accounts = data.accounts.filter((item) => key(item.name) !== key(accountName));
  if (data.accounts.length === before) throw new Error(`Aucun compte "${accountName}".`);
  save(data);
  console.log(`Compte supprimé : ${accountName}`);
} else if (command === "groups") {
  for (const group of data.groups || []) console.log(`- ${group.name} : ${group.code}`);
} else if (command === "list") {
  if (!data.accounts.length) console.log("Aucun compte.");
  for (const account of data.accounts) {
    const pending = account.hash ? "" : " (en attente de première connexion)";
    console.log(`- ${account.name}${pending} (créé le ${account.createdAt || "?"})`);
  }
} else {
  console.log("Usage : node scripts/manage-accounts.js <invite|add|reset-password|remove|list|groups> (invite \"Nom\" CODE, add \"Nom\" \"mot de passe\" CODE)");
  process.exitCode = 1;
}
