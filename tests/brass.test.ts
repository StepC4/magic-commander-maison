import { describe, expect, it } from "vitest";
import { dealDamage } from "../src/engine/ops.ts";
import { power, toughness, hasKeyword } from "../src/engine/characteristics.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("brass.txt", "Admiral Brass, Unsinkable", ["Island", "Swamp", "Mountain"]);

const treasures = (s: ReturnType<typeof ready>) => s.battlefield.map((i) => s.cards[i]).filter((c) => c.controller === 0 && /treasure|trésor/i.test(c.name)).length;
const mana = (s: ReturnType<typeof ready>) => Object.assign(s.players[0].manaPool, { U: 6, B: 6, R: 6 });

describe("Admiral Brass", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Admiral Brass, Unsinkable"));

  it("Admiral Brass relève un Pirate du cimetière en 4/4 avec la célérité", () => {
    let s = ready();
    const brass = take(s, 0, "Admiral Brass, Unsinkable", "battlefield");
    const pirate = take(s, 0, "Siren Stormtamer", "graveyard");
    let guard = 30;
    while (s.cards[pirate].zone !== "battlefield" && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") break;
      s = s.pending || s.stack.length ? settle(s) : act(s, { type: "pass", player: s.priority });
    }
    s = settle(s);
    expect(s.cards[brass].zone).toBe("battlefield");
    expect(s.cards[pirate].zone).toBe("battlefield");
    expect(power(cards, s, s.cards[pirate])).toBe(4);
    expect(s.cards[pirate].counters.finality).toBe(1);
    expect(hasKeyword(cards, s, s.cards[pirate], "Haste")).toBe(true);
  });

  it("Beckett Brass donne +1/+1 aux autres Pirates", () => {
    const s = ready();
    const siren = take(s, 0, "Siren Stormtamer", "battlefield");
    take(s, 0, "Admiral Beckett Brass", "battlefield");
    expect(power(cards, s, s.cards[siren])).toBe(2);
    expect(toughness(cards, s, s.cards[siren])).toBe(2);
  });

  it("Malcolm crée un Trésor par adversaire blessé, Angrath's Marauders double les blessures", () => {
    let s = ready();
    const malcolm = take(s, 0, "Malcolm, Keen-Eyed Navigator", "battlefield");
    dealDamage(s, cards, s.cards[malcolm], { kind: "player", player: 1 }, 2, true);
    s = settle(s);
    expect(treasures(s)).toBe(1);
    take(s, 0, "Angrath's Marauders", "battlefield");
    const life = s.players[2].life;
    dealDamage(s, cards, s.cards[malcolm], { kind: "player", player: 2 }, 2, true);
    expect(s.players[2].life).toBe(life - 4);
  });

  it("Ramirez fait perdre 2 points de vie et crée deux Trésors", () => {
    let s = ready();
    mana(s);
    const life = s.players[0].life;
    const r = take(s, 0, "Ramirez DePietro, Pillager", "hand");
    s = settle(act(s, { type: "cast", player: 0, iid: r }));
    expect(s.players[0].life).toBe(life - 2);
    expect(treasures(s)).toBe(2);
  });

  it("Glint-Horn Buccaneer blesse chaque adversaire à la défausse", () => {
    let s = ready();
    take(s, 0, "Glint-Horn Buccaneer", "battlefield");
    mana(s);
    const card = take(s, 0, "Darkness", "hand");
    const loot = take(s, 0, "Faithless Looting", "hand");
    const before = s.players.map((p) => p.life);
    s = settle(act(s, { type: "cast", player: 0, iid: loot }));
    expect(s.cards[card].zone).toBe("graveyard");
    expect(s.players[1].life).toBeLessThan(before[1]);
    expect(s.players[2].life).toBeLessThan(before[2]);
  });

  it("The Indomitable se pilote avec 3 de force et devient une créature 6/6", () => {
    let s = ready();
    const ship = take(s, 0, "The Indomitable", "battlefield");
    const crew = take(s, 0, "Angrath's Marauders", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: ship, ability: ab(s, ship, "Équipage"), costChoices: [crew] } as never));
    expect(power(cards, s, s.cards[ship])).toBe(6);
    expect(toughness(cards, s, s.cards[ship])).toBe(6);
  });

  it("Aggravated Assault dégage les créatures et ajoute un combat", () => {
    let s = ready();
    mana(s);
    const a = take(s, 0, "Aggravated Assault", "battlefield");
    const siren = take(s, 0, "Siren Stormtamer", "battlefield");
    s.cards[siren].tapped = true;
    s = settle(act(s, { type: "activate", player: 0, iid: a, ability: 0 }));
    expect(s.cards[siren].tapped).toBe(false);
    expect(s.extraAfterMain).toBe(1);
  });

  it("Ragavan se lance en ruée et revient en main à l'étape de fin", () => {
    let s = ready();
    mana(s);
    const r = take(s, 0, "Ragavan, Nimble Pilferer", "hand");
    s = settle(act(s, { type: "cast", player: 0, iid: r, mode: "dash" } as never));
    expect(s.cards[r].zone).toBe("battlefield");
    let guard = 60;
    while (s.cards[r].zone === "battlefield" && s.activePlayer === 0 && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [] });
      else s = s.pending || s.stack.length ? settle(s) : act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[r].zone).toBe("hand");
  });

  it("Zara met une créature attaquante depuis la main d'un adversaire regardé", () => {
    let s = ready();
    const zara = take(s, 0, "Zara, Renegade Recruiter", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "hand");
    let guard = 30;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: zara, defender: 1 }] });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [elf] });
    expect(s.cards[elf].zone).toBe("battlefield");
    expect(s.cards[elf].controller).toBe(0);
    expect(s.combat?.attacks.some((x) => x.attacker === elf && x.defender === 1)).toBe(true);
  });
});
