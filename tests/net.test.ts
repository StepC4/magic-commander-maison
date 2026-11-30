// Le jeu en réseau envoie l'état de la partie en JSON : il doit revenir identique.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { starterDecks } from "../src/shared/starterDecks.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;

describe("jeu en réseau", () => {
  it("l'état de la partie passe en JSON sans perte, même après plusieurs tours", () => {
    const decks = starterDecks(cards);
    let s: GameState = createGame(
      cards,
      decks.slice(0, 4).map((d, i) => ({ name: `J${i}`, deck: { name: d.name, commanders: d.commanders, cards: d.cards } })),
      "multi",
      7,
    );
    for (let i = 0; i < 400 && s.winner === null; i++) {
      const k = s.pending?.kind;
      const p: Action =
        k === "mulligan"
          ? { type: "keep", player: s.pending!.player }
          : k === "declareAttackers"
            ? { type: "declareAttackers", player: s.pending!.player, attacks: [] }
            : k === "declareBlockers"
              ? { type: "declareBlockers", player: s.pending!.player, blocks: [] }
              : k === "discard"
                ? { type: "discard", player: s.pending!.player, iids: s.players[s.pending!.player].hand.slice(0, (s.pending as { count: number }).count) }
                : { type: "pass", player: s.priority };
      try {
        s = applyAction(cards, s, p);
      } catch {
        break;
      }
      const copy = JSON.parse(JSON.stringify(s));
      expect(copy).toEqual(s);
    }
    expect(s.turn).toBeGreaterThan(3);
  });
});
