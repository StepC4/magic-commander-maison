import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, applyAction, canCastNow, createGame, landLimit } from "../src/engine/game.ts";
import { costOf, scriptFor } from "../src/engine/cardScripts.ts";
import { power } from "../src/engine/characteristics.ts";
import "../src/engine/cards/index.ts";
import { createToken, drawCards, moveCard } from "../src/engine/ops.ts";
import type { Action, GameState, Step } from "../src/engine/types.ts";
import { aiDecide, evaluate } from "../src/engine/ai.ts";
import { TREASURE as TREASURE_DEF } from "../src/engine/cards/lib/base.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Approach of the Second Sun",
  "Biomancer's Familiar",
  "Blazing Archon",
  "Cascading Cataracts",
  "Dictate of Kruphix",
  "Faeburrow Elder",
  "Folio of Fancies",
  "Fractured Identity",
  "Ghostly Prison",
  "Happily Ever After",
  "Heartbeat of Spring",
  "Horn of Greed",
  "Howling Mine",
  "Insurrection",
  "Laboratory Maniac",
  "Mana Flare",
  "Revel in Riches",
  "Rites of Flourishing",
  "Smothering Tithe",
  "Sphere of Safety",
  "Thriving Bluff",
  "Zirda, the Dawnwaker",
  "Evolution Witness",
  "Llanowar Elves",
  "Akroan Horse",
  "Awakening",
  "Benevolent Offering",
  "Braids, Conjurer Adept",
  "Collective Voyage",
  "Merciless Eviction",
  "Minds Aglow",
  "Orzhov Advokist",
  "Pir's Whim",
  "Propaganda",
  "Tempt with Discovery",
  "Thrilling Encore",
  "Tidal Barracuda",
  "Victory Chimes",
  "Well of Ideas",
  "Kynaios and Tiro of Meletis",
  "Heartstone",
  "Nekusar, the Mindrazer",
  "Veteran Explorer",
];
const me = { name: "Me", commanders: ["Kenrith, the Returned King"], cards: [{ name: "Forest", count: 25 }, { name: "Plains", count: 25 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, ...["Goldspan Dragon", "Llanowar Elves", "Ghostly Prison", "Sphere of Safety", "Mana Flare", "Blazing Archon"].map((name) => ({ name, count: 1 }))],
};

function ready(players = 2): GameState {
  const setups = [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }].slice(0, players);
  let s = createGame(cards, setups, "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const iid of [...p.hand]) {
      p.hand.splice(p.hand.indexOf(iid), 1);
      p.library.push(iid);
      s.cards[iid].zone = "library";
    }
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
  let guard = 40;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

function advanceTo(s: GameState, player: number, step: Step): GameState {
  let guard = 200;
  while (!(s.activePlayer === player && s.step === step && !s.stack.length) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const abilityIndex = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));

describe("deck Kenrith : couverture", () => {
  it("le deck est lu et toutes ses cartes ont leur texte entièrement géré", () => {
    const deck = parseDeckList(readFileSync(new URL("../data/decks/kenrith-the-returned-king.txt", import.meta.url), "utf8"));
    expect(deck.commanders.map((c) => c.name)).toEqual(["Kenrith, the Returned King"]);
    const names = [...deck.commanders, ...deck.main].map((c) => c.name);
    const missing = names.filter((name) => {
      const card = lookupCard(cards, name);
      if (!card) return true;
      const text = card.faces ? card.faces[0].oracleText : card.oracleText;
      return text.trim() !== "" && !scriptFor(cards, card).complete;
    });
    expect(missing).toEqual([]);
  });
});

describe("deck Kenrith : cartes", () => {
  it("Kenrith : {4}{B} ramène une créature d'un cimetière sous le contrôle de son propriétaire", () => {
    let s = ready();
    const kenrith = Object.values(s.cards).find((c) => c.name === "Kenrith, the Returned King")!;
    s.players[0].command.splice(s.players[0].command.indexOf(kenrith.iid), 1);
    kenrith.zone = "battlefield";
    s.battlefield.push(kenrith.iid);
    const elves = take(s, 1, "Llanowar Elves", "graveyard");
    s.players[0].manaPool.B = 1;
    s.players[0].manaPool.G = 4;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: kenrith.iid, ability: abilityIndex(s, kenrith.iid, "{4}{B}"), targets: [{ kind: "card", iid: elves }] }));
    expect(s.cards[elves].zone).toBe("battlefield");
    expect(s.cards[elves].controller).toBe(1);
  });

  it("Mana Flare : un terrain engagé pour du mana en donne un de plus, pour chaque joueur", () => {
    let s = ready();
    take(s, 0, "Mana Flare", "battlefield");
    const forest = take(s, 0, "Forest", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: forest, color: "G" });
    expect(s.players[0].manaPool.G).toBe(2);
    take(s, 0, "Heartbeat of Spring", "battlefield");
    const plains = take(s, 0, "Plains", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: plains, color: "W" });
    expect(s.players[0].manaPool.W).toBe(3);
  });

  it("Cascading Cataracts : {5}, {T} donne cinq manas répartis entre les couleurs", () => {
    let s = ready();
    const cat = take(s, 0, "Cascading Cataracts", "battlefield");
    s.players[0].manaPool.G = 5;
    s = act(s, { type: "activate", player: 0, iid: cat, ability: abilityIndex(s, cat, "{5}") });
    for (const mode of [0, 0, 2, 3, 4]) s = act(s, { type: "choose", player: 0, mode });
    expect(s.players[0].manaPool).toMatchObject({ W: 2, U: 0, B: 1, R: 1, G: 1 });
  });

  it("Rites of Flourishing : chaque joueur peut jouer un terrain de plus", () => {
    const s = ready();
    expect(landLimit(cards, s, 1)).toBe(1);
    take(s, 0, "Rites of Flourishing", "battlefield");
    expect(landLimit(cards, s, 0)).toBe(2);
    expect(landLimit(cards, s, 1)).toBe(2);
  });

  it("Howling Mine et Dictate of Kruphix : une carte de plus à l'étape de pioche de chaque joueur", () => {
    let s = ready();
    take(s, 0, "Howling Mine", "battlefield");
    take(s, 0, "Dictate of Kruphix", "battlefield");
    const hand = s.players[1].hand.length;
    s = advanceTo(s, 1, "main1");
    expect(s.players[1].hand.length).toBe(hand + 3);
  });

  it("Howling Mine engagée : pas de carte de plus", () => {
    let s = ready();
    const mine = take(s, 0, "Howling Mine", "battlefield");
    s.cards[mine].tapped = true;
    const hand = s.players[1].hand.length;
    s = advanceTo(s, 1, "main1");
    expect(s.players[1].hand.length).toBe(hand + 1);
  });

  it("Horn of Greed : jouer un terrain fait piocher", () => {
    let s = ready();
    take(s, 0, "Horn of Greed", "battlefield");
    const forest = take(s, 0, "Forest", "hand");
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "playLand", player: 0, iid: forest }));
    expect(s.players[0].hand.length).toBe(hand); // le terrain part, une carte arrive
  });

  it("Laboratory Maniac : piocher dans une bibliothèque vide fait gagner la partie", () => {
    const s = ready();
    take(s, 0, "Laboratory Maniac", "battlefield");
    s.players[0].library = [];
    drawCards(s, 0, 1);
    const next = act(s, { type: "pass", player: s.priority });
    expect(next.winner).toBe(0);
  });

  it("Approach of the Second Sun : la première fois 7e carte et 7 PV, la seconde fois la victoire", () => {
    let s = ready();
    const app = take(s, 0, "Approach of the Second Sun", "hand");
    s.players[0].manaPool.W = 7;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: app }));
    expect(s.players[0].life).toBe(47);
    expect(s.players[0].library.indexOf(app)).toBe(6);
    // On le remet en main et on le relance.
    const lib = s.players[0].library;
    lib.splice(lib.indexOf(app), 1);
    s.players[0].hand.push(app);
    s.cards[app].zone = "hand";
    s.players[0].manaPool.W = 7;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: app }));
    expect(s.winner).toBe(0);
  });

  it("Ghostly Prison : il faut payer {2} par créature qui attaque son contrôleur", () => {
    let s = ready();
    take(s, 1, "Ghostly Prison", "battlefield");
    const elves = take(s, 0, "Llanowar Elves", "battlefield");
    s = advanceTo(s, 0, "declareAttackers");
    expect(() => act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: elves, defender: 1 }] })).toThrow(/payer \{2\}/);
    s.players[0].manaPool.G = 2;
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: elves, defender: 1 }] });
    expect(s.combat?.attacks.length).toBe(1);
    expect(s.players[0].manaPool.G).toBe(0);
  });

  it("Sphere of Safety : {X} par attaquant, X = enchantements de son contrôleur", () => {
    let s = ready();
    take(s, 1, "Sphere of Safety", "battlefield");
    take(s, 1, "Mana Flare", "battlefield");
    const elves = take(s, 0, "Llanowar Elves", "battlefield");
    s = advanceTo(s, 0, "declareAttackers");
    s.players[0].manaPool.G = 1;
    expect(() => act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: elves, defender: 1 }] })).toThrow(/payer \{2\}/);
  });

  it("Blazing Archon : les créatures ne peuvent pas attaquer son contrôleur", () => {
    let s = ready(3);
    take(s, 1, "Blazing Archon", "battlefield");
    const elves = take(s, 0, "Llanowar Elves", "battlefield");
    s = advanceTo(s, 0, "declareAttackers");
    expect(() => act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: elves, defender: 1 }] })).toThrow(/Blazing Archon/);
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: elves, defender: 2 }] });
    expect(s.combat?.attacks.length).toBe(1);
  });

  it("Smothering Tithe : l'adversaire qui pioche paie {2} ou je crée un Trésor", () => {
    let s = ready();
    take(s, 0, "Smothering Tithe", "battlefield");
    drawCards(s, 1, 1);
    s = act(s, { type: "pass", player: s.priority });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("yesNo");
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, yes: false });
    expect(Object.values(s.cards).filter((c) => c.name === "Treasure" && c.controller === 0 && c.zone === "battlefield").length).toBe(1);
  });

  it("Revel in Riches : Trésor quand une créature adverse meurt ; dix Trésors à l'entretien = victoire", () => {
    let s = ready();
    take(s, 0, "Revel in Riches", "battlefield");
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[elves].damage = 5;
    s = resolveAll(act(s, { type: "pass", player: s.priority }));
    const treasures = () => Object.values(s.cards).filter((c) => c.name === "Treasure" && c.controller === 0 && c.zone === "battlefield").length;
    expect(treasures()).toBe(1);
    const tithe = take(s, 0, "Smothering Tithe", "battlefield");
    void tithe;
    for (let i = 0; i < 9; i++) {
      drawCards(s, 1, 1);
      s = act(s, { type: "pass", player: s.priority });
      s = resolveAll(s);
      if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: 1, yes: false });
    }
    expect(treasures()).toBe(10);
    // Jusqu'à mon prochain entretien (Bob refuse de payer pour Smothering Tithe).
    let guard = 300;
    while (s.winner === null && guard-- > 0) {
      if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: s.pending.player, yes: false });
      else if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else if (s.activePlayer === 0 && s.step === "draw") break;
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.winner).toBe(0);
  });

  it("Fractured Identity : la cible est exilée, chaque autre joueur en crée une copie", () => {
    let s = ready(3);
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const fi = take(s, 0, "Fractured Identity", "hand");
    s.players[0].manaPool.W = 1;
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.G = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: fi, targets: [{ kind: "card", iid: dragon }] }));
    expect(s.cards[dragon].zone).toBe("exile");
    const copies = Object.values(s.cards).filter((c) => c.name === "Goldspan Dragon" && c.isToken && c.zone === "battlefield");
    expect(copies.map((c) => c.controller).sort()).toEqual([0, 2]);
  });

  it("Insurrection : je prends toutes les créatures jusqu'à la fin du tour, dégagées et avec la célérité", () => {
    let s = ready();
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[elves].tapped = true;
    const ins = take(s, 0, "Insurrection", "hand");
    s.players[0].manaPool.R = 8;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ins }));
    expect(s.cards[elves].controller).toBe(0);
    expect(s.cards[elves].tapped).toBe(false);
    expect(s.cards[elves].grants).toContain("Haste");
    s = advanceTo(s, 1, "upkeep");
    expect(s.cards[elves].controller).toBe(1);
  });

  it("Faeburrow Elder : +1/+1 et un mana par couleur parmi mes permanents", () => {
    let s = ready();
    const elder = take(s, 0, "Faeburrow Elder", "battlefield");
    expect(power(cards, s, s.cards[elder])).toBe(2);
    take(s, 0, "Mana Flare", "battlefield");
    expect(power(cards, s, s.cards[elder])).toBe(3);
    s = act(s, { type: "activate", player: 0, iid: elder, ability: abilityIndex(s, elder, "{T}") });
    expect(s.players[0].manaPool).toMatchObject({ W: 1, R: 1, G: 1 });
  });

  it("Zirda et Biomancer's Familiar : les capacités coûtent {2} de moins, jamais moins d'un mana", () => {
    const s = ready();
    const folio = take(s, 0, "Folio of Fancies", "battlefield");
    const witness = take(s, 0, "Evolution Witness", "battlefield");
    const cost = (iid: string, start: string) => costOf(cards, s, activatedAbilities(cards, s, s.cards[iid])[abilityIndex(s, iid, start)], s.cards[iid]).mana;
    take(s, 0, "Zirda, the Dawnwaker", "battlefield");
    expect(cost(folio, "{2}{U}")).toBe("{U}");
    take(s, 0, "Biomancer's Familiar", "battlefield");
    expect(cost(witness, "{1}{G}")).toBe("{G}");
  });

  it("Biomancer's Familiar : la prochaine adaptation ignore les marqueurs +1/+1", () => {
    let s = ready();
    const fam = take(s, 0, "Biomancer's Familiar", "battlefield");
    const witness = take(s, 0, "Evolution Witness", "battlefield");
    s.cards[witness].counters["+1/+1"] = 2;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: fam, ability: abilityIndex(s, fam, "{T}"), targets: [{ kind: "card", iid: witness }] }));
    s.players[0].manaPool.G = 1;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: witness, ability: abilityIndex(s, witness, "{1}{G}") }));
    expect(s.cards[witness].counters["+1/+1"]).toBe(4);
  });

  it("Folio of Fancies : {X}{X}, {T} fait piocher X cartes à chaque joueur", () => {
    let s = ready();
    const folio = take(s, 0, "Folio of Fancies", "battlefield");
    s.players[0].manaPool.G = 4;
    const hands = s.players.map((p) => p.hand.length);
    s = resolveAll(act(s, { type: "activate", player: 0, iid: folio, ability: abilityIndex(s, folio, "{X}{X}"), x: 2 }));
    expect(s.players.map((p) => p.hand.length)).toEqual(hands.map((n) => n + 2));
  });

  it("Propaganda : comme Ghostly Prison, {2} par attaquant", () => {
    let s = ready();
    take(s, 0, "Propaganda", "battlefield");
    s.cards[Object.values(s.cards).find((c) => c.name === "Propaganda")!.iid].controller = 1;
    const prop = Object.values(s.cards).find((c) => c.name === "Propaganda")!;
    s.battlefield.splice(s.battlefield.indexOf(prop.iid), 1);
    s.battlefield.push(prop.iid);
    const elves = take(s, 0, "Llanowar Elves", "battlefield");
    s = advanceTo(s, 0, "declareAttackers");
    expect(() => act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: elves, defender: 1 }] })).toThrow(/payer \{2\}/);
  });

  it("Minds Aglow : chaque joueur paie ce qu'il veut, puis chacun pioche le total", () => {
    let s = ready();
    const ma = take(s, 0, "Minds Aglow", "hand");
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.G = 2;
    s.players[1].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ma }));
    const hands = s.players.map((p) => p.hand.length);
    expect(s.pending?.player).toBe(0);
    s = act(s, { type: "choose", player: 0, mode: 2 });
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, mode: 1 });
    expect(s.players.map((p) => p.hand.length)).toEqual(hands.map((n) => n + 3));
  });

  it("Merciless Eviction : le mode choisi au lancement exile tout ce type", () => {
    let s = ready();
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    const mine = take(s, 0, "Llanowar Elves", "battlefield");
    const ev = take(s, 0, "Merciless Eviction", "hand");
    s.players[0].manaPool.W = 1;
    s.players[0].manaPool.B = 1;
    s.players[0].manaPool.G = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ev, mode: "creatures" }));
    expect(s.cards[elves].zone).toBe("exile");
    expect(s.cards[mine].zone).toBe("exile");
  });

  it("Orzhov Advokist : qui prend les marqueurs ne peut plus m'attaquer jusqu'à mon tour", () => {
    let s = ready();
    take(s, 0, "Orzhov Advokist", "battlefield");
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    s = advanceTo(s, 1, "main1");
    s = advanceTo(s, 0, "upkeep");
    s = resolveAll(s);
    // Moi d'abord (je refuse), puis Bob.
    if (s.pending?.player === 0) s = act(s, { type: "choose", player: 0, iids: [] });
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, iids: [elves] });
    expect(s.cards[elves].counters["+1/+1"]).toBe(2);
    expect(s.attackBans).toEqual([{ attacker: 1, defender: 0 }]);
    s = advanceTo(s, 1, "declareAttackers");
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: elves, defender: 0 }] })).toThrow(/Orzhov Advokist/);
  });

  it("Thrilling Encore : les créatures mortes ce tour-ci reviennent sous mon contrôle", () => {
    let s = ready();
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    moveCard(s, elves, "graveyard");
    const te = take(s, 0, "Thrilling Encore", "hand");
    s.players[0].manaPool.B = 1;
    s.players[0].manaPool.G = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: te }));
    expect(s.cards[elves].zone).toBe("battlefield");
    expect(s.cards[elves].controller).toBe(0);
  });

  it("Tidal Barracuda : flash pour tous, mais pas de sorts adverses pendant mon tour", () => {
    const s = ready();
    take(s, 0, "Tidal Barracuda", "battlefield");
    const ma = take(s, 0, "Minds Aglow", "hand");
    s.step = "beginCombat";
    expect(canCastNow(cards, s, 0, s.cards[ma])).toBe(true);
    const bob = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Llanowar Elves")!;
    take(s, 1, "Llanowar Elves", "hand");
    s.priority = 1;
    expect(canCastNow(cards, s, 1, s.cards[bob.iid])).toBe(false);
  });

  it("Victory Chimes : se dégage pendant le tour des autres et donne {C} au joueur choisi", () => {
    let s = ready();
    const chimes = take(s, 0, "Victory Chimes", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: chimes, ability: abilityIndex(s, chimes, "{T}") });
    s = act(s, { type: "choose", player: 0, mode: 1 });
    expect(s.players[1].manaPool.C).toBe(1);
    expect(s.cards[chimes].tapped).toBe(true);
    s = advanceTo(s, 1, "upkeep");
    expect(s.cards[chimes].tapped).toBe(false);
  });

  it("Well of Ideas : deux cartes en arrivant, deux de plus à ma pioche, une de plus pour les autres", () => {
    let s = ready();
    const well = take(s, 0, "Well of Ideas", "hand");
    s.players[0].manaPool.U = 6;
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: well }));
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
    const bob = s.players[1].hand.length;
    s = advanceTo(s, 1, "main1");
    expect(s.players[1].hand.length).toBe(bob + 2);
  });

  it("Heartstone : {1} de moins pour les capacités des créatures", () => {
    const s = ready();
    take(s, 0, "Heartstone", "battlefield");
    const witness = take(s, 0, "Evolution Witness", "battlefield");
    const ab = activatedAbilities(cards, s, s.cards[witness])[abilityIndex(s, witness, "{1}{G}")];
    expect(costOf(cards, s, ab, s.cards[witness]).mana).toBe("{G}");
  });

  it("Nekusar : une carte de plus à la pioche, et 1 blessure par carte piochée par un adversaire", () => {
    let s = ready();
    take(s, 0, "Nekusar, the Mindrazer", "battlefield");
    s = advanceTo(s, 1, "main1");
    expect(s.players[1].life).toBe(38);
  });

  it("Akroan Horse : un adversaire en prend le contrôle, puis mes adversaires créent des Soldats à mon entretien", () => {
    let s = ready();
    const horse = take(s, 0, "Akroan Horse", "hand");
    s.players[0].manaPool.G = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: horse }));
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 0 });
    expect(s.cards[horse].controller).toBe(1);
    s = advanceTo(s, 1, "main1");
    expect(Object.values(s.cards).filter((c) => c.name === "Soldier" && c.controller === 0).length).toBe(1);
  });
});

describe("deck Kenrith : ordinateur", () => {
  /** Laisse l'ordinateur jouer `steps` décisions (ou jusqu'à la fin de la partie). */
  function aiPlays(s: GameState, steps: number): GameState {
    for (let k = 0; k < steps && s.winner === null; k++) {
      const who = s.pending?.player ?? s.priority;
      const actions = aiDecide(cards, s, who, { budgetMs: 300 });
      s = actions.reduce(act, s);
    }
    return s;
  }

  it("relance Approach of the Second Sun pour gagner", () => {
    let s = ready();
    const app = take(s, 0, "Approach of the Second Sun", "hand");
    s.players[0].castNames = { "Approach of the Second Sun": 1 };
    for (let i = 0; i < 7; i++) take(s, 0, "Plains", "battlefield");
    s = aiPlays(s, 12);
    expect(s.cards[app].zone === "stack" || s.winner === 0).toBe(true);
    s = resolveAll(s);
    expect(s.winner).toBe(0);
  });

  it("lance Approach une première fois quand il en a le temps", () => {
    let s = ready();
    const app = take(s, 0, "Approach of the Second Sun", "hand");
    for (let i = 0; i < 12; i++) take(s, 0, "Plains", "battlefield");
    s = aiPlays(s, 10);
    s = resolveAll(s);
    expect(s.players[0].castNames?.["Approach of the Second Sun"]).toBe(1);
    expect(s.cards[app].zone).toBe("library");
  });

  it("avec Laboratory Maniac, vide sa bibliothèque avec Folio of Fancies pour gagner", () => {
    let s = ready();
    take(s, 0, "Laboratory Maniac", "battlefield");
    const folio = take(s, 0, "Folio of Fancies", "battlefield");
    for (let i = 0; i < 6; i++) take(s, 0, "Forest", "battlefield");
    const lib = s.players[0].library;
    for (const iid of lib.splice(2)) {
      s.cards[iid].zone = "exile";
      s.players[0].exile.push(iid);
    }
    void folio;
    s = aiPlays(s, 12);
    s = resolveAll(s);
    expect(s.winner).toBe(0);
  });

  it("l'évaluation compte les Trésors de Revel in Riches et rend son joueur menaçant", () => {
    const s = ready();
    take(s, 0, "Revel in Riches", "battlefield");
    const before = evaluate(cards, s, 0);
    createToken(s, 0, TREASURE_DEF, 8);
    expect(evaluate(cards, s, 0)).toBeGreaterThan(before + 15);
  });
});

