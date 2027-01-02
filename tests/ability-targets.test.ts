// Capacités dont les cibles se choisissent en les mettant sur la pile (pas à la résolution) : ward, cibles retirées en réponse, « jusqu'à N ».
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const MINE = ["Chomping Changeling", "Abigale, Eloquent First-Year", "Angel of Indemnity", "Angel of the Ruins", "Karmic Guide", "Hazel's Brewmaster", "Rimekin Recluse", "Llanowar Elves", "Elvish Mystic"];
const deck = { name: "A", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, ...MINE.map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 40 }, ...["Hulking Raptor", "Sol Ring", "Llanowar Elves", "Elvish Mystic"].map((name) => ({ name, count: 1 }))] };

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
function put(s: GameState, owner: number, name: string, to: "hand" | "battlefield" | "graveyard"): string {
  const q = s.players[owner];
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && c.zone === "library")!;
  q.library.splice(q.library.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
  if (to === "hand") q.hand.push(inst.iid); else if (to === "graveyard") q.graveyard.push(inst.iid); else s.battlefield.push(inst.iid);
  return inst.iid;
}
const pool = (s: GameState) => Object.assign(s.players[0].manaPool, { W: 9, U: 9, B: 9, R: 9, G: 9, C: 9 });
/** Lance la carte puis fait résoudre le sort (pas les capacités qui en découlent). */
function castAndResolve(s: GameState, name: string): GameState {
  const iid = put(s, 0, name, "hand");
  pool(s);
  s = act(s, { type: "cast", player: 0, iid, targets: [] } as Action);
  for (let g = 20; g-- > 0 && s.stack.some((i) => !i.ability) && !s.pending; ) s = act(s, { type: "pass", player: s.priority });
  return s;
}

describe("Capacités déclenchées : cibles choisies en les mettant sur la pile", () => {
  it("« Jusqu'à une cible » : la question se pose avant la pile, la cible est dans la capacité", () => {
    let s = setup();
    const sol = put(s, 1, "Sol Ring", "battlefield");
    s = castAndResolve(s, "Chomping Changeling");
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.stack.some((i) => i.ability)).toBe(false); // pas encore sur la pile
    expect((s.pending as { options: string[] }).options).toContain(sol);
    s = act(s, { type: "choose", player: 0, iids: [sol] } as Action);
    const trig = s.stack.find((i) => i.ability)!;
    expect(trig.targets).toEqual([{ kind: "card", iid: sol }]);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[sol].zone).toBe("graveyard");
  });

  it("le ward se déclenche quand la capacité est mise sur la pile", () => {
    let s = setup();
    const raptor = put(s, 1, "Hulking Raptor", "battlefield");
    s = castAndResolve(s, "Abigale, Eloquent First-Year");
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [raptor] } as Action);
    expect(s.stack.some((i) => i.ability && i.label.toLowerCase().includes("ward"))).toBe(true);
    expect(s.stack.some((i) => i.ability && i.targets.some((t) => t.kind === "card" && t.iid === raptor))).toBe(true);
  });

  it("la cible retirée en réponse : la capacité ne fait rien de plus", () => {
    let s = setup();
    const sol = put(s, 1, "Sol Ring", "battlefield");
    s = castAndResolve(s, "Chomping Changeling");
    s = act(s, { type: "choose", player: 0, iids: [sol] } as Action);
    // En réponse, l'artefact quitte le champ de bataille.
    s.battlefield.splice(s.battlefield.indexOf(sol), 1);
    Object.assign(s.cards[sol], { zone: "hand" });
    s.players[1].hand.push(sol);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[sol].zone).toBe("hand");
    expect(s.pending).toBeNull();
  });

  it("« Jusqu'à une cible » sans cible possible : pas de question, la capacité se résout sans rien faire", () => {
    let s = setup();
    s = castAndResolve(s, "Chomping Changeling");
    expect(s.pending).toBeNull();
  });

  it("cible obligatoire sans cible possible : la capacité est retirée (Angel of Indemnity, cimetière vide)", () => {
    let s = setup();
    s = castAndResolve(s, "Angel of Indemnity");
    expect(s.pending).toBeNull();
    expect(s.stack.some((i) => i.ability)).toBe(false);
  });

  it("« Jusqu'à deux cibles » : on choisit zéro, une ou deux cibles (Angel of the Ruins)", () => {
    let s = setup();
    const sol = put(s, 1, "Sol Ring", "battlefield");
    const mystic = put(s, 1, "Elvish Mystic", "battlefield");
    s = castAndResolve(s, "Angel of the Ruins");
    const p = s.pending as { kind: string; max: number; options: string[] };
    expect(p.kind).toBe("choosePermanents");
    expect(p.max).toBe(2);
    expect(p.options).toContain(sol);
    expect(p.options).not.toContain(mystic); // pas un artefact ni un enchantement
    s = act(s, { type: "choose", player: 0, iids: [sol] } as Action);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[sol].zone).toBe("exile");
  });

  it("cible obligatoire dans un cimetière (Karmic Guide) : choisie en mettant la capacité sur la pile", () => {
    let s = setup();
    const elf = put(s, 0, "Llanowar Elves", "graveyard");
    s = castAndResolve(s, "Karmic Guide");
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: elf }] } as Action);
    expect(s.stack.find((i) => i.ability)!.targets).toEqual([{ kind: "card", iid: elf }]);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[elf].zone).toBe("battlefield");
  });

  it("Hazel's Brewmaster : exile la carte visée d'un cimetière et crée une Nourriture ; sans cible, la Nourriture vient quand même", () => {
    let s = setup();
    const elf = put(s, 1, "Llanowar Elves", "graveyard");
    s = castAndResolve(s, "Hazel's Brewmaster");
    expect((s.pending as { options: string[] }).options).toContain(elf);
    s = act(s, { type: "choose", player: 0, iids: [elf] } as Action);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[elf].zone).toBe("exile");
    expect(s.battlefield.some((i) => s.cards[i].name === "Food" && s.cards[i].controller === 0)).toBe(true);
    let t = setup();
    for (const p of t.players) { for (const i of p.graveyard) t.cards[i].zone = "exile"; p.graveyard = []; }
    t = castAndResolve(t, "Hazel's Brewmaster");
    expect(t.pending).toBeNull();
    for (let g = 10; g-- > 0 && t.stack.length; ) t = act(t, { type: "pass", player: t.priority });
    expect(t.battlefield.some((i) => t.cards[i].name === "Food" && t.cards[i].controller === 0)).toBe(true);
  });

  it("« Une autre créature » : la source n'est pas une cible possible (Rimekin Recluse)", () => {
    let s = setup();
    const elf = put(s, 1, "Llanowar Elves", "battlefield");
    s = castAndResolve(s, "Rimekin Recluse");
    const p = s.pending as { options: string[] };
    const recluse = Object.values(s.cards).find((c) => c.name === "Rimekin Recluse")!.iid;
    expect(p.options).toContain(elf);
    expect(p.options).not.toContain(recluse);
    s = act(s, { type: "choose", player: 0, iids: [elf] } as Action);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[elf].zone).toBe("hand");
  });
});
