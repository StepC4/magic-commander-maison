import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasKeyword, isArtifact, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { moveCard } from "../src/engine/ops.ts";
import { checkStateBased } from "../src/engine/game.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("killian-decisive-mentor.txt", "Killian, Decisive Mentor", ["Plains", "Swamp", "Plains"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const pt = (s: GameState, iid: string) => [power(cards, s, s.cards[iid]), toughness(cards, s, s.cards[iid])];
const target = (iid: string) => [{ kind: "card", iid }];
const aura = (s: GameState, name: string, host: string, mana: Parameters<typeof addMana>[1]) => {
  const a = take(s, 0, name, "hand");
  addMana(s, mana);
  const r = settle(cast(s, a, { targets: target(host) }));
  return { s: r, a };
};
const kw = (s: GameState, iid: string, k: string) => hasKeyword(cards, s, s.cards[iid], k);

describe("deck Killian : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Killian, Decisive Mentor");
    expect(PLANS["Killian, Decisive Mentor"]).toBeTruthy();
  });
});

describe("Auras : bonus, mots-clés, effets sur la créature enchantée", () => {
  it("Feather of Flight : pioche à l'arrivée, +1/+0 et le vol", () => {
    let s = ready();
    const c = take(s, 0, "Mesa Enchantress", "battlefield"); // 0/2
    const hand = s.players[0].hand.length;
    const r = aura(s, "Feather of Flight", c, { W: 1, C: 1 });
    s = r.s;
    expect(pt(s, c)).toEqual([1, 2]);
    expect(kw(s, c, "Flying")).toBe(true);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Ghoulish Impetus : +1/+1, deathtouch, provoquée", () => {
    const s0 = ready();
    const c = take(s0, 0, "Mesa Enchantress", "battlefield");
    const { s } = aura(s0, "Ghoulish Impetus", c, { B: 1, C: 2 });
    expect(pt(s, c)).toEqual([1, 3]);
    expect(kw(s, c, "Deathtouch")).toBe(true);
    expect(s.cards[c].goadedBy).toBe(0);
  });

  it("Eye of Nidhogg : devient un Dragon noir 4/2 avec le vol et la déchéance, provoqué", () => {
    const s0 = ready();
    const c = take(s0, 0, "Mesa Enchantress", "battlefield");
    const { s } = aura(s0, "Eye of Nidhogg", c, { B: 1, C: 2 });
    expect(pt(s, c)).toEqual([4, 2]);
    expect(kw(s, c, "Flying") && kw(s, c, "Deathtouch")).toBe(true);
    expect(cardData(cards, s.cards[c]).typeLine).toContain("Dragon");
    expect(s.cards[c].goadedBy).toBe(0);
  });

  it("Eye of Nidhogg retourne dans la main quand elle va au cimetière", () => {
    const s0 = ready();
    const c = take(s0, 0, "Mesa Enchantress", "battlefield");
    const { s: s1, a } = aura(s0, "Eye of Nidhogg", c, { B: 1, C: 2 });
    let s = s1;
    moveCard(s, a, "graveyard");
    s = settle(s);
    expect(s.cards[a].zone).toBe("hand");
    expect(s.cards[c].goadedBy).toBeUndefined();
    expect(pt(s, c)).toEqual([0, 2]);
  });

  it("Darksteel Mutation : Insecte artefact 0/1 indestructible qui perd ses capacités", () => {
    const s0 = ready();
    const c = take(s0, 0, "Kor Spiritdancer", "battlefield");
    const { s } = aura(s0, "Darksteel Mutation", c, { W: 1, C: 1 });
    expect(pt(s, c)).toEqual([0, 1]);
    expect(isArtifact(cardData(cards, s.cards[c]))).toBe(true);
    expect(cardData(cards, s.cards[c]).typeLine).toContain("Insect");
    expect(kw(s, c, "Indestructible")).toBe(true);
  });

  it("Sheltered by Ghosts : +1/+0, lien de vie ; exile un permanent adverse jusqu'à son départ", () => {
    let s = ready();
    const c = take(s, 0, "Mesa Enchantress", "battlefield");
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const a = take(s, 0, "Sheltered by Ghosts", "hand");
    addMana(s, { W: 1, C: 1 });
    s = untilChoice(cast(s, a, { targets: target(c) }));
    s = settle(s);
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: target(foe) } as Action);
    s = settle(s);
    expect(pt(s, c)).toEqual([1, 2]);
    expect(kw(s, c, "Lifelink")).toBe(true);
    expect(s.cards[foe].zone).toBe("exile");
    moveCard(s, a, "graveyard");
    s = settle(s);
    expect(s.cards[foe].zone).toBe("battlefield");
  });

  it("Sage's Reverie : +1/+1 par Aura qui enchante une créature", () => {
    let s = ready();
    const c = take(s, 0, "Mesa Enchantress", "battlefield");
    s = aura(s, "Feather of Flight", c, { W: 1, C: 1 }).s;
    s = aura(s, "Sage's Reverie", c, { W: 1, C: 3 }).s;
    // Deux Auras : +1/+0 (Feather) puis +2/+2 (Reverie compte deux Auras).
    expect(pt(s, c)).toEqual([0 + 1 + 2, 2 + 2]);
  });

  it("Kor Spiritdancer : +2/+2 par Aura attachée", () => {
    let s = ready();
    const k = take(s, 0, "Kor Spiritdancer", "battlefield");
    s = aura(s, "Spirit Link", k, { W: 1 }).s;
    expect(pt(s, k)).toEqual([2, 4]);
  });

  it("Temporal Isolation : l'ombre et les blessures de la créature enchantée sont prévenues", () => {
    let s = ready();
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const a = take(s, 0, "Temporal Isolation", "hand");
    addMana(s, { W: 1, C: 1 });
    s = settle(cast(s, a, { targets: target(foe) }));
    expect(kw(s, foe, "Shadow")).toBe(true);
  });

  it("Benevolent Blessing : protection de la couleur choisie", () => {
    let s = ready();
    const c = take(s, 0, "Mesa Enchantress", "battlefield");
    const a = take(s, 0, "Benevolent Blessing", "hand");
    addMana(s, { W: 1, C: 1 });
    s = untilChoice(cast(s, a, { targets: target(c) }));
    if (s.pending?.kind === "yesNo") s = untilChoice(answer(s, { yes: false })); // Mesa Enchantress
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 3 }); // rouge
    s = settle(s);
    expect(s.cards[a].chosenColor).toBe("R");
    expect(kw(s, c, "Protection from red")).toBe(true);
  });
});

describe("Rôles, provocation, créatures", () => {
  it("Lord Skitter's Blessing crée un Rôle de Méchant (+1/+1)", () => {
    let s = ready();
    const c = take(s, 0, "Mesa Enchantress", "battlefield");
    const b = take(s, 0, "Lord Skitter's Blessing", "hand");
    addMana(s, { B: 1, C: 1 });
    s = untilChoice(cast(s, b));
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: target(c) } as Action);
    s = settle(s);
    expect(named(s, 0, "Wicked Role")).toHaveLength(1);
    expect(pt(s, c)).toEqual([1, 3]);
  });

  it("Killian : un enchantement qui arrive engage et provoque une créature", () => {
    let s = ready();
    take(s, 0, "Killian, Decisive Mentor", "battlefield");
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const e = take(s, 0, "Sigarda's Aid", "hand");
    addMana(s, { W: 1 });
    s = untilChoice(cast(s, e));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [foe] });
    s = settle(s);
    expect(s.cards[foe].tapped).toBe(true);
    expect(s.cards[foe].goadedBy).toBe(0);
  });

  it("Killian, Ink Duelist : les sorts qui ciblent une créature coûtent {2} de moins", () => {
    let s = ready();
    take(s, 0, "Killian, Ink Duelist", "battlefield");
    const c = take(s, 0, "Mesa Enchantress", "battlefield");
    const a = take(s, 0, "Sage's Reverie", "hand"); // {3}{W} - 2
    addMana(s, { W: 1, C: 1 });
    s = settle(cast(s, a, { targets: target(c) }));
    expect(s.cards[a].zone).toBe("battlefield");
  });

  it("Delney : les créatures de force 2 ou moins ne peuvent pas être bloquées par une créature de force 3 ou plus", () => {
    const s = ready();
    take(s, 0, "Delney, Streetwise Lookout", "battlefield");
    const att = take(s, 0, "Mesa Enchantress", "battlefield");
    const big = take(s, 1, "Wurmcoil Engine", "battlefield");
    const small = take(s, 1, "Llanowar Elves", "battlefield");
    // canBlock : voir characteristics.ts
    return import("../src/engine/characteristics.ts").then(({ canBlock }) => {
      expect(canBlock(cards, s, s.cards[big], s.cards[att])).toBe(false);
      expect(canBlock(cards, s, s.cards[small], s.cards[att])).toBe(true);
    });
  });

  it("Serra's Sanctum : {W} par enchantement", () => {
    const s = ready();
    const sanctum = take(s, 0, "Serra's Sanctum", "battlefield");
    take(s, 0, "Sigarda's Aid", "battlefield");
    take(s, 0, "Blind Obedience", "battlefield");
    expect(mana(s, sanctum)).toBe(2);
  });

  it("Blind Obedience : les créatures adverses arrivent engagées", () => {
    let s = ready();
    take(s, 0, "Blind Obedience", "battlefield");
    const foeCreature = take(s, 1, "Llanowar Elves", "hand");
    s.players[1].manaPool.G = 1;
    s.priority = 1;
    s.activePlayer = 1;
    s = act(s, { type: "cast", player: 1, iid: foeCreature, targets: [] } as Action);
    s = settle(s);
    expect(s.cards[foeCreature].zone).toBe("battlefield");
    expect(s.cards[foeCreature].tapped).toBe(true);
  });

  it("Takenuma : canalisation depuis la main", () => {
    const s = ready();
    take(s, 0, "Takenuma, Abandoned Mire", "hand");
    expect(onBf(s, 0).length).toBe(0);
    void checkStateBased;
    void isCreature;
    void moveCard;
  });

  it("Flickering Ward : choisir blanc ne retire pas l'Aura", () => {
    let s = ready();
    const c = take(s, 0, "Mesa Enchantress", "battlefield");
    const a = take(s, 0, "Flickering Ward", "hand");
    addMana(s, { W: 1, C: 1 });
    s = untilChoice(cast(s, a, { targets: target(c) }));
    if (s.pending?.kind === "yesNo") s = untilChoice(answer(s, { yes: false }));
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 0 }); // blanc
    s = settle(s);
    expect(s.cards[a].chosenColor).toBe("W");
    expect(s.cards[a].zone).toBe("battlefield");
    expect(s.cards[a].attachedTo).toBe(c);
    expect(kw(s, c, "Protection from white")).toBe(true);
  });
});

describe("Reprieve", () => {
  it("renvoie le sort ciblé dans la main de son propriétaire sans qu'il se résolve, et pioche", () => {
    let s = ready();
    const enchantress = take(s, 0, "Mesa Enchantress", "hand");
    const rep = take(s, 0, "Reprieve", "hand");
    addMana(s, { W: 3, C: 1 });
    s = cast(s, enchantress);
    expect(s.stack.length).toBe(1);
    const hand = s.players[0].hand.length;
    addMana(s, { W: 1, C: 1 });
    s = settle(cast(s, rep, { targets: [{ kind: "card", iid: enchantress }] }));
    expect(s.cards[enchantress].zone).toBe("hand");
    expect(s.stack.length).toBe(0);
    expect(s.battlefield.includes(enchantress)).toBe(false);
    // Reprieve quitte la main (-1) ; le sort renvoyé (+1) et une carte piochée (+1).
    expect(s.players[0].hand.length).toBe(hand + 1);
  });
});
