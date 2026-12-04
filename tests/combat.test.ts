import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { addCounters } from "../src/engine/ops.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = ["Walking Ballista", "Blasphemous Act", "Trash for Treasure", "Mind Stone", "Bosh, Iron Golem", "Wurmcoil Engine", "Koth of the Hammer"];
const deck = {
  name: "Deck",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck }], "duel", 7);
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

function fight(s: GameState, attacks: Attack[], blocks: Block[] = []): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks });
  while (s.step !== "main2" && guard-- > 0) {
    if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

/** Bob contrôle Koth (loyauté fixée pour le test). */
function kothFor(s: GameState, loyalty: number): string {
  const koth = take(s, 1, "Koth of the Hammer", "battlefield");
  s.cards[koth].counters.loyalty = loyalty;
  return koth;
}

describe("Attaquer un planeswalker", () => {
  it("les blessures vont au planeswalker, pas à son contrôleur", () => {
    let s = ready();
    const koth = kothFor(s, 10);
    const wurm = take(s, 0, "Wurmcoil Engine", "battlefield");
    const life = s.players[1].life;
    s = fight(s, [{ attacker: wurm, defender: 1, planeswalker: koth }]);
    expect(s.cards[koth].counters.loyalty).toBe(4);
    expect(s.players[1].life).toBe(life);
    expect(s.players[1].commanderDamage[wurm] ?? 0).toBe(0);
    expect(s.players[0].life).toBe(life + 6); // lien de vie
  });

  it("le planeswalker sans loyauté est mis au cimetière", () => {
    let s = ready();
    const koth = kothFor(s, 3);
    const wurm = take(s, 0, "Wurmcoil Engine", "battlefield");
    s = fight(s, [{ attacker: wurm, defender: 1, planeswalker: koth }]);
    expect(s.cards[koth].zone).toBe("graveyard");
  });

  it("le défenseur est déduit du planeswalker et peut bloquer", () => {
    let s = ready();
    const koth = kothFor(s, 5);
    const bosh = take(s, 0, "Bosh, Iron Golem", "battlefield");
    const wall = take(s, 1, "Wurmcoil Engine", "battlefield");
    const life = s.players[1].life;
    // Piétinement : 6 blessures, 6 au bloqueur (létal), rien au-delà.
    s = fight(s, [{ attacker: bosh, defender: 0, planeswalker: koth }], [{ blocker: wall, attacker: bosh }]);
    expect(s.cards[koth].counters.loyalty).toBe(5);
    expect(s.players[1].life).toBe(life + 6); // seulement le lien de vie du bloqueur
  });

  it("piétinement ordinaire : l'excédent au-delà de la loyauté ne va PAS au joueur (702.19b)", () => {
    let s = ready();
    const koth = kothFor(s, 2);
    const bosh = take(s, 0, "Bosh, Iron Golem", "battlefield");
    const life = s.players[1].life;
    s = fight(s, [{ attacker: bosh, defender: 1, planeswalker: koth }]);
    expect(s.cards[koth].zone).toBe("graveyard");
    expect(s.players[1].life).toBe(life);
  });

  it("on ne peut pas attaquer son propre planeswalker", () => {
    const s = ready();
    const koth = take(s, 0, "Koth of the Hammer", "battlefield");
    const wurm = take(s, 0, "Wurmcoil Engine", "battlefield");
    let t = s;
    let guard = 40;
    while (t.pending?.kind !== "declareAttackers" && guard-- > 0) t = act(t, { type: "pass", player: t.priority });
    expect(() => act(t, { type: "declareAttackers", player: 0, attacks: [{ attacker: wurm, defender: 1, planeswalker: koth }] })).toThrow();
  });
});

describe("Changement de zone : un nouvel objet", () => {
  it("une 0/0 tuée avec des marqueurs revient sans marqueur et meurt aussitôt (Trash for Treasure)", () => {
    let s = ready();
    const wb = take(s, 0, "Walking Ballista", "battlefield");
    addCounters(s, wb, "+1/+1", 2);
    const act1 = take(s, 0, "Blasphemous Act", "hand");
    s.players[0].manaPool.R = 9;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: act1 }));
    expect(s.cards[wb].zone).toBe("graveyard");
    expect(s.cards[wb].counters).toEqual({});
    const stone = take(s, 0, "Mind Stone", "battlefield");
    const tt = take(s, 0, "Trash for Treasure", "hand");
    s.players[0].manaPool.R = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: tt, costChoices: [stone], targets: [{ kind: "card", iid: wb }] }));
    expect(s.cards[wb].zone).toBe("graveyard");
    expect(s.cards[wb].counters).toEqual({});
  });

  it("marqueurs, blessures et engagement sont remis à zéro par le déplacement manuel", () => {
    let s = ready();
    const wb = take(s, 0, "Walking Ballista", "battlefield");
    addCounters(s, wb, "+1/+1", 3);
    s.cards[wb].damage = 1;
    s.cards[wb].tapped = true;
    s = act(s, { type: "manualMove", player: 0, iid: wb, to: "graveyard" });
    // Des marqueurs posés à la main sur la carte au cimetière ne la suivent pas non plus.
    s = act(s, { type: "manualCounter", player: 0, iid: wb, counter: "+1/+1", delta: 1 });
    s = act(s, { type: "manualMove", player: 0, iid: wb, to: "battlefield" });
    expect(s.cards[wb].zone).toBe("graveyard");
    expect(s.cards[wb].counters).toEqual({});

    const bosh = take(s, 0, "Bosh, Iron Golem", "battlefield");
    addCounters(s, bosh, "+1/+1", 2);
    s.cards[bosh].damage = 3;
    s.cards[bosh].tapped = true;
    s = act(s, { type: "manualMove", player: 0, iid: bosh, to: "exile" });
    s = act(s, { type: "manualMove", player: 0, iid: bosh, to: "battlefield" });
    expect(s.cards[bosh]).toMatchObject({ zone: "battlefield", counters: {}, damage: 0, tapped: false });
  });
});
