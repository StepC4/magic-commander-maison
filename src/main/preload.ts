import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("api", {
  loadDecks: () => ipcRenderer.invoke("decks:load"),
  saveDecks: (decks: unknown) => ipcRenderer.invoke("decks:save", decks),
});
