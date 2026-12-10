// Cartes dont le comportement suit maintenant exactement le texte (plus de simplifications).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, planAutoTap } from "../src/engine/game.ts";
import { power } from "../src/engine/characteristics.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { venture } from "../src/engine/cards/lib/dungeons.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = ["Chain Lightning", "Snuff Out", "Fatal Push", "Omen of the Sea", "Axebane Guardian", "Arcum's Astrolabe", "Mana Echoes", "Llanowar Elves", "Wood Elves", "Goldspan Dragon"];
const me = { name: "Me", commanders: ["The Ur-Dragon"], cards: [{ name: "Swamp", count: 20 }, { name: "Snow-Covered Island", count: 10 }, { name: "Mountain", count: 10 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 30 }, { name: "Island", count: 10 }, { name: "Goldspan Dragon", count: 1 }, { name: "Llanowar Elves", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "library"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "library") p.library.unshift(inst.iid);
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

describe("cartes sans simplification", () => {
  it("Chain Lightning : le joueur touché peut payer {R}{R} pour copier le sort", () => {
    let s = ready();
    const cl = take(s, 0, "Chain Lightning", "hand");
    s.players[0].manaPool.R = 1;
    const m1 = take(s, 1, "Mountain", "battlefield");
    const m2 = take(s, 1, "Mountain", "battlefield");
    const life0 = s.players[0].life;
    const life1 = s.players[1].life;
    s = act(s, { type: "cast", player: 0, iid: cl, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(life1 - 3);
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 1, yes: true });
    expect(s.cards[m1].tapped && s.cards[m2].tapped).toBe(true);
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = s.pending!.kind === "chooseMode" ? s.pending!.modes : [];
    s = act(s, { type: "choose", player: 1, mode: modes.findIndex((m) => m.includes("Alice")) });
    s = resolveAll(s);
    expect(s.players[0].life).toBe(life0 - 3);
  });

  it("Snuff Out : payer 4 PV au lieu du coût si on contrôle un Marais", () => {
    let s = ready();
    take(s, 0, "Swamp", "battlefield");
    const so = take(s, 0, "Snuff Out", "hand");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const life = s.players[0].life;
    s = act(s, { type: "cast", player: 0, iid: so, mode: "snuffLife", targets: [{ kind: "card", iid: elf }] });
    expect(s.players[0].life).toBe(life - 4);
    s = resolveAll(s);
    expect(s.cards[elf].zone).toBe("graveyard");
  });

  it("Fatal Push : révolte, valeur 4 ou moins si un de nos permanents est parti", () => {
    let s = ready();
    const fp = take(s, 0, "Fatal Push", "hand");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield"); // valeur 5 : jamais
    const elves = take(s, 0, "Wood Elves", "battlefield"); // valeur 3
    s.players[0].manaPool.B = 1;
    s = act(s, { type: "cast", player: 0, iid: fp, targets: [{ kind: "card", iid: elves }] });
    s = resolveAll(s);
    expect(s.cards[elves].zone).toBe("battlefield"); // pas de révolte : valeur 3 > 2
    expect(s.cards[dragon].zone).toBe("battlefield");
  });

  it("Fatal Push : avec révolte, une créature de valeur 3 est détruite", () => {
    let s = ready();
    const fp = take(s, 0, "Fatal Push", "hand");
    const elves = take(s, 0, "Wood Elves", "battlefield");
    const swamp = take(s, 0, "Swamp", "battlefield");
    s = act(s, { type: "manualMove", player: 0, iid: swamp, to: "graveyard" });
    s.players[0].manaPool.B = 1;
    s = act(s, { type: "cast", player: 0, iid: fp, targets: [{ kind: "card", iid: elves }] });
    s = resolveAll(s);
    expect(s.cards[elves].zone).toBe("graveyard");
  });

  it("Omen of the Sea : regard 2 (avec l'ordre), puis pioche", () => {
    let s = ready();
    const omen = take(s, 0, "Omen of the Sea", "hand");
    s.players[0].manaPool.U = 2;
    const hand = s.players[0].hand.length;
    const [a, b] = s.players[0].library.slice(0, 2);
    s = act(s, { type: "cast", player: 0, iid: omen });
    s = resolveAll(s);
    // Le déclenchement d'arrivée se résout : on choisit ce qui va dessous (rien).
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [] });
    // Puis on range les deux cartes : b tout en haut.
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [b] });
    // On pioche après le regard : c'est b qui arrive en main.
    expect(s.players[0].hand).toContain(b);
    expect(s.players[0].library[0]).toBe(a);
    expect(s.players[0].hand.length).toBe(hand); // Omen part, une carte arrive
  });

  it("Donjon : on choisit parmi les trois donjons (Tomb of Annihilation)", () => {
    const s = ready();
    const life0 = s.players[0].life;
    const life1 = s.players[1].life;
    venture(cards, s, 0);
    expect(s.pending?.kind).toBe("chooseMode");
    let t = act(s, { type: "choose", player: 0, mode: 1 });
    expect(t.players[0].dungeon).toBe("tomb");
    expect(t.players[0].life).toBe(life0 - 1);
    expect(t.players[1].life).toBe(life1 - 1);
    t = structuredClone(t);
    venture(cards, t, 0);
    expect(t.pending?.kind).toBe("chooseMode"); // Veils of Fear ou Oubliette
  });

  it("Fungi Cavern : -4/-0 jusqu'au prochain tour", () => {
    let s = ready();
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.players[0].dungeon = "mine";
    s.players[0].dungeonRoom = 2;
    venture(cards, s, 0);
    s = act(s, { type: "choose", player: 0, mode: 1 }); // Fungi Cavern
    s = act(s, { type: "choose", player: 0, iids: [elf] });
    expect(power(cards, s, s.cards[elf])).toBe(-3);
    // Fin du tour : l'effet dure encore.
    let guard = 40;
    while (s.activePlayer === 0 && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "choose", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.activePlayer).toBe(1);
    expect(power(cards, s, s.cards[elf])).toBe(-3);
  });

  it("Axebane Guardian : X mana répartis entre plusieurs couleurs", () => {
    let s = ready();
    take(s, 0, "Axebane Guardian", "battlefield");
    const ax = Object.values(s.cards).find((c) => c.name === "Axebane Guardian")!.iid;
    // Axebane a lui-même le défenseur : X = 1. On ajoute un deuxième défenseur.
    s.cards[ax].grants.push("Defender");
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    s.cards[elf].grants.push("Defender");
    s = act(s, { type: "tapForMana", player: 0, iid: ax, color: "W", mix: { U: 1, R: 1 } });
    expect(s.players[0].manaPool.U).toBe(1);
    expect(s.players[0].manaPool.R).toBe(1);
  });

  it("Arcum's Astrolabe : {S} se paie avec un terrain neige", () => {
    let s = ready();
    const astro = take(s, 0, "Arcum's Astrolabe", "hand");
    take(s, 0, "Mountain", "battlefield");
    expect(planAutoTap(cards, s, 0, astro)).toBeNull();
    take(s, 0, "Snow-Covered Island", "battlefield");
    const plan = planAutoTap(cards, s, 0, astro)!;
    expect(plan).toHaveLength(1);
    for (const t of plan) s = act(s, { type: "tapForMana", player: 0, ...t });
    s = act(s, { type: "cast", player: 0, iid: astro });
    expect(s.stack.length).toBe(1);
  });

  it("Mana Echoes : le mana est facultatif", () => {
    let s = ready();
    take(s, 0, "Mana Echoes", "battlefield");
    const elves = take(s, 0, "Wood Elves", "hand");
    s.players[0].manaPool.G = 3;
    s = act(s, { type: "cast", player: 0, iid: elves });
    s = resolveAll(s);
    let guard = 10;
    while (s.pending?.kind !== "yesNo" && guard-- > 0) {
      if (s.pending?.kind === "search") s = act(s, { type: "choose", player: 0, iids: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.pending?.kind).toBe("yesNo");
    const c = s.players[0].manaPool.C;
    s = act(s, { type: "choose", player: 0, yes: false });
    expect(s.players[0].manaPool.C).toBe(c);
  });
});

describe("outils manuels", () => {
  it("créer un jeton connu, une copie, donner le contrôle, retirer les blessures", async () => {
    const { knownTokens, tokensForCard } = await import("../src/engine/ops.ts");
    let s = ready();
    const treasure = knownTokens(s).find((t) => t.def.name === "Treasure")!;
    expect(treasure).toBeTruthy();
    s = act(s, { type: "manualToken", player: 0, key: treasure.key, controller: 0, count: 2 });
    expect(Object.values(s.cards).filter((c) => c.name === "Treasure" && c.controller === 0).length).toBe(2);
    // Goldspan Dragon crée des Trésors : le jeton est proposé sur sa carte.
    expect(tokensForCard(cards["Goldspan Dragon"] ?? Object.values(cards).find((c) => c.name === "Goldspan Dragon")!, s).some((t) => t.def.name === "Treasure")).toBe(true);
    const elves = take(s, 0, "Wood Elves", "battlefield");
    s = act(s, { type: "manualCopy", player: 0, iid: elves, controller: 0 });
    expect(Object.values(s.cards).filter((c) => c.name === "Wood Elves" && c.isToken).length).toBe(1);
    s = act(s, { type: "manualControl", player: 0, iid: elves, to: 1 });
    expect(s.cards[elves].controller).toBe(1);
    s.cards[elves].damage = 1;
    s = act(s, { type: "manualHeal", player: 0, iid: elves });
    expect(s.cards[elves].damage).toBe(0);
    s = act(s, { type: "manualCounter", player: 0, iid: elves, counter: "charge", delta: 1 });
    expect(s.cards[elves].counters.charge).toBe(1);
  });
});
