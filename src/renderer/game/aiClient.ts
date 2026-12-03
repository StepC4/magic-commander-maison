// Demande à l'IA son prochain coup : dans un fil séparé si possible, sinon directement.
import { db } from "../db.ts";
import { aiDecide } from "../../engine/ai.ts";
import type { Action, GameState } from "../../engine/types.ts";
import AiWorker from "./aiWorker.ts?worker&inline";

let worker: Worker | null | undefined;
let nextId = 1;
const waiting = new Map<number, (r: { actions: Action[]; error?: string }) => void>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new AiWorker();
    worker.onmessage = (e: MessageEvent<{ id: number; actions: Action[]; error?: string }>) => {
      waiting.get(e.data.id)?.(e.data);
      waiting.delete(e.data.id);
    };
    worker.onerror = () => {
      // Le fil séparé ne marche pas : on calculera directement (l'écran se fige un instant).
      worker?.terminate();
      worker = null;
      for (const [id, done] of waiting) {
        waiting.delete(id);
        done({ actions: [], error: "worker" });
      }
    };
  } catch {
    worker = null;
  }
  return worker;
}

function decideHere(state: GameState, player: number, budgetMs: number): Promise<{ actions: Action[]; error?: string }> {
  return new Promise((resolve) =>
    setTimeout(() => {
      try {
        resolve({ actions: aiDecide(db, state, player, { budgetMs }) });
      } catch (err) {
        resolve({ actions: [], error: err instanceof Error ? err.message : String(err) });
      }
    }, 0),
  );
}

export async function askAi(state: GameState, player: number, budgetMs: number): Promise<{ actions: Action[]; error?: string }> {
  const w = getWorker();
  if (!w) return decideHere(state, player, budgetMs);
  const id = nextId++;
  const result = await new Promise<{ actions: Action[]; error?: string }>((resolve) => {
    waiting.set(id, resolve);
    w.postMessage({ id, state, player, budgetMs });
  });
  if (result.error === "worker") return decideHere(state, player, budgetMs);
  return result;
}
