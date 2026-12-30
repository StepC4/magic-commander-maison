import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, applyAction, checkStateBased, createGame, manaOptions } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { planOf, PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasCreatureType, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { abilityOf, flushTriggers, processEvents } from "../src/engine/events.ts";
import { addCounters, createToken, moveCard, tokenDef } from "../src/engine/ops.ts";
import { possibleTargets } from "../src/engine/targets.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/voja-jaws-of-the-conclave.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => !["Plains", "Forest", "Mountain"].includes(n));
const me = { name: "Me", commanders: ["Voja, Jaws of the Conclave"], cards: [{ name: "Plains", count: 20 }, { name: "Forest", count: 20 }, { name: "Mountain", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, ...["Goldspan Dragon", "Llanowar Elves", "Sol Ring", "Mind Stone", "Wurmcoil Engine"].map((name) => ({ name, count: 1 }))] };

function ready(players = 3): GameState {
  const decks = [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }].slice(0, players);
  let s = createGame(cards, decks, players > 2 ? "multi" : "duel", 11);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const iid of [...p.hand]) {
      p.hand.splice(p.hand.indexOf(iid), 1);
      p.library.push(iid);
      s.cards[iid].zone = "library";
    }
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard" | "library"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command", "graveyard"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command, p.graveyard]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else if (to === "library") p.library.unshift(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
    inst.enteredTurn = s.turn;
  }
  return inst.iid;
}

function skipPending(s: GameState): GameState {
  const p = s.pending!;
  if (p.kind === "triggerTargets") {
    const specs = abilityOf(cards, s, p.item)?.targets ?? [];
    const targets = specs.map((spec) => possibleTargets(s, cards, spec, p.player, p.item.source).at(-1)).filter(Boolean) as Target[];
    return act(s, { type: "choose", player: p.player, targets });
  }
  if (p.kind === "spellTargets") return act(s, { type: "choose", player: p.player, targets: [] });
  if (p.kind === "declareAttackers") return act(s, { type: "declareAttackers", player: p.player, attacks: [] });
  if (p.kind === "declareBlockers") return act(s, { type: "declareBlockers", player: p.player, blocks: [] });
  if (p.kind === "discard") return act(s, { type: "discard", player: p.player, iids: s.players[p.player].hand.slice(0, p.count) });
  if (p.kind === "yesNo") return act(s, { type: "choose", player: p.player, yes: true });
  if (p.kind === "choosePermanents") return act(s, { type: "choose", player: p.player, iids: p.options.slice(0, p.min) });
  return act(s, { type: "choose", player: p.player, mode: 0 });
}

/** Traite les événements, répond aux choix par défaut (oui, premier choix) puis résout la pile. */
function settle(s: GameState): GameState {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  let guard = 60;
  while ((s.pending || s.stack.length) && guard-- > 0) {
    if (s.pending) s = skipPending(s);
    else s = act(s, { type: "pass", player: s.priority });
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
  }
  return s;
}

const ab = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));
const onBf = (s: GameState, p: number) => s.battlefield.map((i) => s.cards[i]).filter((c) => c.controller === p);
const oppLife = (s: GameState) => s.players[1].life + s.players[2].life;
const named = (s: GameState, p: number, name: string) => onBf(s, p).filter((c) => c.name === name);
const SERVO = tokenDef("Servo", "Token Artifact Creature — Servo", 1, 1, []);
const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const TREASURE = tokenDef("Treasure", "Token Artifact — Treasure", null, null, [], [], "{T}, Sacrifice this artifact: Add one mana of any color.");


const WOLF = tokenDef("Wolf", "Token Creature — Wolf", 2, 2, ["G"]);
const mana = (s: GameState, iid: string) => manaOptions(cards, s, s.cards[iid]).reduce((n, a) => n + a.amount, 0);

describe("deck Voja : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu IA", () => {
    const total = [...DECK.main, ...DECK.commanders].reduce((n, c) => n + c.count, 0);
    expect(total).toBe(100);
    const missing = [...DECK.main, ...DECK.commanders]
      .map((c) => c.name)
      .filter((name) => {
        const card = lookupCard(cards, name);
        return !card || (card.oracleText.trim() && !scriptFor(cards, card).complete);
      });
    expect(missing).toEqual([]);
    expect(PLANS["Voja, Jaws of the Conclave"]).toBeTruthy();
    expect(planOf(ready(), 0).engine).toContain("Annie Joins Up");
  });
});

describe("deck Voja : Elfes et mana", () => {
  it("Archdruid, Priest of Titania et Marwyn produisent le bon mana ; Archdruid donne +1/+1", () => {
    const s = ready();
    const arch = take(s, 0, "Elvish Archdruid", "battlefield");
    const priest = take(s, 0, "Priest of Titania", "battlefield");
    const marwyn = take(s, 0, "Marwyn, the Nurturer", "battlefield");
    const opp = take(s, 1, "Llanowar Elves", "battlefield");
    // Elfes : Archdruid, Priest, Marwyn (+ celui de l'adversaire pour Priest seulement).
    expect(mana(s, arch)).toBe(3);
    expect(mana(s, priest)).toBe(4);
    expect(power(cards, s, s.cards[marwyn])).toBe(2); // 1 + Archdruid
    expect(mana(s, marwyn)).toBe(2);
    expect(opp).toBeTruthy();
  });

  it("Leaf-Crowned Visionary donne +1/+1 aux autres Elfes (pas à lui, pas à l'adversaire)", () => {
    const s = ready();
    const vis = take(s, 0, "Leaf-Crowned Visionary", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    const opp = take(s, 1, "Llanowar Elves", "battlefield");
    expect(power(cards, s, s.cards[elf])).toBe(2);
    expect(toughness(cards, s, s.cards[elf])).toBe(2);
    expect(power(cards, s, s.cards[vis])).toBe(1);
    expect(power(cards, s, s.cards[opp])).toBe(1);
  });

  it("Marwyn grandit quand un autre Elfe arrive", () => {
    let s = ready();
    const marwyn = take(s, 0, "Marwyn, the Nurturer", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "hand");
    moveCard(s, elf, "battlefield");
    s = settle(s);
    expect(s.cards[marwyn].counters["+1/+1"]).toBe(1);
  });

  it("Annie Joins Up : une capacité d'une créature légendaire se déclenche deux fois", () => {
    let s = ready();
    const marwyn = take(s, 0, "Marwyn, the Nurturer", "battlefield");
    take(s, 0, "Annie Joins Up", "battlefield");
    moveCard(s, take(s, 0, "Llanowar Elves", "hand"), "battlefield");
    s = settle(s);
    expect(s.cards[marwyn].counters["+1/+1"]).toBe(2);
  });

  it("Annie Joins Up : 5 blessures à la créature adverse à l'arrivée", () => {
    let s = ready();
    const t = take(s, 1, "Goldspan Dragon", "battlefield");
    const annie = take(s, 0, "Annie Joins Up", "hand");
    moveCard(s, annie, "battlefield");
    s = settle(s);
    expect(s.cards[t].zone).toBe("graveyard");
  });

  it("Devoted Druid : un marqueur -1/-1 pour se dégager", () => {
    let s = ready();
    const d = take(s, 0, "Devoted Druid", "battlefield");
    s.cards[d].tapped = true;
    const i = ab(s, d, "Mettre un marqueur");
    expect(i).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: d, ability: i } as Action);
    s = settle(s);
    expect(s.cards[d].tapped).toBe(false);
    expect(s.cards[d].counters["-1/-1"]).toBe(1);
  });

  it("Paradise Druid : défense talismanique seulement dégagé", () => {
    const s = ready();
    const d = take(s, 0, "Paradise Druid", "battlefield");
    expect(hasKeyword(cards, s, s.cards[d], "Hexproof")).toBe(true);
    s.cards[d].tapped = true;
    expect(hasKeyword(cards, s, s.cards[d], "Hexproof")).toBe(false);
  });
});

describe("deck Voja : Voja, Maskwood Nexus, Mirror Entity", () => {
  it("Voja attaque : X marqueurs par Elfe sur chaque créature et une carte par Loup", () => {
    let s = ready();
    const voja = take(s, 0, "Voja, Jaws of the Conclave", "battlefield");
    const e1 = take(s, 0, "Llanowar Elves", "battlefield");
    const e2 = take(s, 0, "Fyndhorn Elves", "battlefield");
    createToken(s, 0, WOLF, 1);
    const before = s.players[0].hand.length;
    let guard = 40;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: voja, defender: 1 }] });
    s = settle(s);
    // Elfes : 2 ; Loups : Voja + le jeton = 2.
    expect(s.cards[e1].counters["+1/+1"]).toBe(2);
    expect(s.cards[e2].counters["+1/+1"]).toBe(2);
    expect(s.cards[voja].counters["+1/+1"]).toBe(2);
    expect(s.players[0].hand.length).toBe(before + 2);
  });

  it("Maskwood Nexus : toutes les créatures sont des Elfes et des Loups", () => {
    const s = ready();
    const gid = createToken(s, 0, SERVO, 1)[0];
    const g = gid;
    expect(hasCreatureType(cards, s, s.cards[g], "Elf")).toBe(false);
    take(s, 0, "Maskwood Nexus", "battlefield");
    expect(hasCreatureType(cards, s, s.cards[g], "Elf")).toBe(true);
    expect(hasCreatureType(cards, s, s.cards[g], "Wolf")).toBe(true);
    // Les créatures adverses ne sont pas touchées.
    const o = createToken(s, 1, SERVO, 1)[0];
    expect(hasCreatureType(cards, s, s.cards[o], "Wolf")).toBe(false);
  });

  it("Mirror Entity : base X/X jusqu'à la fin du tour, les marqueurs s'ajoutent", () => {
    let s = ready();
    const m = take(s, 0, "Mirror Entity", "battlefield");
    const e = take(s, 0, "Llanowar Elves", "battlefield");
    s.cards[e].counters["+1/+1"] = 1;
    s.players[0].manaPool.W = 4;
    const i = ab(s, m, "{X}");
    s = act(s, { type: "activate", player: 0, iid: m, ability: i, x: 4 } as Action);
    s = settle(s);
    expect(power(cards, s, s.cards[e])).toBe(5);
    expect(toughness(cards, s, s.cards[e])).toBe(5);
    expect(hasCreatureType(cards, s, s.cards[e], "Dragon")).toBe(true);
  });
});

describe("deck Voja : célérité, Hit It!, Farewell", () => {
  it("Rising of the Day : célérité, et +1/+0 aux légendaires", () => {
    const s = ready();
    const m = take(s, 0, "Marwyn, the Nurturer", "battlefield");
    s.cards[m].sick = true;
    expect(hasKeyword(cards, s, s.cards[m], "Haste")).toBe(false);
    take(s, 0, "Rising of the Day", "battlefield");
    expect(hasKeyword(cards, s, s.cards[m], "Haste")).toBe(true);
    expect(power(cards, s, s.cards[m])).toBe(2);
  });

  it("Hit It! : un terrain parmi les cinq du dessus arrive engagé, le reste va au cimetière", () => {
    let s = ready();
    const hit = take(s, 0, "Hit It!", "hand");
    const top = ["Sol Ring", "Llanowar Elves", "Plains", "Forest", "Farewell"].map((n) => take(s, 0, n, "library"));
    top.reverse(); // le dernier pris est tout en haut
    moveCard(s, hit, "battlefield");
    s = settle(s);
    const lands = top.filter((i) => s.cards[i].zone === "battlefield");
    expect(lands).toHaveLength(1);
    expect(s.cards[lands[0]].tapped).toBe(true);
    expect(top.filter((i) => s.cards[i].zone === "graveyard")).toHaveLength(4);
  });

  it("Farewell : exile créatures et artefacts, laisse les enchantements", () => {
    let s = ready();
    const f = take(s, 0, "Farewell", "hand");
    const c = take(s, 1, "Goldspan Dragon", "battlefield");
    const a = take(s, 1, "Sol Ring", "battlefield");
    const e = take(s, 0, "Fires of Yavimaya", "battlefield");
    s.players[0].manaPool.W = 6;
    s = act(s, { type: "cast", player: 0, iid: f });
    s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "pass", player: s.priority });
    // Choix des modes : artefacts + créatures.
    const modes = (s.pending as { modes: string[] }).modes;
    const k = modes.indexOf("Exiler tous les artefacts + Exiler toutes les créatures");
    expect(k).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "choose", player: 0, mode: k });
    s = settle(s);
    expect(s.cards[c].zone).toBe("exile");
    expect(s.cards[a].zone).toBe("exile");
    expect(s.cards[e].zone).toBe("battlefield");
  });
});

describe("deck Voja : Torgal, Shalai, Kutzil, Masked Vandal", () => {
  it("Torgal : seul le premier sort de créature Humain du tour reçoit des marqueurs (un par Chien ou Loup)", () => {
    let s = ready();
    take(s, 0, "Torgal, A Fine Hound", "battlefield"); // Torgal est un Loup
    createToken(s, 0, WOLF, 1);
    const first = take(s, 0, "Masked Vandal", "hand"); // changelin : Humain
    const second = take(s, 0, "Taurean Mauler", "hand");
    s.players[0].manaPool.G = 6;
    s.players[0].manaPool.R = 2;
    s = act(s, { type: "cast", player: 0, iid: first });
    s = settle(s);
    expect(s.cards[first].zone).toBe("battlefield");
    expect(s.cards[first].counters["+1/+1"]).toBe(3); // Torgal, le jeton Loup et lui-même (changelin)
    s = act(s, { type: "cast", player: 0, iid: second });
    s = settle(s);
    expect(s.cards[second].zone).toBe("battlefield");
    expect(s.cards[second].counters["+1/+1"] ?? 0).toBe(0);
  });

  it("Shalai and Hallar : des marqueurs +1/+1 blessent un adversaire", () => {
    let s = ready();
    take(s, 0, "Shalai and Hallar", "battlefield");
    const e = take(s, 0, "Llanowar Elves", "battlefield");
    const life = s.players[1].life + s.players[2].life;
    addCounters(s, e, "+1/+1", 3);
    s = settle(s);
    expect(life - (s.players[1].life + s.players[2].life)).toBe(3);
  });

  it("Masked Vandal : exile une créature du cimetière pour exiler un artefact adverse", () => {
    let s = ready();
    const dead = take(s, 0, "Llanowar Elves", "graveyard");
    const sol = take(s, 1, "Sol Ring", "battlefield");
    moveCard(s, take(s, 0, "Masked Vandal", "hand"), "battlefield");
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
    if (s.pending?.kind === "triggerTargets") s = skipPending(s);
    while (s.stack.length && !s.pending) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: s.pending!.player, iids: [dead] });
    s = settle(s);
    expect(s.cards[dead].zone).toBe("exile");
    expect(s.cards[sol].zone).toBe("exile");
  });
});
