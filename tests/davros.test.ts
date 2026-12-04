import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, altModes, applyAction, canCastNow, createGame, manaOptions } from "../src/engine/game.ts";
import { canBlock, cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { dealDamage, drawCards, gainLife, lifeLostThisTurn } from "../src/engine/ops.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState, Step } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

// Les noms anglais de la liste Davros de Stéphane (retrouvés par édition et numéro).
const LIST = readFileSync(new URL("./fixtures/davros-list.txt", import.meta.url), "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean);

const NAMES = [
  "Academy Loremaster",
  "Agitator Ant",
  "Bilbo, Retired Burglar",
  "Blitzwing, Cruel Tormentor // Blitzwing, Adaptive Assailant",
  "Bloodletter of Aclazotz",
  "Bolas's Citadel",
  "Grievous Wound",
  "Haunted Ridge",
  "Hive Mind",
  "Humble Defector",
  "Jon Irenicus, Shattered One",
  "Killing Wave",
  "Maha, Its Feathers Night",
  "Marchesa, the Black Rose",
  "Missy",
  "Painful Quandary",
  "Public Enemy",
  "Scrawling Crawler",
  "Tainted Isle",
  "Teferi's Ageless Insight",
  "Xantcha, Sleeper Agent",
  "Foreboding Ruins",
  "Cruel Entertainment",
  "Lightning Bolt",
  "Psychosis Crawler",
  "Island",
];
const me = { name: "Me", commanders: ["Davros, Dalek Creator"], cards: [{ name: "Swamp", count: 30 }, { name: "Mountain", count: 10 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Lightning Bolt", count: 1 }, { name: "Llanowar Elves", count: 1 }] };

function ready(players = 2): GameState {
  const setups = [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }].slice(0, players);
  let s = createGame(cards, setups, "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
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
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else if (to === "library") p.library.unshift(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 40;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

/** Pas d'attaque, sauf les créatures obligées d'attaquer (provoquées…), vers le premier adversaire accepté. */
function declareForced(s: GameState, player: number): GameState {
  try {
    return act(s, { type: "declareAttackers", player, attacks: [] });
  } catch {
    const forced = s.battlefield.filter((i) => s.cards[i].controller === player && s.cards[i].goadedBy !== undefined && !s.cards[i].tapped);
    for (const d of s.players.filter((p) => p.id !== player && !p.lost)) {
      try {
        return act(s, { type: "declareAttackers", player, attacks: forced.map((attacker) => ({ attacker, defender: d.id })) });
      } catch {
        /* adversaire suivant */
      }
    }
    throw new Error("attaque impossible");
  }
}

/** Fait avancer la partie (sans attaquer) jusqu'à l'étape voulue du joueur voulu, ou jusqu'à un choix. */
function advanceTo(s: GameState, player: number, step: Step): GameState {
  let guard = 200;
  while (!(s.activePlayer === player && s.step === step && !s.stack.length) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = declareForced(s, s.pending.player);
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const abilityIndex = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));

describe("liste Davros : couverture", () => {
  it("toutes les cartes de la liste ont leur texte entièrement géré", () => {
    expect(LIST.length).toBe(97);
    const missing = LIST.filter((name) => {
      const card = lookupCard(cards, name);
      return !card || !scriptFor(cards, card).complete;
    });
    expect(missing).toEqual([]);
  });
});

describe("liste Davros : moteur", () => {
  it("Bloodletter of Aclazotz : un adversaire perd deux fois plus de PV pendant mon tour, pas pendant le sien", () => {
    const s = ready();
    take(s, 0, "Bloodletter of Aclazotz", "battlefield");
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 3);
    expect(s.players[1].life).toBe(40 - 6);
    expect(lifeLostThisTurn(s, 1)).toBe(6);
    s.activePlayer = 1;
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 3);
    expect(s.players[1].life).toBe(40 - 9);
  });

  it("Davros : un adversaire qui a perdu 3 PV → un Dalek, puis choix scélérat", () => {
    let s = ready();
    const davros = Object.values(s.cards).find((c) => c.name === "Davros, Dalek Creator")!;
    s.players[0].command.splice(s.players[0].command.indexOf(davros.iid), 1);
    davros.zone = "battlefield";
    s.battlefield.push(davros.iid);
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 3);
    const hand = s.players[0].hand.length;
    s = advanceTo(s, 0, "end");
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, mode: 0 });
    expect(Object.values(s.cards).some((c) => c.name === "Dalek" && c.controller === 0)).toBe(true);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Blitzwing : fin du tour, l'adversaire perd autant de PV qu'il en a perdu ; sinon, il se convertit", () => {
    let s = ready();
    const blitz = take(s, 0, "Blitzwing, Cruel Tormentor // Blitzwing, Adaptive Assailant", "battlefield");
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 4);
    s = advanceTo(s, 0, "end");
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(40 - 8);
    expect(s.cards[blitz].transformed).toBeFalsy();
    // Tour suivant de Bob, puis le mien : personne n'a perdu de PV → convertir.
    s = advanceTo(s, 1, "main1");
    s = advanceTo(s, 0, "end");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.cards[blitz].transformed).toBe(true);
    expect(cardData(cards, s.cards[blitz]).name).toBe("Blitzwing, Adaptive Assailant");
    // Métal vivant : créature pendant mon tour seulement.
    expect(isCreature(cardData(cards, s.cards[blitz]))).toBe(true);
    s = advanceTo(s, 1, "main1");
    expect(isCreature(cardData(cards, s.cards[blitz]))).toBe(false);
  });

  it("Bilbo : l'Anneau tente à l'arrivée ; le porteur ne peut pas être bloqué par plus fort", () => {
    let s = ready();
    const bilbo = take(s, 0, "Bilbo, Retired Burglar", "hand");
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.R = 1;
    s.players[0].manaPool.B = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bilbo }));
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [bilbo] });
    expect(s.players[0].ringBearer).toBe(bilbo);
    expect(s.players[0].ringLevel).toBe(1);
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    expect(canBlock(cards, s, s.cards[dragon], s.cards[bilbo])).toBe(false);
    expect(canBlock(cards, s, s.cards[elf], s.cards[bilbo])).toBe(true);
  });

  it("Teferi's Ageless Insight : une pioche hors étape de pioche devient deux", () => {
    const s = ready();
    take(s, 0, "Teferi's Ageless Insight", "battlefield");
    const n = s.players[0].hand.length;
    drawCards(s, 0, 1);
    expect(s.players[0].hand.length).toBe(n + 2);
  });

  it("Grievous Wound : le joueur enchanté ne gagne plus de PV et perd la moitié de ses PV quand il est blessé", () => {
    let s = ready();
    const wound = take(s, 0, "Grievous Wound", "hand");
    s.players[0].manaPool.B = 5;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: wound, targets: [{ kind: "player", player: 1 }] }));
    expect(s.cards[wound].zone).toBe("battlefield");
    expect(s.cards[wound].enchantedPlayer).toBe(1);
    gainLife(s, 1, 5);
    expect(s.players[1].life).toBe(40);
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    s.players[0].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bolt, targets: [{ kind: "player", player: 1 }] }));
    s = resolveAll(s);
    expect(s.players[1].life).toBe(37 - Math.ceil(37 / 2));
  });

  it("Maha : les créatures adverses ont une endurance de base de 1", () => {
    const s = ready();
    take(s, 0, "Maha, Its Feathers Night", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    expect(toughness(cards, s, s.cards[dragon])).toBe(1);
    expect(power(cards, s, s.cards[dragon])).toBe(4);
  });

  it("Bolas's Citadel : lancer la carte du dessus en payant des PV", () => {
    let s = ready();
    take(s, 0, "Bolas's Citadel", "battlefield");
    const ant = take(s, 0, "Agitator Ant", "library");
    expect(altModes(cards, s, 0, s.cards[ant]).map((a) => a.key)).toContain("citadel");
    expect(canCastNow(cards, s, 0, s.cards[ant])).toBe(false);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ant, mode: "citadel" }));
    expect(s.cards[ant].zone).toBe("battlefield");
    expect(s.players[0].life).toBe(37);
  });

  it("Xantcha : arrive chez un adversaire, ne peut pas attaquer son propriétaire, et tout le monde peut activer sa capacité", () => {
    let s = ready();
    const x = take(s, 0, "Xantcha, Sleeper Agent", "hand");
    s.players[0].manaPool.B = 1;
    s.players[0].manaPool.R = 1;
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "cast", player: 0, iid: x });
    s = act(s, { type: "pass", player: 0 });
    s = act(s, { type: "pass", player: 1 });
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 0 });
    expect(s.cards[x].controller).toBe(1);
    // Je l'active depuis mon côté : Bob perd 2 PV, je pioche.
    s.players[0].manaPool.C = 3;
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: x, ability: abilityIndex(s, x, "{3}") }));
    expect(s.players[1].life).toBe(38);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Xantcha : son contrôleur doit attaquer, mais pas son propriétaire", () => {
    let s = ready(3);
    const x = take(s, 0, "Xantcha, Sleeper Agent", "battlefield");
    s.cards[x].controller = 1;
    s = advanceTo(s, 1, "main1");
    s.cards[x].sick = false;
    s = act(s, { type: "pass", player: 1 });
    let guard = 10;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: [] })).toThrow();
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: x, defender: 0 }] })).toThrow();
    s = act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: x, defender: 2 }] });
    expect(s.combat?.attacks.length).toBe(1);
  });

  it("Humble Defector : piocher deux cartes, puis l'adversaire en prend le contrôle", () => {
    let s = ready();
    const d = take(s, 0, "Humble Defector", "battlefield");
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: d, ability: 0, targets: [{ kind: "player", player: 1 }] }));
    expect(s.players[0].hand.length).toBe(hand + 2);
    expect(s.cards[d].controller).toBe(1);
  });

  it("Jon Irenicus : la créature donnée reçoit deux marqueurs, est engagée, provoquée pour toujours et ne peut pas être sacrifiée", () => {
    let s = ready();
    take(s, 0, "Jon Irenicus, Shattered One", "battlefield");
    const ant = take(s, 0, "Agitator Ant", "battlefield");
    s = advanceTo(s, 0, "end");
    // Agitator Ant : on n'en met sur aucune ; Jon : on cible Bob.
    let guard = 10;
    while (s.pending && guard-- > 0) {
      const p = s.pending;
      if (p.kind === "triggerTargets") s = act(s, { type: "choose", player: p.player, targets: [{ kind: "player", player: 1 }] });
      else if (p.kind === "choosePermanents" && p.key === "jonGive") s = act(s, { type: "choose", player: p.player, iids: [ant] });
      else if (p.kind === "choosePermanents") s = act(s, { type: "choose", player: p.player, iids: [] });
      else break;
      s = resolveAll(s);
    }
    expect(s.cards[ant].controller).toBe(1);
    expect(s.cards[ant].counters["+1/+1"]).toBe(2);
    expect(s.cards[ant].tapped).toBe(true);
    expect(s.cards[ant].goadedBy).toBe(0);
    expect(s.cards[ant].goadForever).toBe(true);
    expect(s.cards[ant].noSacrifice).toBe(true);
    // La provocation ne prend pas fin à mon tour suivant.
    s = advanceTo(s, 0, "main1");
    expect(s.cards[ant].goadedBy).toBe(0);
  });

  it("Killing Wave : chaque joueur paie X PV par créature gardée, les autres sont sacrifiées", () => {
    let s = ready();
    const wave = take(s, 0, "Killing Wave", "hand");
    const ant = take(s, 0, "Agitator Ant", "battlefield");
    const defector = take(s, 0, "Humble Defector", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.players[0].manaPool.B = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: wave, x: 3 }));
    expect(s.pending?.player).toBe(0);
    s = act(s, { type: "choose", player: 0, iids: [ant] });
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, iids: [] });
    expect(s.cards[ant].zone).toBe("battlefield");
    expect(s.cards[defector].zone).toBe("graveyard");
    expect(s.cards[dragon].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(37);
  });

  it("Public Enemy : toutes les créatures doivent attaquer le contrôleur de la créature enchantée", () => {
    let s = ready(3);
    const enemy = take(s, 0, "Public Enemy", "hand");
    const elf = take(s, 2, "Llanowar Elves", "battlefield");
    s.players[0].manaPool.U = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: enemy, targets: [{ kind: "card", iid: elf }] }));
    expect(s.cards[enemy].attachedTo).toBe(elf);
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s = advanceTo(s, 1, "main1");
    s.cards[dragon].sick = false;
    let guard = 10;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: [] })).toThrow();
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: dragon, defender: 0 }] })).toThrow();
    s = act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: dragon, defender: 2 }] });
    expect(s.combat?.attacks[0].defender).toBe(2);
  });

  it("Public Enemy : quand la créature enchantée meurt, son lanceur pioche", () => {
    let s = ready();
    const enemy = take(s, 0, "Public Enemy", "hand");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.players[0].manaPool.U = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: enemy, targets: [{ kind: "card", iid: elf }] }));
    const hand = s.players[0].hand.length;
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    s.players[0].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bolt, targets: [{ kind: "card", iid: elf }] }));
    s = resolveAll(s);
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Hive Mind : chaque autre joueur copie l'éphémère lancé", () => {
    let s = ready(3);
    take(s, 0, "Hive Mind", "battlefield");
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    s.players[0].manaPool.R = 1;
    s = act(s, { type: "cast", player: 0, iid: bolt, targets: [{ kind: "player", player: 1 }] });
    // Déclenchement puis copies (chaque joueur peut changer la cible de sa copie : on garde).
    let guard = 20;
    while (guard-- > 0 && (s.stack.length || s.pending)) {
      if (s.pending?.kind === "chooseMode") s = act(s, { type: "choose", player: s.pending.player, mode: 0 });
      else if (s.pending) break;
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[1].life).toBe(40 - 9);
  });

  it("Tainted Isle : {U} ou {B} seulement avec un Marais ; Haunted Ridge arrive dégagé avec deux autres terrains", () => {
    let s = ready();
    const isle = take(s, 0, "Tainted Isle", "battlefield");
    expect(manaOptions(cards, s, s.cards[isle]).flatMap((a) => a.colors)).toEqual(["C"]);
    take(s, 0, "Swamp", "battlefield");
    expect(manaOptions(cards, s, s.cards[isle]).flatMap((a) => a.colors)).toContain("B");
    const ridge = take(s, 0, "Haunted Ridge", "hand");
    s = act(s, { type: "playLand", player: 0, iid: ridge });
    expect(s.cards[ridge].tapped).toBe(false);
  });

  it("Foreboding Ruins : révéler un Marais ou une Montagne pour qu'il arrive dégagé", () => {
    let s = ready();
    take(s, 0, "Swamp", "hand");
    const ruins = take(s, 0, "Foreboding Ruins", "hand");
    s = act(s, { type: "playLand", player: 0, iid: ruins });
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.cards[ruins].tapped).toBe(false);
  });

  it("Academy Loremaster : piocher une carte de plus rend les sorts plus chers de {2}", () => {
    let s = ready();
    take(s, 0, "Academy Loremaster", "battlefield");
    s = advanceTo(s, 1, "draw");
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("yesNo");
    const hand = s.players[1].hand.length;
    s = act(s, { type: "choose", player: 1, yes: true });
    expect(s.players[1].hand.length).toBe(hand + 1);
    expect(s.players[1].spellTax).toEqual({ turn: s.turn, n: 2 });
  });

  it("Marchesa : une créature avec un marqueur +1/+1 qui meurt revient à l'étape de fin", () => {
    let s = ready();
    take(s, 0, "Marchesa, the Black Rose", "battlefield");
    const ant = take(s, 0, "Agitator Ant", "battlefield");
    s.cards[ant].counters["+1/+1"] = 1;
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    s.players[0].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bolt, targets: [{ kind: "card", iid: ant }] }));
    s = resolveAll(s);
    expect(s.cards[ant].zone).toBe("graveyard");
    s = advanceTo(s, 0, "end");
    expect(s.cards[ant].zone).toBe("battlefield");
  });

  it("Missy : une créature non-artefact qui meurt revient face cachée sous mon contrôle (Cyberman 2/2)", () => {
    let s = ready();
    take(s, 0, "Missy", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    s.cards[dragon].damage = 2;
    s.players[0].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bolt, targets: [{ kind: "card", iid: dragon }] }));
    s = resolveAll(s);
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(0);
    expect(s.cards[dragon].tapped).toBe(true);
    const c = cardData(cards, s.cards[dragon]);
    expect(c.name).toBe("Cyberman");
    expect(power(cards, s, s.cards[dragon])).toBe(2);
    expect(hasKeyword(cards, s, s.cards[dragon], "Flying")).toBe(false);
  });

  it("Painful Quandary : l'adversaire qui lance un sort se défausse ou perd 5 PV", () => {
    let s = ready();
    take(s, 0, "Painful Quandary", "battlefield");
    s = advanceTo(s, 1, "main1");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("choosePermanents");
    const life = s.players[1].life;
    s = act(s, { type: "choose", player: 1, iids: [] });
    expect(s.players[1].life).toBe(life - 5);
  });

  it("Cruel Entertainment : chacun contrôle le prochain tour de l'autre", () => {
    let s = ready(3);
    const ce = take(s, 0, "Cruel Entertainment", "hand");
    s.players[0].manaPool.B = 7;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ce, targets: [{ kind: "player", player: 1 }, { kind: "player", player: 2 }] }));
    s = advanceTo(s, 1, "main1");
    expect(s.mindslaver).toEqual({ by: 2, target: 1, turn: s.turn });
    s = advanceTo(s, 2, "main1");
    expect(s.mindslaver).toEqual({ by: 1, target: 2, turn: s.turn });
  });

  it("Psychosis Crawler : taille égale à la main, chaque pioche fait perdre 1 PV aux adversaires", () => {
    let s = ready();
    const crawler = take(s, 0, "Psychosis Crawler", "battlefield");
    s.players[0].hand.push(...[]);
    drawCards(s, 0, 2);
    expect(power(cards, s, s.cards[crawler])).toBe(s.players[0].hand.length);
    s = resolveAll(act(s, { type: "pass", player: 0 }));
    expect(s.players[1].life).toBe(38);
  });
});

describe("liste Davros : IA", () => {
  it("choisit sa créature la plus forte comme porteur de l'Anneau", () => {
    let s = ready();
    s.ai = [0];
    const elfLike = take(s, 0, "Humble Defector", "battlefield");
    const big = take(s, 0, "Maha, Its Feathers Night", "battlefield");
    const bilbo = take(s, 0, "Bilbo, Retired Burglar", "hand");
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.R = 1;
    s.players[0].manaPool.B = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bilbo }));
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    const actions = aiDecide(cards, s, 0, { budgetMs: 200 });
    s = actions.reduce(act, s);
    expect(s.players[0].ringBearer).toBe(big);
    void elfLike;
  });

  it("lance la carte du dessus avec Bolas's Citadel quand c'est utile", () => {
    const s = ready();
    s.ai = [0];
    take(s, 0, "Bolas's Citadel", "battlefield");
    const maha = take(s, 0, "Maha, Its Feathers Night", "library");
    const actions = aiDecide(cards, s, 0, { budgetMs: 400 });
    expect(actions.some((a) => a.type === "cast" && a.iid === maha && a.mode === "citadel")).toBe(true);
  });

  it("pose Public Enemy sur la créature d'un adversaire, pas sur la sienne", () => {
    const s = ready();
    s.ai = [0];
    take(s, 0, "Maha, Its Feathers Night", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    take(s, 1, "Goldspan Dragon", "battlefield");
    const enemy = take(s, 0, "Public Enemy", "hand");
    s.players[0].manaPool.U = 3;
    const actions = aiDecide(cards, s, 0, { budgetMs: 400 });
    const cast = actions.find((a) => a.type === "cast" && a.iid === enemy);
    expect(cast?.type === "cast" && s.cards[((cast.targets ?? [])[0] as { iid: string }).iid].controller).toBe(1);
    void elf;
  });

  it("pendant un tour qu'elle contrôle (Cruel Entertainment, Mindslaver), joue pour son propre camp", () => {
    let s = ready();
    s.ai = [0, 1];
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s = advanceTo(s, 1, "main1");
    s.cards[dragon].sick = false;
    let guard = 10;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("declareAttackers");
    // Seul, Bob attaque Alice avec son dragon.
    const free = aiDecide(cards, s, 1, { budgetMs: 300 });
    expect(free[0].type === "declareAttackers" && free[0].attacks.length).toBe(1);
    // Contrôlé par Alice, il n'attaque pas Alice.
    s.mindslaver = { by: 0, target: 1, turn: s.turn };
    const held = aiDecide(cards, s, 1, { budgetMs: 300 });
    expect(held[0].type === "declareAttackers" && held[0].attacks.length).toBe(0);
  });

  it("Xantcha : active sa capacité quand Xantcha est chez un adversaire, jamais quand elle est chez elle", () => {
    const s = ready();
    s.ai = [0];
    const x = take(s, 0, "Xantcha, Sleeper Agent", "battlefield");
    s.cards[x].controller = 1;
    s.players[0].manaPool.C = 3;
    const uses = (t: GameState) => aiDecide(cards, t, 0, { budgetMs: 300 }).some((a) => a.type === "activate" && a.iid === x);
    expect(uses(s)).toBe(true);
    s.cards[x].controller = 0;
    expect(uses(s)).toBe(false);
  });

  it("Cruel Entertainment à plusieurs : fait s'affronter deux adversaires", () => {
    const s = ready(3);
    s.ai = [0];
    const ce = take(s, 0, "Cruel Entertainment", "hand");
    s.players[0].manaPool.B = 7;
    const actions = aiDecide(cards, s, 0, { budgetMs: 600 });
    const cast = actions.find((a) => a.type === "cast" && a.iid === ce);
    expect(cast).toBeDefined();
    if (cast?.type === "cast") expect((cast.targets ?? []).map((t) => (t.kind === "player" ? t.player : -1)).sort()).toEqual([1, 2]);
  });
});
