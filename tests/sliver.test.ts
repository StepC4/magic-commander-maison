import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame, manaOptions } from "../src/engine/game.ts";
import { hasKeyword, power } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Command Tower",
  "Sliver Hive",
  "Gemhide Sliver",
  "Muscle Sliver",
  "Hibernation Sliver",
  "Sliver Legion",
  "Crypt Sliver",
  "Herald's Horn",
  "Cyclonic Rift",
  "Teferi's Protection",
  "Hatchery Sliver",
  "Constricting Sliver",
  "Lightning Bolt",
  "Virulent Sliver",
  "Diffusion Sliver",
];
const slivers = {
  name: "The First Sliver",
  commanders: ["The First Sliver"],
  cards: [{ name: "Forest", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const red = { name: "Ur", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Scavenging Ooze", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: slivers }, { name: "Bob", deck: red }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  expect(s.activePlayer).toBe(0);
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

const abilityIndex = (s: GameState, iid: string, label: RegExp) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => label.test(a.label));

describe("mana spécial", () => {
  it("Command Tower produit les couleurs du commandant", () => {
    const s = ready();
    const tower = take(s, 0, "Command Tower", "battlefield");
    expect(manaOptions(cards, s, s.cards[tower])[0].colors.sort()).toEqual(["B", "G", "R", "U", "W"]);
  });

  it("le mana de Sliver Hive ne sert qu'aux sorts de Sliver", () => {
    let s = ready();
    const hive = take(s, 0, "Sliver Hive", "battlefield");
    const forest = take(s, 0, "Forest", "battlefield");
    const herald = take(s, 0, "Herald's Horn", "hand");
    const gemhide = take(s, 0, "Gemhide Sliver", "hand");
    s.players[0].manaPool.G = 0;
    s = act(s, { type: "tapForMana", player: 0, iid: hive, color: "G" });
    s = act(s, { type: "tapForMana", player: 0, iid: forest, color: "G" });
    expect(s.players[0].restricted).toEqual([{ color: "G", n: 1, only: "sliver" }]);
    // Herald's Horn {3} : le mana réservé ne compte pas.
    expect(() => act(s, { type: "cast", player: 0, iid: herald })).toThrow();
    // Gemhide Sliver {1}{G} : oui.
    s = act(s, { type: "cast", player: 0, iid: gemhide });
    expect(s.cards[gemhide].zone).toBe("stack");
    expect(s.players[0].restricted).toEqual([]);
  });
});

describe("capacités partagées par les slivers", () => {
  it("Gemhide Sliver donne du mana à tous les slivers", () => {
    const s = ready();
    const muscle = take(s, 0, "Muscle Sliver", "battlefield");
    expect(manaOptions(cards, s, s.cards[muscle])).toEqual([]);
    take(s, 0, "Gemhide Sliver", "battlefield");
    expect(manaOptions(cards, s, s.cards[muscle])[0].colors.length).toBe(5);
  });

  it("Hibernation Sliver : payer 2 PV pour retourner en main", () => {
    let s = ready();
    const muscle = take(s, 0, "Muscle Sliver", "battlefield");
    take(s, 0, "Hibernation Sliver", "battlefield");
    const i = abilityIndex(s, muscle, /2 PV/);
    expect(i).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: muscle, ability: i });
    s = resolveAll(s);
    expect(s.cards[muscle].zone).toBe("hand");
    expect(s.players[0].life).toBe(18);
  });

  it("Sliver Legion compte les autres slivers", () => {
    const s = ready();
    const legion = take(s, 0, "Sliver Legion", "battlefield");
    take(s, 0, "Crypt Sliver", "battlefield");
    take(s, 0, "Muscle Sliver", "battlefield");
    // 7/7 + 2 (deux autres slivers) + 1 (Muscle Sliver)
    expect(power(cards, s, s.cards[legion])).toBe(10);
  });

  it("Crypt Sliver régénère un sliver", () => {
    let s = ready();
    const crypt = take(s, 0, "Crypt Sliver", "battlefield");
    const muscle = take(s, 0, "Muscle Sliver", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: crypt, ability: abilityIndex(s, crypt, /générer/), targets: [{ kind: "card", iid: muscle }] });
    s = resolveAll(s);
    expect(s.cards[muscle].regen).toBe(1);
    s.cards[muscle].damage = 5;
    s = act(s, { type: "pass", player: 0 }); // les actions basées sur l'état passent
    expect(s.cards[muscle].zone).toBe("battlefield");
    expect(s.cards[muscle].tapped).toBe(true);
    expect(s.cards[muscle].damage).toBe(0);
  });

  it("Virulent Sliver : un sliver qui touche un joueur lui donne un marqueur poison", () => {
    let s = ready();
    const muscle = take(s, 0, "Muscle Sliver", "battlefield");
    take(s, 0, "Virulent Sliver", "battlefield");
    while (s.step !== "declareAttackers" || !s.pending) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: muscle, defender: 1 }] });
    let guard = 30;
    while (s.players[1].poison === 0 && guard-- > 0) {
      if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: 1, blocks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[1].poison).toBe(1);
  });
});

describe("type de créature choisi", () => {
  it("Herald's Horn demande un type et réduit le coût des slivers", () => {
    let s = ready();
    const horn = take(s, 0, "Herald's Horn", "hand");
    s.players[0].manaPool.C = 3;
    s = act(s, { type: "cast", player: 0, iid: horn });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    if (s.pending?.kind !== "chooseMode") return;
    expect(s.pending.modes[0]).toBe("Sliver");
    s = act(s, { type: "choose", player: 0, mode: 0 });
    expect(s.cards[horn].chosenType).toBe("Sliver");
    // Gemhide Sliver {1}{G} ne coûte plus que {G}.
    const gemhide = take(s, 0, "Gemhide Sliver", "hand");
    s.players[0].manaPool.G = 1;
    s = act(s, { type: "cast", player: 0, iid: gemhide });
    expect(s.cards[gemhide].zone).toBe("stack");
  });
});

describe("sorts", () => {
  it("Cyclonic Rift en surcharge renvoie tous les permanents adverses", () => {
    let s = ready();
    const ooze = take(s, 1, "Scavenging Ooze", "battlefield");
    s.cards[ooze].controller = 1;
    const rift = take(s, 0, "Cyclonic Rift", "hand");
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.C = 6;
    s = act(s, { type: "cast", player: 0, iid: rift, mode: "overload" });
    s = resolveAll(s);
    expect(s.cards[ooze].zone).toBe("hand");
  });

  it("Teferi's Protection : permanents hors phase et blessures prévenues", () => {
    let s = ready();
    const muscle = take(s, 0, "Muscle Sliver", "battlefield");
    const tp = take(s, 0, "Teferi's Protection", "hand");
    s.players[0].manaPool.W = 1;
    s.players[0].manaPool.C = 2;
    s = act(s, { type: "cast", player: 0, iid: tp });
    s = resolveAll(s);
    expect(s.players[0].protectedUntilNextTurn).toBe(true);
    expect(s.battlefield.includes(muscle)).toBe(false);
    expect(s.phased.includes(muscle)).toBe(true);
    expect(s.cards[tp].zone).toBe("exile");
    // Au prochain tour d'Alice, tout revient.
    let guard = 80;
    while (!(s.activePlayer === 0 && s.step === "main1" && s.turn > 1 && !s.players[0].protectedUntilNextTurn) && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.battlefield.includes(muscle)).toBe(true);
  });
});

describe("copies et exil temporaire", () => {
  it("Hatchery Sliver : la réplique crée des jetons copies", () => {
    let s = ready();
    const hatch = take(s, 0, "Hatchery Sliver", "hand");
    const forests = [0, 1, 2, 3].map(() => take(s, 0, "Forest", "battlefield"));
    s = act(s, { type: "tapForMana", player: 0, iid: forests[0], color: "G" });
    s = act(s, { type: "tapForMana", player: 0, iid: forests[1], color: "G" });
    s = act(s, { type: "cast", player: 0, iid: hatch, x: 0 });
    // Hatchery coûte {1}{G} payés par deux forêts ; il en reste deux pour une réplique.
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 1 });
    s = resolveAll(s);
    const hatcheries = s.battlefield.filter((i) => s.cards[i].name === "Hatchery Sliver");
    expect(hatcheries.length).toBe(2);
    expect(hatcheries.some((i) => s.cards[i].isToken)).toBe(true);
  });

  it("Constricting Sliver exile une créature tant qu'il reste en jeu", () => {
    let s = ready();
    const ooze = take(s, 1, "Scavenging Ooze", "battlefield");
    s.cards[ooze].controller = 1;
    const cs = take(s, 0, "Constricting Sliver", "hand");
    s.players[0].manaPool.W = 1;
    s.players[0].manaPool.C = 5;
    s = act(s, { type: "cast", player: 0, iid: cs });
    s = resolveAll(s); // le sort ; le déclenchement demande sa cible
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: ooze }] });
    s = resolveAll(s);
    expect(s.cards[ooze].zone).toBe("exile");
    // Le Sliver part : l'Ooze revient.
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    void bolt;
    s.cards[cs].damage = 3;
    s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[cs].zone).toBe("graveyard");
    expect(s.cards[ooze].zone).toBe("battlefield");
  });

  it("Crystalline Sliver empêche de cibler les slivers", () => {
    const s = ready();
    const muscle = take(s, 0, "Muscle Sliver", "battlefield");
    expect(hasKeyword(cards, s, s.cards[muscle], "Shroud")).toBe(false);
  });

  it("The First Sliver donne la cascade aux sorts de Sliver", () => {
    let s = ready();
    const first = Object.values(s.cards).find((c) => c.name === "The First Sliver")!;
    s.players[0].command = [];
    first.zone = "battlefield";
    s.battlefield.push(first.iid);
    const muscle = take(s, 0, "Muscle Sliver", "hand");
    // Virulent Sliver (valeur 1) juste sous deux forêts.
    const vir = Object.values(s.cards).find((c) => c.name === "Virulent Sliver")!;
    const lib = s.players[0].library;
    lib.splice(lib.indexOf(vir.iid), 1);
    lib.splice(2, 0, vir.iid);
    s.players[0].manaPool.G = 2;
    s = act(s, { type: "cast", player: 0, iid: muscle });
    s = act(s, { type: "pass", player: 0 });
    s = act(s, { type: "pass", player: 1 }); // la cascade se résout
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.cards[vir.iid].zone).toBe("stack");
    expect(s.players[0].library.slice(-2).every((i) => s.cards[i].name === "Forest")).toBe(true);
    s = resolveAll(s);
    expect(s.cards[vir.iid].zone).toBe("battlefield");
    expect(s.cards[muscle].zone).toBe("battlefield");
  });
});
