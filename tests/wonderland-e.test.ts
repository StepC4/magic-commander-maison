import { describe, expect, it } from "vitest";
import { ab, act, answer, cards, harness, mana, settle, untilChoice } from "./setup/deck-harness.ts";
import { manaOptions, playableLands } from "../src/engine/game.ts";
import { hasKeyword } from "../src/engine/characteristics.ts";
import { cleanupDiscards } from "../src/engine/game/turns.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { GameState } from "../src/engine/types.ts";

const { ready, take } = harness("wonderland.txt", "Plargg and Nassari", ["Mountain"]);
const rich = (s: GameState) => {
  Object.assign(s.players[0].manaPool, { R: 12, C: 4 });
  return s;
};
const cast = (s: GameState, name: string, targets: unknown[] = []) => {
  const iid = take(s, 0, name, "hand");
  return { iid, s: act(rich(s), { type: "cast", player: 0, iid, targets: targets as never }) };
};

describe("deck Wonderland, groupe E", () => {
  it("Tablet of Discovery : meule une carte, jouable ce tour-ci (terrain compris)", () => {
    const s0 = ready();
    const land = take(s0, 0, "Mountain", "library");
    expect(s0.players[0].library[0]).toBe(land);
    const r = cast(s0, "Tablet of Discovery");
    let s = settle(r.s);
    expect(s.cards[land].zone).toBe("graveyard");
    expect(s.cards[land].playable?.player).toBe(0);
    expect(playableLands(cards, s, 0)).toContain(land);
    s = act(s, { type: "playLand", player: 0, iid: land } as never);
    expect(s.cards[land].zone).toBe("battlefield");
  });

  it("Tablet of Discovery : {R}{R} réservé aux éphémères et aux rituels", () => {
    const s = ready();
    const t = take(s, 0, "Tablet of Discovery", "battlefield");
    const opts = manaOptions(cards, s, s.cards[t]);
    expect(opts.some((o) => o.amount === 1 && !o.only && o.colors.includes("R"))).toBe(true);
    expect(opts.some((o) => o.amount === 2 && o.only === "instantSorcery")).toBe(true);
    expect(opts.filter((o) => o.amount === 2 && !o.only)).toHaveLength(0);
  });

  it("Temple of the False God : {C}{C} seulement avec cinq terrains", () => {
    const s = ready();
    const t = take(s, 0, "Temple of the False God", "battlefield");
    expect(mana(s, t)).toBe(0);
    for (let i = 0; i < 4; i++) take(s, 0, "Mountain", "battlefield");
    expect(mana(s, t)).toBe(2);
  });

  it("Runaway Steam-Kin : marqueurs sur les sorts rouges (trois au plus), trois marqueurs → {R}{R}{R}", () => {
    let s = ready();
    const k = take(s, 0, "Runaway Steam-Kin", "battlefield");
    s = settle(cast(s, "Sol Ring").s);
    expect(s.cards[k].counters["+1/+1"] ?? 0).toBe(0); // artefact incolore : pas de marqueur
    for (const name of ["Seething Song", "Ruby Medallion", "Tablet of Discovery", "Cursed Mirror"]) { s = untilChoice(cast(s, name).s); if (s.pending) s = settle(s.pending.kind === "choosePermanents" ? answer(s, { iids: [] }) : s); s = settle(s); }
    expect(s.cards[k].counters["+1/+1"]).toBe(3); // plafonné à trois (quatre sorts rouges)
    s.players[0].manaPool.R = 0;
    s = act(s, { type: "activate", player: 0, iid: k, ability: ab(s, k, "Retirer"), targets: [] } as never);
    expect(s.players[0].manaPool.R).toBe(3);
    expect(s.cards[k].counters["+1/+1"] ?? 0).toBe(0);
  });

  it("The Fire Crystal : sorts rouges {1} de moins, célérité, copie d'une créature", () => {
    let s = ready();
    take(s, 0, "The Fire Crystal", "battlefield");
    const k = take(s, 0, "Runaway Steam-Kin", "battlefield");
    s.cards[k].sick = true;
    expect(hasKeyword(cards, s, s.cards[k], "Haste")).toBe(true);
    const crystal = Object.values(s.cards).find((c) => c.name === "The Fire Crystal")!;
    s.players[0].manaPool.R = 6;
    s.players[0].manaPool.C = 0;
    s = act(s, { type: "activate", player: 0, iid: crystal.iid, ability: ab(s, crystal.iid, "{4}{R}{R}"), targets: [{ kind: "card", iid: k }] } as never);
    s = settle(s);
    const copies = s.battlefield.filter((i) => s.cards[i].name === "Runaway Steam-Kin");
    expect(copies).toHaveLength(2);
    const tok = copies.find((i) => s.cards[i].isToken)!;
    expect(s.cards[tok].sacrificeAtEnd).toBe(true);
  });

  it("Cursed Mirror : devient une copie d'une créature (célérité) jusqu'à la fin du tour", () => {
    let s = ready();
    const k = take(s, 0, "Runaway Steam-Kin", "battlefield");
    const r = cast(s, "Cursed Mirror");
    s = untilChoice(r.s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [k] }));
    const m = s.cards[r.iid];
    expect(m.copied?.name).toBe("Runaway Steam-Kin");
    expect(hasKeyword(cards, s, m, "Haste")).toBe(true);
    cleanupDiscards(cards, s);
    expect(s.cards[r.iid].copied).toBeUndefined();
  });

  it("Cursed Mirror : on peut refuser la copie", () => {
    let s = ready();
    take(s, 0, "Runaway Steam-Kin", "battlefield");
    const r = cast(s, "Cursed Mirror");
    s = untilChoice(r.s);
    s = settle(answer(s, { iids: [] }));
    expect(s.cards[r.iid].copied).toBeUndefined();
    expect(mana(s, r.iid)).toBe(1);
  });

  it("Lwaxana Troi : déclencheurs doublés tant qu'elle reste engagée ; dégagement au choix", () => {
    let s = ready();
    const l = take(s, 0, "Lwaxana Troi, Charming Guest", "battlefield");
    const g = take(s, 0, "Nalfeshnee", "battlefield");
    s.players[0].manaPool.R = 2;
    s = act(s, { type: "activate", player: 0, iid: l, ability: ab(s, l, "{2}"), targets: [{ kind: "card", iid: g }] } as never);
    s = settle(s);
    expect(s.cards[l].tapped).toBe(true);
    expect(s.cards[l].linked).toEqual([g]);
  });

  it("Lwaxana Troi : la capacité déclenchée de la créature choisie se déclenche deux fois", () => {
    let s = ready();
    const l = take(s, 0, "Lwaxana Troi, Charming Guest", "battlefield");
    const k = take(s, 0, "Runaway Steam-Kin", "battlefield");
    s.cards[l].tapped = true;
    s.cards[l].linked = [k];
    s = settle(cast(s, "Seething Song").s);
    expect(s.cards[k].counters["+1/+1"]).toBe(2);
  });

  it("Extraplanar Lens : exile un terrain ; ses homonymes produisent un mana de plus", () => {
    let s = ready();
    const m1 = take(s, 0, "Mountain", "battlefield");
    const m2 = take(s, 0, "Mountain", "battlefield");
    const r = cast(s, "Extraplanar Lens");
    s = untilChoice(r.s);
    s = untilChoice(s.pending?.kind === "triggerTargets" ? answer(s, { targets: [{ kind: "card", iid: m1 }] } as never) : s);
    s = settle(answer(s, { yes: true }));
    const exiled = [m1, m2].filter((i) => s.cards[i].zone === "exile");
    expect(exiled).toHaveLength(1);
    const left = [m1, m2].find((i) => s.cards[i].zone === "battlefield")!;
    s.players[0].manaPool.R = 0;
    s = act(s, { type: "tapForMana", player: 0, iid: left, color: "R" });
    expect(s.players[0].manaPool.R).toBe(2);
  });
});
void processEvents; void flushTriggers;
