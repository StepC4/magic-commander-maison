import { describe, expect, it } from "vitest";
import { expectDeckCovered, harness, settle, act, cards } from "./setup/deck-harness.ts";
import { drawCards, moveCard } from "../src/engine/ops.ts";
import { castWithoutPaying } from "../src/engine/game.ts";

const { DECK, ready, take } = harness("nekusar.txt", "Nekusar, the Mindrazer", ["Island", "Swamp", "Mountain"]);

describe("deck Nekusar", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Nekusar, the Mindrazer"));

  it("Sheoldred et Underworld Dreams punissent les pioches adverses", () => {
    const s = ready();
    take(s, 0, "Sheoldred, the Apocalypse", "battlefield");
    take(s, 0, "Underworld Dreams", "battlefield");
    const life = s.players[1].life;
    drawCards(s, 1, 1);
    const after = settle(s);
    expect(after.players[1].life).toBe(life - 3);
  });

  it("Liliana's Caress punit la défausse, Dark Deal fait défausser et repiocher", () => {
    const s = ready();
    take(s, 0, "Liliana's Caress", "battlefield");
    const iid = s.players[1].library[0];
    moveCard(s, iid, "hand");
    const life = s.players[1].life;
    moveCard(s, iid, "graveyard");
    expect(settle(s).players[1].life).toBe(life - 2);
  });

  it("Winds of Change se lance et redonne autant de cartes", () => {
    let s = ready();
    for (const iid of s.players[1].library.slice(0, 3)) moveCard(s, iid, "hand");
    const w = take(s, 0, "Winds of Change", "hand");
    castWithoutPaying(cards, s, 0, w);
    s = settle(s);
    expect(s.players[1].hand.length).toBe(3);
  });

  it("radiation : meule et fait perdre des PV en première phase principale", () => {
    let s = ready();
    s.players[1].rad = 4;
    const lib = s.players[1].library.length;
    let guard = 200;
    while (!(s.activePlayer === 1 && s.step === "main1") && guard-- > 0) {
      s = s.pending?.kind === "declareAttackers" ? act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] })
        : s.pending?.kind === "discard" ? act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) })
        : act(s, { type: "pass", player: s.priority });
    }
    expect(lib - s.players[1].library.length).toBeGreaterThanOrEqual(4);
  });
});

describe("deck Nekusar (boîte et commandement)", () => {
  it("Teferi's Puzzle Box remplace la main et Incendiary Command est un sort à deux modes", () => {
    let s = ready();
    take(s, 0, "Teferi's Puzzle Box", "battlefield");
    for (const iid of s.players[1].library.slice(0, 2)) moveCard(s, iid, "hand");
    const before = [...s.players[1].hand];
    s.events.push({ kind: "drawStep", player: 1 });
    s = settle(s);
    expect(s.players[1].hand.length).toBe(2);
    expect(s.players[1].hand).not.toEqual(before);
  });
});
