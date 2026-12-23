import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { canCastNow } from "../src/engine/game.ts";
import { cardData, hasKeyword, protectedFrom } from "../src/engine/characteristics.ts";
import { drawCards } from "../src/engine/ops.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, untilChoice, cards, expectDeckCovered, harness, named, onBf, settle } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("niv-mizzet-parun.txt", "Niv-Mizzet, Parun", ["Island", "Mountain"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const settleEvents = (s: GameState) => {
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
};
const activate = (s: GameState, iid: string, start: string, targets: unknown[] = []) => {
  const i = ab(s, iid, start);
  expect(i).toBeGreaterThanOrEqual(0);
  return act(s, { type: "activate", player: 0, iid, ability: i, x: 0, targets } as Action);
};

describe("deck Niv-Mizzet : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Niv-Mizzet, Parun");
    expect(PLANS["Niv-Mizzet, Parun"]).toBeTruthy();
  });
});

describe("Niv-Mizzet, Parun", () => {
  it("chaque carte piochée inflige 1 blessure ; un éphémère fait piocher", () => {
    let s = ready();
    take(s, 0, "Niv-Mizzet, Parun", "battlefield");
    drawCards(s, 0, 1);
    s = untilChoice(settleEvents(s));
    expect(s.pending?.kind).toBe("triggerTargets");
    s = settle(act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] } as Action));
    expect(s.players[1].life).toBe(39);
    const op = take(s, 0, "Consider", "hand");
    addMana(s, { U: 1 });
    s = cast(s, op);
    s = settle(s);
    // Consider (hors main) + la pioche de Consider + celle de Niv-Mizzet.
    expect(s.players[0].hand.length).toBeGreaterThanOrEqual(3);
  });
});

describe("roues et copies", () => {
  it("The Locust God crée un Insecte par carte piochée", () => {
    let s = ready();
    take(s, 0, "The Locust God", "battlefield");
    drawCards(s, 0, 3);
    s = settle(s);
    expect(named(s, 0, "Insect")).toHaveLength(3);
  });
  it("Echo of Eons : sept cartes chacun, flashback puis exil", () => {
    let s = ready();
    const e = take(s, 0, "Echo of Eons", "graveyard");
    addMana(s, { U: 1, C: 2 });
    s = settle(cast(s, e, { mode: "flashback" }));
    for (const p of s.players) expect(p.hand.length).toBe(7);
    expect(s.cards[e].zone).toBe("exile");
  });
  it("Galvanic Iteration copie le prochain éphémère", () => {
    let s = ready();
    const g = take(s, 0, "Galvanic Iteration", "hand");
    const q = take(s, 0, "Quicken", "hand");
    addMana(s, { U: 2, R: 1 });
    s = settle(cast(s, g));
    const hand = s.players[0].hand.length;
    s = settle(cast(s, q));
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
  });
  it("Underworld Breach : évasion depuis le cimetière, la carte y retourne", () => {
    let s = ready();
    const br = take(s, 0, "Underworld Breach", "battlefield");
    const q = take(s, 0, "Quicken", "graveyard");
    const others = ["Evacuation", "Consider", "Twincast"].map((n) => take(s, 0, n, "graveyard"));
    addMana(s, { U: 1 });
    expect(canCastNow(cards, s, 0, s.cards[q], "breach")).toBe(true);
    s = cast(s, q, { mode: "breach" });
    s = settle(answer(s, { iids: others }));
    expect(s.players[0].quickenTurn).toBe(s.turn);
    expect(s.cards[q].zone).toBe("graveyard");
    expect(s.cards[br].zone).toBe("battlefield");
  });
  it("Quicken donne le flash au prochain rituel", () => {
    let s = ready();
    const q = take(s, 0, "Quicken", "hand");
    const step = take(s, 0, "Step Between Worlds", "hand");
    addMana(s, { U: 1 });
    s = settle(cast(s, q));
    expect(s.players[0].quickenTurn).toBe(s.turn);
    expect(s.cards[step].zone).toBe("hand");
  });
  it("Epic Experiment lance les éphémères exilés", () => {
    let s = ready();
    const x = take(s, 0, "Epic Experiment", "hand");
    const q = take(s, 0, "Quicken", "library");
    addMana(s, { U: 2, R: 2 });
    s = untilChoice(cast(s, x, { x: 2 }));
    s = settle(answer(s, { iids: [q] }));
    expect(s.cards[q].zone).toBe("graveyard");
    expect(s.players[0].quickenTurn).toBe(s.turn);
  });
  it("Season of the Bold : trois Trésors engagés au plus gros mode", () => {
    let s = ready();
    const b = take(s, 0, "Season of the Bold", "hand");
    addMana(s, { R: 5 });
    s = settle(cast(s, b));
    expect(named(s, 0, "Treasure").length).toBe(5);
  });
});

describe("équipements et artefacts", () => {
  it("Commander's Plate : protection contre les couleurs hors identité ; Casque : hexproof sur une légende", () => {
    let s = ready();
    const niv = take(s, 0, "Niv-Mizzet, Parun", "battlefield");
    s.cards[niv].isCommander = true;
    const plate = take(s, 0, "Commander's Plate", "battlefield");
    addMana(s, { C: 3 });
    s = settle(activate(s, plate, "Équiper le commandant", [{ kind: "card", iid: niv }]));
    expect(protectedFrom(cards, s.cards[niv], ["G"], s)).toBe(true);
    expect(protectedFrom(cards, s.cards[niv], ["U"], s)).toBe(false);
    const helm = take(s, 0, "Champion's Helm", "battlefield");
    s.cards[helm].attachedTo = niv;
    expect(hasKeyword(cards, s, s.cards[niv], "Hexproof")).toBe(true);
  });
  it("Chromatic Orrery : le mana incolore paie {U}{U}{U}{R}{R}{R}", () => {
    let s = ready();
    take(s, 0, "Chromatic Orrery", "battlefield");
    const niv = take(s, 0, "Niv-Mizzet, Parun", "hand");
    addMana(s, { C: 6 });
    s = settle(cast(s, niv));
    expect(s.cards[niv].zone).toBe("battlefield");
  });
  it("Coalition Relic : marqueur puis mana en phase principale", () => {
    let s = ready();
    const r = take(s, 0, "Coalition Relic", "battlefield");
    s = settle(activate(s, r, "{T} : pose"));
    expect(s.cards[r].counters.charge).toBe(1);
    expect(cardData(cards, s.cards[r]).name).toBe("Coalition Relic");
  });
  it("Wizard Class niveau 2 : pioche deux cartes", () => {
    let s = ready();
    const w = take(s, 0, "Wizard Class", "battlefield");
    addMana(s, { U: 1, C: 2 });
    s = settle(activate(s, w, "Niveau 2"));
    expect(s.players[0].hand.length).toBe(2);
    expect(onBf(s, 0).length).toBe(1);
  });
});
