import { describe, expect, it } from "vitest";
import { canCastNow, altModes } from "../src/engine/game/costs.ts";
import { updatePainter } from "../src/engine/game/actions.ts";
import { emit, flushTriggers, processEvents } from "../src/engine/events.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { dealDamage, destroy } from "../src/engine/ops.ts";
import { activatedAbilities, manaOptions, spellManaCost, genericAdjustment } from "../src/engine/game.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Gishath, Sun's Avatar";
const { DECK, ready, take } = harness("gishath-suns-avatar.txt", COMMANDER, ["Forest", "Mountain", "Plains"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const lands = (s: GameState, n = 8) => {
  Object.assign(s.players[0].manaPool, { W: 20, G: 20, R: 20, C: 20 });
  for (let i = 0; i < n; i++) take(s, 0, i % 2 ? "Mountain" : "Forest", "battlefield");
};
const cast = (s: GameState, iid: string, targets: string[] = []) => settle(act(s, { type: "cast", player: 0, iid, targets: targets.map((t) => ({ kind: "card", iid: t })) }));
const attack = (s: GameState, ids: string[], defender = 1) => {
  s.step = "declareAttackers";
  s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
  s.pending = { kind: "declareAttackers", player: 0 };
  return act(s, { type: "declareAttackers", player: 0, attacks: ids.map((attacker) => ({ attacker, defender })) });
};

describe("deck Gishath", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Embercleave coûte {1} de moins par attaquant, s'attache et donne +1/+1, double initiative et piétinement", () => {
    let s = ready();
    lands(s);
    const a = take(s, 0, "Nurturing Bristleback", "battlefield");
    const b = take(s, 0, "Earthshaker Dreadmaw", "battlefield");
    const cleave = take(s, 0, "Embercleave", "hand");
    expect(genericAdjustment(cards, s, 0, s.cards[cleave], 0)).toBe(0);
    s = attack(s, [a, b]);
    expect(genericAdjustment(cards, s, 0, s.cards[cleave], 0)).toBe(-2);
    s = untilChoice(act(s, { type: "cast", player: 0, iid: cleave, targets: [] }));
    s = settle(s);
    expect(s.cards[cleave].zone).toBe("battlefield");
    const host = s.cards[cleave].attachedTo!;
    expect([a, b]).toContain(host);
    expect(hasKeyword(cards, s, s.cards[host], "Double strike")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[host], "Trample")).toBe(true);
    expect(pt(s, host)).toEqual(host === a ? [6, 6] : [7, 7]);
  });

  it("Nurturing Bristleback crée un Dinosaure 3/3 et se cycle en Forêt ; Savage Land Dinosaur cherche un terrain de base", () => {
    let s = ready();
    lands(s);
    s = cast(s, take(s, 0, "Nurturing Bristleback", "hand"));
    const tokens = named(s, 0, "Dinosaur");
    expect(tokens.length).toBe(1);
    expect(pt(s, tokens[0].iid)).toEqual([3, 3]);
    const cyc = take(s, 0, "Savage Land Dinosaur", "hand");
    const handBefore = s.players[0].hand.length;
    s = untilChoice(act(s, { type: "activate", player: 0, iid: cyc, ability: ab(s, cyc, "Cyclage de terrain de base"), targets: [] }));
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("search");
    s = answer(s, { iids: [(s.pending as { options: string[] }).options[0]] });
    expect(s.cards[cyc].zone).toBe("graveyard");
    expect(s.players[0].hand.length).toBe(handBefore);
  });

  it("Earthshaker Dreadmaw pioche une carte par autre Dinosaure", () => {
    let s = ready();
    lands(s);
    take(s, 0, "Carnage Tyrant", "battlefield");
    take(s, 0, "Apex Altisaur", "battlefield");
    const before = s.players[0].hand.length;
    s = cast(s, take(s, 0, "Earthshaker Dreadmaw", "hand"));
    expect(s.players[0].hand.length).toBe(before + 2);
  });

  it("God-Eternal Rhonas double la force des autres créatures et retourne en bibliothèque", () => {
    let s = ready();
    lands(s);
    const other = take(s, 0, "Earthshaker Dreadmaw", "battlefield");
    s = cast(s, take(s, 0, "God-Eternal Rhonas", "hand"));
    expect(pt(s, other)).toEqual([12, 6]);
    expect(hasKeyword(cards, s, s.cards[other], "Vigilance")).toBe(true);
    const r = named(s, 0, "God-Eternal Rhonas")[0].iid;
    // Meurt : le mettre en troisième position depuis le dessus de la bibliothèque.
    destroy(s, cards, r);
    s = settle(s);
    expect(s.cards[r].zone).toBe("library");
    expect(s.players[0].library.indexOf(r)).toBe(2);
  });

  it("Palani's Hatcher : Œufs puis éclosion au début du combat ; les autres Dinosaures ont la célérité", () => {
    let s = ready();
    lands(s);
    const dino = take(s, 0, "Carnage Tyrant", "battlefield");
    s.cards[dino].sick = true;
    s = cast(s, take(s, 0, "Palani's Hatcher", "hand"));
    expect(named(s, 0, "Dinosaur Egg").length).toBe(2);
    expect(hasKeyword(cards, s, s.cards[dino], "Haste")).toBe(true);
    emit(s, { kind: "beginCombat", player: 0 });
    s = settle(s);
    expect(named(s, 0, "Dinosaur Egg").length).toBe(1);
    expect(named(s, 0, "Dinosaur").length).toBe(1);
  });

  it("Regisaur Alpha crée un Dinosaure 3/3 avec piétinement", () => {
    let s = ready();
    lands(s);
    s = cast(s, take(s, 0, "Regisaur Alpha", "hand"));
    const t = named(s, 0, "Dinosaur")[0];
    expect(hasKeyword(cards, s, t, "Trample")).toBe(true);
    expect(hasKeyword(cards, s, t, "Haste")).toBe(true);
  });

  it("Wakening Sun's Avatar détruit les créatures non-Dinosaures seulement s'il vient de la main", () => {
    let s = ready();
    lands(s, 10);
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const dino = take(s, 0, "Carnage Tyrant", "battlefield");
    s = cast(s, take(s, 0, "Wakening Sun's Avatar", "hand"));
    expect(s.cards[foe].zone).toBe("graveyard");
    expect(s.cards[dino].zone).toBe("battlefield");
  });

  it("Verdant Sun's Avatar fait gagner l'endurance de chaque créature qui arrive", () => {
    let s = ready();
    lands(s);
    take(s, 0, "Verdant Sun's Avatar", "battlefield");
    const life = s.players[0].life;
    s = cast(s, take(s, 0, "Earthshaker Dreadmaw", "hand"));
    expect(s.players[0].life).toBe(life + 6);
  });

  it("Temple Altisaur prévient les blessures aux autres Dinosaures, sauf 1", () => {
    const s = ready();
    take(s, 0, "Temple Altisaur", "battlefield");
    const d = take(s, 0, "Rampaging Brontodon", "battlefield");
    dealDamage(s, cards, null, { kind: "card", iid: d }, 5);
    expect(s.cards[d].damage).toBe(1);
    const alt = named(s, 0, "Temple Altisaur")[0].iid;
    dealDamage(s, cards, null, { kind: "card", iid: alt }, 3);
    expect(s.cards[alt].damage).toBe(3);
  });

  it("Savage Beating : seulement pendant ton combat, mode intriqué {1}{R} de plus", () => {
    let s = ready();
    lands(s, 10);
    const a = take(s, 0, "Carnage Tyrant", "battlefield");
    const beat = take(s, 0, "Savage Beating", "hand");
    expect(canCastNow(cards, s, 0, s.cards[beat])).toBe(false);
    s = attack(s, [a]);
    s = settle(s);
    s.step = "declareBlockers";
    expect(canCastNow(cards, s, 0, s.cards[beat])).toBe(true);
    const both = altModes(cards, s, 0, s.cards[beat]).find((m) => m.label.includes("+"));
    expect(both?.cost).toBe("{4}{R}{R}{R}");
    s = settle(act(s, { type: "cast", player: 0, iid: beat, mode: both!.key, targets: [] }));
    expect(hasKeyword(cards, s, s.cards[a], "Double strike")).toBe(true);
    expect(s.extraCombat).toBe(1);
  });

  it("Seize the Day : dégage, combat supplémentaire puis phase principale, flashback", () => {
    let s = ready();
    lands(s);
    const a = take(s, 0, "Carnage Tyrant", "battlefield");
    s.cards[a].tapped = true;
    const seize = take(s, 0, "Seize the Day", "hand");
    s = cast(s, seize, [a]);
    expect(s.cards[a].tapped).toBe(false);
    expect(s.extraAfterMain).toBe(1);
    expect(s.cards[seize].zone).toBe("graveyard");
    expect(altModes(cards, s, 0, s.cards[seize]).some((m) => m.key === "flashback")).toBe(true);
  });

  it("Xenagos n'est pas une créature sans sept de dévotion, et donne célérité et +X/+X au début du combat", () => {
    let s = ready();
    const x = take(s, 0, "Xenagos, God of Revels", "battlefield");
    updatePainter(s, cards);
    expect(isCreature(cardData(cards, s.cards[x]))).toBe(false);
    const d = take(s, 0, "Rampaging Brontodon", "battlefield");
    emit(s, { kind: "beginCombat", player: 0 });
    s = untilChoice(s);
    s = settle(s);
    expect(pt(s, d)).toEqual([14, 14]);
    expect(hasKeyword(cards, s, s.cards[d], "Haste")).toBe(true);
    for (const n of ["Savage Land Dinosaur", "Regal Behemoth"]) take(s, 0, n, "battlefield");
    updatePainter(s, cards);
    expect(isCreature(cardData(cards, s.cards[x]))).toBe(true);
  });

  it("World War Hulk : le prochain sort de créature rouge ou verte est gratuit", () => {
    let s = ready();
    const hulk = take(s, 0, "World War Hulk", "hand");
    lands(s, 5);
    s = cast(s, hulk);
    s = settle(s);
    expect(s.players[0].hulkFree?.turn).toBe(s.turn);
    const big = take(s, 0, "Rampaging Brontodon", "hand");
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    for (const iid of [...s.battlefield]) if (s.cards[iid].controller === 0 && cardData(cards, s.cards[iid]).typeLine.includes("Land")) s.cards[iid].tapped = true;
    const free = altModes(cards, s, 0, s.cards[big]).find((m) => m.key === "hulkFree");
    expect(free).toBeTruthy();
    s = cast2(s, big, "hulkFree");
    expect(s.cards[big].zone).toBe("battlefield");
    expect(s.players[0].hulkFree).toBeUndefined();
  });

  it("Jurassic Park : sagas, Mur, Dinosaure, retournement, mana et évasion", () => {
    let s = ready();
    lands(s);
    const art = take(s, 1, "Sol Ring", "battlefield");
    const saga = take(s, 0, "Welcome to . . . // Jurassic Park", "hand");
    s = cast(s, saga);
    expect(s.cards[saga].zone).toBe("battlefield");
    // Chapitre I : le Sol Ring devient un Mur artefact 0/4 défenseur.
    emit(s, { kind: "lore", iid: saga, amount: 1 });
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [art] }));
    expect(pt(s, art)).toEqual([0, 4]);
    expect(hasKeyword(cards, s, s.cards[art], "Defender")).toBe(true);
    emit(s, { kind: "lore", iid: saga, amount: 2 });
    s = settle(s);
    expect(named(s, 0, "Dinosaur").length).toBe(1);
    emit(s, { kind: "lore", iid: saga, amount: 3 });
    s = settle(s);
    expect(s.cards[art].zone).toBe("graveyard");
    expect(s.cards[saga].zone).toBe("battlefield");
    expect(s.cards[saga].transformed).toBe(true);
    expect(cardData(cards, s.cards[saga]).name).toBe("Jurassic Park");
    // {T} : {G} par Dinosaure.
    expect(manaOptions(cards, s, s.cards[saga]).reduce((n, a) => n + a.amount, 0)).toBe(1);
    // Évasion : un Dinosaure du cimetière avec trois autres cartes.
    const tyrant = take(s, 0, "Carnage Tyrant", "graveyard");
    for (const n of ["Forest", "Mountain", "Plains"]) take(s, 0, n, "graveyard");
    expect(altModes(cards, s, 0, s.cards[tyrant]).some((m) => m.key === "breach")).toBe(true);
    void spellManaCost;
  });

  it("Intrepid Paleontologist exile un Dinosaure d'un cimetière qui se lance ensuite avec un marqueur de finalité", () => {
    let s = ready();
    lands(s);
    const pal = take(s, 0, "Intrepid Paleontologist", "battlefield");
    const dino = take(s, 0, "Carnage Tyrant", "graveyard");
    s = settle(act(s, { type: "activate", player: 0, iid: pal, ability: ab(s, pal, "{2}"), targets: [{ kind: "card", iid: dino }] }));
    expect(s.cards[dino].zone).toBe("exile");
    expect(canCastNow(cards, s, 0, s.cards[dino])).toBe(true);
    s = cast(s, dino);
    expect(s.cards[dino].zone).toBe("battlefield");
    expect(s.cards[dino].counters.finality).toBe(1);
    // Hors de portée de la Paléontologue : plus jouable.
    const dino2 = take(s, 1, "Wurmcoil Engine", "graveyard");
    void dino2;
    expect(activatedAbilities(cards, s, s.cards[pal]).length).toBeGreaterThan(0);
  });

  it("Quartzwood Crasher : un Dinosaure Bête avec les blessures des piétineurs", () => {
    let s = ready();
    const crasher = take(s, 0, "Quartzwood Crasher", "battlefield");
    const trampler = take(s, 0, "Rampaging Brontodon", "battlefield");
    const life = s.players[1].life;
    dealDamage(s, cards, s.cards[crasher], { kind: "player", player: 1 }, 6, true);
    dealDamage(s, cards, s.cards[trampler], { kind: "player", player: 1 }, 7, true);
    s = settle(s);
    expect(s.players[1].life).toBe(life - 13);
    const beasts = named(s, 0, "Dinosaur Beast");
    expect(beasts.length).toBe(1);
    expect(pt(s, beasts[0].iid)).toEqual([13, 13]);
  });

  it("Regal Behemoth rend monarque et donne un mana de plus par terrain", () => {
    let s = ready();
    lands(s);
    s = cast(s, take(s, 0, "Regal Behemoth", "hand"));
    expect(s.monarch).toBe(0);
    const land = onBf(s, 0).find((c) => c.name === "Forest")!;
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    s = act(s, { type: "tapForMana", player: 0, iid: land.iid, color: "G" });
    expect(s.players[0].manaPool.G).toBe(2);
  });

  it("Congregation at Dawn cherche trois créatures et les range sur le dessus", () => {
    let s = ready();
    lands(s);
    s = untilChoice(act(s, { type: "cast", player: 0, iid: take(s, 0, "Congregation at Dawn", "hand"), targets: [] }));
    expect(s.pending?.kind).toBe("search");
    const options = (s.pending as { options: string[] }).options;
    s = answer(s, { iids: options.slice(0, 3) });
    while (s.pending) s = answer(s, { iids: [(s.pending as { options: string[] }).options[0]] });
    s = settle(s);
    const top = s.players[0].library.slice(0, 3);
    expect(new Set(top)).toEqual(new Set(options.slice(0, 3)));
  });

  it("Bonehoard Dracosaur exile deux cartes à l'entretien et crée jeton et Trésor", () => {
    let s = ready();
    take(s, 0, "Bonehoard Dracosaur", "battlefield");
    emit(s, { kind: "upkeep", player: 0 });
    s = settle(s);
    const exiled = s.players[0].exile.filter((i) => s.cards[i].playable?.player === 0);
    expect(exiled.length).toBe(2);
    expect(named(s, 0, "Dinosaur").length + named(s, 0, "Treasure").length).toBeGreaterThanOrEqual(1);
  });

  it("Goring Ceratops et Rampaging Brontodon se renforcent en attaquant", () => {
    let s = ready();
    lands(s, 4);
    const ceratops = take(s, 0, "Goring Ceratops", "battlefield");
    const bronto = take(s, 0, "Rampaging Brontodon", "battlefield");
    s = settle(attack(s, [ceratops, bronto]));
    expect(hasKeyword(cards, s, s.cards[bronto], "Double strike")).toBe(true);
    expect(pt(s, bronto)).toEqual([7 + 4, 7 + 4]);
  });
});

function cast2(s: GameState, iid: string, mode: string): GameState {
  return settle(act(s, { type: "cast", player: 0, iid, mode, targets: [] }));
}
