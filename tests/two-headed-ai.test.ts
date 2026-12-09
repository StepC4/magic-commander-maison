import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { isActive, sameTeam, teamOf } from "../src/engine/teams.ts";
import type { Action, GameState } from "../src/engine/types.ts";

// L'IA en Troll à deux têtes : elle n'attaque jamais son coéquipier et le défend (la vie est partagée).
// Situations simulées directement (pas de partie complète).

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = (commander: string, list: [string, number][]) => ({ name: commander, commanders: [commander], cards: list.map(([name, count]) => ({ name, count })) });
const green = deck("Bristly Bill, Spine Sower", [["Forest", 40], ["Kalonian Hydra", 1], ["Scavenging Ooze", 1]]);
const red = deck("The Ur-Dragon", [["Mountain", 40], ["Bonecrusher Giant", 1]]);

function started(): GameState {
  const setups = [
    { name: "Alice", deck: green, team: 0, ai: true },
    { name: "Bob", deck: red, team: 1, ai: true },
    { name: "Carole", deck: green, team: 0, ai: true },
    { name: "Dan", deck: red, team: 1, ai: true },
  ];
  let s = createGame(cards, setups, "multi", 3);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  return s;
}

function put(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && (c.name === name || c.name.startsWith(`${name} //`)) && (c.zone === "library" || c.zone === "hand"))!;
  const list = inst.zone === "library" ? s.players[player].library : s.players[player].hand;
  list.splice(list.indexOf(inst.iid), 1);
  inst.zone = "battlefield";
  inst.sick = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}

/** Amène la partie au tour de l'équipe 1 (Bob et Dan), étape de déclaration des attaquants. */
function redAttacks(): GameState {
  let s = started();
  let guard = 300;
  while (!(isActive(s, 1) && s.pending?.kind === "declareAttackers") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else if (s.pending) throw new Error(s.pending.kind);
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

describe("IA en Troll à deux têtes", () => {
  it("n'attaque que l'équipe adverse, jamais son coéquipier", () => {
    let s = started();
    let guard = 300;
    while (!(s.pending?.kind === "declareAttackers") && guard-- > 0) {
      if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    const me = s.pending!.player;
    put(s, me, me % 2 === 0 ? "Kalonian Hydra" : "Bonecrusher Giant");
    const actions = aiDecide(cards, s, me, { budgetMs: 800 });
    const decl = actions.find((a) => a.type === "declareAttackers");
    expect(decl).toBeDefined();
    if (decl?.type === "declareAttackers") for (const a of decl.attacks) expect(sameTeam(s, a.defender, me)).toBe(false);
  });

  it("bloque une créature qui attaque son coéquipier", () => {
    let s = redAttacks();
    // Bob attaque Alice avec Bonecrusher Giant (4/3) ; Carole, coéquipière d'Alice, a une Kalonian Hydra 8/8 dégagée.
    const giant = put(s, 1, "Bonecrusher Giant");
    const hydra = put(s, 2, "Kalonian Hydra");
    s.cards[hydra].counters["+1/+1"] = 8;
    s = act(s, { type: "declareAttackers", player: s.pending!.player, attacks: s.pending!.player === 1 ? [{ attacker: giant, defender: 0 }] : [] });
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: s.pending.player === 1 ? [{ attacker: giant, defender: 0 }] : [] });
    expect(s.combat!.attacks.map((a) => a.attacker)).toEqual([giant]);
    let guard = 20;
    while (!(s.pending?.kind === "declareBlockers" && s.pending.player === 2) && guard-- > 0) {
      if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(teamOf(s, 2)).toContain(0);
    const actions = aiDecide(cards, s, 2, { budgetMs: 800 });
    const decl = actions.find((a) => a.type === "declareBlockers");
    expect(decl?.type === "declareBlockers" && decl.blocks).toEqual([{ blocker: hydra, attacker: giant }]);
  });
});
