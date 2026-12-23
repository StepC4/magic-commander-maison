import { describe, expect, it } from "vitest";
import { canCastNow } from "../src/engine/game/costs.ts";
import { power, toughness } from "../src/engine/characteristics.ts";
import { sacrifice } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("isshin-two-heavens.txt", "Isshin, Two Heavens as One", ["Plains", "Swamp", "Mountain"]);
const addMana = (s: GameState, m: Partial<Record<"W" | "B" | "R" | "C", number>>) => {
  for (const [c, n] of Object.entries(m)) s.players[0].manaPool[c as "W"] += n!;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);

/** Passe jusqu'à la déclaration des attaquants puis fait attaquer ces créatures (défenseur : joueur 1). */
function attack(s: GameState, ids: string[], resolve = true): GameState {
  let guard = 60;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks: ids.map((attacker) => ({ attacker, defender: 1 })) });
  return resolve ? settle(s) : s;
}
const attacking = (s: GameState, name: string) => (s.combat?.attacks ?? []).filter((a) => s.cards[a.attacker]?.name === name);

describe("deck Isshin", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Isshin, Two Heavens as One"));

  it("Isshin double les déclenchements d'attaque (Hero of Bladehold : quatre Soldats, +2/+0)", () => {
    let s = ready();
    take(s, 0, "Isshin, Two Heavens as One", "battlefield");
    const hero = take(s, 0, "Hero of Bladehold", "battlefield");
    s = attack(s, [hero]);
    expect(named(s, 0, "Soldier").length).toBe(4);
    expect(attacking(s, "Soldier").length).toBe(4);
    expect(named(s, 0, "Soldier").every((t) => t.tapped)).toBe(true);
    expect(power(cards, s, s.cards[named(s, 0, "Soldier")[0].iid])).toBe(3);
  });

  it("Adeline : un Humain attaquant par adversaire, force = nombre de créatures", () => {
    let s = ready();
    const a = take(s, 0, "Adeline, Resplendent Cathar", "battlefield");
    s = attack(s, [a]);
    expect(named(s, 0, "Human").length).toBe(2);
    expect(new Set(attacking(s, "Human").map((x) => x.defender))).toEqual(new Set([1, 2]));
    expect(power(cards, s, s.cards[a])).toBe(3);
  });

  it("Otharri : expérience puis autant de Rebelles", () => {
    let s = ready();
    const o = take(s, 0, "Otharri, Suns' Glory", "battlefield");
    s = attack(s, [o]);
    expect(s.players[0].experience).toBe(1);
    expect(named(s, 0, "Rebel").length).toBe(1);
  });

  it("Zurgo : le Guerrier mobilisé est sacrifié à la fin et draine les adversaires", () => {
    let s = ready();
    const z = take(s, 0, "Zurgo Stormrender", "battlefield");
    s = attack(s, [z]);
    expect(attacking(s, "Warrior").length).toBe(1);
    const life = s.players[2].life;
    let guard = 60;
    while (s.step !== "cleanup" && s.activePlayer === 0 && guard-- > 0) {
      s = settle(s.pending?.kind === "declareBlockers" ? act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] }) : act(s, { type: "pass", player: s.priority }));
      if (!named(s, 0, "Warrior").length) break;
    }
    expect(named(s, 0, "Warrior").length).toBe(0);
    expect(s.players[2].life).toBe(life - 1);
  });

  it("Battle Angels : myriade vers l'autre adversaire, exilée à la fin du combat", () => {
    let s = ready();
    const angel = take(s, 0, "Battle Angels of Tyr", "battlefield");
    s = attack(s, [angel]);
    expect(attacking(s, "Battle Angels of Tyr").map((a) => a.defender).sort()).toEqual([1, 2]);
    let guard = 60;
    while (s.step !== "main2" && guard-- > 0) s = s.pending?.kind === "declareBlockers" ? act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] }) : s.pending ? settle(s) : act(s, { type: "pass", player: s.priority });
    expect(named(s, 0, "Battle Angels of Tyr").length).toBe(1);
  });

  it("All-Out Assault en phase principale 1 : combat, principale, combat normal, principale", () => {
    let s = ready();
    const c = take(s, 0, "Skyknight Vanguard", "battlefield");
    const e = take(s, 0, "All-Out Assault", "hand");
    addMana(s, { W: 1, B: 1, R: 1, C: 2 });
    s = settle(cast(s, e));
    expect(power(cards, s, s.cards[c])).toBe(2);
    const steps: string[] = [s.step];
    let guard = 80;
    while (s.activePlayer === 0 && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: c, defender: 1 }] });
      else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else if (s.pending) s = settle(s);
      else s = act(s, { type: "pass", player: s.priority });
      s = settle(s);
      if (steps[steps.length - 1] !== s.step && ["main1", "main2", "declareAttackers", "combatDamage"].includes(s.step)) steps.push(s.step);
      if (s.step === "end") break;
    }
    expect(steps.filter((x) => x === "declareAttackers").length).toBe(2);
    expect(steps.filter((x) => x === "main2").length).toBe(2);
  });

  it("Myrel : les adversaires ne lancent rien et n'activent rien pendant ton tour", () => {
    const s = ready();
    take(s, 0, "Myrel, Shield of Argive", "battlefield");
    const ring = take(s, 1, "Sol Ring", "battlefield");
    expect(mana(s, ring)).toBeGreaterThanOrEqual(0);
    const inHand = take(s, 1, "Mind Stone", "hand");
    s.players[1].manaPool.C += 5;
    expect(canCastNow(cards, s, 1, s.cards[inHand])).toBe(false);
    expect(() => act(s, { type: "tapMana", player: 1, iid: ring, color: "C" } as unknown as Action)).toThrow();
  });

  it("Trouble in Pairs : l'adversaire passe son tour supplémentaire", () => {
    let s = ready();
    take(s, 0, "Trouble in Pairs", "battlefield");
    s.extraTurns = [1];
    const turn = s.turn;
    let guard = 80;
    while (s.turn === turn && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.activePlayer).toBe(1);
    expect(s.extraTurns).toEqual([]);
  });

  it("Brutal Hordechief : drain à l'attaque et blocages choisis par son contrôleur", () => {
    let s = ready();
    const chief = take(s, 0, "Brutal Hordechief", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    addMana(s, { W: 2, C: 3 });
    s = settle(act(s, { type: "activate", player: 0, iid: chief, ability: ab(s, chief, "{3}{R/W}"), targets: [] } as Action));
    const life = s.players[1].life;
    s = attack(s, [chief]);
    expect(s.players[1].life).toBe(life - 1);
    let guard = 40;
    while (s.step !== "combatDamage" && s.step !== "main2" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[elf].zone).not.toBe("battlefield");
  });

  it("Caesar : sacrifice puis deux effets", () => {
    let s = ready();
    const caesar = take(s, 0, "Caesar, Legion's Emperor", "battlefield");
    const fodder = take(s, 0, "Ainok Strike Leader", "battlefield");
    s = attack(s, [caesar], false);
    s = untilChoice(s);
    s = answer(s, { iids: [fodder] });
    s = answer(s, { mode: 0 });
    s = settle(s);
    expect(named(s, 0, "Soldier").length).toBe(2);
    expect(s.players[0].life).toBe(39);
  });

  it("Ingris : blessures à chaque adversaire ; General Kreat quand des Gobelins arrivent", () => {
    let s = ready();
    take(s, 0, "Ingris Stingerquill", "battlefield");
    take(s, 0, "General Kreat, the Boltbringer", "battlefield");
    const k = take(s, 0, "Ainok Strike Leader", "battlefield");
    const life = s.players[2].life;
    s = attack(s, [k]);
    // Ingris 1 + deux Gobelins (un par adversaire) qui arrivent : 2.
    expect(life - s.players[2].life).toBeGreaterThanOrEqual(3);
  });

  it("Jacked Rabbit : X marqueurs, pioche si X ≥ 5, Lapins = force", () => {
    let s = ready();
    const r = take(s, 0, "Jacked Rabbit", "hand");
    addMana(s, { W: 1, C: 6 });
    const before = s.players[0].hand.length;
    s = settle(cast(s, r, { x: 5 }));
    expect(toughness(cards, s, s.cards[r])).toBe(7);
    expect(s.players[0].hand.length).toBe(before);
    s.cards[r].sick = false;
    s = attack(s, [r]);
    expect(named(s, 0, "Rabbit").filter((c) => c.isToken).length).toBe(6);
  });

  it("Will of the Mardu : les deux modes avec un commandant", () => {
    let s = ready();
    take(s, 0, "Isshin, Two Heavens as One", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const w = take(s, 0, "Will of the Mardu", "hand");
    addMana(s, { W: 1, C: 2 });
    s = settle(cast(s, w, { mode: "modes2", targets: [{ kind: "player", player: 1 }, { kind: "card", iid: elf }] }));
    expect(named(s, 0, "Warrior").length).toBe(1);
    expect(s.cards[elf].zone).toBe("graveyard");
  });

  it("Deadly Rollick gratuit avec un commandant", () => {
    let s = ready();
    take(s, 0, "Isshin, Two Heavens as One", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const r = take(s, 0, "Deadly Rollick", "hand");
    s = settle(cast(s, r, { mode: "free", targets: [{ kind: "card", iid: elf }] }));
    expect(s.cards[elf].zone).toBe("exile");
  });

  it("Delina : copie engagée et attaquante, non légendaire", () => {
    let s = ready();
    const d = take(s, 0, "Delina, Wild Mage", "battlefield");
    s = attack(s, [d]);
    expect(named(s, 0, "Delina, Wild Mage").length).toBeGreaterThanOrEqual(2);
    expect(attacking(s, "Delina, Wild Mage").length).toBeGreaterThanOrEqual(2);
  });

  it("Aurelia, the Warleader : dégage et combat supplémentaire une fois par tour", () => {
    let s = ready();
    const a = take(s, 0, "Aurelia, the Warleader", "battlefield");
    s = attack(s, [a]);
    expect(s.extraCombat).toBe(1);
  });

  it("Ainok Strike Leader sacrifié : jetons indestructibles", () => {
    let s = ready();
    const k = take(s, 0, "Ainok Strike Leader", "battlefield");
    const h = take(s, 0, "Hero of Bladehold", "battlefield");
    s = attack(s, [h]);
    const tok = named(s, 0, "Soldier")[0].iid;
    s = settle(act(s, { type: "activate", player: 0, iid: k, ability: 0, targets: [] } as Action));
    expect(s.cards[tok].grants).toContain("Indestructible");
    sacrifice(s, tok);
  });
});
