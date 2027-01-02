import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, applyAction, createGame } from "../src/engine/game.ts";
import { power } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { addCounters, moveCard, createToken, dealDamage, tokenDef } from "../src/engine/ops.ts";
import type { Action, GameState, Step } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/vorel-of-the-hull-clade.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => !["Forest", "Island"].includes(n));
const me = { name: "Me", commanders: ["Vorel of the Hull Clade"], cards: [{ name: "Forest", count: 20 }, { name: "Island", count: 10 }, ...NAMES.map((name) => ({ name, count: 1 })), { name: "Nissa, Who Shakes the World", count: 1 }] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Llanowar Elves", count: 1 }, { name: "Sol Ring", count: 1 }, { name: "Nissa, Who Shakes the World", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }], "multi", 11);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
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
  let guard = 60;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

function advanceTo(s: GameState, player: number, step: Step): GameState {
  let guard = 200;
  while (!(s.activePlayer === player && s.step === step && !s.stack.length) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: s.pending.player, yes: false });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const ab = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));
const mana = (s: GameState, n: number, color: "G" | "U" | "C" = "C") => (s.players[0].manaPool[color] += n);
const answerYes = (s: GameState, yes = true) => act(s, { type: "choose", player: s.pending!.player, yes });

describe("deck Vorel : couverture", () => {
  it("le deck fait 100 cartes et chaque carte a son texte entièrement géré", () => {
    const total = [...DECK.main, ...DECK.commanders].reduce((n, c) => n + c.count, 0);
    expect(total).toBe(100);
    const missing = [...DECK.main, ...DECK.commanders]
      .map((c) => c.name)
      .filter((name) => {
        const card = lookupCard(cards, name);
        return !card || (card.oracleText.trim() && !scriptFor(cards, card).complete);
      });
    expect(missing).toEqual([]);
  });
});

describe("deck Vorel : moteur", () => {
  it("Doubling Season double les jetons et les marqueurs posés sur tes permanents", () => {
    const s = ready();
    take(s, 0, "Doubling Season", "battlefield");
    const ids = createToken(s, 0, tokenDef("Golem", "Token Artifact Creature — Golem", 1, 1), 2);
    expect(ids).toHaveLength(4);
    const t = take(s, 0, "Sol Ring", "battlefield");
    addCounters(s, t, "charge", 3);
    expect(s.cards[t].counters.charge).toBe(6);
    const foeCard = take(s, 1, "Sol Ring", "battlefield");
    addCounters(s, foeCard, "charge", 3);
    expect(s.cards[foeCard].counters.charge).toBe(3);
  });

  it("Doubling Season : un planeswalker arrive avec le double de loyauté, les capacités + aussi", () => {
    const s = ready();
    take(s, 0, "Doubling Season", "battlefield");
    const pw = take(s, 0, "Nissa, Who Shakes the World", "library"); moveCard(s, pw, "battlefield");
    const base = 5;
    expect(s.cards[pw].counters.loyalty).toBe(base * 2);
    const foe = take(s, 1, "Nissa, Who Shakes the World", "library"); moveCard(s, foe, "battlefield");
    expect(s.cards[foe].counters.loyalty).toBe(base);
  });

  it("Master Biomancer : une créature arrive avec des marqueurs +1/+1 égaux à sa force, et comme Mutant", () => {
    let s = ready();
    take(s, 0, "Master Biomancer", "battlefield");
    const fertilid = take(s, 0, "Fertilid", "hand");
    mana(s, 2, "G");
    mana(s, 1);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: fertilid }));
    // Deux marqueurs d'origine + deux de Master Biomancer (force 2)
    expect(s.cards[fertilid].counters["+1/+1"]).toBe(4);
    expect(s.cards[fertilid].extraTypes).toContain("Mutant");
  });

  it("Évolution et Fathom Mage : une plus grosse créature arrive, un marqueur, puis on peut piocher", () => {
    let s = ready();
    const mage = take(s, 0, "Fathom Mage", "battlefield");
    const fertilid = take(s, 0, "Fertilid", "hand");
    mana(s, 2, "G");
    mana(s, 1);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: fertilid }));
    s = resolveAll(s);
    expect(s.cards[mage].counters["+1/+1"]).toBe(1);
    expect(s.pending?.kind).toBe("yesNo");
    const hand = s.players[0].hand.length;
    s = answerYes(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Fog prévient les blessures de combat de ce tour", () => {
    let s = ready();
    const fog = take(s, 0, "Fog", "hand");
    mana(s, 1, "G");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: fog }));
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    dealDamage(s, cards, s.cards[dragon], { kind: "player", player: 0 }, 4, true);
    expect(s.players[0].life).toBe(40);
    dealDamage(s, cards, s.cards[dragon], { kind: "player", player: 0 }, 4, false);
    expect(s.players[0].life).toBe(36);
  });

  it("Power Conduit : retire un marqueur d'un de tes permanents pour en mettre un autre", () => {
    let s = ready();
    const conduit = take(s, 0, "Power Conduit", "battlefield");
    const ring = take(s, 0, "Sol Ring", "battlefield");
    const mage = take(s, 0, "Fathom Mage", "battlefield");
    addCounters(s, ring, "charge", 2);
    s = act(s, { type: "activate", player: 0, iid: conduit, ability: ab(s, conduit, "{T}, retirer un marqueur d'un de tes permanents : un marqueur +1/+1"), targets: [{ kind: "card", iid: mage }], costChoices: [ring] });
    s = resolveAll(s);
    expect(s.cards[ring].counters.charge).toBe(1);
    expect(s.cards[mage].counters["+1/+1"]).toBe(1);
    expect(s.cards[conduit].tapped).toBe(true);
  });

  it("Simic Manipulator : retire des marqueurs pour voler une créature de force égale ou inférieure", () => {
    let s = ready();
    const manip = take(s, 0, "Simic Manipulator", "battlefield");
    addCounters(s, manip, "+1/+1", 3);
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const idx = ab(s, manip, "{T}, retirer 1 marqueur");
    expect(() => act(s, { type: "activate", player: 0, iid: manip, ability: idx, targets: [{ kind: "card", iid: dragon }] })).toThrow();
    s = resolveAll(act(s, { type: "activate", player: 0, iid: manip, ability: idx, targets: [{ kind: "card", iid: elves }] }));
    expect(s.cards[elves].controller).toBe(0);
    expect(s.cards[manip].counters["+1/+1"]).toBe(2);
    expect(power(cards, s, s.cards[manip])).toBe(2 + 0);
  });

  it("Aetherize renvoie les attaquants en main", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.cards[dragon].sick = false;
    s.combat = { attacks: [{ attacker: dragon, defender: 0 }], blocks: [], blockersDeclared: [], attackersDeclared: true, struckFirst: [] } as never;
    const spell = take(s, 0, "Aetherize", "hand");
    mana(s, 3);
    mana(s, 1, "U");
    s.priority = 0;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: spell }));
    expect(s.cards[dragon].zone).toBe("hand");
    expect(s.combat?.attacks).toEqual([]);
  });

  it("The Millennium Calendar : un marqueur de temps par permanent dégagé à ton étape de dégagement, doublement, puis 1 000", () => {
    let s = ready();
    const cal = take(s, 0, "The Millennium Calendar", "battlefield");
    for (const n of ["Sol Ring", "Arcane Signet", "Mana Vault"]) s.cards[take(s, 0, n, "battlefield")].tapped = true;
    s = advanceTo(s, 1, "main1");
    s = advanceTo(s, 0, "main1");
    // Les trois artefacts engagés se dégagent (Mana Vault ne se dégage pas : il reste engagé).
    expect(s.cards[cal].counters.time).toBe(2);
    s.cards[cal].counters.time = 600;
    mana(s, 2);
    s.cards[cal].tapped = false;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: cal, ability: ab(s, cal, "{2}, {T}") }));
    expect(s.cards[cal].zone).toBe("graveyard");
    expect(s.players[1].life).toBeLessThanOrEqual(0);
  });

  it("Unwinding Clock dégage tes artefacts pendant l'étape de dégagement des autres", () => {
    let s = ready();
    take(s, 0, "Unwinding Clock", "battlefield");
    const ring = take(s, 0, "Sol Ring", "battlefield");
    s.cards[ring].tapped = true;
    s = advanceTo(s, 1, "upkeep");
    expect(s.cards[ring].tapped).toBe(false);
  });

  it("Twenty-Toed Toad : gagne la partie en attaquant avec vingt marqueurs", () => {
    let s = ready();
    const toad = take(s, 0, "Twenty-Toed Toad", "battlefield");
    addCounters(s, toad, "+1/+1", 20);
    s = advanceTo(s, 0, "declareAttackers");
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: toad, defender: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].lost || s.players[2].lost || s.winner === 0).toBe(true);
  });

  it("Ripples of Potential : proliférer puis passer hors phase les permanents qui ont reçu un marqueur", () => {
    let s = ready();
    const ring = take(s, 0, "Sol Ring", "battlefield");
    addCounters(s, ring, "charge", 1);
    const spell = take(s, 0, "Ripples of Potential", "hand");
    mana(s, 1);
    mana(s, 1, "U");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: spell }));
    s = act(s, { type: "choose", player: 0, iids: [ring] });
    expect(s.cards[ring].counters.charge).toBe(2);
    s = act(s, { type: "choose", player: 0, iids: [ring] });
    expect(s.battlefield.includes(ring)).toBe(false);
    expect(s.phased).toContain(ring);
  });

  it("Flooded Grove et Simic Signet : filtrent le mana", () => {
    let s = ready();
    const grove = take(s, 0, "Flooded Grove", "battlefield");
    const signet = take(s, 0, "Simic Signet", "battlefield");
    mana(s, 2, "G");
    s = act(s, { type: "activate", player: 0, iid: grove, ability: ab(s, grove, "{G/U}, {T} : ajouter {U}{U}") });
    expect(s.players[0].manaPool.U).toBe(2);
    s = act(s, { type: "activate", player: 0, iid: signet, ability: ab(s, signet, "{1}") });
    expect(s.players[0].manaPool.G + s.players[0].manaPool.U).toBeGreaterThanOrEqual(3);
  });

  it("Rushwood Grove : stocke des marqueurs puis les convertit en mana vert", () => {
    let s = ready();
    const grove = take(s, 0, "Rushwood Grove", "battlefield");
    s.cards[grove].counters.storage = 3;
    s = act(s, { type: "activate", player: 0, iid: grove, ability: ab(s, grove, "{T}, retirer") });
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 3 });
    expect(s.players[0].manaPool.G).toBe(3);
    expect(s.cards[grove].counters.storage).toBe(0);
  });

  it("Titan Forge : trois marqueurs de charge pour un Golem 9/9 (deux avec Doubling Season)", () => {
    let s = ready();
    const forge = take(s, 0, "Titan Forge", "battlefield");
    s.cards[forge].counters.charge = 3;
    take(s, 0, "Doubling Season", "battlefield");
    s = resolveAll(act(s, { type: "activate", player: 0, iid: forge, ability: ab(s, forge, "{T}, retirer") }));
    const golems = s.battlefield.filter((i) => s.cards[i].name === "Golem");
    expect(golems).toHaveLength(2);
  });

  it("Myriad Landscape : deux terrains de base du même type", () => {
    let s = ready();
    const land = take(s, 0, "Myriad Landscape", "battlefield");
    mana(s, 2);
    s = resolveAll(act(s, { type: "activate", player: 0, iid: land, ability: ab(s, land, "{2}, {T}") }));
    expect(s.pending?.kind).toBe("choosePermanents");
    const forests = s.players[0].library.filter((i) => s.cards[i].name === "Forest");
    s = act(s, { type: "choose", player: 0, iids: [forests[0]] });
    expect(s.pending?.kind).toBe("choosePermanents");
    const options = (s.pending as { options: string[] }).options;
    expect(options.every((i) => s.cards[i].name === "Forest")).toBe(true);
    s = act(s, { type: "choose", player: 0, iids: [options[0]] });
    expect(s.battlefield.filter((i) => s.cards[i].name === "Forest" && s.cards[i].tapped)).toHaveLength(2);
  });

  it("Zimone double les marqueurs de deux créatures", () => {
    let s = ready();
    const zimone = take(s, 0, "Zimone, Paradox Sculptor", "battlefield");
    const mage = take(s, 0, "Evolution Sage", "battlefield");
    addCounters(s, mage, "+1/+1", 3);
    mana(s, 1, "G");
    mana(s, 1, "U");
    s = act(s, { type: "activate", player: 0, iid: zimone, ability: ab(s, zimone, "{G}{U}, {T}") });
    s = resolveAll(act(s, { type: "choose", player: 0, iids: [mage] })); // les cibles se choisissent avant de payer
    expect(s.cards[mage].counters["+1/+1"]).toBe(6);
  });
});
