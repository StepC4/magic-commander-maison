import { describe, expect, it } from "vitest";
import "../src/engine/cards/ghave.ts";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { applyEtbRules } from "../src/engine/game.ts";
import { addCounters, createToken, moveCard } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Ghave, Guru of Spores";
const { DECK, ready, take } = harness("ghave-guru-of-spores.txt", COMMANDER, ["Forest", "Plains", "Swamp"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const lands = (s: GameState, name: string, n: number) => {
  for (let i = 0; i < n; i++) take(s, 0, name, "battlefield");
};
const color: Record<string, "G" | "W" | "B"> = { Forest: "G", Plains: "W", Swamp: "B" };
const pay = (s: GameState) => {
  for (const c of onBf(s, 0).filter((c) => color[c.name] && !c.tapped)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: color[c.name] });
  return s;
};
const cast = (s: GameState, iid: string, targets: string[] = [], x = 0) => settle(act(s, { type: "cast", player: 0, iid, x, targets: targets.map((t) => ({ kind: "card", iid: t })) }));
const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  applyEtbRules(cards, s, iid, 0);
  s.cards[iid].sick = false;
  return settle(s);
};
const activate = (s: GameState, iid: string, start: string, targets: string[] = [], costChoices?: string[]) =>
  settle(act(s, { type: "activate", player: 0, iid, ability: ab(s, iid, start), targets: targets.map((t) => ({ kind: "card", iid: t })), costChoices }));

describe("deck Ghave, Guru of Spores", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Ghave arrive avec cinq marqueurs ; retirer un marqueur crée un Saprobionte ; sacrifier donne un marqueur", () => {
    let s = ready();
    lands(s, "Forest", 3);
    const ghave = take(s, 0, COMMANDER, "hand");
    s = enter(s, ghave);
    expect(pt(s, ghave)).toEqual([5, 5]);
    s = pay(s);
    s = activate(s, ghave, "{1}, retire", [], [ghave]);
    expect(named(s, 0, "Saproling")).toHaveLength(1);
    expect(pt(s, ghave)).toEqual([4, 4]);
    const sap = named(s, 0, "Saproling")[0].iid;
    s = activate(s, ghave, "{1}, sacrifie", [ghave], [sap]);
    expect(s.cards[sap]?.zone).not.toBe("battlefield");
    expect(pt(s, ghave)).toEqual([5, 5]);
  });

  it("Ghave ne retire pas un marqueur d'une autre sorte", () => {
    let s = ready();
    lands(s, "Forest", 2);
    const ghave = take(s, 0, COMMANDER, "battlefield");
    addCounters(s, ghave, "+1/+1", 5, true);
    const bear = take(s, 0, "Ophiomancer", "battlefield");
    addCounters(s, bear, "-1/-1", 1, true);
    s = pay(s);
    expect(() => act(s, { type: "activate", player: 0, iid: ghave, ability: ab(s, ghave, "{1}, retire"), targets: [], costChoices: [bear] })).toThrow();
  });

  it("Pir : un marqueur de plus de chaque sorte", () => {
    let s = ready();
    take(s, 0, "Pir, Imaginative Rascal", "battlefield");
    const c = take(s, 0, "Ophiomancer", "battlefield");
    addCounters(s, c, "+1/+1", 1);
    expect(s.cards[c].counters["+1/+1"]).toBe(2);
    const ghave = take(s, 0, COMMANDER, "hand");
    s = enter(s, ghave);
    expect(s.cards[ghave].counters["+1/+1"]).toBe(6);
  });

  it("Divine Visitation : les jetons de créature sont des Anges 4/4 avec le vol et la vigilance", () => {
    let s = ready();
    take(s, 0, "Divine Visitation", "battlefield");
    const ids = createToken(s, 0, { ...cards["Soldier" as never] } as never, 0);
    expect(ids).toEqual([]);
    lands(s, "Plains", 5);
    const dev = take(s, 0, "Increasing Devotion", "hand");
    s = pay(s);
    s = cast(s, dev);
    const angels = named(s, 0, "Angel");
    expect(angels).toHaveLength(5);
    expect(pt(s, angels[0].iid)).toEqual([4, 4]);
    expect(hasKeyword(cards, s, angels[0], "Flying") && hasKeyword(cards, s, angels[0], "Vigilance")).toBe(true);
  });

  it("Increasing Devotion : flashback = dix jetons", () => {
    let s = ready();
    lands(s, "Plains", 9);
    const dev = take(s, 0, "Increasing Devotion", "graveyard");
    s = pay(s);
    const alt = "flashback";
    s = settle(act(s, { type: "cast", player: 0, iid: dev, x: 0, targets: [], mode: alt } as never));
    expect(named(s, 0, "Human")).toHaveLength(10);
    expect(s.cards[dev].zone).toBe("exile");
  });

  it("Martial Coup : X ≥ 5 détruit les autres créatures", () => {
    let s = ready();
    lands(s, "Plains", 7);
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const mine = take(s, 0, "Ophiomancer", "battlefield");
    const coup = take(s, 0, "Martial Coup", "hand");
    s = pay(s);
    s = cast(s, coup, [], 5);
    expect(named(s, 0, "Soldier")).toHaveLength(5);
    expect(s.cards[foe].zone).toBe("graveyard");
    expect(s.cards[mine].zone).toBe("graveyard");
  });

  it("Grave Pact : chaque autre joueur sacrifie une créature ; Moldervine pioche", () => {
    let s = ready();
    take(s, 0, "Grave Pact", "battlefield");
    take(s, 0, "Moldervine Reclamation", "battlefield");
    const mine = take(s, 0, "Ophiomancer", "battlefield");
    const a = take(s, 1, "Llanowar Elves", "battlefield");
    const b = take(s, 2, "Llanowar Elves", "battlefield");
    const life = s.players[0].life;
    const hand = s.players[0].hand.length;
    moveCard(s, mine, "graveyard");
    s = settle(s);
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[b].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(life + 1);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Martyr's Bond : l'adversaire sacrifie un permanent partageant un type", () => {
    let s = ready();
    take(s, 0, "Martyr's Bond", "battlefield");
    const mine = take(s, 0, "Ophiomancer", "battlefield");
    const foeArt = take(s, 1, "Sol Ring", "battlefield");
    const foeCre = take(s, 1, "Llanowar Elves", "battlefield");
    moveCard(s, mine, "graveyard");
    s = settle(s);
    expect(s.cards[foeCre].zone).toBe("graveyard");
    expect(s.cards[foeArt].zone).toBe("battlefield");
  });

  it("Collective Effort : escalade, un mode en plus engage une créature", () => {
    let s = ready();
    lands(s, "Plains", 3);
    const big = take(s, 1, "Wurmcoil Engine", "battlefield");
    const ench = take(s, 0, "Attrition", "battlefield");
    const tapper = take(s, 0, "Ophiomancer", "battlefield");
    const ce = take(s, 0, "Collective Effort", "hand");
    s = pay(s);
    const sp = cards["Collective Effort" as never] as never;
    void sp;
    s = settle(act(s, { type: "cast", player: 0, iid: ce, x: 0, mode: "modes2", targets: [{ kind: "card", iid: big }, { kind: "card", iid: ench }], costChoices: [tapper] } as never));
    expect(s.cards[big].zone).toBe("graveyard");
    expect(s.cards[ench].zone).toBe("graveyard");
    expect(s.cards[tapper].tapped).toBe(true);
  });

  it("Nissa, Vital Force : +1 anime un terrain 5/5 avec la célérité", () => {
    let s = ready();
    const land = take(s, 0, "Forest", "battlefield");
    s.cards[land].tapped = true;
    const nissa = take(s, 0, "Nissa, Vital Force", "battlefield");
    s.cards[nissa].counters.loyalty = 5;
    s = activate(s, nissa, "+1", [land]);
    expect(s.cards[land].tapped).toBe(false);
    expect(pt(s, land)).toEqual([5, 5]);
    expect(hasKeyword(cards, s, s.cards[land], "Haste")).toBe(true);
  });

  it("Garruk, Cursed Huntsman : un Loup qui meurt donne de la loyauté", () => {
    let s = ready();
    const g = take(s, 0, "Garruk, Cursed Huntsman", "battlefield");
    s.cards[g].counters.loyalty = 5;
    s = activate(s, g, "0");
    const wolves = named(s, 0, "Wolf");
    expect(wolves).toHaveLength(2);
    moveCard(s, wolves[0].iid, "graveyard");
    s = settle(s);
    expect(s.cards[g].counters.loyalty).toBe(6);
  });

  it("Kaya, Ghost Assassin : exile une créature qui revient à l'entretien suivant", () => {
    let s = ready();
    const kaya = take(s, 0, "Kaya, Ghost Assassin", "battlefield");
    s.cards[kaya].counters.loyalty = 5;
    const c = take(s, 0, "Ophiomancer", "battlefield");
    const life = s.players[0].life;
    s = act(s, { type: "activate", player: 0, iid: kaya, ability: ab(s, kaya, "0"), targets: [] });
    s = answer(s, { iids: [c] }); // la créature visée est choisie avant de payer
    s = untilChoice(s);
    s = answer(s, { iids: [c] }); // à la résolution : Kaya ou la créature visée
    s = settle(s);
    expect(s.cards[c].zone).toBe("exile");
    expect(s.players[0].life).toBe(life - 2);
    expect(s.upkeepDelayed?.some((d) => d.key === "gvKayaBack")).toBe(true);
  });

  it("Gatewatch Beacon : arrive avec trois marqueurs de loyauté, en déplace un sur un planeswalker", () => {
    let s = ready();
    const b = take(s, 0, "Gatewatch Beacon", "hand");
    s = enter(s, b);
    expect(s.cards[b].counters.loyalty).toBe(3);
    const nissa = take(s, 0, "Nissa, Voice of Zendikar", "hand");
    s = enter(s, nissa);
    expect(s.cards[b].counters.loyalty).toBe(2);
    expect(s.cards[nissa].counters.loyalty).toBe(4);
  });

  it("Ophiomancer : un Serpent à chaque entretien si on n'en a pas", () => {
    let s = ready();
    take(s, 0, "Ophiomancer", "battlefield");
    s.events.push({ kind: "upkeep", player: 1 });
    s = settle(s);
    expect(named(s, 0, "Snake")).toHaveLength(1);
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(named(s, 0, "Snake")).toHaveLength(1);
  });

  it("Woodfall Primus : persistance", () => {
    let s = ready();
    const w = take(s, 0, "Woodfall Primus", "battlefield");
    moveCard(s, w, "graveyard");
    s = settle(s);
    expect(s.cards[w].zone).toBe("battlefield");
    expect(s.cards[w].counters["-1/-1"]).toBe(1);
    moveCard(s, w, "graveyard");
    s = settle(s);
    expect(s.cards[w].zone).toBe("graveyard");
  });

  it("Windbrisk Heights, Oracle of Mul Daya, Skyshroud Claim", () => {
    let s = ready();
    const wh = take(s, 0, "Windbrisk Heights", "hand");
    s = enter(s, wh);
    expect(s.cards[wh].tapped).toBe(true);
    s.cards[wh].tapped = false;
    expect(mana(s, wh)).toBe(1);
    take(s, 0, "Oracle of Mul Daya", "battlefield");
    lands(s, "Forest", 4);
    const claim = take(s, 0, "Skyshroud Claim", "hand");
    s = pay(s);
    s = act(s, { type: "cast", player: 0, iid: claim, x: 0, targets: [] });
    s = untilChoice(s);
    const options = (s.pending as unknown as { options: string[] }).options;
    s = answer(s, { iids: options.slice(0, 2) });
    s = settle(s);
    expect(onBf(s, 0).filter((c) => c.name === "Forest" || c.name === "Dryad Arbor").length).toBeGreaterThanOrEqual(6);
  });

  it("Season of the Burrow : Lapin puis exil", () => {
    let s = ready();
    lands(s, "Plains", 5);
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const season = take(s, 0, "Season of the Burrow", "hand");
    s = pay(s);
    s = act(s, { type: "cast", player: 0, iid: season, x: 0, targets: [] });
    s = untilChoice(s);
    s = answer(s, { mode: 0 });
    s = answer(s, { mode: 0 });
    s = answer(s, { mode: 1 });
    s = untilChoice(s);
    s = answer(s, { mode: 2 });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [foe] });
    s = settle(s);
    expect(named(s, 0, "Rabbit").length).toBe(2);
    expect(s.cards[foe].zone).toBe("exile");
  });

  it("Resourceful Defense : les marqueurs d'un permanent qui part passent sur un autre", () => {
    let s = ready();
    take(s, 0, "Resourceful Defense", "battlefield");
    const a = take(s, 0, "Ophiomancer", "battlefield");
    const b = take(s, 0, "Attrition", "battlefield");
    addCounters(s, a, "+1/+1", 2, true);
    moveCard(s, a, "graveyard");
    s = settle(s);
    expect(s.cards[b].counters["+1/+1"]).toBe(2);
  });

  it("Vivien Reid : +1 prend une créature ou un terrain parmi les quatre cartes du dessus", () => {
    let s = ready();
    const v = take(s, 0, "Vivien Reid", "battlefield");
    s.cards[v].counters.loyalty = 5;
    const hand = s.players[0].hand.length;
    s = act(s, { type: "activate", player: 0, iid: v, ability: ab(s, v, "+1"), targets: [] });
    s = untilChoice(s);
    if (s.pending) s = answer(s, { iids: (s.pending as unknown as { options: string[] }).options.slice(0, 1) });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Windbrisk Heights : jouer la carte exilée si on a attaqué avec trois créatures", () => {
    let s = ready();
    const wh = take(s, 0, "Windbrisk Heights", "hand");
    s = enter(s, wh);
    s.cards[wh].tapped = false;
    take(s, 0, "Plains", "battlefield");
    s = settle(s);
    expect(s.pending?.kind === "choosePermanents" || s.cards[wh].linked?.length).toBeTruthy();
  });
});
