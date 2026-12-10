import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import { autoAction, passKey, shouldAutoPass } from "../src/engine/autoPass.ts";
import type { Action, GameState } from "../src/engine/types.ts";

// Longues piles de déclenchements identiques (Mesmeric Orb…) : après une passe sur la première,
// les suivantes passent d'elles-mêmes tant que le joueur n'a rien de neuf pour répondre.
// Situation simulée directement (pas de partie complète).

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = {
  name: "Deck",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Mesmeric Orb", count: 1 }],
};

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield", tapped = false): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    inst.tapped = tapped;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Entretien de Bob : quatre déclenchements de Mesmeric Orb (Alice) sur la pile ; Bob a Lightning Bolt et du mana. */
function orbPile(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck }], "duel", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) for (const iid of [...p.hand]) {
    p.hand.splice(p.hand.indexOf(iid), 1);
    p.library.push(iid);
    s.cards[iid].zone = "library";
  }
  take(s, 0, "Mesmeric Orb", "battlefield");
  take(s, 1, "Lightning Bolt", "hand");
  for (let i = 0; i < 4; i++) take(s, 1, "Mountain", "battlefield", true);
  guard = 60;
  while (!(s.activePlayer === 1 && s.stack.length) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

/** Comme l'interface : on joue les passes automatiques en retenant celles du joueur. */
function run(s: GameState, autoStops: boolean, isAi: (p: number) => boolean, passed: Set<string>): GameState {
  let guard = 100;
  for (let a = autoAction(cards, s, autoStops, isAi, passed); a && guard-- > 0; a = autoAction(cards, s, autoStops, isAi, passed)) s = act(s, a);
  return s;
}
function pass(s: GameState, passed: Set<string>): GameState {
  const key = passKey(s, s.priority);
  if (key) passed.add(key);
  return act(s, { type: "pass", player: s.priority });
}

describe("piles de déclenchements identiques", () => {
  it("Bob s'arrête sur le premier déclenchement de Mesmeric Orb, puis les suivants passent seuls", () => {
    let s = orbPile();
    expect(s.stack.length).toBe(4);
    expect(s.stack.every((x) => x.name === "Mesmeric Orb")).toBe(true);
    expect(s.priority).toBe(1);
    // Bob peut répondre (Lightning Bolt) : les arrêts automatiques le laissent décider.
    expect(shouldAutoPass(cards, s)).toBe(false);
    const passed = new Set<string>();
    expect(autoAction(cards, s, true, () => false, passed)).toBeNull();
    s = pass(s, passed);
    s = run(s, true, () => false, passed);
    // Alice (contrôleur) passe, le premier se résout ; Bob retrouve la même situation : on passe pour lui.
    expect(s.stack.length).toBe(0);
    expect(s.players[1].hand.some((iid) => s.cards[iid].name === "Lightning Bolt")).toBe(true);
  });

  it("sans arrêts automatiques, un humain garde la main à chaque déclenchement ; l'ordinateur enchaîne", () => {
    const passed = new Set<string>();
    let s = pass(orbPile(), passed);
    s = act(s, { type: "pass", player: s.priority });
    expect(s.stack.length).toBe(3);
    expect(s.priority).toBe(1);
    expect(autoAction(cards, s, false, () => false, passed)).toBeNull();
    expect(autoAction(cards, s, false, (p) => p === 1, passed)).toEqual({ type: "pass", player: 1 });
  });

  it("une nouvelle ressource (carte en main, mana) redonne la main au joueur", () => {
    const passed = new Set<string>();
    let s = pass(orbPile(), passed);
    s = act(s, { type: "pass", player: s.priority });
    const same = passKey(s, 1);
    expect(passed.has(same!)).toBe(true);
    const drawn = structuredClone(s);
    take(drawn, 1, "Mountain", "hand");
    expect(passed.has(passKey(drawn, 1)!)).toBe(false);
    const pool = structuredClone(s);
    pool.players[1].manaPool.R += 1;
    expect(passed.has(passKey(pool, 1)!)).toBe(false);
    const tapped = structuredClone(s);
    tapped.cards[tapped.battlefield.find((i) => tapped.cards[i].controller === 1 && !tapped.cards[i].tapped)!].tapped = true;
    expect(passed.has(passKey(tapped, 1)!)).toBe(false);
  });

  it("pas de signature pour un sort ni pour sa propre capacité", () => {
    const s = orbPile();
    expect(passKey(s, 0)).toBeNull();
    const spell = structuredClone(s);
    const top = spell.stack[spell.stack.length - 1];
    delete top.ability;
    expect(passKey(spell, 1)).toBeNull();
  });

  it("« Répondre à la prochaine occasion » : Bob garde la main au prochain déclenchement, puis le défilement reprend", () => {
    const passed = new Set<string>();
    let s = pass(orbPile(), passed);
    // Alice a la priorité ; Bob demande la main pour la prochaine fois.
    s = act(s, { type: "stopAtNext", player: 1, on: true });
    s = run(s, true, () => false, passed);
    expect(s.stack.length).toBe(3);
    expect(s.priority).toBe(1);
    expect(autoAction(cards, s, true, () => false, passed)).toBeNull();
    // Il passe lui-même : la demande est faite, les suivants défilent de nouveau.
    s = pass(s, passed);
    expect(s.stopNext).toBeUndefined();
    s = run(s, true, () => false, passed);
    expect(s.stack.length).toBe(0);
  });

  it("« Répondre à la prochaine occasion » l'emporte aussi sur « passer jusqu'à mon prochain tour »", () => {
    let s = orbPile();
    s = act(s, { type: "passUntilMyTurn", player: 1, on: true });
    s = act(s, { type: "pass", player: 1 });
    s = act(s, { type: "stopAtNext", player: 1, on: true });
    s = run(s, true, () => false, new Set());
    expect(s.priority).toBe(1);
    expect(s.stack.length).toBe(3);
  });
});
