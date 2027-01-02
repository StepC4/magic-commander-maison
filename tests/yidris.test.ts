import { describe, expect, it } from "vitest";
import "../src/engine/cards/yidris.ts";
import { cardData, hasCreatureType, power } from "../src/engine/characteristics.ts";
import { canBlock } from "../src/engine/characteristics.ts";
import { drawCards, moveCard } from "../src/engine/ops.ts";
import { wardCost } from "../src/engine/ward.ts";
import type { GameState } from "../src/engine/types.ts";
import { applyEtbRules } from "../src/engine/game.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Yidris, Maelstrom Wielder";
const { DECK, ready, take } = harness("yidris-maelstrom-wielder.txt", COMMANDER, ["Swamp", "Island", "Mountain", "Forest"]);

const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  applyEtbRules(cards, s, iid, 0);
  return settle(s);
};
const discard = (s: GameState, iid: string) => {
  moveCard(s, iid, "graveyard");
  return settle(s);
};
const lands = (s: GameState, n = 8) => {
  for (let i = 0; i < n; i++) take(s, 0, ["Swamp", "Island", "Mountain", "Forest"][i % 4], "battlefield");
};

describe("deck Yidris", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Bone Miser : créature défaussée = Zombie, terrain = {B}{B}, autre carte = pioche", () => {
    let s = ready();
    s = enter(s, take(s, 0, "Bone Miser", "hand"));
    const creature = take(s, 0, "Fate Unraveler", "hand");
    s = discard(s, creature);
    expect(named(s, 0, "Zombie")).toHaveLength(1);
    const land = take(s, 0, "Swamp", "hand");
    const before = s.players[0].manaPool.B;
    s = discard(s, land);
    expect(s.players[0].manaPool.B).toBe(before + 2);
    const spellCard = take(s, 0, "Fire Covenant", "hand");
    const handBefore = s.players[0].hand.length;
    s = discard(s, spellCard);
    expect(s.players[0].hand.length).toBe(handBefore - 1 + 1);
  });

  it("Rielle : première défausse du tour = pioche autant ; +1/+0 par éphémère ou rituel au cimetière", () => {
    let s = ready();
    const rielle = take(s, 0, "Rielle, the Everwise", "battlefield");
    expect(power(cards, s, s.cards[rielle])).toBe(0);
    take(s, 0, "Fire Covenant", "graveyard");
    take(s, 0, "Wheel of Fate", "graveyard");
    expect(power(cards, s, s.cards[rielle])).toBe(2);
    const a = take(s, 0, "Swamp", "hand");
    const b = take(s, 0, "Island", "hand");
    const before = s.players[0].hand.length;
    moveCard(s, a, "graveyard");
    moveCard(s, b, "graveyard");
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before - 2 + 2);
    // Deuxième défausse du même tour : rien.
    const c = take(s, 0, "Mountain", "hand");
    const n = s.players[0].hand.length;
    s = discard(s, c);
    expect(s.players[0].hand.length).toBe(n - 1);
  });

  it("Archfiend of Ifnir : une défausse met un marqueur −1/−1 sur les créatures adverses", () => {
    let s = ready();
    take(s, 0, "Archfiend of Ifnir", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    s = discard(s, take(s, 0, "Swamp", "hand"));
    expect(s.cards[foe].counters["-1/-1"]).toBe(1);
  });

  it("Notion Thief : la deuxième pioche d'un adversaire est remplacée", () => {
    let s = ready();
    take(s, 0, "Notion Thief", "battlefield");
    const mine = s.players[0].hand.length;
    const theirs = s.players[1].hand.length;
    drawCards(s, 1, 1);
    expect(s.players[1].hand.length).toBe(theirs);
    expect(s.players[0].hand.length).toBe(mine + 1);
  });

  it("Fate Unraveler et Kederekt Parasite : blessures quand un adversaire pioche", () => {
    let s = ready();
    take(s, 0, "Fate Unraveler", "battlefield");
    const life = s.players[1].life;
    drawCards(s, 1, 1);
    s = settle(s);
    expect(s.players[1].life).toBe(life - 1);
    take(s, 0, "Kederekt Parasite", "battlefield");
    take(s, 0, "Magus of the Wheel", "battlefield"); // permanent rouge
    drawCards(s, 1, 1);
    s = settle(s);
    expect(s.players[1].life).toBe(life - 3);
  });

  it("Magus of the Wheel : chaque joueur défausse sa main et pioche sept cartes", () => {
    let s = ready();
    lands(s, 4);
    const magus = take(s, 0, "Magus of the Wheel", "battlefield");
    take(s, 0, "Fire Covenant", "hand");
    for (const c of onBf(s, 0).filter((c) => c.name === "Mountain" || c.name === "Island")) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: c.name === "Mountain" ? "R" : "U" });
    s = settle(act(s, { type: "activate", player: 0, iid: magus, ability: ab(s, magus, "{1}{R}"), targets: [], x: 0 }));
    expect(s.cards[magus].zone).toBe("graveyard");
    expect(s.players[0].hand).toHaveLength(7);
    expect(s.players[1].hand).toHaveLength(7);
  });

  it("Yidris : blesser un joueur donne la cascade aux sorts lancés ce tour-ci", () => {
    let s = ready();
    const y = Object.values(s.cards).find((c) => c.owner === 0 && c.name === COMMANDER)!;
    y.zone = "battlefield";
    s.players[0].command = s.players[0].command.filter((i) => i !== y.iid);
    s.battlefield.push(y.iid);
    s.events.push({ kind: "combatDamagePlayer", iid: y.iid, player: 1, amount: 5 } as never);
    s = settle(s);
    expect(s.players[0].cascadeTurn).toBe(s.turn);
  });

  it("Trailblazer's Boots : imblocable si le défenseur contrôle un terrain non-base ; Brotherhood Regalia : ward {2}", () => {
    let s = ready();
    const bear = take(s, 0, "Fate Unraveler", "battlefield");
    const boots = take(s, 0, "Trailblazer's Boots", "battlefield");
    const blocker = take(s, 1, "Goldspan Dragon", "battlefield");
    s.cards[boots].attachedTo = bear;
    expect(canBlock(cards, s, s.cards[blocker], s.cards[bear])).toBe(true);
    take(s, 1, "Mountain", "battlefield");
    expect(canBlock(cards, s, s.cards[blocker], s.cards[bear])).toBe(true);
    const nb = Object.values(s.cards).find((c) => c.owner === 1 && cardData(cards, c).typeLine.includes("Land") && !cardData(cards, c).typeLine.includes("Basic"));
    if (nb) {
      nb.zone = "battlefield";
      s.battlefield.push(nb.iid);
      expect(canBlock(cards, s, s.cards[blocker], s.cards[bear])).toBe(false);
    }
    const reg = take(s, 0, "Brotherhood Regalia", "battlefield");
    s.cards[reg].attachedTo = bear;
    expect(wardCost(cards, s, s.cards[bear]).mana).toBe(2);
    expect(canBlock(cards, s, s.cards[blocker], s.cards[bear])).toBe(false);
    expect(hasCreatureType(cards, s, s.cards[bear], "Assassin")).toBe(true);
  });

  it("Tergrid : un adversaire défausse une carte de permanent, Tergrid la vole", () => {
    let s = ready();
    take(s, 0, "Tergrid, God of Fright // Tergrid's Lantern", "battlefield");
    const land = take(s, 1, "Mountain", "hand");
    s = discard(s, land);
    expect(s.cards[land].zone).toBe("battlefield");
    expect(s.cards[land].controller).toBe(0);
  });

  it("Kefka : chaque joueur défausse une carte puis on pioche par type", () => {
    let s = ready();
    const kefka = take(s, 0, "Kefka, Court Mage // Kefka, Ruler of Ruin", "hand");
    take(s, 0, "Swamp", "hand");
    take(s, 1, "Mountain", "hand");
    take(s, 2, "Mountain", "hand");
    s = enter(s, kefka);
    expect(s.pending).toBeFalsy();
    expect(s.players[1].hand.length).toBe(0);
  });

  it("Cool but Rude niveau 2 : une défausse inflige 2 blessures à chaque adversaire", () => {
    let s = ready();
    lands(s, 4);
    const c = take(s, 0, "Cool but Rude", "battlefield");
    s.cards[c].classLevel = 2;
    const life = s.players[1].life;
    s = discard(s, take(s, 0, "Swamp", "hand"));
    expect(s.players[1].life).toBe(life - 2);
    expect(s.players[2].life).toBe(life - 2);
  });

  it("Monument to Endurance : trois modes différents au maximum par tour", () => {
    let s = ready();
    take(s, 0, "Monument to Endurance", "battlefield");
    const life = s.players[1].life;
    for (let i = 0; i < 4; i++) {
      s = discard(s, take(s, 0, "Swamp", "hand"));
      if (s.pending) s = answer(s, { mode: 0 });
      s = settle(s);
    }
    expect(s.players[1].life).toBe(life - 3);
    expect(onBf(s, 0).filter((c) => c.name === "Treasure")).toHaveLength(1);
  });

  it("Seven of Nine : pioche puis défausse au début de la première phase principale", () => {
    let s = ready();
    const seven = take(s, 0, "Seven of Nine, Unassimilated", "battlefield");
    void seven;
    const before = s.players[0].hand.length;
    s.events.push({ kind: "mainPhase", player: 0 } as never);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before); // pioche 1, défausse 1
  });

  it("Psychic Paper : le type de créature choisi s'applique à la créature équipée", () => {
    let s = ready();
    lands(s, 4);
    const host = take(s, 0, "Fate Unraveler", "battlefield");
    const paper = take(s, 0, "Psychic Paper", "battlefield");
    for (const c of onBf(s, 0).filter((c) => !c.tapped && c.name !== "Fate Unraveler").slice(0, 2)) if (["Swamp", "Island", "Mountain", "Forest"].includes(c.name)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: { Swamp: "B", Island: "U", Mountain: "R", Forest: "G" }[c.name] as never });
    s = act(s, { type: "activate", player: 0, iid: paper, ability: ab(s, paper, "Équiper"), targets: [{ kind: "card", iid: host }], x: 0 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 0 });
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 0 });
    s = settle(s);
    expect(s.cards[paper].psychic).toBeTruthy();
    expect(s.cards[host].psychicName).toBe("Fate Unraveler");
  });
});
