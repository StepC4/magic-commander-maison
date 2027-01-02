// Sorts qui ciblent un sort ou une capacité de la pile : la cible est choisie au lancement.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { isValidTarget, possibleTargets } from "../src/engine/targets.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const MINE = ["Flametongue Kavu", "Wyll's Reversal", "Return the Favor", "Not of This World", "Lightning Bolt", "Llanowar Elves", "Deflecting Swat"];
const deck = { name: "A", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, ...MINE.map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 40 }, { name: "Llanowar Elves", count: 1 }] };

function setup(): GameState {
  let s = createGame(cards, [{ name: "A", deck }, { name: "B", deck: foe }, { name: "C", deck: foe }], "multi", 5);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) for (const iid of [...p.hand]) { p.hand.splice(p.hand.indexOf(iid), 1); p.library.push(iid); s.cards[iid].zone = "library"; }
  return s;
}
function put(s: GameState, owner: number, name: string, to: "hand" | "battlefield"): string {
  const q = s.players[owner];
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && c.zone === "library")!;
  q.library.splice(q.library.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
  if (to === "hand") q.hand.push(inst.iid); else s.battlefield.push(inst.iid);
  return inst.iid;
}
const pool = (s: GameState) => Object.assign(s.players[0].manaPool, { W: 9, U: 9, B: 9, R: 9, G: 9, C: 9 });
const cast = (s: GameState, name: string, targets: unknown[], mode?: string) => {
  const iid = put(s, 0, name, "hand");
  pool(s);
  return { iid, s: act(s, { type: "cast", player: 0, iid, targets: targets as never, mode } as Action) };
};
/** Le Flametongue Kavu de A arrive : son déclenchement (une capacité) cible la seule créature, la Llanowar de B. */
function withAbility() {
  let s = setup();
  const elf = put(s, 1, "Llanowar Elves", "battlefield");
  const f = cast(s, "Flametongue Kavu", []);
  s = f.s;
  for (let g = 10; g-- > 0 && !s.stack.some((i) => i.ability); ) {
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: elf }] } as Action);
    else s = act(s, { type: "pass", player: s.priority });
  }
  const trig = s.stack.find((i) => i.ability)!;
  return { s, trig, elf };
}

describe("Cibles « sort ou capacité »", () => {
  it("possibleTargets liste les capacités de la pile, isValidTarget les reconnaît", () => {
    const { s, trig } = withAbility();
    const spec = { kind: "stackItem" as const, label: "x" };
    expect(possibleTargets(s, cards, spec, 0)).toContainEqual({ kind: "ability", id: trig.id });
    expect(isValidTarget(s, cards, spec, { kind: "ability", id: trig.id }, 0)).toBe(true);
    expect(isValidTarget(s, cards, spec, { kind: "ability", id: "inexistant" }, 0)).toBe(false);
  });

  it("Wyll's Reversal cible un sort ou une capacité avec des cibles, lance un d20 à la résolution", () => {
    let { s, trig } = withAbility();
    const wiid = put(s, 0, "Wyll's Reversal", "hand");
    pool(s);
    expect(() => act(s, { type: "cast", player: 0, iid: wiid, targets: [] } as Action)).toThrow(); // une cible est exigée
    const w = { iid: wiid, s: act(s, { type: "cast", player: 0, iid: wiid, targets: [{ kind: "ability", id: trig.id }] } as Action) };
    s = w.s;
    expect(s.stack.find((i) => i.iid === w.iid)?.targets).toEqual([{ kind: "ability", id: trig.id }]);
    for (let g = 10; g-- > 0 && s.stack.some((i) => i.iid === w.iid); ) s = s.pending ? act(s, { type: "choose", player: s.pending.player, mode: 0, yes: false } as Action) : act(s, { type: "pass", player: s.priority });
    expect(s.log.map((l) => l.text).join("\n")).toContain("lance un d20");
  });

  it("Return the Favor : copier une capacité ; deux cibles pour les deux modes", () => {
    let { s, trig } = withAbility();
    const rf = put(s, 0, "Return the Favor", "hand");
    pool(s);
    const target = [{ kind: "ability", id: trig.id }];
    expect(() => act(s, { type: "cast", player: 0, iid: rf, targets: target, mode: "both" } as never)).toThrow(); // il faut deux cibles
    s = act(s, { type: "cast", player: 0, iid: rf, targets: target, mode: "copy" } as never);
    expect(s.stack.find((i) => i.iid === rf)?.targets).toEqual(target);
    s = act(s, { type: "pass", player: s.priority });
  });

  it("Not of This World (mode capacité) cible une capacité qui cible un de nos permanents, et la contrecarre", () => {
    let s = setup();
    const mine = put(s, 0, "Llanowar Elves", "battlefield");
    const f = cast(s, "Flametongue Kavu", []);
    s = f.s;
    for (let g = 10; g-- > 0 && !s.stack.some((i) => i.ability); ) {
      if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: mine }] } as Action);
      else s = act(s, { type: "pass", player: s.priority });
    }
    const trig = s.stack.find((i) => i.ability)!;
    const n = cast(s, "Not of This World", [{ kind: "ability", id: trig.id }], "ability");
    s = n.s;
    for (let g = 10; g-- > 0 && s.stack.length; ) s = s.pending ? act(s, { type: "choose", player: s.pending.player, mode: 0 } as Action) : act(s, { type: "pass", player: s.priority });
    expect(s.cards[mine].zone).toBe("battlefield");
  });
});
