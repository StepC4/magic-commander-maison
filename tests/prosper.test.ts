import { describe, expect, it } from "vitest";
import { ab, act, answer, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";
import { drawCards } from "../src/engine/ops.ts";

const { DECK, ready, take } = harness("prosper.txt", "Prosper, Tome-Bound", ["Swamp", "Mountain"]);

describe("deck Prosper", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Prosper, Tome-Bound"));

  it("Prosper : un sort lancé depuis l'exil donne un Trésor", () => {
    let s = ready();
    take(s, 0, "Prosper, Tome-Bound", "battlefield");
    const rite = take(s, 0, "Rite of Flame", "exile");
    s.cards[rite].playable = { player: 0, until: s.turn };
    take(s, 0, "Mountain", "battlefield");
    const m = named(s, 0, "Mountain")[0].iid;
    s = act(s, { type: "tapForMana", player: 0, iid: m, color: "R" });
    s = settle(act(s, { type: "cast", player: 0, iid: rite }));
    expect(named(s, 0, "Treasure")).toHaveLength(1);
    expect(s.players[0].manaPool.R).toBe(2);
  });

  it("Delayed Blast Fireball : 5 blessures depuis l'exil", () => {
    let s = ready();
    const f = take(s, 0, "Delayed Blast Fireball", "exile");
    s.cards[f].foretoldTurn = 0;
    s.players[0].manaPool.R = 6;
    const life = s.players[1].life;
    s = settle(act(s, { type: "cast", player: 0, iid: f, mode: "foretell" }));
    expect(s.players[1].life).toBe(life - 5);
  });

  it("Ignite the Future en flashback : cartes gratuites et sort exilé", () => {
    let s = ready();
    const i = take(s, 0, "Ignite the Future", "graveyard");
    s.players[0].manaPool.R = 8;
    s = settle(act(s, { type: "cast", player: 0, iid: i, mode: "flashback" }));
    expect(s.cards[i].zone).toBe("exile");
    const got = s.players[0].exile.filter((c) => s.cards[c].playable?.free);
    expect(got).toHaveLength(3);
  });

  it("Uba Mask : la pioche devient un exil jouable", () => {
    const s = ready();
    take(s, 0, "Uba Mask", "battlefield");
    const before = s.players[1].library[0];
    drawCards(s, 1, 1);
    expect(s.cards[before].zone).toBe("exile");
    expect(s.cards[before].playable).toEqual({ player: 1, until: s.turn });
  });

  it("Unstable Amulet : l'énergie est payée à l'activation", () => {
    let s = ready();
    const a = take(s, 0, "Unstable Amulet", "battlefield");
    s.players[0].energy = 2;
    s = settle(act(s, { type: "activate", player: 0, iid: a, ability: ab(s, a, "{T}, {E}"), x: 0, targets: [] }));
    expect(s.players[0].energy).toBe(0);
    expect(s.players[0].exile).toHaveLength(1);
  });

  it("Beseech the Mirror avec Marchandage : lancement gratuit", () => {
    let s = ready();
    const b = take(s, 0, "Beseech the Mirror", "hand");
    take(s, 0, "Mox Tantalite", "battlefield");
    s.players[0].manaPool.B = 4;
    const mox = named(s, 0, "Mox Tantalite")[0].iid;
    s = untilChoice(act(s, { type: "cast", player: 0, iid: b, mode: "bargain", costChoices: [mox] }));
    const hireling = s.players[0].library.find((i) => s.cards[i].name === "Grim Hireling")!;
    s = answer(s, { iids: [hireling] });
    expect(s.pending?.kind).toBe("yesNo");
    s = settle(answer(s, { yes: true }));
    expect(named(s, 0, "Grim Hireling")).toHaveLength(1);
  });

  it("Mox Tantalite ne se lance pas de la main sans suspension", () => {
    let s = ready();
    const m = take(s, 0, "Mox Tantalite", "hand");
    expect(() => act(s, { type: "cast", player: 0, iid: m })).toThrow();
    s = act(s, { type: "activate", player: 0, iid: m, ability: ab(s, m, "Suspendre"), x: 0, targets: [] });
    expect(s.cards[m].counters.time).toBe(3);
  });

  it("Swift End détruit la créature et fait perdre 2 PV", () => {
    let s = ready();
    const r = take(s, 0, "Murderous Rider // Swift End", "hand");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.players[0].manaPool.B = 3;
    const life = s.players[0].life;
    s = settle(act(s, { type: "cast", player: 0, iid: r, mode: "adventure", targets: [{ kind: "card", iid: dragon }] }));
    expect(s.cards[dragon].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(life - 2);
  });
});
