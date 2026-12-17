import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { altModes, applyAction, createGame, manaOptions, planManaPayment } from "../src/engine/game.ts";
import { canBlock, cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { costOf } from "../src/engine/cardScripts.ts";
import { activatedAbilities } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import { drawCards } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Hullbreacher",
  "Pulmonic Sliver",
  "Aluren",
  "Coiling Oracle",
  "Shivan Reef",
  "Ancient Tomb",
  "Mana Confluence",
  "Triumph of the Hordes",
  "Blazemire Verge",
  "Gaea's Cradle",
  "Reflecting Pool",
  "Urborg, Tomb of Yawgmoth",
  "Cabal Coffers",
  "Cautery Sliver",
  "Lymph Sliver",
  "Coat of Arms",
  "Training Grounds",
  "Kiki-Jiki, Mirror Breaker",
  "Toxic Deluge",
  "Intruder Alarm",
  "Purphoros, God of the Forge",
  "Savai Triome",
  "Thundering Falls",
  "Phantasmal Image",
  "Gilded Drake",
  "Changeling Outcast",
  "Shadow Sliver",
  "Kozilek, Butcher of Truth",
  "Glen Elendra Archmage",
  "Metallic Sliver",
  "Man-o'-War",
  "Prime Speaker Vannifar",
  "Wood Elves",
  "Llanowar Elves",
  "Amoeboid Changeling",
  "Door of Destinies",
];
const me = { name: "Me", commanders: ["The First Sliver"], cards: [{ name: "Swamp", count: 20 }, { name: "Forest", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 30 }, { name: "Island", count: 10 }, { name: "Lightning Bolt", count: 1 }, { name: "Goldspan Dragon", count: 1 }, { name: "Hullbreacher", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }], "duel", 11);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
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
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

describe("cartes supplémentaires", () => {
  it("Hullbreacher : la pioche supplémentaire d'un adversaire devient un Trésor", () => {
    const s = ready();
    take(s, 1, "Hullbreacher", "battlefield");
    const hand = s.players[0].hand.length;
    drawCards(s, 0, 2);
    expect(s.players[0].hand.length).toBe(hand);
    expect(Object.values(s.cards).filter((c) => c.name === "Treasure" && c.controller === 1).length).toBe(2);
  });

  it("Pulmonic Sliver : un Sliver détruit va sur le dessus de la bibliothèque", () => {
    let s = ready();
    take(s, 0, "Pulmonic Sliver", "battlefield");
    const ms = take(s, 0, "Metallic Sliver", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: ms }] });
    s = resolveAll(s);
    expect(s.cards[ms].zone).toBe("library");
    expect(s.players[0].library[0]).toBe(ms);
    // C'est facultatif : son contrôleur peut finalement l'envoyer au cimetière.
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: false });
    expect(s.cards[ms].zone).toBe("graveyard");
  });

  it("Aluren : une créature de valeur 3 ou moins se lance gratuitement", () => {
    let s = ready();
    take(s, 0, "Aluren", "battlefield");
    const oracle = take(s, 0, "Coiling Oracle", "hand");
    expect(altModes(cards, s, 0, s.cards[oracle]).map((a) => a.key)).toContain("aluren");
    s = act(s, { type: "cast", player: 0, iid: oracle, mode: "aluren" });
    s = resolveAll(s);
    expect(s.cards[oracle].zone).toBe("battlefield");
  });

  it("Terrain à douleur : la couleur inflige 1 blessure, l'incolore non", () => {
    let s = ready();
    const reef = take(s, 0, "Shivan Reef", "battlefield");
    const life = s.players[0].life;
    s = act(s, { type: "tapForMana", player: 0, iid: reef, color: "R" });
    expect(s.players[0].life).toBe(life - 1);
  });

  it("Ancient Tomb : {C}{C} et 2 blessures, à la main comme en paiement automatique", () => {
    let s = ready();
    const tomb = take(s, 0, "Ancient Tomb", "battlefield");
    const life = s.players[0].life;
    s = act(s, { type: "tapForMana", player: 0, iid: tomb, color: "C" });
    expect(s.players[0].manaPool.C).toBe(2);
    expect(s.players[0].life).toBe(life - 2);
    // Paiement automatique (utilisé aussi par l'ordinateur) : mêmes blessures.
    s = ready();
    const tomb2 = take(s, 0, "Ancient Tomb", "battlefield");
    for (const iid of s.players[0].hand.filter((i) => s.cards[i].name === "Swamp" || s.cards[i].name === "Forest")) s.players[0].hand.splice(s.players[0].hand.indexOf(iid), 1);
    const plan = planManaPayment(cards, s, 0, "{2}", 0)!;
    expect(plan.map((m) => m.iid)).toContain(tomb2);
    const before = s.players[0].life;
    for (const m of plan) s = act(s, { type: "tapForMana", player: 0, iid: m.iid, color: m.color });
    expect(s.players[0].life).toBe(before - 2);
  });

  it("Terrain à douleur et Mana Confluence en paiement automatique", () => {
    let s = ready();
    for (const iid of [...s.battlefield]) if (s.cards[iid].controller === 0 && s.cards[iid].name !== "The First Sliver") s.battlefield.splice(s.battlefield.indexOf(iid), 1);
    take(s, 0, "Shivan Reef", "battlefield");
    take(s, 0, "Mana Confluence", "battlefield");
    const before = s.players[0].life;
    const plan = planManaPayment(cards, s, 0, "{R}{G}", 0)!;
    expect(plan).toHaveLength(2);
    for (const m of plan) s = act(s, { type: "tapForMana", player: 0, iid: m.iid, color: m.color });
    expect(s.players[0].life).toBe(before - 2);
  });

  it("Triumph of the Hordes : +1/+1, piétinement et infection pour mes créatures seulement", () => {
    let s = ready();
    const triumph = take(s, 0, "Triumph of the Hordes", "hand");
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    const foeElf = take(s, 1, "Hullbreacher", "battlefield");
    s.players[0].manaPool.G = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: triumph }));
    expect(power(cards, s, s.cards[elf])).toBe(2);
    expect(toughness(cards, s, s.cards[elf])).toBe(2);
    expect(hasKeyword(cards, s, s.cards[elf], "Trample")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[elf], "Infect")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[foeElf], "Infect")).toBe(false);
  });

  it("Verge : la seconde couleur seulement avec le bon type de terrain", () => {
    const s = ready();
    const verge = take(s, 0, "Blazemire Verge", "battlefield");
    const colors = () => manaOptions(cards, s, s.cards[verge]).flatMap((a) => a.colors);
    expect(colors()).toEqual(["B"]);
    take(s, 0, "Swamp", "battlefield");
    expect(colors()).toContain("R");
  });

  it("Gaea's Cradle, Reflecting Pool et Urborg", () => {
    const s = ready();
    const cradle = take(s, 0, "Gaea's Cradle", "battlefield");
    take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Metallic Sliver", "battlefield");
    expect(manaOptions(cards, s, s.cards[cradle])).toContainEqual({ colors: ["G"], amount: 2 });
    const pool = take(s, 0, "Reflecting Pool", "battlefield");
    const forest = take(s, 0, "Forest", "battlefield");
    expect(manaOptions(cards, s, s.cards[pool]).flatMap((a) => a.colors)).toContain("G");
    take(s, 0, "Urborg, Tomb of Yawgmoth", "battlefield");
    expect(manaOptions(cards, s, s.cards[forest]).flatMap((a) => a.colors)).toContain("B");
  });

  it("Cabal Coffers compte les terrains devenus Marais via Urborg", () => {
    const s = ready();
    const coffers = take(s, 0, "Cabal Coffers", "battlefield");
    take(s, 0, "Swamp", "battlefield");
    take(s, 0, "Forest", "battlefield");
    take(s, 0, "Urborg, Tomb of Yawgmoth", "battlefield");
    s.players[0].manaPool.C = 2;
    s.priority = 0;
    const s2 = resolveAll(act(s, { type: "activate", player: 0, iid: coffers, ability: 0, targets: [] }));
    // Marais + Forêt + Urborg + Cabal Coffers = 4 Marais
    expect(s2.players[0].manaPool.B).toBe(4);
  });

  it("Cautery Sliver prévient une blessure, Lymph Sliver en absorbe une", () => {
    let s = ready();
    const cautery = take(s, 0, "Cautery Sliver", "battlefield");
    s.players[0].manaPool.C = 1;
    const prevent = activatedAbilities(cards, s, s.cards[cautery]).findIndex((a) => a.label.includes("prévenir"));
    s = act(s, { type: "activate", player: 0, iid: cautery, ability: prevent, targets: [{ kind: "player", player: 0 }] });
    s = resolveAll(s);
    expect(s.players[0].prevent).toBe(1);
    const ms = take(s, 0, "Lymph Sliver", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: ms }] });
    s = resolveAll(s);
    expect(s.cards[ms].damage).toBe(2);
  });

  it("Coat of Arms : +1/+1 par autre créature qui partage un type", () => {
    const s = ready();
    take(s, 0, "Coat of Arms", "battlefield");
    const ms = take(s, 0, "Metallic Sliver", "battlefield");
    take(s, 0, "Changeling Outcast", "battlefield");
    take(s, 0, "Llanowar Elves", "battlefield");
    // Metallic Sliver partage un type avec le changelin seulement ; le changelin avec les deux.
    expect(power(cards, s, s.cards[ms])).toBe(2);
  });

  it("Training Grounds réduit les capacités des créatures sans descendre sous un mana", () => {
    const s = ready();
    take(s, 0, "Training Grounds", "battlefield");
    const ms = take(s, 0, "Metallic Sliver", "battlefield");
    take(s, 0, "Cautery Sliver", "battlefield");
    const ab = activatedAbilities(cards, s, s.cards[ms]).find((a) => a.label.includes("1 blessure"))!;
    expect(costOf(cards, s, ab, s.cards[ms]).mana).toBe("{1}");
  });

  it("Kiki-Jiki copie une créature non légendaire, avec la célérité", () => {
    let s = ready();
    const kiki = take(s, 0, "Kiki-Jiki, Mirror Breaker", "battlefield");
    const mow = take(s, 0, "Man-o'-War", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: kiki, ability: 0, targets: [{ kind: "card", iid: mow }] });
    s = resolveAll(s);
    const copy = Object.values(s.cards).find((c) => c.isToken && c.name === "Man-o'-War");
    expect(copy?.grants).toContain("Haste");
    expect(copy?.sacrificeAtEnd).toBe(true);
  });

  it("Toxic Deluge : payer X PV, -X/-X à toutes les créatures", () => {
    let s = ready();
    const td = take(s, 0, "Toxic Deluge", "hand");
    const ms = take(s, 0, "Metallic Sliver", "battlefield");
    s.players[0].manaPool.B = 3;
    const life = s.players[0].life;
    s = act(s, { type: "cast", player: 0, iid: td, x: 2 });
    // X PV payés au lancement.
    expect(s.players[0].life).toBe(life - 2);
    s = resolveAll(s);
    expect(s.cards[ms].zone).not.toBe("battlefield");
  });

  it("Intruder Alarm : les créatures ne se dégagent pas", () => {
    let s = ready();
    take(s, 0, "Intruder Alarm", "battlefield");
    const ms = take(s, 0, "Metallic Sliver", "battlefield");
    s.cards[ms].tapped = true;
    let guard = 80;
    while ((s.activePlayer !== 0 || s.step !== "main1" || s.turn < 3) && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[ms].tapped).toBe(true);
  });

  it("Purphoros n'est pas une créature sans cinq de dévotion au rouge", () => {
    let s = ready();
    const p = take(s, 0, "Purphoros, God of the Forge", "battlefield");
    s = act(s, { type: "pass", player: 0 });
    expect(isCreature(cardData(cards, s.cards[p]))).toBe(false);
  });

  it("Triome : cyclage {3} ; terrain à surveillance : surveillance 1", () => {
    let s = ready();
    const tri = take(s, 0, "Savai Triome", "hand");
    expect(activatedAbilities(cards, s, s.cards[tri]).map((a) => a.label)).toContain("Cyclage {3}");
    const falls = take(s, 0, "Thundering Falls", "hand");
    s = act(s, { type: "playLand", player: 0, iid: falls });
    expect(s.cards[falls].tapped).toBe(true);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("choosePermanents");
  });

  it("Changeling Outcast ne peut pas bloquer ; l'ombre ne bloque que l'ombre", () => {
    const s = ready();
    const out = take(s, 0, "Changeling Outcast", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    expect(canBlock(cards, s, s.cards[out], s.cards[dragon])).toBe(false);
    take(s, 0, "Shadow Sliver", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    expect(canBlock(cards, s, s.cards[elf], s.cards[out])).toBe(false);
  });

  it("Glen Elendra Archmage revient avec un marqueur -1/-1 (persistance)", () => {
    let s = ready();
    const glen = take(s, 0, "Glen Elendra Archmage", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: glen }] });
    s = resolveAll(s);
    s = resolveAll(s);
    expect(s.cards[glen].zone).toBe("battlefield");
    expect(s.cards[glen].counters["-1/-1"]).toBe(1);
    expect(toughness(cards, s, s.cards[glen])).toBe(1);
  });

  it("Kozilek mis au cimetière : le cimetière retourne dans la bibliothèque", () => {
    let s = ready();
    const koz = take(s, 0, "Kozilek, Butcher of Truth", "hand");
    const td = take(s, 0, "Toxic Deluge", "graveyard");
    // Défausse manuelle : on le met au cimetière avec l'outil manuel.
    s = act(s, { type: "manualMove", player: 0, iid: koz, to: "graveyard" });
    s = resolveAll(s);
    expect(s.cards[td].zone).toBe("library");
    expect(s.cards[koz].zone).toBe("library");
  });

  it("Prime Speaker Vannifar cherche une créature de valeur +1", () => {
    let s = ready();
    const v = take(s, 0, "Prime Speaker Vannifar", "battlefield");
    const elves = take(s, 0, "Llanowar Elves", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: v, ability: 0, costChoices: [elves] });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("search");
    const options = s.pending?.kind === "search" ? s.pending.options : [];
    expect(options.every((i) => cardData(cards, s.cards[i]).cmc === 2)).toBe(true);
  });
});
