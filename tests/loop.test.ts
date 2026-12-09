// Boucles (Kiki-Jiki + Pestermite), marqueurs en nombre et mana ajouté à la main.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import { shiftIds } from "../src/engine/loop.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const me = { name: "Me", commanders: ["The First Sliver"], cards: [{ name: "Forest", count: 40 }, { name: "Kiki-Jiki, Mirror Breaker", count: 1 }, { name: "Pestermite", count: 1 }, { name: "Llanowar Elves", count: 1 }] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }], "duel", 5);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = "battlefield";
  inst.controller = player;
  inst.sick = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}

const passAll = (s: GameState) => {
  let guard = 10;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
};

/** Un tour de la boucle Kiki-Jiki + Pestermite, joué à la main. */
function kikiOnce(s: GameState, kiki: string, pest: string): GameState {
  s = act(s, { type: "activate", player: 0, iid: kiki, ability: 0, targets: [{ kind: "card", iid: pest }] });
  s = passAll(s);
  expect(s.pending?.kind).toBe("triggerTargets");
  s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: kiki }] });
  return passAll(s);
}

const pestTokens = (s: GameState) => Object.values(s.cards).filter((c) => c.isToken && c.name === "Pestermite" && c.zone === "battlefield").length;

describe("boucles", () => {
  it("Kiki-Jiki + Pestermite : la boucle est détectée puis répétée N fois", () => {
    let s = ready();
    const kiki = take(s, 0, "Kiki-Jiki, Mirror Breaker");
    const pest = take(s, 0, "Pestermite");
    expect(s.loopOffer).toBeUndefined();
    s = kikiOnce(s, kiki, pest);
    expect(s.cards[kiki].tapped).toBe(false);
    expect(pestTokens(s)).toBe(1);
    expect(s.loopOffer?.player).toBe(0);
    expect(s.loopOffer?.label).toContain("Kiki-Jiki");
    s = act(s, { type: "repeatLoop", player: 0, times: 25 });
    expect(pestTokens(s)).toBe(26);
    expect(s.cards[kiki].tapped).toBe(false);
    expect(s.stack.length).toBe(0);
    expect(s.pending).toBeNull();
    expect(s.log.some((l) => l.text.includes("répète la boucle 25 fois"))).toBe(true);
    // On peut encore la répéter, puis toute autre action retire la proposition.
    expect(s.loopOffer).toBeDefined();
    s = act(s, { type: "repeatLoop", player: 0, times: 4 });
    expect(pestTokens(s)).toBe(30);
    s = act(s, { type: "manualLife", player: 0, target: 1, delta: -1 });
    expect(s.loopOffer).toBeUndefined();
  });

  it("décale les identifiants des objets créés pendant la boucle", () => {
    const a: Action = { type: "activate", player: 0, iid: "c3", ability: 0, targets: [{ kind: "card", iid: "t120" }, { kind: "player", player: 1 }], costChoices: ["t121", "c4"] };
    const b = shiftIds(a, 100, 7) as Extract<Action, { type: "activate" }>;
    expect(b.iid).toBe("c3");
    expect(b.targets).toEqual([{ kind: "card", iid: "t127" }, { kind: "player", player: 1 }]);
    expect(b.costChoices).toEqual(["t128", "c4"]);
  });

  it("une boucle qui réutilise un jeton créé avant elle", () => {
    let s = ready();
    const kiki = take(s, 0, "Kiki-Jiki, Mirror Breaker");
    const pest = take(s, 0, "Pestermite");
    s = kikiOnce(s, kiki, pest);
    // Deuxième tour : on copie le jeton créé au premier tour.
    const tok = Object.values(s.cards).find((c) => c.isToken && c.name === "Pestermite")!.iid;
    s = kikiOnce(s, kiki, tok);
    expect(s.loopOffer).toBeDefined();
    const before = pestTokens(s);
    s = act(s, { type: "repeatLoop", player: 0, times: 3 });
    expect(pestTokens(s)).toBe(before + 3);
  });

  it("pas de proposition quand rien n'a été gagné ni quand on ne revient pas au même point", () => {
    let s = ready();
    const kiki = take(s, 0, "Kiki-Jiki, Mirror Breaker");
    take(s, 0, "Pestermite");
    const elf = take(s, 0, "Llanowar Elves");
    // Kiki copie l'elfe : Kiki reste engagé, ce n'est pas une boucle.
    s = act(s, { type: "activate", player: 0, iid: kiki, ability: 0, targets: [{ kind: "card", iid: elf }] });
    s = passAll(s);
    expect(s.loopOffer).toBeUndefined();
    // Engager puis dégager à la main : on revient au même point sans rien gagner (et sans capacité).
    s = act(s, { type: "manualTap", player: 0, iid: elf });
    s = act(s, { type: "manualTap", player: 0, iid: elf });
    expect(s.loopOffer).toBeUndefined();
    expect(() => act(s, { type: "repeatLoop", player: 0, times: 3 })).toThrow();
  });

  it("la répétition s'arrête proprement quand la boucle ne marche plus", () => {
    let s = ready();
    const kiki = take(s, 0, "Kiki-Jiki, Mirror Breaker");
    const pest = take(s, 0, "Pestermite");
    s = kikiOnce(s, kiki, pest);
    // Kiki-Jiki engagé par un autre moyen : le premier tour échoue, rien n'est rejoué.
    s.cards[kiki].tapped = true;
    expect(() => act(s, { type: "repeatLoop", player: 0, times: 3 })).toThrow(/Impossible de répéter/);
    // Toute autre action retire la proposition.
    s.cards[kiki].tapped = false;
    s = act(s, { type: "manualMove", player: 0, iid: pest, to: "graveyard" });
    expect(s.loopOffer).toBeUndefined();
  });
});

describe("boucle Animar + Ancestral Statue", () => {
  it("la Statue gratuite se renvoie elle-même en main : marqueurs à volonté sur Animar", () => {
    const deck = { name: "Animar", commanders: ["Animar, Soul of Elements"], cards: [{ name: "Forest", count: 40 }, { name: "Ancestral Statue", count: 1 }] };
    let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: foe }], "duel", 5);
    s = act(s, { type: "keep", player: s.pending!.player });
    s = act(s, { type: "keep", player: s.pending!.player });
    let guard = 60;
    while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    s.players[0].command = s.players[0].command.filter((i) => i !== animar);
    Object.assign(s.cards[animar], { zone: "battlefield", controller: 0, sick: false, counters: { "+1/+1": 4 } });
    s.battlefield.push(animar);
    const statue = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Ancestral Statue")!.iid;
    const p0 = s.players[0];
    if (p0.library.includes(statue)) p0.library.splice(p0.library.indexOf(statue), 1);
    if (!p0.hand.includes(statue)) p0.hand.push(statue);
    s.cards[statue].zone = "hand";

    // Un tour à la main : lancer la Statue (gratuite), la renvoyer elle-même en main.
    s = act(s, { type: "cast", player: 0, iid: statue });
    guard = 20;
    while (guard-- > 0 && (s.stack.length || s.pending)) {
      if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: 0, iids: [statue] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[statue].zone).toBe("hand");
    expect(s.cards[animar].counters["+1/+1"]).toBe(5);
    expect(s.loopOffer?.label).toContain("Ancestral Statue");

    s = act(s, { type: "repeatLoop", player: 0, times: 50 });
    expect(s.cards[animar].counters["+1/+1"]).toBe(55);
    expect(s.cards[statue].zone).toBe("hand");
    expect(s.stack.length).toBe(0);
  });
});

describe("boucle Emry + Lotus Petal + Paradox Engine (cimetière)", () => {
  it("Emry rend la Petal jouable, Paradox Engine dégage Emry, la Petal retourne au cimetière en donnant un mana", () => {
    const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 40 }, { name: "Emry, Lurker of the Loch", count: 1 }, { name: "Lotus Petal", count: 1 }, { name: "Paradox Engine", count: 1 }] };
    let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: foe }], "duel", 5);
    s = act(s, { type: "keep", player: s.pending!.player });
    s = act(s, { type: "keep", player: s.pending!.player });
    let guard = 60;
    while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    const emry = take(s, 0, "Emry, Lurker of the Loch");
    take(s, 0, "Paradox Engine");
    const petal = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Lotus Petal")!.iid;
    const p0 = s.players[0];
    for (const z of [p0.library, p0.hand]) if (z.includes(petal)) z.splice(z.indexOf(petal), 1);
    p0.graveyard.push(petal);
    s.cards[petal].zone = "graveyard";

    // Un tour à la main.
    s = act(s, { type: "activate", player: 0, iid: emry, ability: 0, targets: [{ kind: "card", iid: petal }] });
    s = passAll(s);
    s = act(s, { type: "cast", player: 0, iid: petal });
    s = passAll(s);
    expect(s.cards[emry].tapped).toBe(false);
    expect(s.cards[petal].zone).toBe("battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: petal, color: "U" });
    expect(s.cards[petal].zone).toBe("graveyard");
    expect(s.players[0].manaPool.U).toBe(1);
    expect(s.loopOffer?.label).toContain("Emry");

    s = act(s, { type: "repeatLoop", player: 0, times: 20 });
    expect(s.players[0].manaPool.U).toBe(21);
    expect(s.cards[petal].zone).toBe("graveyard");
    expect(s.cards[emry].tapped).toBe(false);
  });
});

describe("boucle avec pioche, jetons et PV à chaque tour (partie de Stéphane)", () => {
  it("Emry + Lotus Petal + Paradox Engine, avec Jhoira, Mirrodin Besieged et Aetherflux Reservoir", () => {
    const names = ["Emry, Lurker of the Loch", "Lotus Petal", "Paradox Engine", "Jhoira, Weatherlight Captain", "Mirrodin Besieged", "Aetherflux Reservoir"];
    const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 40 }, ...names.map((name) => ({ name, count: 1 }))] };
    let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: foe }], "duel", 5);
    s = act(s, { type: "keep", player: s.pending!.player });
    s = act(s, { type: "keep", player: s.pending!.player });
    let guard = 60;
    while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    const emry = take(s, 0, "Emry, Lurker of the Loch");
    take(s, 0, "Paradox Engine");
    take(s, 0, "Jhoira, Weatherlight Captain");
    take(s, 0, "Aetherflux Reservoir");
    s.cards[take(s, 0, "Mirrodin Besieged")].chosenName = "Mirran";
    const petal = take(s, 0, "Lotus Petal");

    const hand0 = s.players[0].hand.length;
    const life0 = s.players[0].life;
    // Un tour à la main, dans l'ordre de la partie : sacrifier la Petal, Emry, relancer la Petal.
    s = act(s, { type: "tapForMana", player: 0, iid: petal, color: "R" });
    s = act(s, { type: "activate", player: 0, iid: emry, ability: 0, targets: [{ kind: "card", iid: petal }] });
    s = passAll(s);
    s = act(s, { type: "cast", player: 0, iid: petal });
    s = passAll(s);
    expect(s.pending).toBeNull();
    expect(s.cards[petal].zone).toBe("battlefield");
    expect(s.players[0].hand.length).toBe(hand0 + 1); // Jhoira
    expect(s.loopOffer).toBeDefined();

    s = act(s, { type: "repeatLoop", player: 0, times: 10 });
    expect(s.players[0].hand.length).toBe(hand0 + 11);
    expect(s.players[0].manaPool.R).toBe(11);
    expect(Object.values(s.cards).filter((c) => c.isToken && c.name === "Myr" && c.zone === "battlefield").length).toBe(11);
    expect(s.players[0].life).toBeGreaterThan(life0);
    expect(s.cards[petal].zone).toBe("battlefield");
  });
});

describe("outils manuels", () => {
  it("ajoute ou retire plusieurs marqueurs d'un coup", () => {
    let s = ready();
    const elf = take(s, 0, "Llanowar Elves");
    s = act(s, { type: "manualCounter", player: 0, iid: elf, counter: "+1/+1", delta: 7 });
    expect(s.cards[elf].counters["+1/+1"]).toBe(7);
    expect(s.log.at(-1)?.text).toContain("7 marqueurs +1/+1");
    s = act(s, { type: "manualCounter", player: 0, iid: elf, counter: "+1/+1", delta: -10 });
    expect(s.cards[elf].counters["+1/+1"]).toBe(0);
    expect(s.log.at(-1)?.text).toContain("retire 7 marqueurs");
  });

  it("ajoute du mana à la réserve d'un joueur", () => {
    let s = ready();
    s = act(s, { type: "manualMana", player: 0, target: 0, color: "G", amount: 5 });
    expect(s.players[0].manaPool.G).toBe(5);
    s = act(s, { type: "manualMana", player: 0, target: 1, color: "C", amount: 2 });
    expect(s.players[1].manaPool.C).toBe(2);
    expect(() => act(s, { type: "manualMana", player: 0, target: 0, color: "R", amount: 0 })).toThrow();
  });
});

describe("boucles : capacités limitées par tour", () => {
  it("ne propose pas de boucle après une capacité de loyauté (Koth + Montagne)", () => {
    const deck = { name: "K", commanders: ["The First Sliver"], cards: [{ name: "Mountain", count: 40 }, { name: "Koth of the Hammer", count: 1 }] };
    let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: foe }], "duel", 5);
    s = act(s, { type: "keep", player: s.pending!.player });
    s = act(s, { type: "keep", player: s.pending!.player });
    let guard = 60;
    while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    const koth = take(s, 0, "Koth of the Hammer");
    const mtn = take(s, 0, "Mountain");
    s.cards[koth].counters.loyalty = 4;
    s = act(s, { type: "tapForMana", player: 0, iid: mtn, color: "R" });
    s = act(s, { type: "activate", player: 0, iid: koth, ability: 0, targets: [{ kind: "card", iid: mtn }] });
    let g = 10;
    while (s.stack.length && g-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[mtn].tapped).toBe(false);
    expect(s.loopOffer).toBeUndefined();
  });
});
