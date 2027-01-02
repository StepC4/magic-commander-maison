// Ward : un sort ou une capacité dont la cible change vers un permanent au ward déclenche le ward (« devient la cible »).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = { name: "A", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, ...["Lightning Bolt", "Redirect Lightning", "Bolt Bend", "Guff Rewrites History"].map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 40 }, ...["Hulking Raptor", "Llanowar Elves"].map((name) => ({ name, count: 1 }))] };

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
const cast = (s: GameState, name: string, targets: unknown[] = []) => {
  const iid = put(s, 0, name, "hand");
  Object.assign(s.players[0].manaPool, { R: 9, C: 9 });
  return { iid, s: act(s, { type: "cast", player: 0, iid, targets: targets as never }) };
};
const wards = (s: GameState) => [...s.stack, ...s.triggers].filter((i) => /ward/i.test(i.label));

function redirectTo(spell: string) {
  let s = setup();
  const elf = put(s, 1, "Llanowar Elves", "battlefield");
  const raptor = put(s, 2, "Hulking Raptor", "battlefield");
  const bolt = cast(s, "Lightning Bolt", [{ kind: "card", iid: elf }]);
  s = bolt.s;
  expect(wards(s).length).toBe(0);
  s = cast(s, spell, [{ kind: "card", iid: bolt.iid }]).s;
  for (let g = 30; g-- > 0 && !s.pending && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
  // choisir le sort à rediriger, puis la nouvelle cible
  for (let g = 4; g-- > 0 && s.pending?.kind === "chooseMode"; ) {
    const modes = (s.pending as unknown as { modes: string[] }).modes;
    const i = modes.findIndex((m) => /Hulking Raptor/.test(m));
    s = act(s, { type: "choose", player: s.pending.player, mode: i >= 0 ? i : 0 } as never);
  }
  return { s, raptor, bolt: bolt.iid };
}

describe("Ward : changement de cible", () => {
  for (const spell of ["Redirect Lightning", "Bolt Bend"]) {
    it(`${spell} vers un permanent au ward déclenche le ward`, () => {
      const { s, raptor, bolt } = redirectTo(spell);
      expect(s.stack.find((i) => i.iid === bolt)?.targets[0]).toEqual({ kind: "card", iid: raptor });
      expect(wards(s).length).toBe(1);
    });
  }
});

describe("Ward : contrecarre le sort redirigé", () => {
  it("sans payer, Lightning Bolt redirigé est contrecarré ; en payant, il touche", () => {
    for (const pay of [false, true]) {
      let { s, raptor, bolt } = redirectTo("Redirect Lightning");
      for (let g = 30; g-- > 0 && (s.pending || s.stack.length); ) {
        if (s.pending?.kind === "yesNo") {
          if (pay) Object.assign(s.players[0].manaPool, { R: 3, C: 3 });
          s = act(s, { type: "choose", player: s.pending.player, yes: pay } as Action);
        } else if (s.pending) break;
        else s = act(s, { type: "pass", player: s.priority });
      }
      expect(s.cards[bolt].zone).toBe("graveyard");
      expect(s.cards[raptor].zone).toBe(pay ? "graveyard" : "battlefield");
    }
  });
});

describe("Ward : Guff Rewrites History", () => {
  it("cible un permanent au ward au lancement : ward déclenché", () => {
    let s = setup();
    const raptor = put(s, 2, "Hulking Raptor", "battlefield");
    const iid = put(s, 0, "Guff Rewrites History", "hand");
    Object.assign(s.players[0].manaPool, { R: 9, C: 9 });
    s = act(s, { type: "cast", player: 0, iid, targets: [] });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [raptor] } as Action);
    expect(s.stack.find((i) => i.iid === iid)?.targets).toEqual([{ kind: "card", iid: raptor }]);
    expect(wards(s).length).toBe(1);
  });
});
