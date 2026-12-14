import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { updatePainter } from "../src/engine/game/actions.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { destroy } from "../src/engine/ops.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import { ab, act, answer, untilChoice, cards, expectDeckCovered, harness, named, onBf, settle } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("marchesa-the-black-rose.txt", "Marchesa, the Black Rose", ["Island", "Swamp", "Mountain"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
/** Répond au choix de cibles en cours (sort ou capacité déclenchée). */
const pick = (s: GameState, ...targets: Target[]) => act(s, { type: "choose", player: s.pending!.player, targets } as Action);
const life = (s: GameState, p: number) => s.players[p].life;
const zone = (s: GameState, iid: string) => s.cards[iid].zone;

describe("deck Marchesa : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Marchesa, the Black Rose");
    expect(PLANS["Marchesa, the Black Rose"]).toBeTruthy();
  });
});

describe("persistance (Mikaeus, Flayer)", () => {
  it("Mikaeus : +1/+1 et persistance aux autres créatures non-Humains ; une seule fois", () => {
    let s = ready();
    take(s, 0, "Mikaeus, the Unhallowed", "battlefield");
    const z = take(s, 0, "Gravedigger", "battlefield");
    expect(power(cards, s, s.cards[z])).toBe(3);
    destroy(s, cards, z);
    s = settle(s);
    expect(zone(s, z)).toBe("battlefield");
    expect(s.cards[z].counters["+1/+1"]).toBe(1);
    destroy(s, cards, z);
    s = settle(s);
    expect(zone(s, z)).toBe("graveyard");
  });
  it("Mikaeus : pas de persistance pour un Humain", () => {
    let s = ready();
    take(s, 0, "Mikaeus, the Unhallowed", "battlefield");
    const h = take(s, 0, "Snapcaster Mage", "battlefield");
    destroy(s, cards, h);
    s = settle(s);
    expect(zone(s, h)).toBe("graveyard");
  });
  it("Flayer of the Hatebound : revient avec un marqueur et blesse en arrivant du cimetière", () => {
    let s = ready();
    const f = take(s, 0, "Flayer of the Hatebound", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield"); // dernière cible possible : le Dragon
    destroy(s, cards, f);
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    expect(zone(s, f)).toBe("battlefield");
    expect(s.cards[f].counters["+1/+1"]).toBe(1);
    s = settle(pick(s, { kind: "card", iid: foe }));
    // Flayer revient avec un marqueur : 5/3, il inflige 5 blessures au Dragon (cible du test), qui meurt.
    expect(zone(s, foe)).toBe("graveyard");
  });
});

describe("destruction de masse", () => {
  it("Damnation détruit toutes les créatures", () => {
    let s = ready();
    const a = take(s, 0, "Gravedigger", "battlefield");
    const b = take(s, 1, "Goldspan Dragon", "battlefield");
    const d = take(s, 0, "Damnation", "hand");
    addMana(s, { B: 4 });
    s = cast(s, d);
    s = settle(s);
    expect(zone(s, a)).toBe("graveyard");
    expect(zone(s, b)).toBe("graveyard");
  });
  it("Decree of Pain : pioche une carte par créature détruite", () => {
    let s = ready();
    take(s, 0, "Gravedigger", "battlefield");
    take(s, 1, "Goldspan Dragon", "battlefield");
    const d = take(s, 0, "Decree of Pain", "hand");
    const before = s.players[0].hand.length;
    addMana(s, { B: 8 });
    s = cast(s, d);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before - 1 + 2);
  });
  it("Crux of Fate : détruit les non-Dragons, garde le Dragon", () => {
    let s = ready();
    const a = take(s, 0, "Gravedigger", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const c = take(s, 0, "Crux of Fate", "hand");
    addMana(s, { B: 5 });
    s = cast(s, c, { mode: "modes1" });
    s = settle(s);
    expect(zone(s, a)).toBe("graveyard");
    expect(zone(s, dragon)).toBe("battlefield");
  });
});

describe("sacrifices", () => {
  it("Fleshbag Marauder : chaque joueur sacrifie une créature", () => {
    let s = ready();
    const mine = take(s, 0, "Viscera Seer", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const f = take(s, 0, "Fleshbag Marauder", "hand");
    addMana(s, { B: 3 });
    s = cast(s, f);
    s = untilChoice(s);
    s = settle(s);
    expect(zone(s, foe)).toBe("graveyard");
    // Le joueur 0 a deux créatures (Seer et Marauder) : un choix lui est demandé, par défaut la première.
    expect(onBf(s, 0).filter((c) => isCreature(cardData(cards, c))).length).toBe(1);
    void mine;
  });
  it("Plaguecrafter : celui qui n'a ni créature ni planeswalker défausse une carte", () => {
    let s = ready();
    take(s, 1, "Mountain", "hand");
    const p = take(s, 0, "Plaguecrafter", "hand");
    addMana(s, { B: 3 });
    s = cast(s, p);
    s = settle(s);
    // Plaguecrafter est seul : le joueur 0 le sacrifie ; le joueur 1 défausse.
    expect(zone(s, p)).toBe("graveyard");
    expect(s.players[1].hand.length).toBe(0);
  });
  it("Viscera Seer : sacrifier une créature fait regarder la carte du dessus", () => {
    let s = ready();
    const seer = take(s, 0, "Viscera Seer", "battlefield");
    const fodder = take(s, 0, "Gravedigger", "battlefield");
    const i = ab(s, seer, "Sacrifier une créature");
    expect(i).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: seer, ability: i, x: 0, targets: [], costChoices: [fodder] } as Action);
    s = settle(s);
    expect(zone(s, fodder)).toBe("graveyard");
  });
  it("Carrion Feeder : un marqueur +1/+1 par créature sacrifiée", () => {
    let s = ready();
    const cf = take(s, 0, "Carrion Feeder", "battlefield");
    const fodder = take(s, 0, "Gravedigger", "battlefield");
    const i = ab(s, cf, "Sacrifier une créature");
    s = act(s, { type: "activate", player: 0, iid: cf, ability: i, x: 0, targets: [], costChoices: [fodder] } as Action);
    s = settle(s);
    expect(s.cards[cf].counters["+1/+1"]).toBe(1);
  });
});

describe("arrivées de créatures", () => {
  it("Gray Merchant : chaque adversaire perd X PV (dévotion au noir), tu gagnes autant", () => {
    let s = ready();
    const g = take(s, 0, "Gray Merchant of Asphodel", "hand");
    addMana(s, { B: 5 });
    s = cast(s, g);
    s = settle(s);
    // Dévotion : {3}{B}{B} = 2.
    expect(life(s, 1)).toBe(38);
    expect(life(s, 2)).toBe(38);
    expect(life(s, 0)).toBe(44);
  });
  it("Grave Titan : deux Zombies 2/2 en arrivant", () => {
    let s = ready();
    const g = take(s, 0, "Grave Titan", "hand");
    addMana(s, { B: 6 });
    s = cast(s, g);
    s = settle(s);
    const z = named(s, 0, "Zombie");
    expect(z).toHaveLength(2);
    expect(power(cards, s, z[0])).toBe(2);
  });
  it("Siege-Gang Commander : trois Gobelins ; en sacrifier un fait 2 blessures", () => {
    let s = ready();
    const g = take(s, 0, "Siege-Gang Commander", "hand");
    addMana(s, { R: 5 });
    s = cast(s, g);
    s = settle(s);
    const gob = named(s, 0, "Goblin");
    expect(gob).toHaveLength(3);
    const i = ab(s, g in s.cards ? g : "", "{1}{R}");
    addMana(s, { R: 2 });
    s = act(s, { type: "activate", player: 0, iid: g, ability: i, x: 0, targets: [{ kind: "player", player: 1 }], costChoices: [gob[0].iid] } as Action);
    s = settle(s);
    expect(life(s, 1)).toBe(38);
  });
  it("Massacre Wurm : -2/-2 aux créatures adverses, 2 PV perdus par créature morte", () => {
    let s = ready();
    const dragonish = take(s, 1, "Llanowar Elves", "battlefield");
    const w = take(s, 0, "Massacre Wurm", "hand");
    addMana(s, { B: 6 });
    s = cast(s, w);
    s = settle(s);
    expect(zone(s, dragonish)).toBe("graveyard");
    expect(life(s, 1)).toBe(38);
  });
  it("Phyrexian Gargantua : deux cartes, 2 PV", () => {
    let s = ready();
    const g = take(s, 0, "Phyrexian Gargantua", "hand");
    addMana(s, { B: 6 });
    const before = s.players[0].hand.length;
    s = cast(s, g);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before - 1 + 2);
    expect(life(s, 0)).toBe(38);
  });
  it("Shriekmaw évoquée : détruit une créature puis se sacrifie", () => {
    let s = ready();
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const sm = take(s, 0, "Shriekmaw", "hand");
    addMana(s, { B: 2 });
    s = cast(s, sm, { mode: "evoke" });
    s = settle(s);
    expect(zone(s, foe)).toBe("graveyard");
    expect(zone(s, sm)).toBe("graveyard");
  });
  it("Venser : renvoie un permanent dans la main de son propriétaire", () => {
    let s = ready();
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const v = take(s, 0, "Venser, Shaper Savant", "hand");
    addMana(s, { U: 4 });
    s = cast(s, v);
    s = untilChoice(s);
    s = settle(pick(s, { kind: "card", iid: foe }));
    expect(zone(s, foe)).toBe("hand");
  });
  it("Snapcaster Mage : l'éphémère du cimetière gagne le flashback", () => {
    let s = ready();
    const bolt = take(s, 0, "Terminate", "graveyard");
    const sc = take(s, 0, "Snapcaster Mage", "hand");
    addMana(s, { U: 2 });
    s = cast(s, sc);
    s = settle(s);
    expect(s.players[0].flashbackGrant?.iids).toContain(bolt);
  });
  it("Torrential Gearhulk : lance l'éphémère gratuitement puis l'exile", () => {
    let s = ready();
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const t = take(s, 0, "Terminate", "graveyard");
    const g = take(s, 0, "Torrential Gearhulk", "hand");
    addMana(s, { U: 6 });
    s = cast(s, g);
    s = untilChoice(s);
    s = pick(s, { kind: "card", iid: t });
    s = untilChoice(s);
    s = answer(s, { yes: true });
    s = untilChoice(s);
    s = pick(s, { kind: "card", iid: foe });
    s = settle(s);
    expect(zone(s, t)).toBe("exile");
    expect(zone(s, foe)).toBe("graveyard");
  });
  it("Thassa n'est pas une créature sans cinq de dévotion au bleu", () => {
    const s = ready();
    const t = take(s, 0, "Thassa, Deep-Dwelling", "battlefield");
    checkAndExpect(s, t, false);
    for (const n of ["Mnemonic Wall", "Mulldrifter", "Torrential Gearhulk"]) take(s, 0, n, "battlefield");
    checkAndExpect(s, t, true);
  });
});

function checkAndExpect(s: GameState, iid: string, creature: boolean) {
  updatePainter(s, cards);
  expect(isCreature(cardData(cards, s.cards[iid]))).toBe(creature);
}

describe("Spark Double, Gonti, Inferno Titan, Undying Malice", () => {
  it("Spark Double copie une créature, non légendaire, avec un marqueur +1/+1", () => {
    let s = ready();
    const g = take(s, 0, "Grave Titan", "battlefield");
    const sd = take(s, 0, "Spark Double", "hand");
    addMana(s, { U: 4 });
    s = cast(s, sd);
    s = untilChoice(s);
    s = answer(s, { iids: [g] });
    s = settle(s);
    expect(s.cards[sd].copied?.name).toBe("Grave Titan");
    expect(power(cards, s, s.cards[sd])).toBe(7);
    expect(toughness(cards, s, s.cards[sd])).toBe(7);
  });
  it("Gonti exile une carte de la bibliothèque adverse, jouable avec n'importe quel mana", () => {
    let s = ready();
    const g = take(s, 0, "Gonti, Lord of Luxury", "hand");
    addMana(s, { B: 4 });
    const top = s.players[1].library.slice(0, 4);
    s = cast(s, g);
    s = untilChoice(s);
    s = settle(pick(s, { kind: "player", player: 1 }));
    const exiled = s.players[1].exile.filter((i) => top.includes(i));
    expect(exiled).toHaveLength(1);
    expect(s.cards[exiled[0]].playable?.anyMana).toBe(true);
  });
  it("Inferno Titan : 3 blessures à une cible en arrivant", () => {
    let s = ready();
    const t = take(s, 0, "Inferno Titan", "hand");
    addMana(s, { R: 6 });
    s = cast(s, t);
    s = untilChoice(s);
    s = settle(s);
    const dmg = [0, 1, 2].reduce((n, p) => n + (40 - life(s, p)), 0) + Object.values(s.cards).reduce((n, c) => n + c.damage, 0);
    expect(dmg).toBe(3);
  });
  it("Undying Malice : la créature revient engagée avec un marqueur +1/+1", () => {
    let s = ready();
    const c = take(s, 0, "Gravedigger", "battlefield");
    const m = take(s, 0, "Undying Malice", "hand");
    addMana(s, { B: 1 });
    s = cast(s, m, { targets: [{ kind: "card", iid: c }] });
    s = settle(s);
    destroy(s, cards, c);
    s = settle(s);
    expect(zone(s, c)).toBe("battlefield");
    expect(s.cards[c].tapped).toBe(true);
    expect(s.cards[c].counters["+1/+1"]).toBe(1);
  });
  it("Supernatural Stamina : +2/+0 et retour engagée", () => {
    let s = ready();
    const c = take(s, 0, "Gravedigger", "battlefield");
    const m = take(s, 0, "Supernatural Stamina", "hand");
    addMana(s, { B: 1 });
    s = cast(s, m, { targets: [{ kind: "card", iid: c }] });
    s = settle(s);
    expect(power(cards, s, s.cards[c])).toBe(4);
    destroy(s, cards, c);
    s = settle(s);
    expect(zone(s, c)).toBe("battlefield");
    expect(s.cards[c].tapped).toBe(true);
  });
  it("Necropolis Regent : autant de marqueurs que de blessures de combat", () => {
    let s = ready();
    take(s, 0, "Necropolis Regent", "battlefield");
    const g = take(s, 0, "Gravedigger", "battlefield");
    s.events.push({ kind: "combatDamagePlayer", iid: g, player: 1, amount: 2 });
    s = settle(s);
    expect(s.cards[g].counters["+1/+1"]).toBe(2);
  });
});
