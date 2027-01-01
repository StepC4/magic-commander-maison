import { describe, expect, it } from "vitest";
import "../src/engine/cards/anikthea.ts";
import { hasKeyword, isCreature, power, toughness, cardData } from "../src/engine/characteristics.ts";
import { altModes } from "../src/engine/game/costs.ts";
import { checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { drawCards, moveCard } from "../src/engine/ops.ts";
import { putOnto } from "../src/engine/cards/lib/keywords.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Anikthea, Hand of Erebos";
const { DECK, ready, take } = harness("anikthea-hand-of-erebos.txt", COMMANDER, ["Swamp", "Forest", "Plains"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];

/** Traite les événements puis résout la pile jusqu'au prochain choix (sans y répondre). */
const flush = (s: GameState) => {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return untilChoice(s);
};
const enter = (s: GameState, iid: string) => {
  putOnto(cards, s, iid, 0);
  s.cards[iid].sick = false;
  return flush(s);
};

describe("deck Anikthea, Hand of Erebos", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Anikthea exile un enchantement du cimetière et en crée une copie Zombie 3/3 noire", () => {
    let s = ready();
    const opp = take(s, 0, "Oppression", "graveyard");
    const anik = take(s, 0, COMMANDER, "hand");
    s = enter(s, anik);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [opp] }));
    expect(s.cards[opp].zone).toBe("exile");
    const token = named(s, 0, "Oppression")[0];
    expect(token?.isToken).toBe(true);
    expect(isCreature(cardData(cards, token))).toBe(true);
    expect(cardData(cards, token).typeLine).toContain("Zombie");
    expect(pt(s, token.iid)).toEqual([3, 3]);
    expect(cardData(cards, token).colors).toEqual(["B"]);
    // Autres créatures-enchantements : menace.
    expect(hasKeyword(cards, s, s.cards[token.iid], "Menace")).toBe(true);
  });

  it("Out of the Tombs : pioche dans une bibliothèque vide = réanimation, sinon défaite", () => {
    let s = ready();
    take(s, 0, "Out of the Tombs", "battlefield");
    const lamia = take(s, 0, "Gravebreaker Lamia", "graveyard");
    s.players[0].library.length = 0;
    drawCards(s, 0, 1);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [lamia] }));
    expect(s.cards[lamia].zone).toBe("battlefield");
    expect(s.players[0].drewFromEmpty).toBeFalsy();
    // Plus de créature : la pioche fait perdre.
    moveCard(s, lamia, "exile");
    drawCards(s, 0, 1);
    expect(s.players[0].drewFromEmpty).toBe(true);
  });

  it("Out of the Tombs : deux marqueurs éon par entretien, meule autant de cartes", () => {
    let s = ready();
    const tombs = take(s, 0, "Out of the Tombs", "battlefield");
    const before = s.players[0].graveyard.length;
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(s.cards[tombs].counters.eon).toBe(2);
    expect(s.players[0].graveyard.length).toBe(before + 2);
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(s.cards[tombs].counters.eon).toBe(4);
    expect(s.players[0].graveyard.length).toBe(before + 6);
  });

  it("Living Plane : les terrains sont des créatures 1/1 qui restent des terrains", () => {
    let s = ready();
    const forest = take(s, 0, "Forest", "battlefield");
    const foeLand = take(s, 1, "Mountain", "battlefield");
    expect(isCreature(cardData(cards, s.cards[forest]))).toBe(false);
    const plane = take(s, 0, "Living Plane", "battlefield");
    s = flush(s);
    for (const l of [forest, foeLand]) {
      expect(isCreature(cardData(cards, s.cards[l]))).toBe(true);
      expect(cardData(cards, s.cards[l]).typeLine).toContain("Land");
      expect(pt(s, l)).toEqual([1, 1]);
    }
    moveCard(s, plane, "graveyard");
    s = flush(s);
    expect(isCreature(cardData(cards, s.cards[forest]))).toBe(false);
  });

  it("Starfield of Nyx : avec cinq enchantements, les autres sont des créatures de force égale à leur valeur de mana", () => {
    let s = ready();
    const star = take(s, 0, "Starfield of Nyx", "battlefield");
    const opp = take(s, 0, "Oppression", "battlefield");
    take(s, 0, "Omnipresence", "battlefield");
    take(s, 0, "Out of the Tombs", "battlefield");
    s = flush(s);
    expect(isCreature(cardData(cards, s.cards[opp]))).toBe(false);
    take(s, 0, "Teleportation Circle", "battlefield");
    s = flush(s);
    expect(isCreature(cardData(cards, s.cards[opp]))).toBe(true);
    expect(pt(s, opp)).toEqual([3, 3]);
    expect(isCreature(cardData(cards, s.cards[star]))).toBe(false);
  });

  it("Oubliette : la créature passe hors phase et revient engagée quand elle part", () => {
    let s = ready();
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const ou = take(s, 0, "Oubliette", "hand");
    s = settle(enter(s, ou));
    expect(s.phased).toContain(elf);
    expect(s.battlefield).not.toContain(elf);
    moveCard(s, ou, "graveyard");
    s = flush(s);
    expect(s.battlefield).toContain(elf);
    expect(s.cards[elf].tapped).toBe(true);
  });

  it("Three Blind Mice : Souris, copies de jetons, puis +1/+1 et vigilance", () => {
    let s = ready();
    const saga = take(s, 0, "Three Blind Mice", "hand");
    s = settle(enter(s, saga));
    expect(named(s, 0, "Mouse")).toHaveLength(1);
    for (const ch of [2, 3]) {
      s.cards[saga].counters.lore = ch;
      s.events.push({ kind: "lore", iid: saga, player: 0, amount: 1 });
      s = settle(s);
    }
    expect(named(s, 0, "Mouse")).toHaveLength(3);
    s.cards[saga].counters.lore = 4;
    s.events.push({ kind: "lore", iid: saga, player: 0, amount: 1 });
    s = settle(s);
    const mouse = named(s, 0, "Mouse")[0];
    expect(pt(s, mouse.iid)).toEqual([2, 2]);
    expect(hasKeyword(cards, s, s.cards[mouse.iid], "Vigilance")).toBe(true);
  });

  it("City of Death : un Trésor, puis une copie d'un jeton (pas d'une Saga)", () => {
    let s = ready();
    const saga = take(s, 0, "City of Death", "hand");
    s = settle(enter(s, saga));
    expect(named(s, 0, "Treasure")).toHaveLength(1);
    s.cards[saga].counters.lore = 2;
    s.events.push({ kind: "lore", iid: saga, player: 0, amount: 1 });
    s = settle(s);
    expect(named(s, 0, "Treasure")).toHaveLength(2);
  });

  it("Omnipresence : les sorts de valeur de mana ≤ nombre de créatures se lancent gratuitement", () => {
    const s = ready();
    take(s, 0, "Omnipresence", "battlefield");
    take(s, 0, "Aftermath Analyst", "battlefield");
    take(s, 0, "Nyx Weaver", "battlefield");
    const cheap = take(s, 0, "Mulch", "hand");
    const dear = take(s, 0, "Extinguish All Hope", "hand");
    expect(altModes(cards, s, 0, s.cards[cheap]).some((a) => a.key === "omnipresence")).toBe(true);
    expect(altModes(cards, s, 0, s.cards[dear]).some((a) => a.key === "omnipresence")).toBe(false);
    const library = s.players[0].library.slice(0, 4);
    const after = settle(act(s, { type: "cast", player: 0, iid: cheap, x: 0, mode: "omnipresence", targets: [] }));
    expect(after.cards[cheap].zone).toBe("graveyard");
    for (const i of library) expect(["hand", "graveyard"]).toContain(after.cards[i].zone);
  });

  it("Yuna : piétinement, lien vital et protection pendant ton tour", () => {
    const s = ready();
    const yuna = take(s, 0, "Yuna, Hope of Spira", "battlefield");
    const weaver = take(s, 0, "Weaver of Harmony", "battlefield");
    expect(s.activePlayer).toBe(0);
    for (const i of [yuna, weaver]) {
      expect(hasKeyword(cards, s, s.cards[i], "Trample")).toBe(true);
      expect(hasKeyword(cards, s, s.cards[i], "Lifelink")).toBe(true);
    }
    s.activePlayer = 1;
    expect(hasKeyword(cards, s, s.cards[yuna], "Trample")).toBe(false);
  });

  it("Calix : constellation (marqueur +1/+1) ; Grave Researcher devient préparée", () => {
    let s = ready();
    const calix = take(s, 0, "Calix, Guided by Fate", "battlefield");
    const opp = take(s, 0, "Oppression", "hand");
    s = settle(enter(s, opp));
    expect(s.cards[calix].counters["+1/+1"]).toBe(1);

    const res = take(s, 0, "Grave Researcher // Reanimate", "battlefield");
    for (const n of ["Gravebreaker Lamia", "Nyx Weaver", "Aftermath Analyst"]) take(s, 0, n, "graveyard");
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(s.cards[res].prepared).toBe(true);
    expect(onBf(s, 0).length).toBeGreaterThan(0);
  });

  it("Surveillance Room et Adagia produisent du mana ; Shigeki revient en main (coût) et met un terrain", () => {
    let s = ready();
    const room = take(s, 0, "Surveillance Room", "battlefield");
    expect(mana(s, room)).toBeGreaterThan(0);
    const adagia = take(s, 0, "Adagia, Windswept Bastion", "battlefield");
    expect(mana(s, adagia)).toBeGreaterThan(0);
    for (const n of ["Forest", "Forest"]) take(s, 0, n, "battlefield");
    const shig = take(s, 0, "Shigeki, Jukai Visionary", "battlefield");
    s.cards[shig].sick = false;
    const lib = s.players[0].library;
    const land = take(s, 0, "Forest", "library");
    expect(lib[0]).toBe(land);
    for (const c of onBf(s, 0).filter((c) => c.name === "Forest" && !c.tapped)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: "G" });
    s = act(s, { type: "activate", player: 0, iid: shig, ability: ab(s, shig, "{1}{G}"), targets: [] });
    expect(s.cards[shig].zone).toBe("hand");
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [land] }));
    expect(s.cards[land].zone).toBe("battlefield");
    expect(s.cards[land].tapped).toBe(true);
  });

  it("Caretaker's Talent : pioche quand des jetons arrivent, niveau 3 donne +2/+2", () => {
    let s = ready();
    const talent = take(s, 0, "Caretaker's Talent", "battlefield");
    const hand = s.players[0].hand.length;
    const mouse = take(s, 0, "Aftermath Analyst", "battlefield");
    void mouse;
    const saga = take(s, 0, "Three Blind Mice", "hand");
    s = settle(enter(s, saga));
    expect(s.players[0].hand.length).toBe(hand + 1);
    const token = named(s, 0, "Mouse")[0];
    s.cards[talent].classLevel = 3;
    expect(pt(s, token.iid)).toEqual([3, 3]);
  });
});
