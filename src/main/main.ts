// Processus principal Electron : ouvre la fenêtre et enregistre les decks sur le disque.
import { app, BrowserWindow, dialog, ipcMain, net, shell } from "electron";
import { autoUpdater } from "electron-updater";
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { startRelay, localAddresses, type Relay } from "./netServer.ts";

const decksFile = () => join(app.getPath("userData"), "decks.json");

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    backgroundColor: "#14161b",
    title: "Magic Commander Maison",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
    },
  });
  // Plein écran : F11 (même quand une zone de texte a le focus) ; Échap ne sort jamais du plein écran.
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown" && input.key === "F11") {
      e.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });
  // L'événement dit lui-même le nouvel état (isFullScreen() peut encore renvoyer l'ancien à ce moment sous Windows).
  const sendFs = (on: boolean) => !win.isDestroyed() && win.webContents.send("window:fullscreen", on);
  win.on("enter-full-screen", () => sendFs(true));
  win.on("leave-full-screen", () => sendFs(false));
  // Les liens externes s'ouvrent dans le navigateur, pas dans l'app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  if (process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(join(__dirname, "..", "renderer", "index.html"));
}

ipcMain.handle("window:fullscreen:get", (e) => BrowserWindow.fromWebContents(e.sender)?.isFullScreen() ?? false);
ipcMain.handle("window:fullscreen:toggle", (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return false;
  w.setFullScreen(!w.isFullScreen());
  return !w.isFullScreen();
});

ipcMain.handle("decks:load", async () => {
  try {
    return JSON.parse(await readFile(decksFile(), "utf8"));
  } catch {
    return null;
  }
});

ipcMain.handle("decks:save", async (_event, decks: unknown) => {
  await mkdir(app.getPath("userData"), { recursive: true });
  const tmp = decksFile() + ".tmp";
  await writeFile(tmp, JSON.stringify(decks, null, 1));
  await rename(tmp, decksFile());
  return true;
});

const statsFile = () => join(app.getPath("userData"), "stats.json");

ipcMain.handle("stats:load", async () => {
  try {
    return JSON.parse(await readFile(statsFile(), "utf8"));
  } catch {
    return [];
  }
});

ipcMain.handle("stats:save", async (_event, records: unknown) => {
  await mkdir(app.getPath("userData"), { recursive: true });
  const tmp = statsFile() + ".tmp";
  await writeFile(tmp, JSON.stringify(records));
  await rename(tmp, statsFile());
  return true;
});

// Partie interrompue : un seul instantané, réécrit pendant la partie, effacé à la fin.
const savedGameFile = () => join(app.getPath("userData"), "saved-game.json");
ipcMain.handle("game:load", async () => {
  try {
    return JSON.parse(await readFile(savedGameFile(), "utf8"));
  } catch {
    return null;
  }
});
ipcMain.handle("game:save", async (_event, save: unknown) => {
  await mkdir(app.getPath("userData"), { recursive: true });
  const tmp = savedGameFile() + ".tmp";
  await writeFile(tmp, JSON.stringify(save));
  await rename(tmp, savedGameFile());
  return true;
});
ipcMain.handle("game:clear", async () => {
  await rm(savedGameFile(), { force: true });
  return true;
});

// Import d'un deck Archidekt : l'appel part du processus principal (pas de limite CORS/CSP).
ipcMain.handle("archidekt:fetch", async (_e, id: string) => {
  if (!/^\d+$/.test(String(id))) throw new Error("Identifiant Archidekt invalide");
  const res = await net.fetch(`https://archidekt.com/api/decks/${id}/`);
  if (!res.ok) throw new Error(`Archidekt a répondu ${res.status}`);
  return res.json();
});

// Partie en réseau : cet ordinateur héberge, la fenêtre de jeu applique les règles.
let relay: Relay | null = null;

ipcMain.handle("net:host", async (event, port: number) => {
  await relay?.stop();
  relay = null;
  const page = event.sender;
  try {
    relay = await startRelay(port, {
      message: (id, data) => !page.isDestroyed() && page.send("net:event", { t: "message", id, data }),
      closed: (id) => !page.isDestroyed() && page.send("net:event", { t: "closed", id }),
    });
    return { port, addresses: localAddresses() };
  } catch (e) {
    const code = (e as { code?: string }).code;
    return { error: code === "EADDRINUSE" ? `Le port ${port} est déjà utilisé (une autre partie est peut-être ouverte).` : String(e) };
  }
});
ipcMain.on("net:send", (_e, id: number | null, data: string) => relay?.send(id, data));
ipcMain.on("net:drop", (_e, id: number) => relay?.drop(id));
ipcMain.handle("net:stop", async () => {
  await relay?.stop();
  relay = null;
  return true;
});

// Mises à jour automatiques : au démarrage, l'application cherche une version plus récente
// dans les releases GitHub, la télécharge en arrière-plan et propose de redémarrer.
function checkForUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-downloaded", async (info) => {
    const { response } = await dialog.showMessageBox({
      type: "info",
      title: "Mise à jour",
      message: `La version ${info.version} de Magic Commander Maison est prête.`,
      detail: "Redémarrer maintenant pour l'installer ? Sinon, elle s'installera à la fermeture de l'application.",
      buttons: ["Redémarrer maintenant", "Plus tard"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on("error", (e) => console.error("Mise à jour impossible :", e));
  autoUpdater.checkForUpdates().catch((e) => console.error("Mise à jour impossible :", e));
}

app.whenReady().then(() => {
  createWindow();
  checkForUpdates();
});
app.on("window-all-closed", () => app.quit());
