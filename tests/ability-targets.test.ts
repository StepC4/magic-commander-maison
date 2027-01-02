// Capacités dont les cibles se choisissent en les mettant sur la pile (pas à la résolution) : ward, cibles retirées en réponse, « jusqu'à N ».
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const MINE = ["Chomping Changeling", "Abigale, Eloquent First-Year", "Angel of Indemnity", "Angel of the Ruins", "Karmic Guide", "Hazel's Brewmaster", "Rimekin Recluse", "Tamiyo, Field Researcher", "Conjurer's Bauble", "Llanowar Elves", "Elvish Mystic", "Riptide Gearhulk", "Angel of Serenity", "Ruthless Lawbringer", "Repository Skaab", "Lightning Bolt", "Broodlord"];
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

  it("« Pour chaque adversaire, jusqu'à un » : une cible par adversaire, pas deux chez le même", () => {
    let s = setup();
    const sol = put(s, 1, "Sol Ring", "battlefield");
    const mystic = put(s, 1, "Elvish Mystic", "battlefield");
    const elves = put(s, 2, "Llanowar Elves", "battlefield");
    s = castAndResolve(s, "Riptide Gearhulk");
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(() => act(s, { type: "choose", player: 0, iids: [sol, mystic] } as Action)).toThrow(/adversaire/);
    s = act(s, { type: "choose", player: 0, iids: [sol, elves] } as Action);
    expect(s.stack.find((i) => i.ability)!.targets).toHaveLength(2);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[sol].zone).toBe("library");
    expect(s.cards[elves].zone).toBe("library");
    expect(s.cards[mystic].zone).toBe("battlefield");
  });

  it("Angel of Serenity : créatures du champ de bataille ET cartes de créature des cimetières sont des cibles", () => {
    let s = setup();
    const raptor = put(s, 1, "Elvish Mystic", "battlefield");
    const dead = put(s, 2, "Llanowar Elves", "graveyard");
    s = castAndResolve(s, "Angel of Serenity");
    expect(s.pending?.kind).toBe("choosePermanents");
    const opts = (s.pending as { options: string[] }).options;
    expect(opts).toContain(raptor);
    expect(opts).toContain(dead);
    s = act(s, { type: "choose", player: 0, iids: [raptor, dead] } as Action);
    expect(s.stack.find((i) => i.ability)!.targets).toHaveLength(2);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[raptor].zone).toBe("exile");
    expect(s.cards[dead].zone).toBe("exile");
  });

  it("Capacité réflexive (Ruthless Lawbringer) : la cible se choisit après le sacrifice, et le ward joue", () => {
    let s = setup();
    const raptor = put(s, 1, "Hulking Raptor", "battlefield");
    const fodder = put(s, 0, "Elvish Mystic", "battlefield");
    s = castAndResolve(s, "Ruthless Lawbringer");
    for (let g = 5; g-- > 0 && !s.pending; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("choosePermanents"); // sacrifier ?
    s = act(s, { type: "choose", player: 0, iids: [fodder] } as Action);
    expect(s.cards[fodder].zone).toBe("graveyard");
    for (let g = 5; g-- > 0 && !(s.pending?.kind === "triggerTargets"); ) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("triggerTargets"); // la capacité réflexive demande sa cible
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: raptor }] } as Action);
    expect(s.stack.some((i) => i.ability && i.label.toLowerCase().includes("ward"))).toBe(true);
  });

  it("Exploitation (Repository Skaab) : même si elle s'exploite elle-même, la capacité réflexive cible un éphémère du cimetière", () => {
    let s = setup();
    const bolt = put(s, 0, "Lightning Bolt", "graveyard");
    s = castAndResolve(s, "Repository Skaab");
    for (let g = 5; g-- > 0 && !s.pending; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("choosePermanents");
    const skaab = (s.pending as { options: string[] }).options.find((i) => s.cards[i].name === "Repository Skaab")!;
    s = act(s, { type: "choose", player: 0, iids: [skaab] } as Action);
    expect(s.cards[skaab].zone).toBe("graveyard");
    for (let g = 5; g-- > 0 && s.pending?.kind !== "triggerTargets"; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: bolt }] } as Action);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[bolt].zone).toBe("hand");
  });

  it("Broodlord : les cibles ET la répartition des marqueurs se décident en mettant la capacité sur la pile", () => {
    let s = setup();
    const a = put(s, 0, "Llanowar Elves", "battlefield");
    const b = put(s, 0, "Elvish Mystic", "battlefield");
    const iid = put(s, 0, "Broodlord", "hand");
    pool(s);
    s = act(s, { type: "cast", player: 0, iid, x: 3, targets: [] } as Action);
    for (let g = 20; g-- > 0 && !s.pending; ) s = act(s, { type: "pass", player: s.priority });
    while (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: 0, yes: false } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [a, b] } as Action);
    expect(s.pending?.kind).toBe("chooseMode"); // combien pour la première cible ?
    expect(s.stack.some((i) => i.label.includes("Télépathie"))).toBe(false);
    s = act(s, { type: "choose", player: 0, mode: 1 } as Action); // 2 pour la première, le reste (1) pour l'autre
    const trig = s.stack.find((i) => i.label.includes("Télépathie"))!;
    expect(trig.targets).toHaveLength(2);
    expect(trig.data?.amounts).toEqual([2, 1]);
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect((s.cards[a].counters["+1/+1"] ?? 0) + (s.cards[b].counters["+1/+1"] ?? 0)).toBe(3);
    expect(s.cards[a].counters["+1/+1"]).toBe(2);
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

describe("Capacités activées : cibles choisies avant de payer", () => {
  const tamiyo = (s: GameState) => {
    const iid = put(s, 0, "Tamiyo, Field Researcher", "battlefield");
    s.cards[iid].counters.loyalty = 4;
    return iid;
  };

  it("Tamiyo +1 (jusqu'à deux créatures) : la question vient avant le coût, le ward joue, la loyauté monte ensuite", () => {
    let s = setup();
    const raptor = put(s, 1, "Hulking Raptor", "battlefield");
    const tam = tamiyo(s);
    s = act(s, { type: "activate", player: 0, iid: tam, ability: 0 } as Action);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect((s.pending as { data: { precast?: boolean } }).data.precast).toBe(true);
    expect(s.cards[tam].counters.loyalty).toBe(4); // rien n'est payé tant que les cibles ne sont pas choisies
    expect(s.stack.length).toBe(0);
    s = act(s, { type: "choose", player: 0, iids: [raptor] } as Action);
    expect(s.cards[tam].counters.loyalty).toBe(5);
    const item = s.stack.find((i) => i.source === tam)!;
    expect(item.targets).toEqual([{ kind: "card", iid: raptor }]);
    expect(s.stack.some((i) => i.ability && i.label.toLowerCase().includes("ward"))).toBe(true);
  });

  it("annuler en plein choix des cibles : rien n'est payé", () => {
    let s = setup();
    put(s, 1, "Hulking Raptor", "battlefield");
    const tam = tamiyo(s);
    s = act(s, { type: "activate", player: 0, iid: tam, ability: 0 } as Action);
    s = act(s, { type: "cancelCast", player: 0 } as Action);
    expect(s.pending).toBeNull();
    expect(s.cards[tam].counters.loyalty).toBe(4);
    expect(s.stack.length).toBe(0);
    // On peut recommencer, cette fois sans cible (« jusqu'à deux »).
    s = act(s, { type: "activate", player: 0, iid: tam, ability: 0 } as Action);
    s = act(s, { type: "choose", player: 0, iids: [] } as Action);
    expect(s.cards[tam].counters.loyalty).toBe(5);
  });

  it("sans cible possible, l'activation se fait directement (Conjurer's Bauble : il pioche quand même)", () => {
    let s = setup();
    for (const p of s.players) { for (const i of p.graveyard) s.cards[i].zone = "exile"; p.graveyard = []; }
    const bauble = put(s, 0, "Conjurer's Bauble", "battlefield");
    const before = s.players[0].hand.length;
    s = act(s, { type: "activate", player: 0, iid: bauble, ability: 0 } as Action);
    expect(s.pending).toBeNull();
    for (let g = 10; g-- > 0 && s.stack.length; ) s = act(s, { type: "pass", player: s.priority });
    expect(s.players[0].hand.length).toBe(before + 1);
  });
});
