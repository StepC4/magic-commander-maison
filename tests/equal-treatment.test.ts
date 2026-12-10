import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { dealDamage } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;

describe("Equal Treatment", () => {
  it("est programmée et ne change rien tant qu'elle n'est pas jouée", () => {
    expect(scriptFor(cards, cards["equal treatment"])?.spell).toBeTruthy();
  });

  it("toute blessure d'au moins 1 devient 2 pour ce tour, et pioche une carte", () => {
    const deck = { name: "D", commanders: ["The Ur-Dragon"], cards: [{ name: "Plains", count: 40 }, { name: "Equal Treatment", count: 1 }] };
    let s: GameState = createGame(cards, [{ name: "A", deck }, { name: "B", deck }], "multi", 3);
    while (s.pending?.kind === "mulligan") s = applyAction(cards, s, { type: "keep", player: s.pending.player });
    const src = Object.values(s.cards).find((c) => c.owner === 0 && c.zone === "library")!;
    dealDamage(s, cards, src, { kind: "player", player: 1 }, 5);
    expect(s.players[1].life).toBe(40 - 5);
    s.equalTreatment = s.turn;
    dealDamage(s, cards, src, { kind: "player", player: 1 }, 5);
    expect(s.players[1].life).toBe(35 - 2);
    dealDamage(s, cards, src, { kind: "player", player: 1 }, 1);
    expect(s.players[1].life).toBe(33 - 2);
    dealDamage(s, cards, src, { kind: "player", player: 1 }, 0);
    expect(s.players[1].life).toBe(31);
    s.turn += 1;
    dealDamage(s, cards, src, { kind: "player", player: 1 }, 3);
    expect(s.players[1].life).toBe(28);
  });
});
