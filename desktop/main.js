// Enveloppe Windows : affiche l'application du serveur et reste près de l'horloge pour les notifications.
const { app, BrowserWindow, Menu, Tray, shell, session } = require("electron");
const path = require("node:path");

const APP_URL = "https://server.taildf6ab1.ts.net:10000/bouffonade/";
const ORIGIN = new URL(APP_URL).origin;
let window;
let tray;
let quitting = false;

function show() { window.show(); window.focus(); }

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", show);
  app.on("before-quit", () => { quitting = true; });
  app.whenReady().then(() => {
    app.setAppUserModelId("fr.doca.bouffonade");
    // Seules les notifications de notre serveur sont autorisées.
    const allowed = (permission, url) => permission === "notifications" && url.startsWith(ORIGIN);
    session.defaultSession.setPermissionRequestHandler((contents, permission, done) => done(allowed(permission, contents.getURL())));
    session.defaultSession.setPermissionCheckHandler((contents, permission, origin) => allowed(permission, origin));

    window = new BrowserWindow({
      width: 1100, height: 800, autoHideMenuBar: true, icon: path.join(__dirname, "icon.png"),
      webPreferences: { backgroundThrottling: false, sandbox: true },
    });
    window.removeMenu();
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("https://")) shell.openExternal(url);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => { if (!url.startsWith(ORIGIN)) event.preventDefault(); });
    window.webContents.on("did-fail-load", (event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      setTimeout(() => window.loadURL(APP_URL), 10000);
    });
    window.on("close", (event) => { if (!quitting) { event.preventDefault(); window.hide(); } });
    window.loadURL(APP_URL);

    tray = new Tray(path.join(__dirname, "tray.png"));
    tray.setToolTip("DOCA Bouffonade");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Ouvrir", click: show },
      { label: "Quitter", click: () => app.quit() },
    ]));
    tray.on("click", show);
  });
}
