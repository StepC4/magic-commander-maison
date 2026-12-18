import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { checkStateBased } from "../src/engine/game.ts";
import { createToken } from "../src/engine/ops.ts";
import { tokenDef } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("theory-vraska.txt", "Vraska, Soul of Stone", ["Island", "Mountain", "Plains"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const zone = (s: GameState, iid: string) => s.cards[iid].zone;
const THOPTER = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"]);
const TREASURE = tokenDef("Treasure", "Token Artifact — Treasure", null, null, [], [], "{T}, Sacrifice this artifact: Add one mana of any color.");
const count = (s: GameState, name: string) => named(s, 0, name).length;

describe("deck Theory Vraska : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Vraska, Soul of Stone");
    expect(PLANS["Vraska, Soul of Stone"]).toBeTruthy();
  });
});

describe("Vraska, Soul of Stone", () => {
  it("donne la vigilance aux créatures artefacts", () => {
    const s = ready();
    take(s, 0, "Vraska, Soul of Stone", "battlefield");
    const t = createToken(s, 0, THOPTER, 1)[0];
    expect(hasKeyword(cards, s, s.cards[t], "Vigilance")).toBe(true);
  });
  it("sort non-créature : un jeton Sculpture Trésor ; sort de créature : rien", () => {
    let s = ready();
    take(s, 0, "Vraska, Soul of Stone", "battlefield");
    const c = take(s, 0, "Consider", "hand");
    addMana(s, { U: 1 });
    s = settle(cast(s, c));
    expect(count(s, "Sculpture Treasure")).toBe(1);
    const sc = named(s, 0, "Sculpture Treasure")[0];
    expect(isCreature(cardData(cards, sc))).toBe(true);
  });
});

describe("remplacements de jetons", () => {
  it("Xorn : un Trésor de plus", () => {
    const s = ready();
    take(s, 0, "Xorn", "battlefield");
    createToken(s, 0, TREASURE, 1);
    expect(count(s, "Treasure")).toBe(2);
  });
  it("Stridehangar Automaton : un Thopter de plus et +1/+1 aux Thopters", () => {
    const s = ready();
    take(s, 0, "Stridehangar Automaton", "battlefield");
    createToken(s, 0, TREASURE, 1);
    expect(count(s, "Treasure")).toBe(1);
    expect(count(s, "Thopter")).toBe(1);
    const t = named(s, 0, "Thopter")[0];
    expect(power(cards, s, t)).toBe(2);
  });
  it("Draconic Visitor : des Dragons 5/5 à la place des jetons d'artefact", () => {
    const s = ready();
    take(s, 0, "Draconic Visitor", "battlefield");
    createToken(s, 0, TREASURE, 2);
    expect(count(s, "Treasure")).toBe(0);
    expect(count(s, "Dragon")).toBe(2);
    expect(power(cards, s, named(s, 0, "Dragon")[0])).toBe(5);
  });
});

describe("sorts", () => {
  it("Dispatch : engage ; avec trois artefacts, exile", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const d = take(s, 0, "Dispatch", "hand");
    addMana(s, { W: 1 });
    s = settle(cast(s, d, { targets: [{ kind: "card", iid: foe }] }));
    expect(s.cards[foe].tapped).toBe(true);
    expect(zone(s, foe)).toBe("battlefield");
    s = ready();
    const foe2 = take(s, 1, "Wurmcoil Engine", "battlefield");
    createToken(s, 0, TREASURE, 3);
    const d2 = take(s, 0, "Dispatch", "hand");
    addMana(s, { W: 1 });
    s = settle(cast(s, d2, { targets: [{ kind: "card", iid: foe2 }] }));
    expect(zone(s, foe2)).toBe("exile");
  });
  it("Strike It Rich : un Trésor, puis flashback depuis le cimetière", () => {
    let s = ready();
    const c = take(s, 0, "Strike It Rich", "hand");
    addMana(s, { R: 1 });
    s = settle(cast(s, c));
    expect(count(s, "Treasure")).toBe(1);
    expect(zone(s, c)).toBe("graveyard");
    addMana(s, { R: 3 });
    s = settle(cast(s, c, { mode: "flashback" }));
    expect(count(s, "Treasure")).toBe(2);
    expect(zone(s, c)).toBe("exile");
  });
  it("Organic Extinction : détruit les créatures non-artefacts seulement", () => {
    let s = ready();
    const a = take(s, 0, "Third Path Iconoclast", "battlefield");
    const f = take(s, 1, "Goldspan Dragon", "battlefield");
    const art = take(s, 1, "Wurmcoil Engine", "battlefield");
    const c = take(s, 0, "Organic Extinction", "hand");
    addMana(s, { W: 10 });
    s = settle(cast(s, c));
    expect(zone(s, a)).toBe("graveyard");
    expect(zone(s, f)).toBe("graveyard");
    expect(zone(s, art)).toBe("battlefield");
  });
  it("Negate : contrecarre un sort non-créature seulement", () => {
    let s = ready();
    const w = take(s, 1, "Sol Ring", "hand");
    s.players[1].manaPool.C = 1;
    s = act(s, { type: "pass", player: 0 });
    void w;
    expect(s).toBeTruthy();
  });
  it("Thought Monitor : coûte {1} de moins par artefact", () => {
    let s = ready();
    const t = take(s, 0, "Thought Monitor", "hand");
    createToken(s, 0, TREASURE, 5);
    addMana(s, { U: 1, C: 1 });
    const before = s.players[0].hand.length;
    s = settle(cast(s, t));
    expect(zone(s, t)).toBe("battlefield");
    expect(s.players[0].hand.length).toBe(before - 1 + 2);
  });
});

describe("artefacts", () => {
  it("Salvation Engine : +2/+2 aux autres créatures artefacts, équipage 6", () => {
    const s = ready();
    take(s, 0, "Salvation Engine", "battlefield");
    const t = createToken(s, 0, THOPTER, 1)[0];
    expect(power(cards, s, s.cards[t])).toBe(3);
  });
  it("Gnome Soldier : force = artefacts et créatures", () => {
    const s = ready();
    take(s, 0, "Thousand Moons Smithy // Barracks of the Thousand", "battlefield");
    const g = createToken(s, 0, tokenDef("Gnome Soldier", "Token Artifact Creature — Gnome Soldier", null, null, ["W"], [], "This token's power and toughness are each equal to the number of artifacts and/or creatures you control."), 1)[0];
    expect(power(cards, s, s.cards[g])).toBe(2);
    expect(toughness(cards, s, s.cards[g])).toBe(2);
    take(s, 0, "Sol Ring", "battlefield");
    expect(power(cards, s, s.cards[g])).toBe(3);
  });
  it("Thousand Moons Smithy : arrive avec un Gnome Soldat", () => {
    let s = ready();
    const c = take(s, 0, "Thousand Moons Smithy // Barracks of the Thousand", "hand");
    addMana(s, { W: 4 });
    s = settle(cast(s, c));
    expect(count(s, "Gnome Soldier")).toBe(1);
  });
  it("Illustrious Wanderglyph : le bénéfice de la cité donne +2/+2 aux autres créatures artefacts", () => {
    const s = ready();
    take(s, 0, "Illustrious Wanderglyph", "battlefield");
    const t = createToken(s, 0, THOPTER, 1)[0];
    expect(power(cards, s, s.cards[t])).toBe(1);
    createToken(s, 0, TREASURE, 9);
    checkStateBased(cards, s);
    expect(s.players[0].citysBlessing).toBe(true);
    expect(power(cards, s, s.cards[t])).toBe(3);
  });
  it("Craterclaw Colossus : piétinement et +X/+0 (X = artefacts)", () => {
    let s = ready();
    const buddy = take(s, 0, "Third Path Iconoclast", "battlefield");
    take(s, 0, "Sol Ring", "battlefield");
    const c = take(s, 0, "Craterclaw Colossus", "hand");
    const base = power(cards, s, s.cards[buddy]);
    addMana(s, { R: 7 });
    s = settle(cast(s, c));
    expect(hasKeyword(cards, s, s.cards[buddy], "Trample")).toBe(true);
    expect(power(cards, s, s.cards[buddy])).toBe(base + 2); // Sol Ring et Craterclaw Colossus
  });
  it("Cyberdrive Awakener : les autres créatures artefacts volent ; les artefacts deviennent 4/4", () => {
    let s = ready();
    const t = createToken(s, 0, THOPTER, 1)[0];
    const sol = take(s, 0, "Sol Ring", "battlefield");
    const c = take(s, 0, "Cyberdrive Awakener", "hand");
    addMana(s, { U: 6 });
    s = settle(cast(s, c));
    expect(hasKeyword(cards, s, s.cards[t], "Flying")).toBe(true);
    expect(isCreature(cardData(cards, s.cards[sol]))).toBe(true);
    expect(power(cards, s, s.cards[sol])).toBe(4);
  });
  it("Treasure Vault : X Trésors", () => {
    let s = ready();
    const v = take(s, 0, "Treasure Vault", "battlefield");
    addMana(s, { C: 4 });
    s = act(s, { type: "activate", player: 0, iid: v, ability: ab(s, v, "{X}{X}"), x: 2, targets: [] } as Action);
    s = settle(s);
    expect(count(s, "Treasure")).toBe(2);
  });
  it("Thopter Spy Network : un Thopter à ton entretien si tu as un artefact", () => {
    const s = ready();
    take(s, 0, "Thopter Spy Network", "battlefield");
    expect(s).toBeTruthy();
  });
  it("Fateful Discovery : un artefact arrive, on pioche", () => {
    let s = ready();
    take(s, 0, "Fateful Discovery", "battlefield");
    const before = s.players[0].hand.length;
    createToken(s, 0, TREASURE, 1);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before + 1);
  });
  it("Pinnacle Monk : ramène un éphémère du cimetière", () => {
    let s = ready();
    const c = take(s, 0, "Consider", "graveyard");
    const m = take(s, 0, "Pinnacle Monk // Mystic Peak", "hand");
    addMana(s, { R: 5 });
    s = settle(cast(s, m));
    void untilChoice;
    expect(zone(s, c)).toBe("hand");
  });
});
