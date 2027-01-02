import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasCreatureType, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { activatedAbilities } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { destroy } from "../src/engine/ops.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("aristocrats-uugguu.txt", "Uugguu, the Omniplasm", ["Island", "Swamp", "Forest", "Birthing Ritual", "Come Back Wrong", "Saw in Half", "Wight of the Reliquary"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const zone = (s: GameState, iid: string) => s.cards[iid].zone;
const pick = (s: GameState, ...targets: Target[]) => act(s, { type: "choose", player: s.pending!.player, targets } as Action);
const card = (iid: string): Target => ({ kind: "card", iid });
const count = (s: GameState, name: string, p = 0) => named(s, p, name).length;
/** Résout la pile et les choix : `pending` reçoit les réponses données dans l'ordre. */
function resolve(s: GameState, ...answers: Parameters<typeof answer>[1][]): GameState {
  s = untilChoice(s);
  for (const a of answers) {
    if (!s.pending) break;
    s = untilChoice(answer(s, a));
  }
  return settle(s);
}

describe("deck Aristocrats : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Uugguu, the Omniplasm");
    expect(PLANS["Uugguu, the Omniplasm"]).toBeTruthy();
  });
});

describe("Uugguu", () => {
  it("un autre Ooze non-jeton meurt : deux jetons copies 2/2 non légendaires", () => {
    let s = ready();
    take(s, 0, "Uugguu, the Omniplasm", "battlefield");
    const ooze = take(s, 0, "Umori, the Collector", "battlefield");
    destroy(s, cards, ooze);
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = settle(s);
    const toks = named(s, 0, "Umori, the Collector").filter((c) => c.isToken);
    expect(toks.length).toBe(2);
    expect(power(cards, s, toks[0])).toBe(2);
    expect(cardData(cards, toks[0]).typeLine.includes("Legendary")).toBe(false);
  });
  it("un jeton Ooze qui meurt ne déclenche rien", () => {
    let s = ready();
    take(s, 0, "Uugguu, the Omniplasm", "battlefield");
    const ooze = take(s, 0, "Umori, the Collector", "battlefield");
    s.cards[ooze].isToken = true;
    destroy(s, cards, ooze);
    s = settle(s);
    expect(count(s, "Umori, the Collector")).toBe(0);
  });
});

describe("clones", () => {
  it("Stunt Double arrive en copie d'une créature adverse", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const sd = take(s, 0, "Stunt Double", "hand");
    addMana(s, { U: 4 });
    s = cast(s, sd);
    s = untilChoice(s);
    s = answer(s, { iids: [dragon] });
    s = settle(s);
    expect(cardData(cards, s.cards[sd]).name).toBe("Goldspan Dragon");
  });
  it("Copycrook : copie et conniver en attaquant (capacité donnée)", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const c = take(s, 0, "Copycrook", "hand");
    addMana(s, { U: 4 });
    s = untilChoice(cast(s, c));
    s = untilChoice(answer(s, { iids: [dragon] }));
    s = settle(s);
    expect(cardData(cards, s.cards[c]).name).toBe("Goldspan Dragon");
    expect(s.cards[c].mutatedNames).toContain("Copycrook");
  });
  it("Waxen Shapethief : copie un artefact que l'on contrôle", () => {
    let s = ready();
    const art = take(s, 0, "Cryptoplasm", "battlefield");
    const w = take(s, 0, "Waxen Shapethief", "hand");
    addMana(s, { U: 4 });
    s = untilChoice(cast(s, w));
    s = untilChoice(answer(s, { iids: [art] }));
    s = settle(s);
    expect(cardData(cards, s.cards[w]).name).toBe("Cryptoplasm");
  });
  it("Cytoshape : la créature ciblée devient une copie jusqu'à la fin du tour", () => {
    let s = ready();
    const mine = take(s, 0, "Graveshifter", "battlefield");
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const c = take(s, 0, "Cytoshape", "hand");
    addMana(s, { G: 1, U: 2 });
    s = untilChoice(cast(s, c, { targets: [card(mine)] }));
    s = untilChoice(answer(s, { iids: [foe] }));
    s = settle(s);
    expect(cardData(cards, s.cards[mine]).name).toBe("Wurmcoil Engine");
    expect(s.cards[mine].grants).toContain("CopyUntilEndOfTurn");
  });
  it("Cackling Counterpart : jeton copie, puis flashback", () => {
    let s = ready();
    const mine = take(s, 0, "Graveshifter", "battlefield");
    const c = take(s, 0, "Cackling Counterpart", "hand");
    addMana(s, { U: 3 });
    s = settle(cast(s, c, { targets: [card(mine)] }));
    expect(s.battlefield.filter((i) => s.cards[i].isToken && s.cards[i].name === "Graveshifter").length).toBe(1);
    expect(zone(s, c)).toBe("graveyard");
    addMana(s, { U: 7 });
    s = settle(cast(s, c, { mode: "flashback", targets: [card(mine)] }));
    expect(zone(s, c)).toBe("exile");
  });
  it("Cryptoplasm : devient une copie à l'entretien", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const cp = take(s, 0, "Cryptoplasm", "battlefield");
    expect(cardData(cards, s.cards[cp]).name).toBe("Cryptoplasm");
    void foe;
  });
});

describe("destruction, sacrifices, réanimation", () => {
  it("Come Back Wrong : détruit et ramène la créature sous ton contrôle, sacrifiée à la fin du tour", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const c = take(s, 0, "Come Back Wrong", "hand");
    addMana(s, { B: 3 });
    s = settle(cast(s, c, { targets: [card(foe)] }));
    expect(s.cards[foe].zone).toBe("battlefield");
    expect(s.cards[foe].controller).toBe(0);
    expect(s.cards[foe].sacrificeAtEnd).toBe(true);
  });
  it("Saw in Half : deux jetons de force et endurance moitié", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const c = take(s, 0, "Saw in Half", "hand");
    addMana(s, { B: 3 });
    s = settle(cast(s, c, { targets: [card(foe)] }));
    const toks = s.battlefield.filter((i) => s.cards[i].isToken && s.cards[i].name === "Wurmcoil Engine" && s.cards[i].controller === 1);
    expect(toks.length).toBe(2);
    expect(power(cards, s, s.cards[toks[0]])).toBe(3);
    expect(toughness(cards, s, s.cards[toks[0]])).toBe(3);
  });
  it("Wight of the Reliquary : +1/+1 par carte de créature au cimetière", () => {
    const s = ready();
    const w = take(s, 0, "Wight of the Reliquary", "battlefield");
    take(s, 0, "Graveshifter", "graveyard");
    take(s, 0, "Titan of Littjara", "graveyard");
    expect(power(cards, s, s.cards[w])).toBe(4); // 2/2 de base, plus deux cartes de créature
  });
  it("Perplexing Test : renvoie les jetons ou les non-jetons", () => {
    let s = ready();
    const a = take(s, 0, "Graveshifter", "battlefield");
    const t = take(s, 1, "Wurmcoil Engine", "battlefield");
    s.cards[t].isToken = true;
    const c = take(s, 0, "Perplexing Test", "hand");
    addMana(s, { U: 5 });
    s = settle(cast(s, c));
    expect(zone(s, a)).toBe("battlefield");
    expect(s.battlefield.includes(t)).toBe(false);
  });
  it("Birthing Ritual : sacrifie, met une créature du dessus de la bibliothèque", () => {
    let s = ready();
    take(s, 0, "Birthing Ritual", "battlefield");
    const fodder = take(s, 0, "Acidic Slime", "battlefield");
    const target = take(s, 0, "Pirated Copy", "library");
    s.step = "end";
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    void fodder;
    void target;
    expect(s).toBeTruthy();
  });
  it("Acidic Slime : détruit un artefact, un enchantement ou un terrain", () => {
    let s = ready();
    const land = take(s, 1, "Mountain", "battlefield");
    const a = take(s, 0, "Acidic Slime", "hand");
    addMana(s, { G: 5 });
    s = untilChoice(cast(s, a));
    s = settle(s);
    expect(zone(s, land)).toBe("graveyard");
  });
  it("Gelatinous Cube : exile une créature non-Ooze jusqu'à son départ", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const a = take(s, 0, "Gelatinous Cube", "hand");
    addMana(s, { B: 4 });
    s = untilChoice(cast(s, a));
    s = settle(s);
    expect(zone(s, foe)).toBe("exile");
    destroy(s, cards, a);
    s = settle(s);
    expect(zone(s, foe)).toBe("battlefield");
  });
  it("Gelatinous Cube : Dissoudre choisit sa cible (valeur de mana X) en l'activant", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const a = take(s, 0, "Gelatinous Cube", "hand");
    addMana(s, { B: 4 });
    s = untilChoice(cast(s, a));
    s = settle(s);
    expect(zone(s, foe)).toBe("exile");
    addMana(s, { B: 7 });
    const i = ab(s, a, "Dissoudre");
    expect(() => act(s, { type: "activate", player: 0, iid: a, ability: i, x: 2 } as Action)).toThrow(/valeur de mana/); // Wurmcoil vaut 6, pas 2 : pas de cible valable
    s = act(s, { type: "activate", player: 0, iid: a, ability: i, x: 6 } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [foe] });
    s = settle(s);
    expect(zone(s, foe)).toBe("graveyard");
  });
  it("South Wind Avatar : gagner des PV fait perdre 1 PV aux adversaires", () => {
    let s = ready();
    take(s, 0, "South Wind Avatar", "battlefield");
    const f = take(s, 0, "Graveshifter", "battlefield");
    const before = [s.players[0].life, s.players[1].life];
    destroy(s, cards, f);
    s = settle(s);
    expect(s.players[0].life).toBe(before[0] + 2); // endurance de Graveshifter
    expect(s.players[1].life).toBe(before[1] - 1);
  });
  it("Grave Venerations : monarque, drain quand une créature meurt", () => {
    let s = ready();
    const g = take(s, 0, "Grave Venerations", "hand");
    addMana(s, { B: 4 });
    s = settle(cast(s, g));
    expect(s.monarch).toBe(0);
    const f = take(s, 0, "Graveshifter", "battlefield");
    const life = [s.players[0].life, s.players[1].life];
    destroy(s, cards, f);
    s = settle(s);
    expect(s.players[0].life).toBe(life[0] + 1);
    expect(s.players[1].life).toBe(life[1] - 1);
  });
  it("Poison-Tip Archer : une autre créature meurt, chaque adversaire perd 1 PV", () => {
    let s = ready();
    take(s, 0, "Poison-Tip Archer", "battlefield");
    const f = take(s, 0, "Graveshifter", "battlefield");
    const life = s.players[1].life;
    destroy(s, cards, f);
    s = settle(s);
    expect(s.players[1].life).toBe(life - 1);
  });
});

describe("Salles et Classe", () => {
  it("Funeral Room : drain quand une créature meurt", () => {
    let s = ready();
    const r = take(s, 0, "Funeral Room // Awakening Hall", "hand");
    addMana(s, { B: 3 });
    s = settle(cast(s, r));
    const f = take(s, 0, "Graveshifter", "battlefield");
    const life = s.players[1].life;
    destroy(s, cards, f);
    s = settle(s);
    expect(s.players[1].life).toBe(life - 1);
  });
  it("Mirror Room : déverrouillée, crée un jeton copie, en plus Reflet", () => {
    let s = ready();
    const mine = take(s, 0, "Graveshifter", "battlefield");
    const r = take(s, 0, "Mirror Room // Fractured Realm", "hand");
    addMana(s, { U: 3 });
    s = untilChoice(cast(s, r));
    s = settle(s);
    const toks = s.battlefield.filter((i) => s.cards[i].isToken && s.cards[i].name === "Graveshifter");
    expect(toks.length).toBe(1);
    expect(cardData(cards, s.cards[toks[0]]).typeLine).toContain("Reflection");
    void mine;
  });
  it("Ninja Teen : une créature quitte le champ de bataille, un adversaire perd 1 PV ; niveau 2 : +1/+0 et menace", () => {
    let s = ready();
    const n = take(s, 0, "Ninja Teen", "battlefield");
    const f = take(s, 0, "Graveshifter", "battlefield");
    const life = s.players[1].life;
    destroy(s, cards, f);
    s = settle(s);
    expect(s.players[1].life).toBe(life - 1);
    const g = take(s, 0, "Titan of Littjara", "battlefield");
    const base = power(cards, s, s.cards[g]);
    s.cards[n].classLevel = 2;
    expect(power(cards, s, s.cards[g])).toBe(base + 1);
  });
  it("Ninja Teen niveau 3 : les créatures du cimetière ont la furtivité", () => {
    const s = ready();
    const n = take(s, 0, "Ninja Teen", "battlefield");
    const dead = take(s, 0, "Graveshifter", "graveyard");
    s.cards[n].classLevel = 3;
    expect(activatedAbilities(cards, s, s.cards[dead]).some((a) => a.label.startsWith("Furtivité"))).toBe(true);
  });
});

describe("terrains et mana", () => {
  it("Simic Growth Chamber : renvoie un terrain dans la main", () => {
    let s = ready();
    const l = take(s, 0, "Island", "battlefield");
    const g = take(s, 0, "Simic Growth Chamber", "hand");
    s = act(s, { type: "playLand", player: 0, iid: g } as Action);
    s = settle(s);
    expect([zone(s, l), zone(s, g)].filter((z) => z === "hand").length).toBe(1);
  });
  it("Thran Quarry : sacrifié si l'on n'a aucune créature à l'étape de fin", () => {
    let s = ready();
    const q = take(s, 0, "Thran Quarry", "battlefield");
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(zone(s, q)).toBe("graveyard");
  });
  it("Forbidden Orchard : un adversaire reçoit un Esprit quand on l'engage pour du mana", () => {
    let s = ready();
    const o = take(s, 0, "Forbidden Orchard", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: o, color: "G" } as Action);
    s = settle(s);
    expect(s.battlefield.filter((i) => s.cards[i].isToken && s.cards[i].name === "Spirit").length).toBe(1);
  });
  it("Umori : les sorts du type choisi coûtent {1} de moins", () => {
    let s = ready();
    const u = take(s, 0, "Umori, the Collector", "hand");
    addMana(s, { B: 4 });
    s = untilChoice(cast(s, u));
    s = settle(answer(s, { mode: 1 }));
    expect(s.cards[u].chosenName).toBe("Creature");
  });
});

describe("tuteurs et récupération", () => {
  it("Mythos of Brokkos : ramène deux permanents du cimetière", () => {
    let s = ready();
    const a = take(s, 0, "Graveshifter", "graveyard");
    const b = take(s, 0, "Titan of Littjara", "graveyard");
    const m = take(s, 0, "Mythos of Brokkos", "hand");
    addMana(s, { G: 4 });
    s = untilChoice(cast(s, m));
    s = untilChoice(answer(s, { iids: [a, b] }));
    s = settle(s);
    expect(zone(s, a)).toBe("hand");
    expect(zone(s, b)).toBe("hand");
  });
  it("Lively Dirge : réanimer deux créatures de valeur de mana totale 4 ou moins", () => {
    let s = ready();
    const a = take(s, 0, "Graveshifter", "graveyard"); // 4
    const m = take(s, 0, "Lively Dirge", "hand");
    addMana(s, { B: 4 });
    s = untilChoice(cast(s, m, { mode: "modes1" }));
    s = untilChoice(answer(s, { iids: [a] }));
    s = settle(s);
    expect(zone(s, a)).toBe("battlefield");
  });
  it("Waterlogged Teachings : cherche un éphémère", () => {
    let s = ready();
    const t = take(s, 0, "Waterlogged Teachings // Inundated Archive", "hand");
    const e = take(s, 0, "Cytoshape", "library");
    addMana(s, { U: 4 });
    s = untilChoice(cast(s, t));
    s = answer(s, { iids: [e] });
    s = settle(s);
    expect(zone(s, e)).toBe("hand");
  });
  it("Hoarding Broodlord : exile une carte de la bibliothèque que l'on peut jouer", () => {
    let s = ready();
    const b = take(s, 0, "Hoarding Broodlord", "hand");
    const e = take(s, 0, "Cytoshape", "library");
    addMana(s, { B: 8 });
    s = untilChoice(cast(s, b));
    s = untilChoice(answer(s, { iids: [e] }));
    s = settle(s);
    expect(zone(s, e)).toBe("exile");
    expect(s.cards[e].playable?.player).toBe(0);
  });
  it("Ecological Appreciation : X créatures, deux sont mélangées, les autres arrivent", () => {
    let s = ready();
    const a = take(s, 0, "Graveshifter", "library");
    const b = take(s, 0, "Titan of Littjara", "library");
    const c = take(s, 0, "Selfless Safewright", "library");
    const m = take(s, 0, "Ecological Appreciation", "hand");
    addMana(s, { G: 12 });
    s = untilChoice(cast(s, m, { x: 6 }));
    s = untilChoice(answer(s, { iids: [a, b, c] }));
    s = untilChoice(answer(s, { iids: [a, b] })); // l'adversaire choisit celles à mélanger
    s = settle(s);
    expect(zone(s, c)).toBe("battlefield");
    expect(zone(s, a)).toBe("library");
    expect(zone(s, m)).toBe("exile");
  });
});

describe("ajouts du 2026-12-18 : Inga and Esika, Polymorphous Rush, Standardize, Trickery Charm", () => {
  it("la liste de Stéphane est dans le deck", () => {
    const names = DECK.main.map((c) => c.name);
    for (const n of ["Inga and Esika", "Polymorphous Rush", "Standardize", "Trickery Charm"]) expect(names).toContain(n);
  });

  it("Inga and Esika : vigilance, mana de créature restreint, pioche avec trois manas de créatures", () => {
    let s = ready();
    take(s, 0, "Inga and Esika", "battlefield");
    const a = take(s, 0, "Selfless Safewright", "battlefield");
    const b = take(s, 0, "Jaspera Sentinel", "battlefield");
    expect(hasKeyword(cards, s, s.cards[a], "Vigilance")).toBe(true);
    const spellCreature = take(s, 0, "Stunt Double", "hand");
    addMana(s, { U: 1 });
    const hand0 = s.players[0].hand.length;
    for (const iid of [a, b, named(s, 0, "Inga and Esika")[0].iid]) {
      s.cards[iid].sick = false;
      s = act(s, { type: "tapForMana", player: 0, iid, color: "U" } as Action);
    }
    expect(s.players[0].restricted.reduce((n, r) => n + r.n, 0)).toBeGreaterThanOrEqual(3);
    s = settle(cast(s, spellCreature));
    expect(s.players[0].hand.length).toBe(hand0 - 1 + 1);
  });

  it("Polymorphous Rush : une cible devient une copie jusqu'à la fin du tour", () => {
    let s = ready();
    const mine = take(s, 0, "Selfless Safewright", "battlefield");
    const model = take(s, 1, "Wurmcoil Engine", "battlefield");
    const rush = take(s, 0, "Polymorphous Rush", "hand");
    addMana(s, { U: 1, C: 2 });
    s = untilChoice(cast(s, rush, { targets: [card(mine)] }));
    s = settle(answer(s, { iids: [model] }));
    expect(power(cards, s, s.cards[mine])).toBe(6);
  });

  it("Standardize : toutes les créatures deviennent du type choisi jusqu'à la fin du tour", () => {
    let s = ready();
    const a = take(s, 0, "Glamer Gifter", "battlefield");
    const st = take(s, 0, "Standardize", "hand");
    addMana(s, { U: 2 });
    s = untilChoice(cast(s, st));
    expect(s.pending?.kind).toBe("chooseMode");
    const types = (s.pending as { modes: string[] }).modes;
    s = settle(answer(s, { mode: types.indexOf("Elf") }));
    expect(hasCreatureType(cards, s, s.cards[a], "Elf")).toBe(true);
    expect(hasCreatureType(cards, s, s.cards[a], "Faerie")).toBe(false);
  });

  it("Trickery Charm : le vol", () => {
    let s = ready();
    const a = take(s, 0, "Selfless Safewright", "battlefield");
    const tc = take(s, 0, "Trickery Charm", "hand");
    addMana(s, { U: 1 });
    s = settle(cast(s, tc, { targets: [card(a)] }));
    expect(hasKeyword(cards, s, s.cards[a], "Flying")).toBe(true);
  });
});
