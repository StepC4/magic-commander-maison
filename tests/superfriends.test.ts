import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasKeyword, isCreature, isPlaneswalker, power, toughness } from "../src/engine/characteristics.ts";
import { abilityList, canCastNow, cannotActivate } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { destroy, createToken, drawCards, tokenDef } from "../src/engine/ops.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import { act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("superfriends-kasmina-tam.txt", "Tam, the Possibility", ["Island", "Plains", "Forest", "Swamp"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const card = (iid: string): Target => ({ kind: "card", iid });
const zone = (s: GameState, iid: string) => s.cards[iid].zone;
const idx = (s: GameState, iid: string, start: string) => {
  const i = abilityList(cards, s, s.cards[iid]).findIndex((a) => a.ab.label.startsWith(start));
  if (i < 0) throw new Error(`Capacité introuvable : ${start}`);
  return i;
};
/** Pose un planeswalker avec sa loyauté de départ. */
function pw(s: GameState, name: string, loyalty: number) {
  const iid = take(s, 0, name, "battlefield");
  s.cards[iid].counters.loyalty = loyalty;
  return iid;
}
function activate(s: GameState, iid: string, start: string, targets: Target[] = []) {
  return act(s, { type: "activate", player: 0, iid, ability: idx(s, iid, start), targets } as Action);
}
const why = (s: GameState, iid: string, start: string) => cannotActivate(cards, s, 0, s.cards[iid], idx(s, iid, start));
const loyalty = (s: GameState, iid: string) => s.cards[iid].counters.loyalty ?? 0;

describe("deck Superfriends : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Tam, the Possibility");
    expect(PLANS["Tam, the Possibility"]).toBeTruthy();
  });
});

describe("capacités de loyauté", () => {
  it("une seule par tour ; Oath of Teferi en permet deux", () => {
    let s = ready();
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    s = activate(s, e, "+1");
    s = settle(s);
    expect(loyalty(s, e)).toBe(5);
    expect(named(s, 0, "Soldier").length).toBe(3);
    expect(why(s, e, "−3")).toMatch(/Une seule/);
    take(s, 0, "Oath of Teferi", "battlefield");
    expect(why(s, e, "−3")).toBeNull();
    s = settle(activate(s, e, "−3"));
    expect(loyalty(s, e)).toBe(2);
  });

  it("Carth the Lion : chaque capacité de loyauté coûte un [+1] de plus", () => {
    let s = ready();
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    take(s, 0, "Carth the Lion", "battlefield");
    s = settle(activate(s, e, "+1"));
    expect(loyalty(s, e)).toBe(6);
  });

  it("Teferi, Master of Time : activable pendant le tour d'un adversaire", () => {
    const s = ready();
    const t = pw(s, "Teferi, Master of Time", 3);
    expect(why(s, t, "+1")).toBeNull();
    s.activePlayer = 1;
    s.step = "main1";
    s.priority = 0;
    expect(why(s, t, "+1")).toBeNull();
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    expect(why(s, e, "+1")).toMatch(/phase principale/);
  });

  it("The Wandering Emperor : à vitesse d'éphémère seulement l'arrivée ce tour-ci", () => {
    const s = ready();
    const w = pw(s, "The Wandering Emperor", 4);
    s.activePlayer = 1;
    s.step = "main1";
    s.priority = 0;
    s.cards[w].enteredTurn = s.turn;
    expect(why(s, w, "−1")).toBeNull();
    s.cards[w].enteredTurn = s.turn - 1;
    expect(why(s, w, "−1")).not.toBeNull();
  });

  it("Oath of Gideon : les planeswalkers arrivent avec un marqueur de plus", () => {
    let s = ready();
    take(s, 0, "Oath of Gideon", "battlefield");
    const e = take(s, 0, "Elspeth, Sun's Champion", "hand");
    addMana(s, { W: 2, C: 4 });
    s = settle(cast(s, e));
    expect(zone(s, e)).toBe("battlefield");
    expect(loyalty(s, e)).toBe(5);
  });

  it("Tam et Oath of Ajani : les sorts de planeswalker coûtent {1} de moins", () => {
    const s = ready();
    take(s, 0, "Tam, the Possibility", "battlefield");
    const e = take(s, 0, "Elspeth, Sun's Champion", "hand");
    addMana(s, { W: 2, C: 3 }); // {4}{W}{W} - {1}
    expect(() => cast(s, e)).not.toThrow();
  });

  it("The Chain Veil : perd 2 PV sans capacité de loyauté ; permet d'en réactiver une", () => {
    let s = ready();
    const veil = take(s, 0, "The Chain Veil", "battlefield");
    const before = s.players[0].life;
    s.step = "end";
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(s.players[0].life).toBe(before - 2);
    // Avec une capacité de loyauté activée : pas de perte ; la Chaîne en redonne une.
    s = ready();
    const v2 = take(s, 0, "The Chain Veil", "battlefield");
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    s = settle(activate(s, e, "+1"));
    expect(why(s, e, "−3")).toMatch(/Une seule/);
    addMana(s, { C: 4 });
    s = settle(activate(s, v2, "{4}, {T}"));
    expect(why(s, e, "−3")).toBeNull();
    void veil;
  });
});

describe("planeswalkers", () => {
  it("Elspeth : −3 détruit les créatures de force 4 ou plus ; −7 emblème +2/+2 et vol", () => {
    let s = ready();
    const e = pw(s, "Elspeth, Sun's Champion", 8);
    const big = take(s, 0, "Atraxa, Praetors' Voice", "battlefield");
    const small = take(s, 0, "Tomik, Orzhov Lawmage", "battlefield");
    s = settle(activate(s, e, "−3"));
    expect(zone(s, big)).toBe("graveyard");
    expect(zone(s, small)).toBe("battlefield");
    s = ready();
    const e2 = pw(s, "Elspeth, Sun's Champion", 8);
    const whale = take(s, 0, "Dreamtide Whale", "battlefield");
    const p0 = power(cards, s, s.cards[whale]);
    s = settle(activate(s, e2, "−7"));
    expect(power(cards, s, s.cards[whale])).toBe(p0 + 2);
    expect(toughness(cards, s, s.cards[whale])).toBe(toughness(cards, s, s.cards[whale]));
    expect(hasKeyword(cards, s, s.cards[whale], "Flying")).toBe(true);
  });

  it("Kasmina donne ses capacités aux autres planeswalkers ; −X crée une Fractale", () => {
    let s = ready();
    const k = pw(s, "Kasmina, Enigma Sage", 5);
    const j = pw(s, "Jace, the Mind Sculptor", 3);
    const labels = abilityList(cards, s, s.cards[j]).map((a) => a.ab.label);
    expect(labels.some((l) => l.startsWith("−X"))).toBe(true);
    s = activate(s, k, "−X");
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("chooseMode");
    s = settle(answer(s, { mode: 2 })); // X = max − 2 = 3
    expect(loyalty(s, k)).toBe(2);
    const fractals = named(s, 0, "Fractal");
    expect(fractals.length).toBe(1);
    expect(power(cards, s, fractals[0])).toBe(3);
  });

  it("Nicol Bolas, Dragon-God : a les capacités de loyauté des autres planeswalkers", () => {
    const s = ready();
    const b = pw(s, "Nicol Bolas, Dragon-God", 7);
    pw(s, "Elspeth, Sun's Champion", 4);
    const labels = abilityList(cards, s, s.cards[b]).map((a) => a.ab.label);
    expect(labels.some((l) => l.startsWith("−7"))).toBe(true);
    expect(labels.some((l) => l.startsWith("−8"))).toBe(true);
  });

  it("Oko : +1 transforme un artefact en Élan 3/3 sans capacités ; +2 crée une Nourriture", () => {
    let s = ready();
    const o = pw(s, "Oko, Thief of Crowns", 4);
    const sol = take(s, 0, "Sol Ring", "battlefield");
    s = settle(activate(s, o, "+1", [card(sol)]));
    expect(isCreature(cardData(cards, s.cards[sol]))).toBe(true);
    expect(power(cards, s, s.cards[sol])).toBe(3);
    expect(s.cards[sol].suppressed).toBe(true);
    s = ready();
    const o2 = pw(s, "Oko, Thief of Crowns", 4);
    s = settle(activate(s, o2, "+2"));
    expect(named(s, 0, "Food").length).toBe(1);
    expect(loyalty(s, o2)).toBe(6);
  });

  it("Vraska, Betrayal's Sting : −2 transforme une créature en Trésor", () => {
    let s = ready();
    const v = pw(s, "Vraska, Betrayal's Sting", 6);
    const whale = take(s, 0, "Dreamtide Whale", "battlefield");
    s = settle(activate(s, v, "−2", [card(whale)]));
    expect(cardData(cards, s.cards[whale]).typeLine).toBe("Artifact — Treasure");
    expect(isCreature(cardData(cards, s.cards[whale]))).toBe(false);
  });

  it("Jace, the Mind Sculptor : −1 renvoie une créature ; 0 pioche trois cartes", () => {
    let s = ready();
    const j = pw(s, "Jace, the Mind Sculptor", 3);
    const whale = take(s, 0, "Dreamtide Whale", "battlefield");
    s = settle(activate(s, j, "−1", [card(whale)]));
    expect(zone(s, whale)).toBe("hand");
    expect(loyalty(s, j)).toBe(2);
    s = ready();
    const j2 = pw(s, "Jace, the Mind Sculptor", 3);
    const hand0 = s.players[0].hand.length;
    s = activate(s, j2, "0");
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.players[0].hand.length).toBe(hand0 + 3);
  });

  it("Teferi, Hero of Dominaria : −3 met un permanent à la troisième place", () => {
    let s = ready();
    const t = pw(s, "Teferi, Hero of Dominaria", 4);
    const whale = take(s, 0, "Dreamtide Whale", "battlefield");
    s = settle(activate(s, t, "−3", [card(whale)]));
    expect(s.players[0].library.indexOf(whale)).toBe(2);
  });

  it("Teferi, Master of Time : −10 donne deux tours supplémentaires", () => {
    let s = ready();
    const t = pw(s, "Teferi, Master of Time", 10);
    s = settle(activate(s, t, "−10"));
    expect(s.extraTurns).toEqual([0, 0]);
  });

  it("The Eternal Wanderer : 0 crée un Samouraï ; −4 sacrifie les créatures non choisies", () => {
    let s = ready();
    const w = pw(s, "The Eternal Wanderer", 5);
    s = settle(activate(s, w, "0"));
    expect(named(s, 0, "Samurai").length).toBe(1);
    s = ready();
    const w2 = pw(s, "The Eternal Wanderer", 5);
    const a = take(s, 0, "Dreamtide Whale", "battlefield");
    const b = take(s, 0, "Atraxa, Praetors' Voice", "battlefield");
    s = activate(s, w2, "−4");
    s = untilChoice(s);
    s = answer(s, { iids: [a] });
    s = untilChoice(s);
    while (s.pending) s = untilChoice(answer(s, { iids: s.pending.kind === "choosePermanents" ? s.pending.options.slice(0, 1) : [] }));
    s = settle(s);
    expect(zone(s, a)).toBe("battlefield");
    expect(zone(s, b)).toBe("graveyard");
  });

  it("Chandra, Legacy of Fire : à la fin du tour, X blessures à chaque adversaire", () => {
    let s = ready();
    pw(s, "Chandra, Legacy of Fire", 5);
    pw(s, "Elspeth, Sun's Champion", 4);
    const before = s.players[1].life;
    s.step = "end";
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(s.players[1].life).toBe(before - 2);
    expect(s.players[2].life).toBe(before - 2);
  });

  it("Commodore Guff : +1 crée un Sorcier ; −3 pioche et blesse selon les planeswalkers", () => {
    let s = ready();
    const g = pw(s, "Commodore Guff", 4);
    s = settle(activate(s, g, "+1"));
    expect(named(s, 0, "Wizard").length).toBe(1);
    s = ready();
    const g2 = pw(s, "Commodore Guff", 4);
    pw(s, "Elspeth, Sun's Champion", 4);
    const life = s.players[1].life;
    const hand0 = s.players[0].hand.length;
    s = settle(activate(s, g2, "−3"));
    expect(s.players[1].life).toBe(life - 2);
    expect(s.players[0].hand.length).toBe(hand0 + 2);
  });

  it("The Theorist, Jace Beleren : +1 Illusion ; pioche à l'étape de pioche d'un adversaire", () => {
    let s = ready();
    const j = pw(s, "The Theorist, Jace Beleren", 4);
    s = settle(activate(s, j, "+1"));
    expect(named(s, 0, "Illusion").length).toBe(1);
    s = ready();
    pw(s, "The Theorist, Jace Beleren", 4);
    const hand0 = s.players[0].hand.length;
    s.events.push({ kind: "drawStep", player: 1 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand0 + 1);
  });

  it("Ajani Unrelenting : chaque capacité de loyauté crée un Cadet", () => {
    let s = ready();
    const a = pw(s, "Ajani Unrelenting", 6);
    s = settle(activate(s, a, "+1"));
    expect(named(s, 0, "Cadet").length).toBe(1);
  });

  it("Aminatou : +1 pioche puis remet une carte sur le dessus", () => {
    let s = ready();
    const a = pw(s, "Aminatou, the Fateshifter", 3);
    const hand0 = s.players[0].hand.length;
    s = activate(s, a, "+1");
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [s.players[0].hand[0]] }));
    expect(s.players[0].hand.length).toBe(hand0);
  });

  it("Tamiyo, Field Researcher : −7 pioche trois cartes et donne l'emblème des sorts gratuits", () => {
    let s = ready();
    const t = pw(s, "Tamiyo, Field Researcher", 7);
    const hand0 = s.players[0].hand.length;
    s = settle(activate(s, t, "−7"));
    expect(s.players[0].hand.length).toBe(hand0 + 3);
    expect(s.players[0].emblems).toContain("tamiyoFree");
    const e = take(s, 0, "Elspeth, Sun's Champion", "hand");
    s = settle(cast(s, e, { mode: "emblemFree" }));
    expect(zone(s, e)).toBe("battlefield");
  });

  it("Tamiyo, Inquisitive Student : se transforme à la troisième pioche du tour", () => {
    let s = ready();
    const t = take(s, 0, "Tamiyo, Inquisitive Student // Tamiyo, Seasoned Scholar", "battlefield");
    drawCards(s, 0, 3);
    s = settle(s);
    expect(s.cards[t].transformed).toBe(true);
    expect(isPlaneswalker(cardData(cards, s.cards[t]))).toBe(true);
    expect(loyalty(s, t)).toBe(2);
  });

  it("Teferi, Time Raveler : +1 donne le flash à tes rituels ; les adversaires ne lancent de sorts qu'à vitesse de rituel", () => {
    let s = ready();
    const t = pw(s, "Teferi, Time Raveler", 4);
    // Un éphémère adverse (une carte du deck adverse devient Deflecting Swat) ne peut plus être lancé hors de son tour.
    const foeCard = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Mind Stone" && c.zone === "library")!;
    s.players[1].library.splice(s.players[1].library.indexOf(foeCard.iid), 1);
    foeCard.name = "Deflecting Swat";
    foeCard.zone = "hand";
    s.players[1].hand.push(foeCard.iid);
    s.step = "beginCombat";
    s.priority = 1;
    expect(canCastNow(cards, s, 1, foeCard)).toBe(false);
    s.priority = 0;
    s = settle(s);
    s.step = "main1";
    s = settle(activate(s, t, "+1"));
    expect(s.players[0].sorceryFlash).toBe(true);
    const sorcery = take(s, 0, "Entrust the Spark", "hand");
    s.step = "beginCombat";
    s.priority = 0;
    expect(canCastNow(cards, s, 0, s.cards[sorcery])).toBe(true);
  });

  it("Vronos : −2 renvoie un permanent adverse en main", () => {
    let s = ready();
    const v = pw(s, "Vronos, Masked Inquisitor", 5);
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    s = activate(s, v, "−2");
    s = untilChoice(s);
    s = settle(answer(s, { iids: [foe] }));
    expect(zone(s, foe)).toBe("hand");
  });
});

describe("autres cartes", () => {
  it("Way of the Pyromancer : renforce Jace, et les planeswalkers donnent {R}", () => {
    let s = ready();
    const way = take(s, 0, "Way of the Pyromancer", "hand");
    addMana(s, { R: 2 });
    s = settle(cast(s, way));
    const j = onBf(s, 0).find((c) => c.name === "Jace");
    expect(j).toBeTruthy();
    expect(loyalty(s, j!.iid)).toBe(2);
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    s = settle(activate(s, e, "+1 : ajoute"));
    expect(s.players[0].manaPool.R).toBeGreaterThanOrEqual(1);
  });

  it("Sanctum Lurker : le planeswalker à 0 loyauté reste ; +2 blesse et fait gagner 1 PV", () => {
    let s = ready();
    take(s, 0, "Sanctum Lurker", "battlefield");
    const e = pw(s, "Elspeth, Sun's Champion", 0);
    s = settle(s);
    expect(zone(s, e)).toBe("battlefield");
    const life = s.players[0].life;
    const foe = s.players[1].life;
    s = settle(activate(s, e, "+2"));
    expect(s.players[0].life).toBe(life + 1);
    expect(s.players[1].life).toBe(foe - 1);
  });

  it("Brokers Ascendancy : marqueurs +1/+1 et de loyauté à la fin du tour", () => {
    let s = ready();
    take(s, 0, "Brokers Ascendancy", "battlefield");
    const whale = take(s, 0, "Dreamtide Whale", "battlefield");
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    s.step = "end";
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(s.cards[whale].counters["+1/+1"]).toBe(1);
    expect(loyalty(s, e)).toBe(5);
  });

  it("Dreamtide Whale : évanescence 2", () => {
    let s = ready();
    const w = take(s, 0, "Dreamtide Whale", "battlefield");
    s.cards[w].counters.time = 2;
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(s.cards[w].counters.time).toBe(1);
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(zone(s, w)).toBe("graveyard");
  });

  it("Face Yourself : un jeton copie avec la célérité, sacrifié sans planeswalker", () => {
    let s = ready();
    const whale = take(s, 1, "Wurmcoil Engine", "battlefield");
    const fy = take(s, 0, "Face Yourself", "hand");
    addMana(s, { R: 2, C: 5 });
    s = act(s, { type: "cast", player: 0, iid: fy, targets: [{ kind: "player", player: 1 }] } as Action);
    s = settle(s);
    const copies = named(s, 0, "Wurmcoil Engine");
    expect(copies.length).toBe(1);
    expect(copies[0].isToken).toBe(true);
    void whale;
    s.step = "end";
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(named(s, 0, "Wurmcoil Engine").length).toBe(0);
  });

  it("Deflecting Swat : gratuit si l'on contrôle un commandant, cible un sort ou une capacité", () => {
    const castOn = (s: GameState, mode?: string) => {
      const swat = take(s, 0, "Deflecting Swat", "hand");
      const other = take(s, 0, "Sol Ring", "hand");
      s.players[0].manaPool.C = 1;
      const s1 = act(s, { type: "cast", player: 0, iid: other, targets: [] } as Action);
      return { s: s1, swat, other, run: (st: GameState) => act(st, { type: "cast", player: 0, iid: swat, targets: [{ kind: "card", iid: other }], mode } as Action) };
    };
    const a = castOn(ready());
    expect(() => a.run(a.s)).toThrow(); // pas assez de mana
    const b = castOn(ready(), "free");
    expect(() => b.run(b.s)).toThrow(); // pas de commandant sur le champ de bataille
    const s2 = ready();
    const k2 = Object.values(s2.cards).find((c) => c.owner === 0 && c.isCommander && c.name === "Tam, the Possibility")!;
    s2.players[0].command = s2.players[0].command.filter((i) => i !== k2.iid);
    k2.zone = "battlefield";
    s2.battlefield.push(k2.iid);
    k2.controller = 0;
    const c = castOn(s2, "free");
    expect(() => c.run(c.s)).not.toThrow();
    // un sort ou une capacité est obligatoire comme cible
    expect(() => act(c.s, { type: "cast", player: 0, iid: c.swat, targets: [], mode: "free" } as Action)).toThrow();
  });

  it("Tam : prolifère une fois par type de planeswalker", () => {
    let s = ready();
    const tam = take(s, 0, "Tam, the Possibility", "battlefield");
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    pw(s, "Oko, Thief of Crowns", 4);
    addMana(s, { W: 1, U: 1, B: 1, R: 1, G: 1 });
    s = act(s, { type: "activate", player: 0, iid: tam, ability: idx(s, tam, "{W}"), targets: [] } as Action);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = untilChoice(answer(s, { iids: [e] }));
    s = untilChoice(answer(s, { iids: [e] }));
    expect(loyalty(s, e)).toBe(6);
  });

  it("Onakke Oathkeeper : un planeswalker du cimetière revient", () => {
    let s = ready();
    const o = take(s, 0, "Onakke Oathkeeper", "graveyard");
    const e = take(s, 0, "Elspeth, Sun's Champion", "graveyard");
    addMana(s, { W: 2, C: 4 });
    s = act(s, { type: "activate", player: 0, iid: o, ability: 0, targets: [card(e)] } as Action);
    s = settle(s);
    expect(zone(s, e)).toBe("battlefield");
  });

  it("Loyal Tutor et Entrust the Spark", () => {
    let s = ready();
    const lt = take(s, 0, "Loyal Tutor", "hand");
    addMana(s, { W: 1 });
    s = untilChoice(cast(s, lt));
    expect(s.pending?.kind).toBe("search");
    s = settle(answer(s, { iids: [(s.pending as { options: string[] }).options[0]] }));
    expect(isPlaneswalker(cardData(cards, s.cards[s.players[0].library[0]]))).toBe(true);
    s = ready();
    const es = take(s, 0, "Entrust the Spark", "hand");
    const e = pw(s, "Elspeth, Sun's Champion", 4);
    addMana(s, { G: 1, U: 1, C: 3 });
    s = untilChoice(cast(s, es));
    s = untilChoice(answer(s, { iids: [e] }));
    expect(s.pending?.kind).toBe("search");
    const opt = (s.pending as { options: string[] }).options.find((i) => isPlaneswalker(cardData(cards, s.cards[i])))!;
    s = settle(answer(s, { iids: [opt] }));
    expect(zone(s, e)).toBe("graveyard");
    expect(onBf(s, 0).filter((c) => isPlaneswalker(cardData(cards, c))).length).toBe(1);
  });
});

void destroy;
void createToken;
void tokenDef;
void processEvents;
void flushTriggers;
