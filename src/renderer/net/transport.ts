// Accès au serveur de partie : par Electron dans l'application, ou par l'outil
// scripts/dev-host.ts quand on développe dans un navigateur.
import { DEFAULT_PORT } from "./protocol.ts";

export type TransportEvent = { t: "message"; id: number; data: string } | { t: "closed"; id: number };
export interface HostInfo {
  port: number;
  addresses: { address: string; name: string }[];
}

export interface HostTransport {
  start(port: number): Promise<HostInfo>;
  send(id: number | null, data: string): void;
  drop(id: number): void;
  stop(): void;
  onEvent(cb: (e: TransportEvent) => void): () => void;
}

interface NetApi {
  host(port: number): Promise<HostInfo & { error?: string }>;
  stop(): Promise<boolean>;
  send(id: number | null, data: string): void;
  drop(id: number): void;
  onEvent(cb: (e: TransportEvent) => void): () => void;
}

const api = typeof window === "undefined" ? undefined : (window as unknown as { api?: { net?: NetApi } }).api?.net;

export function canHost(): boolean {
  return !!api || import.meta.env.DEV;
}

export function hostTransport(): HostTransport {
  if (api) {
    return {
      async start(port) {
        const r = await api.host(port);
        if (r.error) throw new Error(r.error);
        return r;
      },
      send: (id, data) => api.send(id, data),
      drop: (id) => api.drop(id),
      stop: () => void api.stop(),
      onEvent: (cb) => api.onEvent(cb),
    };
  }
  return devTransport();
}

function devTransport(): HostTransport {
  const listeners = new Set<(e: TransportEvent) => void>();
  let ws: WebSocket | null = null;
  return {
    start(port) {
      return new Promise((resolve, reject) => {
        ws = new WebSocket(`ws://localhost:${DEFAULT_PORT + 1}`);
        ws.onerror = () => reject(new Error("Lance d'abord « npx tsx scripts/dev-host.ts »."));
        ws.onopen = () => ws!.send(JSON.stringify({ t: "host", port }));
        ws.onmessage = (m) => {
          const e = JSON.parse(m.data);
          if (e.t === "hosted") e.error ? reject(new Error(e.error)) : resolve(e);
          else listeners.forEach((l) => l(e));
        };
      });
    },
    send: (id, data) => ws?.send(JSON.stringify({ t: "send", id, data })),
    drop: (id) => ws?.send(JSON.stringify({ t: "drop", id })),
    stop() {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "stop" }));
      ws?.close();
    },
    onEvent(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
