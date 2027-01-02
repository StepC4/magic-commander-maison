import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, altModes, applyAction, canAttack, canCastNow, createGame, manaOptions } from "../src/engine/game.ts";
import { toughness } from "../src/engine/characteristics.ts";
import { isValidTarget } from "../src/engine/targets.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Wall of Omens",
  "Wall of Denial",
  "Fog Bank",
  "Axebane Guardian",
  "Wall of Roots",
  "Cultivate",
  "Dusk // Dawn",
  "Fierce Guardianship",
  "Akroma's Will",
  "Crystal Barricade",
  "Wall of Junk",
  "Weathered Sentinels",
  "High Alert",
  "Stalwart Shield-Bearers",
  "Eerie Interlude",
  "Tetsuko Umezawa, Fugitive",
  "Wingmantle Chaplain",
  "Return to the Ranks",
];
const arcades = {
  name: "Arcades",
  commanders: ["Arcades, the Strategist"],
  cards: [{ name: "Plains", count: 20 }, { name: "Forest", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Goldspan Dragon", count: 1 }, { name: "Bonecrusher Giant // Stomp", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: arcades }, { name: "Bob", deck: foe }], "duel", 11);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

/** Joue un combat complet depuis la phase principale 1 du joueur 0. */
function fight(s: GameState, attacks: Attack[], blocks: Block[] = []): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks });
  while (s.step !== "main2" && guard-- > 0) {
    if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const tokens = (s: GameState, name: string) => s.battlefield.filter((i) => s.cards[i].name === name);

describe("Arcades et les murs", () => {
  it("sans Arcades, un mur ne peut pas attaquer", () => {
    const s = ready();
    const wall = take(s, 0, "Wall of Denial", "battlefield");
    expect(canAttack(cards, s, s.cards[wall])).toBe(false);
  });

  it("avec Arcades, un mur attaque et blesse selon son endurance", () => {
    let s = ready();
    take(s, 0, "Arcades, the Strategist", "battlefield");
    const wall = take(s, 0, "Wall of Denial", "battlefield");
    expect(canAttack(cards, s, s.cards[wall])).toBe(true);
    const life = s.players[1].life;
    s = fight(s, [{ attacker: wall, defender: 1 }]);
    expect(s.players[1].life).toBe(life - 8);
  });

  it("Arcades fait piocher quand une créature avec le défenseur arrive", () => {
    let s = ready();
    take(s, 0, "Arcades, the Strategist", "battlefield");
    const wall = take(s, 0, "Fog Bank", "hand");
    s.players[0].manaPool.U = 2;
    const hand = s.players[0].hand.length;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: wall })));
    expect(s.players[0].hand.length).toBe(hand); // Fog Bank part de la main, une carte piochée
  });

  it("Fog Bank ne reçoit et n'inflige aucune blessure de combat", () => {
    let s = ready();
    take(s, 0, "High Alert", "battlefield");
    const bank = take(s, 0, "Fog Bank", "battlefield");
    const life = s.players[1].life;
    s = fight(s, [{ attacker: bank, defender: 1 }]);
    expect(s.players[1].life).toBe(life);
    expect(s.cards[bank].zone).toBe("battlefield");
  });

  it("Stalwart Shield-Bearers donne +0/+2 aux autres murs", () => {
    const s = ready();
    take(s, 0, "Stalwart Shield-Bearers", "battlefield");
    const wall = take(s, 0, "Wall of Omens", "battlefield");
    expect(toughness(cards, s, s.cards[wall])).toBe(6);
  });

  it("Axebane Guardian donne autant de mana que de créatures avec le défenseur", () => {
    const s = ready();
    const axe = take(s, 0, "Axebane Guardian", "battlefield");
    take(s, 0, "Wall of Omens", "battlefield");
    take(s, 0, "Fog Bank", "battlefield");
    expect(manaOptions(cards, s, s.cards[axe]).some((m) => m.amount === 3)).toBe(true);
  });

  it("Wall of Roots ajoute {G} contre un marqueur -0/-1, une fois par tour", () => {
    let s = ready();
    const roots = take(s, 0, "Wall of Roots", "battlefield");
    const i = activatedAbilities(cards, s, s.cards[roots]).findIndex((a) => /-0\/-1/.test(a.label));
    s = act(s, { type: "activate", player: 0, iid: roots, ability: i });
    expect(s.players[0].manaPool.G).toBe(1);
    expect(toughness(cards, s, s.cards[roots])).toBe(4);
    expect(() => act(s, { type: "activate", player: 0, iid: roots, ability: i })).toThrow();
  });

  it("Cultivate : un terrain de base engagé en jeu, l'autre en main", () => {
    let s = ready();
    const spell = take(s, 0, "Cultivate", "hand");
    s.players[0].manaPool.G = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: spell }));
    expect(s.pending?.kind).toBe("choosePermanents");
    const two = (s.pending as { options: string[] }).options.slice(0, 2);
    s = act(s, { type: "choose", player: 0, iids: two });
    s = act(s, { type: "choose", player: 0, iids: [two[0]] });
    expect(s.cards[two[0]].zone).toBe("battlefield");
    expect(s.cards[two[0]].tapped).toBe(true);
    expect(s.cards[two[1]].zone).toBe("hand");
  });

  it("Dusk détruit les grosses créatures, puis Dawn se lance depuis le cimetière et s'exile", () => {
    let s = ready();
    const omens = take(s, 0, "Wall of Omens", "graveyard");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const dd = take(s, 0, "Dusk // Dawn", "hand");
    s.players[0].manaPool.W = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: dd }));
    expect(s.cards[dragon].zone).toBe("graveyard");
    expect(s.cards[dd].zone).toBe("graveyard");
    expect(altModes(cards, s, 0, s.cards[dd]).map((a) => a.key)).toEqual(["dawn"]);
    s.players[0].manaPool.W = 5;
    expect(canCastNow(cards, s, 0, s.cards[dd], "dawn")).toBe(true);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: dd, mode: "dawn" }));
    expect(s.cards[omens].zone).toBe("hand");
    expect(s.cards[dd].zone).toBe("exile");
  });

  it("Fierce Guardianship est gratuit si on contrôle son commandant", () => {
    const s = ready();
    const fg = take(s, 0, "Fierce Guardianship", "hand");
    expect(altModes(cards, s, 0, s.cards[fg]).length).toBe(0);
    take(s, 0, "Arcades, the Strategist", "battlefield");
    s.cards[Object.values(s.cards).find((c) => c.name === "Arcades, the Strategist")!.iid].isCommander = true;
    expect(altModes(cards, s, 0, s.cards[fg]).map((a) => a.key)).toEqual(["free"]);
  });

  it("Fierce Guardianship est gratuit même si le commandant n'est pas une créature", () => {
    const s = ready();
    const fg = take(s, 0, "Fierce Guardianship", "hand");
    const pw = take(s, 0, "Crystal Barricade", "battlefield");
    s.cards[pw].isCommander = true;
    expect(altModes(cards, s, 0, s.cards[fg]).map((a) => a.key)).toEqual(["free"]);
  });

  it("Crystal Barricade : l'adversaire ne peut pas cibler son contrôleur", () => {
    const s = ready();
    take(s, 0, "Crystal Barricade", "battlefield");
    expect(isValidTarget(s, cards, { kind: "any", label: "" }, { kind: "player", player: 0 }, 1)).toBe(false);
    expect(isValidTarget(s, cards, { kind: "any", label: "" }, { kind: "player", player: 0 }, 0)).toBe(true);
  });

  it("Wall of Junk bloque puis retourne dans la main à la fin du combat", () => {
    let s = ready();
    // Bob attaque Alice : on donne le tour à Bob.
    const junk = take(s, 0, "Wall of Junk", "battlefield");
    const giant = take(s, 1, "Goldspan Dragon", "battlefield");
    let guard = 80;
    while ((s.activePlayer !== 1 || s.pending?.kind !== "declareAttackers") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    s.cards[giant].grants.push("Reach"); // sans importance : on veut juste qu'il attaque
    s = act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: giant, defender: 0 }] });
    // Le dragon vole : on le rend bloquable pour le test.
    s.cards[junk].grants.push("Reach");
    while (s.step !== "main2" && guard-- > 0) {
      if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: 0, blocks: [{ blocker: junk, attacker: giant }] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[junk].zone).toBe("hand");
  });

  it("Weathered Sentinels n'attaque que les joueurs qui ont attaqué son contrôleur", () => {
    const s = ready();
    const sentinels = take(s, 0, "Weathered Sentinels", "battlefield");
    expect(canAttack(cards, s, s.cards[sentinels])).toBe(false);
    s.players[1].attackedLastTurn = [0];
    expect(canAttack(cards, s, s.cards[sentinels])).toBe(true);
  });

  it("Tetsuko : les créatures de force 1 ou moins ne peuvent pas être bloquées", () => {
    let s = ready();
    take(s, 0, "Tetsuko Umezawa, Fugitive", "battlefield");
    take(s, 0, "High Alert", "battlefield");
    const omens = take(s, 0, "Wall of Omens", "battlefield");
    const giant = take(s, 1, "Goldspan Dragon", "battlefield");
    s.cards[giant].tapped = false;
    let guard = 40;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: omens, defender: 1 }] });
    while (s.pending?.kind !== "declareBlockers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(() => act(s, { type: "declareBlockers", player: 1, blocks: [{ blocker: giant, attacker: omens }] })).toThrow();
  });

  it("Wingmantle Chaplain crée un Oiseau par créature avec le défenseur", () => {
    let s = ready();
    take(s, 0, "Wall of Omens", "battlefield");
    take(s, 0, "Fog Bank", "battlefield");
    const chaplain = take(s, 0, "Wingmantle Chaplain", "hand");
    s.players[0].manaPool.W = 4;
    s = resolveAll(resolveAll(act(s, { type: "cast", player: 0, iid: chaplain })));
    expect(tokens(s, "Bird").length).toBe(3);
  });

  it("Eerie Interlude exile des créatures qui reviennent à l'étape de fin", () => {
    let s = ready();
    const omens = take(s, 0, "Wall of Omens", "battlefield");
    const spell = take(s, 0, "Eerie Interlude", "hand");
    s.players[0].manaPool.W = 3;
    s = act(s, { type: "cast", player: 0, iid: spell });
    expect(s.pending?.kind).toBe("choosePermanents"); // cibles choisies au lancement
    s = act(s, { type: "choose", player: 0, iids: [omens] });
    expect(s.cards[omens].zone).toBe("battlefield");
    s = resolveAll(s);
    expect(s.cards[omens].zone).toBe("exile");
    let guard = 60;
    while (s.step !== "end" && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [] });
      else if (s.pending) break;
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[omens].zone).toBe("battlefield");
  });
});
