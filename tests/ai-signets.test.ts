// IA : les Signets et les terrains filtres ({1}, {T} : ajouter deux manas) servent à payer les sorts.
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
  const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 30 }, { name: "Mountain", count: 10 }, ...extra.map((name) => ({ name, count: 1 }))] };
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
  // Sai reste hors jeu : sinon l'IA préfère lancer son commandant dès qu'elle a trois manas.
  for (const iid of s.players[0].command) s.cards[iid].zone = "exile";
  s.players[0].exile.push(...s.players[0].command);
  s.players[0].command = [];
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

describe("IA : Signets et terrains filtres", () => {
  it("active un Signet pour lancer un sort à 2 avec un seul terrain", () => {
    const s0 = table(["Izzet Signet", "Ledger Shredder"]);
    put(s0, "Island", "battlefield");
    put(s0, "Izzet Signet", "battlefield");
    const shredder = put(s0, "Ledger Shredder", "hand");
    const n = s0.log.length;
    const s = decide(s0);
    expect(castNames(s, n).join("\n")).toMatch(/Ledger Shredder/);
    expect(["stack", "battlefield"]).toContain(s.cards[shredder].zone);
  });

  it("le Signet donne la couleur qui manque (Jhoira {U}{R} avec deux Îles)", () => {
    const s0 = table(["Izzet Signet", "Jhoira, Ageless Innovator"]);
    put(s0, "Island", "battlefield");
    put(s0, "Island", "battlefield");
    put(s0, "Izzet Signet", "battlefield");
    const jhoira = put(s0, "Jhoira, Ageless Innovator", "hand");
    const s = decide(s0);
    expect(["stack", "battlefield"]).toContain(s.cards[jhoira].zone);
  });

  it("filtre avec Cascade Bluffs : {U}{U} à partir d'une Montagne", () => {
    const s0 = table(["Cascade Bluffs", "Thassa's Oracle"]);
    put(s0, "Mountain", "battlefield");
    put(s0, "Cascade Bluffs", "battlefield");
    const oracle = put(s0, "Thassa's Oracle", "hand");
    const s = decide(s0);
    expect(["stack", "battlefield"]).toContain(s.cards[oracle].zone);
  });

  it("enchaîne deux Signets", () => {
    const s0 = table(["Izzet Signet", "Simic Signet", "Ledger Shredder", "Jhoira, Ageless Innovator"]);
    put(s0, "Island", "battlefield");
    put(s0, "Izzet Signet", "battlefield");
    put(s0, "Simic Signet", "battlefield");
    const shredder = put(s0, "Ledger Shredder", "hand");
    const s = decide(s0);
    expect(["stack", "battlefield"]).toContain(s.cards[shredder].zone);
  });
});
