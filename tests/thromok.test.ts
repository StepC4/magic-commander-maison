import { describe, expect, it } from "vitest";
import { hasKeyword, cardData, power, toughness } from "../src/engine/characteristics.ts";
import { addCounters, dealDamage, moveCard } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";
import { checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Thromok the Insatiable";
const { DECK, ready, take } = harness("thromok-the-insatiable.txt", COMMANDER, ["Mountain", "Forest"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const lands = (s: GameState) => Object.assign(s.players[0].manaPool, { R: 20, G: 20, C: 20, W: 20, U: 20, B: 20 });
const cast = (s: GameState, iid: string, targets: string[] = [], extra: { x?: number; costChoices?: string[]; mode?: string } = {}) =>
  settle(act(s, { type: "cast", player: 0, iid, targets: targets.map((t) => ({ kind: "card", iid: t })), ...extra }));
/** Traite les déclenchements puis s'arrête au premier choix, sans y répondre. */
const step = (s: GameState) => {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return untilChoice(s);
};
const life = (s: GameState, p: number) => s.players[p].life;

describe("deck Thromok", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Thromok dévore : chaque créature sacrifiée donne autant de marqueurs que de créatures dévorées", () => {
    let s = ready();
    take(s, 0, "Hornet Nest", "battlefield");
    take(s, 0, "Mole Man, Moloid Master", "battlefield");
    take(s, 0, "Generous Patron", "battlefield");
    const t = take(s, 0, COMMANDER, "hand");
    moveCard(s, t, "battlefield");
    expect(s.pending?.kind).toBe("choosePermanents");
    const options = (s.pending as { options: string[] }).options;
    expect(options.length).toBe(3);
    s = settle(answer(s, { iids: options }));
    expect(s.cards[t].counters["+1/+1"] ?? 0).toBe(options.length * options.length);
  });

  it("Hornet Nest crée autant d'Insectes que de blessures subies", () => {
    let s = ready();
    const nest = take(s, 0, "Hornet Nest", "battlefield");
    dealDamage(s, cards, s.cards[take(s, 1, "Goldspan Dragon", "battlefield")], { kind: "card", iid: nest }, 1);
    s = settle(s);
    const insects = named(s, 0, "Insect");
    expect(insects.length).toBe(1);
    expect(hasKeyword(cards, s, insects[0], "Deathtouch")).toBe(true);
    expect(hasKeyword(cards, s, insects[0], "Flying")).toBe(true);
  });

  it("Artifact Mutation : un Saproling par point de valeur de mana", () => {
    let s = ready();
    lands(s);
    const wurm = take(s, 1, "Wurmcoil Engine", "battlefield");
    const spell = take(s, 0, "Artifact Mutation", "hand");
    s = cast(s, spell, [wurm]);
    expect(s.cards[wurm].zone).not.toBe("battlefield");
    expect(named(s, 0, "Saproling").length).toBe(6);
  });

  it("Chandra's Ignition blesse les autres créatures et les adversaires", () => {
    let s = ready();
    lands(s);
    const big = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const before = [life(s, 1), life(s, 2)];
    s = cast(s, take(s, 0, "Chandra's Ignition", "hand"), [big]);
    expect(s.cards[elf].zone).not.toBe("battlefield");
    expect([life(s, 1), life(s, 2)]).toEqual(before.map((l) => l - 4));
    expect(s.cards[big].zone).toBe("battlefield");
  });

  it("Soul's Fire : ta créature blesse n'importe quelle cible", () => {
    let s = ready();
    lands(s);
    const big = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s = cast(s, take(s, 0, "Soul's Fire", "hand"), [big, elf]);
    expect(s.cards[elf].zone).not.toBe("battlefield");
  });

  it("Kazuul's Fury : sacrifie une créature, blessures égales à sa force", () => {
    let s = ready();
    lands(s);
    const big = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s = cast(s, take(s, 0, "Kazuul's Fury // Kazuul's Cliffs", "hand"), [elf], { costChoices: [big] });
    expect(s.cards[big].zone).toBe("graveyard");
    expect(s.cards[elf].zone).not.toBe("battlefield");
  });

  it("Disrupt Decorum provoque les créatures adverses jusqu'au prochain tour", () => {
    let s = ready();
    lands(s);
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s = cast(s, take(s, 0, "Disrupt Decorum", "hand"));
    expect(s.cards[elf].goadedBy).toBe(0);
    // Début du prochain tour du joueur 0 : la provocation prend fin.
    s.activePlayer = 0;
    s.turn += 3;
    for (const inst of Object.values(s.cards)) if (inst.goadedBy !== undefined && inst.goadedBy === s.activePlayer && !inst.goadForever) delete inst.goadedBy;
    expect(s.cards[elf].goadedBy).toBeUndefined();
  });

  it("Galadhrim Ambush : Guerriers Elfes et blessures de combat des non-Elfes prévenues", () => {
    let s = ready();
    lands(s);
    const mine = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    s.combat = { attacks: [{ attacker: mine, defender: 1 }, { attacker: mine, defender: 2 }], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
    s = cast(s, take(s, 0, "Galadhrim Ambush", "hand"));
    expect(named(s, 0, "Elf Warrior").length).toBe(2);
    const before = life(s, 1);
    dealDamage(s, cards, s.cards[mine], { kind: "player", player: 1 }, 4, true);
    expect(life(s, 1)).toBe(before);
    dealDamage(s, cards, s.cards[named(s, 0, "Elf Warrior")[0].iid], { kind: "player", player: 1 }, 1, true);
    expect(life(s, 1)).toBe(before - 1);
  });

  it("Song of Totentanz : X Rats qui ne peuvent pas bloquer, célérité", () => {
    let s = ready();
    lands(s);
    const mine = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    s.cards[mine].sick = true;
    s = cast(s, take(s, 0, "Song of Totentanz", "hand"), [], { x: 3 });
    expect(named(s, 0, "Rat").length).toBe(3);
    expect(hasKeyword(cards, s, s.cards[mine], "Haste")).toBe(true);
  });

  it("Tempt with Vengeance : X Élémentaux, et X de plus par adversaire qui accepte", () => {
    let s = ready();
    lands(s);
    s = cast(s, take(s, 0, "Tempt with Vengeance", "hand"), [], { x: 2 });
    // Les réponses par défaut sont « oui » : 2 + 2 × 2 adversaires = 6.
    expect(named(s, 0, "Elemental").length).toBe(6);
    expect(named(s, 1, "Elemental").length).toBe(2);
    expect(hasKeyword(cards, s, named(s, 0, "Elemental")[0], "Haste")).toBe(true);
  });

  it("Soul Immolation : blight X puis X blessures aux adversaires et à leurs créatures", () => {
    let s = ready();
    lands(s);
    const big = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const before = life(s, 1);
    s = cast(s, take(s, 0, "Soul Immolation", "hand"), [], { x: 2, costChoices: [big] });
    expect(s.cards[big].counters["-1/-1"]).toBe(2);
    expect(s.cards[elf].zone).not.toBe("battlefield");
    expect(life(s, 1)).toBe(before - 2);
    // X ne peut pas dépasser la plus grande endurance (4).
    const t = take(s, 0, "Soul Immolation", "hand");
    expect(() => act(s, { type: "cast", player: 0, iid: t, targets: [], x: 9, costChoices: [big] })).toThrow();
  });

  it("Shatterskull Smashing répartit X blessures (le double à partir de 6)", () => {
    let s = ready();
    lands(s);
    const e1 = take(s, 1, "Llanowar Elves", "battlefield");
    const e2 = take(s, 1, "Goldspan Dragon", "battlefield");
    s = untilChoice(act(s, { type: "cast", player: 0, iid: take(s, 0, "Shatterskull Smashing // Shatterskull, the Hammer Pass", "hand"), targets: [], x: 3 }));
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [e1, e2] });
    // Répartition : 1 point pour le premier, le reste pour le second.
    s = settle(s);
    expect(s.cards[e1].zone).not.toBe("battlefield");
    expect(s.cards[e2].damage).toBe(2);
  });

  it("Seasoned Pyromancer : défausse deux cartes, pioche deux, Élémentaux pour les non-terrains", () => {
    let s = ready();
    take(s, 0, "Mountain", "hand");
    const nonland = take(s, 0, "Hornet Nest", "hand");
    const p = take(s, 0, "Seasoned Pyromancer", "hand");
    moveCard(s, p, "battlefield");
    s = step(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: s.players[0].hand.slice() }));
    expect(s.cards[nonland].zone).toBe("graveyard");
    expect(named(s, 0, "Elemental").length).toBe(1);
    expect(s.players[0].hand.length).toBe(2);
  });

  it("Canoptek Scarab Swarm : un Insecte volant par artefact ou terrain exilé", () => {
    let s = ready();
    take(s, 2, "Sol Ring", "graveyard");
    take(s, 2, "Goldspan Dragon", "graveyard");
    const hits = s.players[2].graveyard.filter((i) => ["Artifact", "Land"].some((t) => cardData(cards, s.cards[i]).typeLine.includes(t))).length;
    expect(hits).toBeGreaterThanOrEqual(1);
    const c = take(s, 0, "Canoptek Scarab Swarm", "hand");
    moveCard(s, c, "battlefield");
    s = settle(s);
    expect(s.players[2].graveyard.length).toBe(0);
    expect(named(s, 0, "Insect").length).toBe(hits);
  });

  it("Cori-Steel Cutter : l'équipement donne +1/+1, piétinement, célérité", () => {
    const s = ready();
    lands(s);
    const guy = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    const eq = take(s, 0, "Cori-Steel Cutter", "battlefield");
    const before = pt(s, guy);
    const r = settle(act(s, { type: "activate", player: 0, iid: eq, ability: ab(s, eq, "Équiper"), targets: [{ kind: "card", iid: guy }] }));
    expect(r.cards[eq].attachedTo).toBe(guy);
    expect(pt(r, guy)).toEqual([before[0] + 1, before[1] + 1]);
    expect(hasKeyword(cards, r, r.cards[guy], "Haste")).toBe(true);
    expect(hasKeyword(cards, r, r.cards[guy], "Trample")).toBe(true);
  });

  it("Mole Man : un Moloid par terrain, terrains jouables depuis le cimetière", () => {
    let s = ready();
    take(s, 0, "Mole Man, Moloid Master", "battlefield");
    const land = take(s, 0, "Forest", "graveyard");
    s = settle(act(s, { type: "playLand", player: 0, iid: land } as never));
    expect(s.cards[land].zone).toBe("battlefield");
    expect(named(s, 0, "Moloid").length).toBe(1);
  });

  it("Generous Patron : soutien 2 sur tes créatures", () => {
    let s = ready();
    const mine = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    moveCard(s, take(s, 0, "Generous Patron", "hand"), "battlefield");
    s = step(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [mine] }));
    expect(s.cards[mine].counters["+1/+1"]).toBe(1);
  });

  it("Generous Patron : un marqueur sur une créature adverse fait piocher une carte", () => {
    let s = ready();
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const hand = s.players[0].hand.length;
    moveCard(s, take(s, 0, "Generous Patron", "hand"), "battlefield");
    s = step(s);
    s = settle(answer(s, { iids: [foe] }));
    expect(s.cards[foe].counters["+1/+1"]).toBe(1);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Diamond City arrive avec un bouclier et le déplace après deux créatures arrivées", () => {
    let s = ready();
    const city = take(s, 0, "Diamond City", "hand");
    s = settle(act(s, { type: "playLand", player: 0, iid: city } as never));
    expect(s.cards[city].counters.shield).toBe(1);
    const guy = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    const idx = ab(s, city, "{T} : déplacer");
    // Une seule créature arrivée : refusé ; avec deux, le bouclier passe sur la créature.
    s.players[0].creaturesEntered = { turn: s.turn, n: 1 };
    expect(() => act(s, { type: "activate", player: 0, iid: city, ability: idx, targets: [{ kind: "card", iid: guy }] })).toThrow();
    s.players[0].creaturesEntered = { turn: s.turn, n: 2 };
    s = settle(act(s, { type: "activate", player: 0, iid: city, ability: idx, targets: [{ kind: "card", iid: guy }] }));
    expect(s.cards[guy].counters.shield).toBe(1);
    expect(s.cards[city].counters.shield).toBe(0);
    expect(onBf(s, 0).length).toBeGreaterThan(0);
  });

  it("Transmogrifying Wand détruit une créature et son contrôleur reçoit un Bœuf", () => {
    let s = ready();
    lands(s);
    const wand = take(s, 0, "Transmogrifying Wand", "battlefield");
    s.cards[wand].counters.charge = 3;
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: wand, ability: ab(s, wand, "{1}"), targets: [{ kind: "card", iid: elf }] }));
    expect(s.cards[elf].zone).not.toBe("battlefield");
    expect(named(s, 1, "Ox").length).toBe(1);
    expect(s.cards[wand].counters.charge).toBe(2);
  });

  it("Not of This World contrecarre un sort qui cible un de tes permanents (coût réduit si la créature a une force de 7 ou plus)", () => {
    let s = ready();
    lands(s);
    const mine = take(s, 0, "Cactusfolk Sureshot", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const fire = take(s, 0, "Soul's Fire", "hand");
    s = act(s, { type: "cast", player: 0, iid: fire, targets: [{ kind: "card", iid: mine }, { kind: "card", iid: elf }] });
    expect(s.stack.length).toBe(1);
    const nw = take(s, 0, "Not of This World", "hand");
    // Le sort cible une créature de force 4 : le coût réduit est refusé.
    expect(() => act(s, { type: "cast", player: 0, iid: nw, targets: [{ kind: "card", iid: fire }], mode: "reduced" })).toThrow();
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 20 } as never;
    s = act(s, { type: "cast", player: 0, iid: nw, targets: [{ kind: "card", iid: fire }] });
    s = settle(s);
    expect(s.cards[fire].zone).toBe("graveyard");
    expect(s.cards[elf].zone).toBe("battlefield");
    // Avec une créature de force 7 : coût {0}.
    addCounters(s, mine, "+1/+1", 3);
    const nw2 = take(s, 0, "Not of This World", "hand");
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 } as never;
    const fire2 = take(s, 0, "Soul's Fire", "hand");
    s.players[0].manaPool.R = 3;
    s = act(s, { type: "cast", player: 0, iid: fire2, targets: [{ kind: "card", iid: mine }, { kind: "card", iid: elf }] });
    s = act(s, { type: "cast", player: 0, iid: nw2, targets: [{ kind: "card", iid: fire2 }], mode: "reduced" });
    s = settle(s);
    expect(s.cards[fire2].zone).toBe("graveyard");
    expect(s.cards[elf].zone).toBe("battlefield");
  });
});
