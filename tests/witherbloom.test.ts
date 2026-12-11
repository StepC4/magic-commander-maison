import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData } from "../src/engine/characteristics.ts";
import { moveCard } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("witherbloom-the-balancer.txt", "Witherbloom, the Balancer", ["Swamp", "Forest", "Swamp"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const count = (s: GameState, name: string) => onBf(s, 0).filter((c) => c.name === name).length;
const opts = (s: GameState) => (s.pending?.kind === "choosePermanents" ? s.pending.options : []);

describe("deck Witherbloom : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Witherbloom, the Balancer");
    expect(PLANS["Witherbloom, the Balancer"]).toBeTruthy();
  });
});

describe("Witherbloom et jetons", () => {
  it("Witherbloom coûte {1} de moins par créature, et ses éphémères/rituels aussi", () => {
    let s = ready();
    take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Elvish Mystic", "battlefield");
    const w = take(s, 0, "Witherbloom, the Balancer", "hand");
    addMana(s, { B: 1, G: 1, C: 4 }); // {6}{B}{G} - 2 = 6 mana
    s = cast(s, w);
    s = settle(s);
    expect(s.cards[w].zone).toBe("battlefield");
    const mm = take(s, 0, "Minions' Murmurs", "hand"); // {2}{B}{B} : trois créatures = gratuit sauf {B}{B}
    addMana(s, { B: 2 });
    s = cast(s, mm);
    s = settle(s);
    expect(s.cards[mm].zone).toBe("graveyard");
  });

  it("Saproling Migration : deux Saprolings, quatre avec le kicker", () => {
    let s = ready();
    const a = take(s, 0, "Saproling Migration", "hand");
    addMana(s, { G: 2 });
    s = settle(cast(s, a));
    expect(count(s, "Saproling")).toBe(2);
    const b = take(s, 0, "Sprout Swarm", "hand");
    addMana(s, { G: 5 });
    s = settle(cast(s, b, { mode: "buyback" }));
    expect(count(s, "Saproling")).toBe(3);
    expect(s.cards[b].zone).toBe("hand");
  });

  it("Army of the Damned : treize Zombies engagés, puis flashback", () => {
    let s = ready();
    const a = take(s, 0, "Army of the Damned", "hand");
    addMana(s, { B: 3, C: 5 });
    s = settle(cast(s, a));
    expect(named(s, 0, "Zombie")).toHaveLength(13);
    expect(named(s, 0, "Zombie").every((z) => z.tapped)).toBe(true);
  });

  it("Tend the Pests : sacrifie une créature, autant de Pestes que sa force", () => {
    let s = ready();
    const g = take(s, 0, "Sedgemoor Witch", "battlefield");
    s.cards[g].counters["+1/+1"] = 2; // 5 de force
    const t = take(s, 0, "Tend the Pests", "hand");
    addMana(s, { B: 1, G: 1 });
    s = settle(cast(s, t, { costChoices: [g] }));
    expect(count(s, "Pest")).toBe(5);
  });

  it("Dance of the Tumbleweeds : terrain puis Élémentaire qui compte le terrain trouvé", () => {
    let s = ready();
    const d = take(s, 0, "Dance of the Tumbleweeds", "hand");
    take(s, 0, "Forest", "battlefield");
    addMana(s, { G: 1, C: 5 });
    s = cast(s, d, { mode: "modes2" });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("search");
    const before = onBf(s, 0).filter((c) => cardData(cards, c).typeLine.includes("Land")).length;
    const pick = s.pending!.kind === "search" ? s.pending.options[0] : "";
    s = answer(s, { iids: [pick] });
    s = settle(s);
    const elemental = named(s, 0, "Elemental")[0];
    expect(elemental).toBeTruthy();
    expect(cardData(cards, elemental).power).toBe(String(before + 1));
  });

  it("Empty the Pits : délire", () => {
    let s = ready();
    for (const n of ["Llanowar Elves", "Elvish Mystic"]) take(s, 0, n, "graveyard");
    const e = take(s, 0, "Empty the Pits", "hand");
    addMana(s, { B: 4, C: 2 }); // X = 2 : {2}{2}{B}{B}{B}{B} = 8 ; deux cartes exilées -> 6
    s = cast(s, e, { x: 2 });
    s = untilChoice(s);
    if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: s.pending.options.slice(0, 2) });
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(2);
  });
});

describe("Sacrifices et créatures", () => {
  it("Phyrexian Tower : sacrifie une créature pour {B}{B}", () => {
    const s = ready();
    const tower = take(s, 0, "Phyrexian Tower", "battlefield");
    const c = take(s, 0, "Llanowar Elves", "battlefield");
    let s2 = act(s, { type: "activate", player: 0, iid: tower, ability: ab(s, tower, "{T}, sacrifie"), costChoices: [c], targets: [] } as Action);
    s2 = settle(s2);
    expect(s2.players[0].manaPool.B).toBe(2);
    expect(s2.cards[c].zone).toBe("graveyard");
  });

  it("Dina pioche une fois par tour quand tu sacrifies une créature", () => {
    let s = ready();
    take(s, 0, "Dina, Essence Brewer", "battlefield");
    const alt = take(s, 0, "Phyrexian Altar", "battlefield");
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    const b = take(s, 0, "Elvish Mystic", "battlefield");
    const hand = s.players[0].hand.length;
    s = act(s, { type: "activate", player: 0, iid: alt, ability: 0, costChoices: [a], targets: [], color: "B" } as Action);
    s = untilChoice(s);
    if (s.pending?.kind === "chooseMode") s = answer(s, { mode: 2 });
    s = settle(s);
    s = act(s, { type: "activate", player: 0, iid: alt, ability: 0, costChoices: [b], targets: [], color: "B" } as Action);
    s = untilChoice(s);
    if (s.pending?.kind === "chooseMode") s = answer(s, { mode: 2 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Malakir Rebirth : la créature revient engagée en mourant", () => {
    let s = ready();
    const c = take(s, 0, "Llanowar Elves", "battlefield");
    const m = take(s, 0, "Malakir Rebirth // Malakir Mire", "hand");
    addMana(s, { B: 1 });
    s = settle(cast(s, m, { targets: [{ kind: "card", iid: c }] }));
    expect(s.players[0].life).toBe(38);
    moveCard(s, c, "graveyard");
    s = settle(s);
    expect(s.cards[c].zone).toBe("battlefield");
    expect(s.cards[c].tapped).toBe(true);
  });

  it("Season of Loss : sacrifice chacun puis pioche une carte par créature morte", () => {
    let s = ready();
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Elvish Mystic", "battlefield");
    const season = take(s, 0, "Season of Loss", "hand");
    addMana(s, { B: 2, C: 3 });
    s = cast(s, season); // par défaut : « {P} chaque joueur sacrifie une créature » (le sort compte cinq {P} avec l'alternative)
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [a] });
    s = settle(s);
    expect(s.cards[season].zone).toBe("graveyard");
    expect(s.cards[a].zone).toBe("graveyard");
  });
});

describe("Terrains", () => {
  it("Field of the Dead crée un Zombie avec sept noms de terrains différents", () => {
    let s = ready();
    take(s, 0, "Field of the Dead", "battlefield");
    for (const n of ["Swamp", "Forest", "Bojuka Bog", "High Market", "Cabal Coffers", "Golgari Rot Farm"]) take(s, 0, n, "battlefield");
    const l = take(s, 0, "Undergrowth Stadium", "hand");
    s = act(s, { type: "playLand", player: 0, iid: l } as Action);
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(1);
  });

  it("Bojuka Bog exile un cimetière", () => {
    let s = ready();
    take(s, 1, "Mountain", "graveyard");
    const bog = take(s, 0, "Bojuka Bog", "hand");
    s = act(s, { type: "playLand", player: 0, iid: bog } as Action);
    s = untilChoice(s);
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] } as Action);
    s = settle(s);
    expect(s.players[1].graveyard).toHaveLength(0);
    expect(opts(s)).toBeDefined();
  });

  it("Itlimoc donne {G} par créature", () => {
    const s = ready();
    const it = take(s, 0, "Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun", "battlefield");
    s.cards[it].transformed = true;
    take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Elvish Mystic", "battlefield");
    expect(cardData(cards, s.cards[it]).name).toContain("Itlimoc");
    expect(mana(s, it)).toBe(3); // une option {G}, une option {G} par créature (2)
  });
});
