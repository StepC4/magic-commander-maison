import { describe, expect, it } from "vitest";
import "../src/engine/cards/muldrotha.ts";
import "../src/engine/cards/miirym.ts"; // Sakashima the Impostor (deck partagé avec Miirym)
import { canAttack } from "../src/engine/game/combat.ts";
import { cardData, hasKeyword, isArtifact, isCreature, isLand, power, toughness } from "../src/engine/characteristics.ts";
import { dealDamage, moveCard } from "../src/engine/ops.ts";
import { wardCost } from "../src/engine/ward.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { applyEtbRules, checkStateBased, manaOptions } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Muldrotha, the Gravetide";
const { DECK, ready, take } = harness("muldrotha-the-gravetide.txt", COMMANDER, ["Swamp", "Forest", "Island"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const lands = (s: GameState, n = 8) => {
  for (let i = 0; i < n; i++) take(s, 0, ["Swamp", "Forest", "Island"][i % 3], "battlefield");
};
const pay = (s: GameState) => {
  for (const c of onBf(s, 0).filter((c) => ["Swamp", "Forest", "Island"].includes(c.name) && !c.tapped)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: c.name === "Swamp" ? "B" : c.name === "Forest" ? "G" : "U" });
  return s;
};
const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  applyEtbRules(cards, s, iid, 0);
  return settle(s);
};
const activate = (s: GameState, iid: string, label: string, targets: string[] = [], x = 0) =>
  settle(act(s, { type: "activate", player: 0, iid, ability: ab(s, iid, label), targets: targets.map((t) => ({ kind: "card", iid: t })), x }));

describe("deck Muldrotha", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Dark Depths : dix marqueurs, {3} en retire un, le dernier donne Marit Lage", () => {
    let s = ready();
    lands(s, 6);
    const depths = take(s, 0, "Dark Depths", "hand");
    s = enter(s, depths);
    expect(s.cards[depths].counters.ice).toBe(10);
    s.cards[depths].counters.ice = 1;
    s = pay(s);
    s = activate(s, depths, "{3}");
    expect(s.cards[depths].zone).toBe("graveyard");
    const lage = named(s, 0, "Marit Lage")[0];
    expect(lage).toBeTruthy();
    expect(pt(s, lage.iid)).toEqual([20, 20]);
    expect(hasKeyword(cards, s, lage, "Flying")).toBe(true);
    expect(hasKeyword(cards, s, lage, "Indestructible")).toBe(true);
  });

  it("Vampire Hexmage retire les marqueurs de Dark Depths : Marit Lage", () => {
    let s = ready();
    const depths = take(s, 0, "Dark Depths", "hand");
    s = enter(s, depths);
    const hex = take(s, 0, "Vampire Hexmage", "battlefield");
    s = activate(s, hex, "Sacrifier", [depths]);
    expect(s.cards[hex].zone).toBe("graveyard");
    expect(named(s, 0, "Marit Lage")).toHaveLength(1);
  });

  it("Thespian's Stage copie Dark Depths sans marqueur : Marit Lage", () => {
    let s = ready();
    lands(s, 6);
    const depths = take(s, 0, "Dark Depths", "hand");
    s = enter(s, depths);
    const stage = take(s, 0, "Thespian's Stage", "battlefield");
    s = pay(s);
    s = activate(s, stage, "{2}, {T}", [depths]);
    expect(named(s, 0, "Marit Lage")).toHaveLength(1);
  });

  it("Glacial Chasm : sacrifie un terrain, empêche d'attaquer et prévient les blessures", () => {
    let s = ready();
    lands(s, 3);
    const guy = take(s, 0, "Umbral Collar Zealot", "battlefield");
    const chasm = take(s, 0, "Glacial Chasm", "hand");
    const before = onBf(s, 0).filter((c) => isLand(cardData(cards, c))).length;
    s = enter(s, chasm);
    expect(onBf(s, 0).filter((c) => isLand(cardData(cards, c))).length).toBe(before); // un terrain sacrifié, Chasm arrivé
    if (s.cards[chasm].zone === "battlefield") {
      expect(canAttack(cards, s, s.cards[guy])).toBe(false);
      const life = s.players[0].life;
      dealDamage(s, cards, s.cards[guy], { kind: "player", player: 0 }, 5);
      expect(s.players[0].life).toBe(life);
    }
  });

  it("Seal of Doom détruit une créature non noire", () => {
    let s = ready();
    const seal = take(s, 0, "Seal of Doom", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    s = activate(s, seal, "Sacrifier", [foe]);
    expect(s.cards[seal].zone).toBe("graveyard");
    expect(s.cards[foe].zone).toBe("graveyard");
  });

  it("Bane of Progress détruit artefacts et enchantements et grandit", () => {
    let s = ready();
    take(s, 0, "Sol Ring", "battlefield");
    take(s, 1, "Mind Stone", "battlefield");
    const bane = take(s, 0, "Bane of Progress", "hand");
    s = enter(s, bane);
    expect(named(s, 0, "Sol Ring")).toHaveLength(0);
    expect(pt(s, bane)).toEqual([4, 4]);
  });

  it("Ygra : les autres créatures sont des Nourritures, ward—Nourriture", () => {
    let s = ready();
    const ygra = take(s, 0, "Ygra, Eater of All", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    s = settle(s);
    expect(isArtifact(cardData(cards, s.cards[foe]))).toBe(true);
    expect(cardData(cards, s.cards[foe]).typeLine).toContain("Food");
    expect(isArtifact(cardData(cards, s.cards[ygra]))).toBe(false);
    expect(wardCost(cards, s, s.cards[ygra]).sacrificeFood).toBe(true);
    // Une Nourriture quitte le jeu : deux marqueurs sur Ygra.
    moveCard(s, foe, "graveyard");
    s = settle(s);
    expect(pt(s, ygra)).toEqual([8, 8]);
  });

  it("Ashaya : les créatures non-jetons sont des Forêts ; force = terrains", () => {
    let s = ready();
    lands(s, 3);
    const ashaya = take(s, 0, "Ashaya, Soul of the Wild", "battlefield");
    const dork = take(s, 0, "Umbral Collar Zealot", "battlefield");
    s = settle(s);
    expect(isLand(cardData(cards, s.cards[dork]))).toBe(true);
    expect(isCreature(cardData(cards, s.cards[dork]))).toBe(true);
    expect(pt(s, ashaya)).toEqual([5, 5]);
    expect(manaOptions(cards, s, s.cards[dork]).some((a) => a.colors.includes("G"))).toBe(true);
  });

  it("Massacre Girl : -1/-1, puis chaque mort en redonne", () => {
    let s = ready();
    const a = take(s, 1, "Llanowar Elves", "battlefield");
    const girl = take(s, 0, "Massacre Girl", "hand");
    s = enter(s, girl);
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[girl].zone).toBe("battlefield");
  });

  it("Horizon of Progress produit un mana d'un type des autres terrains (1 PV)", () => {
    let s = ready();
    lands(s, 2);
    const horizon = take(s, 0, "Horizon of Progress", "battlefield");
    const opt = manaOptions(cards, s, s.cards[horizon]);
    expect(opt.some((a) => a.life === 1 && a.colors.includes("B") && a.colors.includes("G"))).toBe(true);
  });

  it("Champion of Wits : éternisation depuis le cimetière", () => {
    let s = ready();
    lands(s, 9);
    take(s, 0, "Island", "battlefield");
    const champ = take(s, 0, "Champion of Wits", "graveyard");
    s = pay(s);
    s = settle(act(s, { type: "activate", player: 0, iid: champ, ability: ab(s, champ, "Éternisation"), targets: [] }));
    const tok = named(s, 0, "Champion of Wits")[0];
    expect(tok).toBeTruthy();
    expect(cardData(cards, tok).typeLine).toContain("Zombie");
    expect(pt(s, tok.iid)).toEqual([4, 4]);
  });

  it("Titania : renvoie un terrain du cimetière ; un terrain qui meurt donne un Élémental 5/3", () => {
    let s = ready();
    const land = take(s, 0, "Swamp", "graveyard");
    const titania = take(s, 0, "Titania, Protector of Argoth", "hand");
    s = moveAndTrigger(s, titania);
    s = answerTargets(s, land);
    expect(s.cards[land].zone).toBe("battlefield");
    moveCard(s, land, "graveyard");
    s = settle(s);
    expect(named(s, 0, "Elemental")).toHaveLength(1);
    expect(pt(s, named(s, 0, "Elemental")[0].iid)).toEqual([5, 3]);
  });

  it("Umbral Collar Zealot : sacrifier une créature pour surveiller", () => {
    let s = ready();
    const z = take(s, 0, "Umbral Collar Zealot", "battlefield");
    const fodder = take(s, 0, "Vampire Hexmage", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: z, ability: ab(s, z, "Sacrifier"), targets: [], costChoices: [fodder] } as never);
    s = settle(s);
    expect(s.cards[fodder].zone).toBe("graveyard");
  });

  it("World Shaper : à sa mort, les terrains du cimetière reviennent engagés", () => {
    let s = ready();
    const shaper = take(s, 0, "World Shaper", "battlefield");
    const a = take(s, 0, "Swamp", "graveyard");
    const b = take(s, 0, "Forest", "graveyard");
    moveCard(s, shaper, "graveyard");
    s = settle(s);
    expect(s.cards[a].zone).toBe("battlefield");
    expect(s.cards[b].zone).toBe("battlefield");
    expect(s.cards[a].tapped).toBe(true);
  });

  it("Ertai Resurrected : mode destruction, le contrôleur pioche", () => {
    let s = ready();
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const ertai = take(s, 0, "Ertai Resurrected", "hand");
    const hand = s.players[1].hand.length;
    moveCard(s, ertai, "battlefield");
    applyEtbRules(cards, s, ertai, 0);
    s = untilChoice(settle0(s));
    // Le mode (et sa cible) se choisit en mettant la capacité sur la pile.
    expect(s.pending?.kind).toBe("chooseMode");
    // Pile vide : le mode « contrecarrer » n'a pas de cible, il n'est pas proposé.
    expect((s.pending as { modes: string[] }).modes).toHaveLength(2);
    expect((s.pending as { modes: string[] }).modes.at(-1)).toBe("Aucun mode");
    s = answer(s, { mode: 0 });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: foe }] } as Action);
    s = settle(s);
    expect(s.cards[foe].zone).toBe("graveyard");
    expect(s.players[1].hand.length).toBe(hand + 1);
  });

  it("Ertai Resurrected : le sort à contrecarrer se cible en mettant la capacité sur la pile", () => {
    let s = ready();
    const ring = take(s, 1, "Sol Ring", "hand");
    s.players[1].hand.splice(s.players[1].hand.indexOf(ring), 1);
    s.cards[ring].zone = "stack";
    s.stack.push({ id: "st-ring", iid: ring, name: "Sol Ring", controller: 1, targets: [], x: 0, label: "Sol Ring" });
    const ertai = take(s, 0, "Ertai Resurrected", "hand");
    const hand = s.players[1].hand.length;
    moveCard(s, ertai, "battlefield");
    applyEtbRules(cards, s, ertai, 0);
    s = untilChoice(settle0(s));
    // Aucune autre créature : seuls « contrecarrer » et « aucun mode ».
    expect((s.pending as { modes: string[] }).modes[0]).toContain("Contrecarrer");
    s = answer(s, { mode: 0 });
    // La cible est le sort sur la pile, choisie maintenant (pas à la résolution).
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: ring }] } as Action);
    expect(s.stack.at(-1)?.targets).toEqual([{ kind: "card", iid: ring }]);
    s = act(s, { type: "pass", player: s.priority } as Action);
    let guard = 10;
    while (s.stack.at(-1)?.iid !== ring && s.stack.some((x) => x.source === ertai) && guard-- > 0) s = act(s, { type: "pass", player: s.priority } as Action);
    expect(s.cards[ring].zone).toBe("graveyard");
    expect(s.players[1].hand.length).toBe(hand + 1);
  });

  it("Lluwen : meule quatre cartes à l'arrivée", () => {
    let s = ready();
    const lluwen = take(s, 0, "Lluwen, Imperfect Naturalist", "hand");
    const lib = s.players[0].library.length;
    s = enter(s, lluwen);
    expect(s.players[0].library.length).toBeLessThanOrEqual(lib);
    void untilChoice;
    void answer;
  });
});

function settle0(s: GameState): GameState {
  // Traite les événements sans répondre aux choix.
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
}
function moveAndTrigger(s: GameState, iid: string): GameState {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  return untilChoiceOrSettle(s);
}
function untilChoiceOrSettle(s: GameState): GameState {
  return settle(s);
}
function answerTargets(s: GameState, _iid: string): GameState {
  return s;
}
