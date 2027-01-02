import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { GameState } from "../src/engine/types.ts";
import { describe, expect, it } from "vitest";
import { answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice, act, ab } from "./setup/deck-harness.ts";
import { moveCard } from "../src/engine/ops.ts";
import { power } from "../src/engine/characteristics.ts";

const { DECK, ready, take } = harness("edgar-markov.txt", "Edgar Markov", ["Plains", "Swamp", "Mountain"]);
const floating = (s: ReturnType<typeof ready>, n = 10) => {
  const p = s.players[0].manaPool;
  p.W = p.B = p.R = n;
  p.C = n;
};

const settleOnce = (s: GameState) => {
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
};

describe("deck Edgar Markov", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Edgar Markov"));

  it("éminence : un Vampire lancé crée un jeton depuis la zone de commandement", () => {
    let s = ready();
    const lt = take(s, 0, "Legion Lieutenant", "hand");
    floating(s);
    s = act(s, { type: "cast", player: 0, iid: lt, targets: [] });
    s = settle(s);
    expect(named(s, 0, "Vampire").length).toBe(1);
    expect(power(cards, s, named(s, 0, "Vampire")[0])).toBe(2);
  });

  it("Exquisite Blood et Vito drainent jusqu'à la victoire", () => {
    let s = ready(2);
    take(s, 0, "Exquisite Blood", "battlefield");
    take(s, 0, "Vito, Thorn of the Dusk Rose", "battlefield");
    s.players[1].life = 5;
    s.events.push({ kind: "lifeGained", player: 0, amount: 1 });
    try {
      s = settle(s);
    } catch (e) {
      expect(String(e)).toContain("La partie est terminée");
      return;
    }
    expect(s.winner).toBe(0);
  });

  it("Edgar, Charmed Groom revient en cercueil, qui fait revenir Edgar", () => {
    let s = ready();
    const e = take(s, 0, "Edgar, Charmed Groom // Edgar Markov's Coffin", "battlefield");
    moveCard(s, e, "graveyard");
    s = settle(s);
    expect(s.cards[e].zone).toBe("battlefield");
    expect(s.cards[e].transformed).toBe(true);
    for (let k = 0; k < 3; k++) {
      s.events.push({ kind: "upkeep", player: 0 });
      s = settle(s);
    }
    expect(s.cards[e].transformed).toBeFalsy();
    expect(named(s, 0, "Vampire").length).toBe(3);
  });

  it("Markov Baron défaussé peut être lancé par la folie", () => {
    let s = ready();
    const b = take(s, 0, "Markov Baron", "hand");
    for (let k = 0; k < 4; k++) take(s, 0, "Swamp", "battlefield");
    moveCard(s, b, "graveyard");
    expect(s.cards[b].zone).toBe("exile");
    s = settle(s);
    expect(s.cards[b].zone).toBe("battlefield");
  });

  it("Necropotence : la carte exilée arrive en main à l'étape de fin", () => {
    let s = ready();
    const n = take(s, 0, "Necropotence", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: n, ability: 0, x: 0, targets: [] });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(0);
    let guard = 40;
    while (s.step !== "end" && guard-- > 0) {
      s = s.pending?.kind === "declareAttackers" ? act(s, { type: "declareAttackers", player: 0, attacks: [] }) : act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[0].hand.length).toBe(1);
    expect(s.players[0].life).toBe(39);
  });

  it("Banner of Kinship reçoit un marqueur par Vampire et Bloodline Keeper se transforme", () => {
    let s = ready();
    const k = take(s, 0, "Bloodline Keeper // Lord of Lineage", "battlefield");
    for (const name of ["Legion Lieutenant", "Drana, Liberator of Malakir", "Cordial Vampire", "Sanctum Seeker"]) take(s, 0, name, "battlefield");
    floating(s);
    s = act(s, { type: "activate", player: 0, iid: k, ability: ab(s, k, "{B}"), x: 0, targets: [] });
    s = settle(s);
    expect(s.cards[k].transformed).toBe(true);
    const banner = take(s, 0, "Banner of Kinship", "hand");
    s = act(s, { type: "cast", player: 0, iid: banner, targets: [] });
    s = untilChoice(s);
    const modes = s.pending!.kind === "chooseMode" ? s.pending!.modes : [];
    s = answer(s, { mode: modes.indexOf("Vampire") });
    s = settle(s);
    expect(s.cards[banner].counters.fellowship).toBe(5);
  });

  it("Ruthless Lawbringer sacrifie puis détruit", () => {
    let s = ready();
    take(s, 0, "Cordial Vampire", "battlefield");
    const ring = take(s, 1, "Sol Ring", "battlefield");
    const law = take(s, 0, "Ruthless Lawbringer", "hand");
    floating(s);
    s = act(s, { type: "cast", player: 0, iid: law, targets: [] });
    s = untilChoice(s);
    s = answer(s, { iids: [named(s, 0, "Cordial Vampire")[0].iid] });
    s = settleOnce(s);
    expect(s.pending?.kind).toBe("triggerTargets"); // « quand tu le fais » : la cible se choisit en mettant la capacité réflexive sur la pile
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: ring }] });
    s = settle(s);
    expect(s.cards[ring].zone).toBe("graveyard");
    expect(onBf(s, 0).some((c) => c.iid === law)).toBe(true);
  });
});

describe("deck Edgar Markov — suite", () => {
  it("Charmed Groom renforce les autres Vampires ; Scheming Silvertongue se prépare en seconde phase principale", () => {
    let s = ready();
    take(s, 0, "Edgar, Charmed Groom // Edgar Markov's Coffin", "battlefield");
    const t = take(s, 0, "Scheming Silvertongue // Sign in Blood", "battlefield");
    expect(power(cards, s, s.cards[t])).toBe(2);
    s.players[0].lifeGained = { turn: s.turn, n: 2 };
    s.events.push({ kind: "secondMain", player: 0 });
    s = settle(s);
    expect(s.cards[t].prepared).toBe(true);
    s.players[0].manaPool.B = 2;
    s = act(s, { type: "activate", player: 0, iid: t, ability: ab(s, t, "Préparé"), x: 0, targets: [] });
    if (s.pending?.kind === "spellTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
    s = settle(s);
    expect(s.players[1].life).toBe(38);
    expect(s.cards[t].prepared).toBeFalsy();
  });
});
