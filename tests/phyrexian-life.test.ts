// Mana phyrexian : le joueur peut payer des symboles en 2 PV même avec assez de mana (action cast.phyLife).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, planAutoTap } from "../src/engine/game.ts";
import type { GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const mk = (name: string) => ({ name, commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Swamp", count: 50 }, { name: "Dismember", count: 1 }, { name: "Forest", count: 10 }] });

function setup(): { s: GameState; spell: string } {
  let s = createGame(cards, [{ name: "A", deck: mk("A") }, { name: "B", deck: mk("B") }], "duel", 3);
  while (s.pending?.kind === "mulligan") s = applyAction(cards, s, { type: "keep", player: s.pending.player });
  const move = (iid: string, to: "hand" | "battlefield") => {
    const c = s.cards[iid];
    for (const z of [s.players[0].library, s.players[0].hand, s.players[0].command]) if (z.includes(iid)) z.splice(z.indexOf(iid), 1);
    Object.assign(c, { zone: to, controller: 0, tapped: false, sick: false });
    if (to === "hand") s.players[0].hand.push(iid);
    else s.battlefield.push(iid);
  };
  Object.assign(s, { activePlayer: 0, priority: 0, step: "main1", pending: null, stack: [] });
  Object.values(s.cards).filter((c) => c.owner === 0 && c.name === "Swamp" && c.zone !== "battlefield").slice(0, 5).forEach((c) => move(c.iid, "battlefield"));
  const spell = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Dismember")!.iid;
  move(spell, "hand");
  const foe = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Bristly Bill, Spine Sower")!;
  s.players[1].command = s.players[1].command.filter((i) => i !== foe.iid);
  Object.assign(foe, { zone: "battlefield", controller: 1, sick: false });
  s.battlefield.push(foe.iid);
  return { s, spell };
}
const tapped = (s: GameState) => s.battlefield.filter((i) => s.cards[i].controller === 0 && s.cards[i].tapped).length;
const cast = (s: GameState, spell: string, phyLife: number) => {
  const foe = s.battlefield.find((i) => s.cards[i].controller === 1)!;
  const taps = (planAutoTap(cards, s, 0, spell, 0, undefined, phyLife) ?? []).map((t) => ({ type: "tapForMana" as const, player: 0, iid: t.iid, color: t.color }));
  let st = s;
  for (const t of taps) st = applyAction(cards, st, t);
  return applyAction(cards, st, { type: "cast", player: 0, iid: spell, targets: [{ kind: "card", iid: foe }], phyLife });
};

describe("mana phyrexian payé en PV au choix", () => {
  it("par défaut, tout en mana (3 terrains, 0 PV)", () => {
    const { s, spell } = setup();
    const r = cast(s, spell, 0);
    expect(r.players[0].life).toBe(20);
    expect(tapped(r)).toBe(3);
  });
  it("2 symboles en PV : 4 PV et un seul terrain engagé", () => {
    const { s, spell } = setup();
    const r = cast(s, spell, 2);
    expect(r.players[0].life).toBe(16);
    expect(tapped(r)).toBe(1);
  });
  it("1 symbole en PV : 2 PV et deux terrains", () => {
    const { s, spell } = setup();
    const r = cast(s, spell, 1);
    expect(r.players[0].life).toBe(18);
    expect(tapped(r)).toBe(2);
  });
});
