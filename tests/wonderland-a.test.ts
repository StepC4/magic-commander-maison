import { describe, expect, it } from "vitest";
import { act, answer, cards, harness, missingCards, settle, untilChoice } from "./setup/deck-harness.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { GameState } from "../src/engine/types.ts";

const { ready, take } = harness("wonderland.txt", "Plargg and Nassari", ["Mountain"]);
const fire = (s: GameState, kind: "upkeep" | "mainPhase", player = 0) => {
  s.events.push({ kind, player } as never);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return untilChoice(s);
};
const rich = (s: GameState) => void Object.assign(s.players[0].manaPool, { R: 12, C: 12 });
const NAMES = ["Plargg and Nassari", "Triple Triad", "Wanda's Vision", "Creative Technique", "Improvisation Capstone"];

describe("Wonderland A", () => {
  it("cartes gérées", () => expect(missingCards(NAMES)).toEqual([]));

  it("Plargg : un adversaire écarte une carte, je lance gratuitement jusqu'à deux autres sorts", () => {
    let s = ready();
    take(s, 0, "Plargg and Nassari", "battlefield");
    take(s, 0, "Sol Ring", "library");
    take(s, 1, "Wurmcoil Engine", "library");
    take(s, 2, "Goldspan Dragon", "library");
    s = fire(s, "upkeep");
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 0 });
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.pending!.player).toBe(1);
    const ban = Object.values(s.cards).find((c) => c.name === "Goldspan Dragon" && c.owner === 2)!.iid;
    s = answer(s, { iids: [ban] });
    expect(s.pending!.player).toBe(0);
    const opts = (s.pending as { options: string[] }).options.map((i) => s.cards[i].name).sort();
    expect(opts).toEqual(["Sol Ring", "Wurmcoil Engine"]);
    const sol = Object.values(s.cards).find((c) => c.name === "Sol Ring" && c.zone === "exile" && c.owner === 0)!.iid;
    s = answer(s, { iids: [sol] });
    s = settle(s);
    expect(s.cards[sol].zone).toBe("battlefield");
    expect(s.cards[ban].zone).toBe("exile");
  });

  it("Plargg : le contrôleur choisit l'adversaire qui écarte la carte", () => {
    let s = ready();
    take(s, 0, "Plargg and Nassari", "battlefield");
    take(s, 0, "Sol Ring", "library");
    take(s, 1, "Wurmcoil Engine", "library");
    take(s, 2, "Goldspan Dragon", "library");
    s = fire(s, "upkeep");
    expect(s.pending?.kind).toBe("chooseMode");
    expect(s.pending!.player).toBe(0);
    s = answer(s, { mode: 1 });
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.pending!.player).toBe(2);
  });

  it("Triple Triad : ma carte et les moins chères sont jouables gratuitement, pas les plus chères", () => {
    let s = ready();
    take(s, 0, "Triple Triad", "battlefield");
    const mine = take(s, 0, "Sol Ring", "library"); // valeur 1
    const cheap = take(s, 1, "Mountain", "library"); // 0
    const dear = take(s, 2, "Wurmcoil Engine", "library"); // 6
    s = fire(s, "upkeep");
    expect(s.cards[mine].playable?.free).toBe(true);
    expect(s.cards[cheap].playable?.free).toBe(true);
    expect(s.cards[dear].playable).toBeUndefined();
  });

  it("Wanda's Vision : au deuxième sort, exile jusqu'à un non-terrain et le lance gratuitement", () => {
    let s = ready();
    take(s, 0, "Wanda's Vision", "battlefield");
    rich(s);
    const a = take(s, 0, "Sol Ring", "hand");
    const b = take(s, 0, "Fellwar Stone", "hand");
    const free = take(s, 0, "Mana Geyser", "library");
    take(s, 0, "Mountain", "library");
    s = settle(act(s, { type: "cast", player: 0, iid: a, targets: [] }));
    expect(s.cards[free].zone).toBe("library");
    s = act(s, { type: "cast", player: 0, iid: b, targets: [] });
    s = untilChoice(s);
    while (s.pending?.kind !== "yesNo" && s.stack.length) s = untilChoice(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = answer(s, { yes: true });
    s = settle(s);
    expect(s.cards[free].zone).toBe("graveyard");
  });

  it("Creative Technique : démonstration, copie pour moi et un adversaire", () => {
    let s = ready();
    rich(s);
    const ct = take(s, 0, "Creative Technique", "hand");
    s = act(s, { type: "cast", player: 0, iid: ct, targets: [] });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = answer(s, { yes: true });
    while (s.pending && s.pending.kind !== "mode" as never && s.pending.kind === "chooseMode") s = answer(s, { mode: 0 });
    const copies = s.stack.filter((i) => i.copy);
    expect(copies.map((c) => c.controller).sort()).toEqual([0, 1]);
  });

  it("Improvisation Capstone : exile jusqu'à 4 de valeur de mana, lance gratuitement, puis paradigme", () => {
    let s = ready();
    rich(s);
    const cap = take(s, 0, "Improvisation Capstone", "hand");
    const y = take(s, 0, "Mana Geyser", "library"); // valeur 5 : atteint 4
    take(s, 0, "Mountain", "library");
    const x = take(s, 0, "Sol Ring", "library"); // dessus
    s = act(s, { type: "cast", player: 0, iid: cap, targets: [] });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.cards[y].zone).toBe("exile");
    s = answer(s, { iids: [x] });
    s = settle(s);
    expect(s.cards[x].zone).toBe("battlefield");
    expect(s.cards[cap].zone).toBe("exile");
    expect(s.cards[cap].paradigm).toBe(0);
    // Phase principale suivante : copie lancée gratuitement, la carte reste exilée.
    s = fire(s, "mainPhase");
    expect(s.pending?.kind).toBe("yesNo");
    s = answer(s, { yes: true });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.cards[cap].zone).toBe("exile");
  });
});
