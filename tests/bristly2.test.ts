import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, altModes, applyAction, createGame, landLimit, manaOptions } from "../src/engine/game.ts";
import { hasKeyword, power } from "../src/engine/characteristics.ts";
import "../src/engine/cards/index.ts";
import { addCounters } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Avenger of Zendikar",
  "Azusa, Lost but Seeking",
  "Blizzard Brawl",
  "Branching Evolution",
  "Brokers Hideout",
  "Bushwhack",
  "Castle Garenbrig",
  "Defiler of Vigor",
  "Disciple of Freyalise // Garden of Freyalise",
  "Dr. Joseph M'Benga",
  "Evendo, Waking Haven",
  "Evolution Witness",
  "Exploration",
  "Finale of Devastation",
  "Gyre Sage",
  "Pelt Collector",
  "Mightform Harmonizer",
  "Rishkar, Peema Renegade",
  "Hexhaven Invigorator",
  "Tireless Provisioner",
  "Ancient Greenwarden",
  "Llanowar Elves",
  "Craterhoof Behemoth",
];
const me = { name: "Me", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Lightning Bolt", count: 1 }] };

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

describe("cartes Bristly Bill ajoutées", () => {
  it("Branching Evolution et Dr. Joseph M'Benga doublent les marqueurs", () => {
    const s = ready();
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Branching Evolution", "battlefield");
    addCounters(s, elf, "+1/+1", 1);
    expect(s.cards[elf].counters["+1/+1"]).toBe(2);
    addCounters(s, elf, "charge", 1);
    expect(s.cards[elf].counters.charge).toBe(1); // Branching Evolution : seulement les +1/+1
    take(s, 0, "Dr. Joseph M'Benga", "battlefield");
    addCounters(s, elf, "+1/+1", 1);
    expect(s.cards[elf].counters["+1/+1"]).toBe(6);
    addCounters(s, elf, "charge", 1);
    expect(s.cards[elf].counters.charge).toBe(3);
    // Défense talismanique pour les autres créatures avec des marqueurs.
    expect(hasKeyword(cards, s, s.cards[elf], "Hexproof")).toBe(true);
  });

  it("Azusa et Exploration : trois terrains de plus par tour", () => {
    const s = ready();
    expect(landLimit(cards, s, 0)).toBe(1);
    take(s, 0, "Azusa, Lost but Seeking", "battlefield");
    take(s, 0, "Exploration", "battlefield");
    expect(landLimit(cards, s, 0)).toBe(4);
  });

  it("Gyre Sage et Rishkar : mana des créatures à marqueurs", () => {
    const s = ready();
    const sage = take(s, 0, "Gyre Sage", "battlefield");
    expect(manaOptions(cards, s, s.cards[sage])).toEqual([]);
    s.cards[sage].counters["+1/+1"] = 3;
    expect(manaOptions(cards, s, s.cards[sage])).toContainEqual({ colors: ["G"], amount: 3 });
    const elf = take(s, 0, "Pelt Collector", "battlefield");
    expect(manaOptions(cards, s, s.cards[elf])).toEqual([]);
    take(s, 0, "Rishkar, Peema Renegade", "battlefield");
    expect(manaOptions(cards, s, s.cards[elf])).toEqual([]);
    s.cards[elf].counters["+1/+1"] = 1;
    expect(manaOptions(cards, s, s.cards[elf])).toContainEqual({ colors: ["G"], amount: 1 });
  });

  it("Castle Garenbrig : six {G} pour un sort de créature, pas pour un autre sort", () => {
    let s = ready();
    take(s, 0, "Forest", "battlefield");
    const castle = take(s, 0, "Castle Garenbrig", "battlefield");
    s.players[0].manaPool.G = 4;
    s = act(s, { type: "activate", player: 0, iid: castle, ability: abilityIndex(s, castle, "{2}{G}{G}") });
    expect(s.players[0].restricted).toEqual([{ color: "G", n: 6, only: "creatureOrAbility" }]);
    const expl = take(s, 0, "Exploration", "hand");
    expect(() => act(s, { type: "cast", player: 0, iid: expl })).toThrow();
    const avenger = take(s, 0, "Avenger of Zendikar", "hand");
    s.players[0].manaPool.G = 1;
    s = act(s, { type: "cast", player: 0, iid: avenger });
    expect(s.cards[avenger].zone).toBe("stack");
    expect(s.players[0].restricted).toEqual([]);
  });

  it("Avenger of Zendikar : une Plante par terrain, puis des marqueurs à l'atterrissage", () => {
    let s = ready();
    take(s, 0, "Forest", "battlefield");
    take(s, 0, "Forest", "battlefield");
    const avenger = take(s, 0, "Avenger of Zendikar", "hand");
    s.players[0].manaPool.G = 7;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: avenger }));
    expect(mine(s, "Plant")).toHaveLength(2);
    const forest = take(s, 0, "Forest", "hand");
    s = act(s, { type: "playLand", player: 0, iid: forest });
    s = resolveAll(s);
    // Bristly Bill n'est pas en jeu : seule la capacité d'Avenger se déclenche, puis on demande (« you may »).
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(mine(s, "Plant").every((p) => p.counters["+1/+1"] === 1)).toBe(true);
  });

  it("Defiler of Vigor : payer 2 PV pour {G} de moins, puis un marqueur sur chaque créature", () => {
    let s = ready();
    take(s, 0, "Defiler of Vigor", "battlefield");
    const pelt = take(s, 0, "Pelt Collector", "hand");
    expect(altModes(cards, s, 0, s.cards[pelt]).map((a) => a.key)).toContain("defiler");
    const life = s.players[0].life;
    s = act(s, { type: "cast", player: 0, iid: pelt, mode: "defiler" });
    expect(s.players[0].life).toBe(life - 2);
    s = resolveAll(s);
    expect(s.cards[pelt].zone).toBe("battlefield");
    expect(mine(s, "Defiler of Vigor")[0].counters["+1/+1"]).toBe(1);
  });

  it("Ancient Greenwarden : l'atterrissage se déclenche deux fois, terrains depuis le cimetière", () => {
    let s = ready();
    take(s, 0, "Ancient Greenwarden", "battlefield");
    take(s, 0, "Tireless Provisioner", "battlefield");
    const forest = take(s, 0, "Forest", "graveyard");
    s = act(s, { type: "playLand", player: 0, iid: forest });
    expect(s.cards[forest].zone).toBe("battlefield");
    s = resolveAll(s);
    let guard = 4;
    while (s.pending?.kind === "chooseMode" && guard-- > 0) s = resolveAll(act(s, { type: "choose", player: 0, mode: 1 }));
    expect(mine(s, "Treasure")).toHaveLength(2);
  });

  it("Evendo : station puis 12+ (un {G} par créature)", () => {
    let s = ready();
    const evendo = take(s, 0, "Evendo, Waking Haven", "battlefield");
    const hoof = take(s, 0, "Craterhoof Behemoth", "battlefield");
    take(s, 0, "Llanowar Elves", "battlefield");
    const mana = abilityIndex(s, evendo, "12+");
    s.players[0].manaPool.G = 1;
    expect(() => act(s, { type: "activate", player: 0, iid: evendo, ability: mana })).toThrow();
    s = act(s, { type: "activate", player: 0, iid: evendo, ability: abilityIndex(s, evendo, "Station"), costChoices: [hoof] });
    s = resolveAll(s);
    expect(s.cards[hoof].tapped).toBe(true);
    expect(s.cards[evendo].counters.charge).toBe(5);
    s.cards[evendo].counters.charge = 12;
    s = act(s, { type: "activate", player: 0, iid: evendo, ability: mana });
    expect(s.players[0].manaPool.G).toBe(2); // Craterhoof, Llanowar Elves (Bristly Bill est en zone de commandement)
  });

  it("Bushwhack : mode combat", () => {
    let s = ready();
    const hoof = take(s, 0, "Craterhoof Behemoth", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const bw = take(s, 0, "Bushwhack", "hand");
    s.players[0].manaPool.G = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bw, mode: "fight", targets: [{ kind: "card", iid: hoof }, { kind: "card", iid: dragon }] }));
    expect(s.cards[dragon].zone).toBe("graveyard");
    expect(s.cards[hoof].damage).toBe(4);
  });

  it("Finale of Devastation : une créature depuis le cimetière", () => {
    let s = ready();
    const pelt = take(s, 0, "Pelt Collector", "graveyard");
    const finale = take(s, 0, "Finale of Devastation", "hand");
    s.players[0].manaPool.G = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: finale, x: 1 }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [pelt] });
    expect(s.cards[pelt].zone).toBe("battlefield");
  });

  it("Evolution Witness : adaptation 2 ramène un permanent du cimetière", () => {
    let s = ready();
    const witness = take(s, 0, "Evolution Witness", "battlefield");
    const expl = take(s, 0, "Exploration", "graveyard");
    s.players[0].manaPool.G = 2;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: witness, ability: abilityIndex(s, witness, "{1}{G}") }));
    expect(s.cards[witness].counters["+1/+1"]).toBe(2);
    expect(s.pending?.kind).toBe("triggerTargets");
    s = resolveAll(act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: expl }] }));
    expect(s.cards[expl].zone).toBe("hand");
  });

  it("Mightform Harmonizer : l'atterrissage double la force", () => {
    let s = ready();
    take(s, 0, "Mightform Harmonizer", "battlefield");
    const hoof = take(s, 0, "Craterhoof Behemoth", "battlefield");
    s = act(s, { type: "playLand", player: 0, iid: take(s, 0, "Forest", "hand") });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = resolveAll(act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: hoof }] }));
    expect(power(cards, s, s.cards[hoof])).toBe(10);
  });

  it("Pelt Collector et Gyre Sage (évolution) : une créature plus forte arrive", () => {
    let s = ready();
    const pelt = take(s, 0, "Pelt Collector", "battlefield");
    const sage = take(s, 0, "Gyre Sage", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "hand");
    s.players[0].manaPool.G = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: elf }));
    // Llanowar Elves (1/1) n'est pas plus forte : rien.
    expect(s.cards[pelt].counters["+1/+1"] ?? 0).toBe(0);
    expect(s.cards[sage].counters["+1/+1"] ?? 0).toBe(0);
    const hex = take(s, 0, "Hexhaven Invigorator", "hand");
    s.players[0].manaPool.G = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: hex }));
    expect(s.cards[pelt].counters["+1/+1"]).toBe(1);
    expect(s.cards[sage].counters["+1/+1"]).toBe(1);
  });

  it("Hexhaven Invigorator : des blessures permettent de chercher autant de terrains", () => {
    let s = ready();
    const hex = take(s, 0, "Hexhaven Invigorator", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: hex }] }));
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.pending?.kind).toBe("search");
    if (s.pending?.kind === "search") expect(s.pending.max).toBe(3);
  });
});
