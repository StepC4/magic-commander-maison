import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;

function deck(commander: string, list: [string, number][]) {
  return { name: commander, commanders: [commander], cards: list.map(([name, count]) => ({ name, count })) };
}

const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const mixed = deck("Bristly Bill, Spine Sower", [
  ["Forest", 30],
  ["Mountain", 5],
  ["Wooded Foothills", 1],
  ["Stomping Ground", 1],
  ["Shadowspear", 1],
  ["Muscle Sliver", 2],
  ["Mulldrifter", 1],
  ["Scavenging Ooze", 1],
]);
const red = deck("The Ur-Dragon", [["Mountain", 40]]);

/** Partie démarrée, Alice (0) en phase principale de son tour. */
function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: mixed }, { name: "Bob", deck: red }], "duel", 7);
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

function take(s: GameState, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && (c.zone === "library" || c.zone === "hand"))!;
  const from = inst.zone === "library" ? s.players[0].library : s.players[0].hand;
  const p = s.players[0];
  from.splice(from.indexOf(inst.iid), 1);
  inst.zone = to;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Résout la pile en faisant passer tout le monde. */
function resolveAll(s: GameState): GameState {
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

describe("capacités activées", () => {
  it("une fetchland cherche un terrain et coûte 1 PV", () => {
    let s = ready();
    const fetch = take(s, "Wooded Foothills", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: fetch, ability: 0 });
    expect(s.players[0].life).toBe(19);
    expect(s.cards[fetch].zone).toBe("graveyard");
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("search");
    if (s.pending?.kind !== "search") return;
    const mountain = s.pending.options.find((i) => s.cards[i].name === "Mountain")!;
    expect(s.pending.options.every((i) => ["Mountain", "Forest", "Stomping Ground"].includes(s.cards[i].name))).toBe(true);
    s = act(s, { type: "choose", player: 0, iids: [mountain] });
    expect(s.cards[mountain].zone).toBe("battlefield");
    expect(s.cards[mountain].tapped).toBe(false);
  });

  it("un shockland trouvé par une fetchland demande de payer 2 PV", () => {
    let s = ready();
    const fetch = take(s, "Wooded Foothills", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: fetch, ability: 0 });
    s = resolveAll(s);
    if (s.pending?.kind !== "search") throw new Error("recherche attendue");
    const shock = s.pending.options.find((i) => s.cards[i].name === "Stomping Ground")!;
    s = act(s, { type: "choose", player: 0, iids: [shock] });
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.cards[shock].tapped).toBe(false);
    expect(s.players[0].life).toBe(17); // 1 PV pour la fetch, 2 pour le shockland
  });

  it("un équipement s'attache et donne ses bonus", () => {
    let s = ready();
    const spear = take(s, "Shadowspear", "battlefield");
    const ooze = take(s, "Scavenging Ooze", "battlefield");
    const base = power(cards, s, s.cards[ooze]);
    s.players[0].manaPool.C = 2;
    s = act(s, { type: "activate", player: 0, iid: spear, ability: 0, targets: [{ kind: "card", iid: ooze }] });
    s = resolveAll(s);
    expect(s.cards[spear].attachedTo).toBe(ooze);
    expect(power(cards, s, s.cards[ooze])).toBe(base + 1);
    expect(hasKeyword(cards, s, s.cards[ooze], "Trample")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[ooze], "Lifelink")).toBe(true);
  });
});

describe("arrivée sur le champ de bataille", () => {
  it("un shockland demande de payer 2 PV", () => {
    let s = ready();
    const land = take(s, "Stomping Ground", "hand");
    s = act(s, { type: "playLand", player: 0, iid: land });
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.players[0].life).toBe(18);
    expect(s.cards[land].tapped).toBe(false);
  });

  it("un shockland arrive engagé si on refuse", () => {
    let s = ready();
    const land = take(s, "Stomping Ground", "hand");
    s = act(s, { type: "playLand", player: 0, iid: land });
    s = act(s, { type: "choose", player: 0, yes: false });
    expect(s.players[0].life).toBe(20);
    expect(s.cards[land].tapped).toBe(true);
  });

  it("Mulldrifter fait piocher deux cartes en arrivant", () => {
    let s = ready();
    const md = take(s, "Mulldrifter", "hand");
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.C = 4;
    const hand = s.players[0].hand.length;
    s = act(s, { type: "cast", player: 0, iid: md });
    s = resolveAll(s); // le sort
    s = resolveAll(s); // le déclenchement
    expect(s.cards[md].zone).toBe("battlefield");
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
  });
});

describe("effets continus", () => {
  it("les slivers se renforcent entre eux", () => {
    const s = ready();
    const a = take(s, "Muscle Sliver", "battlefield");
    expect(power(cards, s, s.cards[a])).toBe(2);
    const b = take(s, "Muscle Sliver", "battlefield");
    expect(power(cards, s, s.cards[a])).toBe(3);
    expect(toughness(cards, s, s.cards[b])).toBe(3);
  });
});
