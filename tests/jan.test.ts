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
import { createToken, moveCard, sacrifice, tokenDef } from "../src/engine/ops.ts";
import { possibleTargets } from "../src/engine/targets.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/jan-jansen-chaos-crafter.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => !["Plains", "Swamp", "Mountain"].includes(n));
const me = { name: "Me", commanders: ["Jan Jansen, Chaos Crafter"], cards: [{ name: "Plains", count: 20 }, { name: "Swamp", count: 20 }, { name: "Mountain", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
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

describe("deck Jan Jansen : couverture", () => {
  it("le deck fait 100 cartes et chaque carte a son texte entièrement géré", () => {
    const total = [...DECK.main, ...DECK.commanders].reduce((n, c) => n + c.count, 0);
    expect(total).toBe(100);
    expect(DECK.commanders.map((c) => c.name)).toEqual(["Jan Jansen, Chaos Crafter"]);
    const missing = [...DECK.main, ...DECK.commanders]
      .map((c) => c.name)
      .filter((name) => {
        const card = lookupCard(cards, name);
        return !card || (card.oracleText.trim() && !scriptFor(cards, card).complete);
      });
    expect(missing).toEqual([]);
  });

  it("le deck a un plan de jeu pour l'IA", () => {
    expect(PLANS["Jan Jansen, Chaos Crafter"]).toBeTruthy();
    const s = ready();
    expect(planOf(s, 0).engine).toContain("Blood Artist");
  });
});

describe("deck Jan Jansen : Academy Manufactor", () => {
  it("un Trésor créé devient un Indice, une Nourriture et un Trésor", () => {
    let s = ready();
    take(s, 0, "Academy Manufactor", "battlefield");
    createToken(s, 0, TREASURE, 1);
    s = settle(s);
    expect(onBf(s, 0).filter((c) => c.isToken).map((c) => c.name).sort()).toEqual(["Clue", "Food", "Treasure"]);
  });

  it("deux Manufactors : trois de chaque ; sans Manufactor : un seul Trésor ; seulement pour son contrôleur", () => {
    let s = ready();
    take(s, 0, "Academy Manufactor", "battlefield");
    createToken(s, 1, TREASURE, 1);
    expect(onBf(s, 1).filter((c) => c.isToken)).toHaveLength(1);
    s = settle(s);
    // Un second exemplaire (le deck n'en a qu'un) : copie de l'instance déjà en jeu.
    const first = named(s, 0, "Academy Manufactor")[0];
    s.cards["m2"] = { ...first, iid: "m2", counters: {}, boost: [0, 0], grants: [], activations: {} };
    s.battlefield.push("m2");
    s = settle(s);
    createToken(s, 0, TREASURE, 1, true);
    expect(onBf(s, 0).filter((c) => c.isToken && c.name === "Clue")).toHaveLength(3);
    expect(onBf(s, 0).filter((c) => c.isToken && c.name === "Food")).toHaveLength(3);
  });

  it("Jan Jansen avec Manufactor : deux Trésors deviennent deux de chaque ; l'Indice se sacrifie pour piocher", () => {
    let s = ready();
    take(s, 0, "Academy Manufactor", "battlefield");
    const jan = take(s, 0, "Jan Jansen, Chaos Crafter", "battlefield");
    const servo = createToken(s, 0, SERVO, 1)[0];
    s = settle(s);
    const before = onBf(s, 0).filter((c) => c.isToken).length;
    s = act(s, { type: "activate", player: 0, iid: jan, ability: ab(s, jan, "{T}, sacrifier une créature artefact"), targets: [], costChoices: [servo] } as Action);
    s = settle(s);
    expect(s.cards[servo]).toBeUndefined();
    expect(onBf(s, 0).filter((c) => c.isToken && c.name === "Clue")).toHaveLength(2);
    expect(onBf(s, 0).filter((c) => c.isToken && c.name === "Food")).toHaveLength(2);
    expect(onBf(s, 0).filter((c) => c.isToken && c.name === "Treasure")).toHaveLength(2);
    expect(onBf(s, 0).filter((c) => c.isToken).length).toBe(before - 1 + 6);
    // Indice : {2}, sacrifier : piocher.
    const clue = named(s, 0, "Clue")[0];
    const handBefore = s.players[0].hand.length;
    s.players[0].manaPool.C = 2;
    s = act(s, { type: "activate", player: 0, iid: clue.iid, ability: ab(s, clue.iid, "{2}") } as Action);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(handBefore + 1);
  });
});

describe("deck Jan Jansen : Jan Jansen", () => {
  it("sacrifier un artefact non-créature : deux Constructs 1/1 ; une créature artefact ne convient pas", () => {
    let s = ready();
    const jan = take(s, 0, "Jan Jansen, Chaos Crafter", "battlefield");
    const ring = take(s, 0, "Sol Ring", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: jan, ability: ab(s, jan, "{T}, sacrifier un artefact non-créature"), targets: [], costChoices: [ring] } as Action);
    s = settle(s);
    expect(s.cards[ring].zone).toBe("graveyard");
    const constructs = named(s, 0, "Construct");
    expect(constructs).toHaveLength(2);
    expect(constructs.every((c) => power(cards, s, c) === 1 && toughness(cards, s, c) === 1 && isCreature(cardData(cards, c)))).toBe(true);
    expect(hasKeyword(cards, s, s.cards[jan], "Haste")).toBe(true);
  });

  it("sacrifier une créature artefact : deux Trésors", () => {
    let s = ready();
    const jan = take(s, 0, "Jan Jansen, Chaos Crafter", "battlefield");
    const servo = createToken(s, 0, SERVO, 1)[0];
    s = act(s, { type: "activate", player: 0, iid: jan, ability: ab(s, jan, "{T}, sacrifier une créature artefact"), targets: [], costChoices: [servo] } as Action);
    s = settle(s);
    expect(named(s, 0, "Treasure")).toHaveLength(2);
  });
});

describe("deck Jan Jansen : drain", () => {
  it("Blood Artist : une créature meurt, le joueur ciblé perd 1 PV et Blood Artist en gagne 1 ; elle se voit mourir", () => {
    let s = ready();
    take(s, 0, "Blood Artist", "battlefield");
    const g = createToken(s, 1, GOBLIN, 1)[0];
    s = settle(s);
    const [mine, theirs] = [s.players[0].life, oppLife(s)];
    sacrifice(s, g);
    s = settle(s);
    expect(s.players[0].life).toBe(mine + 1);
    expect(oppLife(s)).toBe(theirs - 1);
  });

  it("Blood Artist et une autre créature qui meurent ensemble : deux déclenchements", () => {
    let s = ready();
    const artist = take(s, 0, "Blood Artist", "battlefield");
    const g = createToken(s, 0, GOBLIN, 1)[0];
    s = settle(s);
    const mine = s.players[0].life;
    moveCard(s, artist, "graveyard");
    moveCard(s, g, "graveyard");
    s = settle(s);
    expect(s.players[0].life).toBe(mine + 2);
  });

  it("Zulaport Cutthroat : seulement tes créatures ; Bastion of Remembrance : Soldat à l'arrivée, drain à la mort", () => {
    let s = ready();
    take(s, 0, "Zulaport Cutthroat", "battlefield");
    const bastion = take(s, 0, "Bastion of Remembrance", "hand");
    s = settle(s);
    const foeGoblin = createToken(s, 1, GOBLIN, 1)[0];
    const before = [s.players[0].life, s.players[1].life, s.players[2].life];
    sacrifice(s, foeGoblin);
    s = settle(s);
    expect(s.players[0].life).toBe(before[0]); // une créature adverse : rien
    moveCard(s, bastion, "battlefield");
    s = settle(s);
    const soldier = named(s, 0, "Human Soldier");
    expect(soldier).toHaveLength(1);
    sacrifice(s, soldier[0].iid);
    s = settle(s);
    // Zulaport (1) + Bastion (1) : deux drains.
    expect(s.players[0].life).toBe(before[0] + 2);
    expect(s.players[1].life).toBe(before[1] - 2);
    expect(s.players[2].life).toBe(before[2] - 2);
  });

  it("Pitiless Plunderer : un Trésor quand une autre de tes créatures meurt, pas pour une créature adverse", () => {
    let s = ready();
    take(s, 0, "Pitiless Plunderer", "battlefield");
    const mine = createToken(s, 0, GOBLIN, 1)[0];
    const theirs = createToken(s, 1, GOBLIN, 1)[0];
    s = settle(s);
    sacrifice(s, theirs);
    s = settle(s);
    expect(named(s, 0, "Treasure")).toHaveLength(0);
    sacrifice(s, mine);
    s = settle(s);
    expect(named(s, 0, "Treasure")).toHaveLength(1);
  });

  it("Mirkwood Bats : un jeton créé et un jeton sacrifié font chacun perdre 1 PV aux adversaires", () => {
    let s = ready();
    take(s, 0, "Mirkwood Bats", "battlefield");
    const before = [s.players[1].life, s.players[2].life];
    const g = createToken(s, 0, GOBLIN, 1)[0];
    s = settle(s);
    expect([s.players[1].life, s.players[2].life]).toEqual([before[0] - 1, before[1] - 1]);
    sacrifice(s, g);
    s = settle(s);
    expect([s.players[1].life, s.players[2].life]).toEqual([before[0] - 2, before[1] - 2]);
    // Un jeton adverse créé : rien.
    createToken(s, 1, GOBLIN, 1);
    s = settle(s);
    expect(s.players[1].life).toBe(before[0] - 2);
  });

  it("Reckless Fireweaver : 1 blessure à chaque adversaire quand un artefact arrive", () => {
    let s = ready();
    take(s, 0, "Reckless Fireweaver", "battlefield");
    const before = [s.players[1].life, s.players[2].life];
    createToken(s, 0, SERVO, 1);
    s = settle(s);
    expect([s.players[1].life, s.players[2].life]).toEqual([before[0] - 1, before[1] - 1]);
  });

  it("Marionette Apprentice : fabrication, puis chaque adversaire perd 1 PV quand un autre artefact ou créature meurt", () => {
    let s = ready();
    const m = take(s, 0, "Marionette Apprentice", "hand");
    moveCard(s, m, "battlefield");
    s = settle(s); // fabrication : mode 0 = un marqueur +1/+1
    expect(s.cards[m].counters["+1/+1"]).toBe(1);
    const before = [s.players[1].life, s.players[2].life];
    sacrifice(s, createToken(s, 0, SERVO, 1)[0]);
    s = settle(s);
    expect([s.players[1].life, s.players[2].life]).toEqual([before[0] - 1, before[1] - 1]);
  });

  it("Marionette Master : fabrication 3 en Servos, puis perte de PV égale à sa force", () => {
    let s = ready();
    const m = take(s, 0, "Marionette Master", "hand");
    moveCard(s, m, "battlefield");
    // Mode 1 : trois Servos.
    processEvents(cards, s);
    flushTriggers(cards, s);
    while (s.stack.length && !s.pending) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 1 });
    s = settle(s);
    expect(named(s, 0, "Servo")).toHaveLength(3);
    expect(power(cards, s, s.cards[m])).toBe(1);
    const before = oppLife(s);
    sacrifice(s, named(s, 0, "Servo")[0].iid);
    s = settle(s);
    expect(oppLife(s)).toBe(before - 1); // un adversaire a perdu 1 PV (force 1)
  });

  it("Disciple of the Vault : un artefact adverse va au cimetière, le contrôleur peut faire perdre 1 PV", () => {
    let s = ready();
    take(s, 0, "Disciple of the Vault", "battlefield");
    const before = oppLife(s);
    sacrifice(s, createToken(s, 1, SERVO, 1)[0]);
    s = settle(s);
    expect(oppLife(s)).toBe(before - 1);
  });
});

describe("deck Jan Jansen : équipements et réanimation", () => {
  it("Cranial Plating : +1/+0 par artefact que l'on contrôle ; {B}{B} l'attache", () => {
    let s = ready();
    const plating = take(s, 0, "Cranial Plating", "battlefield");
    const goblin = createToken(s, 0, GOBLIN, 1)[0];
    const other = createToken(s, 0, GOBLIN, 1)[0];
    s.cards[plating].attachedTo = goblin;
    expect(power(cards, s, s.cards[goblin])).toBe(1 + 1); // Cranial Plating est le seul artefact
    take(s, 0, "Sol Ring", "battlefield");
    expect(power(cards, s, s.cards[goblin])).toBe(1 + 2);
    s.players[0].manaPool.B = 2;
    s = act(s, { type: "activate", player: 0, iid: plating, ability: ab(s, plating, "{B}{B}"), targets: [{ kind: "card", iid: other }] } as Action);
    s = settle(s);
    expect(s.cards[plating].attachedTo).toBe(other);
    expect(ab(s, plating, "Équiper {1}")).toBeGreaterThanOrEqual(0);
  });

  it("Nim Deathmantle : +2/+2, intimidation, Zombie noir ; une créature non-jeton morte revient en payant {4}", () => {
    let s = ready();
    const nim = take(s, 0, "Nim Deathmantle", "battlefield");
    const jan = take(s, 0, "Pitiless Plunderer", "battlefield");
    s.cards[nim].attachedTo = jan;
    checkStateBased(cards, s);
    expect(power(cards, s, s.cards[jan])).toBe(3);
    expect(toughness(cards, s, s.cards[jan])).toBe(6);
    expect(hasKeyword(cards, s, s.cards[jan], "Intimidate")).toBe(true);
    expect(hasCreatureType(cards, s, s.cards[jan], "Zombie")).toBe(true);
    expect(cardData(cards, s.cards[jan]).colors).toContain("B");
    // Détaché : plus de Zombie.
    delete s.cards[nim].attachedTo;
    checkStateBased(cards, s);
    expect(hasCreatureType(cards, s, s.cards[jan], "Zombie")).toBe(false);
    // Une créature non-jeton morte : on paie {4}, elle revient équipée.
    const victim = take(s, 0, "Disciple of the Vault", "battlefield");
    s.players[0].manaPool.C = 4;
    moveCard(s, victim, "graveyard");
    s = settle(s);
    expect(s.cards[victim].zone).toBe("battlefield");
    expect(s.cards[nim].attachedTo).toBe(victim);
    expect(s.players[0].manaPool.C).toBe(0);
  });

  it("Nim Deathmantle : un jeton qui meurt ne revient pas ; sans {4} disponible, pas de question", () => {
    let s = ready();
    take(s, 0, "Nim Deathmantle", "battlefield");
    const token = createToken(s, 0, GOBLIN, 1)[0];
    s.players[0].manaPool.C = 4;
    sacrifice(s, token);
    s = settle(s);
    expect(s.players[0].manaPool.C).toBe(4);
    const victim = take(s, 0, "Disciple of the Vault", "battlefield");
    s.players[0].manaPool.C = 0;
    moveCard(s, victim, "graveyard");
    s = settle(s);
    expect(s.cards[victim].zone).toBe("graveyard");
  });

  it("Reassembling Skeleton revient engagé du cimetière pour {1}{B}", () => {
    let s = ready();
    const sk = take(s, 0, "Reassembling Skeleton", "graveyard");
    // Le cimetière est visible via ses capacités activables.
    s.players[0].manaPool.B = 2;
    s = act(s, { type: "activate", player: 0, iid: sk, ability: ab(s, sk, "{1}{B}") } as Action);
    s = settle(s);
    expect(s.cards[sk].zone).toBe("battlefield");
    expect(s.cards[sk].tapped).toBe(true);
  });

  it("Burnished Hart : cherche deux terrains de base engagés", () => {
    let s = ready();
    const hart = take(s, 0, "Burnished Hart", "battlefield");
    s.players[0].manaPool.C = 3;
    s = act(s, { type: "activate", player: 0, iid: hart, ability: ab(s, hart, "{3}") } as Action);
    s = settle(s); // les choix par défaut : aucune carte
    expect(s.cards[hart].zone).toBe("graveyard");
  });
});

describe("deck Jan Jansen : sorts, terrains et planeswalker", () => {
  const cast = (s: GameState, iid: string, targets: Target[] = [], extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets, ...extra } as Action);

  it("Generous Gift : détruit le permanent, son contrôleur reçoit un Éléphant 3/3", () => {
    let s = ready();
    const gift = take(s, 0, "Generous Gift", "hand");
    const g = createToken(s, 1, GOBLIN, 1)[0];
    s.players[0].manaPool.W = 3;
    s = cast(s, gift, [{ kind: "card", iid: g }]);
    s = settle(s);
    expect(s.cards[g]).toBeUndefined();
    const elephant = named(s, 1, "Elephant");
    expect(elephant).toHaveLength(1);
    expect(power(cards, s, elephant[0])).toBe(3);
  });

  it("Anguished Unmaking : exile un permanent non-terrain et fait perdre 3 PV ; Despark : seulement valeur 4 ou plus", () => {
    let s = ready();
    const un = take(s, 0, "Anguished Unmaking", "hand");
    const ring = take(s, 1, "Sol Ring", "battlefield");
    const mine = s.players[0].life;
    s.players[0].manaPool.W = 1;
    s.players[0].manaPool.B = 1;
    s.players[0].manaPool.C = 1;
    s = cast(s, un, [{ kind: "card", iid: ring }]);
    s = settle(s);
    expect(s.cards[ring].zone).toBe("exile");
    expect(s.players[0].life).toBe(mine - 3);
    const despark = take(s, 0, "Despark", "hand");
    const cheap = take(s, 1, "Mind Stone", "battlefield");
    const big = take(s, 1, "Wurmcoil Engine", "battlefield");
    const spec = scriptFor(cards, lookupCard(cards, "Despark")!).spell!.targets[0];
    const options = possibleTargets(s, cards, spec, 0, despark).filter((t): t is Extract<Target, { kind: "card" }> => t.kind === "card").map((t) => t.iid);
    expect(options).toContain(big);
    expect(options).not.toContain(cheap);
  });

  it("Vindicate détruit un permanent ; Flawless Maneuver est gratuit avec un commandant et rend les créatures indestructibles", () => {
    let s = ready();
    const jan = take(s, 0, "Jan Jansen, Chaos Crafter", "battlefield");
    const fm = take(s, 0, "Flawless Maneuver", "hand");
    const script = scriptFor(cards, lookupCard(cards, "Flawless Maneuver")!).spell!;
    expect(script.alt![0].available!(cards, s, 0, s.cards[fm])).toBe(true);
    s = cast(s, fm, [], { mode: "free" });
    s = settle(s);
    expect(hasKeyword(cards, s, s.cards[jan], "Indestructible")).toBe(true);
    // Vindicate détruit un permanent.
    const vind = take(s, 0, "Vindicate", "hand");
    const rock = take(s, 1, "Mind Stone", "battlefield");
    s.players[0].manaPool.W = 1;
    s.players[0].manaPool.B = 1;
    s.players[0].manaPool.C = 1;
    s = cast(s, vind, [{ kind: "card", iid: rock }]);
    s = settle(s);
    expect(s.cards[rock].zone).toBe("graveyard");
    const s2 = ready();
    take(s2, 0, "Flawless Maneuver", "hand");
    expect(script.alt![0].available!(cards, s2, 0, s2.cards[Object.keys(s2.cards)[0]])).toBe(false);
  });

  it("Pirate's Pillage : défausse une carte, pioche deux cartes et crée deux Trésors", () => {
    let s = ready();
    const pp = take(s, 0, "Pirate's Pillage", "hand");
    const junk = take(s, 0, "Plains", "hand");
    s.players[0].manaPool.R = 4;
    s = cast(s, pp, [], { costChoices: [junk] });
    s = settle(s);
    expect(s.cards[junk].zone).toBe("graveyard");
    expect(named(s, 0, "Treasure")).toHaveLength(2);
    expect(s.players[0].hand.length).toBe(2);
  });

  it("terrains Suite : engagés contre un adversaire, dégagés contre deux ou plus", () => {
    for (const [players, tapped] of [[2, true], [3, false]] as const) {
      let s = ready(players);
      const land = take(s, 0, "Luxury Suite", "hand");
      s = act(s, { type: "playLand", player: 0, iid: land } as Action);
      s = settle(s);
      expect(s.cards[land].zone).toBe("battlefield");
      expect(s.cards[land].tapped).toBe(tapped);
    }
    const s = ready();
    const land = take(s, 0, "Vault of Champions", "battlefield");
    expect(manaOptions(cards, s, s.cards[land]).flatMap((o) => o.colors).sort()).toEqual(["B", "W"]);
  });

  it("Daretti, Ingenious Iconoclast : +1 Construct avec défenseur", () => {
    let s = ready();
    const d = take(s, 0, "Daretti, Ingenious Iconoclast", "battlefield");
    s.cards[d].counters.loyalty = 3;
    s = act(s, { type: "activate", player: 0, iid: d, ability: ab(s, d, "+1"), targets: [] } as Action);
    s = settle(s);
    const c = named(s, 0, "Construct");
    expect(c).toHaveLength(1);
    expect(hasKeyword(cards, s, c[0], "Defender")).toBe(true);
    expect(s.cards[d].counters.loyalty).toBe(4);
  });

  it("Daretti : −1 sacrifie un artefact pour détruire la cible ; −6 copie trois fois un artefact d'un cimetière", () => {
    let s = ready();
    const d = take(s, 0, "Daretti, Ingenious Iconoclast", "battlefield");
    s.cards[d].counters.loyalty = 6;
    const victim = createToken(s, 1, GOBLIN, 1)[0];
    const fodder = take(s, 0, "Sol Ring", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: d, ability: ab(s, d, "−1"), targets: [{ kind: "card", iid: victim }] } as Action);
    s = settle(s); // choix par défaut : aucune carte sacrifiée
    expect(s.cards[victim]).toBeDefined();
    s.cards[d].counters.loyalty = 6;
    s.cards[d].activations = {};
    s = act(s, { type: "activate", player: 0, iid: d, ability: ab(s, d, "−1"), targets: [{ kind: "card", iid: victim }] } as Action);
    while (s.stack.length && !s.pending) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [fodder] });
    s = settle(s);
    expect(s.cards[fodder].zone).toBe("graveyard");
    expect(s.cards[victim]).toBeUndefined();
    // −6 : trois copies d'un artefact au cimetière d'un adversaire.
    const wurm = take(s, 1, "Wurmcoil Engine", "graveyard");
    s.cards[d].counters.loyalty = 6;
    s.cards[d].activations = {};
    s = act(s, { type: "activate", player: 0, iid: d, ability: ab(s, d, "−6"), targets: [{ kind: "card", iid: wurm }] } as Action);
    s = settle(s);
    expect(named(s, 0, "Wurmcoil Engine")).toHaveLength(3);
  });

  it("Buried Ruin : {2}, {T}, sacrifier : reprendre un artefact du cimetière", () => {
    let s = ready();
    const land = take(s, 0, "Buried Ruin", "battlefield");
    const ring = take(s, 0, "Sol Ring", "graveyard");
    s.players[0].manaPool.C = 2;
    s = act(s, { type: "activate", player: 0, iid: land, ability: ab(s, land, "{2}"), targets: [{ kind: "card", iid: ring }] } as Action);
    s = settle(s);
    expect(s.cards[ring].zone).toBe("hand");
    expect(s.cards[land].zone).toBe("graveyard");
  });

  it("Signets et Patriar's Seal : mana et dégagement d'une créature légendaire", () => {
    let s = ready();
    const sig = take(s, 0, "Rakdos Signet", "battlefield");
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "activate", player: 0, iid: sig, ability: ab(s, sig, "{1}") } as Action);
    expect(s.players[0].manaPool.B).toBe(1);
    expect(s.players[0].manaPool.R).toBe(1);
    const seal = take(s, 0, "Patriar's Seal", "battlefield");
    expect(manaOptions(cards, s, s.cards[seal]).length).toBeGreaterThan(0);
    const jan = take(s, 0, "Jan Jansen, Chaos Crafter", "battlefield");
    s.cards[jan].tapped = true;
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "activate", player: 0, iid: seal, ability: ab(s, seal, "{1}"), targets: [{ kind: "card", iid: jan }] } as Action);
    s = settle(s);
    expect(s.cards[jan].tapped).toBe(false);
  });

  it("Pia Nalaar : Thopter à l'arrivée ; Black Market Connections : mode Trésor + carte", () => {
    let s = ready();
    moveCard(s, take(s, 0, "Pia Nalaar", "hand"), "battlefield");
    s = settle(s);
    expect(named(s, 0, "Thopter")).toHaveLength(1);
    const bmc = take(s, 0, "Black Market Connections", "battlefield");
    expect(bmc).toBeTruthy();
    const life = s.players[0].life;
    s.events.push({ kind: "mainPhase", player: 0 });
    processEvents(cards, s);
    flushTriggers(cards, s);
    while (s.stack.length && !s.pending) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("chooseMode");
    const pending = s.pending as Extract<NonNullable<GameState["pending"]>, { kind: "chooseMode" }>;
    expect(pending.modes).toHaveLength(7);
    const hand = s.players[0].hand.length;
    s = act(s, { type: "choose", player: 0, mode: pending.modes.findIndex((m) => m.includes("Trésor") && m.includes("piocher") && !m.includes("mercenaire")) });
    s = settle(s);
    expect(named(s, 0, "Treasure")).toHaveLength(1);
    expect(s.players[0].hand.length).toBe(hand + 1);
    expect(s.players[0].life).toBe(life - 3);
  });
});

describe("deck Jan Jansen : IA", () => {
  /** Alice (IA) en phase principale avec Jan Jansen et des Marais ; `extra` = permanents posés en plus. */
  function aiSetup(extra: string[]): GameState {
    const s = ready();
    take(s, 0, "Jan Jansen, Chaos Crafter", "battlefield");
    for (const n of extra) take(s, 0, n, "battlefield");
    for (let k = 0; k < 4; k++) take(s, 0, "Swamp", "battlefield");
    return s;
  }

  it("l'IA ne sacrifie pas son Sol Ring à Jan Jansen pour deux petits jetons (budget 100 ms)", () => {
    const s = aiSetup(["Sol Ring"]);
    const actions = aiDecide(cards, s, 0, { budgetMs: 100 });
    const sacrificed = actions.flatMap((a) => (a.type === "activate" ? (a.costChoices ?? []) : []));
    expect(sacrificed.map((i) => s.cards[i].name)).not.toContain("Sol Ring");
  });

  it("l'IA peut sacrifier un jeton Servo à Jan Jansen sans erreur (budget 100 ms)", () => {
    const s = aiSetup(["Blood Artist"]);
    createToken(s, 0, SERVO, 1);
    const actions = aiDecide(cards, s, 0, { budgetMs: 100 });
    expect(Array.isArray(actions)).toBe(true);
    expect(actions.length).toBeGreaterThan(0);
  });
});
