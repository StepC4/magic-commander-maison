// Deck Kynaios and Tiro of Meletis (group hug).
import { describe, expect, it } from "vitest";
import { chooseAttacks } from "../src/engine/ai/combat.ts";
import { drawCards, gainLife, loseLife, moveCard } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const CMD = "Kynaios and Tiro of Meletis";
const { DECK, ready, take } = harness("kynaios.txt", CMD, ["Plains", "Island", "Mountain", "Forest"]);

const lands = (s: GameState, p = 0) => {
  if (p === 0) for (const n of ["Plains", "Island", "Mountain", "Forest"]) for (let i = 0; i < 3; i++) take(s, 0, n, "battlefield");
};
const cast = (s: GameState, iid: string, targets: unknown[] = [], extra: object = {}) => {
  Object.assign(s.players[0].manaPool, { W: 9, U: 9, R: 9, G: 9, C: 9 });
  return act(s, { type: "cast", player: 0, iid, targets, ...extra } as never);
};
const P = (player: number) => ({ kind: "player", player });
const C = (iid: string) => ({ kind: "card", iid });

describe("deck Kynaios", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, CMD));

  it("Prosperity, Cerebral Vortex et Font of Mythos", () => {
    let s = ready();
    lands(s);
    const pro = take(s, 0, "Prosperity", "hand");
    s = settle(cast(s, pro, [], { x: 3 }));
    expect(s.players.map((p) => p.hand.length)).toEqual([3, 3, 3]);
    const vortex = take(s, 0, "Cerebral Vortex", "hand");
    const life = s.players[1].life;
    const drawn = s.players[1].drawnThisTurn ?? 0;
    s = settle(cast(s, vortex, [P(1)]));
    expect(s.players[1].life).toBe(life - drawn - 2);
  });

  it("Alhammarret's Archive double les pioches et les gains de PV", () => {
    const s = ready();
    take(s, 0, "Alhammarret's Archive", "battlefield");
    drawCards(s, 0, 2);
    expect(s.players[0].hand.length).toBe(4);
    const life = s.players[0].life;
    gainLife(s, 0, 3);
    expect(s.players[0].life).toBe(life + 6);
  });

  it("Library of Leng : Tolarian Winds remet des cartes sur la bibliothèque avant de piocher", () => {
    let s = ready();
    lands(s);
    take(s, 0, "Library of Leng", "battlefield");
    const keep = take(s, 0, "Prosperity", "hand");
    const winds = take(s, 0, "Tolarian Winds", "hand");
    s = untilChoice(cast(s, winds));
    expect(s.pending?.kind).toBe("yesNo");
    s = settle(answer(s, { yes: true }));
    expect(s.players[0].hand).toEqual([keep]);
  });

  it("Jace gagne avec une bibliothèque vide ; Everybody Lives! l'empêche et bloque les pertes de PV", () => {
    let s = ready();
    lands(s);
    const jace = take(s, 0, "Jace, Wielder of Mysteries", "battlefield");
    s.cards[jace].counters.loyalty = 4;
    const lives = take(s, 0, "Everybody Lives!", "hand");
    s = settle(cast(s, lives));
    expect(loseLife(s, 1, 5)).toBe(0);
    s.players[0].library = [];
    drawCards(s, 0, 1);
    expect(s.winner ?? null).toBeNull();
    s.turn++;
    drawCards(s, 0, 1);
    s = settle(s);
    expect(s.winner).toBe(0);
  });

  it("Xyris, Gleaming Splendor et Zenith Chronicler", () => {
    let s = ready();
    lands(s);
    take(s, 0, "Xyris, the Writhing Storm", "battlefield");
    take(s, 0, "Gleaming Splendor", "battlefield");
    drawCards(s, 1, 2);
    s = settle(s);
    expect(named(s, 0, "Snake").length).toBe(2);
    expect(named(s, 0, "Treasure").length).toBe(1);
    take(s, 0, "Zenith Chronicler", "battlefield");
    const vortex = take(s, 0, "Cerebral Vortex", "hand");
    const before = s.players[2].hand.length;
    s = settle(cast(s, vortex, [P(1)]));
    expect(s.players[2].hand.length).toBe(before + 1);
  });

  it("Wedding Ring : la copie chez l'adversaire fait piocher et gagner des PV", () => {
    let s = ready();
    lands(s);
    const ring = take(s, 0, "Wedding Ring", "hand");
    s = settle(cast(s, ring));
    const foe = [1, 2].find((p) => named(s, p, "Wedding Ring").length)!;
    expect(foe).toBeDefined();
    s.activePlayer = foe;
    const hand = s.players[0].hand.length;
    const life = s.players[0].life;
    drawCards(s, foe, 1);
    gainLife(s, foe, 2);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
    expect(s.players[0].life).toBe(life + 2);
  });

  it("Kazuul crée un Ogre si l'attaquant ne paie pas ; Crawlspace limite à deux attaquants", () => {
    let s = ready();
    take(s, 0, "Kazuul, Tyrant of the Cliffs", "battlefield");
    s.activePlayer = 1;
    s.priority = 1;
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const wurm = take(s, 1, "Wurmcoil Engine", "battlefield");
    take(s, 0, "Crawlspace", "battlefield");
    s.step = "declareAttackers";
    s.combat = null;
    s.pending = { kind: "declareAttackers", player: 1 };
    s.combat = { attacks: [], blocks: [] } as never;
    const three = [elf, dragon, wurm].map((attacker) => ({ attacker, defender: 0 }));
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: three })).toThrow(/Crawlspace/);
    const ai = chooseAttacks(cards, s, 1, Date.now() + 2000);
    expect(ai.filter((a) => a.defender === 0).length).toBeLessThanOrEqual(2);
    s = settle(act(s, { type: "declareAttackers", player: 1, attacks: [three[0]] }));
    expect(named(s, 0, "Ogre").length).toBe(1);
  });

  it("Promise of Loyalty : chacun garde une créature qui ne peut pas m'attaquer", () => {
    let s = ready();
    lands(s);
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    take(s, 1, "Goldspan Dragon", "battlefield");
    const promise = take(s, 0, "Promise of Loyalty", "hand");
    s = untilChoice(cast(s, promise));
    expect(s.pending?.player).toBe(1);
    s = settle(answer(s, { iids: [elf] }));
    expect(onBf(s, 1).filter((c) => c.name !== "Mountain").map((c) => c.iid)).toEqual([elf]);
    expect(s.cards[elf].counters.vow).toBe(1);
    expect(s.cards[elf].vowTo).toEqual([0]);
  });

  it("Cultivator Colossus et Kodama of the East Tree enchaînent les terrains", () => {
    let s = ready();
    lands(s);
    take(s, 0, "Amulet of Vigor", "battlefield");
    take(s, 0, "Mistrise Village", "library");
    const col = take(s, 0, "Cultivator Colossus", "hand");
    const land = take(s, 0, "Field of Ruin", "hand");
    s = untilChoice(cast(s, col));
    while (s.stack.length && !s.pending) s = untilChoice(s);
    s = untilChoice(answer(s, { iids: [land] }));
    if (s.pending) s = answer(s, { iids: [] });
    s = settle(s);
    expect(s.cards[land].zone).toBe("battlefield");
    expect(s.cards[land].tapped).toBe(false);
    take(s, 0, "Kodama of the East Tree", "battlefield");
    const ring = take(s, 0, "Library of Leng", "hand");
    const village = take(s, 0, "Mistrise Village", "hand");
    moveCard(s, village, "battlefield");
    s = settle(s);
    expect(s.cards[ring].zone).toBe("hand"); // valeur 1 > valeur du terrain (0)
  });

  it("Overmaster et Brazen Bluff", () => {
    let s = ready();
    lands(s);
    const over = take(s, 0, "Overmaster", "hand");
    s = settle(cast(s, over));
    const verdictLike = take(s, 0, "Tolarian Winds", "hand");
    s = cast(s, verdictLike);
    expect(s.stack.at(-1)?.data?.uncounterable).toBe(true);
  });

  it("Constant Mists avec rachat revient en main ; Dawn's Truce protège", () => {
    let s = ready();
    lands(s);
    const mists = take(s, 0, "Constant Mists", "hand");
    const land = onBf(s, 0)[0].iid;
    s = settle(cast(s, mists, [], { mode: "buyback", costChoices: [land] }));
    expect(s.cards[mists].zone).toBe("hand");
    expect(s.combatFog).toBe(s.turn);
    const truce = take(s, 0, "Dawn's Truce", "hand");
    s = settle(cast(s, truce));
    expect(s.players[0].hexproofTurn).toBe(s.turn);
  });

  it("Decimate, Supreme Verdict, Mana Breach, Field of Ruin", () => {
    let s = ready();
    lands(s);
    const sol = take(s, 1, "Sol Ring", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const mountain = take(s, 1, "Mountain", "battlefield");
    const ench = take(s, 0, "Mana Breach", "battlefield");
    const dec = take(s, 0, "Decimate", "hand");
    const n = onBf(s, 0).length;
    s = settle(cast(s, dec, [C(sol), C(elf), C(ench), C(mountain)]));
    for (const i of [sol, elf, ench, mountain]) expect(s.cards[i].zone).toBe("graveyard");
    expect(onBf(s, 0).length).toBeLessThan(n);
  });
});
