import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, canCastNow, createGame, manaOptions, planAutoTap } from "../src/engine/game.ts";
import { hasKeyword, isCreature, cardData, power } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Bonecrusher Giant // Stomp",
  "Deadly Dispute",
  "Thoughtseize",
  "Stingerback Terror",
  "Magus of the Moon",
  "The Elder Dragon War",
  "Stirring Bard",
  "Goldspan Dragon",
  "Patron of the Arts",
  "Anger of the Gods",
  "Glorybringer",
  "Arena of Glory",
  "Hellkite Courser",
];
const ur = {
  name: "Ur",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = { name: "Foe", commanders: ["The First Sliver"], cards: [{ name: "Forest", count: 40 }, { name: "Muscle Sliver", count: 1 }, { name: "Command Tower", count: 1 }, { name: "Lightning Bolt", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: ur }, { name: "Bob", deck: foe }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && (c.zone === "library" || c.zone === "hand"))!;
  const p = s.players[player];
  const from = inst.zone === "library" ? p.library : p.hand;
  from.splice(from.indexOf(inst.iid), 1);
  inst.zone = to;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

const treasures = (s: GameState, p: number) => s.battlefield.filter((i) => s.cards[i].name === "Treasure" && s.cards[i].controller === p);

describe("Trésors et Goldspan Dragon", () => {
  it("Patron of the Arts crée un Trésor, qui se sacrifie pour du mana", () => {
    let s = ready();
    const patron = take(s, 0, "Patron of the Arts", "hand");
    s.players[0].manaPool.R = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: patron }));
    s = resolveAll(s);
    const [t] = treasures(s, 0);
    expect(t).toBeDefined();
    s = act(s, { type: "tapForMana", player: 0, iid: t, color: "U" });
    expect(s.players[0].manaPool.U).toBe(1);
    expect(s.cards[t]).toBeUndefined();
  });

  it("avec Goldspan Dragon, un Trésor donne deux mana", () => {
    let s = ready();
    take(s, 0, "Goldspan Dragon", "battlefield");
    const patron = take(s, 0, "Patron of the Arts", "hand");
    s.players[0].manaPool.R = 3;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: patron })));
    const [t] = treasures(s, 0);
    expect(manaOptions(cards, s, s.cards[t]).find((a) => a.sacrifice)?.amount).toBe(2);
  });
});

describe("aventure", () => {
  it("Stomp se lance à vitesse d'éphémère, puis le Géant se lance depuis l'exil", () => {
    let s = ready();
    const giant = take(s, 0, "Bonecrusher Giant // Stomp", "hand");
    s.players[0].manaPool.R = 2;
    s = act(s, { type: "cast", player: 0, iid: giant, mode: "adventure", targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(18);
    expect(s.cards[giant].zone).toBe("exile");
    expect(canCastNow(cards, s, 0, s.cards[giant])).toBe(true);
    s.players[0].manaPool.R = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: giant }));
    expect(s.cards[giant].zone).toBe("battlefield");
  });
});

describe("éminence et coûts", () => {
  it("The Ur-Dragon réduit les Dragons depuis la zone de commandement", () => {
    const s = ready();
    const courser = take(s, 0, "Hellkite Courser", "hand");
    s.battlefield.push(...s.players[0].library.filter((i) => s.cards[i].name === "Mountain").slice(0, 5));
    for (const i of s.battlefield) {
      s.cards[i].zone = "battlefield";
    }
    s.players[0].library = s.players[0].library.filter((i) => s.cards[i].zone === "library");
    // Hellkite Courser coûte 6 : 5 Montagnes suffisent grâce à l'éminence.
    expect(planAutoTap(cards, s, 0, courser)).not.toBeNull();
  });

  it("Deadly Dispute exige un sacrifice", () => {
    let s = ready();
    const dd = take(s, 0, "Deadly Dispute", "hand");
    const patron = take(s, 0, "Patron of the Arts", "battlefield");
    s.players[0].manaPool.B = 2;
    expect(() => act(s, { type: "cast", player: 0, iid: dd })).toThrow();
    s = act(s, { type: "cast", player: 0, iid: dd, costChoices: [patron] });
    s = resolveAll(resolveAll(s));
    expect(treasures(s, 0).length).toBe(2); // Patron meurt (1) + Deadly Dispute (1)
  });

  it("Thoughtseize : le lanceur choisit dans la main adverse", () => {
    let s = ready();
    const ts = take(s, 0, "Thoughtseize", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.players[0].manaPool.B = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ts, targets: [{ kind: "player", player: 1 }] }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [bolt] });
    expect(s.cards[bolt].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(18);
  });
});

describe("complot, saga, initiative, Magus", () => {
  it("Stingerback Terror en complot se lance gratuitement au tour suivant", () => {
    let s = ready();
    const st = take(s, 0, "Stingerback Terror", "hand");
    s.players[0].manaPool.R = 3;
    const idx = activatedAbilities(cards, s, s.cards[st]).findIndex((a) => /Complot/.test(a.label));
    s = act(s, { type: "activate", player: 0, iid: st, ability: idx });
    expect(s.cards[st].zone).toBe("exile");
    expect(canCastNow(cards, s, 0, s.cards[st])).toBe(false);
    s.turn += 2;
    expect(canCastNow(cards, s, 0, s.cards[st])).toBe(true);
    // Main vide, sinon il prend -1/-1 par carte en main et meurt.
    for (const i of s.players[0].hand) s.cards[i].zone = "library";
    s.players[0].library.push(...s.players[0].hand.splice(0));
    s = resolveAll(act(s, { type: "cast", player: 0, iid: st }));
    expect(s.cards[st].zone).toBe("battlefield");
  });

  it("The Elder Dragon War : lecture anticipée au chapitre III crée un Dragon", () => {
    let s = ready();
    const saga = take(s, 0, "The Elder Dragon War", "hand");
    s.players[0].manaPool.R = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: saga }));
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 2 });
    s = resolveAll(s);
    expect(s.battlefield.some((i) => s.cards[i].name === "Dragon")).toBe(true);
    expect(s.cards[saga].zone).toBe("graveyard");
  });

  it("Stirring Bard donne l'initiative : Entrée secrète", () => {
    let s = ready();
    const bard = take(s, 0, "Stirring Bard", "hand");
    s.players[0].manaPool.R = 4;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: bard })));
    expect(s.initiative).toBe(0);
    expect(s.players[0].undercity).toBe(0);
    expect(s.pending?.kind).toBe("search");
  });

  it("Magus of the Moon : les terrains non-base ne donnent que du rouge", () => {
    const s = ready();
    const tower = take(s, 1, "Command Tower", "battlefield");
    s.cards[tower].controller = 1;
    expect(manaOptions(cards, s, s.cards[tower]).flatMap((a) => a.colors)).toContain("G");
    take(s, 0, "Magus of the Moon", "battlefield");
    expect(manaOptions(cards, s, s.cards[tower])).toEqual([{ colors: ["R"], amount: 1 }]);
  });
});

describe("combat", () => {
  it("Anger of the Gods exile au lieu de tuer", () => {
    let s = ready();
    const muscle = take(s, 1, "Muscle Sliver", "battlefield");
    s.cards[muscle].controller = 1;
    const anger = take(s, 0, "Anger of the Gods", "hand");
    s.players[0].manaPool.R = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: anger }));
    expect(s.cards[muscle].zone).toBe("exile");
  });

  it("Glorybringer épuisé ne se dégage pas", () => {
    let s = ready();
    const glory = take(s, 0, "Glorybringer", "battlefield");
    const muscle = take(s, 1, "Muscle Sliver", "battlefield");
    s.cards[muscle].controller = 1;
    let guard = 10;
    while (s.step !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: glory, defender: 1 }] });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    s = act(s, { type: "choose", player: 0, iids: [muscle] });
    expect(s.cards[muscle].zone).toBe("graveyard");
    expect(s.cards[glory].exerted).toBe(true);
    void isCreature;
    void cardData;
    void power;
    void hasKeyword;
  });
});
