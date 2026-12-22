import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

// Moment choisi par l'IA : bibelots cassés à la fin du tour du joueur qui la précède,
// et attaque mortelle lancée tout de suite (sans poser ses autres cartes avant).
// Situations posées directement, sans jouer de partie. Petit budget (CI Windows lente).

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const BUDGET = 150; // Windows compte le temps processeur par pas de 15 ms : un budget de 30 ms y était instable

const foe = { name: "B", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] };

function setup(mine: string[], players = 4): GameState {
  const deck = { name: "A", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 50 }, ...mine.map((name) => ({ name, count: 1 }))] };
  const seats = [{ name: "A", deck, ai: true }, ...Array.from({ length: players - 1 }, (_, i) => ({ name: "BCD"[i], deck: foe, ai: true }))];
  let s = createGame(cards, seats, players === 2 ? "duel" : "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) s = act(s, { type: "pass", player: s.priority });
  for (const p of s.players) {
    for (const iid of p.hand) s.cards[iid].zone = "library";
    p.library.push(...p.hand);
    p.hand = [];
  }
  return s;
}

function put(s: GameState, owner: number, name: string, to: "hand" | "battlefield" = "battlefield"): string {
  const q = s.players[owner];
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && c.zone === "library")!;
  q.library.splice(q.library.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
  if (to === "hand") q.hand.push(inst.iid);
  else s.battlefield.push(inst.iid);
  return inst.iid;
}

/** Fait avancer la partie (l'IA joue tous les sièges) jusqu'à `stop` ; renvoie l'état et les capacités activées par A. */
function drive(s: GameState, stop: (s: GameState) => boolean, max = 400): { s: GameState; activated: { iid: string; turn: number; active: number; step: string }[] } {
  const activated: { iid: string; turn: number; active: number; step: string }[] = [];
  for (let k = 0; k < max && !stop(s) && s.winner === null; k++) {
    const who = whoMustAct(s);
    if (who === null) break;
    const actions = who === 0 || s.pending ? aiDecide(cards, s, who, { budgetMs: BUDGET }) : [{ type: "pass", player: who } as Action];
    if (!actions.length) break;
    for (const a of actions) {
      if (a.type === "activate" && a.player === 0) activated.push({ iid: a.iid, turn: s.turn, active: s.activePlayer, step: s.step });
      s = act(s, a);
    }
  }
  return { s, activated };
}

describe("IA : bibelots cassés au dernier moment", () => {
  it("Mishra's Bauble : gardé pendant son tour et celui des autres, cassé à la fin du tour du joueur qui la précède", () => {
    let s = setup(["Mishra's Bauble"]);
    for (let k = 0; k < 3; k++) put(s, 0, "Forest");
    const bauble = put(s, 0, "Mishra's Bauble");
    const r = drive(s, (t) => t.activePlayer === 0 && t.step === "upkeep" && t.turn > s.turn);
    const uses = r.activated.filter((a) => a.iid === bauble);
    expect(uses.length).toBe(1);
    expect(uses[0].active).toBe(3);
    expect(uses[0].step).toBe("end");
    // La pioche promise arrive à l'entretien de A : deux cartes en main à sa phase principale (bibelot + pioche du tour).
    const hand = r.s.players[0].hand.length;
    const main = drive(r.s, (t) => t.activePlayer === 0 && t.step === "main1");
    expect(main.s.players[0].hand.length).toBe(hand + 2);
  });

  it("Urza's Bauble aussi, en partie à deux (fin du tour de l'adversaire)", () => {
    const s = setup(["Urza's Bauble"], 2);
    const bauble = put(s, 0, "Urza's Bauble");
    const r = drive(s, (t) => t.activePlayer === 0 && t.step === "upkeep" && t.turn > s.turn);
    const uses = r.activated.filter((a) => a.iid === bauble);
    expect(uses.map((u) => [u.active, u.step])).toEqual([[1, "end"]]);
  });
});

describe("IA : attaque mortelle tout de suite", () => {
  function lethalTable(foeLife: number) {
    const s = setup(["Craterhoof Behemoth", "Llanowar Elves", "Mother of Runes"], 2);
    for (let k = 0; k < 4; k++) put(s, 0, "Forest");
    put(s, 0, "Craterhoof Behemoth");
    const elves = put(s, 0, "Llanowar Elves", "hand");
    put(s, 0, "Mother of Runes", "hand");
    put(s, 0, "Forest", "hand");
    s.players[1].life = foeLife;
    return { s, elves };
  }

  it("1 contre 1 : avec de quoi tuer, elle passe directement au combat (aucune carte posée avant)", () => {
    const { s } = lethalTable(5);
    expect(aiDecide(cards, s, 0, { budgetMs: BUDGET })).toEqual([{ type: "pass", player: 0 }]);
    const r = drive(s, (t) => t.step === "main2" || t.turn > s.turn);
    expect(r.s.players[1].lost || r.s.winner === 0).toBe(true);
    expect(r.s.players[0].hand.length).toBe(3);
  });

  it("sans attaque mortelle, elle joue normalement ses cartes avant le combat", () => {
    const { s } = lethalTable(40);
    const first = aiDecide(cards, s, 0, { budgetMs: BUDGET });
    expect(first.some((a) => a.type === "playLand" || a.type === "cast")).toBe(true);
  });
});
