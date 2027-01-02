import { describe, expect, it } from "vitest";
import { checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("chatterfang.txt", "Chatterfang, Squirrel General", ["Forest", "Swamp"]);

const lands = (s: ReturnType<typeof ready>, n: number, name = "Swamp") => Array.from({ length: n }, () => take(s, 0, name, "battlefield"));

describe("deck Chatterfang", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Chatterfang, Squirrel General"));

  it("autant d'Écureuils que de jetons créés ; Peregrin Took ajoute une Nourriture", () => {
    let s = ready();
    take(s, 0, "Chatterfang, Squirrel General", "battlefield");
    take(s, 0, "Peregrin Took", "battlefield");
    take(s, 0, "Generous Ent", "battlefield");
    s.events.push({ kind: "etb", iid: named(s, 0, "Generous Ent")[0].iid, player: 0 });
    s = settle(s);
    expect(named(s, 0, "Food")).toHaveLength(2);
    expect(named(s, 0, "Squirrel")).toHaveLength(2);
  });

  it("{B}, sacrifier X Écureuils : +X/-X", () => {
    let s = ready();
    const chat = take(s, 0, "Chatterfang, Squirrel General", "battlefield");
    take(s, 0, "Woe Strider", "battlefield");
    const [swamp] = lands(s, 1);
    take(s, 0, "Deep Forest Hermit", "battlefield");
    s.events.push({ kind: "etb", iid: named(s, 0, "Deep Forest Hermit")[0].iid, player: 0 });
    s = settle(s);
    const squirrels = named(s, 0, "Squirrel").map((c) => c.iid);
    expect(squirrels.length).toBe(8); // quatre, plus autant avec Chatterfang
    const target = named(s, 0, "Woe Strider")[0].iid;
    s = act(s, { type: "tapForMana", player: 0, iid: swamp, color: "B" });
    s = act(s, { type: "activate", player: 0, iid: chat, ability: ab(s, chat, "{B}"), costChoices: squirrels.slice(0, 2), targets: [{ kind: "card", iid: target }] });
    s = settle(s);
    expect(s.cards[target].zone).toBe("graveyard");
    expect(named(s, 0, "Squirrel")).toHaveLength(6);
  });

  it("Plumb the Forbidden : une copie par créature sacrifiée", () => {
    let s = ready();
    const a = take(s, 0, "Morbid Opportunist", "battlefield");
    const b = take(s, 0, "Jadar, Ghoulcaller of Nephalia", "battlefield");
    lands(s, 2);
    const spell = take(s, 0, "Plumb the Forbidden", "hand");
    for (const c of onBf(s, 0).filter((c) => c.name === "Swamp")) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: "B" });
    s = act(s, { type: "cast", player: 0, iid: spell, x: 0, targets: [] });
    s = answer(s, { iids: [a, b] });
    const life = s.players[0].life;
    s = settle(s);
    expect(s.players[0].life).toBeLessThanOrEqual(life - 2);
    expect(s.players[0].hand.length).toBeGreaterThanOrEqual(3);
  });

  it("Woe Strider s'évade avec deux marqueurs ; Osteomancer Adept permet de fourrager", () => {
    let s = ready();
    const woe = take(s, 0, "Woe Strider", "graveyard");
    for (const n of ["Unearth", "Putrefy", "Cache Grab", "Many Partings"]) take(s, 0, n, "graveyard");
    lands(s, 5);
    for (const c of onBf(s, 0)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: "B" });
    s = act(s, { type: "cast", player: 0, iid: woe, x: 0, targets: [], mode: "escape" });
    s = answer(s, { iids: s.players[0].graveyard.filter((i) => i !== woe) });
    s = settle(s);
    expect(s.cards[woe].counters["+1/+1"]).toBe(2);
  });

  it("Osteomancer Adept : créature du cimetière avec un marqueur de finalité", () => {
    let s = ready();
    const adept = take(s, 0, "Osteomancer Adept", "battlefield");
    const mentor = take(s, 0, "Vinereap Mentor", "graveyard");
    for (const n of ["Unearth", "Putrefy", "Cache Grab"]) take(s, 0, n, "graveyard");
    lands(s, 1);
    lands(s, 1, "Forest");
    s = settle(act(s, { type: "activate", player: 0, iid: adept, ability: 0 }));
    for (const c of onBf(s, 0).filter((c) => c.name === "Swamp")) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: "B" });
    for (const c of onBf(s, 0).filter((c) => c.name === "Forest")) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: "G" });
    s = act(s, { type: "cast", player: 0, iid: mentor, x: 0, targets: [], mode: "forageGrave" });
    s = answer(s, { iids: s.players[0].graveyard.filter((i) => i !== mentor) });
    s = settle(s);
    expect(s.cards[mentor].zone).toBe("battlefield");
    expect(s.cards[mentor].counters.finality).toBe(1);
  });

  it("Hazel's Brewmaster : les Nourritures ont les capacités des créatures exilées", () => {
    let s = ready();
    const brew = take(s, 0, "Hazel's Brewmaster", "battlefield");
    take(s, 0, "Priest of Forgotten Gods", "graveyard");
    s.events.push({ kind: "etb", iid: brew, player: 0 });
    s = untilChoice(settleStart(s));
    s = answer(s, { iids: [s.players[0].graveyard[0]] });
    s = settle(s);
    const food = named(s, 0, "Food")[0];
    expect(food).toBeDefined();
    expect(ab(s, food.iid, "{T}, sacrifier deux")).toBeGreaterThanOrEqual(0);
    expect(mana(s, food.iid)).toBe(0);
  });

  it("Insidious Roots : les jetons de créature donnent du mana", () => {
    let s = ready();
    take(s, 0, "Insidious Roots", "battlefield");
    const spell = take(s, 0, "Chatter of the Squirrel", "graveyard");
    lands(s, 2, "Forest");
    for (const c of onBf(s, 0).filter((c) => c.name === "Forest")) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: "G" });
    s = settle(act(s, { type: "cast", player: 0, iid: spell, x: 0, targets: [], mode: "flashback" }));
    expect(s.cards[spell].zone).toBe("exile");
    expect(mana(s, named(s, 0, "Squirrel")[0].iid)).toBe(1);
  });
});

function settleStart(s: ReturnType<typeof ready>) {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
}
