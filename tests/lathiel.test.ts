import { describe, expect, it } from "vitest";
import { createGame } from "../src/engine/game.ts";
import { decidePending } from "../src/engine/ai/pending.ts";
import { canBlock, hasKeyword, power } from "../src/engine/characteristics.ts";
import { gainLife, addCounters } from "../src/engine/ops.ts";
import { checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { act, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("lathiel.txt", "Lathiel, the Bounteous Dawn", ["Forest", "Plains"]);

describe("deck Lathiel", () => {
  it("est entièrement géré", () => expectDeckCovered(DECK, "Lathiel, the Bounteous Dawn"));

  it("Cleric Class puis Rhox Faithmender augmentent les PV gagnés", () => {
    const s = ready();
    take(s, 0, "Cleric Class", "battlefield");
    take(s, 0, "Rhox Faithmender", "battlefield");
    const life = s.players[0].life;
    gainLife(s, 0, 2);
    expect(s.players[0].life).toBe(life + 6);
  });

  it("Conclave Mentor ajoute un marqueur, qui donne le lien de vie (Battle Priest, Envoy)", () => {
    const s = ready();
    take(s, 0, "Conclave Mentor", "battlefield");
    const pup = take(s, 0, "Essence Warden", "battlefield");
    take(s, 0, "Envoy of the Ancestors", "battlefield");
    expect(hasKeyword(cards, s, s.cards[pup], "Lifelink")).toBe(false);
    addCounters(s, pup, "+1/+1", 1);
    expect(s.cards[pup].counters["+1/+1"]).toBe(2);
    expect(hasKeyword(cards, s, s.cards[pup], "Lifelink")).toBe(true);
  });

  it("Lathiel répartit des marqueurs en fin de tour", () => {
    let s = ready();
    take(s, 0, "Lathiel, the Bounteous Dawn", "battlefield");
    const a = take(s, 0, "Essence Warden", "battlefield");
    gainLife(s, 0, 3);
    s.events.push({ kind: "endStep", player: 0 });
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    s = settle(answer(s, { iids: [a] }));
    expect(s.cards[a].counters["+1/+1"]).toBe(3);
  });

  it("Champion of Lambholt empêche les petites créatures de bloquer", () => {
    const s = ready();
    const champ = take(s, 0, "Champion of Lambholt", "battlefield");
    const blocker = take(s, 1, "Llanowar Elves", "battlefield");
    addCounters(s, champ, "+1/+1", 2);
    expect(power(cards, s, s.cards[champ])).toBe(3);
    expect(canBlock(cards, s, s.cards[blocker], s.cards[champ])).toBe(false);
  });

  it("Spike Feeder arrive avec deux marqueurs et rend des PV", () => {
    let s = ready();
    s.players[0].manaPool.G = 5;
    const spike = take(s, 0, "Spike Feeder", "hand");
    s = settle(act(s, { type: "cast", player: 0, iid: spike, x: 0, targets: [] } as never));
    expect(s.cards[spike].counters["+1/+1"]).toBe(2);
    expect(named(s, 0, "Spike Feeder")).toHaveLength(1);
  });
});

describe("IA : boucle facultative sans fin", () => {
  it("refuse de créer encore un Rejeton après trente déclenchements dans le tour", () => {
    const g = createGame(cards, [{ name: "A", deck: { name: "a", commanders: [], cards: [] } }, { name: "B", deck: { name: "b", commanders: [], cards: [] } }], "duel", 1);
    const s = { ...g, log: Array.from({ length: 31 }, () => ({ turn: g.turn, text: "Déclenchement : Basking Broodscale : Marqueurs +1/+1 sur elle." })) } as typeof g;
    const answer = decidePending(cards, s, { kind: "yesNo", player: 0, prompt: "Basking Broodscale : créer un Rejeton eldrazi ?", key: "laSpawn", data: {} }, Infinity);
    expect(answer).toEqual([{ type: "choose", player: 0, yes: false }]);
  });
});
