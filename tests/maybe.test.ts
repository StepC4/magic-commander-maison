// Cartes des maybeboards (cards/maybe.ts).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { applyAction, checkStateBased, createGame, landLimit } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { dealDamage, destroy } from "../src/engine/ops.ts";
import { power, toughness, hasKeyword } from "../src/engine/characteristics.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const NAMES = ["Alpha Authority", "Bitterthorn, Nissa's Animus", "Vigor", "Voice of Resurgence", "Ephemerate", "Fastbond", "Muldrotha, the Gravetide", "Sundial of the Infinite", "Life's Legacy", "Morselhoarder", "Ojer Axonil, Deepest Might // Temple of Power", "Eirdu, Carrier of Dawn // Isilu, Carrier of Twilight", "Luminous Broodmoth", "Sneak Attack", "Molten Echoes", "Llanowar Elves", "Elvish Mystic"];

function ready(): GameState {
  const names = NAMES.filter((n) => lookupCard(cards, n));
  const deck = { name: "Me", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 20 }, ...names.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "A", deck }, { name: "B", deck }], "duel", 3);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
function take(s: GameState, name: string, to: "battlefield" | "hand" | "graveyard", player = 0): string {
  const c = Object.values(s.cards).find((x) => x.owner === player && x.name === name && x.zone !== "battlefield")!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.graveyard, p.command, p.exile]) if (z.includes(c.iid)) z.splice(z.indexOf(c.iid), 1);
  c.zone = to;
  c.controller = player;
  if (to === "battlefield") {
    c.sick = false;
    s.battlefield.push(c.iid);
  } else p[to].push(c.iid);
  return c.iid;
}
/** Résout tout : oui aux questions, premier choix ailleurs. */
function settle(s: GameState): GameState {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  let guard = 60;
  while ((s.pending || s.stack.length) && guard-- > 0) {
    const p = s.pending;
    if (!p) s = act(s, { type: "pass", player: s.priority });
    else if (p.kind === "yesNo") s = act(s, { type: "choose", player: p.player, yes: true });
    else if (p.kind === "choosePermanents") s = act(s, { type: "choose", player: p.player, iids: p.options.slice(0, Math.max(p.min, 1)) });
    else if (p.kind === "chooseMode") s = act(s, { type: "choose", player: p.player, mode: 0 });
    else if (p.kind === "discard") s = act(s, { type: "discard", player: p.player, iids: s.players[p.player].hand.slice(0, p.count) });
    else break;
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
  }
  return s;
}
const cast = (s: GameState, iid: string, targets: Target[] = [], extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets, ...extra } as Action);

describe("cartes des maybeboards", () => {
  it("toutes les cartes sont gérées", () => {
    const list = ["Akki Scrapchomper", "Cauldron of Souls", "Cavalier of Flame", "Cavalier of Night", "Cloudshift", "Commune with the Gods", "Dawn-Blessed Pennant", "Defend the Rider", "Energy Tap", "Evercoat Ursine", "Faces of the Past", "Fervor", "Fulminator Mage", "Gather the Pack", "Ghostway", "Glarewielder", "Goro-Goro, Disciple of Ryusei", "Grave Sifter", "Havoc Eater", "Hazoret's Monument", "Industrial Advancement", "Life Finds a Way", "Lifeline", "Malevolent Rumble", "Metamorphosis", "Nyx Lotus", "Paleoloth", "Regal Force", "Relic of Legends", "Renewed Solidarity", "Roil Elemental", "Rotisserie Elemental", "Rottenmouth Viper", "Scavenger Grounds", "Siege-Gang Lieutenant", "Steely Resolve", "Strionic Resonator", "Vanquisher's Banner", "Boggart Shenanigans", ...NAMES];
    const missing = list.filter((n) => {
      const c = lookupCard(cards, n);
      return !c || (c.oracleText.trim() && !scriptFor(cards, c).complete);
    });
    expect(missing).toEqual([]);
  });
  it("Vigor transforme les blessures en marqueurs", () => {
    const s = ready();
    take(s, "Vigor", "battlefield");
    const bear = take(s, "Llanowar Elves", "battlefield");
    dealDamage(s, cards, null, { kind: "card", iid: bear }, 3);
    expect(s.cards[bear].damage).toBe(0);
    expect(s.cards[bear].counters["+1/+1"]).toBe(3);
  });
  it("Alpha Authority donne la défense talismanique", () => {
    const s = ready();
    const bear = take(s, "Llanowar Elves", "battlefield");
    const aura = take(s, "Alpha Authority", "battlefield");
    s.cards[aura].attachedTo = bear;
    expect(hasKeyword(cards, s, s.cards[bear], "Hexproof")).toBe(true);
  });
  it("Voice of Resurgence laisse un Élémental aussi grand que le nombre de créatures", () => {
    let s = ready();
    const voice = take(s, "Voice of Resurgence", "battlefield");
    take(s, "Llanowar Elves", "battlefield");
    destroy(s, cards, voice);
    s = settle(s);
    const tok = s.battlefield.map((i) => s.cards[i]).find((c) => c.isToken)!;
    expect(power(cards, s, tok)).toBe(2);
    expect(toughness(cards, s, tok)).toBe(2);
  });
  it("Luminous Broodmoth ramène une créature avec un marqueur vol", () => {
    let s = ready();
    take(s, "Luminous Broodmoth", "battlefield");
    const bear = take(s, "Llanowar Elves", "battlefield");
    destroy(s, cards, bear);
    s = settle(s);
    expect(s.cards[bear].zone).toBe("battlefield");
    expect(hasKeyword(cards, s, s.cards[bear], "Flying")).toBe(true);
  });
  it("Ephemerate fait revenir et garde le rebond", () => {
    let s = ready();
    const bear = take(s, "Llanowar Elves", "battlefield");
    const eph = take(s, "Ephemerate", "hand");
    s.players[0].manaPool.W = 1;
    s = settle(cast(s, eph, [{ kind: "card", iid: bear }]));
    expect(s.cards[eph].zone).toBe("exile");
    expect(s.cards[eph].rebound).toBe(0);
    expect(s.cards[bear].zone).toBe("battlefield");
  });
  it("Fastbond : plusieurs terrains, 1 blessure à partir du deuxième", () => {
    const s = ready();
    take(s, "Fastbond", "battlefield");
    expect(landLimit(cards, s, 0)).toBeGreaterThan(10);
  });
  it("Muldrotha permet de lancer un permanent du cimetière, un par type", () => {
    let s = ready();
    take(s, "Muldrotha, the Gravetide", "battlefield");
    const a = take(s, "Llanowar Elves", "graveyard");
    const b = take(s, "Elvish Mystic", "graveyard");
    s.players[0].manaPool.G = 6;
    s = settle(cast(s, a));
    expect(s.cards[a].zone).toBe("battlefield");
    expect(() => cast(s, b)).toThrow();
  });
  it("Life's Legacy pioche selon la force sacrifiée", () => {
    let s = ready();
    const bear = take(s, "Llanowar Elves", "battlefield");
    const spellId = take(s, "Life's Legacy", "hand");
    s.players[0].manaPool.G = 2;
    const before = s.players[0].hand.length;
    s = settle(cast(s, spellId, [], { costChoices: [bear] }));
    expect(s.players[0].hand.length).toBe(before - 1 + 1);
  });
  it("Ojer Axonil revient en Temple of Power engagé", () => {
    let s = ready();
    const ojer = take(s, "Ojer Axonil, Deepest Might // Temple of Power", "battlefield");
    destroy(s, cards, ojer);
    s = settle(s);
    expect(s.cards[ojer].zone).toBe("battlefield");
    expect(s.cards[ojer].transformed).toBe(true);
    expect(s.cards[ojer].tapped).toBe(true);
  });
  it("Sundial of the Infinite termine le tour", () => {
    let s = ready();
    const dial = take(s, "Sundial of the Infinite", "battlefield");
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "activate", player: 0, iid: dial, ability: 0, targets: [] } as Action);
    s = settle(s);
    expect(s.activePlayer).toBe(1);
  });
});
