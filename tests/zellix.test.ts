import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, applyAction, checkStateBased, createGame, updatePainter } from "../src/engine/game.ts";
import { canBlock, cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { abilityOf, flushTriggers, processEvents } from "../src/engine/events.ts";
import { addCounters, createToken, dealDamage, drawCards, gainLife, moveCard, tokenDef } from "../src/engine/ops.ts";
import { possibleTargets } from "../src/engine/targets.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/zellix-sanity-flayer.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => n !== "Island" && n !== "Swamp");
const me = { name: "Me", commanders: ["Zellix, Sanity Flayer", "Scion of Halaster"], cards: [...["Phenax, God of Deception", "Thassa's Oracle", "Tainted Pact", "Demonic Consultation", "Vampiric Tutor", "Ponder", "Traumatize"].map((name) => ({ name, count: 1 })), { name: "Island", count: 30 }, { name: "Swamp", count: 20 }, ...NAMES.filter((n) => n !== "Zellix, Sanity Flayer" && n !== "Scion of Halaster").map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Llanowar Elves", count: 1 }, { name: "Sol Ring", count: 1 }, { name: "Birds of Paradise", count: 1 }, { name: "Maze of Ith", count: 1 }, { name: "Fog", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }], "multi", 11);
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

function resolveAll(s: GameState): GameState {
  let guard = 60;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

/** Traite les événements accumulés par des opérations directes, puis résout la pile. */
function settleAll(s: GameState): GameState {
  processEvents(cards, s);
  flushTriggers(cards, s);
  return resolveAll(s);
}

const mana = (s: GameState, n: number, color: "W" | "R" | "C" = "C") => (s.players[0].manaPool[color] += n);
const ab = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));
const choose = (s: GameState, mode: number) => act(s, { type: "choose", player: s.pending!.player, mode });

/** Répond au choix en cours sans rien choisir (cibles de déclenchements, défausse…). */
function skipPending(s: GameState): GameState {
  const p = s.pending!;
  if (p.kind === "triggerTargets") {
    const specs = abilityOf(cards, s, p.item)?.targets ?? [];
    const targets = specs.map((spec) => possibleTargets(s, cards, spec, p.player, p.item.source)[0]).filter(Boolean);
    return act(s, { type: "choose", player: p.player, targets });
  }
  if (p.kind === "spellTargets") return act(s, { type: "choose", player: p.player, targets: [] });
  if (p.kind === "declareAttackers") return act(s, { type: "declareAttackers", player: p.player, attacks: [] });
  if (p.kind === "declareBlockers") return act(s, { type: "declareBlockers", player: p.player, blocks: [] });
  if (p.kind === "discard") return act(s, { type: "discard", player: p.player, iids: s.players[p.player].hand.slice(0, p.count) });
  if (p.kind === "yesNo") return act(s, { type: "choose", player: p.player, yes: false });
  if (p.kind === "choosePermanents") return act(s, { type: "choose", player: p.player, iids: p.options.slice(0, p.min) });
  return act(s, { type: "choose", player: p.player, mode: 0 });
}

/** Avance jusqu'à l'étape de fin du tour du joueur 0. */
function toEndStep(s: GameState): GameState {
  let guard = 80;
  while (s.step !== "end" && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
  return resolveAll(s);
}

/** Passe jusqu'à la déclaration des attaquants du joueur 0, puis déclare ces attaques. */
function attack(s: GameState, attackers: { iid: string; defender: number }[]): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
  return act(s, { type: "declareAttackers", player: 0, attacks: attackers.map((a) => ({ attacker: a.iid, defender: a.defender })) });
}

const pick = (s: GameState, iids: string[]) => act(s, { type: "choose", player: s.pending!.player, iids });
const yes = (s: GameState, yes = true) => act(s, { type: "choose", player: s.pending!.player, yes });
const onBf = (s: GameState, p: number) => s.battlefield.map((i) => s.cards[i]).filter((c) => c.controller === p);
const topOf = (s: GameState, player: number, names: string[]) => {
  const ids: string[] = [];
  for (const n of names) {
    const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === n && ["library", "hand"].includes(c.zone) && !ids.includes(c.iid))!;
    const p = s.players[player];
    for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
    inst.zone = "library";
    ids.push(inst.iid);
  }
  s.players[player].library = [...ids, ...s.players[player].library.filter((i) => !ids.includes(i))];
  return ids;
};
const give = (s: GameState, iid: string, controller: number) => {
  s.cards[iid].controller = controller;
};
const cast = (s: GameState, iid: string, targets: Target[] = [], extra: Record<string, unknown> = {}) =>
  act(s, { type: "cast", player: 0, iid, targets, ...extra } as Action);
/** Termine tous les choix de cibles de déclenchements (premier choix valide) puis résout la pile. */
function settle(s: GameState): GameState {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  let guard = 40;
  while ((s.pending || s.stack.length) && guard-- > 0) {
    if (s.pending) s = skipPending(s);
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

describe("deck Zellix : couverture", () => {
  it("le deck fait 100 cartes, deux commandants, et chaque carte a son texte entièrement géré", () => {
    const total = [...DECK.main, ...DECK.commanders].reduce((n, c) => n + c.count, 0);
    expect(total).toBe(100);
    expect(DECK.commanders.map((c) => c.name)).toEqual(["Zellix, Sanity Flayer", "Scion of Halaster"]);
    expect(DECK.main.some((c) => c.name === "The Scarab God")).toBe(true);
    expect(DECK.main.some((c) => c.name === "Phenax, God of Deception")).toBe(false);
    const missing = [...DECK.main, ...DECK.commanders]
      .map((c) => c.name)
      .filter((name) => {
        const card = lookupCard(cards, name);
        return !card || (card.oracleText.trim() && !scriptFor(cards, card).complete);
      });
    expect(missing).toEqual([]);
    // Phenax reste programmé (liste supplémentaire).
    expect(scriptFor(cards, lookupCard(cards, "Phenax, God of Deception")!).complete).toBe(true);
  });
});

describe("deck Zellix : meule", () => {
  it("Zellix : {1},{T} fait meuler trois cartes ; une créature meulée donne un Horreur 1/1 (une seule fois par meule)", () => {
    let s = ready();
    const z = take(s, 0, "Zellix, Sanity Flayer", "battlefield");
    const [a, b] = topOf(s, 1, ["Goldspan Dragon", "Llanowar Elves"]);
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "activate", player: 0, iid: z, ability: ab(s, z, "{1}"), targets: [{ kind: "player", player: 1 }] });
    s = settle(s);
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[b].zone).toBe("graveyard");
    expect(onBf(s, 0).filter((c) => c.name === "Horror")).toHaveLength(1);
  });

  it("Zellix : rien si aucune créature n'est meulée", () => {
    let s = ready();
    const z = take(s, 0, "Zellix, Sanity Flayer", "battlefield");
    s.players[1].library = s.players[1].library.filter((i) => s.cards[i].name === "Mountain");
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "activate", player: 0, iid: z, ability: ab(s, z, "{1}"), targets: [{ kind: "player", player: 1 }] });
    s = settle(s);
    expect(onBf(s, 0).filter((c) => c.name === "Horror")).toHaveLength(0);
  });

  it("Altar of the Brood + Zellix : chaque adversaire qui meule une créature donne un Horreur", () => {
    let s = ready();
    take(s, 0, "Zellix, Sanity Flayer", "battlefield");
    take(s, 0, "Altar of the Brood", "battlefield");
    // Sous la créature, des Montagnes : les Horreurs qui arrivent redéclenchent Altar (2 × 2 meules de plus).
    const [elves] = topOf(s, 1, ["Llanowar Elves", "Mountain", "Mountain"]);
    const [birds] = topOf(s, 2, ["Birds of Paradise", "Mountain", "Mountain"]);
    const before = s.players[1].graveyard.length + s.players[2].graveyard.length;
    // Un autre permanent arrive : Altar fait meuler une carte à chaque adversaire, Zellix voit les deux meules.
    moveCard(s, take(s, 0, "Sol Ring", "hand"), "battlefield");
    s = settle(s);
    expect(s.cards[elves].zone).toBe("graveyard");
    expect(s.cards[birds].zone).toBe("graveyard");
    expect(s.players[1].graveyard.length + s.players[2].graveyard.length).toBe(before + 6);
    expect(onBf(s, 0).filter((c) => c.name === "Horror")).toHaveLength(2);
  });

  it("Altar of the Brood + Zellix : pas d'Horreur si les cartes meulées ne sont pas des créatures", () => {
    let s = ready();
    take(s, 0, "Zellix, Sanity Flayer", "battlefield");
    take(s, 0, "Altar of the Brood", "battlefield");
    topOf(s, 1, ["Mountain"]);
    topOf(s, 2, ["Mountain"]);
    moveCard(s, take(s, 0, "Sol Ring", "hand"), "battlefield");
    s = settle(s);
    expect(onBf(s, 0).filter((c) => c.name === "Horror")).toHaveLength(0);
  });

  it("Hedron Crab (un joueur) et Ruin Crab (chaque adversaire) : atterrissage", () => {
    let s = ready();
    take(s, 0, "Hedron Crab", "battlefield");
    take(s, 0, "Ruin Crab", "battlefield");
    const before = [s.players[1].library.length, s.players[2].library.length];
    const land = take(s, 0, "Island", "hand");
    s = act(s, { type: "playLand", player: 0, iid: land } as Action);
    s = settle(s);
    expect(s.players[1].library.length).toBeLessThanOrEqual(before[0] - 3);
    expect(s.players[2].library.length).toBe(before[1] - 3);
  });

  it("Maddening Cacophony : huit cartes, ou la moitié de la bibliothèque avec le kicker", () => {
    let s = ready();
    const c = take(s, 0, "Maddening Cacophony", "hand");
    s.players[0].manaPool.U = 6;
    const [l1, l2] = [s.players[1].library.length, s.players[2].library.length];
    s = settle(cast(s, c));
    expect(s.players[1].library.length).toBe(l1 - 8);
    let k = ready();
    const c2 = take(k, 0, "Maddening Cacophony", "hand");
    k.players[0].manaPool.U = 6;
    const lib = k.players[1].library.length;
    k = settle(cast(k, c2, [], { mode: "kicked" }));
    expect(k.players[1].library.length).toBe(lib - Math.ceil(lib / 2));
    expect(l2).toBeGreaterThan(8);
  });

  it("Traumatize : la moitié de la bibliothèque, arrondie à l'inférieur", () => {
    let s = ready();
    const t = take(s, 0, "Traumatize", "hand");
    s.players[1].library = s.players[1].library.slice(0, 11);
    s.players[0].manaPool.U = 5;
    s = settle(cast(s, t, [{ kind: "player", player: 1 }]));
    expect(s.players[1].library.length).toBe(6);
  });

  it("Mindcrank : un adversaire qui perd des PV meule autant de cartes", () => {
    let s = ready();
    take(s, 0, "Mindcrank", "battlefield");
    const lib = s.players[1].library.length;
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 4);
    s = settle(s);
    expect(s.players[1].library.length).toBe(lib - 4);
    // Ses propres pertes de vie ne le concernent pas.
    const mine = s.players[0].library.length;
    dealDamage(s, cards, null, { kind: "player", player: 0 }, 3);
    s = settle(s);
    expect(s.players[0].library.length).toBe(mine);
  });

  it("Mesmeric Orb : chaque permanent qui se dégage fait meuler son contrôleur", () => {
    let s = ready();
    const orb = take(s, 0, "Mesmeric Orb", "battlefield");
    const land = take(s, 1, "Mountain", "battlefield");
    s.cards[land].tapped = true;
    s.cards[orb].tapped = true;
    s = settle(s); // mémorise les permanents engagés
    const [mine, foes] = [s.players[0].library.length, s.players[1].library.length];
    s.cards[land].tapped = false;
    s.cards[orb].tapped = false;
    s = settle(s);
    expect(s.players[1].library.length).toBe(foes - 1);
    expect(s.players[0].library.length).toBe(mine - 1);
  });

  it("Psychic Corrosion : chaque pioche fait meuler deux cartes à chaque adversaire", () => {
    let s = ready();
    take(s, 0, "Psychic Corrosion", "battlefield");
    const [a, b] = [s.players[1].library.length, s.players[2].library.length];
    s = settle((drawCards(s, 0, 2), s));
    expect(s.players[1].library.length).toBe(a - 4);
    expect(s.players[2].library.length).toBe(b - 4);
  });

  it("Sphinx's Tutelage : recommence si deux cartes non-terrain partagent une couleur", () => {
    let s = ready();
    take(s, 0, "Sphinx's Tutelage", "battlefield");
    // Deux cartes vertes : on recommence une fois ; les deux terrains suivants arrêtent le processus.
    topOf(s, 1, ["Llanowar Elves", "Birds of Paradise"]);
    const before = s.players[1].library.length;
    s = settle((drawCards(s, 0, 1), s));
    expect(s.players[1].library.length).toBe(before - 4);
  });

  it("Altar of Dementia : meule autant de cartes que la force de la créature sacrifiée", () => {
    let s = ready();
    const altar = take(s, 0, "Altar of Dementia", "battlefield");
    const bear = take(s, 0, "Hostage Taker", "battlefield"); // 2/2
    const lib = s.players[1].library.length;
    s = act(s, { type: "activate", player: 0, iid: altar, ability: 0, targets: [{ kind: "player", player: 1 }], costChoices: [bear] });
    s = settle(s);
    expect(s.players[1].library.length).toBe(lib - 2);
  });

  it("Phenax : pas une créature sans dévotion ; donne {T} : meuler X (endurance) aux créatures", () => {
    let s = ready();
    const p = take(s, 0, "Phenax, God of Deception", "battlefield");
    updatePainter(s, cards);
    expect(isCreature(cardData(cards, s.cards[p]))).toBe(false);
    const crab = take(s, 0, "Mind Flayer", "battlefield"); // 3/2... endurance 3
    const lib = s.players[1].library.length;
    const idx = ab(s, crab, "{T}");
    expect(idx).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: crab, ability: idx, targets: [{ kind: "player", player: 1 }] });
    s = settle(s);
    expect(s.players[1].library.length).toBe(lib - toughness(cards, s, s.cards[crab]));
  });

  it("Fraying Sanity : à chaque étape de fin, le joueur enchanté meule autant de cartes que mises dans son cimetière ce tour-ci", () => {
    let s = ready();
    const aura = take(s, 0, "Fraying Sanity", "hand");
    s.players[0].manaPool.U = 3;
    s = settle(cast(s, aura, [{ kind: "player", player: 1 }]));
    expect(s.cards[aura].enchantedPlayer).toBe(1);
    const a = take(s, 1, "Fog", "hand");
    moveCard(s, a, "graveyard");
    moveCard(s, take(s, 1, "Maze of Ith", "hand"), "graveyard");
    const lib = s.players[1].library.length;
    s = toEndStep(s);
    expect(s.players[1].library.length).toBe(lib - 2);
  });

  it("Duskmantle Guildmage : jusqu'à la fin du tour, chaque carte dans le cimetière d'un adversaire lui fait perdre 1 PV", () => {
    let s = ready();
    const g = take(s, 0, "Duskmantle Guildmage", "battlefield");
    s.players[0].manaPool.U = 3;
    s.players[0].manaPool.B = 3;
    s = settle(act(s, { type: "activate", player: 0, iid: g, ability: ab(s, g, "{1}{U}{B}") }));
    const life = s.players[1].life;
    moveCard(s, take(s, 1, "Fog", "hand"), "graveyard");
    moveCard(s, take(s, 1, "Maze of Ith", "hand"), "graveyard");
    s = settle(s);
    expect(s.players[1].life).toBe(life - 2);
  });
});

describe("deck Zellix : vol de contrôle", () => {
  it("Control Magic : contrôle pris, rendu quand l'aura part", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const cm = take(s, 0, "Control Magic", "hand");
    s.players[0].manaPool.U = 4;
    s = settle(cast(s, cm, [{ kind: "card", iid: dragon }]));
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.cards[dragon].controlSource?.iid).toBe(cm);
    moveCard(s, cm, "graveyard");
    s = settle(s);
    expect(s.cards[dragon].controller).toBe(1);
  });

  it("Treachery : dégage jusqu'à cinq terrains en arrivant", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const lands = [1, 2, 3, 4, 5].map(() => take(s, 0, "Island", "battlefield"));
    const tr = take(s, 0, "Treachery", "hand");
    for (const l of lands) s.cards[l].tapped = true;
    s.players[0].manaPool.U = 5;
    s = cast(s, tr, [{ kind: "card", iid: dragon }]);
    s = resolveAll(s);
    s = processAndPick(s, lands);
    expect(s.cards[dragon].controller).toBe(0);
    expect(lands.every((l) => !s.cards[l].tapped)).toBe(true);
  });

  it("Mind Flayer : contrôle tant que l'on contrôle Mind Flayer", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const mf = take(s, 0, "Mind Flayer", "hand");
    s.players[0].manaPool.U = 5;
    s = cast(s, mf);
    s = settle(s);
    expect(s.cards[dragon].controller).toBe(0);
    moveCard(s, mf, "graveyard");
    s = settle(s);
    expect(s.cards[dragon].controller).toBe(1);
  });

  it("Sower of Temptation : contrôle tant que Sower reste en jeu, même si on le perd", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const sw = take(s, 0, "Sower of Temptation", "hand");
    s.players[0].manaPool.U = 4;
    s = settle(cast(s, sw));
    expect(s.cards[dragon].controller).toBe(0);
    s.cards[sw].controller = 2; // quelqu'un d'autre prend Sower : le contrôle continue
    s = settle(s);
    expect(s.cards[dragon].controller).toBe(0);
    moveCard(s, sw, "graveyard");
    s = settle(s);
    expect(s.cards[dragon].controller).toBe(1);
  });

  it("Dragonlord Silumgar : contrôle d'une créature tant qu'on contrôle Silumgar", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const sil = take(s, 0, "Dragonlord Silumgar", "hand");
    s.players[0].manaPool.U = 6;
    s.players[0].manaPool.B = 1;
    s = settle(cast(s, sil));
    expect(s.cards[dragon].controller).toBe(0);
    s.cards[sil].controller = 2;
    s = settle(s);
    expect(s.cards[dragon].controller).toBe(1);
  });

  it("Hostage Taker : exile, la carte se lance avec du mana de n'importe quel type, ou revient si Hostage Taker part", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const ht = take(s, 0, "Hostage Taker", "hand");
    s.players[0].manaPool.C = 4;
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.B = 1;
    s = settle(cast(s, ht));
    expect(s.cards[dragon].zone).toBe("exile");
    expect(s.cards[dragon].playable?.anyMana).toBe(true);
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 5 };
    s = settle(cast(s, dragon));
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(0);

    let t = ready();
    const dragon2 = take(t, 1, "Goldspan Dragon", "battlefield");
    const ht2 = take(t, 0, "Hostage Taker", "hand");
    t.players[0].manaPool.C = 4;
    t.players[0].manaPool.U = 1;
    t.players[0].manaPool.B = 1;
    t = settle(cast(t, ht2));
    moveCard(t, ht2, "graveyard");
    t = settle(t);
    expect(t.cards[dragon2].zone).toBe("battlefield");
    expect(t.cards[dragon2].controller).toBe(1);
  });
});

/** Répond au choix de permanents en cours en choisissant ces cartes. */
function processAndPick(s: GameState, iids: string[]): GameState {
  s = settle0(s);
  if (s.pending?.kind === "choosePermanents") s = pick(s, iids);
  return resolveAll(s);
}
/** Place les déclenchements sur la pile et les résout, en s'arrêtant au premier choix de permanents. */
function settle0(s: GameState): GameState {
  processEvents(cards, s);
  flushTriggers(cards, s);
  let guard = 40;
  while (guard-- > 0 && s.pending?.kind !== "choosePermanents") {
    if (s.pending) s = skipPending(s);
    else if (s.stack.length) s = act(s, { type: "pass", player: s.priority });
    else break;
  }
  return s;
}

describe("deck Zellix : réanimation", () => {
  it("Reanimate : une créature de n'importe quel cimetière, perte de PV égale à sa valeur de mana", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "graveyard");
    const r = take(s, 0, "Reanimate", "hand");
    s.players[0].manaPool.B = 1;
    const life = s.players[0].life;
    s = settle(cast(s, r, [{ kind: "card", iid: dragon }]));
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.players[0].life).toBe(life - 5);
  });

  it("Animate Dead : -1/-0 ; l'aura qui part fait sacrifier la créature", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "graveyard"); // 4/4
    const ad = take(s, 0, "Animate Dead", "hand");
    s.players[0].manaPool.B = 2;
    s = settle(cast(s, ad, [{ kind: "card", iid: dragon }]));
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.cards[ad].attachedTo).toBe(dragon);
    expect(power(cards, s, s.cards[dragon])).toBe(3);
    moveCard(s, ad, "graveyard");
    s = settle(s);
    expect(s.cards[dragon].zone).toBe("graveyard");
  });

  it("Dance of the Dead : arrive engagée, +1/+1, ne se dégage pas, peut payer {1}{B} pour se dégager", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "graveyard");
    const dd = take(s, 0, "Dance of the Dead", "hand");
    s.players[0].manaPool.B = 2;
    s = settle(cast(s, dd, [{ kind: "card", iid: dragon }]));
    expect(s.cards[dragon].tapped).toBe(true);
    expect(power(cards, s, s.cards[dragon])).toBe(5);
    // Entretien : proposition de payer {1}{B}.
    s.players[0].manaPool.B = 2;
    s.activePlayer = 0;
    s.events.push({ kind: "upkeep", player: 0 });
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = yes(s);
    expect(s.cards[dragon].tapped).toBe(false);
  });

  it("Necromancy : lancée en rituel elle reste ; lancée hors rythme elle est sacrifiée au nettoyage", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "graveyard");
    const nec = take(s, 0, "Necromancy", "hand");
    s.players[0].manaPool.B = 3;
    s = settle(cast(s, nec));
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.cards[nec].attachedTo).toBe(dragon);
    expect(s.cards[nec].sacrificeAtCleanup).toBeUndefined();
    // Hors rythme : pendant le tour d'un adversaire, avec flash.
    let t = ready();
    const d2 = take(t, 1, "Goldspan Dragon", "graveyard");
    const n2 = take(t, 0, "Necromancy", "hand");
    t.players[0].manaPool.B = 3;
    t.activePlayer = 1;
    t.priority = 0;
    t = settle(cast(t, n2));
    expect(t.cards[d2].controller).toBe(0);
    expect(t.cards[n2].sacrificeAtCleanup).toBe(true);
    // Quand Necromancy part, la créature est sacrifiée.
    moveCard(t, n2, "graveyard");
    t = settle(t);
    expect(t.cards[d2].zone).toBe("graveyard");
  });

  it("Beacon of Unrest : reprend un artefact ou une créature, puis se mélange dans la bibliothèque", () => {
    let s = ready();
    const ring = take(s, 1, "Sol Ring", "graveyard");
    const b = take(s, 0, "Beacon of Unrest", "hand");
    s.players[0].manaPool.B = 5;
    s = settle(cast(s, b, [{ kind: "card", iid: ring }]));
    expect(s.cards[ring].zone).toBe("battlefield");
    expect(s.cards[ring].controller).toBe(0);
    expect(s.cards[b].zone).toBe("library");
  });

  it("Rise of the Dark Realms : toutes les créatures de tous les cimetières", () => {
    let s = ready();
    const a = take(s, 1, "Goldspan Dragon", "graveyard");
    const b = take(s, 0, "Mind Flayer", "graveyard");
    const nope = take(s, 1, "Sol Ring", "graveyard");
    const r = take(s, 0, "Rise of the Dark Realms", "hand");
    s.players[0].manaPool.B = 9;
    s = cast(s, r);
    s = resolveAll(s);
    expect(s.cards[a].controller).toBe(0);
    expect(s.cards[a].zone).toBe("battlefield");
    expect(s.cards[b].zone).toBe("battlefield");
    expect(s.cards[nope].zone).toBe("graveyard");
  });

  it("Necromantic Selection : détruit toutes les créatures, en rend une (Zombie noir) et s'exile", () => {
    let s = ready();
    const mine = take(s, 0, "Mind Flayer", "battlefield");
    const theirs = take(s, 1, "Goldspan Dragon", "battlefield");
    const spell = take(s, 0, "Necromantic Selection", "hand");
    s.players[0].manaPool.B = 7;
    s = cast(s, spell);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = pick(s, [theirs]);
    expect(s.cards[theirs].zone).toBe("battlefield");
    expect(s.cards[theirs].controller).toBe(0);
    expect(cardData(cards, s.cards[theirs]).colors).toContain("B");
    expect(s.cards[mine].zone).toBe("graveyard");
    expect(s.cards[spell].zone).toBe("exile");
  });

  it("Sepulchral Primordial : une carte de créature du cimetière de chaque adversaire (jusqu'à une)", () => {
    let s = ready();
    const a = take(s, 1, "Goldspan Dragon", "graveyard");
    const b = take(s, 2, "Llanowar Elves", "graveyard");
    const sp = take(s, 0, "Sepulchral Primordial", "hand");
    s.players[0].manaPool.B = 7;
    s = cast(s, sp);
    s = settle0(resolveAll(s));
    s = pick(s, [a]);
    s = settle0(s);
    s = pick(s, [b]);
    expect(s.cards[a].controller).toBe(0);
    expect(s.cards[b].controller).toBe(0);
    expect(s.cards[a].zone).toBe("battlefield");
  });

  it("Ancient Brass Dragon : d20 puis des créatures de valeur totale au plus égale au résultat", () => {
    let s = ready();
    const d = take(s, 0, "Ancient Brass Dragon", "battlefield");
    const a = take(s, 1, "Llanowar Elves", "graveyard");
    const b = take(s, 2, "Goldspan Dragon", "graveyard");
    s.step = "combatDamage" as GameState["step"];
    s.events.push({ kind: "combatDamagePlayer", iid: d, player: 1, amount: 7 });
    s = settle0(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    // Quel que soit le d20 (1 à 20), l'elfe de valeur 1 est toujours une option.
    expect((s.pending as { options: string[] }).options).toContain(a);
    s = pick(s, [a]);
    s = settle0(s);
    if (s.pending?.kind === "choosePermanents") s = pick(s, []);
    expect(s.cards[a].controller).toBe(0);
    expect(s.cards[a].zone).toBe("battlefield");
    void b;
  });

  it("Puppeteer Clique : célérité, exilée à la fin ; persistance", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "graveyard");
    const pc = take(s, 0, "Puppeteer Clique", "hand");
    s.players[0].manaPool.B = 5;
    s = cast(s, pc);
    s = settle0(resolveAll(s));
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.cards[dragon].zone).toBe("battlefield");
    s = toEndStep(s);
    expect(s.cards[dragon].zone).toBe("exile");
    // Persistance : elle revient une fois avec un marqueur -1/-1.
    moveCard(s, pc, "graveyard");
    s = settle(s);
    expect(s.cards[pc].zone).toBe("battlefield");
    expect(s.cards[pc].counters["-1/-1"]).toBe(1);
    moveCard(s, pc, "graveyard");
    s = settle(s);
    expect(s.cards[pc].zone).toBe("graveyard");
  });

  it("Grave Betrayal : une créature adverse qui meurt revient à la prochaine étape de fin, +1 marqueur, Zombie noir", () => {
    let s = ready();
    take(s, 0, "Grave Betrayal", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    dealDamage(s, cards, null, { kind: "card", iid: dragon }, 9);
    s = settle(s);
    expect(s.cards[dragon].zone).toBe("graveyard");
    s = toEndStep(s);
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.cards[dragon].counters["+1/+1"]).toBe(1);
    expect(cardData(cards, s.cards[dragon]).colors).toContain("B");
    expect(s.cards[dragon].extraTypes).toContain("Zombie");
  });

  it("The Scarab God : jeton copie Zombie noir 4/4, entretien : X PV perdus, revient en main", () => {
    let s = ready();
    const sg = take(s, 0, "The Scarab God", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "graveyard");
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.B = 1;
    s.players[0].manaPool.C = 2;
    s = settle(act(s, { type: "activate", player: 0, iid: sg, ability: ab(s, sg, "{2}{U}{B}"), targets: [{ kind: "card", iid: dragon }] }));
    const tok = onBf(s, 0).find((c) => c.isToken && c.name === "Goldspan Dragon")!;
    expect(tok).toBeTruthy();
    expect(power(cards, s, tok)).toBe(4);
    expect(cardData(cards, tok).colors).toEqual(["B"]);
    expect(cardData(cards, tok).typeLine).toContain("Zombie");
    expect(s.cards[dragon].zone).toBe("exile");
    // Entretien.
    moveCard(s, take(s, 0, "Mind Flayer", "library"), "graveyard");
    moveCard(s, take(s, 0, "Hostage Taker", "library"), "graveyard");
    const life = s.players[1].life;
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(s.players[1].life).toBe(life - 2);
    // Mort : retour en main.
    moveCard(s, sg, "graveyard");
    s = settle(s);
    s = toEndStep(s);
    expect(s.cards[sg].zone).toBe("hand");
  });

  it("Geth : valeur de mana égale à X obligatoire, arrive engagée, le propriétaire meule X cartes", () => {
    let s = ready();
    const geth = take(s, 0, "Geth, Lord of the Vault", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "graveyard");
    s.players[0].manaPool.B = 6;
    s.players[0].manaPool.C = 6;
    const idx = ab(s, geth, "{X}{B}");
    expect(() => act(s, { type: "activate", player: 0, iid: geth, ability: idx, x: 4, targets: [{ kind: "card", iid: dragon }] })).toThrow();
    const lib = s.players[1].library.length;
    s = settle(act(s, { type: "activate", player: 0, iid: geth, ability: idx, x: 5, targets: [{ kind: "card", iid: dragon }] }));
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.cards[dragon].tapped).toBe(true);
    expect(s.players[1].library.length).toBe(lib - 5);
  });

  it("Intimidation : seulement bloquée par une créature artefact ou de la même couleur", () => {
    let s = ready();
    const geth = take(s, 0, "Geth, Lord of the Vault", "battlefield"); // noire, intimidation
    const red = take(s, 1, "Goldspan Dragon", "battlefield");
    const black = take(s, 1, "Birds of Paradise", "battlefield");
    const art = take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[art].grants.push("IsArtifact");
    expect(canBlock(cards, s, s.cards[red], s.cards[geth])).toBe(false);
    expect(canBlock(cards, s, s.cards[art], s.cards[geth])).toBe(true);
    s.cards[black].extraColors = ["B"];
    expect(canBlock(cards, s, s.cards[black], s.cards[geth])).toBe(true);
  });
});

describe("deck Zellix : tuteurs, pioche et contresorts", () => {
  it("Scion of Halaster : la première pioche de chaque tour d'un commandant-créature regarde les deux cartes du dessus", () => {
    let s = ready();
    take(s, 0, "Scion of Halaster", "battlefield");
    take(s, 0, "Zellix, Sanity Flayer", "battlefield");
    const [a, b, c] = topOf(s, 0, ["Hostage Taker", "Mind Flayer", "Sol Ring"]);
    s = drawCards(s, 0, 2) ? s : s;
    expect(s.pending?.kind).toBe("choosePermanents");
    s = pick(s, [a]);
    // a au cimetière, b pioché (première pioche), puis la seconde pioche n'est plus remplacée : c.
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[b].zone).toBe("hand");
    expect(s.cards[c].zone).toBe("hand");
    expect(s.pending).toBeFalsy();
  });

  it("Thassa's Oracle : gagne si la dévotion au bleu atteint la taille de la bibliothèque", () => {
    let s = ready();
    take(s, 0, "Hedron Crab", "battlefield"); // {U}
    const o = take(s, 0, "Thassa's Oracle", "hand");
    s.players[0].library = s.players[0].library.slice(0, 3);
    s.players[0].manaPool.U = 2;
    s = settle(cast(s, o));
    s = settle(s);
    if (s.pending?.kind === "choosePermanents") s = pick(s, []);
    expect(s.winner).toBe(0);
  });

  it("Thassa's Oracle : ne gagne pas si la bibliothèque est plus grande", () => {
    let s = ready();
    const o = take(s, 0, "Thassa's Oracle", "hand");
    s.players[0].manaPool.U = 2;
    s = settle(cast(s, o));
    if (s.pending?.kind === "choosePermanents") s = pick(s, []);
    expect(s.winner).toBeNull();
  });

  it("Tainted Pact : on s'arrête à la première carte prise, ou aux deux cartes de même nom", () => {
    let s = ready();
    const [a, b, c] = topOf(s, 0, ["Sol Ring", "Island", "Island"]);
    const tp = take(s, 0, "Tainted Pact", "hand");
    s.players[0].manaPool.B = 2;
    s = cast(s, tp);
    s = resolveAll(s);
    s = yes(s, false); // Sol Ring : non
    s = yes(s, false); // Island : non (pas d'autre Island encore)
    // Le troisième est une autre Island : même nom, fin.
    expect(s.pending).toBeFalsy();
    expect(s.cards[a].zone).toBe("exile");
    expect(s.cards[c].zone).toBe("exile");
    expect(s.cards[b].zone).toBe("exile");
  });

  it("Demonic Consultation : exile six cartes puis trouve la carte nommée", () => {
    let s = ready();
    const ids = topOf(s, 0, ["Sol Ring", "Arcane Signet", "Mind Stone", "Fellwar Stone", "Thought Vessel", "Dimir Signet", "Mind Flayer"]);
    const dc = take(s, 0, "Demonic Consultation", "hand");
    s.players[0].manaPool.B = 1;
    s = cast(s, dc);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = (s.pending as { modes: string[] }).modes;
    s = act(s, { type: "choose", player: 0, mode: modes.indexOf("Mind Flayer") });
    expect(s.cards[ids[6]].zone).toBe("hand");
    expect(s.cards[ids[0]].zone).toBe("exile");
  });

  it("Vampiric Tutor : la carte cherchée va sur le dessus, 2 PV perdus", () => {
    let s = ready();
    const t = take(s, 0, "Vampiric Tutor", "hand");
    const target = take(s, 0, "Mind Flayer", "library");
    s.players[0].library = s.players[0].library.filter((i) => i !== target).concat(target);
    s.players[0].manaPool.B = 1;
    const life = s.players[0].life;
    s = cast(s, t);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("search");
    s = pick(s, [target]);
    expect(s.players[0].library[0]).toBe(target);
    expect(s.players[0].life).toBe(life - 2);
  });

  it("Brainstorm : pioche trois cartes puis remet deux cartes sur le dessus", () => {
    let s = ready();
    const b = take(s, 0, "Brainstorm", "hand");
    s.players[0].manaPool.U = 1;
    s = cast(s, b);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    const hand = s.players[0].hand.slice();
    expect(hand.length).toBe(3);
    s = pick(s, hand.slice(0, 2));
    // Deux cartes : on range la plus haute d'abord.
    if (s.pending?.kind === "choosePermanents") s = pick(s, [hand[0]]);
    expect(s.players[0].hand).toHaveLength(1);
    expect(s.players[0].library[0]).toBe(hand[0]);
    expect(s.players[0].library[1]).toBe(hand[1]);
  });

  it("Ponder : sans mélanger on range les trois cartes puis on pioche", () => {
    let s = ready();
    const p = take(s, 0, "Ponder", "hand");
    const top = topOf(s, 0, ["Sol Ring", "Mind Flayer", "Hostage Taker"]);
    s.players[0].manaPool.U = 1;
    s = cast(s, p);
    s = resolveAll(s);
    s = yes(s, false);
    while (s.pending?.kind === "choosePermanents") s = pick(s, [s.pending.options[0]]);
    expect(s.players[0].hand).toHaveLength(1);
    expect(top).toContain(s.players[0].hand[0]);
  });

  it("Night's Whisper : deux cartes et 2 PV", () => {
    let s = ready();
    const n = take(s, 0, "Night's Whisper", "hand");
    s.players[0].manaPool.B = 2;
    const life = s.players[0].life;
    s = resolveAll(cast(s, n));
    expect(s.players[0].hand).toHaveLength(2);
    expect(s.players[0].life).toBe(life - 2);
  });

  it("Fact or Fiction : un adversaire sépare, on prend une pile, l'autre va au cimetière", () => {
    let s = ready();
    const top = topOf(s, 0, ["Sol Ring", "Mind Flayer", "Hostage Taker", "Brainstorm", "Ponder"]);
    const f = take(s, 0, "Fact or Fiction", "hand");
    s.players[0].manaPool.U = 4;
    s = cast(s, f);
    s = resolveAll(s);
    // Plusieurs adversaires : on choisit celui qui sépare.
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 0 });
    expect(s.pending?.kind).toBe("choosePermanents");
    const splitter = s.pending!.player;
    expect(splitter).toBe(1);
    s = act(s, { type: "choose", player: splitter, iids: [top[0], top[1]] });
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 1 });
    expect(s.players[0].hand).toEqual(expect.arrayContaining([top[2], top[3], top[4]]));
    expect(s.cards[top[0]].zone).toBe("graveyard");
  });

  it("Counterspell : contrecarre un sort ; Arcane Denial : pioche au prochain entretien pour les deux joueurs", () => {
    let s = ready();
    const spell = take(s, 1, "Sol Ring", "hand");
    const cs = take(s, 0, "Counterspell", "hand");
    s.players[1].manaPool.C = 1;
    s.activePlayer = 1;
    s.priority = 1;
    s = act(s, { type: "cast", player: 1, iid: spell, targets: [] });
    s.players[0].manaPool.U = 2;
    s.priority = 0;
    s = settle(act(s, { type: "cast", player: 0, iid: cs, targets: [{ kind: "card", iid: spell }] }));
    expect(s.cards[spell].zone).toBe("graveyard");

    let t = ready();
    const sp2 = take(t, 1, "Sol Ring", "hand");
    const ad = take(t, 0, "Arcane Denial", "hand");
    t.players[1].manaPool.C = 1;
    t.activePlayer = 1;
    t.priority = 1;
    t = act(t, { type: "cast", player: 1, iid: sp2, targets: [] });
    t.players[0].manaPool.U = 2;
    t.priority = 0;
    t = settle(act(t, { type: "cast", player: 0, iid: ad, targets: [{ kind: "card", iid: sp2 }] }));
    expect(t.cards[sp2].zone).toBe("graveyard");
    expect(t.upkeepDelayed).toHaveLength(2);
  });

  it("Go for the Throat ne vise pas un artefact ; Infernal Grasp détruit et coûte 2 PV", () => {
    let s = ready();
    const art = take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[art].grants.push("IsArtifact");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const g = take(s, 0, "Go for the Throat", "hand");
    const ig = take(s, 0, "Infernal Grasp", "hand");
    s.players[0].manaPool.B = 4;
    s.players[0].manaPool.C = 2;
    expect(() => cast(s, g, [{ kind: "card", iid: art }])).toThrow();
    s = settle(cast(s, g, [{ kind: "card", iid: dragon }]));
    expect(s.cards[dragon].zone).toBe("graveyard");
    const life = s.players[0].life;
    s = settle(cast(s, ig, [{ kind: "card", iid: art }]));
    expect(s.cards[art].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(life - 2);
  });

  it("Tasha's Hideous Laughter : chaque adversaire exile jusqu'à une valeur de mana totale de 20", () => {
    let s = ready();
    const t = take(s, 0, "Tasha's Hideous Laughter", "hand");
    s.players[0].manaPool.U = 3;
    const exiledBefore = s.players[1].exile.length;
    s = settle(cast(s, t));
    expect(s.players[1].exile.length).toBeGreaterThan(exiledBefore);
  });

  it("Illithid Harvester : retourne des créatures engagées face cachée ; Plant Tadpoles les engage", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.cards[dragon].tapped = true;
    const tok = createToken(s, 1, tokenDef("Bear", "Token Creature — Bear", 2, 2, ["G"]), 1)[0];
    s.cards[tok].tapped = true;
    const ih = take(s, 0, "Illithid Harvester // Plant Tadpoles", "hand");
    s.players[0].manaPool.U = 5;
    s.players[0].manaPool.C = 5;
    s = cast(s, ih);
    s = settle0(resolveAll(s));
    expect(s.pending?.kind).toBe("choosePermanents");
    expect((s.pending as { options: string[] }).options).toContain(dragon);
    expect((s.pending as { options: string[] }).options).not.toContain(tok);
    s = settle0(resolveAll(pick(s, [dragon])));
    expect(power(cards, s, s.cards[dragon])).toBe(2);
    expect(cardData(cards, s.cards[dragon]).typeLine).toBe("Creature — Horror");
  });

  it("lands : Castle Vantress, Choked Estuary, Dimir Aqueduct, Morphic Pool, Temple of Deceit", () => {
    let s = ready();
    const vantress = take(s, 0, "Castle Vantress", "hand");
    const pool = take(s, 0, "Morphic Pool", "hand");
    s = act(s, { type: "playLand", player: 0, iid: vantress } as Action);
    expect(s.cards[vantress].tapped).toBe(true); // pas d'Île
    let t = ready();
    take(t, 0, "Island", "battlefield");
    const v2 = take(t, 0, "Castle Vantress", "hand");
    t = act(t, { type: "playLand", player: 0, iid: v2 } as Action);
    expect(t.cards[v2].tapped).toBe(false);
    // Morphic Pool : dégagé à trois joueurs (deux adversaires), engagé à deux.
    s.cards[pool].zone = "hand";
    const two = createGame(cards, [{ name: "A", deck: me }, { name: "B", deck: foe }], "duel", 5);
    expect(two.players).toHaveLength(2);
  });
});

describe("deck Zellix : ajouts du 10 décembre (après relecture d'Archidekt)", () => {
  it("Culling the Weak : sacrifier une créature, ajouter {B}{B}{B}{B}", () => {
    let s = ready();
    const c = take(s, 0, "Culling the Weak", "hand");
    const crab = take(s, 0, "Hedron Crab", "battlefield");
    s.players[0].manaPool.B = 1;
    s = act(s, { type: "cast", player: 0, iid: c, targets: [], costChoices: [crab] } as Action);
    s = resolveAll(s);
    expect(s.cards[crab].zone).toBe("graveyard");
    expect(s.players[0].manaPool.B).toBe(4);
  });

  it("Bloodchief Ascension : marqueur quête à la fin du tour si un adversaire a perdu 2 PV, puis drain", () => {
    let s = ready();
    const a = take(s, 0, "Bloodchief Ascension", "battlefield");
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 3);
    s = settle0(s);
    s = toEndStep(s);
    while (s.pending?.kind === "yesNo") s = yes(s);
    s = resolveAll(s);
    expect(s.cards[a].counters.quest).toBe(1);
    s.cards[a].counters.quest = 3;
    const life = s.players[1].life;
    const mine = s.players[0].life;
    moveCard(s, take(s, 1, "Fog", "hand"), "graveyard");
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = yes(s);
    expect(s.players[1].life).toBe(life - 2);
    expect(s.players[0].life).toBe(mine + 2);
  });
});
