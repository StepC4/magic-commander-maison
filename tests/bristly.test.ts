import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame, manaOptions } from "../src/engine/game.ts";
import { cardData, hasKeyword, power } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Hardened Scales",
  "Kalonian Hydra",
  "Walking Ballista",
  "Gilded Goose",
  "Sakura-Tribe Elder",
  "Ram Through",
  "Icetill Explorer",
  "Cankerbloom",
  "Earthbender Ascension",
  "Cathedral Acolyte",
  "Garruk, Primal Hunter",
  "Utopia Sprawl",
  "Lightning Bolt",
];
const bill = {
  name: "Bill",
  commanders: ["Bristly Bill, Spine Sower"],
  cards: [{ name: "Forest", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Bonecrusher Giant // Stomp", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: bill }, { name: "Bob", deck: foe }], "duel", 7);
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
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && (c.zone === "library" || c.zone === "hand" || c.zone === "command"))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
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
const handForest = (s: GameState) => s.players[0].hand.find((i) => s.cards[i].name === "Forest")!;

describe("Bristly Bill et les marqueurs", () => {
  it("atterrissage : le joueur choisit la créature qui reçoit le marqueur, Hardened Scales en ajoute un", () => {
    let s = ready();
    const bb = take(s, 0, "Bristly Bill, Spine Sower", "battlefield");
    take(s, 0, "Hardened Scales", "battlefield");
    s = act(s, { type: "playLand", player: 0, iid: handForest(s) });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: bb }] });
    s = resolveAll(s);
    expect(s.cards[bb].counters["+1/+1"]).toBe(2);
  });

  it("Bristly Bill double les marqueurs de toutes tes créatures", () => {
    let s = ready();
    const bb = take(s, 0, "Bristly Bill, Spine Sower", "battlefield");
    const elder = take(s, 0, "Sakura-Tribe Elder", "battlefield");
    s.cards[bb].counters["+1/+1"] = 2;
    s.cards[elder].counters["+1/+1"] = 3;
    s.players[0].manaPool.G = 5;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: bb, ability: abilityIndex(s, bb, /doubler/) }));
    expect(s.cards[bb].counters["+1/+1"]).toBe(4);
    expect(s.cards[elder].counters["+1/+1"]).toBe(6);
  });

  it("Walking Ballista retire un marqueur pour infliger 1 blessure à la cible choisie", () => {
    let s = ready();
    const wb = take(s, 0, "Walking Ballista", "battlefield");
    s.cards[wb].counters["+1/+1"] = 2;
    s = act(s, { type: "activate", player: 0, iid: wb, ability: abilityIndex(s, wb, /Retirer/), targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(19);
    expect(s.cards[wb].counters["+1/+1"]).toBe(1);
  });

  it("Cankerbloom prolifère : le joueur choisit les permanents", () => {
    let s = ready();
    const cb = take(s, 0, "Cankerbloom", "battlefield");
    const wb = take(s, 0, "Walking Ballista", "battlefield");
    s.cards[wb].counters["+1/+1"] = 1;
    s.players[0].manaPool.G = 1;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: cb, ability: abilityIndex(s, cb, /proliférer/) }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [wb] });
    expect(s.cards[wb].counters["+1/+1"]).toBe(2);
    expect(s.cards[cb].zone).toBe("graveyard");
  });
});

describe("terrains et mana", () => {
  it("Sakura-Tribe Elder se sacrifie pour chercher un terrain de base engagé", () => {
    let s = ready();
    const elder = take(s, 0, "Sakura-Tribe Elder", "battlefield");
    s = resolveAll(act(s, { type: "activate", player: 0, iid: elder, ability: 0 }));
    expect(s.pending?.kind).toBe("search");
    const pick = (s.pending as { options: string[] }).options[0];
    s = act(s, { type: "choose", player: 0, iids: [pick] });
    expect(s.cards[pick].zone).toBe("battlefield");
    expect(s.cards[pick].tapped).toBe(true);
    expect(s.cards[elder].zone).toBe("graveyard");
  });

  it("Icetill Explorer : jouer un terrain depuis le cimetière, et deux terrains par tour", () => {
    let s = ready();
    take(s, 0, "Icetill Explorer", "battlefield");
    s = act(s, { type: "playLand", player: 0, iid: handForest(s) });
    s = resolveAll(s);
    const graveForest = s.players[0].graveyard.find((i) => s.cards[i].name === "Forest") ?? take(s, 0, "Forest", "graveyard");
    s = act(s, { type: "playLand", player: 0, iid: graveForest });
    expect(s.cards[graveForest].zone).toBe("battlefield");
  });

  it("Gilded Goose crée une Nourriture et la sacrifie pour du mana", () => {
    let s = ready();
    const goose = take(s, 0, "Gilded Goose", "hand");
    s.players[0].manaPool.G = 1;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: goose })));
    const food = s.battlefield.find((i) => s.cards[i].name === "Food");
    expect(food).toBeDefined();
    s.cards[goose].sick = false;
    const idx = abilityIndex(s, goose, /sacrifier une Nourriture/);
    s = act(s, { type: "activate", player: 0, iid: goose, ability: idx, costChoices: [food!] });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 3 });
    expect(s.players[0].manaPool.R).toBe(1);
    expect(s.cards[food!]).toBeUndefined();
  });

  it("Utopia Sprawl : la Forêt enchantée donne un mana de plus de la couleur choisie", () => {
    let s = ready();
    const forest = take(s, 0, "Forest", "battlefield");
    const sprawl = take(s, 0, "Utopia Sprawl", "hand");
    s.players[0].manaPool.G = 1;
    s = act(s, { type: "cast", player: 0, iid: sprawl, targets: [{ kind: "card", iid: forest }] });
    s = resolveAll(s);
    s = act(s, { type: "choose", player: 0, mode: 1 });
    s = act(s, { type: "tapForMana", player: 0, iid: forest, color: "G" });
    expect(s.players[0].manaPool.G).toBe(1);
    expect(s.players[0].manaPool.U).toBe(1);
    void manaOptions;
  });
});

describe("combat et sorts", () => {
  it("Kalonian Hydra double ses marqueurs en attaquant", () => {
    let s = ready();
    const hydra = take(s, 0, "Kalonian Hydra", "battlefield");
    s.cards[hydra].counters["+1/+1"] = 4;
    let guard = 10;
    while (s.step !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: hydra, defender: 1 }] });
    s = resolveAll(s);
    expect(s.cards[hydra].counters["+1/+1"]).toBe(8);
  });

  it("Ram Through avec le piétinement : l'excédent va au contrôleur", () => {
    let s = ready();
    const hydra = take(s, 0, "Kalonian Hydra", "battlefield");
    s.cards[hydra].counters["+1/+1"] = 6;
    const giant = take(s, 1, "Bonecrusher Giant // Stomp", "battlefield");
    s.cards[giant].controller = 1;
    const rt = take(s, 0, "Ram Through", "hand");
    s.players[0].manaPool.G = 2;
    s = act(s, { type: "cast", player: 0, iid: rt, targets: [{ kind: "card", iid: hydra }, { kind: "card", iid: giant }] });
    s = resolveAll(s);
    expect(s.cards[giant].zone).toBe("graveyard");
    expect(s.players[1].life).toBe(17); // 6 - 3 d'endurance
  });

  it("ward : un sort adverse qui cible est contrecarré s'il ne paie pas", () => {
    let s = ready();
    take(s, 0, "Cathedral Acolyte", "battlefield");
    const wb = take(s, 0, "Walking Ballista", "battlefield");
    s.cards[wb].counters["+1/+1"] = 2;
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: wb }] });
    let guard = 10;
    while (!s.pending && s.stack.length && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 1, yes: false });
    s = resolveAll(s);
    expect(s.cards[bolt].zone).toBe("graveyard");
    expect(s.cards[wb].zone).toBe("battlefield");
  });

  it("Earthbender Ascension : un terrain devient une créature avec la célérité", () => {
    let s = ready();
    const forest = take(s, 0, "Forest", "battlefield");
    const asc = take(s, 0, "Earthbender Ascension", "hand");
    s.players[0].manaPool.G = 3;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: asc })));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [forest] });
    expect(power(cards, s, s.cards[forest])).toBe(2);
    expect(hasKeyword(cards, s, s.cards[forest], "Haste")).toBe(true);
    expect(cardData(cards, s.cards[forest]).typeLine).toContain("Creature");
  });

  it("Garruk crée une Bête 3/3", () => {
    let s = ready();
    const g = take(s, 0, "Garruk, Primal Hunter", "battlefield");
    s.cards[g].counters.loyalty = 3;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: g, ability: 0 }));
    expect(s.battlefield.some((i) => s.cards[i].name === "Beast")).toBe(true);
  });
});
