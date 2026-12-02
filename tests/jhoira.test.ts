import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, altModes, applyAction, canCastNow, costReduction, createGame, manaOptions, planAutoTap, planTapAll } from "../src/engine/game.ts";
import { canBlock, keywords } from "../src/engine/characteristics.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Grapeshot",
  "Everflowing Chalice",
  "Helm of Awakening",
  "Crystalline Giant",
  "Arcum's Astrolabe",
  "Vedalken Archmage",
  "Memnite",
  "Stone Spirit",
  "Faithless Looting",
  "Karn, Scion of Urza",
  "Chief Engineer",
  "Prismatic Lens",
  "Herald of Kozilek",
  "Emry, Lurker of the Loch",
  "Ichor Wellspring",
];
const jhoira = {
  name: "Arcades",
  commanders: ["Jhoira, Weatherlight Captain"],
  cards: [{ name: "Mountain", count: 20 }, { name: "Island", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Goldspan Dragon", count: 1 }, { name: "Crystalline Giant", count: 1 }, { name: "Bonecrusher Giant // Stomp", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: jhoira }, { name: "Bob", deck: foe }], "duel", 11);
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

describe("Jhoira et ses cartes", () => {
  it("Grapeshot : tempête, une copie par sort lancé avant", () => {
    let s = ready();
    const mem = take(s, 0, "Memnite", "hand");
    const gs = take(s, 0, "Grapeshot", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: mem }));
    s.players[0].manaPool.R = 2;
    const life = s.players[1].life;
    s = act(s, { type: "cast", player: 0, iid: gs, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(life - 2);
  });

  it("Everflowing Chalice kické deux fois produit {C}{C}", () => {
    let s = ready();
    const ch = take(s, 0, "Everflowing Chalice", "hand");
    s.players[0].manaPool.C = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ch, mode: "kick2" }));
    expect(s.cards[ch].counters.charge).toBe(2);
    expect(manaOptions(cards, s, s.cards[ch]).some((m) => m.colors[0] === "C" && m.amount === 2)).toBe(true);
  });

  it("Helm of Awakening réduit tous les sorts de {1}", () => {
    const s = ready();
    take(s, 0, "Helm of Awakening", "battlefield");
    const arch = take(s, 0, "Vedalken Archmage", "hand");
    take(s, 0, "Island", "battlefield");
    take(s, 0, "Island", "battlefield");
    take(s, 0, "Island", "battlefield");
    expect(planAutoTap(cards, s, 0, arch)).not.toBeNull(); // {2}{U}{U} - 1
  });

  it("Arcum's Astrolabe ({S}) coûte un mana et fait piocher", () => {
    let s = ready();
    const astro = take(s, 0, "Arcum's Astrolabe", "hand");
    s.players[0].manaPool.U = 1;
    // Un mana qui ne vient pas d'une source neige ne paie pas {S}.
    expect(() => act(s, { type: "cast", player: 0, iid: astro })).toThrow();
    s.players[0].snowPool = { U: 1 };
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: astro }));
    expect(s.cards[astro].zone).toBe("battlefield");
    expect(s.players[0].hand.length).toBe(hand); // la carte part, une est piochée
    expect(s.players[0].manaPool.U).toBe(0);
  });

  it("Stone Spirit ne peut pas être bloqué par une créature volante", () => {
    const s = ready();
    const spirit = take(s, 0, "Stone Spirit", "battlefield");
    const giant = take(s, 1, "Crystalline Giant", "battlefield");
    expect(canBlock(cards, s, s.cards[giant], s.cards[spirit])).toBe(true);
    s.cards[giant].counters.flying = 1;
    expect(keywords(cards, s, s.cards[giant])).toContain("Flying");
    expect(canBlock(cards, s, s.cards[giant], s.cards[spirit])).toBe(false);
  });

  it("Faithless Looting se lance en flashback depuis le cimetière", () => {
    const s = ready();
    const fl = take(s, 0, "Faithless Looting", "graveyard");
    expect(altModes(cards, s, 0, s.cards[fl]).map((a) => a.key)).toContain("flashback");
  });

  it("Karn : +1 sépare les deux cartes du dessus", () => {
    let s = ready();
    const karn = take(s, 0, "Karn, Scion of Urza", "battlefield");
    s.cards[karn].counters.loyalty = 5;
    const top = s.players[0].library.slice(0, 2);
    const idx = activatedAbilities(cards, s, s.cards[karn]).findIndex((a) => a.label.startsWith("+1"));
    s = act(s, { type: "activate", player: 0, iid: karn, ability: idx });
    let guard = 10;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: s.pending.player, iids: [top[0]] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[top[0]].zone).toBe("hand");
    expect(s.cards[top[1]].zone).toBe("exile");
    expect(s.cards[top[1]].counters.silver).toBe(1);
  });

  it("Chief Engineer donne la convocation aux artefacts en main", () => {
    const s = ready();
    take(s, 0, "Chief Engineer", "battlefield");
    const ch = take(s, 0, "Everflowing Chalice", "hand");
    expect(activatedAbilities(cards, s, s.cards[ch]).some((a) => a.label.startsWith("Convocation"))).toBe(true);
  });

  it("Prismatic Lens : {1}, {T} donne un mana de la couleur choisie", () => {
    let s = ready();
    const lens = take(s, 0, "Prismatic Lens", "battlefield");
    s.players[0].manaPool.C = 1;
    const idx = activatedAbilities(cards, s, s.cards[lens]).findIndex((a) => a.label.startsWith("{1}"));
    s = act(s, { type: "activate", player: 0, iid: lens, ability: idx });
    let guard = 5;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "chooseMode") s = act(s, { type: "choose", player: 0, mode: 3 });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[0].manaPool.R).toBe(1);
  });
});

describe("réductions de coût", () => {
  it("Herald of Kozilek réduit les artefacts incolores, pas les sorts colorés", () => {
    const s = ready();
    take(s, 0, "Herald of Kozilek", "battlefield");
    const chalice = take(s, 0, "Everflowing Chalice", "hand");
    const prism = take(s, 0, "Arcum's Astrolabe", "hand");
    const arch = take(s, 0, "Vedalken Archmage", "hand");
    expect(costReduction(cards, s, 0, s.cards[chalice])).toBe(1);
    expect(costReduction(cards, s, 0, s.cards[prism])).toBe(1);
    expect(costReduction(cards, s, 0, s.cards[arch])).toBe(0);
  });
});

describe("tout engager pour du mana", () => {
  it("engage terrains et artefacts à mana, en répartissant les couleurs, sans sacrifice", () => {
    let s = ready();
    take(s, 0, "Island", "battlefield");
    take(s, 0, "Mountain", "battlefield");
    const ch = take(s, 0, "Everflowing Chalice", "battlefield");
    s.cards[ch].counters.charge = 2;
    const giant = take(s, 0, "Crystalline Giant", "battlefield");
    const plan = planTapAll(cards, s, 0);
    expect(plan.map((p) => p.iid)).not.toContain(giant);
    for (const t of plan) s = act(s, { type: "tapForMana", player: 0, iid: t.iid, color: t.color });
    const pool = s.players[0].manaPool;
    expect(pool.U + pool.R + pool.C).toBe(4);
    expect(pool.C).toBe(2);
  });
});

describe("Emry, Lurker of the Loch", () => {
  it("l'artefact reste jouable depuis le cimetière en phase principale 2", () => {
    let s = ready();
    const emry = take(s, 0, "Emry, Lurker of the Loch", "battlefield");
    const well = take(s, 0, "Ichor Wellspring", "graveyard");
    s = act(s, { type: "activate", player: 0, iid: emry, ability: 0, targets: [{ kind: "card", iid: well }] });
    s = resolveAll(s);
    expect(canCastNow(cards, s, 0, s.cards[well])).toBe(true);
    s = fight(s, []);
    expect(s.step).toBe("main2");
    expect(canCastNow(cards, s, 0, s.cards[well])).toBe(true);
  });
});
