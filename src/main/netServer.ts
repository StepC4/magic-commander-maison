// Serveur de partie en réseau : l'ordinateur qui héberge ouvre un port et relaie les messages
// des autres joueurs vers la fenêtre de jeu, qui applique les règles.
import { WebSocketServer, WebSocket } from "ws";
import { networkInterfaces } from "node:os";

export const DEFAULT_PORT = 47800;

export interface RelayEvents {
  message(id: number, data: string): void;
  closed(id: number): void;
}

export interface Relay {
  send(id: number | null, data: string): void;
  drop(id: number): void;
  stop(): Promise<void>;
}

export interface LocalAddress {
  address: string;
  name: string;
}

/** Adresses IPv4 de cet ordinateur (réseau local, Radmin VPN, Tailscale, ZeroTier…). */
export function localAddresses(): LocalAddress[] {
  const out: LocalAddress[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.push({ address: a.address, name });
  }
  return out;
}

export function startRelay(port: number, events: RelayEvents): Promise<Relay> {
  return new Promise((resolve, reject) => {
    const clients = new Map<number, WebSocket & { alive?: boolean }>();
    let next = 1;
    const wss = new WebSocketServer({ port, maxPayload: 64 * 1024 * 1024 });
    wss.on("error", reject);
    wss.on("connection", (ws: WebSocket & { alive?: boolean }) => {
      const id = next++;
      clients.set(id, ws);
      ws.alive = true;
      ws.on("pong", () => (ws.alive = true));
      ws.on("message", (raw) => events.message(id, raw.toString()));
      ws.on("close", () => {
        clients.delete(id);
        events.closed(id);
      });
      ws.on("error", () => ws.terminate());
    });
    // Ping régulier : garde la connexion ouverte à travers les box et détecte les coupures.
    const timer = setInterval(() => {
      for (const ws of clients.values()) {
        if (!ws.alive) ws.terminate();
        else {
          ws.alive = false;
          ws.ping();
        }
      }
    }, 15000);
    wss.on("listening", () => {
      wss.off("error", reject);
      resolve({
        send(id, data) {
          for (const [cid, ws] of clients) if ((id === null || cid === id) && ws.readyState === WebSocket.OPEN) ws.send(data);
        },
        drop(id) {
          clients.get(id)?.close();
        },
        stop: () =>
          new Promise<void>((done) => {
            clearInterval(timer);
            for (const ws of clients.values()) ws.terminate();
            wss.close(() => done());
          }),
      });
    });
  });
}
