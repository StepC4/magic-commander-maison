import { describe, expect, it } from "vitest";
import { ab, act, answer, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("meren.txt", "Meren of Clan Nel Toth", ["Swamp", "Forest"]);

function setup(n = 4) {
  const s = ready();
  for (let k = 0; k < n; k++) {
    take(s, 0, "Swamp", "battlefield");
    take(s, 0, "Forest", "battlefield");
  }
  return s;
}
const cast = (s: ReturnType<typeof ready>, iid: string, extra: Record<string, unknown> = {}) => {
  s.players[0].manaPool = { W: 0, U: 0, B: 10, R: 0, G: 10, C: 0 };
  return act(s, { type: "cast", player: 0, iid, ...extra } as never);
};

describe("deck Meren", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Meren of Clan Nel Toth"));

  it("Kokusho meurt : drain de 5, Meren gagne de l'expérience", () => {
    let s = setup();
    take(s, 0, "Meren of Clan Nel Toth", "battlefield");
    const k = take(s, 0, "Kokusho, the Evening Star", "battlefield");
    s.cards[k].damage = 9;
    s = settle(s);
    expect(s.players[1].life).toBe(35);
    expect(s.players[0].life).toBe(50);
    expect(s.players[0].experience).toBe(1);
  });

  it("Buried Alive met des créatures au cimetière", () => {
    let s = setup();
    const b = take(s, 0, "Buried Alive", "hand");
    s = untilChoice(cast(s, b));
    const options = (s.pending as { options: string[] }).options;
    s = answer(s, { iids: options.slice(0, 3) });
    expect(s.players[0].graveyard.length).toBe(4);
  });

  it("Protean Hulk : créatures de valeur totale 6 au plus", () => {
    let s = setup();
    const h = take(s, 0, "Protean Hulk", "battlefield");
    s.cards[h].damage = 9;
    s = untilChoice(settle0(s));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(s);
    expect(s.cards[h].zone).toBe("graveyard");
  });

  it("Razaketh : payer 2 PV et sacrifier pour chercher une carte", () => {
    let s = setup();
    const r = take(s, 0, "Razaketh, the Foulblooded", "battlefield");
    const frog = take(s, 0, "Spore Frog", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: r, ability: ab(s, r, "Payer 2 PV"), costChoices: [frog] });
    s = untilChoice(s);
    s = answer(s, { iids: [(s.pending as { options: string[] }).options[0]] });
    expect(s.players[0].life).toBe(38);
    expect(s.cards[frog].zone).toBe("graveyard");
    expect(s.players[0].hand.length).toBe(1);
  });

  it("Valgavoth : la carte d'un adversaire est exilée au lieu d'aller au cimetière", () => {
    let s = setup();
    take(s, 0, "Valgavoth, Terror Eater", "battlefield");
    const d = take(s, 1, "Goldspan Dragon", "battlefield");
    s.cards[d].damage = 9;
    s = settle(s);
    expect(s.cards[d].zone).toBe("exile");
    expect(s.cards[d].playable?.player).toBe(0);
  });

  it("Exhume : chacun reprend une créature", () => {
    let s = setup();
    const a = take(s, 0, "Kokusho, the Evening Star", "graveyard");
    const b = take(s, 1, "Goldspan Dragon", "graveyard");
    const e = take(s, 0, "Exhume", "hand");
    s = settle(cast(s, e));
    expect(s.cards[a].zone).toBe("battlefield");
    expect(s.cards[b].zone).toBe("battlefield");
  });

  it("Jarad revient en sacrifiant un Marais et une Forêt", () => {
    let s = setup();
    const j = take(s, 0, "Jarad, Golgari Lich Lord", "graveyard");
    const sw = named(s, 0, "Swamp")[0].iid;
    const fo = named(s, 0, "Forest")[0].iid;
    expect(() => act(s, { type: "activate", player: 0, iid: j, ability: ab(s, j, "Sacrifier un Marais"), costChoices: [sw, named(s, 0, "Swamp")[1].iid] })).toThrow();
    s = settle(act(s, { type: "activate", player: 0, iid: j, ability: ab(s, j, "Sacrifier un Marais"), costChoices: [sw, fo] }));
    expect(s.cards[j].zone).toBe("hand");
  });
  it("Ripples of Undeath : paie {1} et 3 PV en engageant un terrain, puis reprend une carte", () => {
    let s = setup(1);
    take(s, 0, "Ripples of Undeath", "battlefield");
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    s.events.push({ kind: "mainPhase", player: 0 } as never);
    s = untilChoice(settle0(s));
    expect(s.pending?.kind).toBe("yesNo");
    s = answer(s, { yes: true });
    expect(s.players[0].life).toBe(37);
    expect((s.pending as { options: string[] }).options.length).toBeGreaterThan(0);
    const pick = (s.pending as { options: string[] }).options[0];
    s = answer(s, { iids: [pick] });
    expect(s.cards[pick].zone).toBe("hand");
  });
});

/** Traite la mort sans résoudre la pile. */
import { checkStateBased } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { cards } from "./setup/deck-harness.ts";
function settle0(s: ReturnType<typeof ready>) {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
}
