import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, cannotActivate, applyAction, createGame, updatePainter } from "../src/engine/game.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { abilityOf, flushTriggers, processEvents } from "../src/engine/events.ts";
import { addCounters, createToken, dealDamage, gainLife, moveCard, tokenDef } from "../src/engine/ops.ts";
import { possibleTargets } from "../src/engine/targets.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/anim-pakal-thousandth-moon.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => !["Plains", "Mountain"].includes(n));
const me = { name: "Me", commanders: ["Anim Pakal, Thousandth Moon"], cards: [{ name: "Plains", count: 20 }, { name: "Mountain", count: 6 }, { name: "Urabrask's Forge", count: 1 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Llanowar Elves", count: 1 }, { name: "Sol Ring", count: 1 }] };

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
    inst.enteredTurn = s.turn;
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 60;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

/** Traite les événements accumulés par des opérations directes, puis résout la pile. */
function settleAll(s: GameState): GameState {
  processEvents(cards, s);
  flushTriggers(cards, s);
  return resolveAll(s);
}

const mana = (s: GameState, n: number, color: "W" | "R" | "C" = "C") => (s.players[0].manaPool[color] += n);
const ab = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));
const choose = (s: GameState, mode: number) => act(s, { type: "choose", player: s.pending!.player, mode });

/** Répond au choix en cours sans rien choisir (cibles de déclenchements, défausse…). */
function skipPending(s: GameState): GameState {
  const p = s.pending!;
  if (p.kind === "triggerTargets") {
    const specs = abilityOf(cards, s, p.item)?.targets ?? [];
    const targets = specs.map((spec) => possibleTargets(s, cards, spec, p.player, p.item.source)[0]).filter(Boolean);
    return act(s, { type: "choose", player: p.player, targets });
  }
  if (p.kind === "spellTargets") return act(s, { type: "choose", player: p.player, targets: [] });
  if (p.kind === "declareAttackers") return act(s, { type: "declareAttackers", player: p.player, attacks: [] });
  if (p.kind === "declareBlockers") return act(s, { type: "declareBlockers", player: p.player, blocks: [] });
  if (p.kind === "discard") return act(s, { type: "discard", player: p.player, iids: s.players[p.player].hand.slice(0, p.count) });
  if (p.kind === "yesNo") return act(s, { type: "choose", player: p.player, yes: false });
  return act(s, { type: "choose", player: p.player, mode: 0 });
}

/** Avance jusqu'à l'étape de fin du tour du joueur 0. */
function toEndStep(s: GameState): GameState {
  let guard = 80;
  while (s.step !== "end" && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
  return resolveAll(s);
}

/** Passe jusqu'à la déclaration des attaquants du joueur 0, puis déclare ces attaques. */
function attack(s: GameState, attackers: { iid: string; defender: number }[]): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
  return act(s, { type: "declareAttackers", player: 0, attacks: attackers.map((a) => ({ attacker: a.iid, defender: a.defender })) });
}

describe("deck Anim Pakal : couverture", () => {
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

describe("deck Anim Pakal : règles du moteur", () => {
  it("Mondrak double les jetons, Elspeth aussi (deux fois : quatre fois plus)", () => {
    const s = ready();
    const soldier = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
    take(s, 0, "Mondrak, Glory Dominus", "battlefield");
    expect(createToken(s, 0, soldier, 1)).toHaveLength(2);
    take(s, 0, "Elspeth, Storm Slayer", "battlefield");
    expect(createToken(s, 0, soldier, 1)).toHaveLength(4);
    expect(createToken(s, 1, soldier, 1)).toHaveLength(1);
  });

  it("Lae'zel : un marqueur de plus sur ses créatures et planeswalkers, pas sur ceux des adversaires", () => {
    const s = ready();
    take(s, 0, "Lae'zel, Vlaakith's Champion", "battlefield");
    const c = take(s, 0, "Luminarch Aspirant", "battlefield");
    addCounters(s, c, "+1/+1", 1);
    expect(s.cards[c].counters["+1/+1"]).toBe(2);
    const basri = take(s, 0, "Basri Ket", "battlefield");
    moveCard(s, basri, "hand");
    moveCard(s, basri, "battlefield");
    expect(s.cards[basri].counters.loyalty).toBe(4);
    const foeDragon = take(s, 1, "Goldspan Dragon", "battlefield");
    addCounters(s, foeDragon, "+1/+1", 1);
    expect(s.cards[foeDragon].counters["+1/+1"]).toBe(1);
  });

  it("Deanna Troi : les autres créatures arrivent avec un marqueur +1/+1 de plus (jetons compris)", () => {
    const s = ready();
    const deanna = take(s, 0, "Deanna Troi, Psychic Counsel", "battlefield");
    expect(s.cards[deanna].counters["+1/+1"] ?? 0).toBe(0);
    const [t] = createToken(s, 0, tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]), 1);
    expect(s.cards[t].counters["+1/+1"]).toBe(1);
    const [u] = createToken(s, 1, tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]), 1);
    expect(s.cards[u].counters["+1/+1"] ?? 0).toBe(0);
  });

  it("Iroas n'est pas une créature sans sept de dévotion, et prévient les blessures aux attaquants", () => {
    const s = ready();
    const iroas = take(s, 0, "Iroas, God of Victory", "battlefield");
    updatePainter(s, cards);
    expect(isCreature(cardData(cards, s.cards[iroas]))).toBe(false);
    for (const n of ["Alibou, Ancient Witness", "Sentinel Sarah Lyons", "Warleader's Call"]) take(s, 0, n, "battlefield");
    updatePainter(s, cards);
    expect(isCreature(cardData(cards, s.cards[iroas]))).toBe(true);
    expect(hasKeyword(cards, s, s.cards[iroas], "Indestructible")).toBe(true);
    const aspirant = take(s, 0, "Luminarch Aspirant", "battlefield");
    expect(hasKeyword(cards, s, s.cards[aspirant], "Menace")).toBe(true);
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.combat = { attacks: [{ attacker: aspirant, defender: 1 }], blocks: [], blockersDeclared: [], attackersDeclared: true, struckFirst: [] } as never;
    dealDamage(s, cards, s.cards[dragon], { kind: "card", iid: aspirant }, 4, false);
    expect(s.cards[aspirant].damage).toBe(0);
    s.combat = null as never;
    dealDamage(s, cards, s.cards[dragon], { kind: "card", iid: aspirant }, 1, false);
    expect(s.cards[aspirant].damage).toBe(1);
  });

  it("Dolmen Gate prévient les blessures de combat aux attaquants, pas les autres", () => {
    const s = ready();
    take(s, 0, "Dolmen Gate", "battlefield");
    const aspirant = take(s, 0, "Luminarch Aspirant", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.combat = { attacks: [{ attacker: aspirant, defender: 1 }], blocks: [], blockersDeclared: [], attackersDeclared: true, struckFirst: [] } as never;
    dealDamage(s, cards, s.cards[dragon], { kind: "card", iid: aspirant }, 4, true);
    expect(s.cards[aspirant].damage).toBe(0);
    dealDamage(s, cards, s.cards[dragon], { kind: "card", iid: aspirant }, 1, false);
    expect(s.cards[aspirant].damage).toBe(1);
  });

  it("Roaming Throne : la capacité d'une autre créature du type choisi se déclenche une fois de plus", () => {
    let s = ready();
    const throne = take(s, 0, "Roaming Throne", "battlefield");
    s.cards[throne].chosenType = "Golem";
    const gate = take(s, 0, "Molten Gatekeeper", "battlefield");
    expect(gate).toBeTruthy();
    createToken(s, 0, tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]), 1);
    processEvents(cards, s);
    expect(s.triggers.filter((t) => t.label.startsWith("Molten Gatekeeper"))).toHaveLength(2);
    s = settleAll(s);
    expect(s.players[1].life).toBe(38);
  });

  it("Soul Warden et gain de vie : les points de vie gagnés ce tour-ci sont comptés (Haliya pioche à 3)", () => {
    let s = ready();
    take(s, 0, "Haliya, Guided by Light", "battlefield");
    const hand = s.players[0].hand.length;
    gainLife(s, 0, 3);
    s = settleAll(s);
    s = toEndStep(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });
});

describe("deck Anim Pakal : cartes", () => {
  it("Anim Pakal : à l'attaque, un marqueur puis autant de Gnomes engagés et attaquants", () => {
    let s = ready();
    const pakal = take(s, 0, "Anim Pakal, Thousandth Moon", "battlefield");
    const aspirant = take(s, 0, "Selfless Spirit", "battlefield");
    s.step = "main1";
    s = attack(s, [{ iid: aspirant, defender: 1 }]);
    s = resolveAll(s);
    // Deux adversaires : le joueur choisit qui les Gnomes attaquent (le premier choix = celui de l'attaquant).
    expect(s.pending?.kind).toBe("chooseMode");
    s = resolveAll(choose(s, 0));
    expect(s.cards[pakal].counters["+1/+1"]).toBe(1);
    const gnomes = Object.values(s.cards).filter((c) => c.name === "Gnome" && c.zone === "battlefield");
    expect(gnomes).toHaveLength(1);
    expect(gnomes[0].tapped).toBe(true);
    expect(s.combat?.attacks.some((a) => a.attacker === gnomes[0].iid && a.defender === 1)).toBe(true);
  });

  it("Voice of Victory : mobilisation 2, deux Guerriers attaquants sacrifiés à la fin du tour", () => {
    let s = ready();
    const voice = take(s, 0, "Voice of Victory", "battlefield");
    s = attack(s, [{ iid: voice, defender: 2 }]);
    s = resolveAll(s);
    s = resolveAll(choose(s, 0));
    const warriors = () => Object.values(s.cards).filter((c) => c.name === "Warrior" && c.zone === "battlefield");
    expect(warriors()).toHaveLength(2);
    expect(s.combat?.attacks.filter((a) => a.defender === 2)).toHaveLength(3);
    s = toEndStep(s);
    expect(warriors()).toHaveLength(0);
  });

  it("Krenko : un marqueur, puis autant de Gobelins que sa force", () => {
    let s = ready();
    const krenko = take(s, 0, "Krenko, Tin Street Kingpin", "battlefield");
    s = resolveAll(attack(s, [{ iid: krenko, defender: 1 }]));
    expect(s.cards[krenko].counters["+1/+1"]).toBe(1);
    expect(Object.values(s.cards).filter((c) => c.name === "Goblin" && c.zone === "battlefield")).toHaveLength(2);
  });

  it("Basri Ket −2 : une créature non-jeton qui attaque crée un Soldat engagé et attaquant", () => {
    let s = ready();
    const basri = take(s, 0, "Basri Ket", "battlefield");
    s.cards[basri].counters.loyalty = 3;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: basri, ability: ab(s, basri, "−2"), targets: [] }));
    expect(s.players[0].soldierTurn).toBe(s.turn);
    const aspirant = take(s, 0, "Luminarch Aspirant", "battlefield");
    s = resolveAll(attack(s, [{ iid: aspirant, defender: 1 }]));
    s = resolveAll(choose(s, 0));
    expect(Object.values(s.cards).filter((c) => c.name === "Soldier" && c.zone === "battlefield" && c.tapped)).toHaveLength(1);
  });

  it("Luminarch Aspirant : un marqueur au début du combat", () => {
    let s = ready();
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    let guard = 40;
    while (s.step !== "beginCombat" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: asp }] });
    s = resolveAll(s);
    expect(s.cards[asp].counters["+1/+1"]).toBe(1);
  });

  it("Giver of Runes : la protection contre l'incolore prévient les blessures d'une source incolore", () => {
    let s = ready();
    const giver = take(s, 0, "Giver of Runes", "battlefield");
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    s = resolveAll(act(s, { type: "activate", player: 0, iid: giver, ability: 0, targets: [{ kind: "card", iid: asp }] }));
    expect(s.pending?.kind).toBe("chooseMode");
    s = choose(s, 5); // Incolore
    expect(s.cards[asp].grants).toContain("Protection from colorless");
    const rock = take(s, 1, "Sol Ring", "battlefield");
    dealDamage(s, cards, s.cards[rock], { kind: "card", iid: asp }, 3, false);
    expect(s.cards[asp].damage).toBe(0);
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    dealDamage(s, cards, s.cards[dragon], { kind: "card", iid: asp }, 1, false);
    expect(s.cards[asp].damage).toBe(1);
  });

  it("Mother of Runes : protection contre le rouge", () => {
    let s = ready();
    const mother = take(s, 0, "Mother of Runes", "battlefield");
    s = resolveAll(act(s, { type: "activate", player: 0, iid: mother, ability: 0, targets: [{ kind: "card", iid: mother }] }));
    s = choose(s, 3);
    expect(s.cards[mother].grants).toContain("Protection from red");
  });

  it("Boros Charm : 4 blessures, indestructible, double initiative", () => {
    let s = ready();
    const charm = take(s, 0, "Boros Charm", "hand");
    mana(s, 1, "R");
    mana(s, 1, "W");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: charm, targets: [{ kind: "player", player: 1 }] }));
    expect(s.players[1].life).toBe(36);
    let t = ready();
    const charm2 = take(t, 0, "Boros Charm", "hand");
    const asp = take(t, 0, "Luminarch Aspirant", "battlefield");
    mana(t, 1, "R");
    mana(t, 1, "W");
    t = resolveAll(act(t, { type: "cast", player: 0, iid: charm2, mode: "doublestrike", targets: [{ kind: "card", iid: asp }] }));
    expect(hasKeyword(cards, t, t.cards[asp], "Double strike")).toBe(true);
    let u = ready();
    const charm3 = take(u, 0, "Boros Charm", "hand");
    const sp = take(u, 0, "Selfless Spirit", "battlefield");
    mana(u, 1, "R");
    mana(u, 1, "W");
    u = resolveAll(act(u, { type: "cast", player: 0, iid: charm3, mode: "indestructible", targets: [] }));
    expect(hasKeyword(cards, u, u.cards[sp], "Indestructible")).toBe(true);
  });

  it("Duty Beyond Death : sacrifie une créature, les autres reçoivent un marqueur et l'indestructible", () => {
    let s = ready();
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    const spirit = take(s, 0, "Selfless Spirit", "battlefield");
    const spell = take(s, 0, "Duty Beyond Death", "hand");
    mana(s, 1, "W");
    mana(s, 1);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: spell, costChoices: [spirit] }));
    expect(s.cards[spirit].zone).toBe("graveyard");
    expect(s.cards[asp].counters["+1/+1"]).toBe(1);
    expect(hasKeyword(cards, s, s.cards[asp], "Indestructible")).toBe(true);
  });

  it("The Needs of the Many : prévention des blessures au joueur, exilée ensuite", () => {
    let s = ready();
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    const spell = take(s, 0, "The Needs of the Many", "hand");
    mana(s, 1, "W");
    mana(s, 1);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: spell, costChoices: [asp] }));
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    dealDamage(s, cards, s.cards[dragon], { kind: "player", player: 0 }, 5, false);
    expect(s.players[0].life).toBe(40);
    expect(s.cards[spell].zone).toBe("exile");
  });

  it("Recommission : renvoie une créature de valeur de mana 3 ou moins avec un marqueur de plus", () => {
    let s = ready();
    const asp = take(s, 0, "Luminarch Aspirant", "graveyard");
    const spell = take(s, 0, "Recommission", "hand");
    mana(s, 1, "W");
    mana(s, 1);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: spell, targets: [{ kind: "card", iid: asp }] }));
    expect(s.cards[asp].zone).toBe("battlefield");
    expect(s.cards[asp].counters["+1/+1"]).toBe(1);
  });

  it("Dollmaker's Shop // Porcelain Gallery : lancer une moitié, déverrouiller l'autre ; Gallery fixe force et endurance", () => {
    let s = ready();
    const room = take(s, 0, "Dollmaker's Shop // Porcelain Gallery", "hand");
    mana(s, 1, "W");
    mana(s, 1);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: room }));
    expect(s.cards[room].zone).toBe("battlefield");
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    const mother = take(s, 0, "Mother of Runes", "battlefield");
    expect(power(cards, s, s.cards[asp])).toBe(1);
    mana(s, 4);
    mana(s, 2, "W");
    // Action spéciale : pas de pile, la porte est déverrouillée tout de suite.
    s = act(s, { type: "activate", player: 0, iid: room, ability: ab(s, room, "🔓 Déverrouiller Porcelain Gallery") });
    expect(s.stack).toHaveLength(0);
    expect(s.cards[room].doors).toEqual([true, true]);
    // Deux créatures : chacune a pour force et endurance de base 2.
    expect(power(cards, s, s.cards[asp])).toBe(2);
    expect(toughness(cards, s, s.cards[mother])).toBe(2);
  });

  it("Salle lancée par Porcelain Gallery : on déverrouille ensuite Dollmaker's Shop ; pas deux fois, pas hors phase principale", () => {
    let s = ready();
    const room = take(s, 0, "Dollmaker's Shop // Porcelain Gallery", "hand");
    mana(s, 4);
    mana(s, 2, "W");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: room, mode: "gallery" }));
    expect(s.cards[room].castMode).toBe("gallery");
    const shop = ab(s, room, "🔓 Déverrouiller Dollmaker's Shop");
    expect(cannotActivate(cards, s, 0, s.cards[room], ab(s, room, "🔓 Déverrouiller Porcelain Gallery"))).toMatch(/déjà/);
    expect(cannotActivate(cards, s, 0, s.cards[room], shop)).toBeNull();
    mana(s, 1);
    mana(s, 1, "W");
    s = act(s, { type: "activate", player: 0, iid: room, ability: shop });
    expect(s.cards[room].doors).toEqual([true, true]);
    expect(cannotActivate(cards, s, 0, s.cards[room], shop)).toMatch(/déjà/);
  });

  it("Salle : événement « unlock » à chaque déverrouillage (déclencheurs « quand vous déverrouillez cette porte »)", () => {
    let s = ready();
    const room = take(s, 0, "Dollmaker's Shop // Porcelain Gallery", "battlefield");
    // Les événements sont consommés par applyAction : on appelle la résolution directement.
    activatedAbilities(cards, s, s.cards[room])[ab(s, room, "🔓 Déverrouiller Porcelain Gallery")].resolve({ db: cards, state: s, controller: 0, source: s.cards[room], targets: [] } as never);
    expect(s.events.some((e) => e.kind === "unlock" && e.iid === room && e.amount === 1)).toBe(true);
    expect(s.cards[room].doors).toEqual([true, true]);
  });

  it("Salle : impossible de déverrouiller hors de sa phase principale", () => {
    let s = ready();
    const room = take(s, 0, "Dollmaker's Shop // Porcelain Gallery", "battlefield");
    s.step = "end";
    expect(cannotActivate(cards, s, 0, s.cards[room], ab(s, room, "🔓 Déverrouiller Porcelain Gallery"))).toMatch(/principale/);
  });

  it("Dollmaker's Shop : une créature non-Jouet attaque, un Jouet est créé", () => {
    let s = ready();
    const room = take(s, 0, "Dollmaker's Shop // Porcelain Gallery", "battlefield");
    s.cards[room].castMode = undefined;
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    s = resolveAll(attack(s, [{ iid: asp, defender: 1 }]));
    expect(Object.values(s.cards).filter((c) => c.name === "Toy" && c.zone === "battlefield")).toHaveLength(1);
  });

  it("Esper Sentinel : le premier sort non-créature d'un adversaire fait piocher, sauf s'il paie", () => {
    let s = ready();
    take(s, 0, "Esper Sentinel", "battlefield");
    const ring = take(s, 1, "Sol Ring", "hand");
    s.cards[ring].zone = "stack";
    s.players[1].hand = s.players[1].hand.filter((i) => i !== ring);
    s.players[1].noncreatureCast = { turn: s.turn, n: 1 };
    s.events.push({ kind: "cast", iid: ring, player: 1 });
    const hand = s.players[0].hand.length;
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 1, yes: false });
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Welcoming Vampire : une seule pioche par tour même si plusieurs petites créatures arrivent", () => {
    let s = ready();
    take(s, 0, "Welcoming Vampire", "battlefield");
    const hand = s.players[0].hand.length;
    createToken(s, 0, tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]), 1);
    s = settleAll(s);
    createToken(s, 0, tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]), 1);
    s = settleAll(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Belladonna Took : 1er jeton = 1 PV, 2e = pioche, 3e = marqueurs", () => {
    let s = ready();
    take(s, 0, "Belladonna Took", "battlefield");
    const hand = s.players[0].hand.length;
    const soldier = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
    createToken(s, 0, soldier, 1);
    s = settleAll(s);
    expect(s.players[0].life).toBe(41);
    createToken(s, 0, soldier, 1);
    s = settleAll(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
    createToken(s, 0, soldier, 1);
    s = settleAll(s);
    const toks = Object.values(s.cards).filter((c) => c.name === "Soldier" && c.zone === "battlefield");
    expect(toks.every((t) => t.counters["+1/+1"] === 1)).toBe(true);
  });

  it("Ocelot Pride : en fin de tour, un Chat si on a gagné des PV", () => {
    let s = ready();
    take(s, 0, "Ocelot Pride", "battlefield");
    gainLife(s, 0, 1);
    s = toEndStep(s);
    expect(Object.values(s.cards).filter((c) => c.name === "Cat" && c.zone === "battlefield")).toHaveLength(1);
  });

  it("Reconnaissance : retire une attaquante du combat et la dégage", () => {
    let s = ready();
    const rec = take(s, 0, "Reconnaissance", "battlefield");
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    s = resolveAll(attack(s, [{ iid: asp, defender: 1 }]));
    expect(s.cards[asp].tapped).toBe(true);
    s = resolveAll(act(s, { type: "activate", player: 0, iid: rec, ability: 0, targets: [{ kind: "card", iid: asp }] }));
    expect(s.cards[asp].tapped).toBe(false);
    expect(s.combat?.attacks).toEqual([]);
  });

  it("Skrelv : toxique, ne peut pas bloquer, et les créatures de la couleur choisie ne peuvent pas bloquer la cible", () => {
    let s = ready();
    const skrelv = take(s, 0, "Skrelv, Defector Mite", "battlefield");
    const asp = take(s, 0, "Luminarch Aspirant", "battlefield");
    mana(s, 1, "W");
    s = act(s, { type: "activate", player: 0, iid: skrelv, ability: 0, targets: [{ kind: "card", iid: asp }] });
    s = resolveAll(s);
    s = choose(s, 3); // rouge
    expect(s.cards[asp].grants).toEqual(expect.arrayContaining(["Toxic", "HexproofFrom:R", "NoBlockBy:R"]));
    expect(hasKeyword(cards, s, s.cards[asp], "Toxic")).toBe(true);
  });

  it("Esper/Throne : le Trône de Pharaon fait perdre des PV selon les créatures engagées", () => {
    let s = ready();
    take(s, 0, "Throne of the God-Pharaoh", "battlefield");
    const a = take(s, 0, "Luminarch Aspirant", "battlefield");
    const b = take(s, 0, "Mother of Runes", "battlefield");
    s.cards[a].tapped = true;
    s.cards[b].tapped = true;
    s = toEndStep(s);
    expect(s.players[1].life).toBe(38);
    expect(s.players[2].life).toBe(38);
  });
});

describe("Urabrask's Forge", () => {
  it("chaque combat : un marqueur d'huile et un Horreur X/1, sacrifié à la fin du tour", () => {
    let s = ready();
    const forge = take(s, 0, "Urabrask's Forge", "battlefield");
    let guard = 40;
    while (s.step !== "beginCombat" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = resolveAll(s);
    expect(s.cards[forge].counters.oil).toBe(1);
    const horrors = () => Object.values(s.cards).filter((c) => c.name === "Phyrexian Horror" && c.zone === "battlefield");
    expect(horrors()).toHaveLength(1);
    expect(power(cards, s, horrors()[0])).toBe(1);
    expect(hasKeyword(cards, s, horrors()[0], "Haste")).toBe(true);
    s = toEndStep(s);
    expect(horrors()).toHaveLength(0);
  });
});

describe("import de listes : marqueur foil", () => {
  it("« 721 *F* » et « 721 F » (astérisques perdues au copier-coller) sont ignorés", () => {
    const r = parseDeckList("1x Boros Charm (fdn) 721 F [Protection]\n1x Impact Tremors (fdn) 717 *F* [Burn]\n1x Sol Ring (cmm) 400 [Ramp]\n");
    expect(r.main.map((e) => e.name)).toEqual(["Boros Charm", "Impact Tremors", "Sol Ring"]);
  });
});
