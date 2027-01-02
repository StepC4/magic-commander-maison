import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { createToken, tokenDef } from "../src/engine/ops.ts";
import { crackBack } from "../src/engine/ai/combat.ts";
import { fightOutcome, quickAttacks, quickBlocks } from "../src/engine/ai/quick.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

/** Trois joueurs sans rien en main, au début de la phase principale du joueur 0. */
function table(): GameState {
  const deck = (name: string) => ({ name, commanders: ["Daretti, Scrap Savant"], cards: [{ name: "Mountain", count: 60 }] });
  let s = createGame(cards, ["A", "B", "C"].map((name) => ({ name, deck: deck(name), ai: true })), "multi", 7);
  let guard = 200;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    const p = s.pending;
    if (p?.kind === "mulligan") s = act(s, { type: "keep", player: p.player });
    else if (p?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: p.player, attacks: [] });
    else if (p?.kind === "discard") s = act(s, { type: "discard", player: p.player, iids: s.players[p.player].hand.slice(0, p.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const i of p.hand) s.cards[i].zone = "library";
    p.library.push(...p.hand);
    p.hand = [];
  }
  return s;
}
function token(s: GameState, player: number, power: number, toughness: number, grants: string[] = [], n = 1): string[] {
  const ids = createToken(s, player, tokenDef(`Bête ${power}/${toughness}`, "Token Creature — Beast", power, toughness, []), n);
  for (const i of ids) {
    s.cards[i].sick = false;
    s.cards[i].grants.push(...grants);
  }
  return ids;
}
function until(s: GameState, kind: "declareAttackers" | "declareBlockers", attacks: { attacker: string; defender: number }[] = []): GameState {
  for (let k = 0; k < 40 && s.pending?.kind !== kind; k++)
    s = s.pending?.kind === "declareAttackers" ? act(s, { type: "declareAttackers", player: s.pending.player, attacks }) : act(s, { type: "pass", player: s.priority });
  expect(s.pending?.kind).toBe(kind);
  return s;
}

describe("IA : créatures qui frappent avec leur endurance (Arcades, Doran, High Alert)", () => {
  it("un mur 0/5 qui frappe avec son endurance tue un bloqueur 4/4", () => {
    const s = table();
    const [wall] = token(s, 0, 0, 5, ["AssignsToughness"]);
    const [bear] = token(s, 1, 4, 4);
    expect(fightOutcome(cards, s, s.cards[wall], s.cards[bear]).blockerSurvives).toBe(false);
  });

  it("ne jette pas ses 1/1 devant des murs qui frappent, sauf si l'attaque est mortelle", () => {
    let s = table();
    const walls = token(s, 0, 0, 5, ["AssignsToughness"], 3);
    token(s, 1, 1, 1, [], 3);
    s = until(s, "declareBlockers", walls.map((attacker) => ({ attacker, defender: 1 })));
    // Avant, un mur 0/5 passait pour inoffensif : l'IA le bloquait avec une 1/1 « qui survit ».
    expect(quickBlocks(cards, s, 1)).toEqual([]);
    s.players[1].life = 10;
    // 15 blessures pour 10 points de vie : deux bloqueurs au moins.
    expect(quickBlocks(cards, s, 1).length).toBeGreaterThanOrEqual(2);
  });

  it("la contre-attaque compte les murs qui frappent", () => {
    const s = table();
    token(s, 1, 0, 6, ["AssignsToughness"]);
    expect(crackBack(cards, s, 0)).toBe(6);
  });
});

describe("IA : attaque rapide", () => {
  it("une créature que l'adversaire préféré bloquerait attaque un autre adversaire sans bloqueur", () => {
    let s = table();
    const [mine] = token(s, 0, 3, 3);
    s.players[1].life = 10;
    token(s, 1, 5, 5);
    s = until(s, "declareAttackers");
    expect(quickAttacks(cards, s, 0)).toEqual([{ attacker: mine, defender: 2 }]);
  });

  it("n'attaque pas un joueur dont les points de vie ne peuvent pas changer (Platinum Emperion)", () => {
    let s = table();
    const [mine] = token(s, 0, 3, 3);
    s.players[1].life = 10;
    s.players[1].protectedUntilNextTurn = true;
    s = until(s, "declareAttackers");
    expect(quickAttacks(cards, s, 0)).toEqual([{ attacker: mine, defender: 2 }]);
  });
});
