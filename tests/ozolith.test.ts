import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { aiDecide, quickChoice } from "../src/engine/ai.ts";
import "../src/engine/cards/index.ts";
import { destroy } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const deck = (cmd: string) => ({ name: "D", commanders: [cmd], cards: [{ name: "Forest", count: 40 }, { name: "The Ozolith", count: 1 }, { name: "Llanowar Elves", count: 1 }, { name: "Wood Elves", count: 1 }] });

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: deck("Bristly Bill, Spine Sower") }, { name: "Bob", deck: deck("Bristly Bill, Spine Sower") }], "duel", 5);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function put(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = "battlefield";
  inst.controller = player;
  inst.sick = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}

/** Passe jusqu'au déclenchement du début du combat (choix de la cible). */
function toCombatTrigger(s: GameState): GameState {
  let guard = 20;
  while (s.pending?.kind !== "triggerTargets" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

function resolve(s: GameState): GameState {
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

describe("The Ozolith", () => {
  it("récupère les marqueurs d'une de mes créatures qui quitte le champ", () => {
    let s = ready();
    const oz = put(s, 0, "The Ozolith");
    const elf = put(s, 0, "Llanowar Elves");
    s.cards[elf].counters = { "+1/+1": 3 };
    destroy(s, cards, elf);
    s = act(s, { type: "pass", player: s.priority });
    s = resolve(s);
    expect(s.cards[oz].counters["+1/+1"]).toBe(3);
  });

  it("ne prend pas les marqueurs d'une créature adverse", () => {
    let s = ready();
    const oz = put(s, 0, "The Ozolith");
    const elf = put(s, 1, "Llanowar Elves");
    s.cards[elf].counters = { "+1/+1": 2 };
    destroy(s, cards, elf);
    s = resolve(act(s, { type: "pass", player: s.priority }));
    expect(s.cards[oz].counters["+1/+1"] ?? 0).toBe(0);
  });

  it("début du combat : le déplacement est un choix (non = les marqueurs restent)", () => {
    let s = ready();
    const oz = put(s, 0, "The Ozolith");
    const elf = put(s, 0, "Llanowar Elves");
    s.cards[oz].counters = { "+1/+1": 2 };
    s = toCombatTrigger(s);
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: elf }] });
    s = resolve(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: false });
    expect(s.cards[oz].counters["+1/+1"]).toBe(2);
    expect(s.cards[elf].counters["+1/+1"] ?? 0).toBe(0);
  });

  it("début du combat : oui = tous les marqueurs vont sur la cible", () => {
    let s = ready();
    const oz = put(s, 0, "The Ozolith");
    const elf = put(s, 0, "Llanowar Elves");
    s.cards[oz].counters = { "+1/+1": 2 };
    s = toCombatTrigger(s);
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: elf }] });
    s = resolve(s);
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.cards[oz].counters["+1/+1"] ?? 0).toBe(0);
    expect(s.cards[elf].counters["+1/+1"]).toBe(2);
  });

  it("l'IA donne les +1/+1 à sa créature et les -1/-1 à un adversaire", () => {
    let s = ready();
    const oz = put(s, 0, "The Ozolith");
    const mine = put(s, 0, "Llanowar Elves");
    const theirs = put(s, 1, "Wood Elves");
    s.cards[oz].counters = { "+1/+1": 2 };
    let t = toCombatTrigger(structuredClone(s));
    const [pick] = quickChoice(cards, t, t.pending!);
    expect(pick.type === "choose" && pick.targets?.[0]).toEqual({ kind: "card", iid: mine });
    t = resolve(act(t, pick));
    expect(aiDecide(cards, t, 0)).toEqual([{ type: "choose", player: 0, yes: true }]);

    s.cards[oz].counters = { "-1/-1": 2 };
    t = toCombatTrigger(s);
    const [bad] = quickChoice(cards, t, t.pending!);
    expect(bad.type === "choose" && bad.targets?.[0]).toEqual({ kind: "card", iid: theirs });
    // Les -1/-1 sur ma propre créature : l'IA refuse.
    t = resolve(act(t, { type: "choose", player: 0, targets: [{ kind: "card", iid: mine }] }));
    expect(quickChoice(cards, t, t.pending!)).toEqual([{ type: "choose", player: 0, yes: false }]);
  });
});
