// Processus principal Electron : ouvre la fenêtre et enregistre les decks sur le disque.
import { app, BrowserWindow, ipcMain, shell } from "electron";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";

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
  // Les liens externes s'ouvrent dans le navigateur, pas dans l'app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  if (process.env.VITE_DEV_SERVER_URL) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadFile(join(__dirname, "..", "renderer", "index.html"));
}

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

app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
