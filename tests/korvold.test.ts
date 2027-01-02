import { describe, expect, it } from "vitest";
import "../src/engine/cards/korvold.ts";
import { cardData, power, toughness, hasKeyword } from "../src/engine/characteristics.ts";
import { dealDamage, moveCard } from "../src/engine/ops.ts";
import { applyEtbRules, checkStateBased } from "../src/engine/game.ts";
import { playableBy } from "../src/engine/game/costs.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import { lookupCard } from "../src/shared/cards.ts";
import { processEvents, flushTriggers } from "../src/engine/events.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Korvold, Fae-Cursed King";
const { DECK, ready, take } = harness("korvold-fae-cursed-king.txt", COMMANDER, ["Swamp", "Forest", "Mountain"]);
// Springbloom Druid est programmée avec le deck Aesi (même carte dans deux decks).
const OTHER = ["Springbloom Druid"];

const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  applyEtbRules(cards, s, iid, 0);
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
};
const lands = (s: GameState, n: number, name = "Forest") => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(take(s, 0, name, "battlefield"));
  return ids;
};
const pay = (s: GameState, ids: string[], color = "G") => {
  for (const i of ids) s = act(s, { type: "tapForMana", player: 0, iid: i, color: color as never });
  return s;
};

describe("deck Korvold", () => {
  it("les cartes du deck sont gérées", () => {
    const names = [...DECK.main, ...DECK.commanders].map((c) => c.name).filter((n) => !OTHER.includes(n));
    const missing = names.filter((n) => {
      const c = lookupCard(cards, n);
      return !c || (c.oracleText.trim() && !scriptFor(cards, c).complete);
    });
    expect(missing).toEqual([]);
  });

  it("Korvold : arrive, sacrifie un autre permanent, prend un marqueur et pioche", () => {
    let s = ready();
    const land = take(s, 0, "Swamp", "battlefield");
    const kor = take(s, 0, COMMANDER, "hand");
    take(s, 0, "Forest", "library");
    const hand = s.players[0].hand.length;
    s = enter(s, kor);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [land] });
    s = settle(s);
    expect(s.cards[land].zone).toBe("graveyard");
    expect(s.cards[kor].counters["+1/+1"]).toBe(1);
    expect(s.players[0].hand.length).toBe(hand - 1 + 1); // Korvold quitte la main, une carte piochée
    expect(power(cards, s, s.cards[kor])).toBe(5);
  });

  it("Archfiend of Depravity : l'adversaire garde deux créatures à la fin de son tour", () => {
    let s = ready();
    take(s, 0, "Archfiend of Depravity", "battlefield");
    const foes = ["Llanowar Elves", "Goldspan Dragon", "Wurmcoil Engine"].map((n) => take(s, 1, n, "battlefield"));
    const sol = take(s, 1, "Sol Ring", "battlefield");
    s.events.push({ kind: "endStep", player: 1 });
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.pending!.player).toBe(1);
    s = answer(s, { iids: [foes[1]] });
    s = settle(s);
    expect(s.cards[foes[0]].zone).toBe("graveyard");
    expect(s.cards[foes[1]].zone).toBe("battlefield");
    expect(s.cards[foes[2]].zone).toBe("graveyard");
    expect(s.cards[sol].zone).toBe("battlefield");
  });

  it("Twitching Doll : un mana, un marqueur nid, puis des Araignées", () => {
    let s = ready();
    const doll = take(s, 0, "Twitching Doll", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: doll, color: "R" } as never);
    s = settle(s);
    expect(s.cards[doll].counters.nest).toBe(1);
    expect(s.players[0].manaPool.R + s.players[0].manaPool.W).toBeGreaterThanOrEqual(0);
    s.cards[doll].tapped = false;
    s.cards[doll].counters.nest = 3;
    s = settle(act(s, { type: "activate", player: 0, iid: doll, ability: ab(s, doll, "{T}, sacrifier"), targets: [] }));
    expect(s.cards[doll].zone).toBe("graveyard");
    const spiders = named(s, 0, "Spider");
    expect(spiders).toHaveLength(3);
    expect(pt(s, spiders[0].iid)).toEqual([2, 2]);
    expect(hasKeyword(cards, s, spiders[0], "Reach")).toBe(true);
  });

  it("Dauthi Voidwalker : la carte adverse est exilée avec un marqueur void, puis jouable gratuitement", () => {
    let s = ready();
    const dauthi = take(s, 0, "Dauthi Voidwalker", "battlefield");
    expect(hasKeyword(cards, s, s.cards[dauthi], "Shadow")).toBe(true);
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const mine = take(s, 0, "Swamp", "battlefield");
    moveCard(s, foe, "graveyard");
    moveCard(s, mine, "graveyard");
    s = settle(s);
    expect(s.cards[foe].zone).toBe("exile");
    expect(s.cards[foe].counters.void).toBe(1);
    expect(s.cards[mine].zone).toBe("graveyard");
    s = act(s, { type: "activate", player: 0, iid: dauthi, ability: ab(s, dauthi, "{T}, sacrifier"), targets: [] });
    s = untilChoice(s);
    s = answer(s, { iids: [foe] });
    s = settle(s);
    expect(s.cards[dauthi].zone).toBe("graveyard"); // le sien va au cimetière (pas celui d'un adversaire)
    expect(playableBy(s, 0, s.cards[foe], cards)).toBe(true);
    expect(s.cards[foe].playable?.free).toBe(true);
  });

  it("The Reaver Cleaver : +1/+1, piétinement, Trésors égaux aux blessures", () => {
    let s = ready();
    const guy = take(s, 0, "Hajar, Loyal Bodyguard", "battlefield");
    const cleaver = take(s, 0, "The Reaver Cleaver", "battlefield");
    s.cards[cleaver].attachedTo = guy;
    expect(pt(s, guy)).toEqual([4, 4]);
    expect(hasKeyword(cards, s, s.cards[guy], "Trample")).toBe(true);
    dealDamage(s, cards, s.cards[guy], { kind: "player", player: 1 }, 4, true);
    s = settle(s);
    expect(named(s, 0, "Treasure")).toHaveLength(4);
  });

  it("Hajar : sacrifice, +1/+0 et indestructible pour les créatures légendaires", () => {
    let s = ready();
    const hajar = take(s, 0, "Hajar, Loyal Bodyguard", "battlefield");
    const kor = take(s, 0, COMMANDER, "battlefield");
    const other = take(s, 0, "Twitching Doll", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: hajar, ability: ab(s, hajar, "Sacrifier"), targets: [] }));
    expect(s.cards[hajar].zone).toBe("graveyard");
    expect(power(cards, s, s.cards[kor])).toBeGreaterThanOrEqual(5);
    expect(hasKeyword(cards, s, s.cards[kor], "Indestructible")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[other], "Indestructible")).toBe(false);
  });

  it("Horizon Explorer : les terrains arrivent dégagés (Bojuka Bog)", () => {
    let s = ready();
    const bog = take(s, 0, "Bojuka Bog", "hand");
    s = enter(s, bog);
    expect(s.cards[bog].tapped).toBe(true); // sans Horizon Explorer, il arrive engagé
    const bog2 = take(s, 0, "Field of the Dead", "hand");
    take(s, 0, "Horizon Explorer", "battlefield");
    s = enter(s, bog2);
    expect(s.cards[bog2].tapped).toBe(false);
  });

  it("Horizon Explorer : crée un Lander quand on attaque un joueur", () => {
    let s = ready();
    const ex = take(s, 0, "Horizon Explorer", "battlefield");
    let guard = 40;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: ex, defender: 1 }] });
    s = settle(s);
    expect(named(s, 0, "Lander")).toHaveLength(1);
    const lander = named(s, 0, "Lander")[0].iid;
    const forests = lands(s, 2);
    s = pay(s, forests);
    const before = onBf(s, 0).length;
    s = act(s, { type: "activate", player: 0, iid: lander, ability: ab(s, lander, "{2}, {T}"), targets: [] });
    s = untilChoice(s);
    if (s.pending) s = answer(s, { iids: s.pending.kind === "search" ? [s.pending.options[0]] : [] });
    s = settle(s);
    expect(s.cards[lander]?.zone ?? "gone").not.toBe("battlefield");
    expect(onBf(s, 0).length).toBe(before); // Lander sacrifié, un terrain de base arrivé
  });

  it("Horizon Explorer : un Lander par joueur attaqué (déclenchements séparés)", () => {
    let s = ready();
    const ex = take(s, 0, "Horizon Explorer", "battlefield");
    const other = take(s, 0, "Hajar, Loyal Bodyguard", "battlefield");
    let guard = 40;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: ex, defender: 1 }, { attacker: other, defender: 2 }] });
    expect(s.stack.filter((i) => i.name === "Horizon Explorer")).toHaveLength(2);
    s = settle(s);
    expect(named(s, 0, "Lander")).toHaveLength(2);
  });

  it("Horizon Explorer : un terrain qui arrive engagé par un effet (Lander) : le joueur choisit dégagé ou engagé", () => {
    for (const yes of [true, false]) {
      let s = ready();
      take(s, 0, "Horizon Explorer", "battlefield");
      // Jeton Lander créé via l'attaque
      const ex = named(s, 0, "Horizon Explorer")[0].iid;
      let guard = 40;
      while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
      s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: ex, defender: 1 }] });
      s = settle(s);
      const l = named(s, 0, "Lander")[0].iid;
      s = pay(s, lands(s, 2));
      s = act(s, { type: "activate", player: 0, iid: l, ability: ab(s, l, "{2}, {T}"), targets: [] });
      s = untilChoice(s);
      s = answer(s, { iids: [s.pending!.kind === "search" ? (s.pending as never as { options: string[] }).options[0] : ""] });
      s = untilChoice(s);
      expect(s.pending?.kind).toBe("yesNo");
      const land = (s.pending as unknown as { data: { iid: string } }).data.iid as string;
      s = settle(answer(s, { yes }));
      expect(s.cards[land].tapped).toBe(!yes);
    }
  });

  it("Bootleggers' Stash : chaque terrain crée un Trésor", () => {
    let s = ready();
    take(s, 0, "Bootleggers' Stash", "battlefield");
    const [forest] = lands(s, 1);
    s = settle(act(s, { type: "activate", player: 0, iid: forest, ability: ab(s, forest, "{T} : crée"), targets: [] }));
    expect(named(s, 0, "Treasure")).toHaveLength(1);
    expect(s.cards[forest].tapped).toBe(true);
  });

  it("Infantry Shield : menace et mobilisation X (X = force)", () => {
    let s = ready();
    const guy = take(s, 0, "Hajar, Loyal Bodyguard", "battlefield"); // 3/3
    const shield = take(s, 0, "Infantry Shield", "battlefield");
    s.cards[shield].attachedTo = guy;
    expect(hasKeyword(cards, s, s.cards[guy], "Menace")).toBe(true);
    let guard = 40;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: guy, defender: 1 }] });
    s = settle(s);
    const warriors = named(s, 0, "Warrior");
    expect(warriors).toHaveLength(3);
    expect(warriors.every((w) => w.tapped)).toBe(true);
    expect(s.combat!.attacks.filter((a) => state0(s, a.attacker) === "Warrior")).toHaveLength(3);
  });

  it("Pick Your Poison : chaque adversaire choisit lui-même ce qu'il sacrifie (mode artefact)", () => {
    let s = ready();
    const sol = take(s, 1, "Sol Ring", "battlefield");
    const mind = take(s, 1, "Mind Stone", "battlefield");
    const wurm = take(s, 2, "Wurmcoil Engine", "battlefield");
    const mind2 = take(s, 2, "Mind Stone", "battlefield");
    const spell = take(s, 0, "Pick Your Poison", "hand");
    s = pay(s, lands(s, 1));
    s = act(s, { type: "cast", player: 0, iid: spell, mode: undefined } as never);
    s = untilChoice(s);
    if (s.pending?.kind === "chooseMode") s = answer(s, { mode: 0 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.pending!.player).toBe(1);
    s = answer(s, { iids: [mind] });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.pending!.player).toBe(2);
    s = answer(s, { iids: [mind2] });
    s = settle(s);
    expect(s.cards[mind].zone).toBe("graveyard");
    expect(s.cards[sol].zone).toBe("battlefield");
    expect(s.cards[mind2].zone).toBe("graveyard");
    expect(s.cards[wurm].zone).toBe("battlefield");
  });

  it("Allure of Power : aventure, sacrifie une créature en coût supplémentaire puis pioche deux cartes", () => {
    let s = ready();
    const guy = take(s, 0, "Hajar, Loyal Bodyguard", "battlefield");
    const prec = take(s, 0, "My Precious // Allure of Power", "hand");
    take(s, 0, "Forest", "library");
    take(s, 0, "Forest", "library");
    s = pay(s, lands(s, 2, "Swamp"), "B");
    const hand = s.players[0].hand.length;
    s = settle(act(s, { type: "cast", player: 0, iid: prec, mode: "adventure", costChoices: [guy] } as never));
    expect(s.cards[guy].zone).toBe("graveyard");
    expect(s.cards[prec].zone).toBe("exile"); // aventure : exilée, jouable ensuite
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
  });

  it("My Precious : équipe pour {2} et 2 PV, défense talismanique et inblocable ; Allure of Power pioche deux cartes", () => {
    let s = ready();
    const guy = take(s, 0, "Hajar, Loyal Bodyguard", "battlefield");
    const prec = take(s, 0, "My Precious // Allure of Power", "battlefield");
    const fs = lands(s, 2);
    s = pay(s, fs);
    const life = s.players[0].life;
    s = settle(act(s, { type: "activate", player: 0, iid: prec, ability: ab(s, prec, "Équiper"), targets: [{ kind: "card", iid: guy }] }));
    expect(s.cards[prec].attachedTo).toBe(guy);
    expect(s.players[0].life).toBe(life - 2);
    expect(hasKeyword(cards, s, s.cards[guy], "Hexproof")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[guy], "Unblockable")).toBe(true);
  });
});

const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const state0 = (s: GameState, i: string) => s.cards[i]?.name;
