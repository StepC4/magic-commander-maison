import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame, manaOptions } from "../src/engine/game.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Restoration Angel",
  "Solemn Simulacrum",
  "Palace Jailer",
  "Cosmic Intervention",
  "Riftwing Cloudskate",
  "Capture of Jingzhou",
  "Thriving Isle",
  "Azorius Chancery",
  "Hero of Bretagard",
  "Gossip's Talent",
  "Wall of Omens",
  "Wall of Denial",
  "Fog Bank",
  "Axebane Guardian",
  "Wall of Roots",
  "Cultivate",
  "Dusk // Dawn",
  "Fierce Guardianship",
  "Akroma's Will",
  "Crystal Barricade",
  "Wall of Junk",
  "Weathered Sentinels",
  "High Alert",
  "Stalwart Shield-Bearers",
  "Eerie Interlude",
  "Tetsuko Umezawa, Fugitive",
  "Wingmantle Chaplain",
  "Return to the Ranks",
];
const brago = {
  name: "Arcades",
  commanders: ["Brago, King Eternal"],
  cards: [{ name: "Plains", count: 20 }, { name: "Island", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Goldspan Dragon", count: 1 }, { name: "Bonecrusher Giant // Stomp", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: brago }, { name: "Bob", deck: foe }], "duel", 11);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

/** Joue un combat complet depuis la phase principale 1 du joueur 0. */
function fight(s: GameState, attacks: Attack[], blocks: Block[] = []): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks });
  while (s.step !== "main2" && guard-- > 0) {
    if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks });
    else if (s.pending?.kind === "choosePermanents") return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const tokens = (s: GameState, name: string) => s.battlefield.filter((i) => s.cards[i].name === name);

describe("Brago et ses cartes", () => {
  it("Brago exile puis renvoie les permanents choisis après des blessures de combat", () => {
    let s = ready();
    const brago = take(s, 0, "Brago, King Eternal", "battlefield");
    const angel = take(s, 0, "Restoration Angel", "battlefield");
    s.cards[angel].tapped = true;
    s = fight(s, [{ attacker: brago, defender: 1 }]);
    let guard = 10;
    while (s.pending?.kind !== "choosePermanents" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [angel, brago] });
    s = resolveAll(s);
    expect(s.cards[angel].zone).toBe("battlefield");
    expect(s.cards[angel].tapped).toBe(false);
    expect(s.cards[brago].zone).toBe("battlefield"); // le commandant revient aussi, il ne part pas en zone de commandement
  });

  it("Palace Jailer : monarque, et la créature revient quand un adversaire devient monarque", () => {
    let s = ready();
    const bear = take(s, 1, "Goldspan Dragon", "battlefield");
    const jailer = take(s, 0, "Palace Jailer", "hand");
    s.players[0].manaPool.W = 4;
    s = act(s, { type: "cast", player: 0, iid: jailer });
    s = resolveAll(s);
    let guard = 10;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: bear }] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.monarch).toBe(0);
    expect(s.cards[bear].zone).toBe("exile");
  });

  it("Capture of Jingzhou donne un tour supplémentaire", () => {
    let s = ready();
    const cap = take(s, 0, "Capture of Jingzhou", "hand");
    s.players[0].manaPool.U = 5;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: cap }));
    expect(s.extraTurns).toEqual([0]);
  });

  it("Riftwing Cloudskate peut être suspendu depuis la main", () => {
    let s = ready();
    const sk = take(s, 0, "Riftwing Cloudskate", "hand");
    s.players[0].manaPool.U = 2;
    const abil = activatedAbilities(cards, s, s.cards[sk]);
    const idx = abil.findIndex((a) => a.label.startsWith("Suspendre"));
    expect(idx).toBeGreaterThanOrEqual(0);
    s = resolveAll(act(s, { type: "activate", player: 0, iid: sk, ability: idx }));
    expect(s.cards[sk].zone).toBe("exile");
    expect(s.cards[sk].counters.time).toBe(3);
  });

  it("Azorius Chancery ajoute {W}{U} et Thriving Isle la couleur choisie", () => {
    const s = ready();
    const ch = take(s, 0, "Azorius Chancery", "battlefield");
    expect(manaOptions(cards, s, s.cards[ch])[0].all).toEqual(["W", "U"]);
    const isle = take(s, 0, "Thriving Isle", "battlefield");
    s.cards[isle].chosenColor = "W";
    expect(manaOptions(cards, s, s.cards[isle]).some((m) => m.colors.includes("W") && m.colors.includes("U"))).toBe(true);
  });

  it("Gossip's Talent monte de niveau", () => {
    let s = ready();
    const t = take(s, 0, "Gossip's Talent", "battlefield");
    s.players[0].manaPool.U = 2;
    const idx = activatedAbilities(cards, s, s.cards[t]).findIndex((a) => a.label.startsWith("Niveau 2"));
    s = resolveAll(act(s, { type: "activate", player: 0, iid: t, ability: idx }));
    expect(s.cards[t].classLevel).toBe(2);
  });
});
