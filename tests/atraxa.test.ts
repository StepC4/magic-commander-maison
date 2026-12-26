import { describe, expect, it } from "vitest";
import { ab, act, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";
import { addPoison, dealDamage, sacrifice } from "../src/engine/ops.ts";
import { hasKeyword, power } from "../src/engine/characteristics.ts";
import { proliferate } from "../src/engine/cards/lib/actions.ts";
import type { GameState } from "../src/engine/types.ts";

const { DECK, ready, take } = harness("atraxa.txt", "Atraxa, Praetors' Voice", ["Plains", "Island", "Swamp", "Forest"]);
const rich = (s: GameState) => {
  Object.assign(s.players[0].manaPool, { W: 9, U: 9, B: 9, G: 9, C: 9 });
  return s;
};
const cast = (s: GameState, name: string, targets: unknown[] = [], mode?: string) => {
  const iid = take(s, 0, name, "hand");
  return { iid, s: settle(act(rich(s), { type: "cast", player: 0, iid, targets: targets as never, mode })) };
};

describe("deck Atraxa", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Atraxa, Praetors' Voice"));

  it("Toxique N : autant de marqueurs poison que N", () => {
    const s = ready();
    const rex = take(s, 0, "Tyrranax Rex", "battlefield");
    s.combat = { attacks: [], blocks: [] } as never;
    dealDamage(s, cards, s.cards[rex], { kind: "player", player: 1 }, 8, true);
    expect(s.players[1].poison).toBe(4);
  });

  it("Prologue et Infectious Inquiry empoisonnent chaque adversaire", () => {
    let s = ready();
    s = cast(s, "Prologue to Phyresis").s;
    s = cast(s, "Infectious Inquiry").s;
    expect(s.players.map((p) => p.poison)).toEqual([0, 2, 2]);
  });

  it("Ajani payé en PV arrive avec deux loyautés de moins", () => {
    let s = ready();
    const life = s.players[0].life;
    const r = cast(s, "Ajani, Sleeper Agent", [], "compleat");
    expect(r.s.players[0].life).toBe(life - 2);
    expect(r.s.cards[r.iid].counters.loyalty).toBe(2);
  });

  it("Ajani −6 : un emblème qui empoisonne", () => {
    let s = ready();
    const a = take(s, 0, "Ajani, Sleeper Agent", "battlefield");
    s.cards[a].counters.loyalty = 7;
    s = settle(act(s, { type: "activate", player: 0, iid: a, ability: ab(s, a, "−6"), x: 0, targets: [] }));
    s = cast(s, "Ichor Rats").s;
    expect(s.players[1].poison + s.players[2].poison).toBe(4);
  });

  it("Tekuthal : proliférer deux fois, et Ezuri pioche à chaque fois", () => {
    let s = ready();
    take(s, 0, "Tekuthal, Inquiry Dominus", "battlefield");
    take(s, 0, "Ezuri, Stalker of Spheres", "battlefield");
    const hybrid = take(s, 0, "Voidwing Hybrid", "graveyard");
    addPoison(s, 1, 0, 1);
    const hand = s.players[0].hand.length;
    proliferate(s, 0);
    s = settle(s);
    expect(s.players[1].poison).toBe(3);
    expect(s.cards[hybrid].zone).toBe("hand");
    expect(s.players[0].hand.length).toBeGreaterThanOrEqual(hand + 3);
  });

  it("Tekuthal : trois marqueurs répartis donnent l'indestructible", () => {
    let s = ready();
    const t = take(s, 0, "Tekuthal, Inquiry Dominus", "battlefield");
    const mamba = take(s, 0, "Blight Mamba", "battlefield");
    const rats = take(s, 0, "Ichor Rats", "battlefield");
    s.cards[mamba].counters["+1/+1"] = 2;
    s.cards[rats].counters["+1/+1"] = 1;
    s = settle(act(rich(s), { type: "activate", player: 0, iid: t, ability: ab(s, t, "{1}{U/P}"), x: 0, targets: [], costChoices: [mamba, rats] }));
    expect(hasKeyword(cards, s, s.cards[t], "Indestructible")).toBe(true);
    expect((s.cards[mamba].counters["+1/+1"] ?? 0) + (s.cards[rats].counters["+1/+1"] ?? 0)).toBe(0);
  });

  it("Grafted Exoskeleton détaché : le permanent est sacrifié", () => {
    let s = ready();
    const g = take(s, 0, "Grafted Exoskeleton", "battlefield");
    const a = take(s, 0, "Ichor Rats", "battlefield");
    const b = take(s, 0, "Blight Mamba", "battlefield");
    s = settle(act(rich(s), { type: "activate", player: 0, iid: g, ability: ab(s, g, "Équiper"), x: 0, targets: [{ kind: "card", iid: a }] }));
    expect(power(cards, s, s.cards[a])).toBe(4);
    expect(hasKeyword(cards, s, s.cards[a], "Infect")).toBe(true);
    s = settle(act(rich(s), { type: "activate", player: 0, iid: g, ability: ab(s, g, "Équiper"), x: 0, targets: [{ kind: "card", iid: b }] }));
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[b].zone).toBe("battlefield");
  });

  it("Phyrexian Censor : un seul sort non-Phyrexian par tour", () => {
    let s = ready();
    take(s, 0, "Phyrexian Censor", "battlefield");
    s = cast(s, "Infectious Inquiry").s;
    const p = take(s, 0, "Prologue to Phyresis", "hand");
    expect(() => act(rich(s), { type: "cast", player: 0, iid: p, targets: [] })).toThrow();
    const rats = take(s, 0, "Ichor Rats", "hand");
    s = settle(act(rich(s), { type: "cast", player: 0, iid: rats, targets: [] }));
    expect(s.cards[rats].zone).toBe("battlefield");
  });

  it("Atraxa, Grand Unifier : une carte par type parmi les dix révélées", () => {
    let s = ready();
    const hand = take(s, 0, "Atraxa, Grand Unifier", "hand");
    s = untilChoice(act(rich(s), { type: "cast", player: 0, iid: hand, targets: [] }));
    let guard = 12;
    let taken = 0;
    while (s.pending?.kind === "choosePermanents" && guard-- > 0) {
      s = answer(s, { iids: [s.pending.options[0]] });
      taken++;
    }
    expect(taken).toBeGreaterThan(0);
    expect(s.players[0].hand.length).toBe(taken);
  });

  it("Mite, Swarmlord, Vishgraz et Skrelv's Hive", () => {
    let s = ready();
    const v = cast(s, "Vishgraz, the Doomhive");
    s = v.s;
    expect(named(s, 0, "Phyrexian Mite")).toHaveLength(3);
    addPoison(s, 1, 0, 3);
    expect(power(cards, s, s.cards[v.iid])).toBe(6);
    take(s, 0, "Skrelv's Hive", "battlefield");
    expect(hasKeyword(cards, s, named(s, 0, "Phyrexian Mite")[0], "Lifelink")).toBe(true);
  });

  it("Vraska's Fall et Phyresis Outbreak", () => {
    let s = ready();
    const d = take(s, 1, "Llanowar Elves", "battlefield");
    s = cast(s, "Vraska's Fall").s;
    expect(s.cards[d].zone).toBe("graveyard");
    const w = take(s, 1, "Wurmcoil Engine", "battlefield");
    s = cast(s, "Phyresis Outbreak").s;
    expect(power(cards, s, s.cards[w])).toBe(4);
  });

  it("Blightbelly Rat meurt : proliférer ; Staff of Compleation détruit puis se dégage", () => {
    let s = ready();
    const rat = take(s, 0, "Blightbelly Rat", "battlefield");
    addPoison(s, 1, 0, 1);
    sacrifice(s, rat);
    s = settle(s);
    expect(s.players[1].poison).toBe(2);
    const staff = take(s, 0, "Staff of Compleation", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: staff, ability: ab(s, staff, "{T}, 3 PV"), x: 0, targets: [] }));
    expect(s.players[1].poison).toBe(3);
    s = settle(act(rich(s), { type: "activate", player: 0, iid: staff, ability: ab(s, staff, "{5}"), x: 0, targets: [] }));
    expect(s.cards[staff].tapped).toBe(false);
  });
});

describe("mana payé en points de vie", () => {
  it("Myr Convert et Staff of Compleation produisent du mana contre 2 PV", () => {
    let s = ready();
    const life = s.players[0].life;
    for (const name of ["Myr Convert", "Staff of Compleation"]) {
      const iid = take(s, 0, name, "battlefield");
      s = act(s, { type: "tapForMana", player: 0, iid, color: "B" });
    }
    expect(s.players[0].manaPool.B).toBe(2);
    expect(s.players[0].life).toBe(life - 4);
  });
});
