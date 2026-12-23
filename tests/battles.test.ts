// Batailles (Sièges) : protecteur, marqueurs défense, attaque et blocage, défaite puis lancement de la face arrière.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { cardData } from "../src/engine/characteristics.ts";
import { dealDamage } from "../src/engine/ops.ts";
import { isValidTarget } from "../src/engine/targets.ts";
import { attackableBattles } from "../src/engine/battles.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const DOMINARIA = "Invasion of Dominaria // Serra Faithkeeper";

const NAMES = [DOMINARIA, "Wurmcoil Engine", "Bosh, Iron Golem", "Invasion of Tarkir // Defiant Thundermaw", "Invasion of New Phyrexia // Teferi Akosa of Zhalfir"];
const deck = {
  name: "Deck",
  commanders: ["Giada, Font of Hope"],
  cards: [{ name: "Plains", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};

function ready(players = 2, ai: number[] = []): GameState {
  const seats = ["Alice", "Bob", "Chloé", "David"].slice(0, players).map((name, i) => ({ name, deck, ai: ai.includes(i) }));
  let s = createGame(cards, seats, players === 2 ? "duel" : "multi", 7);
  for (let i = 0; i < players; i++) s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Lance la bataille depuis la main (mana ajouté à la main), répond aux choix, résout la pile. */
function castBattle(s: GameState, player: number, name: string, protectorChoice = 0): { s: GameState; iid: string } {
  const iid = take(s, player, name, "hand");
  for (const c of ["W", "W", "U", "R", "R", "C", "C", "C", "C"] as const) s = act(s, { type: "manualMana", player, target: player, color: c, amount: 1 });
  s = act(s, { type: "cast", player, iid });
  s = settle(s, protectorChoice);
  return { s, iid };
}

function settle(s: GameState, protectorChoice = 0, yes = true): GameState {
  let guard = 40;
  while (guard-- > 0) {
    if (s.pending?.kind === "chooseMode") s = act(s, { type: "choose", player: s.pending.player, mode: s.pending.key === "siegeProtector" ? protectorChoice : 0 });
    else if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: s.pending.player, yes });
    else if (s.pending?.kind === "triggerTargets" || s.pending?.kind === "spellTargets") s = act(s, { type: "choose", player: s.pending.player, targets: [{ kind: "player", player: 1 }] });
    else if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: s.pending.player, iids: [] });
    else if (s.stack.length) s = act(s, { type: "pass", player: s.priority });
    else break;
  }
  return s;
}

function fight(s: GameState, attacks: Attack[], blocks: Block[] = []): GameState {
  let guard = 60;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks });
  while (s.step !== "main2" && guard-- > 0) {
    if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: blocks.filter((b) => s.cards[b.blocker].controller === s.pending!.player) });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

describe("Batailles", () => {
  it("arrive avec ses marqueurs défense, protégée par un adversaire ; son effet d'arrivée se résout", () => {
    let s = ready();
    const life = s.players[0].life;
    const hand = s.players[0].hand.length;
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA));
    const b = s.cards[iid];
    expect(b.zone).toBe("battlefield");
    expect(b.counters.defense).toBe(5);
    expect(b.protector).toBe(1);
    expect(s.players[0].life).toBe(life + 4);
    expect(s.players[0].hand.length).toBe(hand + 1); // la bataille, prise dans la bibliothèque, a quitté la main ; une carte piochée
  });

  it("à plusieurs adversaires, le joueur choisit le protecteur", () => {
    let s = ready(4);
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA, 2));
    const opts = [1, 2, 3];
    expect(opts).toContain(s.cards[iid].protector);
    // Le choix 2 désigne le troisième joueur proposé : un autre que le choix par défaut.
    const s0 = castBattle(ready(4), 0, DOMINARIA, 0);
    expect(s.cards[iid].protector).not.toBe(s0.s.cards[s0.iid].protector);
  });

  it("le protecteur ne peut pas l'attaquer, son contrôleur oui", () => {
    let s = ready(3);
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA, 0));
    const protector = s.cards[iid].protector!;
    expect(attackableBattles(cards, s, 0).map((i) => i.iid)).toContain(iid);
    expect(attackableBattles(cards, s, protector).map((i) => i.iid)).not.toContain(iid);
    const other = [1, 2].find((p) => p !== protector)!;
    expect(attackableBattles(cards, s, other).map((i) => i.iid)).toContain(iid);
  });

  it("les blessures de combat retirent des marqueurs défense ; seul le protecteur bloque", () => {
    let s = ready();
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA));
    const wurm = take(s, 0, "Wurmcoil Engine", "battlefield");
    const life = s.players[1].life;
    s = fight(s, [{ attacker: wurm, defender: 1, planeswalker: iid }]);
    expect(s.players[1].life).toBe(life);
    // 6 blessures sur 5 de défense : vaincue, exilée puis lancée transformée (Serra Faithkeeper 4/4).
    s = settle(s);
    const c = s.cards[iid];
    expect(c.zone).toBe("battlefield");
    expect(c.controller).toBe(0);
    const card = cardData(cards, c);
    expect(card.name).toBe("Serra Faithkeeper");
    expect(card.typeLine).toContain("Creature");
    expect(c.counters.defense ?? 0).toBe(0);
  });

  it("le protecteur peut bloquer, les blessures bloquées ne touchent pas la bataille", () => {
    let s = ready();
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA));
    const bosh = take(s, 0, "Bosh, Iron Golem", "battlefield");
    const wall = take(s, 1, "Wurmcoil Engine", "battlefield");
    s = fight(s, [{ attacker: bosh, defender: 1, planeswalker: iid }], [{ blocker: wall, attacker: bosh }]);
    expect(s.cards[iid].counters.defense).toBe(5);
  });

  it("une attaque partielle laisse la bataille en jeu avec moins de défense", () => {
    let s = ready();
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA));
    s.cards[iid].counters.defense = 9;
    const wurm = take(s, 0, "Wurmcoil Engine", "battlefield");
    s = fight(s, [{ attacker: wurm, defender: 1, planeswalker: iid }]);
    expect(s.cards[iid].zone).toBe("battlefield");
    expect(s.cards[iid].counters.defense).toBe(3);
  });

  it("« n'importe quelle cible » comprend les batailles ; refuser de lancer la face arrière la laisse en exil", () => {
    let s = ready();
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA));
    expect(isValidTarget(s, cards, { kind: "any", label: "" }, { kind: "card", iid }, 0)).toBe(true);
    dealDamage(s, cards, null, { kind: "card", iid }, 7);
    expect(s.cards[iid].counters.defense).toBe(0);
    s = act(s, { type: "pass", player: s.priority });
    s = settle(s, 0, false);
    expect(s.cards[iid].zone).toBe("exile");
    expect(cardData(cards, s.cards[iid]).name).toBe(DOMINARIA);
  });

  it("une face arrière planeswalker arrive avec sa loyauté", () => {
    let s = ready();
    let iid: string;
    ({ s, iid } = castBattle(s, 0, "Invasion of New Phyrexia // Teferi Akosa of Zhalfir"));
    expect(s.cards[iid].zone).toBe("battlefield");
    dealDamage(s, cards, null, { kind: "card", iid }, 20);
    s = act(s, { type: "pass", player: s.priority });
    s = settle(s);
    const c = s.cards[iid];
    expect(cardData(cards, c).name).toBe("Teferi Akosa of Zhalfir");
    expect(c.zone).toBe("battlefield");
    expect(c.counters.loyalty).toBeGreaterThan(0);
  });

  it("un protecteur qui perd la partie est remplacé, et une bataille sans protecteur possible va au cimetière", () => {
    let s = ready(3);
    let iid: string;
    ({ s, iid } = castBattle(s, 0, DOMINARIA, 0));
    const first = s.cards[iid].protector!;
    s = act(s, { type: "concede", player: first });
    s = settle(s);
    const second = s.cards[iid].protector!;
    expect(second).not.toBe(first);
    expect(s.cards[iid].zone).toBe("battlefield");
    s = act(s, { type: "concede", player: second });
    expect(s.cards[iid]?.zone ?? "gone").not.toBe("battlefield");
  });
});
