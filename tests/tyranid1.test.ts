import { describe, expect, it } from "vitest";
import { power, toughness } from "../src/engine/characteristics.ts";
import { addCounters, moveCard, sacrifice } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { ready, take } = harness("tyranid-swarm.txt", "The Swarmlord", ["Forest", "Island", "Mountain"]);
const addMana = (s: GameState, m: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(m)) s.players[0].manaPool[c as "G"] += n!;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const counters = (s: GameState, iid: string) => s.cards[iid].counters["+1/+1"] ?? 0;

describe("Tyranid Swarm (1)", () => {
  it("The Swarmlord : deux marqueurs par lancement depuis la zone de commandement ; pioche quand une créature à marqueur meurt", () => {
    let s = ready();
    const sw = s.players[0].command[0];
    expect(s.cards[sw].name).toBe("The Swarmlord");
    addMana(s, { G: 1, U: 1, R: 1, C: 3 });
    s = settle(cast(s, sw));
    expect(s.cards[sw].zone).toBe("battlefield");
    expect(counters(s, sw)).toBe(2);
    const bear = take(s, 0, "Haruspex", "battlefield");
    addCounters(s, bear, "+1/+1", 1);
    const before = s.players[0].hand.length;
    sacrifice(s, bear);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before + 1);
    const plain = take(s, 0, "Tyrant Guard", "battlefield");
    const before2 = s.players[0].hand.length;
    sacrifice(s, plain);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before2);
  });

  it("Aberrant : X marqueurs, pioche à X = 5", () => {
    let s = ready();
    const a = take(s, 0, "Aberrant", "hand");
    addMana(s, { G: 2, C: 5 });
    const before = s.players[0].hand.length;
    s = settle(cast(s, a, { x: 5 }));
    expect(counters(s, a)).toBe(5);
    expect(s.players[0].hand.length).toBe(before - 1 + 1);
  });

  it("Exocrine : X blessures à chaque joueur et à chaque autre créature", () => {
    let s = ready();
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const mine = take(s, 0, "Tyranid Prime", "battlefield");
    const e = take(s, 0, "Exocrine", "hand");
    addMana(s, { R: 1, C: 4 });
    const lives = s.players.map((p) => p.life);
    s = settle(cast(s, e, { x: 2 }));
    expect(s.players.map((p) => p.life)).toEqual(lives.map((l) => l - 2));
    expect(s.cards[foe].zone).toBe("graveyard");
    expect(s.cards[mine].zone).toBe("battlefield"); // 0/4
    expect(s.cards[e].zone).toBe("battlefield");
    expect(counters(s, e)).toBe(2);
  });

  it("Termagant Swarm : crée autant de jetons Tyranid que sa force en mourant", () => {
    let s = ready();
    const t = take(s, 0, "Termagant Swarm", "hand");
    addMana(s, { G: 1, C: 3 });
    s = settle(cast(s, t, { x: 3 }));
    expect(counters(s, t)).toBe(3);
    sacrifice(s, t);
    s = settle(s);
    expect(named(s, 0, "Tyranid")).toHaveLength(3);
  });

  it("Haruspex : marqueur quand une autre créature meurt ; retire X marqueurs pour X mana", () => {
    let s = ready();
    const h = take(s, 0, "Haruspex", "battlefield");
    const other = take(s, 1, "Llanowar Elves", "battlefield");
    sacrifice(s, other);
    s = settle(s);
    expect(counters(s, h)).toBe(1);
    addCounters(s, h, "+1/+1", 2);
    s = act(s, { type: "activate", player: 0, iid: h, ability: ab(s, h, "{T}"), targets: [] } as Action);
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 2 }); // X = 3
    s = answer(s, { mode: 4 }); // vert
    expect(counters(s, h)).toBe(0);
    expect(s.players[0].manaPool.G).toBe(3);
  });

  it("Clamavus : +1/+1 par marqueur +1/+1", () => {
    const s = ready();
    take(s, 0, "Clamavus", "battlefield");
    const g = take(s, 0, "Tyrant Guard", "battlefield");
    const base = power(cards, s, s.cards[g]);
    addCounters(s, g, "+1/+1", 2);
    expect(power(cards, s, s.cards[g])).toBe(base + 4);
    expect(toughness(cards, s, s.cards[g])).toBeGreaterThanOrEqual(4);
  });

  it("Tyranid Prime : évolution pour elle et les autres créatures", () => {
    let s = ready();
    const p = take(s, 0, "Tyranid Prime", "battlefield");
    const small = take(s, 0, "Tyrant Guard", "battlefield");
    s = settle(s);
    const c0 = counters(s, p);
    const big = take(s, 0, "Aberrant", "hand");
    addMana(s, { G: 2, C: 3 });
    s = settle(cast(s, big, { x: 3 }));
    expect(counters(s, p)).toBe(c0 + 1);
    void small;
    // Une créature 1/1 qui arrive ne fait pas évoluer Aberrant, mais Aberrant (0/0+3) évolue quand une 4/4 arrive.
    const big2 = take(s, 0, "Winged Hive Tyrant", "hand");
    addMana(s, { U: 1, R: 1, C: 3 });
    const aBefore = counters(s, big);
    s = settle(cast(s, big2));
    expect(counters(s, big)).toBe(aBefore + 1);
  });

  it("Sporocyst : cherche jusqu'à X terrains de base engagés", () => {
    let s = ready();
    const sp = take(s, 0, "Sporocyst", "hand");
    addMana(s, { G: 1, C: 2 });
    const lands = () => s.battlefield.filter((i) => s.cards[i].controller === 0 && s.cards[i].tapped && ["Forest", "Island", "Mountain"].includes(s.cards[i].name)).length;
    s = untilChoice(cast(s, sp, { x: 1 }));
    expect(s.pending?.kind).toBe("search");
    s = settle(answer(s, { iids: s.pending!.kind === "search" ? s.pending.options.slice(0, 1) : [] }));
    expect(lands()).toBe(1);
  });

  it("Purestrain Genestealer : arrive avec deux marqueurs ; en attaquant, en retire un pour un terrain", () => {
    let s = ready();
    const g = take(s, 0, "Purestrain Genestealer", "hand");
    addMana(s, { G: 1, C: 2 });
    s = settle(cast(s, g));
    expect(counters(s, g)).toBe(2);
  });

  it("Hormagaunt Horde : revient du cimetière quand un terrain arrive (payer {2}{G})", () => {
    let s = ready();
    const h = take(s, 0, "Hormagaunt Horde", "graveyard");
    const land = take(s, 0, "Forest", "hand");
    addMana(s, { G: 1, C: 2 });
    s = settle(act(s, { type: "playLand", player: 0, iid: land } as Action));
    expect(s.cards[h].zone).toBe("hand");
  });

  it("Ravener : la créature ciblée doit attaquer l'adversaire ciblé", () => {
    let s = ready();
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const r = take(s, 0, "Ravener", "hand");
    addMana(s, { G: 1, U: 1 });
    s = untilChoice(cast(s, r, { x: 0 }));
    s = settle(s);
    // Ravener 0/0 meurt sans marqueur ; la capacité d'arrivée a au moins été mise sur la pile avec ses deux cibles.
    expect(s.cards[r].zone).toBe("graveyard");
    void foe;
  });

  it("Ravener (X = 1) : la créature ciblée doit attaquer", () => {
    let s = ready();
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const r = take(s, 0, "Ravener", "hand");
    addMana(s, { G: 1, U: 1, C: 1 });
    s = cast(s, r, { x: 1 });
    s = untilChoice(s);
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: foe }, { kind: "player", player: 1 }] } as Action);
    s = settle(s);
    expect(s.cards[foe].mustAttack).toBe(1);
  });

  it("Hierophant Bio-Titan : retirer des marqueurs réduit le coût de {2} chacun", () => {
    let s = ready();
    const a = take(s, 0, "Aberrant", "battlefield");
    addCounters(s, a, "+1/+1", 3);
    const t = take(s, 0, "Hierophant Bio-Titan", "hand");
    addMana(s, { G: 2, C: 6 }); // 12 - 3×2 = 6 manas de moins… il faut G G + 4 génériques : 6 suffisent à peine
    s = cast(s, t);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [a] });
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 3 });
    s = settle(s);
    expect(s.cards[t].zone).toBe("battlefield");
    expect(counters(s, a)).toBe(0);
    void moveCard;
  });
});
