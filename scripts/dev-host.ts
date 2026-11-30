// Outil de développement : fait le travail du processus Electron pour héberger une partie
// depuis un navigateur (npm run dev). La page de l'hôte se connecte à ws://localhost:47801.
import { WebSocketServer, WebSocket } from "ws";
import { startRelay, localAddresses, DEFAULT_PORT } from "../src/main/netServer.ts";

const control = new WebSocketServer({ port: DEFAULT_PORT + 1 });
console.log(`Contrôle de l'hôte sur ws://localhost:${DEFAULT_PORT + 1}`);
control.on("connection", async (page: WebSocket) => {
  const emit = (e: unknown) => page.readyState === WebSocket.OPEN && page.send(JSON.stringify(e));
  let relay: Awaited<ReturnType<typeof startRelay>> | null = null;
  page.on("message", async (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === "host") {
      try {
        relay = await startRelay(m.port, {
          message: (id, data) => emit({ t: "message", id, data }),
          closed: (id) => emit({ t: "closed", id }),
        });
        emit({ t: "hosted", port: m.port, addresses: localAddresses() });
      } catch (e) {
        emit({ t: "hosted", error: String(e) });
      }
    } else if (m.t === "send") relay?.send(m.id, m.data);
    else if (m.t === "drop") relay?.drop(m.id);
    else if (m.t === "stop") {
      await relay?.stop();
      relay = null;
    }
  });
  page.on("close", () => relay?.stop());
});
