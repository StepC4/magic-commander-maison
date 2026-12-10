import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { choose } from "../src/engine/cards/lib/base.ts";

// Choix de défausse de l'IA avec le +2 de Daretti (défausser jusqu'à deux cartes, puis piocher autant) :
// situations posées directement, sans jouer de partie.

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = ["Blasphemous Act", "All Is Dust", "Chandra, Torch of Defiance", "Chaos Warp", "Mind Stone", "Wurmcoil Engine", "Sundering Titan", "Ugin, the Spirit Dragon", "Llanowar Elves"];
const deck = {
  name: "Daretti",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};

/** Alice en phase principale avec Daretti en jeu, `lands` Montagnes en jeu et la main donnée. */
function setup(lands: number, hand: string[]): GameState {
  let s = createGame(cards, [{ name: "Alice", deck, ai: true }, { name: "Bob", deck, ai: true }], "duel", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let guard = 80; (s.activePlayer !== 0 || s.step !== "main1") && guard > 0; guard--) {
    if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  const p = s.players[0];
  for (const iid of p.hand) {
    s.cards[iid].zone = "library";
    p.library.push(iid);
  }
  p.hand = [];
  const take = (name: string, to: "hand" | "battlefield") => {
    const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && (c.zone === "library" || c.zone === "command"))!;
    for (const z of [p.library, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
    Object.assign(inst, { zone: to, controller: 0, tapped: false, sick: false });
    if (to === "hand") p.hand.push(inst.iid);
    else s.battlefield.push(inst.iid);
    return inst.iid;
  };
  take("Daretti, Scrap Savant", "battlefield");
  for (let k = 0; k < lands; k++) take("Mountain", "battlefield");
  for (const name of hand) take(name, "hand");
  return s;
}

/** Cartes que l'IA défausse quand Daretti +2 se résout (ou pour une défausse imposée). */
function discarded(s: GameState, min = 0, max = 2, key = "darettiLoot"): string[] {
  choose(s, 0, "Daretti : défausser jusqu'à deux cartes (tu en pioches autant)", [...s.players[0].hand], min, max, key);
  const actions = aiDecide(cards, s, 0, { budgetMs: 300 });
  const a = actions[0];
  expect(a.type).toBe("choose");
  return ((a as { iids?: string[] }).iids ?? []).map((i) => s.cards[i].name).sort();
}

describe("IA : défausse du +2 de Daretti", () => {
  it("défausse le gros artefact à ramener, garde les destructions de masse", () => {
    expect(discarded(setup(3, ["Blasphemous Act", "All Is Dust", "Wurmcoil Engine", "Mountain"]))).toEqual(["Wurmcoil Engine"]);
  });

  it("défausse deux gros artefacts plutôt qu'Ugin ou Chandra", () => {
    expect(discarded(setup(4, ["Ugin, the Spirit Dragon", "Chandra, Torch of Defiance", "Wurmcoil Engine", "Sundering Titan"]))).toEqual(["Sundering Titan", "Wurmcoil Engine"]);
  });

  it("avec beaucoup de terrains, défausse les terrains en trop et garde les sorts", () => {
    expect(discarded(setup(7, ["Chandra, Torch of Defiance", "Chaos Warp", "Mountain", "Mountain", "Mountain"]))).toEqual(["Mountain", "Mountain"]);
  });

  it("garde son seul terrain quand il en manque, et défausse la carte injouable", () => {
    expect(discarded(setup(2, ["Blasphemous Act", "Mountain", "Llanowar Elves", "Mind Stone"]))).toEqual(["Llanowar Elves"]);
  });

  it("ne défausse rien quand toute la main est utile", () => {
    expect(discarded(setup(3, ["Blasphemous Act", "Chandra, Torch of Defiance", "Mind Stone", "Mountain"]))).toEqual([]);
  });

  it("défausse imposée (Geier Reach Sanitarium) : le terrain en trop, pas le sort", () => {
    expect(discarded(setup(7, ["Blasphemous Act", "Mountain", "Mountain"]), 1, 1, "discardCards")).toEqual(["Mountain"]);
  });

  it("en jeu : l'IA active le +2 sans défausser ses sorts non-artefacts", () => {
    let s = setup(3, ["Blasphemous Act", "All Is Dust", "Wurmcoil Engine"]);
    s.players[0].landsPlayed = 1;
    const daretti = s.battlefield.find((i) => s.cards[i].name === "Daretti, Scrap Savant")!;
    s.cards[daretti].counters = { loyalty: 3 };
    for (let k = 0; k < 60 && s.step === "main1" && s.activePlayer === 0; k++) {
      const who = s.pending?.player ?? s.priority;
      s = aiDecide(cards, s, who, { budgetMs: 300 }).reduce(act, s);
    }
    expect(s.cards[daretti].counters.loyalty).toBe(5);
    const names = (z: string[]) => z.map((i) => s.cards[i].name);
    expect(names(s.players[0].graveyard)).toContain("Wurmcoil Engine");
    expect(names(s.players[0].graveyard)).not.toContain("Blasphemous Act");
    expect(names(s.players[0].graveyard)).not.toContain("All Is Dust");
  });
});
