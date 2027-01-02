// Sorts dont les cibles se choisissent au lancement (avant de payer) : ward, cibles retirées en réponse, modes alternatifs.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const MINE = ["Curse of the Swine", "Force of Vigor", "Shatterskull Smashing // Shatterskull, the Hammer Pass", "Decoy Gambit", "Unexplained Absence", "Eerie Interlude", "Serene Sunset", "Llanowar Elves", "Mind Stone", "Elvish Mystic"];
const deck = { name: "A", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, ...MINE.map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 40 }, ...["Hulking Raptor", "Llanowar Elves", "Sol Ring"].map((name) => ({ name, count: 1 }))] };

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
const wards = (s: GameState) => [...s.stack, ...s.triggers].filter((i) => /ward/i.test(i.label));
const choose = (s: GameState, iids: string[]) => act(s, { type: "choose", player: s.pending!.player, iids } as Action);
const run = (s: GameState) => {
  for (let g = 40; g-- > 0 && (s.pending || s.stack.length); ) {
    if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: s.pending.player, yes: false } as Action);
    else if (s.pending) break;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
};

describe("Cibles choisies au lancement", () => {
  it("Curse of the Swine : X cibles au lancement, ward déclenché, sort sur la pile avant toute exil", () => {
    let s = setup();
    const elf = put(s, 1, "Llanowar Elves", "battlefield");
    const raptor = put(s, 2, "Hulking Raptor", "battlefield");
    const iid = put(s, 0, "Curse of the Swine", "hand");
    pool(s);
    s = act(s, { type: "cast", player: 0, iid, targets: [], x: 2 } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = choose(s, [elf, raptor]);
    expect(s.cards[iid].zone).toBe("stack");
    expect(s.cards[elf].zone).toBe("battlefield");
    expect(wards(s).length).toBe(1);
  });

  it("Curse of the Swine : il faut X cibles légales", () => {
    const s = setup();
    put(s, 1, "Llanowar Elves", "battlefield");
    const iid = put(s, 0, "Curse of the Swine", "hand");
    pool(s);
    expect(() => act(s, { type: "cast", player: 0, iid, targets: [], x: 5 } as Action)).toThrow(/cible/);
  });

  it("Curse of the Swine : une cible retirée en réponse, l'autre est exilée", () => {
    let s = setup();
    const elf = put(s, 1, "Llanowar Elves", "battlefield");
    const sol = put(s, 2, "Llanowar Elves", "battlefield");
    const iid = put(s, 0, "Curse of the Swine", "hand");
    pool(s);
    s = act(s, { type: "cast", player: 0, iid, targets: [], x: 2 } as Action);
    s = choose(s, [elf, sol]);
    s.cards[elf].zone = "graveyard";
    s.battlefield.splice(s.battlefield.indexOf(elf), 1);
    s = run(s);
    expect(s.cards[sol].zone).toBe("exile");
  });

  it("Force of Vigor : jusqu'à deux cibles, mode alternatif (carte verte exilée) conservé", () => {
    let s = setup();
    const ring = put(s, 1, "Sol Ring", "battlefield");
    const stone = put(s, 0, "Mind Stone", "battlefield");
    const green = put(s, 0, "Llanowar Elves", "hand");
    const iid = put(s, 0, "Force of Vigor", "hand");
    s.activePlayer = 1; // pas pendant son tour
    s = act(s, { type: "cast", player: 0, iid, targets: [], mode: "pitch", costChoices: [green] } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = choose(s, [ring, stone]);
    expect(s.cards[iid].zone).toBe("stack");
    expect(s.cards[green].zone).toBe("exile");
    s = run(s);
    expect(s.cards[ring].zone).toBe("graveyard");
    expect(s.cards[stone].zone).toBe("graveyard");
  });

  it("Decoy Gambit : jusqu'à une cible par adversaire, aucune choisie = lancé sans cible", () => {
    let s = setup();
    put(s, 1, "Llanowar Elves", "battlefield");
    const iid = put(s, 0, "Decoy Gambit", "hand");
    pool(s);
    s = act(s, { type: "cast", player: 0, iid, targets: [] });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = choose(s, []);
    expect(s.cards[iid].zone).toBe("stack");
    expect(s.stack.find((i) => i.iid === iid)?.targets).toEqual([]);
  });

  it("Unexplained Absence : un permanent par joueur ciblé, ward déclenché", () => {
    let s = setup();
    const raptor = put(s, 2, "Hulking Raptor", "battlefield");
    const mine = put(s, 0, "Elvish Mystic", "battlefield");
    const iid = put(s, 0, "Unexplained Absence", "hand");
    pool(s);
    s = act(s, { type: "cast", player: 0, iid, targets: [] });
    while (s.pending?.kind === "choosePermanents") s = choose(s, (s.pending as { options: string[] }).options.filter((i) => [raptor, mine].includes(i)).slice(0, 1));
    expect(s.cards[iid].zone).toBe("stack");
    expect(wards(s).length).toBe(1);
  });

  it("Shatterskull Smashing : cibles et répartition choisies au lancement", () => {
    let s = setup();
    const elf = put(s, 1, "Llanowar Elves", "battlefield");
    const bears = put(s, 2, "Hulking Raptor", "battlefield");
    const iid = put(s, 0, "Shatterskull Smashing // Shatterskull, the Hammer Pass", "hand");
    pool(s);
    s = act(s, { type: "cast", player: 0, iid, targets: [], x: 3 } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = choose(s, [elf, bears]);
    expect(s.pending).toBeTruthy(); // répartition des 3 blessures
    expect(s.cards[iid].zone).not.toBe("stack");
  });
});

describe("Annuler un lancement en cours de choix des cibles", () => {
  it("cancelCast : le sort reste en main, rien n'est payé", () => {
    let s = setup();
    const elf = put(s, 1, "Llanowar Elves", "battlefield");
    put(s, 2, "Hulking Raptor", "battlefield");
    const iid = put(s, 0, "Curse of the Swine", "hand");
    pool(s);
    const mana = JSON.stringify(s.players[0].manaPool);
    s = act(s, { type: "cast", player: 0, iid, targets: [], x: 2 } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "cancelCast", player: 0 });
    expect(s.pending).toBeNull();
    expect(s.cards[iid].zone).toBe("hand");
    expect(JSON.stringify(s.players[0].manaPool)).toBe(mana);
    expect(s.cards[elf].zone).toBe("battlefield");
    // on peut relancer ensuite
    s = act(s, { type: "cast", player: 0, iid, targets: [], x: 1 } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
  });
});
