// L'IA réfléchit dans un fil séparé pour ne pas figer l'écran.
import { db } from "../db.ts";
import { aiDecide } from "../../engine/ai.ts";
import type { GameState } from "../../engine/types.ts";

interface Request {
  id: number;
  state: GameState;
  player: number;
  budgetMs: number;
}

self.onmessage = (e: MessageEvent<Request>) => {
  const { id, state, player, budgetMs } = e.data;
  try {
    postMessage({ id, actions: aiDecide(db, state, player, { budgetMs }) });
  } catch (err) {
    postMessage({ id, actions: [], error: err instanceof Error ? err.message : String(err) });
  }
};
