import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = {
  name: "D",
  commanders: ["Animar, Soul of Elements"],
  cards: [{ name: "Forest", count: 30 }, { name: "Forgotten Ancient", count: 1 }, { name: "Ilysian Caryatid", count: 1 }, { name: "Rhonas the Indomitable", count: 1 }],
};
const put = (s: GameState, name: string) => {
  const c = Object.values(s.cards).find((x) => x.owner === 0 && x.name === name && x.zone !== "battlefield")!;
  for (const z of [s.players[0].library, s.players[0].hand]) if (z.includes(c.iid)) z.splice(z.indexOf(c.iid), 1);
  c.zone = "battlefield";
  c.controller = 0;
  c.sick = false;
  s.battlefield.push(c.iid);
  return c.iid;
};

describe("Forgotten Ancient", () => {
  it("répartit n'importe quel nombre de marqueurs entre plusieurs créatures", () => {
    let s = createGame(cards, [{ name: "A", deck }, { name: "B", deck }], "duel", 5);
    s = act(s, { type: "keep", player: s.pending!.player });
    s = act(s, { type: "keep", player: s.pending!.player });
    const anc = put(s, "Forgotten Ancient");
    const a = put(s, "Ilysian Caryatid");
    const b = put(s, "Rhonas the Indomitable");
    s.cards[anc].counters["+1/+1"] = 5;
    let guard = 80;
    while (!(s.pending?.kind === "choosePermanents" && s.pending.key === "ancientMove") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending) s = act(s, { type: "choose", player: s.pending.player, ...(s.pending.kind === "yesNo" ? { yes: false } : {}) } as Action);
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [a, b] });
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 3 });
    expect(s.pending?.kind).toBe("chooseMode");
    expect((s.pending as { modes: string[] }).modes.length).toBe(3); // il reste 2 → 0, 1, 2
    s = act(s, { type: "choose", player: 0, mode: 2 });
    expect(s.cards[a].counters["+1/+1"]).toBe(3);
    expect(s.cards[b].counters["+1/+1"]).toBe(2);
    expect(s.cards[anc].counters["+1/+1"] ?? 0).toBe(0);
  });
});
