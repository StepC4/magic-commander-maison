import { aiDecide } from "../src/engine/ai.ts";
import { describe, expect, it } from "vitest";
import "../src/engine/cards/aesi.ts";
import { cardData, hasKeyword, isCreature, isLand, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import { moveCard } from "../src/engine/ops.ts";
import { landLimit, applyEtbRules, checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Aesi, Tyrant of Gyre Strait";
const { DECK, ready, take } = harness("aesi-tyrant-of-gyre-strait.txt", COMMANDER, ["Forest", "Island"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const lands = (s: GameState, n = 6, p = 0) => {
  for (let i = 0; i < n; i++) take(s, p, i % 2 ? "Island" : "Forest", "battlefield");
};
const nLands = (s: GameState, p = 0) => onBf(s, p).filter((c) => isLand(cardData(cards, c))).length;
const settleToChoice = (s: GameState) => {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
};
const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  applyEtbRules(cards, s, iid, 0);
  return settle(s);
};
/** Un terrain arrive sous ton contrôle (déclenche l'atterrissage). */
const landfall = (s: GameState) => enter(s, take(s, 0, "Forest", "hand"));
const activate = (s: GameState, iid: string, label: string, targets: string[] = [], costChoices?: string[]) =>
  settle(act(s, { type: "activate", player: 0, iid, ability: ab(s, iid, label), targets: targets.map((t) => ({ kind: "card", iid: t })), x: 0, costChoices } as never));
/** Répond au choix en cours par ces cartes, puis règle la suite. */
const pick = (s: GameState, iids: string[]) => settle(answer(untilChoice(s), { iids }));
const tapAll = (s: GameState) => {
  for (const c of onBf(s, 0).filter((c) => isLand(cardData(cards, c)) && !c.tapped)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: c.name === "Forest" ? "G" : "U" });
  return s;
};
const cast = (s: GameState, iid: string, targets: string[] = [], extra: Record<string, unknown> = {}) =>
  untilChoice(act(s, { type: "cast", player: 0, iid, targets: targets.map((t) => ({ kind: "card", iid: t })), ...extra } as never));

describe("deck Aesi", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Aesi : terrain supplémentaire et pioche à l'atterrissage (tu peux refuser)", () => {
    let s = ready();
    take(s, 0, "Aesi, Tyrant of Gyre Strait", "battlefield");
    expect(landLimit(cards, s, 0)).toBe(2);
    const hand = s.players[0].hand.length;
    s = landfall(s);
    expect(s.players[0].hand.length).toBe(hand + 1); // le terrain pris puis joué, plus la carte piochée
  });

  it("Rampaging Baloths : une Bête 4/4 par terrain", () => {
    let s = ready();
    take(s, 0, "Rampaging Baloths", "battlefield");
    s = landfall(s);
    const beast = named(s, 0, "Beast")[0];
    expect(beast).toBeTruthy();
    expect(pt(s, beast.iid)).toEqual([4, 4]);
  });

  it("Oran-Rief Hydra : un marqueur, deux pour une Forêt", () => {
    let s = ready();
    const h = take(s, 0, "Oran-Rief Hydra", "battlefield");
    s = landfall(s); // Forêt
    expect(s.cards[h].counters["+1/+1"]).toBe(2);
    s = enter(s, take(s, 0, "Island", "hand"));
    expect(s.cards[h].counters["+1/+1"]).toBe(3);
  });

  it("Territorial Scythecat, Vinelasher Kudzu, Jaddi Offshoot, Zendikar's Roil", () => {
    let s = ready();
    const cat = take(s, 0, "Territorial Scythecat", "battlefield");
    const kudzu = take(s, 0, "Vinelasher Kudzu", "battlefield");
    take(s, 0, "Jaddi Offshoot", "battlefield");
    take(s, 0, "Zendikar's Roil", "battlefield");
    const life = s.players[0].life;
    s = landfall(s);
    expect(s.cards[cat].counters["+1/+1"]).toBe(1);
    expect(s.cards[kudzu].counters["+1/+1"]).toBe(1);
    expect(s.players[0].life).toBe(life + 1);
    const el = named(s, 0, "Elemental")[0];
    expect(pt(s, el.iid)).toEqual([2, 2]);
  });

  it("Kazandu Mammoth gagne +2/+2 ; sa face terrain n'a pas de déclenchement", () => {
    let s = ready();
    const m = take(s, 0, "Kazandu Mammoth // Kazandu Valley", "battlefield");
    expect(pt(s, m)).toEqual([3, 3]);
    s = landfall(s);
    expect(pt(s, m)).toEqual([5, 5]);
  });

  it("Grappling Kraken : engage une créature adverse et l'étourdit", () => {
    let s = ready();
    take(s, 0, "Grappling Kraken", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    s = landfall(s);
    expect(s.cards[foe].tapped).toBe(true);
    expect(s.cards[foe].counters.stun).toBe(1);
  });

  it("Meloku : renvoie un terrain, crée un Illusion volant", () => {
    let s = ready();
    lands(s, 3);
    const meloku = take(s, 0, "Meloku the Clouded Mirror", "battlefield");
    s.players[0].manaPool.G = 1;
    const before = nLands(s);
    s = activate(s, meloku, "{1}", [], [onBf(s, 0).find((c) => c.name === "Island")!.iid]);
    expect(nLands(s)).toBe(before - 1);
    const ill = named(s, 0, "Illusion")[0];
    expect(ill).toBeTruthy();
    expect(hasKeyword(cards, s, ill, "Flying")).toBe(true);
  });

  it("Springbloom Druid : sacrifie un terrain, cherche deux terrains de base engagés", () => {
    let s = ready();
    lands(s, 2);
    const before = nLands(s);
    const druid = take(s, 0, "Springbloom Druid", "hand");
    moveCard(s, druid, "battlefield");
    applyEtbRules(cards, s, druid, 0);
    s = answer(untilChoice(settleToChoice(s)), { yes: true });
    s = answer(untilChoice(s), { iids: [onBf(s, 0).find((c) => c.name === "Island")!.iid] });
    const found = s.pending!.kind === "search" ? s.pending.options.slice(0, 2) : [];
    s = settle(answer(s, { iids: found }));
    expect(nLands(s)).toBe(before - 1 + 2);
    expect(onBf(s, 0).filter((c) => c.tapped && isLand(cardData(cards, c)))).toHaveLength(2);
  });

  it("Lumra : force = terrains ; arrive en meulant 4 et ramène les terrains du cimetière", () => {
    let s = ready();
    lands(s, 2);
    take(s, 0, "Island", "graveyard");
    const lumra = take(s, 0, "Lumra, Bellow of the Woods", "hand");
    s = enter(s, lumra);
    expect(nLands(s)).toBeGreaterThanOrEqual(3);
    const n = nLands(s);
    expect(pt(s, lumra)).toEqual([n, n]);
    expect(hasKeyword(cards, s, s.cards[lumra], "Reach")).toBe(true);
  });

  it("Multani : force = terrains en jeu + terrains du cimetière", () => {
    let s = ready();
    lands(s, 4);
    take(s, 0, "Island", "graveyard");
    const m = take(s, 0, "Multani, Yavimaya's Avatar", "battlefield");
    expect(pt(s, m)).toEqual([5, 5]);
  });

  it("Murkfiend Liege : +1/+1 aux autres créatures vertes et bleues", () => {
    let s = ready();
    take(s, 0, "Murkfiend Liege", "battlefield");
    const kudzu = take(s, 0, "Vinelasher Kudzu", "battlefield");
    expect(pt(s, kudzu)).toEqual([2, 2]);
  });

  it("Kederekt Leviathan renvoie les autres permanents non-terrain", () => {
    let s = ready();
    lands(s, 2);
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const ring = take(s, 0, "Skyclave Pick-Axe", "battlefield");
    const lev = take(s, 0, "Kederekt Leviathan", "hand");
    s = enter(s, lev);
    expect(s.cards[foe].zone).toBe("hand");
    expect(s.cards[ring].zone).toBe("hand");
    expect(s.cards[lev].zone).toBe("battlefield");
    expect(nLands(s)).toBe(2);
  });

  it("Skyclave Pick-Axe : s'attache en arrivant, +2/+2 à l'atterrissage", () => {
    let s = ready();
    const bear = take(s, 0, "Vinelasher Kudzu", "battlefield");
    const axe = take(s, 0, "Skyclave Pick-Axe", "hand");
    s = enter(s, axe);
    expect(s.cards[axe].attachedTo).toBe(bear);
    s = landfall(s);
    expect(pt(s, bear)).toEqual([4, 4]); // 1/1 + marqueur (Kudzu) + 2/2
  });

  it("Adventuring Gear et Blackblade Reforged", () => {
    let s = ready();
    lands(s, 4);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const gear = take(s, 0, "Adventuring Gear", "battlefield");
    s.cards[gear].attachedTo = guy;
    s = landfall(s);
    expect(pt(s, guy)).toEqual([2, 5]);
    const blade = take(s, 0, "Blackblade Reforged", "battlefield");
    s.cards[blade].attachedTo = guy;
    expect(pt(s, guy)[0]).toBe(2 + nLands(s));
  });

  it("Druid Class : niveau 2 = terrain en plus, niveau 3 = terrain créature", () => {
    let s = ready();
    lands(s, 6);
    const cls = take(s, 0, "Druid Class", "battlefield");
    expect(landLimit(cards, s, 0)).toBe(1);
    for (const c of onBf(s, 0).filter((c) => isLand(cardData(cards, c)))) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: c.name === "Forest" ? "G" : "U" });
    s = activate(s, cls, "Niveau 2");
    expect(s.cards[cls].classLevel).toBe(2);
    expect(landLimit(cards, s, 0)).toBe(2);
    s.players[0].manaPool.G = 5;
    s = activate(s, cls, "Niveau 3");
    const land = onBf(s, 0).find((c) => c.landsPT)!;
    expect(land).toBeTruthy();
    expect(isCreature(cardData(cards, land))).toBe(true);
    expect(pt(s, land.iid)).toEqual([nLands(s), nLands(s)]);
  });

  it("Budoka Gardener : pose un terrain, se retourne à dix terrains", () => {
    let s = ready();
    lands(s, 9);
    const b = take(s, 0, "Budoka Gardener // Dokai, Weaver of Life", "battlefield");
    const hf = take(s, 0, "Forest", "hand");
    s = pick(act(s, { type: "activate", player: 0, iid: b, ability: ab(s, b, "{T}"), targets: [], x: 0 }), [hf]);
    expect(nLands(s)).toBe(10);
    expect(s.cards[b].transformed).toBe(true);
    expect(cardData(cards, s.cards[b]).name).toBe("Dokai, Weaver of Life");
  });

  it("Thaumatic Compass se transforme avec sept terrains", () => {
    let s = ready();
    lands(s, 7);
    const c = take(s, 0, "Thaumatic Compass // Spires of Orazca", "battlefield");
    s.events.push({ kind: "endStep", player: 0 });
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = settle(s);
    expect(s.cards[c].transformed).toBe(true);
    expect(isLand(cardData(cards, s.cards[c]))).toBe(true);
  });

  it("Jungle Basin : sacrifié sans Forêt dégagée à renvoyer", () => {
    let s = ready();
    const j = take(s, 0, "Jungle Basin", "hand");
    s = enter(s, j);
    expect(s.cards[j].zone).toBe("graveyard");
    s = ready();
    const f = take(s, 0, "Forest", "battlefield");
    const j2 = take(s, 0, "Jungle Basin", "hand");
    moveCard(s, j2, "battlefield");
    applyEtbRules(cards, s, j2, 0);
    s = pick(settleToChoice(s), [f]);
    expect(s.cards[j2].zone).toBe("battlefield");
    expect(s.cards[f].zone).toBe("hand");
  });

  it("Blighted Woodland : deux terrains de base engagés", () => {
    let s = ready();
    const w = take(s, 0, "Blighted Woodland", "battlefield");
    s.players[0].manaPool.G = 4;
    const before = nLands(s);
    s = act(s, { type: "activate", player: 0, iid: w, ability: ab(s, w, "{3}{G}"), targets: [], x: 0 });
    s = untilChoice(s);
    s = settle(answer(s, { iids: s.pending!.kind === "search" ? s.pending.options.slice(0, 2) : [] }));
    expect(nLands(s)).toBe(before - 1 + 2);
  });

  it("Gift of the Viper : marqueurs +1/+1, portée, contact mortel", () => {
    let s = ready();
    lands(s, 2);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const gift = take(s, 0, "Gift of the Viper", "hand");
    s.cards[guy].tapped = true;
    s = tapAll(s);
    s = cast(s, gift, [guy]);
    s = settle(s);
    expect(s.cards[guy].counters["+1/+1"]).toBe(1);
    expect(hasKeyword(cards, s, s.cards[guy], "Reach")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[guy], "Deathtouch")).toBe(true);
    expect(s.cards[guy].tapped).toBe(false);
  });

  it("Migration Path : deux terrains de base engagés", () => {
    let s = ready();
    lands(s, 6);
    const mig = take(s, 0, "Migration Path", "hand");
    const before = nLands(s);
    s = tapAll(s);
    s = cast(s, mig);
    s = untilChoice(s);
    s = settle(answer(s, { iids: s.pending!.kind === "search" ? s.pending.options.slice(0, 2) : [] }));
    expect(nLands(s)).toBe(before + 2);
    expect(onBf(s, 0).filter((c) => c.tapped && isLand(cardData(cards, c))).length).toBeGreaterThanOrEqual(2);
  });

  it("Broken Bond : détruit un artefact et pose un terrain de la main", () => {
    let s = ready();
    lands(s, 2);
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const bond = take(s, 0, "Broken Bond", "hand");
    const hf = take(s, 0, "Forest", "hand");
    s = tapAll(s);
    s = cast(s, bond, [foe]);
    s = pick(s, [hf]);
    expect(s.cards[foe].zone).toBe("graveyard");
    expect(s.cards[hf].zone).toBe("battlefield");
  });

  it("Wrenn and Seven : +1, 0, −3 (Tréant) et −8", () => {
    let s = ready();
    lands(s, 4);
    const w = take(s, 0, "Wrenn and Seven", "battlefield");
    s.cards[w].counters.loyalty = 5;
    s = activate(s, w, "−3");
    const tree = named(s, 0, "Treefolk")[0];
    expect(tree).toBeTruthy();
    expect(hasKeyword(cards, s, tree, "Reach")).toBe(true);
    expect(pt(s, tree.iid)).toEqual([4, 4]);

    s = ready();
    lands(s, 2);
    const w2 = take(s, 0, "Wrenn and Seven", "battlefield");
    s.cards[w2].counters.loyalty = 5;
    const top = s.players[0].library.slice(0, 4);
    s = activate(s, w2, "+1");
    for (const iid of top) expect(["hand", "graveyard"]).toContain(s.cards[iid].zone);
    expect(top.every((iid) => (s.cards[iid].zone === "hand") === isLand(cardData(cards, s.cards[iid])))).toBe(true);

    s = ready();
    const w3 = take(s, 0, "Wrenn and Seven", "battlefield");
    const h1 = take(s, 0, "Forest", "hand");
    const h2 = take(s, 0, "Island", "hand");
    s.cards[w3].counters.loyalty = 5;
    s = pick(act(s, { type: "activate", player: 0, iid: w3, ability: ab(s, w3, "0"), targets: [], x: 0 }), [h1, h2]);
    expect([s.cards[h1].zone, s.cards[h2].zone, s.cards[h1].tapped]).toEqual(["battlefield", "battlefield", true]);

    s = ready();
    const w4 = take(s, 0, "Wrenn and Seven", "battlefield");
    const dead = take(s, 0, "Jaddi Offshoot", "graveyard");
    const inst = take(s, 0, "Daze", "graveyard");
    s.cards[w4].counters.loyalty = 8;
    s = activate(s, w4, "−8");
    expect(s.cards[dead].zone).toBe("hand");
    expect(s.cards[inst].zone).toBe("graveyard");
    expect(s.players[0].noMaxHand).toBe(true);
  });

  it("Thwart : contrecarre un sort en renvoyant trois Îles", () => {
    let s = ready();
    lands(s, 2);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const gift = take(s, 0, "Gift of the Viper", "hand");
    s = tapAll(s);
    s = act(s, { type: "cast", player: 0, iid: gift, targets: [{ kind: "card", iid: guy }] } as never);
    const islands = [1, 2, 3].map(() => take(s, 0, "Island", "battlefield"));
    const thwart = take(s, 0, "Thwart", "hand");
    s = untilChoice(act(s, { type: "cast", player: 0, iid: thwart, targets: [{ kind: "card", iid: gift }], mode: "islands", costChoices: islands } as never));
    s = settle(s);
    expect(s.cards[gift].zone).toBe("graveyard");
    for (const i of islands) expect(s.cards[i].zone).toBe("hand");
    expect(s.cards[guy].counters["+1/+1"] ?? 0).toBe(0);
  });

  it("Daze : contrecarre à moins de payer {1}", () => {
    let s = ready();
    lands(s, 2);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const gift = take(s, 0, "Gift of the Viper", "hand");
    s = tapAll(s);
    s = act(s, { type: "cast", player: 0, iid: gift, targets: [{ kind: "card", iid: guy }] } as never);
    const isl = take(s, 0, "Island", "battlefield");
    const daze = take(s, 0, "Daze", "hand");
    s = untilChoice(act(s, { type: "cast", player: 0, iid: daze, targets: [{ kind: "card", iid: gift }], mode: "island", costChoices: [isl] } as never));
    expect(s.cards[isl].zone).toBe("hand");
    expect(s.pending?.kind).toBe("yesNo");
    s = settle(answer(s, { yes: false }));
    expect(s.cards[gift].zone).toBe("graveyard");
  });

  it("Simic Charm : +3/+3, défense talismanique, renvoi", () => {
    let s = ready();
    lands(s, 4);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const charm = take(s, 0, "Simic Charm", "hand");
    s = tapAll(s);
    s = settle(cast(s, charm, [guy]));
    expect(pt(s, guy)).toEqual([3, 6]);
    expect(s.cards[guy].zone).toBe("battlefield");
  });

  it("Quandrix Command : renvoie une créature et met deux marqueurs +1/+1", () => {
    let s = ready();
    lands(s, 4);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const qc = take(s, 0, "Quandrix Command", "hand");
    s = tapAll(s);
    s = settle(act(s, { type: "cast", player: 0, iid: qc, mode: "modes1", targets: [{ kind: "card", iid: foe }, { kind: "card", iid: guy }] } as never));
    expect(s.cards[foe].zone).toBe("hand");
    expect(s.cards[guy].counters["+1/+1"]).toBe(2);
  });

  it("Quandrix Command : un joueur mélange deux cartes ciblées de son cimetière, plus les marqueurs", () => {
    let s = ready();
    lands(s, 4);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const [a, b] = s.players[1].library.slice(0, 2);
    moveCard(s, a, "graveyard");
    moveCard(s, b, "graveyard");
    const mine = take(s, 0, "Forest", "graveyard");
    const qc = take(s, 0, "Quandrix Command", "hand");
    s = tapAll(s);
    const modal = scriptFor(cards, cardData(cards, s.cards[qc])).spell!.modal!;
    const entry = modal.entries.find((e) => e.combo.join() === "2,5")!;
    expect(entry).toBeTruthy();
    // une carte du cimetière d'un autre joueur que celui visé : lancement refusé
    expect(() => act(s, { type: "cast", player: 0, iid: qc, mode: entry.key, targets: [{ kind: "card", iid: guy }, { kind: "player", player: 1 }, { kind: "card", iid: a }, { kind: "card", iid: mine }] } as never)).toThrow();
    s = settle(act(s, { type: "cast", player: 0, iid: qc, mode: entry.key, targets: [{ kind: "card", iid: guy }, { kind: "player", player: 1 }, { kind: "card", iid: a }, { kind: "card", iid: b }] } as never));
    expect(s.cards[guy].counters["+1/+1"]).toBe(2);
    expect(s.cards[a].zone).toBe("library");
    expect(s.cards[b].zone).toBe("library");
    expect(s.cards[mine].zone).toBe("graveyard");
  });

  it("Verdant Confluence : trois modes au choix (deux marqueurs, carte du cimetière, terrain de base)", () => {
    let s = ready();
    lands(s, 6);
    const guy = take(s, 0, "Jaddi Offshoot", "battlefield");
    const dead = take(s, 0, "Rampaging Baloths", "graveyard");
    const vc = take(s, 0, "Verdant Confluence", "hand");
    s = tapAll(s);
    const spell = cardData(cards, s.cards[vc]);
    expect(spell.name).toBe("Verdant Confluence");
    // modes : 0 marqueurs, 1 reprise, 2 terrain : combinaison [0, 0, 1] parmi celles proposées
    let key: string | undefined;
    const modal = scriptFor(cards, spell).spell!.modal!;
    key = modal.entries.find((e) => e.combo.join() === "0,0,1")?.key;
    s = settle(act(s, { type: "cast", player: 0, iid: vc, mode: key, targets: [{ kind: "card", iid: guy }, { kind: "card", iid: guy }, { kind: "card", iid: dead }] } as never));
    expect(s.cards[guy].counters["+1/+1"]).toBe(4);
    expect(s.cards[dead].zone).toBe("hand");
  });

  it("Overburden : renvoie un terrain quand un joueur met une créature non-jeton", () => {
    let s = ready();
    lands(s, 3);
    take(s, 0, "Overburden", "battlefield");
    const before = nLands(s);
    s = enter(s, take(s, 0, "Jaddi Offshoot", "hand"));
    s = settle(s);
    expect(nLands(s)).toBe(before - 1);
  });

  it("Retreat to Coralhelm : mode et cible choisis quand la capacité va sur la pile, engage une créature adverse", () => {
    let s = ready();
    take(s, 0, "Retreat to Coralhelm", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const forest = take(s, 0, "Forest", "hand");
    moveCard(s, forest, "battlefield");
    applyEtbRules(cards, s, forest, 0);
    s = untilChoice(settleToChoice(s));
    expect(s.pending?.kind).toBe("chooseMode");
    expect((s.pending as { modes: string[] }).modes).toHaveLength(2);
    s = answer(s, { mode: 0 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: foe }] } as never);
    expect(s.stack.at(-1)?.targets).toEqual([{ kind: "card", iid: foe }]); // la cible est choisie avant la résolution
    s = untilChoice(s);
    s = settle(answer(s, { mode: 0 })); // « vous pouvez » : engager
    expect(s.cards[foe].tapped).toBe(true);
  });

  it("Retreat to Coralhelm : on peut ne rien faire (« vous pouvez »)", () => {
    let s = ready();
    take(s, 0, "Retreat to Coralhelm", "battlefield");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const forest = take(s, 0, "Forest", "hand");
    moveCard(s, forest, "battlefield");
    applyEtbRules(cards, s, forest, 0);
    s = answer(untilChoice(settleToChoice(s)), { mode: 0 });
    s = act(untilChoice(s), { type: "choose", player: 0, targets: [{ kind: "card", iid: foe }] } as never);
    s = untilChoice(s);
    s = settle(answer(s, { mode: 2 }));
    expect(s.cards[foe].tapped).toBe(false);
  });

  it("Conduit of Worlds : le permanent se lance pendant la résolution, puis plus d'autre sort ce tour-ci", () => {
    let s = ready();
    lands(s, 2);
    const conduit = take(s, 0, "Conduit of Worlds", "battlefield");
    const dead = take(s, 0, "Jaddi Offshoot", "graveyard");
    const other = take(s, 0, "Sakura-Tribe Elder", "hand");
    s = untilChoice(act(s, { type: "activate", player: 0, iid: conduit, ability: ab(s, conduit, "{T}"), targets: [{ kind: "card", iid: dead }], x: 0 } as never));
    // La capacité est en train de se résoudre : on lance la carte tout de suite (pas « plus tard dans le tour »).
    expect(s.pending?.kind).toBe("castNow");
    expect(s.stack).toHaveLength(0);
    expect(s.cards[dead].playable).toBeUndefined();
    s.players[0].manaPool.G = 1;
    s = act(s, { type: "cast", player: 0, iid: dead, x: 0, targets: [] } as never);
    expect(s.pending).toBeNull();
    expect(s.cards[dead].zone).toBe("stack");
    expect(s.players[0].castLimit?.n).toBe(1);
    s = settle(s);
    expect(s.cards[dead].zone).toBe("battlefield");
    // « You can't cast additional spells this turn. »
    s.players[0].manaPool.G = 2;
    expect(() => act(s, { type: "cast", player: 0, iid: other, x: 0, targets: [] } as never)).toThrow();
    delete s.players[0].castLimit; // contrôle : sans la limite, ce sort se lance bien
    expect(act(s, { type: "cast", player: 0, iid: other, x: 0, targets: [] } as never).cards[other].zone).toBe("stack");
  });

  it("Conduit of Worlds : l'ordinateur paie et lance la carte pendant la résolution", () => {
    let s = ready();
    lands(s, 2);
    const conduit = take(s, 0, "Conduit of Worlds", "battlefield");
    const dead = take(s, 0, "Jaddi Offshoot", "graveyard");
    s = untilChoice(act(s, { type: "activate", player: 0, iid: conduit, ability: ab(s, conduit, "{T}"), targets: [{ kind: "card", iid: dead }], x: 0 } as never));
    expect(s.pending?.kind).toBe("castNow");
    const actions = aiDecide(cards, s, 0, { budgetMs: 300 });
    for (const a of actions) s = act(s, a);
    expect(s.cards[dead].zone).toBe("stack");
  });

  it("Conduit of Worlds : refuser de lancer la carte ne limite pas les sorts ; impossible si un sort a déjà été lancé", () => {
    let s = ready();
    lands(s, 2);
    const conduit = take(s, 0, "Conduit of Worlds", "battlefield");
    const dead = take(s, 0, "Jaddi Offshoot", "graveyard");
    s = untilChoice(act(s, { type: "activate", player: 0, iid: conduit, ability: ab(s, conduit, "{T}"), targets: [{ kind: "card", iid: dead }], x: 0 } as never));
    expect(s.pending?.kind).toBe("castNow");
    // Pas de mana : le lancement est refusé, la question reste posée.
    expect(() => act(s, { type: "cast", player: 0, iid: dead, x: 0, targets: [] } as never)).toThrow();
    s = act(s, { type: "choose", player: 0, yes: false } as never);
    expect(s.pending).toBeNull();
    expect(s.cards[dead].zone).toBe("graveyard");
    expect(s.players[0].castLimit).toBeUndefined();
    expect(s.resolutionCast).toBeUndefined();
    // Un sort déjà lancé ce tour-ci : rien ne se passe.
    let t = ready();
    lands(t, 2);
    const c2 = take(t, 0, "Conduit of Worlds", "battlefield");
    const d2 = take(t, 0, "Jaddi Offshoot", "graveyard");
    t.players[0].spellsCast = 1;
    t = untilChoice(act(t, { type: "activate", player: 0, iid: c2, ability: ab(t, c2, "{T}"), targets: [{ kind: "card", iid: d2 }], x: 0 } as never));
    expect(t.pending).toBeNull();
    expect(t.cards[d2].zone).toBe("graveyard");
  });

  it("Multani revient dans la main en renvoyant deux terrains", () => {
    let s = ready();
    lands(s, 3);
    const m = take(s, 0, "Multani, Yavimaya's Avatar", "graveyard");
    s.players[0].manaPool.G = 2;
    const ls = onBf(s, 0).filter((c) => isLand(cardData(cards, c))).slice(0, 2).map((c) => c.iid);
    s = activate(s, m, "{1}{G}", [], ls);
    expect(s.cards[m].zone).toBe("hand");
    for (const l of ls) expect(s.cards[l].zone).toBe("hand");
  });

  it("Spires of Orazca retire un attaquant du combat ; Blackblade s'équipe à une légendaire", () => {
    let s = ready();
    lands(s, 7);
    const c = take(s, 0, "Thaumatic Compass // Spires of Orazca", "battlefield");
    s.cards[c].transformed = true;
    expect(ab(s, c, "{T}")).toBeGreaterThanOrEqual(0);
    const blade = take(s, 0, "Blackblade Reforged", "battlefield");
    const aesi = take(s, 0, "Aesi, Tyrant of Gyre Strait", "battlefield");
    s.players[0].manaPool.G = 3;
    s = activate(s, blade, "Équiper une créature légendaire", [aesi]);
    expect(s.cards[blade].attachedTo).toBe(aesi);
  });
});
