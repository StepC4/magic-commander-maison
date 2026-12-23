import { describe, expect, it } from "vitest";
import { activatedAbilities, cannotActivate } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { power } from "../src/engine/characteristics.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, settle, skipPending, untilChoice } from "./setup/deck-harness.ts";
import type { GameState } from "../src/engine/types.ts";

const { DECK, ready, take } = harness("yuriko.txt", "Yuriko, the Tiger's Shadow", ["Island", "Swamp"]);

/** Attaque Bob avec ces créatures, sans blocage : on reste à l'étape des bloqueurs. */
function attack(s: GameState, iids: string[]): GameState {
  let guard = 20;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks: iids.map((attacker) => ({ attacker, defender: 1 })) });
  guard = 20;
  while (!(s.step === "declareBlockers" && !s.pending && !s.stack.length) && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
  return s;
}

describe("deck Yuriko", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Yuriko, the Tiger's Shadow"));

  it("ninjutsu de commandant : renvoie l'attaquant et Yuriko arrive en attaquant", () => {
    let s = ready();
    const rat = take(s, 0, "Fourth Bridge Prowler", "battlefield");
    const yuriko = s.players[0].command[0];
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.B = 1;
    s = attack(s, [rat]);
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.B = 1;
    const i = activatedAbilities(cards, s, s.cards[yuriko]).findIndex((a) => a.zone === "command");
    expect(cannotActivate(cards, s, 0, s.cards[yuriko], i)).toBeNull();
    s = act(s, { type: "activate", player: 0, iid: yuriko, ability: i, costChoices: [rat] });
    s = untilChoice(s);
    expect(s.cards[rat].zone).toBe("hand");
    expect(s.cards[yuriko].zone).toBe("battlefield");
    expect(s.cards[yuriko].tapped).toBe(true);
    expect(s.combat!.attacks.map((a) => a.attacker)).toContain(yuriko);
  });

  it("Yuriko touche : la carte du dessus va en main et les adversaires perdent sa valeur de mana", () => {
    let s = ready();
    const y = s.players[0].command[0];
    s.players[0].command = [];
    s.cards[y].zone = "battlefield";
    s.cards[y].sick = false;
    s.battlefield.push(y);
    const top = take(s, 0, "Gush", "library");
    const lives = s.players.map((p) => p.life);
    s = attack(s, [y]);
    let guard = 20;
    while (s.step !== "main2" && guard-- > 0) s = s.pending ? skipPending(s) : act(s, { type: "pass", player: s.priority });
    expect(s.cards[top].zone).toBe("hand");
    expect(s.players[2].life).toBe(lives[2] - 5);
    expect(s.players[1].life).toBe(lives[1] - 1 - 5);
  });

  it("Silver-Fur Master et Kaito : bonus aux Ninjas, Kaito créature pendant ton tour", () => {
    let s = ready();
    const rat = take(s, 0, "Skullsnatcher", "battlefield");
    take(s, 0, "Silver-Fur Master", "battlefield");
    const kaito = take(s, 0, "Kaito, Bane of Nightmares", "battlefield");
    s.cards[kaito].counters.loyalty = 4;
    s = settle(s);
    expect(power(cards, s, s.cards[rat])).toBe(3);
    expect(power(cards, s, s.cards[kaito])).toBe(4);
  });

  it("Gush : renvoyer deux Îles", () => {
    let s = ready();
    const gush = take(s, 0, "Gush", "hand");
    const isles = [take(s, 0, "Island", "battlefield"), take(s, 0, "Island", "battlefield")];
    s = act(s, { type: "cast", player: 0, iid: gush, x: 0, targets: [], mode: "islands", costChoices: isles });
    s = untilChoice(s);
    expect(isles.every((i) => s.cards[i].zone === "hand")).toBe(true);
    expect(s.players[0].hand.length).toBe(4);
  });

  it("Lim-Dûl's Vault : payer 1 PV pour en voir cinq autres", () => {
    let s = ready();
    const vault = take(s, 0, "Lim-Dûl's Vault", "hand");
    s.players[0].manaPool.U = 1;
    s.players[0].manaPool.B = 1;
    const life = s.players[0].life;
    s = untilChoice(act(s, { type: "cast", player: 0, iid: vault, x: 0, targets: [] }));
    s = answer(s, { mode: 1 });
    let guard = 10;
    while (s.pending?.kind === "choosePermanents" && guard-- > 0) s = skipPending(s);
    expect(s.players[0].life).toBe(life - 1);
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 0 });
    while (s.pending?.kind === "choosePermanents" && guard-- > -20) s = skipPending(s);
    expect(s.pending).toBeNull();
  });

  it("Transmutation", () => {
    let s = ready();
    const di = take(s, 0, "Dimir Infiltrator", "hand");
    s.players[0].manaPool.U = 2;
    s.players[0].manaPool.B = 1;
    s = untilChoice(act(s, { type: "activate", player: 0, iid: di, ability: ab(s, di, "Transmutation") }));
    expect(s.cards[di].zone).toBe("graveyard");
    expect(s.pending).not.toBeNull();
  });

  it("l'IA fait ninjutsu quand elle en a le mana", () => {
    let s = ready();
    const rat = take(s, 0, "Fourth Bridge Prowler", "battlefield");
    const ninja = take(s, 0, "Ninja of the Deep Hours", "hand");
    take(s, 0, "Island", "battlefield");
    take(s, 0, "Island", "battlefield");
    s = attack(s, [rat]);
    const acts = aiDecide(cards, s, 0, { budgetMs: 2000 });
    expect(acts.some((a) => a.type === "activate" && a.iid === ninja)).toBe(true);
  });
});
