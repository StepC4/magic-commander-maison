import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame, manaOptions } from "../src/engine/game.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import "../src/engine/cards/index.ts";
import { addCounters } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Incubation Druid",
  "Inspiring Call",
  "Jadzia Dax, Living Legacy",
  "Kenrith's Transformation",
  "Lotus Field",
  "Mossborn Hydra",
  "Necklace of Girion",
  "Nissa, Who Shakes the World",
  "Nykthos, Shrine to Nyx",
  "Ornery Tumblewagg",
  "Overwhelming Stampede",
  "Ramunap Excavator",
  "Riveteers Overlook",
  "Roiling Canopy",
  "Scute Swarm",
  "Season of Gathering",
  "Shifting Woodland",
  "Terrasymbiosis",
  "The Earth Crystal",
  "Tribute to the World Tree",
  "Vorinclex, Monstrous Raider",
  "Llanowar Elves",
  "Craterhoof Behemoth",
  "Homing Sliver",
  "Blade Sliver",
];
const me = { name: "Me", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Snow-Covered Forest", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Lightning Bolt", count: 1 }, { name: "Mossborn Hydra", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  // Main sans terrains pour des tests prévisibles.
  for (const iid of [...s.players[0].hand]) {
    s.players[0].hand.splice(s.players[0].hand.indexOf(iid), 1);
    s.players[0].library.push(iid);
    s.cards[iid].zone = "library";
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard" | "library"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else if (to === "library") p.library.unshift(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 30;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

const abilityIndex = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));
const mine = (s: GameState, name: string) => Object.values(s.cards).filter((c) => c.name === name && c.controller === 0 && c.zone === "battlefield");

describe("liste Bristly Bill complète", () => {
  it("Vorinclex : double les marqueurs que je pose, divise par deux ceux des adversaires", () => {
    const s = ready();
    take(s, 0, "Vorinclex, Monstrous Raider", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    addCounters(s, elf, "+1/+1", 1);
    expect(s.cards[elf].counters["+1/+1"]).toBe(2);
    const hydra = take(s, 1, "Mossborn Hydra", "battlefield");
    addCounters(s, hydra, "+1/+1", 3);
    expect(s.cards[hydra].counters["+1/+1"]).toBe(1);
  });

  it("Vorinclex : un planeswalker arrive avec deux fois sa loyauté, +1 en donne 2", () => {
    let s = ready();
    take(s, 0, "Vorinclex, Monstrous Raider", "battlefield");
    const nissa = take(s, 0, "Nissa, Who Shakes the World", "hand");
    s.players[0].manaPool.G = 5;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: nissa }));
    expect(s.cards[nissa].counters.loyalty).toBe(10);
    s = act(s, { type: "activate", player: 0, iid: nissa, ability: abilityIndex(s, nissa, "+1") });
    expect(s.cards[nissa].counters.loyalty).toBe(12);
  });

  it("Nissa : une Forêt engagée donne {G}{G}, le +1 anime un terrain", () => {
    let s = ready();
    const nissa = take(s, 0, "Nissa, Who Shakes the World", "battlefield");
    s.cards[nissa].counters.loyalty = 5;
    const forest = take(s, 0, "Snow-Covered Forest", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: forest, color: "G" });
    expect(s.players[0].manaPool.G).toBe(2);
    s = act(s, { type: "activate", player: 0, iid: nissa, ability: abilityIndex(s, nissa, "+1") });
    s = resolveAll(act(s, { type: "choose", player: 0, iids: [forest] })); // la cible se choisit avant de payer
    expect(s.cards[forest].tapped).toBe(false);
    expect(isCreature(cardData(cards, s.cards[forest]))).toBe(true);
    expect(power(cards, s, s.cards[forest])).toBe(3);
    expect(hasKeyword(cards, s, s.cards[forest], "Haste")).toBe(true);
  });

  it("The Earth Crystal : sorts verts {1} de moins, marqueurs +1/+1 doublés", () => {
    let s = ready();
    take(s, 0, "The Earth Crystal", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    addCounters(s, elf, "+1/+1", 1);
    expect(s.cards[elf].counters["+1/+1"]).toBe(2);
    const hydra = take(s, 0, "Mossborn Hydra", "hand");
    s.players[0].manaPool.G = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: hydra }));
    expect(s.cards[hydra].zone).toBe("battlefield");
    expect(s.cards[hydra].counters["+1/+1"]).toBe(2); // arrive avec un marqueur, doublé
  });

  it("Mossborn Hydra : l'atterrissage double ses marqueurs", () => {
    let s = ready();
    const hydra = take(s, 0, "Mossborn Hydra", "battlefield");
    s.cards[hydra].counters["+1/+1"] = 3;
    s = resolveAll(act(s, { type: "playLand", player: 0, iid: take(s, 0, "Snow-Covered Forest", "hand") }));
    expect(s.cards[hydra].counters["+1/+1"]).toBe(6);
  });

  it("Scute Swarm : un Insecte, puis des copies avec six terrains", () => {
    let s = ready();
    take(s, 0, "Scute Swarm", "battlefield");
    s = resolveAll(act(s, { type: "playLand", player: 0, iid: take(s, 0, "Snow-Covered Forest", "hand") }));
    expect(mine(s, "Insect")).toHaveLength(1);
    s.players[0].landsPlayed = 0;
    for (let k = 0; k < 5; k++) take(s, 0, "Snow-Covered Forest", "battlefield");
    s = resolveAll(act(s, { type: "playLand", player: 0, iid: take(s, 0, "Snow-Covered Forest", "hand") }));
    expect(mine(s, "Scute Swarm")).toHaveLength(2);
  });

  it("Incubation Druid : trois manas avec un marqueur +1/+1", () => {
    const s = ready();
    take(s, 0, "Snow-Covered Forest", "battlefield");
    const druid = take(s, 0, "Incubation Druid", "battlefield");
    expect(manaOptions(cards, s, s.cards[druid])).toContainEqual({ colors: ["G"], amount: 1 });
    s.cards[druid].counters["+1/+1"] = 1;
    expect(manaOptions(cards, s, s.cards[druid])).toContainEqual({ colors: ["G"], amount: 3 });
  });

  it("Lotus Field : sacrifie deux terrains, puis trois manas d'une couleur", () => {
    let s = ready();
    const a = take(s, 0, "Snow-Covered Forest", "battlefield");
    const b = take(s, 0, "Snow-Covered Forest", "battlefield");
    const lotus = take(s, 0, "Lotus Field", "hand");
    s = resolveAll(act(s, { type: "playLand", player: 0, iid: lotus }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [a, b] });
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[lotus].tapped).toBe(true);
    expect(manaOptions(cards, s, s.cards[lotus])).toContainEqual({ colors: ["W", "U", "B", "R", "G"], amount: 3 });
  });

  it("Nykthos : mana égal à la dévotion", () => {
    let s = ready();
    const nyk = take(s, 0, "Nykthos, Shrine to Nyx", "battlefield");
    take(s, 0, "Incubation Druid", "battlefield"); // {1}{G}
    take(s, 0, "The Earth Crystal", "battlefield"); // {2}{G}{G}
    s.players[0].manaPool.C = 2;
    s = act(s, { type: "activate", player: 0, iid: nyk, ability: abilityIndex(s, nyk, "{2}") });
    s = act(s, { type: "choose", player: 0, mode: 4 });
    expect(s.players[0].manaPool.G).toBe(3);
  });

  it("Kenrith's Transformation : un Élan vert 3/3 sans capacités, et on pioche", () => {
    let s = ready();
    const hoof = take(s, 0, "Craterhoof Behemoth", "battlefield");
    const kt = take(s, 0, "Kenrith's Transformation", "hand");
    const hand = s.players[0].hand.length;
    s.players[0].manaPool.G = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: kt, targets: [{ kind: "card", iid: hoof }] }));
    expect(power(cards, s, s.cards[hoof])).toBe(3);
    expect(toughness(cards, s, s.cards[hoof])).toBe(3);
    expect(hasKeyword(cards, s, s.cards[hoof], "Haste")).toBe(false);
    expect(cardData(cards, s.cards[hoof]).typeLine).toContain("Elk");
    expect(s.players[0].hand.length).toBe(hand); // la carte lancée, puis une piochée
  });

  it("Ornery Tumblewagg : selle 2 avec plusieurs créatures, puis double à l'attaque", () => {
    let s = ready();
    const wagg = take(s, 0, "Ornery Tumblewagg", "battlefield");
    const e1 = take(s, 0, "Llanowar Elves", "battlefield");
    const e2 = take(s, 0, "Incubation Druid", "battlefield");
    const saddle = abilityIndex(s, wagg, "Selle");
    expect(() => act(s, { type: "activate", player: 0, iid: wagg, ability: saddle, costChoices: [e1] })).toThrow();
    s.cards[e2].counters["+1/+1"] = 1;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: wagg, ability: saddle, costChoices: [e1, e2] }));
    expect(s.cards[wagg].grants).toContain("Saddled");
  });

  it("Season of Gathering : deux fois le mode 1, puis le mode 3", () => {
    let s = ready();
    const hoof = take(s, 0, "Craterhoof Behemoth", "battlefield");
    const season = take(s, 0, "Season of Gathering", "hand");
    s.players[0].manaPool.G = 6;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: season }));
    s = act(s, { type: "choose", player: 0, mode: 0 });
    s = act(s, { type: "choose", player: 0, mode: 0 });
    s = act(s, { type: "choose", player: 0, mode: 2 }); // 5 {P} utilisés
    const hand = s.players[0].hand.length;
    s = act(s, { type: "choose", player: 0, iids: [hoof] });
    s = act(s, { type: "choose", player: 0, iids: [hoof] });
    expect(s.cards[hoof].counters["+1/+1"]).toBe(2);
    expect(s.players[0].hand.length).toBe(hand + 7);
  });

  it("Tribute to the World Tree et Terrasymbiosis", () => {
    let s = ready();
    take(s, 0, "Tribute to the World Tree", "battlefield");
    take(s, 0, "Terrasymbiosis", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "hand");
    s.players[0].manaPool.G = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: elf }));
    expect(s.cards[elf].counters["+1/+1"]).toBe(2);
    expect(s.pending?.kind).toBe("yesNo");
    const hand = s.players[0].hand.length;
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.players[0].hand.length).toBe(hand + 2);
  });

  it("Jadzia Dax : au début de la phase principale, un marqueur puis {G} par marqueur", () => {
    let s = ready();
    const jadzia = take(s, 0, "Jadzia Dax, Living Legacy", "battlefield");
    // Tour suivant de l'adversaire, puis retour à notre phase principale.
    let guard = 80;
    s = act(s, { type: "pass", player: s.priority });
    while ((s.activePlayer !== 0 || s.step !== "main1" || !s.stack.length) && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else if (s.pending) throw new Error(`choix inattendu : ${s.pending.kind} ${JSON.stringify((s.pending as { prompt?: string }).prompt)}`);
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.stack.map((x) => x.name)).toEqual(["Jadzia Dax, Living Legacy"]);
    s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[jadzia].counters["+1/+1"]).toBe(1);
    expect(s.players[0].manaPool.G).toBe(1);
  });

  it("Slivercycling : Homing Sliver se cycle depuis la main, et donne la capacité aux autres Slivers", () => {
    let s = ready();
    const homing = take(s, 0, "Homing Sliver", "hand");
    const idx = abilityIndex(s, homing, "Slivercyclage");
    expect(idx).toBeGreaterThanOrEqual(0);
    s.players[0].manaPool.C = 3;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: homing, ability: idx }));
    expect(s.cards[homing].zone).toBe("graveyard");
    expect(s.pending?.kind).toBe("search");
    // Avec Homing Sliver en jeu : les autres Slivers en main ont le slivercyclage, une seule fois.
    s = ready();
    take(s, 0, "Homing Sliver", "battlefield");
    const blade = take(s, 0, "Blade Sliver", "hand");
    expect(activatedAbilities(cards, s, s.cards[blade]).filter((a) => a.label.startsWith("Slivercyclage"))).toHaveLength(1);
  });
});
