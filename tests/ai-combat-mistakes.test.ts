import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { createToken, tokenDef } from "../src/engine/ops.ts";
import { clonePlain } from "../src/engine/clone.ts";
import { chooseAttacks, chooseBlocks, crackBack } from "../src/engine/ai/combat.ts";
import { targetOptions } from "../src/engine/ai/candidates.ts";
import { removalFactor } from "../src/engine/ai/quick.ts";
import { stackItemSpecs } from "../src/engine/game.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

/** Trois joueurs sans rien en main, au début de la phase principale du joueur 0. */
function table(extra: string[] = []): GameState {
  const deck = (name: string) => ({ name, commanders: ["Daretti, Scrap Savant"], cards: [{ name: "Mountain", count: 60 }, ...extra.map((n) => ({ name: n, count: 1 }))] });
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
function token(s: GameState, player: number, power: number, toughness: number, keywords: string[] = [], n = 1): string[] {
  const ids = createToken(s, player, tokenDef(`Bête ${power}/${toughness}`, "Token Creature — Beast", power, toughness, [], keywords), n);
  for (const i of ids) s.cards[i].sick = false;
  return ids;
}
/** Avance jusqu'à la déclaration demandée. */
function until(s: GameState, kind: "declareAttackers" | "declareBlockers", attacks: { attacker: string; defender: number }[] = []): GameState {
  for (let k = 0; k < 40 && s.pending?.kind !== kind; k++)
    s = s.pending?.kind === "declareAttackers" ? act(s, { type: "declareAttackers", player: s.pending.player, attacks }) : act(s, { type: "pass", player: s.priority });
  expect(s.pending?.kind).toBe(kind);
  return s;
}

describe("IA : attaques", () => {
  it("même sans temps de réflexion, tue un adversaire sans défense", () => {
    let s = table();
    const mine = token(s, 0, 3, 3, [], 3);
    s.players[2].life = 8;
    s = until(s, "declareAttackers");
    const attacks = chooseAttacks(cards, s, 0, 0);
    expect(attacks.filter((a) => a.defender === 2 && mine.includes(a.attacker))).toHaveLength(3);
  });

  it("n'envoie pas une créature précieuse que trois jetons tueraient ensemble", () => {
    let s = table();
    const [hero] = token(s, 0, 3, 5);
    for (const p of [1, 2]) token(s, p, 2, 2, [], 3);
    s = until(s, "declareAttackers");
    expect(chooseAttacks(cards, s, 0, performance.now() + 1000).map((a) => a.attacker)).not.toContain(hero);
  });

  it("la contre-attaque compte les volants qu'une créature au sol ne peut pas bloquer", () => {
    const s = table();
    token(s, 0, 2, 2, [], 2);
    token(s, 1, 4, 4, [], 1);
    expect(crackBack(cards, s, 0)).toBe(0);
    token(s, 1, 5, 5, ["Flying"], 1);
    expect(crackBack(cards, s, 0)).toBe(5);
  });

  it("la contre-attaque compte la menace et le piétinement", () => {
    const s = table();
    token(s, 0, 2, 2);
    const [t] = token(s, 1, 6, 6, ["Trample"]);
    expect(crackBack(cards, s, 0)).toBe(4);
    s.cards[t].tapped = true;
    s.battlefield = s.battlefield.filter((i) => i !== t);
    token(s, 1, 3, 3, ["Menace"]);
    expect(crackBack(cards, s, 0)).toBe(3);
  });
});

describe("IA : blocages", () => {
  it("trouve les deux blocages qui sauvent, quand aucun blocage seul ne suffit", () => {
    let s = table();
    const [small] = token(s, 0, 1, 1);
    const [a, b] = token(s, 0, 9, 9, [], 2);
    const guards = token(s, 1, 0, 1, [], 2);
    s.players[1].life = 5;
    s = until(s, "declareBlockers", [small, a, b].map((attacker) => ({ attacker, defender: 1 })));
    const blocks = chooseBlocks(cards, s, 1, performance.now() + 2000);
    expect(blocks.map((x) => x.attacker).sort()).toEqual([a, b].sort());
    expect(new Set(blocks.map((x) => x.blocker))).toEqual(new Set(guards));
  });

  it("bloque encore quand l'attaque paraît mortelle de toute façon", () => {
    let s = table();
    const beasts = token(s, 0, 9, 9, [], 3);
    const guards = token(s, 1, 1, 1, [], 2);
    s.players[1].life = 5;
    s = until(s, "declareBlockers", beasts.map((attacker) => ({ attacker, defender: 1 })));
    expect(chooseBlocks(cards, s, 1, 0)).toHaveLength(guards.length);
  });

  it("s'y met à deux pour tuer une grosse créature", () => {
    let s = table();
    const [big] = token(s, 0, 4, 6, []);
    const guards = token(s, 1, 3, 5, [], 2);
    s = until(s, "declareBlockers", [{ attacker: big, defender: 1 }]);
    const blocks = chooseBlocks(cards, s, 1, performance.now() + 2000);
    expect(new Set(blocks.map((x) => x.blocker))).toEqual(new Set(guards));
  });
});

describe("IA : cibles", () => {
  it("un sort de blessures ne vise pas d'abord une créature qu'il ne tue pas", () => {
    const s = table(["Lightning Bolt"]);
    const [big] = token(s, 1, 8, 8);
    const [small] = token(s, 1, 3, 3);
    const bolt = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Lightning Bolt")!;
    const text = cards["lightning bolt"].oracleText;
    expect(removalFactor(cards, s, 0, text, { kind: "card", iid: big })).toBeLessThan(0.5);
    expect(removalFactor(cards, s, 0, text, { kind: "card", iid: small })).toBe(1);
    const specs = stackItemSpecs(cards, s, { id: "", iid: bolt.iid, name: "", controller: 0, targets: [], x: 0, label: "" });
    const order = targetOptions(cards, s, 0, specs, bolt.iid).map((t) => (t[0].kind === "card" ? t[0].iid : "joueur"));
    expect(order.indexOf(small)).toBeLessThan(order.includes(big) ? order.indexOf(big) : 99);
  });

  it("« ta créature inflige des blessures égales à sa force » : essaie d'abord sa plus forte", () => {
    const s = table(["Ram Through"]);
    token(s, 0, 1, 1, [], 4);
    const [strong] = token(s, 0, 7, 7);
    const [foe] = token(s, 1, 5, 5);
    const spell = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Ram Through")!;
    const specs = stackItemSpecs(cards, s, { id: "", iid: spell.iid, name: "", controller: 0, targets: [], x: 0, label: "" });
    expect(targetOptions(cards, s, 0, specs, spell.iid)[0]).toEqual([{ kind: "card", iid: strong }, { kind: "card", iid: foe }]);
  });
});

describe("copie de l'état", () => {
  it("donne la même partie que structuredClone, sans rien partager", () => {
    const s = table();
    const c = clonePlain(s);
    expect(c).toEqual(structuredClone(s));
    const some = s.players[0].library[0];
    expect(c.cards[some]).not.toBe(s.cards[some]);
    expect(c.players[0].library).not.toBe(s.players[0].library);
  });
});
