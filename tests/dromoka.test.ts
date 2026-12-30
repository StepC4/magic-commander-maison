import { describe, expect, it } from "vitest";
import { scriptFor } from "../src/engine/cardScripts.ts";
import { canCastNow, barracudaLocked } from "../src/engine/game/costs.ts";
import { revoked } from "../src/engine/game/lands.ts";
import { checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { cardData, hasKeyword, isCreature, isLand, power, toughness } from "../src/engine/characteristics.ts";
import { addCounters, destroy } from "../src/engine/ops.ts";
import type { GameEvent } from "../src/engine/cardScripts.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Dromoka, the Eternal";
const { DECK, ready, take } = harness("dromoka-the-eternal.txt", COMMANDER, ["Forest", "Plains"]);
const lands = (s: GameState) => {
  Object.assign(s.players[0].manaPool, { W: 30, G: 30, C: 30 });
  for (let i = 0; i < 3; i++) {
    take(s, 0, "Forest", "battlefield");
    take(s, 0, "Plains", "battlefield");
  }
};
const cast = (s: GameState, iid: string, targets: string[] = []) => settle(act(s, { type: "cast", player: 0, iid, targets: targets.map((t) => ({ kind: "card", iid: t })) }));
const castUntilChoice = (s: GameState, iid: string, targets: string[] = []) => untilChoice(act(s, { type: "cast", player: 0, iid, targets: targets.map((t) => ({ kind: "card", iid: t })) }));
/** Lance un événement, met les déclenchements sur la pile et les résout jusqu'au premier choix. */
const fire = (s: GameState, ev: GameEvent) => {
  s.events.push(ev);
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return untilChoice(s);
};
const counters = (s: GameState, iid: string) => s.cards[iid].counters["+1/+1"] ?? 0;
const attack = (s: GameState, ids: string[], defender = 1) => {
  s.step = "declareAttackers";
  s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
  s.pending = { kind: "declareAttackers", player: 0 };
  return act(s, { type: "declareAttackers", player: 0, attacks: ids.map((attacker) => ({ attacker, defender })) });
};

describe("deck Dromoka", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Dromoka : un Dragon attaque, renforcement 2 sur la créature de plus faible endurance", () => {
    let s = ready();
    lands(s);
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    const lord = take(s, 0, "Enduring Scalelord", "battlefield");
    s = settle(attack(s, [dromoka]));
    expect(counters(s, lord)).toBe(2);
    expect(counters(s, dromoka)).toBe(0);
  });

  it("Ambitious Dragonborn arrive avec la plus grande force", () => {
    let s = ready();
    lands(s);
    take(s, 0, COMMANDER, "battlefield");
    const d = take(s, 0, "Ambitious Dragonborn", "hand");
    s = cast(s, d);
    expect(counters(s, d)).toBe(5);
  });

  it("Invigorating Surge, Loading Zone et Enduring Scalelord", () => {
    let s = ready();
    lands(s);
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    const lord = take(s, 0, "Enduring Scalelord", "battlefield");
    s = cast(s, take(s, 0, "Invigorating Surge", "hand"), [dromoka]);
    expect(counters(s, dromoka)).toBe(2);
    expect(counters(s, lord)).toBeGreaterThanOrEqual(1);
    take(s, 0, "Loading Zone", "battlefield");
    const before = counters(s, dromoka);
    addCounters(s, dromoka, "+1/+1", 1);
    expect(counters(s, dromoka)).toBe(before + 2);
  });

  it("Canopy Gargantuan met autant de marqueurs que l'endurance", () => {
    let s = ready();
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Canopy Gargantuan", "battlefield");
    s = settle(fire(s, { kind: "upkeep", player: 0 }));
    expect(counters(s, dromoka)).toBe(5);
  });

  it("Old Gnawbone : autant de Trésors que de blessures", () => {
    let s = ready();
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Old Gnawbone", "battlefield");
    s = settle(fire(s, { kind: "combatDamagePlayer", iid: dromoka, player: 1, amount: 5 }));
    expect(named(s, 0, "Treasure").length).toBe(5);
  });

  it("Broodcaller Scourge met un permanent de la main en jeu", () => {
    let s = ready();
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Broodcaller Scourge", "battlefield");
    const ring = take(s, 0, "Sol Ring", "hand");
    s = fire(s, { kind: "combatDamagePlayer", iid: dromoka, player: 1, amount: 3 });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [ring] }));
    expect(s.cards[ring].zone).toBe("battlefield");
  });

  it("Ancient Bronze Dragon : d20 puis marqueurs sur deux créatures", () => {
    let s = ready();
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    const bronze = take(s, 0, "Ancient Bronze Dragon", "battlefield");
    s = fire(s, { kind: "combatDamagePlayer", iid: bronze, player: 1, amount: 7 });
    s = settle(answer(s, { iids: [dromoka, bronze] }));
    expect(counters(s, dromoka)).toBeGreaterThanOrEqual(1);
    expect(counters(s, bronze)).toBe(counters(s, dromoka));
  });

  it("Clarion Conqueror empêche les capacités activées des artefacts, créatures et planeswalkers", () => {
    const s = ready();
    const ring = take(s, 0, "Sol Ring", "battlefield");
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    expect(revoked(cards, s, s.cards[ring])).toBe(false);
    take(s, 0, "Clarion Conqueror", "battlefield");
    expect(revoked(cards, s, s.cards[ring])).toBe(true);
    expect(revoked(cards, s, s.cards[dromoka])).toBe(true);
    const forest = take(s, 0, "Forest", "battlefield");
    expect(revoked(cards, s, s.cards[forest])).toBe(false);
  });

  it("Dragonlord Dromoka : les adversaires ne lancent pas de sorts pendant ton tour", () => {
    const s = ready();
    expect(barracudaLocked(cards, s, 1)).toBe(false);
    take(s, 0, "Dragonlord Dromoka", "battlefield");
    expect(barracudaLocked(cards, s, 1)).toBe(true);
  });

  it("Earthquake Dragon coûte moins cher avec des Dragons", () => {
    const s = ready();
    take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Canopy Gargantuan", "battlefield");
    const eq = take(s, 0, "Earthquake Dragon", "hand");
    const reduction = scriptFor(cards, cardData(cards, s.cards[eq])).selfReduction!;
    expect(reduction(cards, s, 0, s.cards[eq])).toBe(12);
    expect(canCastNow(cards, s, 0, s.cards[eq])).toBe(true);
  });

  it("Guardian Scalelord : soutien puis il ramène un permanent du cimetière en attaquant", () => {
    let s = ready();
    lands(s);
    const guardian = take(s, 0, "Guardian Scalelord", "hand");
    s = cast(s, guardian);
    const total = onBf(s, 0).reduce((n, c) => n + counters(s, c.iid), 0) + onBf(s, 1).reduce((n, c) => n + counters(s, c.iid), 0);
    expect(total).toBe(1);
    const ring = take(s, 0, "Sol Ring", "graveyard");
    s = fire(s, { kind: "attacks", iid: guardian, player: 0, defender: 1 });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [ring] }));
    expect(s.cards[ring].zone).toBe("battlefield");
  });

  it("Icingdeath, Frost Tyrant laisse un équipement en mourant", () => {
    let s = ready();
    lands(s);
    const icing = take(s, 0, "Icingdeath, Frost Tyrant", "battlefield");
    const lord = take(s, 0, "Enduring Scalelord", "battlefield");
    destroy(s, cards, icing);
    s = settle(s);
    const tongue = named(s, 0, "Icingdeath, Frost Tongue")[0];
    expect(tongue).toBeTruthy();
    const base = power(cards, s, s.cards[lord]);
    s = settle(act(s, { type: "activate", player: 0, iid: tongue.iid, ability: ab(s, tongue.iid, "Équiper"), targets: [{ kind: "card", iid: lord }] }));
    expect(power(cards, s, s.cards[lord])).toBe(base + 2);
  });

  it("Protector of the Wastes exile deux permanents de joueurs différents", () => {
    let s = ready();
    lands(s);
    const foeRing = take(s, 1, "Sol Ring", "battlefield");
    const mine = take(s, 0, "Necklace of Girion", "battlefield");
    s = castUntilChoice(s, take(s, 0, "Protector of the Wastes", "hand"));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [foeRing] });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [mine] }));
    expect(s.cards[foeRing].zone).toBe("exile");
    expect(s.cards[mine].zone).toBe("exile");
  });

  it("Scalelord Reckoner détruit un permanent de l'adversaire qui cible un Dragon", () => {
    let s = ready();
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Scalelord Reckoner", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    s = fire(s, { kind: "targeted", iid: dromoka, controller: 1, item: "x" });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [foe] }));
    expect(s.cards[foe].zone).toBe("graveyard");
  });

  it("Cosmic Cube lance un sort gratuit parmi les six cartes du dessus", () => {
    let s = ready();
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Cosmic Cube", "battlefield");
    const ring = take(s, 0, "Sol Ring", "library");
    s = fire(s, { kind: "attackersDeclared", player: 0, iids: [dromoka] });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [ring] }));
    expect(s.cards[ring].zone).toBe("battlefield");
  });

  it("Dragon's Hoard : un marqueur d'or par Dragon, puis piocher", () => {
    let s = ready();
    lands(s);
    const hoard = take(s, 0, "Dragon's Hoard", "battlefield");
    s = cast(s, take(s, 0, "Icingdeath, Frost Tyrant", "hand"));
    expect(s.cards[hoard].counters.gold).toBe(1);
    const hand = s.players[0].hand.length;
    s = settle(act(s, { type: "activate", player: 0, iid: hoard, ability: ab(s, hoard, "{T}, retirer"), targets: [] }));
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Summon: Bahamut : chapitre IV, blessures égales à la valeur de mana de tes autres permanents", () => {
    let s = ready();
    take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Sol Ring", "battlefield");
    const bahamut = take(s, 0, "Summon: Bahamut", "battlefield");
    const life = s.players[1].life;
    s = settle(fire(s, { kind: "lore", iid: bahamut, player: 0, amount: 4 }));
    expect(s.players[1].life).toBe(life - 6);
  });

  it("Abstergo Entertainment reprend une carte historique et exile les cimetières", () => {
    let s = ready();
    Object.assign(s.players[0].manaPool, { C: 5 });
    const abst = take(s, 0, "Abstergo Entertainment", "battlefield");
    const ring = take(s, 0, "Sol Ring", "graveyard");
    const other = take(s, 0, "Path to Exile", "graveyard");
    s = untilChoice(act(s, { type: "activate", player: 0, iid: abst, ability: ab(s, abst, "{3}"), targets: [] }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [ring] }));
    expect(s.cards[ring].zone).toBe("hand");
    expect(s.cards[other].zone).toBe("exile");
    expect(s.cards[abst].zone).toBe("exile");
  });

  it("Hidden Hideout et Witch's Clinic donnent le lien de vie", () => {
    let s = ready();
    Object.assign(s.players[0].manaPool, { C: 6 });
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    addCounters(s, dromoka, "+1/+1", 1);
    const hideout = take(s, 0, "Hidden Hideout", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: hideout, ability: ab(s, hideout, "{2}"), targets: [{ kind: "card", iid: dromoka }] }));
    expect(hasKeyword(cards, s, s.cards[dromoka], "Lifelink")).toBe(true);
    s = ready();
    Object.assign(s.players[0].manaPool, { C: 6 });
    const d2 = take(s, 0, COMMANDER, "battlefield");
    const clinic = take(s, 0, "Witch's Clinic", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: clinic, ability: ab(s, clinic, "{2}"), targets: [{ kind: "card", iid: d2 }] }));
    expect(hasKeyword(cards, s, s.cards[d2], "Lifelink")).toBe(true);
  });

  it("Nature's Will : engage les terrains adverses et dégage les siens", () => {
    let s = ready();
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    take(s, 0, "Nature's Will", "battlefield");
    const mine = take(s, 0, "Forest", "battlefield");
    s.cards[mine].tapped = true;
    const theirs = take(s, 1, "Mountain", "battlefield");
    s = settle(fire(s, { kind: "combatDamagePlayer", iid: dromoka, player: 1, amount: 5 }));
    expect(s.cards[mine].tapped).toBe(false);
    expect(s.cards[theirs].tapped).toBe(true);
  });

  it("Thickest in the Thicket : marqueurs à l'arrivée, deux cartes en fin de tour", () => {
    let s = ready();
    lands(s);
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    s = cast(s, take(s, 0, "Thickest in the Thicket", "hand"));
    expect(counters(s, dromoka)).toBe(5);
    const hand = s.players[0].hand.length;
    s = settle(fire(s, { kind: "endStep", player: 0 }));
    expect(s.players[0].hand.length).toBe(hand + 2);
  });

  it("Glimpse the Core cherche une Forêt de base engagée", () => {
    let s = ready();
    lands(s);
    const before = onBf(s, 0).filter((c) => c.name === "Forest").length;
    s = castUntilChoice(s, take(s, 0, "Glimpse the Core", "hand"));
    expect(s.pending?.kind).toBe("search");
    s = settle(answer(s, { iids: [(s.pending as unknown as { options: string[] }).options[0]] }));
    const forests = onBf(s, 0).filter((c) => c.name === "Forest");
    expect(forests.length).toBe(before + 1);
  });

  it("Kindred Judgment détruit les créatures qui ne sont pas du type choisi", () => {
    let s = ready();
    lands(s);
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s = castUntilChoice(s, take(s, 0, "Kindred Judgment", "hand"));
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = (s.pending as unknown as { modes: string[] }).modes;
    s = settle(answer(s, { mode: modes.indexOf("Dragon") }));
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(s.cards[dromoka].zone).toBe("battlefield");
  });

  it("Selvala's Stampede : trois votes sauvages, trois créatures en jeu", () => {
    let s = ready();
    lands(s);
    const top = ["Old Gnawbone", "Canopy Gargantuan", "Icingdeath, Frost Tyrant"].map((n) => take(s, 0, n, "library"));
    s = castUntilChoice(s, take(s, 0, "Selvala's Stampede", "hand"));
    for (let i = 0; i < 3; i++) {
      expect(s.pending?.kind).toBe("chooseMode");
      s = answer(s, { mode: 0 });
    }
    s = settle(s);
    for (const iid of top) expect(s.cards[iid].zone).toBe("battlefield");
  });

  it("Solidarity of Heroes double les marqueurs", () => {
    let s = ready();
    lands(s);
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    addCounters(s, dromoka, "+1/+1", 3);
    s = cast(s, take(s, 0, "Solidarity of Heroes", "hand"), [dromoka]);
    expect(counters(s, dromoka)).toBe(6);
  });

  it("Song of the Dryads : un terrain Forêt incolore", () => {
    let s = ready();
    lands(s);
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    s = cast(s, take(s, 0, "Song of the Dryads", "hand"), [foe]);
    const card = cardData(cards, s.cards[foe]);
    expect(isLand(card)).toBe(true);
    expect(isCreature(card)).toBe(false);
    expect(card.typeLine).toContain("Forest");
    expect(card.colors).toEqual([]);
    expect(mana(s, foe)).toBe(1);
  });

  it("Yuna's Whistle : créature en main et marqueurs égaux à sa valeur de mana", () => {
    let s = ready();
    lands(s);
    const dromoka = take(s, 0, COMMANDER, "battlefield");
    const bronze = take(s, 0, "Ancient Bronze Dragon", "library");
    s = castUntilChoice(s, take(s, 0, "Yuna's Whistle", "hand"));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [dromoka] }));
    expect(s.cards[bronze].zone).toBe("hand");
    expect(counters(s, dromoka)).toBe(7);
    expect(toughness(cards, s, s.cards[dromoka])).toBe(12);
  });
});
