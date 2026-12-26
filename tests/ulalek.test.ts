import { describe, expect, it } from "vitest";
import { ab, act, answer, cards, skipPending, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";
import { power, toughness, hasKeyword } from "../src/engine/characteristics.ts";
import { wardCost } from "../src/engine/ward.ts";
import { isValidTarget } from "../src/engine/targets.ts";
import { moveCard } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";

const { DECK, ready, take } = harness("ulalek.txt", "Ulalek, Fused Atrocity", ["Island", "Mountain", "Forest"]);
const colorless = (s: GameState, n: number) => (s.players[0].manaPool.C += n);
const cast = (s: GameState, iid: string, mode?: string) => act(s, { type: "cast", player: 0, iid, ...(mode ? { mode } : {}) } as never);

describe("deck Ulalek", () => {
  it("toutes les cartes sont gérées", () => {
    expectDeckCovered(DECK, "Ulalek, Fused Atrocity");
  });

  it("Ulalek se paie avec du mana incolore et copie un sort d'Eldrazi", () => {
    let s = ready();
    const u = take(s, 0, "Ulalek, Fused Atrocity", "hand");
    colorless(s, 5);
    s = settle(cast(s, u));
    expect(named(s, 0, "Ulalek, Fused Atrocity")).toHaveLength(1);
    const h = take(s, 0, "It That Heralds the End", "hand");
    colorless(s, 4);
    s = settle(cast(s, h));
    expect(named(s, 0, "It That Heralds the End")).toHaveLength(2);
    expect(s.players[0].manaPool.C).toBe(0);
  });

  it("Echoes of Eternity copie un sort incolore et double les déclenchements", () => {
    let s = ready();
    take(s, 0, "Echoes of Eternity", "battlefield");
    take(s, 0, "Glaring Fleshraker", "battlefield");
    const h = take(s, 0, "It That Heralds the End", "hand");
    colorless(s, 2);
    s = settle(cast(s, h));
    expect(named(s, 0, "It That Heralds the End")).toHaveLength(2);
    // Fleshraker : deux déclenchements sur le sort lancé.
    expect(named(s, 0, "Eldrazi Spawn")).toHaveLength(2);
  });

  it("Forsaken Monument : un {C} de plus par permanent engagé, bonus et 2 PV", () => {
    let s = ready();
    take(s, 0, "Forsaken Monument", "battlefield");
    const lab = take(s, 0, "Ugin's Labyrinth", "battlefield");
    expect(mana(s, lab)).toBe(1);
    s = act(s, { type: "tapForMana", player: 0, iid: lab, color: "C" } as never);
    expect(s.players[0].manaPool.C).toBe(2);
    const t = take(s, 0, "Thief of Existence", "battlefield");
    expect(power(cards, s, s.cards[t])).toBe(5);
    const h = take(s, 0, "It That Heralds the End", "hand");
    const life = s.players[0].life;
    s = settle(cast(s, h));
    expect(s.players[0].life).toBe(life + 2);
  });

  it("Ugin's Labyrinth : imprimer une carte, {C}{C}, puis la reprendre", () => {
    let s = ready();
    const lab = take(s, 0, "Ugin's Labyrinth", "battlefield");
    const big = take(s, 0, "Ulamog, the Defiler", "hand");
    s.events.push({ kind: "etb", iid: lab, player: 0 });
    s = untilChoice(settleOnce(s));
    s = answer(s, { iids: [big] });
    expect(s.cards[big].zone).toBe("exile");
    expect(mana(s, lab)).toBe(2);
    s = settle(act(s, { type: "activate", player: 0, iid: lab, ability: ab(s, lab, "{T} : reprendre") } as never));
    expect(s.cards[big].zone).toBe("hand");
  });

  it("Ulamog, the Defiler : moitié de la bibliothèque, marqueurs, ward", () => {
    let s = ready();
    const u = take(s, 0, "Ulamog, the Defiler", "hand");
    const lib = s.players[1].library.length;
    colorless(s, 10);
    s = settle(cast(s, u));
    const bob = s.players[1].library.length + s.players[2].library.length;
    expect(bob).toBeLessThan(lib * 2);
    expect(s.cards[u].zone).toBe("battlefield");
    expect(s.cards[u].counters["+1/+1"] ?? 0).toBeGreaterThan(0);
    expect(wardCost(cards, s, s.cards[u]).sacrificeTwo).toBe(true);
  });

  it("Emrakul : prend les créatures, protégée des sorts", () => {
    let s = ready();
    const g = take(s, 2, "Goldspan Dragon", "battlefield");
    const e = take(s, 0, "Emrakul, the World Anew", "hand");
    colorless(s, 12);
    s = settle(cast(s, e));
    expect(s.cards[g].controller).toBe(0);
    const binding = take(s, 1, "Sol Ring", "battlefield");
    expect(isValidTarget(s, cards, { kind: "creature", label: "" }, { kind: "card", iid: e }, 1, binding)).toBe(true);
    s.cards[binding].wasCast = true;
    expect(isValidTarget(s, cards, { kind: "creature", label: "" }, { kind: "card", iid: e }, 1, binding)).toBe(false);
  });

  it("Emrakul défaussée : folie pour six {C}", () => {
    let s = ready();
    const e = take(s, 0, "Emrakul, the World Anew", "hand");
    colorless(s, 6);
    moveCard(s, e, "graveyard");
    s = settle(s);
    expect(s.cards[e].zone).toBe("battlefield");
  });

  it("Devourer of Destiny, Glimpse the Impossible, Kozilek", () => {
    let s = ready();
    const g = take(s, 0, "Glimpse the Impossible", "hand");
    s.players[0].manaPool.R += 3;
    s = settle(cast(s, g));
    expect(s.players[0].exile).toHaveLength(3);
    let guard = 40;
    while (s.step !== "cleanup" && s.activePlayer === 0 && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
    s = settle(s);
    expect(s.players[0].exile).toHaveLength(0);
    expect(named(s, 0, "Eldrazi Spawn")).toHaveLength(3);

    const k = take(s, 0, "Kozilek, the Broken Reality", "hand");
    take(s, 0, "Forsaken Monument", "hand");
    take(s, 0, "Eye of Ugin", "hand");
    const hand = s.players[0].hand.length - 1;
    colorless(s, 9);
    s.activePlayer = 0;
    s.step = "main1";
    s.priority = 0;
    s = settle(cast(s, k));
    expect(onBf(s, 0).filter((c2) => c2.faceDown).length).toBeGreaterThanOrEqual(2);
    expect(s.players[0].hand.length).toBeGreaterThanOrEqual(hand - 2 + 2);
  });

  it("Hideous Taskmaster vole une créature et lui donne l'annihilateur", () => {
    let s = ready();
    const g = take(s, 1, "Goldspan Dragon", "battlefield");
    const t = take(s, 0, "Hideous Taskmaster", "hand");
    s.players[0].manaPool.R += 1;
    colorless(s, 6);
    s = untilChoice(cast(s, t));
    s = answer(s, { iids: [g] });
    s = settle(s);
    expect(s.cards[g].controller).toBe(0);
    expect(hasKeyword(cards, s, s.cards[g], "Haste")).toBe(true);
    expect(s.cards[g].grants).toContain("Annihilator 1");
  });

  it("Skittering Cicada, Sire of Stagnation et Ulalek avec une capacité", () => {
    let s = ready();
    const cicada = take(s, 0, "Skittering Cicada", "battlefield");
    take(s, 0, "Ulalek, Fused Atrocity", "battlefield");
    take(s, 0, "Glaring Fleshraker", "battlefield");
    const h = take(s, 0, "It That Heralds the End", "hand");
    colorless(s, 4);
    s = settle(cast(s, h));
    expect(power(cards, s, s.cards[cicada])).toBe(2 + 2 + 2 + 2); // base, deux déclenchements, deux Heralds
  });

  it("Benthic Anomaly copie avec la force totale", () => {
    let s = ready();
    take(s, 1, "Goldspan Dragon", "battlefield");
    take(s, 2, "Goldspan Dragon", "battlefield");
    const b = take(s, 0, "Benthic Anomaly", "hand");
    s.players[0].manaPool.U += 1;
    colorless(s, 6);
    s = settle(cast(s, b));
    const tok = onBf(s, 0).find((c) => c.name === "Goldspan Dragon")!;
    expect(power(cards, s, tok)).toBe(8);
    expect(toughness(cards, s, tok)).toBe(8);
  });

  it("Wastescape Battlemage avec les deux kicks", () => {
    let s = ready();
    const ring = take(s, 1, "Sol Ring", "battlefield");
    const g = take(s, 1, "Goldspan Dragon", "battlefield");
    const w = take(s, 0, "Wastescape Battlemage", "hand");
    colorless(s, 3);
    s.players[0].manaPool.G += 1;
    s.players[0].manaPool.U += 1;
    colorless(s, 1);
    s = settle(cast(s, w, "kickBoth"));
    expect(s.cards[ring].zone).toBe("exile");
    expect(s.cards[g].zone).toBe("hand");
  });

  it("Abstruse Appropriation : la carte exilée se lance avec de l'incolore", () => {
    let s = ready();
    const g = take(s, 1, "Goldspan Dragon", "battlefield");
    const a = take(s, 0, "Abstruse Appropriation", "hand");
    s.players[0].manaPool.W += 1;
    s.players[0].manaPool.B += 1;
    colorless(s, 2);
    s = settle(act(s, { type: "cast", player: 0, iid: a, targets: [{ kind: "card", iid: g }] } as never));
    expect(s.cards[g].zone).toBe("exile");
    colorless(s, 5);
    s = settle(cast(s, g));
    expect(s.cards[g].zone).toBe("battlefield");
    expect(s.cards[g].controller).toBe(0);
  });

  it("Corrupted Crossroads et Grand Coliseum", () => {
    const s = ready();
    const c = take(s, 0, "Corrupted Crossroads", "battlefield");
    const g = take(s, 0, "Grand Coliseum", "battlefield");
    const opts = (i: string) => JSON.stringify(manaOptionsOf(s, i));
    expect(opts(c)).toContain('"only":"devoid"');
    expect(opts(c)).toContain('{"colors":["C"],"amount":1}');
    expect(opts(g)).toContain('"pain":1');
  });
});

import { manaOptions } from "../src/engine/game.ts";
import { checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
const manaOptionsOf = (s: GameState, i: string) => manaOptions(cards, s, s.cards[i]);
function settleOnce(s: GameState) {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
}
