import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame, manaOptions } from "../src/engine/game.ts";
import { canBlock, power } from "../src/engine/characteristics.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Cathartic Reunion",
  "Big Score",
  "Blood Moon",
  "Gauntlet of Power",
  "Mishra, Excavation Prodigy",
  "Steel Hellkite",
  "Bosh, Iron Golem",
  "Koth of the Hammer",
  "Ugin, the Spirit Dragon",
  "Scrap Mastery",
  "Mirrex",
  "Sundering Titan",
  "Darksteel Forge",
  "Den of the Bugbear",
  "Wurmcoil Engine",
  "Mind Stone",
  "Solemn Simulacrum",
  "Trash for Treasure",
  "Myr Retriever",
  "Cityscape Leveler",
  "Blasphemous Act",
  "Scuttling Doom Engine",
];
const daretti = {
  name: "Daretti",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 30 }, { name: "Forest", count: 5 }, { name: "Island", count: 5 }, { name: "Stomping Ground", count: 1 }, { name: "Lightning Bolt", count: 1 }, { name: "Goldspan Dragon", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: daretti }, { name: "Bob", deck: foe }], "duel", 7);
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

function fight(s: GameState, attacks: Attack[], blocks: Block[] = []): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks });
  while (s.step !== "main2" && guard-- > 0) {
    if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const handOf = (s: GameState, p: number) => s.players[p].hand;

describe("Daretti, Scrap Savant", () => {
  it("Cathartic Reunion : défausser deux cartes en coût supplémentaire, puis piocher trois", () => {
    let s = ready();
    const cr = take(s, 0, "Cathartic Reunion", "hand");
    const [a, b] = handOf(s, 0).filter((i) => i !== cr);
    const size = s.players[0].hand.length;
    s.players[0].manaPool.R = 2;
    expect(() => act(s, { type: "cast", player: 0, iid: cr, costChoices: [a] })).toThrow();
    s = act(s, { type: "cast", player: 0, iid: cr, costChoices: [a, b] });
    expect(s.cards[a].zone).toBe("graveyard");
    s = resolveAll(s);
    expect(s.players[0].hand.length).toBe(size - 3 + 3);
  });

  it("Blood Moon : les terrains non-base ne produisent que du rouge", () => {
    const s = ready();
    take(s, 0, "Blood Moon", "battlefield");
    const sg = take(s, 1, "Stomping Ground", "battlefield");
    expect(manaOptions(cards, s, s.cards[sg])).toEqual([{ colors: ["R"], amount: 1 }]);
  });

  it("Gauntlet of Power : +1/+1 aux créatures rouges et un mana de plus par Montagne", () => {
    let s = ready();
    const g = take(s, 0, "Gauntlet of Power", "battlefield");
    s.cards[g].chosenColor = "R";
    const m = take(s, 0, "Mountain", "battlefield");
    const mishra = take(s, 0, "Mishra, Excavation Prodigy", "battlefield");
    expect(power(cards, s, s.cards[mishra])).toBe(3);
    s = act(s, { type: "tapForMana", player: 0, iid: m, color: "R" });
    expect(s.players[0].manaPool.R).toBe(2);
  });

  it("Mishra : se défausser d'un artefact ajoute {R}{R} une fois par tour", () => {
    let s = ready();
    const mishra = take(s, 0, "Mishra, Excavation Prodigy", "battlefield");
    const stone = take(s, 0, "Mind Stone", "hand");
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "activate", player: 0, iid: mishra, ability: 0, costChoices: [stone] });
    s = resolveAll(s);
    expect(s.players[0].manaPool.R).toBe(2);
  });

  it("Steel Hellkite détruit les permanents de valeur X du joueur blessé", () => {
    let s = ready();
    const hk = take(s, 0, "Steel Hellkite", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    void bolt;
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.cards[dragon].tapped = true;
    s = fight(s, [{ attacker: hk, defender: 1 }]);
    expect(s.cards[hk].activations.hit1).toBe(1);
    s.players[0].manaPool.C = 5;
    s = act(s, { type: "activate", player: 0, iid: hk, ability: 1, x: 5 });
    s = resolveAll(s);
    expect(s.cards[dragon].zone).toBe("graveyard");
  });

  it("Bosh inflige des blessures égales à la valeur de mana de l'artefact sacrifié", () => {
    let s = ready();
    const bosh = take(s, 0, "Bosh, Iron Golem", "battlefield");
    const wc = take(s, 0, "Wurmcoil Engine", "battlefield");
    s.players[0].manaPool.R = 4;
    const life = s.players[1].life;
    s = act(s, { type: "activate", player: 0, iid: bosh, ability: 0, costChoices: [wc], targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(life - 6);
  });

  it("Koth : l'emblème donne « {T} : 1 blessure » aux Montagnes", () => {
    let s = ready();
    const koth = take(s, 0, "Koth of the Hammer", "battlefield");
    s.cards[koth].counters.loyalty = 5;
    const m = take(s, 0, "Mountain", "battlefield");
    s = resolveAll(act(s, { type: "activate", player: 0, iid: koth, ability: 2 }));
    expect(s.players[0].emblems).toContain("koth");
    const abs = activatedAbilities(cards, s, s.cards[m]);
    const life = s.players[1].life;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: m, ability: abs.length - 1, targets: [{ kind: "player", player: 1 }] }));
    expect(s.players[1].life).toBe(life - 1);
  });

  it("Ugin, the Spirit Dragon −X exile les permanents de couleur", () => {
    let s = ready();
    const ugin = take(s, 0, "Ugin, the Spirit Dragon", "battlefield");
    s.cards[ugin].counters.loyalty = 7;
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const ws = take(s, 0, "Mind Stone", "battlefield");
    s = resolveAll(act(s, { type: "activate", player: 0, iid: ugin, ability: 1 }));
    s = act(s, { type: "choose", player: 0, mode: 5 });
    expect(s.cards[dragon].zone).toBe("exile");
    expect(s.cards[ws].zone).toBe("battlefield");
    expect(s.cards[ugin].counters.loyalty).toBe(2);
  });

  it("Scrap Mastery échange les artefacts du champ de bataille et du cimetière", () => {
    let s = ready();
    const stone = take(s, 0, "Mind Stone", "battlefield");
    const wc = take(s, 0, "Wurmcoil Engine", "graveyard");
    const sm = take(s, 0, "Scrap Mastery", "hand");
    s.players[0].manaPool.R = 5;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: sm }));
    expect(s.cards[stone].zone).toBe("graveyard");
    expect(s.cards[wc].zone).toBe("battlefield");
  });

  it("Mirrex : un mana de n'importe quelle couleur le tour où il arrive ; ses Mites ne bloquent pas", () => {
    let s = ready();
    const mx = take(s, 0, "Mirrex", "battlefield");
    s.cards[mx].enteredTurn = s.turn;
    expect(manaOptions(cards, s, s.cards[mx]).some((a) => a.colors.includes("G"))).toBe(true);
    s.players[0].manaPool.C = 3;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: mx, ability: 0 }));
    const mite = s.battlefield.find((i) => s.cards[i].name === "Phyrexian Mite")!;
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    expect(canBlock(cards, s, s.cards[mite], s.cards[dragon])).toBe(false);
  });

  it("Sundering Titan détruit un terrain de chaque type de base", () => {
    let s = ready();
    const forest = take(s, 1, "Forest", "battlefield");
    const island = take(s, 1, "Island", "battlefield");
    const t = take(s, 0, "Sundering Titan", "hand");
    s.players[0].manaPool.C = 8;
    s = act(s, { type: "cast", player: 0, iid: t });
    let guard = 20;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: 0, iids: [s.pending.options[0]] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[forest].zone).toBe("graveyard");
    expect(s.cards[island].zone).toBe("graveyard");
  });

  it("Darksteel Forge rend tes artefacts indestructibles ; Blasphemous Act coûte moins cher", () => {
    let s = ready();
    take(s, 0, "Darksteel Forge", "battlefield");
    const wc = take(s, 0, "Wurmcoil Engine", "battlefield");
    const ba = take(s, 0, "Blasphemous Act", "hand");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.players[0].manaPool.R = 7; // 9 - 2 créatures
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ba }));
    expect(s.cards[wc].zone).toBe("battlefield");
    expect(s.cards[dragon].zone).toBe("graveyard");
  });

  it("Trash for Treasure : sacrifier un artefact pour en ramener un", () => {
    let s = ready();
    const stone = take(s, 0, "Mind Stone", "battlefield");
    const wc = take(s, 0, "Wurmcoil Engine", "graveyard");
    const tt = take(s, 0, "Trash for Treasure", "hand");
    s.players[0].manaPool.R = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: tt, costChoices: [stone], targets: [{ kind: "card", iid: wc }] }));
    expect(s.cards[stone].zone).toBe("graveyard");
    expect(s.cards[wc].zone).toBe("battlefield");
  });

  it("Den of the Bugbear animé crée un Gobelin attaquant", () => {
    let s = ready();
    const den = take(s, 0, "Den of the Bugbear", "battlefield");
    s.players[0].manaPool.R = 4;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: den, ability: 0 }));
    expect(s.cards[den].animated?.power).toBe(3);
    const life = s.players[1].life;
    s = fight(s, [{ attacker: den, defender: 1 }]);
    expect(s.players[1].life).toBe(life - 4);
  });

  it("Cityscape Leveler : en le lançant, détruit un permanent et son contrôleur crée un Powerstone", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const cl = take(s, 0, "Cityscape Leveler", "hand");
    s.players[0].manaPool.C = 8;
    s = act(s, { type: "cast", player: 0, iid: cl });
    let guard = 20;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: 0, iids: [dragon] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[dragon].zone).toBe("graveyard");
    const ps = s.battlefield.find((i) => s.cards[i].name === "Powerstone" && s.cards[i].controller === 1)!;
    expect(s.cards[ps].tapped).toBe(true);
    expect(manaOptions(cards, s, s.cards[ps])).toEqual([{ colors: ["C"], amount: 1, only: "powerstone" }]);
  });

  it("Scuttling Doom Engine inflige 6 blessures à un adversaire en mourant", () => {
    let s = ready();
    const sde = take(s, 0, "Scuttling Doom Engine", "battlefield");
    const life = s.players[1].life;
    s = act(s, { type: "manualMove", player: 0, iid: sde, to: "graveyard" });
    let guard = 10;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[1].life).toBe(life - 6);
  });
});
