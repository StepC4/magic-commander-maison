import { describe, expect, it } from "vitest";
import { canCastNow, manaOptions } from "../src/engine/game.ts";
import { toughness, power, hasKeyword } from "../src/engine/characteristics.ts";
import { gainLife } from "../src/engine/ops.ts";
import { applyEtbRules } from "../src/engine/game/lands.ts";
import { act, ab, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("giada.txt", "Giada, Font of Hope", ["Plains"]);

const lots = (s: ReturnType<typeof ready>) => {
  s.players[0].manaPool.W = 20;
  return s;
};

function cast(s: ReturnType<typeof ready>, iid: string, x = 0, mode?: string, costChoices?: string[]) {
  return act(s, { type: "cast", player: 0, iid, x, targets: [], mode, costChoices } as never);
}

describe("deck Giada", () => {
  it("est entièrement géré", () => expectDeckCovered(DECK, "Giada, Font of Hope"));

  it("Giada donne des marqueurs aux Anges suivants et son mana ne sert qu'aux Anges", () => {
    let s = lots(ready());
    const giada = take(s, 0, "Giada, Font of Hope", "battlefield");
    expect(manaOptions(cards, s, s.cards[giada])[0].only).toBe("type:Angel");
    const lyra = take(s, 0, "Lyra Dawnbringer", "hand");
    s = settle(cast(s, lyra));
    expect(s.cards[lyra].counters["+1/+1"]).toBe(1);
    expect(power(cards, s, s.cards[giada])).toBe(3);
    expect(hasKeyword(cards, s, s.cards[giada], "Lifelink")).toBe(true);
  });

  it("Archangel of Thune et Exemplar of Light réagissent au gain de PV", () => {
    let s = ready();
    const ex = take(s, 0, "Exemplar of Light", "battlefield");
    take(s, 0, "Archangel of Thune", "battlefield");
    const hand = s.players[0].hand.length;
    gainLife(s, 0, 2);
    s = settle(s);
    expect(s.cards[ex].counters["+1/+1"]).toBe(2);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Gisela et Bruna fusionnent en Brisela", () => {
    let s = ready();
    take(s, 0, "Gisela, the Broken Blade", "battlefield");
    take(s, 0, "Bruna, the Fading Light", "battlefield");
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    const angels = named(s, 0, "Gisela, the Broken Blade");
    expect(angels).toHaveLength(1);
    expect(angels[0].copied?.name).toBe("Brisela, Voice of Nightmares");
    expect(toughness(cards, s, angels[0])).toBe(10);
  });

  it("Flare of Fortitude en sacrifiant une créature, et Sephara en engageant quatre volants", () => {
    let s = ready();
    const insp = take(s, 0, "Inspiring Overseer", "battlefield");
    const flare = take(s, 0, "Flare of Fortitude", "hand");
    s = settle(cast(s, flare, 0, "flare", [insp]));
    expect(s.players[0].lifeLockTurn).toBe(s.turn);
    const flyers = ["Lyra Dawnbringer", "Herald of War", "Linvala, Keeper of Silence", "Akroma, Angel of Wrath"].map((n) => take(s, 0, n, "battlefield"));
    const sephara = take(s, 0, "Sephara, Sky's Blade", "hand");
    s.players[0].manaPool.W = 1;
    s = settle(cast(s, sephara, 0, "sephara", flyers));
    expect(s.cards[sephara].zone).toBe("battlefield");
    expect(s.cards[flyers[0]].tapped).toBe(true);
    expect(hasKeyword(cards, s, s.cards[flyers[0]], "Indestructible")).toBe(true);
  });

  it("Serra Paragon : relance depuis le cimetière, puis exil et 2 PV", () => {
    let s = lots(ready());
    take(s, 0, "Serra Paragon", "battlefield");
    const map = take(s, 0, "Endless Atlas", "graveyard");
    expect(canCastNow(cards, s, 0, s.cards[map])).toBe(true);
    s = settle(cast(s, map));
    expect(s.cards[map].paragon).toBe(true);
    const life = s.players[0].life;
    const inter = take(s, 0, "Heliod's Intervention", "hand");
    s.players[0].manaPool.W = 20;
    s = settle(cast(s, inter, 1));
    expect(s.cards[map].zone).toBe("exile");
    expect(s.players[0].life).toBe(life + 2);
  });

  it("Serra's Emissary choisit un type et Herald of Eternal Dawn empêche de perdre", () => {
    let s = lots(ready());
    const em = take(s, 0, "Serra's Emissary", "hand");
    s = untilChoice(cast(s, em));
    expect(s.pending?.kind).toBe("chooseMode");
    s = settle(answer(s, { mode: 1 }));
    expect(s.cards[em].chosenCardType).toBe("Instant");
    take(s, 0, "Herald of Eternal Dawn", "battlefield");
    s.players[0].life = -3;
    s = settle(s);
    expect(s.players[0].lost).toBeFalsy();
  });

  it("Karmic Guide : écho non payé, elle est sacrifiée ; Sanctuary Warden a ses boucliers", () => {
    let s = ready();
    const guide = take(s, 0, "Karmic Guide", "battlefield");
    s.events.push({ kind: "upkeep", player: 0 });
    s = untilChoice(settleUpToChoice(s));
    if (s.pending?.kind === "yesNo") s = settle(answer(s, { yes: false }));
    expect(s.cards[guide].zone).toBe("graveyard");
    const warden = take(s, 0, "Sanctuary Warden", "battlefield");
    applyEtbRules(cards, s, warden, 0);
    expect(s.cards[warden].counters.shield).toBe(2);
  });

  it("Together Forever ramène la créature en main", () => {
    let s = lots(ready());
    const tf = take(s, 0, "Together Forever", "battlefield");
    const c = take(s, 0, "Inspiring Overseer", "battlefield");
    s.cards[c].counters["+1/+1"] = 1;
    s = settle(act(s, { type: "activate", player: 0, iid: tf, ability: ab(s, tf, "{1}"), targets: [{ kind: "card", iid: c }] } as never));
    s.cards[c].damage = 20;
    s = settle(s);
    expect(s.cards[c].zone).toBe("hand");
  });
});

import { processEvents, flushTriggers } from "../src/engine/events.ts";
function settleUpToChoice(s: ReturnType<typeof ready>) {
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
}
