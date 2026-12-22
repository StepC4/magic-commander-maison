import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

contextBridge.exposeInMainWorld("api", {
  loadDecks: () => ipcRenderer.invoke("decks:load"),
  saveDecks: (decks: unknown) => ipcRenderer.invoke("decks:save", decks),
  loadStats: () => ipcRenderer.invoke("stats:load"),
  saveStats: (records: unknown) => ipcRenderer.invoke("stats:save", records),
  fetchArchidekt: (id: string) => ipcRenderer.invoke("archidekt:fetch", id),
  net: {
    host: (port: number) => ipcRenderer.invoke("net:host", port),
    stop: () => ipcRenderer.invoke("net:stop"),
    send: (id: number | null, data: string) => ipcRenderer.send("net:send", id, data),
    drop: (id: number) => ipcRenderer.send("net:drop", id),
    onEvent: (cb: (e: unknown) => void) => {
      const h = (_: IpcRendererEvent, e: unknown) => cb(e);
      ipcRenderer.on("net:event", h);
      return () => ipcRenderer.removeListener("net:event", h);
    },
  },
});
