import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { activatedAbilities, manaOptions } from "../src/engine/game.ts";
import { moveCard } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, untilChoice, cards, expectDeckCovered, harness, named, onBf, settle } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("zimone-infinite-analyst.txt", "Zimone, Infinite Analyst", ["Forest", "Island", "Forest"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};

describe("deck Zimone : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Zimone, Infinite Analyst");
    expect(PLANS["Zimone, Infinite Analyst"]).toBeTruthy();
  });
});

describe("Zimone", () => {
  it("le premier sort avec {X} de chaque tour donne deux marqueurs à Zimone et coûte moins avec des marqueurs", () => {
    let s = ready();
    const z = take(s, 0, "Zimone, Infinite Analyst", "battlefield");
    s.cards[z].counters["+1/+1"] = 2;
    const mm = take(s, 0, "Mathemagics", "hand");
    // {X}{X}{U}{U} avec X = 1 : {1}{1}{U}{U} = 4 mana, moins 2 grâce aux marqueurs = {U}{U}.
    addMana(s, { U: 2 });
    s = cast(s, mm, { targets: [{ kind: "player", player: 0 }], x: 1 });
    expect(s.stack).toHaveLength(2); // le sort + le déclenchement de Zimone
    s = settle(s);
    expect(s.cards[z].counters["+1/+1"]).toBe(4);
    // Le second sort avec {X} du même tour : pas de réduction ni de marqueurs.
    const bsz = take(s, 0, "Blue Sun's Zenith", "hand");
    addMana(s, { U: 3 });
    s = cast(s, bsz, { targets: [{ kind: "player", player: 0 }], x: 0 });
    s = settle(s);
    expect(s.cards[z].counters["+1/+1"]).toBe(4);
  });
});

describe("Clones", () => {
  it("Altered Ego arrive en copie d'une créature, avec X marqueurs en plus", () => {
    let s = ready();
    take(s, 0, "Walking Ballista", "battlefield").toString();
    s.cards[Object.values(s.cards).find((c) => c.name === "Walking Ballista")!.iid].counters["+1/+1"] = 1;
    const ego = take(s, 0, "Altered Ego", "hand");
    addMana(s, { G: 5, U: 1 });
    s = cast(s, ego, { x: 2 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [s.pending!.kind === "choosePermanents" ? s.pending.options[0] : ""] });
    s = settle(s);
    const c = s.cards[ego];
    expect(c.zone).toBe("battlefield");
    expect(cardData(cards, c).name).toBe("Walking Ballista");
    expect(c.counters["+1/+1"]).toBe(2);
  });

  it("Mockingbird : copie une créature de valeur de mana au plus égale au mana dépensé ; Oiseau avec le vol", () => {
    let s = ready();
    const llan = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Goldvein Hydra", "battlefield");
    const mb = take(s, 0, "Mockingbird", "hand");
    addMana(s, { U: 2 }); // X = 1 : {1}{U} = 2 mana dépensés
    s = cast(s, mb, { x: 1 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    // Seul Llanowar Elves (valeur 1) est proposé ; Goldvein Hydra a une valeur de mana de 2 (X=0) et passe aussi.
    const opts = s.pending!.kind === "choosePermanents" ? s.pending.options : [];
    expect(opts).toContain(llan);
    s = answer(s, { iids: [llan] });
    s = settle(s);
    const c = s.cards[mb];
    expect(cardData(cards, c).name).toBe("Llanowar Elves");
    expect(hasKeyword(cards, s, c, "Flying")).toBe(true);
    expect(cardData(cards, c).typeLine).toContain("Bird");
  });
});

describe("Hydres et marqueurs", () => {
  it("Voracious Hydra : X marqueurs puis double les marqueurs", () => {
    let s = ready();
    const h = take(s, 0, "Voracious Hydra", "hand");
    addMana(s, { G: 5 });
    s = cast(s, h, { x: 3 });
    s = settle(s); // mode 0 : doubler
    expect(s.cards[h].counters["+1/+1"]).toBe(6);
  });

  it("Voracious Hydra : combat contre une créature adverse", () => {
    let s = ready();
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const h = take(s, 0, "Voracious Hydra", "hand");
    addMana(s, { G: 4 });
    s = cast(s, h, { x: 2 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 1 });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: foe }] } as Action);
    s = settle(s);
    expect(s.cards[foe].zone).toBe("graveyard");
  });

  it("Benevolent Hydra : un marqueur +1/+1 de plus sur les autres créatures que l'on contrôle", () => {
    const s = ready();
    const other = take(s, 0, "Llanowar Elves", "battlefield");
    const hy = take(s, 0, "Benevolent Hydra", "battlefield");
    s.cards[hy].counters["+1/+1"] = 1;
    // addCounters est appelé par les cartes ; ici on vérifie directement.
    return import("../src/engine/ops.ts").then(({ addCounters }) => {
      addCounters(s, other, "+1/+1", 1);
      expect(s.cards[other].counters["+1/+1"]).toBe(2);
      addCounters(s, hy, "+1/+1", 1);
      expect(s.cards[hy].counters["+1/+1"]).toBe(2); // pas pour elle-même
    });
  });

  it("Benevolent Hydra : retire un marqueur pour en mettre un sur une autre créature", () => {
    let s = ready();
    const other = take(s, 0, "Llanowar Elves", "battlefield");
    const hy = take(s, 0, "Benevolent Hydra", "battlefield");
    s.cards[hy].counters["+1/+1"] = 2;
    s = act(s, { type: "activate", player: 0, iid: hy, ability: ab(s, hy, "{T}, retire"), targets: [{ kind: "card", iid: other }] } as Action);
    s = settle(s);
    expect(s.cards[hy].counters["+1/+1"]).toBe(1);
    expect(s.cards[other].counters["+1/+1"]).toBe(2); // +1 de l'ability, +1 de l'Hydre
  });

  it("Hooded Hydra : meurt et laisse un Serpent par marqueur", () => {
    let s = ready();
    const h = take(s, 0, "Hooded Hydra", "battlefield");
    s.cards[h].counters["+1/+1"] = 3;
    moveCard(s, h, "graveyard");
    s = settle(s);
    expect(named(s, 0, "Snake")).toHaveLength(3);
  });

  it("Hooded Hydra : métamorphose, face cachée 2/2, retournée avec cinq marqueurs", () => {
    let s = ready();
    const h = take(s, 0, "Hooded Hydra", "hand");
    addMana(s, { C: 3 });
    s = cast(s, h, { mode: "morph" });
    s = settle(s);
    const c = s.cards[h];
    expect(c.zone).toBe("battlefield");
    expect(c.faceDown).toBeTruthy();
    expect(power(cards, s, c)).toBe(2);
    expect(cardData(cards, c).name).not.toBe("Hooded Hydra");
    // Retourner face visible : {3}{G}{G}
    addMana(s, { G: 5 });
    const i = activatedAbilities(cards, s, c).findIndex((a) => a.label.startsWith("Retourner"));
    expect(i).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: h, ability: i } as Action);
    s = settle(s);
    expect(s.cards[h].faceDown).toBeUndefined();
    expect(s.cards[h].counters["+1/+1"]).toBe(5);
    expect(power(cards, s, s.cards[h])).toBe(5);
  });

  it("Broodlord : X marqueurs et répartition entre les autres créatures", () => {
    let s = ready();
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    const b = take(s, 0, "Elvish Mystic", "battlefield");
    const bl = take(s, 0, "Broodlord", "hand");
    addMana(s, { G: 4, C: 2 });
    s = cast(s, bl, { x: 2 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [a, b] });
    s = settle(s);
    expect(s.cards[bl].counters["+1/+1"]).toBe(2);
    expect((s.cards[a].counters["+1/+1"] ?? 0) + (s.cards[b].counters["+1/+1"] ?? 0)).toBe(2);
  });

  it("Rampaging Yao Guai : détruit des artefacts et enchantements dans la limite de X", () => {
    let s = ready();
    const sol = take(s, 1, "Sol Ring", "battlefield");
    const ms = take(s, 1, "Mind Stone", "battlefield");
    const y = take(s, 0, "Rampaging Yao Guai", "hand");
    addMana(s, { G: 5 });
    s = cast(s, y, { x: 2 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(() => answer(s, { iids: [sol, ms] })).toThrow(/dépasse X/); // valeur totale 1 + 2 = 3 > 2 : refusé, les cibles se choisissent à la mise sur la pile
    s = answer(s, { iids: [sol] });
    s = settle(s);
    expect(s.cards[sol].zone).toBe("graveyard");
    expect(s.cards[ms].zone).toBe("battlefield");
  });

  it("Marketback Walker : pioche une carte par marqueur à sa mort", () => {
    let s = ready();
    const w = take(s, 0, "Marketback Walker", "battlefield");
    s.cards[w].counters["+1/+1"] = 2;
    const before = s.players[0].hand.length;
    moveCard(s, w, "graveyard");
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before + 2);
  });
});

describe("Sorts avec {X}", () => {
  it("Blue Sun's Zenith : pioche X cartes puis revient dans la bibliothèque", () => {
    let s = ready();
    const z = take(s, 0, "Blue Sun's Zenith", "hand");
    addMana(s, { U: 5 });
    const hand = s.players[0].hand.length;
    s = cast(s, z, { targets: [{ kind: "player", player: 0 }], x: 2 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
    expect(s.cards[z].zone).toBe("library");
  });

  it("Mathemagics : pioche 2^X cartes", () => {
    let s = ready();
    const m = take(s, 0, "Mathemagics", "hand");
    addMana(s, { U: 6 });
    const hand = s.players[0].hand.length;
    s = cast(s, m, { targets: [{ kind: "player", player: 0 }], x: 2 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand - 1 + 4);
  });

  it("Even the Score : coûte {U}{U}{U} de moins si un adversaire a pioché quatre cartes", () => {
    let s = ready();
    const e = take(s, 0, "Even the Score", "hand");
    s.players[1].drawnThisTurn = 4;
    addMana(s, { C: 2 }); // X = 2, rien d'autre à payer
    const hand = s.players[0].hand.length;
    s = cast(s, e, { x: 2 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
  });

  it("Biomass Mutation : toutes mes créatures sont X/X de base", () => {
    let s = ready();
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    const b = take(s, 0, "Elvish Mystic", "battlefield");
    const bm = take(s, 0, "Biomass Mutation", "hand");
    addMana(s, { G: 5 });
    s = cast(s, bm, { x: 3 });
    s = settle(s);
    expect(power(cards, s, s.cards[a])).toBe(3);
    expect(toughness(cards, s, s.cards[b])).toBe(3);
  });

  it("Condescend : contrecarre un sort si son lanceur ne paie pas {X} ; regard 2", () => {
    let s = ready();
    const ring = take(s, 0, "Sol Ring", "hand");
    addMana(s, { C: 1 });
    s = act(s, { type: "cast", player: 0, iid: ring, targets: [] } as Action);
    const c = take(s, 0, "Condescend", "hand");
    addMana(s, { U: 2 });
    s = act(s, { type: "cast", player: 0, iid: c, targets: [{ kind: "card", iid: ring }], x: 1 } as Action);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("yesNo");
    expect(s.pending!.player).toBe(0);
    s = answer(s, { yes: false });
    s = settle(s);
    expect(s.cards[ring].zone).toBe("graveyard");
  });

  it("Serene Sunset : les créatures choisies n'infligent pas de blessures de combat", () => {
    let s = ready();
    const a = take(s, 1, "Llanowar Elves", "battlefield");
    const ss = take(s, 0, "Serene Sunset", "hand");
    addMana(s, { G: 2 });
    s = cast(s, ss, { x: 1 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [a] });
    s = settle(s);
    expect(s.cards[a].grants).toContain("NoCombatDamageDealt");
  });

  it("Transcendent Message : convocation, pioche X cartes", () => {
    let s = ready();
    const e = take(s, 0, "Llanowar Elves", "battlefield");
    void e;
    const tm = take(s, 0, "Transcendent Message", "hand");
    expect(activatedAbilities(cards, s, s.cards[tm]).some((a) => a.label.startsWith("Convocation"))).toBe(true);
    addMana(s, { U: 5 });
    const hand = s.players[0].hand.length;
    s = cast(s, tm, { x: 1 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand - 1 + 1);
  });

  it("Diviner's Portent : pioche X cartes (avec ou sans regard)", () => {
    let s = ready();
    const d = take(s, 0, "Diviner's Portent", "hand");
    addMana(s, { U: 5 });
    const hand = s.players[0].hand.length;
    s = cast(s, d, { x: 2 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
  });

  it("Epiphany at the Drownyard : X+1 cartes révélées, pile choisie par l'adversaire", () => {
    let s = ready();
    const e = take(s, 0, "Epiphany at the Drownyard", "hand");
    addMana(s, { U: 3 });
    const hand = s.players[0].hand.length;
    const yard = s.players[0].graveyard.length;
    s = cast(s, e, { x: 2 });
    s = settle(s);
    // 3 cartes révélées : pile 1 = la première choisie (par défaut aucune ou 0), le reste en pile 2.
    expect(s.players[0].hand.length + s.players[0].graveyard.length - hand - yard).toBe(3 - 1 + 1);
  });

  it("Change of Plans : X créatures conniveront", () => {
    let s = ready();
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    const cp = take(s, 0, "Change of Plans", "hand");
    addMana(s, { U: 3 });
    const hand = s.players[0].hand.length;
    s = cast(s, cp, { x: 1 });
    s = settle(s);
    // Une carte piochée puis une défaussée.
    expect(s.players[0].hand.length).toBe(hand - 1);
    expect(s.cards[a]).toBeTruthy();
  });

  it("Decisive Denial : mode combat", () => {
    let s = ready();
    const me = take(s, 0, "Walking Ballista", "battlefield");
    s.cards[me].counters["+1/+1"] = 3;
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const dd = take(s, 0, "Decisive Denial", "hand");
    addMana(s, { G: 1, U: 1 });
    s = cast(s, dd, { targets: [{ kind: "card", iid: me }, { kind: "card", iid: foe }] });
    s = settle(s);
    expect(s.cards[foe].zone).toBe("graveyard");
  });

  it("Inscription of Abundance : mode des marqueurs, et kicker : tous les modes", () => {
    let s = ready();
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    const ins = take(s, 0, "Inscription of Abundance", "hand");
    addMana(s, { G: 2 });
    s = cast(s, ins, { targets: [{ kind: "card", iid: a }] });
    s = settle(s);
    expect(s.cards[a].counters["+1/+1"]).toBe(2);
    // Kické : deux marqueurs puis gain de PV
    let t = ready();
    const b = take(t, 0, "Llanowar Elves", "battlefield");
    const ins2 = take(t, 0, "Inscription of Abundance", "hand");
    addMana(t, { G: 5 });
    const life = t.players[0].life;
    const alts = (cards["inscription of abundance"] as unknown as { name: string }).name;
    expect(alts).toBe("Inscription of Abundance");
    t = act(t, { type: "cast", player: 0, iid: ins2, mode: "modes3", targets: [{ kind: "card", iid: b }, { kind: "player", player: 0 }] } as Action);
    t = settle(t);
    expect(t.cards[b].counters["+1/+1"]).toBe(2);
    expect(t.players[0].life).toBe(life + power(cards, t, t.cards[b]));
  });
});

describe("Flash, mana et enchantements", () => {
  it("Vedalken Orrery : les sorts se lancent comme avec le flash", () => {
    let s = ready();
    take(s, 0, "Vedalken Orrery", "battlefield");
    const g = take(s, 0, "Llanowar Elves", "hand");
    addMana(s, { G: 1 });
    // On est en main 1 : jouons plutôt pendant l'étape de fin d'un adversaire.
    s.activePlayer = 1;
    s.step = "main1";
    s.priority = 0;
    s = act(s, { type: "cast", player: 0, iid: g, targets: [] } as Action);
    expect(s.stack).toHaveLength(1);
  });

  it("Gwenna : deux mana répartis, réservés aux créatures", () => {
    let s = ready();
    const g = take(s, 0, "Gwenna, Eyes of Gaea", "battlefield");
    const opts = manaOptions(cards, s, s.cards[g]);
    expect(opts.some((o) => o.amount === 2 && o.combo && o.only === "creatureOrAbility")).toBe(true);
    s = act(s, { type: "tapForMana", player: 0, iid: g, color: "G", mix: { G: 1, U: 1 } } as Action);
    const r = s.players[0].restricted;
    expect(r.reduce((n, e) => n + e.n, 0)).toBe(2);
  });

  it("Gwenna : un marqueur +1/+1 et elle se dégage quand on lance une créature de force 5 ou plus", () => {
    let s = ready();
    const g = take(s, 0, "Gwenna, Eyes of Gaea", "battlefield");
    s.cards[g].tapped = true;
    const big = take(s, 0, "Tervigon", "hand"); // 0/0 : pas de force 5
    const bigger = take(s, 0, "Hooded Hydra", "hand");
    void big;
    void bigger;
    // Une créature de force imprimée 5 : on utilise un jeton « carte » du deck adverse via Wurmcoil Engine (6/6).
    const wurm = take(s, 1, "Wurmcoil Engine", "hand");
    s.players[1].hand.splice(s.players[1].hand.indexOf(wurm), 1);
    s.players[0].hand.push(wurm);
    s.cards[wurm].owner = 0;
    s.cards[wurm].controller = 0;
    addMana(s, { C: 6 });
    s = cast(s, wurm);
    s = settle(s);
    expect(s.cards[g].counters["+1/+1"]).toBe(1);
    expect(s.cards[g].tapped).toBe(false);
  });

  it("Wilderness Reclamation : dégage les terrains à l'étape de fin", () => {
    let s = ready();
    take(s, 0, "Wilderness Reclamation", "battlefield");
    const land = take(s, 0, "Forest", "battlefield");
    s.cards[land].tapped = true;
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(s.cards[land].tapped).toBe(false);
  });

  it("Unbound Flourishing : double X d'un permanent et copie un éphémère avec {X}", () => {
    let s = ready();
    take(s, 0, "Unbound Flourishing", "battlefield");
    const hy = take(s, 0, "Voracious Hydra", "hand");
    addMana(s, { G: 4 });
    s = cast(s, hy, { x: 2 });
    s = settle(s); // mode 0 : doubler les marqueurs
    expect(s.cards[hy].castX).toBe(4);
    expect(s.cards[hy].counters["+1/+1"]).toBe(8);
    // Éphémère avec {X} : copié
    let t = ready();
    take(t, 0, "Unbound Flourishing", "battlefield");
    const mm = take(t, 0, "Mathemagics", "hand");
    addMana(t, { U: 4 });
    const hand = t.players[0].hand.length;
    t = cast(t, mm, { targets: [{ kind: "player", player: 0 }], x: 1 });
    t = settle(t);
    // 2^1 + 2^1 (copie) = 4 cartes piochées
    expect(t.players[0].hand.length).toBe(hand - 1 + 4);
  });
});

void isCreature;
void onBf;
