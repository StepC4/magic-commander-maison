import { describe, expect, it } from "vitest";
import { scriptFor } from "../src/engine/cardScripts.ts";
import { checkStateBased, costReduction } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { addCounters, drawCards } from "../src/engine/ops.ts";
import { lookupCard } from "../src/shared/cards.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, harness, mana, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { ready, take } = harness("tyranid-swarm.txt", "The Swarmlord", ["Forest", "Island", "Mountain"]);
const poolAdd = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const MINE = ["Explore", "Hull Breach", "Tyranid Invasion", "Abundance", "Bred for the Hunt", "Death's Presence", "New Horizons", "Overgrowth", "Shadow in the Warp", "The First Tyrannic War", "Ash Barrens", "Cave of Temptation", "Game Trail", "Opal Palace"];

describe("Tyranid Swarm (partie 4)", () => {
  it("toutes les cartes sont gérées", () => {
    for (const n of MINE) expect([n, scriptFor(cards, lookupCard(cards, n)!).complete]).toEqual([n, true]);
  });
  it("Explore : terrain en plus et une carte piochée", () => {
    let s = ready();
    const e = take(s, 0, "Explore", "hand");
    const hand = s.players[0].hand.length;
    poolAdd(s, { G: 1, C: 1 });
    s = settle(cast(s, e));
    expect(s.players[0].extraLands).toBe(1);
    expect(s.players[0].hand.length).toBe(hand); // -Explore +1 carte
  });
  it("Tyranid Invasion : un Guerrier 3/3 piétinement par adversaire", () => {
    let s = ready();
    const t = take(s, 0, "Tyranid Invasion", "hand");
    poolAdd(s, { G: 1, C: 3 });
    s = settle(cast(s, t));
    expect(named(s, 0, "Tyranid Warrior").length).toBe(2);
  });
  it("Hull Breach : artefact et enchantement", () => {
    let s = ready();
    const h = take(s, 0, "Hull Breach", "hand");
    const a = take(s, 1, "Sol Ring", "battlefield");
    const e = take(s, 0, "Overgrowth", "battlefield");
    poolAdd(s, { R: 1, G: 1 });
    const modal = scriptFor(cards, lookupCard(cards, "Hull Breach")!).spell!.modal!;
    const both = modal.entries.find((en) => en.combo.length === 1 && en.combo[0] === 2)!;
    s = settle(cast(s, h, { mode: both.key, targets: [{ kind: "card", iid: a }, { kind: "card", iid: e }] }));
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[e].zone).toBe("graveyard");
  });
  it("Abundance : révéler jusqu'à un terrain à la place de piocher", () => {
    let s = ready();
    take(s, 0, "Abundance", "battlefield");
    const land = take(s, 0, "Forest", "library");
    const spellTop = take(s, 0, "Sol Ring", "library");
    const hand = s.players[0].hand.length;
    expect(drawCards(s, 0, 1)).toBe(true);
    s = untilChoice(answer(s, { mode: 1 }));
    expect(s.cards[land].zone).toBe("hand");
    expect(s.cards[spellTop].zone).toBe("library");
    expect(s.players[0].library[s.players[0].library.length - 1]).toBe(spellTop);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });
  it("Abundance : piocher normalement", () => {
    let s = ready();
    take(s, 0, "Abundance", "battlefield");
    const top = take(s, 0, "Sol Ring", "library");
    expect(drawCards(s, 0, 1)).toBe(true);
    s = untilChoice(answer(s, { mode: 0 }));
    expect(s.cards[top].zone).toBe("hand");
  });
  it("Overgrowth : {G}{G} de plus ; New Horizons : deux mana d'une couleur et un marqueur", () => {
    let s = ready();
    const f = take(s, 0, "Forest", "battlefield");
    const o = take(s, 0, "Overgrowth", "battlefield");
    s.cards[o].attachedTo = f;
    s.players[0].manaPool.G = 0;
    s = act(s, { type: "tapForMana", player: 0, iid: f, color: "G" } as Action);
    expect(s.players[0].manaPool.G).toBe(3);
    const f2 = take(s, 0, "Mountain", "battlefield");
    const n = take(s, 0, "New Horizons", "hand");
    const guy = take(s, 0, "Sol Ring", "battlefield");
    void guy;
    const bob = take(s, 0, "Tyranid Prime", "battlefield");
    poolAdd(s, { G: 3 });
    s = untilChoice(cast(s, n, { targets: [{ kind: "card", iid: f2 }] }));
    s = settle(s);
    expect(s.cards[n].attachedTo).toBe(f2);
    expect(s.cards[bob].counters["+1/+1"] ?? 0).toBe(1);
    expect(mana(s, f2)).toBe(3); // {R} + deux mana d'une couleur
  });
  it("Shadow in the Warp : premier sort de créature {2} de moins ; 2 blessures au premier sort non-créature adverse", () => {
    let s = ready();
    take(s, 0, "Shadow in the Warp", "battlefield");
    const c = take(s, 0, "Tervigon", "hand");
    expect(costReduction(cards, s, 0, s.cards[c])).toBe(2);
    s.players[0].creatureCast = { turn: s.turn, n: 1 };
    expect(costReduction(cards, s, 0, s.cards[c])).toBe(0);
    const life = s.players[1].life;
    s.players[1].noncreatureCast = { turn: s.turn, n: 1 };
    s.events.push({ kind: "cast", iid: take(s, 1, "Sol Ring", "stack" as never), player: 1 });
    s = settle(s);
    expect(s.players[1].life).toBe(life - 2);
  });
  it("Death's Presence : marqueurs égaux à la force de la créature morte", () => {
    let s = ready();
    take(s, 0, "Death's Presence", "battlefield");
    const a = take(s, 0, "Tyranid Prime", "battlefield");
    const b = take(s, 0, "Tervigon", "battlefield");
    addCounters(s, b, "+1/+1", 1);
    s.cards[b].damage = 99;
    s = settle(s);
    expect(s.cards[b].zone).toBe("graveyard");
    expect(s.cards[a].counters["+1/+1"] ?? 0).toBeGreaterThanOrEqual(1);
  });
  it("The First Tyrannic War : chapitre I (jeu d'une créature à {X}), chapitre II (marqueurs doublés)", () => {
    let s = ready();
    const w = take(s, 0, "The First Tyrannic War", "battlefield");
    take(s, 0, "Forest", "battlefield");
    take(s, 0, "Forest", "battlefield");
    const x = take(s, 0, "Termagant Swarm", "hand");
    s.cards[w].counters.lore = 1;
    s.events.push({ kind: "lore", iid: w, player: 0, amount: 1 });
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [x] }));
    expect(s.cards[x].zone).toBe("battlefield");
    expect(s.cards[x].counters["+1/+1"]).toBe(2);
    s.cards[w].counters.lore = 2;
    s.events.push({ kind: "lore", iid: w, player: 0, amount: 2 });
    s = settle(s);
    expect(s.cards[x].counters["+1/+1"]).toBe(4);
  });
  it("Game Trail : engagé sans carte à révéler", () => {
    let s = ready();
    const g = take(s, 0, "Game Trail", "hand");
    s.players[0].hand = [g];
    s = settle(act(s, { type: "playLand", player: 0, iid: g } as Action));
    expect(s.cards[g].tapped).toBe(true);
  });
  it("Ash Barrens : landcyclage de base", () => {
    let s = ready();
    const a = take(s, 0, "Ash Barrens", "hand");
    poolAdd(s, { C: 1 });
    s = untilChoice(act(s, { type: "activate", player: 0, iid: a, ability: ab(s, a, "Landcyclage"), targets: [] } as Action));
    expect(s.pending?.kind).toBe("search");
    s = settle(s);
    expect(s.cards[a].zone).toBe("graveyard");
  });
  it("Cave of Temptation : mana de n'importe quelle couleur ; sacrifice pour deux marqueurs", () => {
    let s = ready();
    const c = take(s, 0, "Cave of Temptation", "battlefield");
    const t = take(s, 0, "Tyranid Prime", "battlefield");
    poolAdd(s, { G: 1 });
    s = act(s, { type: "activate", player: 0, iid: c, ability: ab(s, c, "{1}, {T}"), targets: [] } as Action);
    s = act(s, { type: "choose", player: 0, mode: 3 } as Action);
    expect(s.players[0].manaPool.R).toBe(1);
    const c2 = c;
    s.cards[c].tapped = false;
    poolAdd(s, { C: 4 });
    s = settle(act(s, { type: "activate", player: 0, iid: c2, ability: ab(s, c2, "{4}"), targets: [{ kind: "card", iid: t }] } as Action));
    expect(s.cards[t].counters["+1/+1"]).toBe(2);
    expect(s.cards[c2].zone).toBe("graveyard");
  });
  it("Opal Palace : le commandant lancé avec ce mana arrive avec des marqueurs en plus", () => {
    let s = ready();
    const o = take(s, 0, "Opal Palace", "battlefield");
    poolAdd(s, { C: 1 });
    s = act(s, { type: "activate", player: 0, iid: o, ability: ab(s, o, "{1}, {T}"), targets: [] } as Action);
    expect(s.pending?.kind).toBe("chooseMode");
    if (s.pending?.kind === "chooseMode") expect([...s.pending.modes].sort()).toEqual(["Bleu", "Rouge", "Vert"]);
    s = act(s, { type: "choose", player: 0, mode: 1 } as Action); // Rouge (identité U R G)
    expect(s.players[0].palaceMana).toBe(1);
    const sw = s.players[0].command[0];
    const before = s.players[0].manaPool.R;
    expect(before).toBe(1);
    poolAdd(s, { G: 1, U: 1, C: 3 });
    s = settle(cast(s, sw));
    expect(s.cards[sw].zone).toBe("battlefield");
    expect(s.cards[sw].counters["+1/+1"] ?? 0).toBeGreaterThanOrEqual(1);
  });
});
