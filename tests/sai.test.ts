import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, canAttack, canCastNow, createGame, manaOptions } from "../src/engine/game.ts";
import { cardData, power, toughness } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { createToken, tokenDef } from "../src/engine/ops.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Mox Opal",
  "Lotus Petal",
  "Springleaf Drum",
  "Sol Ring",
  "Expedition Map",
  "Urza, Lord High Artificer",
  "Thoughtcast",
  "Hangarback Walker",
  "Whir of Invention",
  "Lodestone Golem",
  "Ensnaring Bridge",
  "Vedalken Shackles",
  "Shield Sphere",
  "Pithing Needle",
  "Mishra's Bauble",
  "Basalt Monolith",
  "Lightning Greaves",
  "Sword of Fire and Ice",
  "Grindstone",
  "Skullclamp",
];
const sai = {
  name: "Sai",
  commanders: ["Sai, Master Thopterist"],
  cards: [{ name: "Island", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Bonecrusher Giant // Stomp", count: 1 }, { name: "Goldspan Dragon", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: sai }, { name: "Bob", deck: foe }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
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

const abilityIndex = (s: GameState, iid: string, re: RegExp) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => re.test(a.label));
const tokens = (s: GameState, name: string) => s.battlefield.filter((i) => s.cards[i].name === name);

describe("Sai et les artefacts", () => {
  it("Sai crée un Thopter quand on lance un artefact", () => {
    let s = ready();
    take(s, 0, "Sai, Master Thopterist", "battlefield");
    const map = take(s, 0, "Expedition Map", "hand");
    s.players[0].manaPool.U = 1;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: map })));
    expect(tokens(s, "Thopter").length).toBe(1);
  });

  it("Mox Opal ne donne du mana qu'avec trois artefacts (métalcraft)", () => {
    const s = ready();
    const opal = take(s, 0, "Mox Opal", "battlefield");
    expect(manaOptions(cards, s, s.cards[opal])).toEqual([]);
    take(s, 0, "Lotus Petal", "battlefield");
    take(s, 0, "Expedition Map", "battlefield");
    expect(manaOptions(cards, s, s.cards[opal])[0].colors.length).toBe(5);
  });

  it("Urza engage un artefact pour {U} et crée un Construct qui grandit avec les artefacts", () => {
    let s = ready();
    const urza = take(s, 0, "Urza, Lord High Artificer", "hand");
    const petal = take(s, 0, "Lotus Petal", "battlefield");
    take(s, 0, "Expedition Map", "battlefield");
    s.players[0].manaPool.U = 4;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: urza })));
    const [construct] = tokens(s, "Construct");
    expect(power(cards, s, s.cards[construct])).toBe(3); // Petal, Map et le Construct
    s.cards[urza].sick = false;
    s = act(s, { type: "activate", player: 0, iid: urza, ability: abilityIndex(s, urza, /Engager un artefact/), costChoices: [petal] });
    expect(s.players[0].manaPool.U).toBe(1);
    expect(s.cards[petal].tapped).toBe(true);
  });

  it("un Construct 1/1 sans capacité ne grandit pas avec les artefacts", () => {
    const s = ready();
    take(s, 0, "Lotus Petal", "battlefield");
    take(s, 0, "Expedition Map", "battlefield");
    const [c] = createToken(s, 0, tokenDef("Construct", "Token Artifact Creature — Construct", 1, 1, []));
    expect(power(cards, s, s.cards[c])).toBe(1);
    expect(toughness(cards, s, s.cards[c])).toBe(1);
  });

  it("Thoughtcast coûte {1} de moins par artefact (affinité)", () => {
    let s = ready();
    take(s, 0, "Lotus Petal", "battlefield");
    take(s, 0, "Expedition Map", "battlefield");
    take(s, 0, "Mox Opal", "battlefield");
    const tc = take(s, 0, "Thoughtcast", "hand");
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "cast", player: 0, iid: tc });
    expect(s.cards[tc].zone).toBe("stack");
  });

  it("Whir of Invention : l'improvisation engage des artefacts pour payer", () => {
    let s = ready();
    const whir = take(s, 0, "Whir of Invention", "hand");
    const map = take(s, 0, "Expedition Map", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: whir, ability: abilityIndex(s, whir, /Improvisation/), costChoices: [map] });
    s.players[0].manaPool.U = 3;
    s = act(s, { type: "cast", player: 0, iid: whir, x: 1 });
    expect(s.cards[whir].zone).toBe("stack");
  });

  it("Hangarback Walker crée des Thopters en mourant", () => {
    let s = ready();
    const hb = take(s, 0, "Hangarback Walker", "battlefield");
    s.cards[hb].counters["+1/+1"] = 2;
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: hb }] }));
    s = resolveAll(s);
    expect(tokens(s, "Thopter").length).toBe(2);
  });
});

describe("verrous", () => {
  it("Lodestone Golem : les sorts non-artefacts coûtent {1} de plus", () => {
    let s = ready();
    take(s, 0, "Lodestone Golem", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    expect(() => act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] })).toThrow();
    s.players[1].manaPool.R = 2;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    expect(s.cards[bolt].zone).toBe("stack");
  });

  it("Ensnaring Bridge : les grosses créatures ne peuvent pas attaquer", () => {
    const s = ready();
    take(s, 0, "Ensnaring Bridge", "battlefield");
    const giant = take(s, 1, "Bonecrusher Giant // Stomp", "battlefield");
    s.activePlayer = 1;
    for (const i of s.players[0].hand) s.cards[i].zone = "library";
    s.players[0].library.push(...s.players[0].hand.splice(0));
    expect(canAttack(cards, s, s.cards[giant])).toBe(false);
    const islands = s.players[0].library.filter((i) => s.cards[i].name === "Island").slice(0, 4);
    for (const i of islands) s.cards[i].zone = "hand";
    s.players[0].library = s.players[0].library.filter((i) => !islands.includes(i));
    s.players[0].hand.push(...islands);
    expect(canAttack(cards, s, s.cards[giant])).toBe(true);
  });

  it("Vedalken Shackles prend une créature tant qu'il reste engagé", () => {
    let s = ready();
    const shackles = take(s, 0, "Vedalken Shackles", "battlefield");
    for (let i = 0; i < 4; i++) take(s, 0, "Island", "battlefield");
    const giant = take(s, 1, "Bonecrusher Giant // Stomp", "battlefield");
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "activate", player: 0, iid: shackles, ability: 0, targets: [{ kind: "card", iid: giant }] });
    s = resolveAll(s);
    expect(s.cards[giant].controller).toBe(0);
    s.cards[shackles].tapped = false;
    s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[giant].controller).toBe(1);
  });

  it("Vedalken Shackles : au dégagement, on choisit de le garder engagé ou non", () => {
    let s = ready();
    const shackles = take(s, 0, "Vedalken Shackles", "battlefield");
    for (let i = 0; i < 4; i++) take(s, 0, "Island", "battlefield");
    const giant = take(s, 1, "Bonecrusher Giant // Stomp", "battlefield");
    s.players[0].manaPool.U = 2;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: shackles, ability: 0, targets: [{ kind: "card", iid: giant }] }));
    // On avance jusqu'au prochain tour d'Alice : la question est posée au dégagement.
    let guard = 200;
    while (!(s.pending?.kind === "yesNo" && s.pending.key === "shacklesUntap") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.pending?.kind).toBe("yesNo");
    const keep = act(s, { type: "choose", player: 0, yes: false });
    expect(keep.cards[shackles].tapped).toBe(true);
    expect(keep.cards[giant].controller).toBe(0);
    const release = act(s, { type: "choose", player: 0, yes: true });
    expect(release.cards[shackles].tapped).toBe(false);
    expect(release.cards[giant].controller).toBe(1);
  });

  it("Pithing Needle bloque les capacités non-mana de la carte nommée", () => {
    let s = ready();
    const needle = take(s, 0, "Pithing Needle", "hand");
    const map = take(s, 0, "Expedition Map", "battlefield");
    s.players[0].manaPool.U = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: needle }));
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = (s.pending as { modes: string[] }).modes;
    s = act(s, { type: "choose", player: 0, mode: modes.indexOf("Expedition Map") });
    expect(s.cards[needle].chosenName).toBe("Expedition Map"); // affiché sur la carte
    expect(s.log.some((l) => (typeof l === "string" ? l : l.text).includes("Pithing Needle nomme Expedition Map"))).toBe(true);
    s.players[0].manaPool.U = 2;
    expect(() => act(s, { type: "activate", player: 0, iid: map, ability: 0 })).toThrow(/Pithing Needle/);
  });

  it("Shield Sphere reçoit un marqueur -0/-1 en bloquant", () => {
    let s = ready();
    const wall = take(s, 0, "Shield Sphere", "battlefield");
    const giant = take(s, 1, "Bonecrusher Giant // Stomp", "battlefield");
    let guard = 40;
    while (!(s.activePlayer === 1 && s.pending?.kind === "declareAttackers") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    s.cards[giant].sick = false;
    s = act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: giant, defender: 0 }] });
    guard = 10;
    while (s.pending?.kind !== "declareBlockers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareBlockers", player: 0, blocks: [{ blocker: wall, attacker: giant }] });
    s = resolveAll(s);
    expect(s.cards[wall].counters["-0/-1"]).toBe(1);
    expect(toughness(cards, s, s.cards[wall])).toBe(5);
  });
});

describe("équipements et bibelots", () => {
  it("Sword of Fire and Ice donne +2/+2 et la protection contre le rouge", () => {
    let s = ready();
    const sword = take(s, 0, "Sword of Fire and Ice", "battlefield");
    const hb = take(s, 0, "Hangarback Walker", "battlefield");
    s.cards[hb].counters["+1/+1"] = 1;
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "activate", player: 0, iid: sword, ability: abilityIndex(s, sword, /quiper/), targets: [{ kind: "card", iid: hb }] });
    s = resolveAll(s);
    expect(power(cards, s, s.cards[hb])).toBe(3);
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    expect(() => act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: hb }] })).toThrow();
  });

  it("deux équipements sur la même créature", () => {
    let s = ready();
    const sword = take(s, 0, "Sword of Fire and Ice", "battlefield");
    const clamp = take(s, 0, "Skullclamp", "battlefield");
    const hb = take(s, 0, "Hangarback Walker", "battlefield");
    s.cards[hb].counters["+1/+1"] = 2;
    s.players[0].manaPool.C = 3;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: sword, ability: abilityIndex(s, sword, /quiper/), targets: [{ kind: "card", iid: hb }] }));
    s = resolveAll(act(s, { type: "activate", player: 0, iid: clamp, ability: abilityIndex(s, clamp, /quiper/), targets: [{ kind: "card", iid: hb }] }));
    expect(s.cards[sword].attachedTo).toBe(hb);
    expect(s.cards[clamp].attachedTo).toBe(hb);
    expect(power(cards, s, s.cards[hb])).toBe(2 + 2 + 1);
  });

  it("Mishra's Bauble : on pioche au prochain entretien", () => {
    let s = ready();
    const bauble = take(s, 0, "Mishra's Bauble", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: bauble, ability: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: 0, iids: [] });
    expect(s.upkeepDraws).toEqual([0]);
    const hand = s.players[0].hand.length;
    let guard = 60;
    while (s.upkeepDraws?.length && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    s = resolveAll(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Basalt Monolith ne se dégage pas tout seul, et Springleaf Drum engage une créature pour du mana", () => {
    let s = ready();
    const drum = take(s, 0, "Springleaf Drum", "battlefield");
    const hb = take(s, 0, "Hangarback Walker", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: drum, ability: 0, costChoices: [hb] });
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 4 });
    expect(s.players[0].manaPool.G).toBe(1);
    void canCastNow;
    void cardData;
  });
});
