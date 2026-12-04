import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { aiDecide, isGroupHug } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

// IA du deck Kenrith (group hug) à 4 joueurs : situations posées directement, sans jouer de partie.

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const lines = readFileSync("data/decks/kenrith-the-returned-king.txt", "utf8").split("\n").filter((l) => /^\d/.test(l) && !l.includes("[Commander]"));
const kenrith = { name: "Kenrith", commanders: ["Kenrith, the Returned King"], cards: lines.map((l) => ({ name: l.replace(/^\d+ /, "").trim(), count: 1 })) };
const other = { name: "Elfes", commanders: ["Animar, Soul of Elements"], cards: [{ name: "Forest", count: 50 }, { name: "Wood Elves", count: 45 }, { name: "Sol Ring", count: 1 }, { name: "Craterhoof Behemoth", count: 3 }] };
const LANDS = ["Plains", "Island", "Swamp", "Mountain", "Forest", "Command Tower", "Exotic Orchard", "Hallowed Fountain", "Watery Grave", "Breeding Pool", "Temple Garden", "Godless Shrine", "Stomping Ground"];

/** Kenrith (joueur 0) en phase principale 1 de son tour, avec `lands` terrains, les permanents et la main donnés. */
function setup(hand: string[], field: string[], opts: { lands?: number; oppField?: Record<number, string[]> } = {}): GameState {
  let s = createGame(cards, [{ name: "K", deck: kenrith, ai: true }, { name: "B", deck: other, ai: true }, { name: "C", deck: other, ai: true }, { name: "D", deck: other, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) s = act(s, { type: "pass", player: s.priority });
  const p = s.players[0];
  for (const iid of p.hand) {
    s.cards[iid].zone = "library";
    p.library.push(iid);
  }
  p.hand = [];
  const take = (name: string, to: "hand" | "battlefield", owner = 0) => {
    const q = s.players[owner];
    const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && (c.zone === "library" || c.zone === "command" || c.zone === "hand"))!;
    for (const z of [q.library, q.command, q.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
    Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
    if (to === "hand") q.hand.push(inst.iid);
    else s.battlefield.push(inst.iid);
    return inst.iid;
  };
  for (let k = 0; k < (opts.lands ?? 8); k++) take(LANDS[k % LANDS.length], "battlefield");
  for (const n of field) take(n, "battlefield");
  for (const n of hand) take(n, "hand");
  for (const [o, names] of Object.entries(opts.oppField ?? {})) for (const n of names) take(n, "battlefield", Number(o));
  return s;
}

/** Ce que l'IA de Kenrith fait pendant sa phase principale 1 et son combat (coups notables, dans l'ordre). */
function play(s: GameState, limit = 30): { moves: Action[]; end: GameState } {
  const moves: Action[] = [];
  for (let k = 0; k < limit && s.winner === null; k++) {
    if (s.activePlayer !== 0 || !["main1", "beginCombat", "declareAttackers", "declareBlockers", "firstStrikeDamage", "combatDamage"].includes(s.step)) break;
    const who = s.pending ? s.pending.player : s.priority;
    const a = aiDecide(cards, s, who, { budgetMs: 600 });
    if (!a.length) break;
    if (who === 0) moves.push(...a.filter((x) => x.type !== "tapForMana" && x.type !== "pass"));
    s = a.reduce(act, s);
  }
  return { moves, end: s };
}

const name = (s: GameState, a: Action) => ("iid" in a && a.iid ? s.cards[a.iid]?.name : undefined);

describe("IA Kenrith : group hug", () => {
  it("reconnaît le deck group hug par son commandant", () => {
    const s = setup([], []);
    expect(isGroupHug(s, 0)).toBe(true);
    expect(isGroupHug(s, 1)).toBe(false);
  });

  it("n'attaque pas avec Kenrith un adversaire qui ne meurt pas (il se ferait des ennemis)", () => {
    const { moves } = play(setup([], ["Kenrith, the Returned King"], { lands: 3 }));
    const attack = moves.find((m) => m.type === "declareAttackers") as Extract<Action, { type: "declareAttackers" }>;
    expect(attack.attacks).toEqual([]);
  });

  it("attaque quand le coup élimine un joueur", () => {
    const s = setup([], ["Kenrith, the Returned King"], { lands: 3 });
    s.players[2].life = 4;
    const { end } = play(s);
    expect(end.players[2].lost).toBe(true);
  });

  it("Kenrith : se fait piocher plutôt que gagner des PV ou grandir", () => {
    const s = setup([], ["Kenrith, the Returned King"]);
    const { moves } = play(s);
    const first = moves.find((m) => m.type === "activate") as Extract<Action, { type: "activate" }>;
    expect(name(s, first)).toBe("Kenrith, the Returned King");
    expect(first.ability).toBe(3);
    expect(first.targets).toEqual([{ kind: "player", player: 0 }]);
  });

  it("Laboratory Maniac en jeu : vide sa bibliothèque avec Kenrith", () => {
    const s = setup([], ["Kenrith, the Returned King", "Laboratory Maniac"], { lands: 12 });
    const p = s.players[0];
    for (const i of p.library.splice(3)) {
      s.cards[i].zone = "exile";
      p.exile.push(i);
    }
    const { end } = play(s);
    expect(end.players[0].library.length).toBe(0);
    expect(end.players[0].lost).toBe(false);
  });

  it("lance Minds Aglow et y met tout son mana (chacun pioche, lui un peu plus grâce à son avance)", () => {
    const s = setup(["Minds Aglow"], ["Kenrith, the Returned King"], { lands: 6 });
    const { moves, end } = play(s);
    expect(moves.some((m) => name(s, m) === "Minds Aglow")).toBe(true);
    const pay = moves.find((m) => m.type === "choose" && "mode" in m) as Extract<Action, { type: "choose" }>;
    expect(pay.mode).toBe(5);
    // Cinq cartes chacun (Kenrith a déjà posé un des terrains piochés).
    expect(end.players[1].hand.length).toBe(12);
    expect(end.players[0].hand.length).toBeGreaterThanOrEqual(4);
  });

  it("pose ses effets symétriques (Howling Mine, Rites of Flourishing)", () => {
    const s = setup(["Howling Mine", "Rites of Flourishing"], ["Kenrith, the Returned King"], { lands: 5 });
    const { moves } = play(s);
    const cast = moves.filter((m) => m.type === "cast").map((m) => name(s, m));
    expect(cast).toEqual(expect.arrayContaining(["Howling Mine", "Rites of Flourishing"]));
  });

  it("Pir's Whim : tout le monde est ami, sauf l'adversaire nettement le plus menaçant", () => {
    const army = ["Wood Elves", "Wood Elves", "Wood Elves", "Wood Elves", "Wood Elves", "Craterhoof Behemoth", "Sol Ring"];
    const s = setup(["Pir's Whim"], ["Kenrith, the Returned King"], { lands: 5, oppField: { 3: army } });
    const { moves } = play(s);
    expect(moves.some((m) => name(s, m) === "Pir's Whim")).toBe(true);
    const answers = moves.filter((m) => m.type === "choose" && "mode" in m).slice(0, 4).map((m) => (m as { mode?: number }).mode);
    // Ordre du tour : K, B, C, D. Seul D (l'armée et Sol Ring) est ennemi.
    expect(answers).toEqual([0, 0, 0, 1]);
  });
});
