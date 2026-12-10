// IA : la convocation (Chief Engineer) sert à payer les sorts d'artefact.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const foe = (name: string) => ({ name, commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] });

/** Partie à quatre, phase principale d'Alice (Sai), mains et champ de bataille vidés. */
function table(extra: string[], seed = 7): GameState {
  const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 30 }, ...extra.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "Alice", deck, ai: true }, { name: "Bob", deck: foe("Bob"), ai: true }, { name: "Carl", deck: foe("Carl"), ai: true }, { name: "Dana", deck: foe("Dana"), ai: true }], "multi", seed);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 200;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const iid of p.hand) {
      s.cards[iid].zone = "library";
      p.library.push(iid);
    }
    p.hand = [];
  }
  for (const iid of [...s.battlefield]) {
    s.cards[iid].zone = "library";
    s.players[s.cards[iid].owner].library.push(iid);
  }
  s.battlefield = [];
  s.players[0].landsPlayed = 1;
  return s;
}

function put(s: GameState, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = 0;
  inst.tapped = false;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

const castNames = (s: GameState, from: number) => s.log.slice(from).filter((l) => / lance /.test(l.text)).map((l) => l.text);

function decide(s: GameState): GameState {
  const actions = aiDecide(cards, s, 0, { budgetMs: 100 });
  return run(s, actions);
}

describe("IA : convocation avec Chief Engineer", () => {
  it("engage ses créatures pour lancer un artefact qu'elle ne pourrait pas payer avec ses terrains", () => {
    const s0 = table(["Chief Engineer", "Ornithopter", "Memnite", "Scrap Trawler"]);
    put(s0, "Chief Engineer", "battlefield");
    put(s0, "Ornithopter", "battlefield");
    put(s0, "Memnite", "battlefield");
    put(s0, "Island", "battlefield");
    const trawler = put(s0, "Scrap Trawler", "hand");
    const n = s0.log.length;
    const s = decide(s0);
    expect(castNames(s, n).join("\n")).toMatch(/Scrap Trawler/);
    expect(s.cards[trawler].zone === "stack" || s.cards[trawler].zone === "battlefield").toBe(true);
  });

  it("peut payer avec des créatures qui viennent d'arriver (mal d'invocation)", () => {
    const s0 = table(["Chief Engineer", "Ornithopter", "Memnite", "Myr Retriever"]);
    put(s0, "Chief Engineer", "battlefield");
    const o = put(s0, "Ornithopter", "battlefield");
    s0.cards[o].sick = true;
    const retriever = put(s0, "Myr Retriever", "hand");
    const n = s0.log.length;
    const s = decide(s0);
    expect(castNames(s, n).join("\n")).toMatch(/Myr Retriever/);
    expect(s.cards[retriever].zone).not.toBe("hand");
  });
});

describe("IA : improvisation", () => {
  it("engage ses artefacts pour lancer Kappa Cannoneer", () => {
    const s0 = table(["Ichor Wellspring", "Pithing Needle", "Lightning Greaves", "Swiftfoot Boots", "Kappa Cannoneer"]);
    for (const n of ["Ichor Wellspring", "Pithing Needle", "Lightning Greaves", "Swiftfoot Boots"]) put(s0, n, "battlefield");
    put(s0, "Island", "battlefield");
    put(s0, "Island", "battlefield");
    const kappa = put(s0, "Kappa Cannoneer", "hand");
    const n = s0.log.length;
    const s = decide(s0);
    expect(castNames(s, n).join("\n")).toMatch(/Kappa Cannoneer/);
    expect(s.cards[kappa].zone).not.toBe("hand");
  });

  it("Whir of Invention : les artefacts engagés comptent dans X", () => {
    const s0 = table(["Ichor Wellspring", "Pithing Needle", "Whir of Invention", "Lightning Greaves"]);
    put(s0, "Ichor Wellspring", "battlefield");
    put(s0, "Pithing Needle", "battlefield");
    put(s0, "Sai, Master Thopterist", "battlefield"); // Sai hors de la zone de commandement : Whir est le seul sort
    for (let i = 0; i < 3; i++) put(s0, "Island", "battlefield");
    const whir = put(s0, "Whir of Invention", "hand");
    const s = decide(s0);
    expect(s.cards[whir].zone).not.toBe("hand");
    const item = s.stack.find((it) => it.iid === whir);
    if (item) expect(item.x).toBe(2);
  });
});

