import { describe, expect, it } from "vitest";
import { cardData, hasKeyword, power } from "../src/engine/characteristics.ts";
import { canAttack } from "../src/engine/game/combat.ts";
import { dealDamage } from "../src/engine/ops.ts";
import { canCastNow, altModes } from "../src/engine/game/costs.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("pantlaza-sun-favored.txt", "Pantlaza, Sun-Favored", ["Forest", "Mountain", "Plains"]);

/** Du mana de chaque couleur dans la réserve. */
function lands(s: GameState, n: number) {
  const pool = s.players[0].manaPool;
  for (const c of ["W", "R", "G"] as const) pool[c] = n * 2;
}
const cast = (s: GameState, iid: string, extra: object = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra });
const activate = (s: GameState, iid: string, start: string, extra: object = {}) => act(s, { type: "activate", player: 0, iid, ability: ab(s, iid, start), ...extra });

describe("deck Pantlaza", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Pantlaza, Sun-Favored"));

  it("Pantlaza : un Dinosaure qui arrive propose de découvrir son endurance", () => {
    let s = ready();
    lands(s, 4);
    take(s, 0, "Pantlaza, Sun-Favored", "battlefield");
    s.players[0].library = s.players[0].library.filter((i) => s.cards[i].name !== "Devil Dinosaur");
    const stomper = take(s, 0, "Topiary Stomper", "hand");
    take(s, 0, "Atzocan Seer", "library");
    s = untilChoice(cast(s, stomper));
    let guard = 20;
    while (s.pending?.kind !== "yesNo" && guard--) s = s.pending ? answer(s, { iids: [] }) : untilChoice(s);
    expect(s.pending?.kind).toBe("yesNo");
    s = answer(s, { yes: true });
    expect(s.pending?.kind).toBe("chooseMode");
  });

  it("Ravenous Tyrannosaurus : dévore et gagne trois marqueurs par créature", () => {
    let s = ready();
    lands(s, 4);
    const seer = take(s, 0, "Atzocan Seer", "battlefield");
    const rex = take(s, 0, "Ravenous Tyrannosaurus", "hand");
    s = untilChoice(cast(s, rex));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [seer] });
    expect(s.cards[seer].zone).toBe("graveyard");
    expect(s.cards[rex].counters["+1/+1"]).toBe(3);
  });

  it("Swordtooth et Stomper : restrictions d'attaque", () => {
    const s = ready();
    const sword = take(s, 0, "Wayward Swordtooth", "battlefield");
    const stomper = take(s, 0, "Topiary Stomper", "battlefield");
    s.step = "declareAttackers";
    expect(canAttack(cards, s, s.cards[sword])).toBe(false);
    expect(canAttack(cards, s, s.cards[stomper])).toBe(false);
    for (let i = 0; i < 7; i++) take(s, 0, "Forest", "battlefield");
    s.players[0].citysBlessing = true;
    expect(canAttack(cards, s, s.cards[sword])).toBe(true);
    expect(canAttack(cards, s, s.cards[stomper])).toBe(true);
  });

  it("Akroma's Memorial, Devil Dinosaur et le Tarrasque", () => {
    const s = ready();
    const seer = take(s, 0, "Atzocan Seer", "battlefield");
    take(s, 0, "Akroma's Memorial", "battlefield");
    for (const k of ["Flying", "Haste", "Trample"]) expect(hasKeyword(cards, s, s.cards[seer], k)).toBe(true);
    const tarr = take(s, 0, "The Tarrasque", "battlefield");
    take(s, 0, "Devil Dinosaur", "battlefield");
    expect(power(cards, s, s.cards[tarr])).toBe(11);
    expect(hasKeyword(cards, s, s.cards[tarr], "Hexproof")).toBe(true);
  });

  it("Etali : la face avant n'est pas indestructible, la face arrière empoisonne", () => {
    let s = ready();
    const etali = take(s, 0, "Etali, Primal Conqueror // Etali, Primal Sickness", "battlefield");
    expect(hasKeyword(cards, s, s.cards[etali], "Indestructible")).toBe(false);
    lands(s, 5);
    s = settle(activate(s, etali, "{9}"));
    expect(cardData(cards, s.cards[etali]).name).toBe("Etali, Primal Sickness");
    expect(hasKeyword(cards, s, s.cards[etali], "Indestructible")).toBe(true);
    dealDamage(s, cards, s.cards[etali], { kind: "player", player: 1 }, 7, true);
    s = settle(s);
    expect(s.players[1].poison).toBe(7);
  });

  it("Sylvan Library : deux cartes de plus, payées en PV ou replacées", () => {
    let s = ready();
    const lib = take(s, 0, "Sylvan Library", "battlefield");
    const a = take(s, 0, "Atzocan Seer", "library");
    const b = take(s, 0, "Devil Dinosaur", "library");
    s.players[0].life = 40;
    s.events.push({ kind: "drawStep", player: 0 });
    s = settle(s);
    expect(s.cards[lib].zone).toBe("battlefield");
    // Réponses par défaut : oui, deux cartes, aucune payée : elles retournent sur la bibliothèque.
    expect(s.players[0].life).toBe(40);
    expect([s.cards[a].zone, s.cards[b].zone]).toEqual(["library", "library"]);
  });

  it("Dinosaurs on a Spaceship suspendu crée un Dinosaure à chaque marqueur retiré", () => {
    let s = ready();
    const ship = take(s, 0, "Dinosaurs on a Spaceship", "exile");
    s.cards[ship].suspendedBy = 0;
    s.cards[ship].counters.time = 3;
    s.events.push({ kind: "timeRemoved", iid: ship, player: 0 });
    s = settle(s);
    expect(named(s, 0, "Dinosaur")).toHaveLength(1);
  });

  it("Hunting Velociraptor : rôde après des blessures de combat d'un Dinosaure", () => {
    const s = ready();
    const raptor = take(s, 0, "Hunting Velociraptor", "battlefield");
    const big = take(s, 0, "Ghalta, Stampede Tyrant", "hand");
    lands(s, 2);
    expect(altModes(cards, s, 0, s.cards[big])).toHaveLength(0);
    dealDamage(s, cards, s.cards[raptor], { kind: "player", player: 1 }, 3, true);
    expect(altModes(cards, s, 0, s.cards[big]).map((m) => m.key)).toEqual(["prowlDino"]);
    expect(canCastNow(cards, s, 0, s.cards[big], "prowlDino")).toBe(true);
  });

  it("Swooping Pteranodon vole une créature jusqu'à la fin du tour, puis un terrain la blesse", () => {
    let s = ready();
    take(s, 0, "Forest", "battlefield");
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    const ptero = take(s, 0, "Swooping Pteranodon", "battlefield");
    s.events.push({ kind: "etb", iid: ptero, player: 0 });
    s = settle(s);
    expect(s.cards[elves].controller).toBe(0);
    let guard = 30;
    while (s.cards[elves].zone === "battlefield" && guard--) {
      if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: [s.pending.options[0]] });
      else if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[elves].zone).toBe("graveyard");
  });

  it("Sevinne's Reclamation et Savage Order", () => {
    let s = ready();
    lands(s, 4);
    const seer = take(s, 0, "Atzocan Seer", "graveyard");
    const order = take(s, 0, "Sevinne's Reclamation", "hand");
    s = settle(cast(s, order, { targets: [{ kind: "card", iid: seer }] }));
    expect(s.cards[seer].zone).toBe("battlefield");
    const big = take(s, 0, "Devil Dinosaur", "battlefield");
    const savage = take(s, 0, "Savage Order", "hand");
    s = untilChoice(cast(s, savage, { costChoices: [big] }));
    expect(s.cards[big].zone).toBe("graveyard");
    expect(s.pending?.kind).toBe("search");
    const rex = (s.pending as { options: string[] }).options.find((i) => s.cards[i].name === "Apex Altisaur")!;
    s = answer(s, { iids: [rex] });
    s = settle(s);
    expect(hasKeyword(cards, s, s.cards[rex], "Indestructible")).toBe(true);
  });
});
