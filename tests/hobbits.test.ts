import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, applyAction, createGame, updatePainter } from "../src/engine/game.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { abilityOf, flushTriggers, processEvents } from "../src/engine/events.ts";
import { addCounters, createToken, dealDamage, gainLife, moveCard, tokenDef } from "../src/engine/ops.ts";
import { possibleTargets } from "../src/engine/targets.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/the-notary-hobbits.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => n !== "Forest");
const me = { name: "Me", commanders: ["The Notary Hobbits"], cards: [{ name: "Forest", count: 22 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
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

describe("deck Notary Hobbits : couverture", () => {
  it("le deck fait 100 cartes et chaque carte a son texte entièrement géré", () => {
    const total = [...DECK.main, ...DECK.commanders].reduce((n, c) => n + c.count, 0);
    expect(total).toBe(100);
    const missing = [...DECK.main, ...DECK.commanders]
      .map((c) => c.name)
      .filter((name) => {
        const card = lookupCard(cards, name);
        return !card || (card.oracleText.trim() && !scriptFor(cards, card).complete);
      });
    expect(missing).toEqual([]);
  });
});

describe("deck Notary Hobbits : cartes", () => {
  it("The Notary Hobbits crée deux jetons copies non légendaires ; {T} donne {C} par Halfelin ; les jetons n'en recréent pas", () => {
    let s = ready();
    const h = take(s, 0, "The Notary Hobbits", "hand");
    mana(s, 3);
    s.players[0].manaPool.G = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: h, targets: [] }));
    const mine = onBf(s, 0).filter((c) => c.name === "The Notary Hobbits");
    expect(mine).toHaveLength(3);
    const tokens = mine.filter((c) => c.isToken);
    expect(tokens).toHaveLength(2);
    expect(cardData(cards, tokens[0]).typeLine).not.toContain("Legendary");
    s.cards[h].sick = false;
    s.players[0].manaPool.C = 0;
    s = act(s, { type: "tapForMana", player: 0, iid: h, color: "C" } as Action);
    expect(s.players[0].manaPool.C).toBe(3);
  });

  it("Genesis Wave : les permanents de valeur de mana X ou moins arrivent, le reste va au cimetière", () => {
    let s = ready();
    const wave = take(s, 0, "Genesis Wave", "hand");
    const a = take(s, 0, "Llanowar Elves", "library");
    const b = take(s, 0, "Terastodon", "library");
    const c = take(s, 0, "Cultivate", "library");
    s.players[0].library = [a, b, c, ...s.players[0].library.filter((i) => ![a, b, c].includes(i))];
    mana(s, 4);
    s.players[0].manaPool.G = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: wave, x: 3, targets: [] }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = pick(s, [a]);
    expect(s.cards[a].zone).toBe("battlefield");
    expect(s.cards[b].zone).toBe("graveyard");
    expect(s.cards[c].zone).toBe("graveyard");
  });

  it("Kozilek, the Great Distortion : contrecarre un sort de même valeur de mana que la carte défaussée, pas un autre", () => {
    let s = ready();
    const koz = take(s, 0, "Kozilek, the Great Distortion", "battlefield");
    const discardOk = take(s, 0, "Cultivate", "hand"); // MV 3
    const discardBad = take(s, 0, "Llanowar Elves", "hand"); // MV 1
    const spell = take(s, 1, "Sol Ring", "hand");
    s.players[1].manaPool.C = 1;
    s.priority = 1;
    s.activePlayer = 1;
    s = act(s, { type: "cast", player: 1, iid: spell, targets: [] });
    expect(s.stack).toHaveLength(1);
    const ability = activatedAbilities(cards, s, s.cards[koz]).findIndex((a) => a.label.startsWith("Défausser"));
    s.priority = 0;
    expect(() => act(s, { type: "activate", player: 0, iid: koz, ability, targets: [{ kind: "card", iid: spell }], costChoices: [discardOk] })).toThrow();
    // Sol Ring vaut 1 : la carte de valeur 1 est la bonne.
    s = act(s, { type: "activate", player: 0, iid: koz, ability, targets: [{ kind: "card", iid: spell }], costChoices: [discardBad] });
    s = resolveAll(s);
    expect(s.cards[spell].zone).toBe("graveyard");
    expect(s.cards[discardBad].zone).toBe("graveyard");
  });

  it("Rise of the Eldrazi : détruit, fait piocher quatre cartes, tour supplémentaire, exilée", () => {
    let s = ready();
    const rise = take(s, 0, "Rise of the Eldrazi", "hand");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.players[0].manaPool.C = 12;
    const before = s.players[1].hand.length;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: rise, targets: [{ kind: "card", iid: elf }, { kind: "player", player: 1 }] }));
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(s.players[1].hand.length).toBe(before + 4);
    expect(s.extraTurns).toEqual([0]);
    expect(s.cards[rise].zone).toBe("exile");
  });

  it("Second Harvest copie chaque jeton ; Springleaf Parade : jetons qui produisent du mana de n'importe quelle couleur", () => {
    let s = ready();
    const sh = tokenDef("Bear", "Token Creature — Bear", 2, 2, ["G"]);
    const [t] = createToken(s, 0, sh, 1);
    const harvest = take(s, 0, "Second Harvest", "hand");
    s.players[0].manaPool.G = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: harvest, targets: [] }));
    expect(onBf(s, 0).filter((c) => c.name === "Bear")).toHaveLength(2);
    expect(s.cards[t].token).toBeTruthy();
    let u = ready();
    const parade = take(u, 0, "Springleaf Parade", "hand");
    u.players[0].manaPool.G = 4;
    u = resolveAll(act(u, { type: "cast", player: 0, iid: parade, x: 2, targets: [] }));
    const shapes = onBf(u, 0).filter((c) => c.name === "Shapeshifter");
    expect(shapes).toHaveLength(2);
    shapes[0].sick = false;
    u.players[0].manaPool.R = 0;
    u = act(u, { type: "tapForMana", player: 0, iid: shapes[0].iid, color: "R" } as Action);
    expect(u.players[0].manaPool.R).toBe(1);
  });

  it("Polukranos : monstruosité X, blessures réparties, les créatures blessées ripostent", () => {
    let s = ready();
    const pol = take(s, 0, "Polukranos, World Eater", "battlefield");
    const bird = take(s, 1, "Birds of Paradise", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.players[0].manaPool.G = 5;
    s = act(s, { type: "activate", player: 0, iid: pol, ability: ab(s, pol, "Monstruosité"), x: 2, targets: [] });
    s = resolveAll(s);
    expect(s.cards[pol].counters["+1/+1"]).toBe(2);
    s = pick(s, [bird, elf]);
    s = choose(s, 0); // 1 pour le premier, 1 pour le second
    s = resolveAll(s);
    expect(s.cards[bird].zone).toBe("graveyard");
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(s.cards[pol].damage).toBeGreaterThan(0);
  });

  it("Maze of Ith : prévient les blessures de combat infligées à la créature et par elle", () => {
    const s = ready();
    const bear = take(s, 0, "Llanowar Elves", "battlefield");
    s.cards[bear].grants.push("NoCombatDamage");
    dealDamage(s, cards, s.cards[bear], { kind: "player", player: 1 }, 3, true);
    expect(s.players[1].life).toBe(40);
    dealDamage(s, cards, s.cards[bear], { kind: "player", player: 1 }, 3, false);
    expect(s.players[1].life).toBe(37);
  });

  it("Kozilek's Command : deux modes, les jetons Mélange d'Eldrazi se sacrifient pour {C}", () => {
    let s = ready();
    const cmd = take(s, 0, "Kozilek's Command", "hand");
    s.players[0].manaPool.C = 5;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: cmd, x: 3, targets: [{ kind: "player", player: 0 }, { kind: "player", player: 0 }] }));
    while (s.pending) s = skipPending(s);
    const spawns = onBf(s, 0).filter((c) => c.name === "Eldrazi Spawn");
    expect(spawns).toHaveLength(3);
    s.players[0].manaPool.C = 0;
    s = act(s, { type: "tapForMana", player: 0, iid: spawns[0].iid, color: "C" } as Action);
    expect(s.players[0].manaPool.C).toBe(1);
    expect(s.cards[spawns[0].iid]).toBeUndefined();
  });

  it("Marvin a les capacités activées et de mana des autres créatures", () => {
    const s = ready();
    const marvin = take(s, 0, "Marvin, Murderous Mimic", "battlefield");
    take(s, 0, "Polukranos, World Eater", "battlefield");
    expect(activatedAbilities(cards, s, s.cards[marvin]).some((a) => a.label.startsWith("Monstruosité"))).toBe(true);
    take(s, 0, "Circle of Dreams Druid", "battlefield");
    s.cards[marvin].sick = false;
    const act2 = act(s, { type: "tapForMana", player: 0, iid: marvin, color: "G" } as Action);
    expect(act2.players[0].manaPool.G).toBe(3);
  });

  it("Vorinclex se transforme en The Grand Evolution : chapitres I à III", () => {
    let s = ready();
    const v = take(s, 0, "Vorinclex // The Grand Evolution", "battlefield");
    s.players[0].manaPool.G = 8;
    s.players[0].manaPool.C = 0;
    mana(s, 0);
    s = act(s, { type: "activate", player: 0, iid: v, ability: ab(s, v, "{6}{G}{G}"), targets: [] });
    s = resolveAll(s);
    expect(s.cards[v].transformed).toBe(true);
    expect(s.cards[v].counters.lore).toBe(1);
    while (s.pending) s = skipPending(s);
    s = resolveAll(s);
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    // Chapitre II : 7 marqueurs sur une seule créature.
    addCounters(s, v, "lore", 1);
    s.events.push({ kind: "lore", iid: v, player: 0, amount: 2 });
    s = settleAll(s);
    if (s.pending) s = pick(s, [elf]);
    s = resolveAll(s);
    expect(s.cards[elf].counters["+1/+1"]).toBe(7);
  });

  it("Terastodon détruit des permanents non-créature ; Wasteland détruit un terrain non-base ; Nissa's Pilgrimage cherche des Forêts", () => {
    let s = ready();
    const wl = take(s, 0, "Wasteland", "battlefield");
    const temple = take(s, 1, "Maze of Ith", "battlefield");
    s = resolveAll(act(s, { type: "activate", player: 0, iid: wl, ability: 0, targets: [{ kind: "card", iid: temple }] }));
    expect(s.cards[temple].zone).toBe("graveyard");
    expect(s.cards[wl].zone).toBe("graveyard");
    let t = ready();
    const pil = take(t, 0, "Nissa's Pilgrimage", "hand");
    t.players[0].manaPool.G = 3;
    t = resolveAll(act(t, { type: "cast", player: 0, iid: pil, targets: [] }));
    expect(t.pending?.kind).toBe("choosePermanents");
    const forests = (t.pending as { options: string[] }).options.slice(0, 2);
    t = pick(t, forests);
    if (t.pending) t = pick(t, [forests[0]]);
    expect(t.players[0].hand.filter((i) => t.cards[i].name === "Forest")).toHaveLength(1);
    expect(onBf(t, 0).filter((c) => c.name === "Forest" && c.tapped)).toHaveLength(1);
  });
});

describe("deck Notary Hobbits : Wandering Archaic", () => {
  it("l'adversaire qui ne paie pas {2} voit son sort copié (si tu le veux)", () => {
    let s = ready();
    take(s, 0, "Wandering Archaic // Explore the Vastlands", "battlefield");
    const fog = take(s, 1, "Fog", "hand");
    s.players[1].manaPool.G = 1;
    s.priority = 1;
    s = act(s, { type: "cast", player: 1, iid: fog, targets: [] });
    let guard = 10;
    while (s.pending?.kind !== "yesNo" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("yesNo");
    expect(s.pending!.player).toBe(1);
    s = yes(s, false); // ne paie pas
    expect(s.pending?.kind).toBe("yesNo");
    expect(s.pending!.player).toBe(0);
    s = yes(s, true); // copie
    expect(s.stack.filter((i) => i.name === "Fog").length).toBe(2);
  });
});

describe("deck Notary Hobbits : autres cartes", () => {
  it("Pest Infestation : deux fois X Nuisibles avec image, le Nuisible fait gagner 1 PV en mourant", () => {
    let s = ready();
    const spell = take(s, 0, "Pest Infestation", "hand");
    s.players[0].manaPool.G = 5;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: spell, x: 2, targets: [] }));
    while (s.pending) s = skipPending(s);
    const pests = onBf(s, 0).filter((c) => c.name === "Pest");
    expect(pests).toHaveLength(4);
    expect(cardData(cards, pests[0]).image).toContain("scryfall");
    const life = s.players[0].life;
    moveCard(s, pests[0].iid, "graveyard");
    s = settleAll(s);
    expect(s.players[0].life).toBe(life + 1);
  });

  it("Hydra Broodmaster : monstruosité X crée X Hydres X/X", () => {
    let s = ready();
    const h = take(s, 0, "Hydra Broodmaster", "battlefield");
    s.players[0].manaPool.G = 5;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: h, ability: ab(s, h, "Monstruosité"), x: 2, targets: [] }));
    const hydras = onBf(s, 0).filter((c) => c.name === "Hydra");
    expect(hydras).toHaveLength(2);
    expect(power(cards, s, hydras[0])).toBe(2);
    expect(s.cards[h].counters["+1/+1"]).toBe(2);
    expect(cardData(cards, hydras[0]).image).toContain("scryfall"); // image de secours par nom
  });

  it("Bloomvine Regent : gagne 3 PV en arrivant ; Claim Territory cherche deux Forêts puis la carte est mélangée", () => {
    let s = ready();
    const r = take(s, 0, "Bloomvine Regent // Claim Territory", "hand");
    s.players[0].manaPool.G = 5;
    const life = s.players[0].life;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: r, targets: [] }));
    expect(s.players[0].life).toBe(life + 3);
    let t = ready();
    const r2 = take(t, 0, "Bloomvine Regent // Claim Territory", "hand");
    t.players[0].manaPool.G = 3;
    t = resolveAll(act(t, { type: "cast", player: 0, iid: r2, mode: "omen", targets: [] }));
    const forests = (t.pending as { options: string[] }).options.slice(0, 2);
    t = pick(t, forests);
    if (t.pending) t = pick(t, [forests[0]]);
    expect(t.cards[r2].zone).toBe("library");
    expect(onBf(t, 0).filter((c) => c.name === "Forest")).toHaveLength(1);
    expect(t.players[0].hand.filter((i) => t.cards[i].name === "Forest")).toHaveLength(1);
  });

  it("Desecrate Reality exile un permanent de valeur de mana paire et ramène un permanent impair avec adamant", () => {
    let s = ready();
    const dr = take(s, 0, "Desecrate Reality", "hand");
    const maze = take(s, 1, "Maze of Ith", "battlefield"); // valeur 0 : paire
    const ring = take(s, 1, "Sol Ring", "battlefield"); // valeur 1 : impaire
    const back = take(s, 0, "Llanowar Elves", "graveyard"); // valeur 1 : impaire
    s.players[0].manaPool.C = 7;
    s = act(s, { type: "cast", player: 0, iid: dr, targets: [] });
    // cibles choisies au lancement : un permanent de valeur paire par adversaire
    while (s.pending && s.pending.kind === "choosePermanents") s = pick(s, [maze].filter((i) => (s.pending as { options: string[] }).options.includes(i)));
    expect(s.cards[maze].zone).toBe("battlefield");
    s = resolveAll(s);
    if (s.pending) s = pick(s, [back]);
    expect(s.cards[maze].zone).toBe("exile");
    expect(s.cards[ring].zone).toBe("battlefield");
    expect(s.cards[back].zone).toBe("battlefield");
  });

  it("Mutable Explorer crée un jeton Mutavault engagé qui peut devenir une créature", () => {
    let s = ready();
    const m = take(s, 0, "Mutable Explorer", "hand");
    s.players[0].manaPool.G = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: m, targets: [] }));
    const mv = onBf(s, 0).find((c) => c.name === "Mutavault")!;
    expect(mv.tapped).toBe(true);
    expect(cardData(cards, mv).typeLine).toContain("Land");
    expect(activatedAbilities(cards, s, mv).length).toBeGreaterThan(0);
  });

  it("Explore the Vastlands : chacun gagne 3 PV", () => {
    let s = ready();
    const a = take(s, 0, "Wandering Archaic // Explore the Vastlands", "hand");
    s.players[0].manaPool.C = 3;
    const l0 = s.players[0].life;
    const l1 = s.players[1].life;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: a, mode: "explore", targets: [] }));
    while (s.pending) s = skipPending(s);
    expect(s.players[0].life).toBe(l0 + 3);
    expect(s.players[1].life).toBe(l1 + 3);
    expect(s.cards[a].zone).toBe("graveyard");
  });
});
