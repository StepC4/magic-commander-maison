// IA : le deck Vorel of the Hull Clade — marqueurs (doubler, proliférer), artefacts à marqueurs de charge, Darksteel Reactor.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const foeDeck = { name: "Adversaire", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] };
const VOREL = "Vorel of the Hull Clade";

/** Partie à 4 joueurs, phase principale d'Alice (deck Vorel), mains et champ de bataille vidés. */
function table(extra: string[], players = 4, seed = 7): GameState {
  const deck = { name: "Vorel", commanders: [VOREL], cards: [{ name: "Forest", count: 15 }, { name: "Island", count: 15 }, ...extra.map((name) => ({ name, count: 1 }))] };
  const list = [{ name: "Alice", deck, ai: true }, ...Array.from({ length: players - 1 }, (_, i) => ({ name: `Bob${i}`, deck: foeDeck, ai: true }))];
  let s = createGame(cards, list, players > 2 ? "multi" : "duel", seed);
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

function put(s: GameState, name: string, to: "hand" | "battlefield", counters: Record<string, number> = {}): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = 0;
  inst.tapped = false;
  inst.counters = { ...counters };
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function lands(s: GameState, forests: number, islands: number) {
  for (let i = 0; i < forests; i++) put(s, "Forest", "battlefield");
  for (let i = 0; i < islands; i++) put(s, "Island", "battlefield");
}

function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 200, budgetMs = 400): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  if (process.env.DEBUG_LOG) console.log(s.log.map((l) => `[${l.turn}] ${l.text}`).join("\n"));
  return s;
}

/** Jusqu'à la fin de la phase principale 1 d'Alice. */
const endOfMain1 = (t: GameState) => t.activePlayer !== 0 || (t.step !== "main1" && t.step !== "upkeep" && t.step !== "draw");

describe("IA : Vorel of the Hull Clade", () => {
  it("Vorel double les marqueurs de charge de Darksteel Reactor (et gagne avec Kiora's Follower)", () => {
    const s = table(["Darksteel Reactor", "Kiora's Follower"]);
    lands(s, 2, 2);
    put(s, VOREL, "battlefield");
    put(s, "Kiora's Follower", "battlefield");
    const r = put(s, "Darksteel Reactor", "battlefield", { charge: 6 });
    const end = aiPlay(s, endOfMain1);
    expect(end.winner).toBe(0);
    expect(end.cards[r].counters.charge ?? 0).toBeGreaterThanOrEqual(20);
  }, 60_000);

  it("Power Conduit met un marqueur de charge sur Darksteel Reactor avant que Vorel double (9 → 10 → 20)", () => {
    const s = table(["Darksteel Reactor", "Power Conduit", "Plaxcaster Frogling"]);
    lands(s, 1, 1);
    put(s, VOREL, "battlefield");
    put(s, "Power Conduit", "battlefield");
    put(s, "Plaxcaster Frogling", "battlefield", { "+1/+1": 3 });
    const r = put(s, "Darksteel Reactor", "battlefield", { charge: 9 });
    // Petit budget : l'ordre ne doit pas dépendre du temps de calcul (machine lente).
    const end = aiPlay(s, endOfMain1, 200, 150);
    expect(end.log.some((l) => l.text.includes("Power Conduit"))).toBe(true);
    expect(end.cards[r].counters.charge ?? 0).toBeGreaterThanOrEqual(20);
    expect(end.winner).toBe(0);
  }, 60_000);

  it("prolifère ses propres marqueurs, pas ceux d'un adversaire (Evolution Sage)", () => {
    const s = table(["Darksteel Reactor", "Evolution Sage", "Lux Cannon"]);
    lands(s, 1, 0);
    put(s, "Evolution Sage", "battlefield");
    put(s, "Island", "hand");
    s.players[0].landsPlayed = 0;
    const r = put(s, "Darksteel Reactor", "battlefield", { charge: 3 });
    const bill = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Bristly Bill, Spine Sower")!;
    s.players[1].command = s.players[1].command.filter((i) => i !== bill.iid);
    bill.zone = "battlefield";
    bill.counters = { "+1/+1": 4 };
    s.battlefield.push(bill.iid);
    const end = aiPlay(s, (t) => t.cards[r].counters.charge !== 3 || endOfMain1(t), 40);
    expect(end.cards[r].counters.charge).toBe(4);
    expect(end.cards[bill.iid].counters["+1/+1"]).toBe(4);
  }, 60_000);

  it("Titan Forge : charge les marqueurs, puis crée un Golem 9/9", () => {
    const s = table(["Titan Forge"]);
    lands(s, 3, 0);
    const f = put(s, "Titan Forge", "battlefield", { charge: 2 });
    // Le marqueur se met avec le mana resté libre, au plus tard à la fin du tour du joueur qui précède Alice.
    const t0 = s.turn;
    const charged = aiPlay(s, (t) => t.turn > t0 && t.activePlayer === 0, 400);
    expect(charged.cards[f].counters.charge).toBe(3);
    // Forge dégagée avec trois marqueurs : le Golem.
    let end = table(["Titan Forge"]);
    const f2 = put(end, "Titan Forge", "battlefield", { charge: 3 });
    end = aiPlay(end, endOfMain1);
    expect(end.cards[f2].counters.charge ?? 0).toBe(0);
    expect(end.battlefield.some((i) => end.cards[i].name === "Golem" && end.cards[i].controller === 0)).toBe(true);
  }, 60_000);

  it("Zimone met ses marqueurs +1/+1 sur ses propres créatures (Fathom Mage d'abord)", () => {
    const s = table(["Zimone, Paradox Sculptor", "Fathom Mage", "Llanowar Elves"]);
    put(s, "Zimone, Paradox Sculptor", "battlefield");
    const mage = put(s, "Fathom Mage", "battlefield");
    const end = aiPlay(s, (t) => t.activePlayer !== 0 || t.step === "declareAttackers" || t.step === "end", 60);
    expect(end.cards[mage].counters["+1/+1"] ?? 0).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("Energy Chamber met le marqueur de charge sur Darksteel Reactor", () => {
    const s = table(["Darksteel Reactor", "Energy Chamber", "Walking Ballista"]);
    put(s, "Energy Chamber", "battlefield");
    const r = put(s, "Darksteel Reactor", "battlefield", { charge: 8 });
    // On revient à l'entretien d'Alice.
    s.step = "upkeep";
    s.players[0].landsPlayed = 0;
    s.events.push({ kind: "upkeep", player: 0 } as never);
    const end = aiPlay(s, (t) => t.step === "main1" && !t.stack.length && !t.pending, 40);
    expect(end.cards[r].counters.charge).toBeGreaterThanOrEqual(9);
  }, 60_000);

  it("Tezzeret the Seeker va chercher Darksteel Reactor quand Vorel est en jeu", () => {
    const s = table(["Darksteel Reactor", "Tezzeret the Seeker", "Sol Ring", "Arcane Signet", "Mana Vault"]);
    put(s, VOREL, "battlefield");
    const tez = put(s, "Tezzeret the Seeker", "battlefield", { loyalty: 6 });
    const r = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Darksteel Reactor")!.iid;
    const end = aiPlay(s, (t) => (t.cards[tez].counters.loyalty ?? 6) !== 6 && !t.pending && !t.stack.length, 40);
    expect(end.cards[r].zone).toBe("battlefield");
  }, 60_000);

  it("The Millennium Calendar double ses marqueurs de temps", () => {
    const s = table(["The Millennium Calendar"]);
    lands(s, 2, 0);
    const c = put(s, "The Millennium Calendar", "battlefield", { time: 40 });
    const end = aiPlay(s, endOfMain1);
    expect(end.cards[c].counters.time).toBe(80);
  }, 60_000);

  it("équipe Illusionist's Bracers sur Vorel", () => {
    const s = table(["Illusionist's Bracers", "Darksteel Reactor"]);
    lands(s, 2, 1);
    const v = put(s, VOREL, "battlefield");
    s.cards[v].tapped = true;
    put(s, "Darksteel Reactor", "battlefield", { charge: 2 });
    const b = put(s, "Illusionist's Bracers", "battlefield");
    const end = aiPlay(s, endOfMain1);
    expect(end.cards[b].attachedTo).toBe(v);
  }, 60_000);
});
