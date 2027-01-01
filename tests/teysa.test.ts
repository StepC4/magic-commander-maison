import { describe, expect, it } from "vitest";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import "../src/engine/cards/teysa.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { moveCard, sacrifice } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle } from "./setup/deck-harness.ts";

const COMMANDER = "Teysa Karlov";
const { DECK, ready, take } = harness("teysa-karlov.txt", COMMANDER, ["Swamp", "Plains"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const pay = (s: GameState) => {
  for (const c of onBf(s, 0).filter((c) => (c.name === "Swamp" || c.name === "Plains") && !c.tapped)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: c.name === "Swamp" ? "B" : "W" });
  return s;
};
const lands = (s: GameState, n: number, name = "Swamp") => {
  for (let i = 0; i < n; i++) take(s, 0, name, "battlefield");
};
const untilPending = (s: GameState) => {
  let guard = 40;
  while ((!s.pending || s.pending.kind === "triggerTargets") && guard-- > 0) {
    processEvents(cards, s);
    flushTriggers(cards, s);
    if (s.pending?.kind === "triggerTargets") {
      s = act(s, { type: "choose", player: s.pending.player, targets: [{ kind: "player", player: 1 }] });
      guard = 40;
    } else if (!s.pending && s.stack.length) s = act(s, { type: "pass", player: s.priority });
    else if (!s.pending) break;
  }
  return s;
};
const kill = (s: GameState, iid: string) => {
  sacrifice(s, iid);
  return settle(s);
};

describe("deck Teysa Karlov", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Teysa Karlov : les déclenchements de mort se produisent deux fois ; jetons avec vigilance et lien de vie", () => {
    let s = ready();
    const elas = take(s, 0, "Elas il-Kor, Sadistic Pilgrim", "battlefield");
    const bear = take(s, 0, "Gravecrawler", "battlefield");
    const life = s.players[1].life;
    s = kill(s, bear);
    expect(s.players[1].life).toBe(life - 1);
    take(s, 0, "Teysa Karlov", "battlefield");
    const grim = take(s, 0, "Hallowed Spiritkeeper", "battlefield");
    s = kill(s, grim);
    expect(s.players[1].life).toBe(life - 3);
    const spirit = named(s, 0, "Spirit");
    expect(spirit.length).toBeGreaterThan(0);
    expect(hasKeyword(cards, s, spirit[0], "Lifelink") && hasKeyword(cards, s, spirit[0], "Vigilance")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[elas], "Lifelink")).toBe(false);
  });

  it("Grave Pact : chaque autre joueur sacrifie une créature ; Dictate of Erebos : les adversaires", () => {
    let s = ready();
    take(s, 0, "Grave Pact", "battlefield");
    const mine = take(s, 0, "Gravecrawler", "battlefield");
    const e1 = take(s, 1, "Llanowar Elves", "battlefield");
    const e2 = take(s, 2, "Goldspan Dragon", "battlefield");
    s = kill(s, mine);
    expect(s.cards[e1].zone).toBe("graveyard");
    expect(s.cards[e2].zone).toBe("graveyard");
  });

  it("Elenda grossit quand une créature meurt et laisse X Vampires en mourant", () => {
    let s = ready();
    const elenda = take(s, 0, "Elenda, the Dusk Rose", "battlefield");
    const a = take(s, 0, "Gravecrawler", "battlefield");
    const b = take(s, 1, "Llanowar Elves", "battlefield");
    s = kill(s, a);
    s = kill(s, b);
    expect(pt(s, elenda)).toEqual([3, 3]);
    s = kill(s, elenda);
    const vamps = named(s, 0, "Vampire");
    expect(vamps).toHaveLength(3);
    expect(hasKeyword(cards, s, vamps[0], "Lifelink")).toBe(true);
  });

  it("Athreos : pas une créature sous sept de dévotion ; retour en main si l'adversaire ne paie pas, sinon il perd 3 PV", () => {
    let s = ready();
    const ath = take(s, 0, "Athreos, God of Passage", "battlefield");
    expect(hasKeyword(cards, s, s.cards[ath], "Indestructible")).toBe(true);
    const mine = take(s, 0, "Gravecrawler", "battlefield");
    sacrifice(s, mine);
    s = untilPending(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = answer(s, { yes: false });
    s = settle(s);
    expect(s.cards[mine].zone).toBe("hand");
    const two = take(s, 0, "Cruel Celebrant", "battlefield");
    const life = s.players[1].life;
    sacrifice(s, two);
    s = untilPending(s);
    s = answer(s, { yes: true });
    s = settle(s);
    expect(s.cards[two].zone).toBe("graveyard");
    expect(s.players[1].life).toBeLessThan(life - 2);
  });

  it("Black Market : un marqueur par créature morte, du mana noir à la première phase principale", () => {
    let s = ready();
    const bm = take(s, 0, "Black Market", "battlefield");
    s = kill(s, take(s, 0, "Gravecrawler", "battlefield"));
    s = kill(s, take(s, 1, "Llanowar Elves", "battlefield"));
    expect(s.cards[bm].counters.charge).toBe(2);
  });

  it("Tragic Slip : -1/-1, puis -13/-13 avec morbide", () => {
    let s = ready();
    lands(s, 2);
    const big = take(s, 1, "Goldspan Dragon", "battlefield");
    const slip = take(s, 0, "Tragic Slip", "hand");
    s = pay(s);
    s = settle(act(s, { type: "cast", player: 0, iid: slip, x: 0, targets: [{ kind: "card", iid: big }] }));
    expect(s.cards[big].zone).toBe("battlefield");
    expect(s.cards[big].boost).toEqual([-1, -1]);
    // Morbide : une créature est morte ce tour-ci.
    s = kill(s, take(s, 0, "Gravecrawler", "battlefield"));
    lands(s, 1);
    const slip2 = take(s, 0, "Tragic Slip", "hand");
    s = pay(s);
    s = settle(act(s, { type: "cast", player: 0, iid: slip2, x: 0, targets: [{ kind: "card", iid: big }] }));
    expect(s.cards[big].zone).toBe("graveyard");
  });

  it("Village Rites : sacrifier une créature pour piocher deux cartes", () => {
    let s = ready();
    lands(s, 1);
    const c = take(s, 0, "Gravecrawler", "battlefield");
    const rites = take(s, 0, "Village Rites", "hand");
    s = pay(s);
    const hand = s.players[0].hand.length;
    s = settle(act(s, { type: "cast", player: 0, iid: rites, x: 0, targets: [], costChoices: [c] }));
    expect(s.cards[c].zone).toBe("graveyard");
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
  });

  it("The Meathook Massacre : -X/-X à l'arrivée, drain à chaque mort", () => {
    let s = ready();
    lands(s, 5);
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const mine = take(s, 0, "Elas il-Kor, Sadistic Pilgrim", "battlefield");
    const massacre = take(s, 0, "The Meathook Massacre", "hand");
    s = pay(s);
    s = settle(act(s, { type: "cast", player: 0, iid: massacre, x: 3, targets: [] }));
    expect(s.cards[foe].zone).toBe("graveyard");
    expect(s.cards[mine].zone).toBe("graveyard");
    expect(s.players[1].life).toBeLessThan(40);
  });

  it("Spawning Pit : sacrifier une créature deux fois, puis un Rejeton 2/2", () => {
    let s = ready();
    lands(s, 1);
    const pit = take(s, 0, "Spawning Pit", "battlefield");
    const a = take(s, 0, "Gravecrawler", "battlefield");
    const b = take(s, 0, "Cruel Celebrant", "battlefield");
    for (const c of [a, b]) s = settle(act(s, { type: "activate", player: 0, iid: pit, ability: ab(s, pit, "Sacrifier une créature"), targets: [], costChoices: [c] }));
    expect(s.cards[pit].counters.charge).toBe(2);
    s = pay(s);
    s = settle(act(s, { type: "activate", player: 0, iid: pit, ability: ab(s, pit, "{1}, retirer"), targets: [] }));
    expect(s.cards[pit].counters.charge ?? 0).toBe(0);
    expect(named(s, 0, "Spawn")).toHaveLength(1);
  });

  it("Gravecrawler se lance depuis le cimetière seulement avec un Zombie", () => {
    let s = ready();
    lands(s, 1);
    const g = take(s, 0, "Gravecrawler", "graveyard");
    s = pay(s);
    expect(() => act(s, { type: "cast", player: 0, iid: g, x: 0, targets: [] })).toThrow();
    take(s, 0, "Syr Konrad, the Grim", "battlefield"); // pas un Zombie
    expect(() => act(s, { type: "cast", player: 0, iid: g, x: 0, targets: [] })).toThrow();
    const z = take(s, 0, "Hallowed Spiritkeeper", "battlefield");
    s.cards[z].extraTypes = ["Zombie"];
    s = settle(act(s, { type: "cast", player: 0, iid: g, x: 0, targets: [] }));
    expect(s.cards[g].zone).toBe("battlefield");
  });

  it("Westvale Abbey : cinq créatures sacrifiées la transforment en Ormendahl", () => {
    let s = ready();
    lands(s, 5);
    const abbey = take(s, 0, "Westvale Abbey // Ormendahl, Profane Prince", "battlefield");
    const crew = ["Gravecrawler", "Cruel Celebrant", "Elas il-Kor, Sadistic Pilgrim", "Ophiomancer", "Sifter of Skulls"].map((n) => take(s, 0, n, "battlefield"));
    s = pay(s);
    s = settle(act(s, { type: "activate", player: 0, iid: abbey, ability: ab(s, abbey, "{5}, {T}, sacrifier"), targets: [], costChoices: crew }));
    expect(s.cards[abbey].transformed).toBe(true);
    expect(s.cards[abbey].tapped).toBe(false);
    expect(pt(s, abbey)).toEqual([9, 7]);
    moveCard(s, abbey, "graveyard");
  });

  it("Dread Return : flashback en sacrifiant trois créatures", () => {
    let s = ready();
    const target = take(s, 0, "Elenda, the Dusk Rose", "graveyard");
    const dr = take(s, 0, "Dread Return", "graveyard");
    const three = ["Gravecrawler", "Cruel Celebrant", "Ophiomancer"].map((n) => take(s, 0, n, "battlefield"));
    s = settle(act(s, { type: "cast", player: 0, iid: dr, x: 0, mode: "flashback", targets: [{ kind: "card", iid: target }], costChoices: three }));
    expect(s.cards[target].zone).toBe("battlefield");
    expect(three.every((i) => s.cards[i].zone === "graveyard")).toBe(true);
    expect(s.cards[dr].zone).toBe("exile");
  });

  it("Rite of Oblivion : sacrifie un permanent, exile la cible ; flashback", () => {
    let s = ready();
    lands(s, 2);
    lands(s, 1, "Plains");
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const fodder = take(s, 0, "Gravecrawler", "battlefield");
    const rite = take(s, 0, "Rite of Oblivion", "hand");
    s = pay(s);
    s = settle(act(s, { type: "cast", player: 0, iid: rite, x: 0, targets: [{ kind: "card", iid: foe }], costChoices: [fodder] }));
    expect(s.cards[foe].zone).toBe("exile");
    expect(s.cards[rite].zone).toBe("graveyard");
    const foe2 = take(s, 1, "Wurmcoil Engine", "battlefield");
    const fodder2 = take(s, 0, "Cruel Celebrant", "battlefield");
    lands(s, 3);
    lands(s, 1, "Plains");
    s = pay(s);
    s = settle(act(s, { type: "cast", player: 0, iid: rite, x: 0, mode: "flashback", targets: [{ kind: "card", iid: foe2 }], costChoices: [fodder2] }));
    expect(s.cards[foe2].zone).toBe("exile");
    expect(s.cards[rite].zone).toBe("exile");
  });

  it("Syr Konrad : blessures quand une créature meurt", () => {
    let s = ready();
    take(s, 0, "Syr Konrad, the Grim", "battlefield");
    const life = s.players[1].life;
    s = kill(s, take(s, 0, "Gravecrawler", "battlefield"));
    expect(s.players[1].life).toBe(life - 1);
  });
});
