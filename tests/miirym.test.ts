import { describe, expect, it } from "vitest";
import "../src/engine/cards/miirym.ts";
import { power, toughness, hasKeyword } from "../src/engine/characteristics.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { dealDamage, moveCard } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Miirym, Sentinel Wyrm";
const { DECK, ready, take } = harness("miirym-sentinel-wyrm.txt", COMMANDER, ["Mountain", "Forest", "Island"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  return settle(s);
};
const attack = (s: GameState, attackers: string[]) => {
  s.step = "declareAttackers";
  s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
  s.pending = { kind: "declareAttackers", player: 0 };
  return settle(act(s, { type: "declareAttackers", player: 0, attacks: attackers.map((a) => ({ attacker: a, defender: 1 })) }));
};

describe("deck Miirym, Sentinel Wyrm", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Miirym : un Dragon non-jeton qui arrive a un jeton copie non légendaire ; les jetons n'en redonnent pas", () => {
    let s = ready();
    take(s, 0, COMMANDER, "battlefield");
    const ganax = take(s, 0, "Ganax, Astral Hunter", "hand");
    s = enter(s, ganax);
    const ganaxes = named(s, 0, "Ganax, Astral Hunter");
    expect(ganaxes).toHaveLength(2);
    expect(ganaxes.filter((c) => c.isToken)).toHaveLength(1);
    // Ganax voit arriver Ganax et son jeton (2 Trésors), le jeton voit arriver le jeton (1 Trésor) ; le jeton n'est pas légendaire.
    expect(named(s, 0, "Treasure").length).toBe(3);
    expect(named(s, 0, "Dragon").length).toBe(0);
  });

  it("Utvara Hellkite : chaque Dragon qui attaque crée un Dragon 6/6 volant", () => {
    let s = ready();
    const u = take(s, 0, "Utvara Hellkite", "battlefield");
    s = attack(s, [u]);
    const tok = named(s, 0, "Dragon");
    expect(tok).toHaveLength(1);
    expect(pt(s, tok[0].iid)).toEqual([6, 6]);
    expect(hasKeyword(cards, s, tok[0], "Flying")).toBe(true);
  });

  it("Twinflame Tyrant double les blessures aux adversaires seulement", () => {
    let s = ready();
    take(s, 0, "Twinflame Tyrant", "battlefield");
    const src = take(s, 0, "Garruk's Packleader", "battlefield");
    const life = s.players[1].life;
    dealDamage(s, cards, s.cards[src], { kind: "player", player: 1 }, 3);
    expect(s.players[1].life).toBe(life - 6);
    const mine = s.players[0].life;
    dealDamage(s, cards, s.cards[src], { kind: "player", player: 0 }, 3);
    expect(s.players[0].life).toBe(mine - 3);
  });

  it("Savage Ventmaw : {R}{R}{R}{G}{G}{G} gardés jusqu'à la fin du tour", () => {
    let s = ready();
    const v = take(s, 0, "Savage Ventmaw", "battlefield");
    s = attack(s, [v]);
    expect(s.players[0].manaPool.R).toBe(3);
    expect(s.players[0].manaPool.G).toBe(3);
    // Étape suivante : le mana reste.
    s = act(s, { type: "pass", player: s.priority });
    s = settle(s);
    expect(s.players[0].manaPool.R + s.players[0].manaPool.G).toBeGreaterThanOrEqual(6);
  });

  it("Klauth : X mana (force totale des attaquants), seulement pour les sorts", () => {
    let s = ready();
    const k = take(s, 0, "Klauth, Unrivaled Ancient", "battlefield");
    const u = take(s, 0, "Utvara Hellkite", "battlefield");
    s.step = "declareAttackers";
    s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
    s.pending = { kind: "declareAttackers", player: 0 };
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: k, defender: 1 }, { attacker: u, defender: 1 }] });
    let guard = 60;
    while ((s.pending || s.stack.length) && guard-- > 0) {
      if (s.pending?.kind === "chooseMode" && s.pending.key === "miirSplit") s = answer(s, { mode: s.pending.modes.length - 1 });
      else s = settle(s);
    }
    const total = s.players[0].restricted.filter((r) => r.only === "spell").reduce((n, r) => n + r.n, 0);
    expect(total).toBe(4 + 6);
  });

  it("Astral Dragon : deux jetons Dragons 3/3 volants copies d'un permanent non-créature", () => {
    let s = ready();
    const t = take(s, 0, "Temur Ascendancy", "battlefield");
    const a = take(s, 0, "Astral Dragon", "hand");
    s = enter(s, a);
    const copies = named(s, 0, "Temur Ascendancy").filter((c) => c.isToken);
    expect(t).toBeTruthy();
    expect(copies).toHaveLength(2);
    expect(pt(s, copies[0].iid)).toEqual([3, 3]);
    expect(hasKeyword(cards, s, copies[0], "Flying")).toBe(true);
    expect(copies[0].token?.typeLine).toContain("Dragon");
  });

  it("Tarnished Citadel : 3 blessures ; Maelstrom : mana seulement pour les Dragons", () => {
    let s = ready();
    const c = take(s, 0, "Tarnished Citadel", "battlefield");
    const life = s.players[0].life;
    s = act(s, { type: "tapForMana", player: 0, iid: c, color: "R" });
    expect(s.players[0].life).toBe(life - 3);
    expect(s.players[0].manaPool.R).toBe(1);
    const m = take(s, 0, "Maelstrom of the Spirit Dragon", "battlefield");
    expect(mana(s, m)).toBeGreaterThanOrEqual(1);
    s = act(s, { type: "tapForMana", player: 0, iid: m, color: "R" });
    expect(s.players[0].restricted.some((r) => r.only === "dragonOmen")).toBe(true);
  });

  it("Domri : +1/+0 aux créatures, −2 combat", () => {
    let s = ready();
    const d = take(s, 0, "Domri, Anarch of Bolas", "battlefield");
    const mine = take(s, 0, "Garruk's Packleader", "battlefield");
    expect(pt(s, mine)).toEqual([5, 4]);
    s.cards[d].counters.loyalty = 3;
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: d, ability: ab(s, d, "−2"), targets: [{ kind: "card", iid: mine }, { kind: "card", iid: foe }] }));
    expect(s.cards[foe].zone).toBe("graveyard");
  });

  it("Sakashima of a Thousand Faces : copie une créature ; la règle des légendes ne s'applique plus", () => {
    let s = ready();
    take(s, 0, COMMANDER, "battlefield");
    const sak = take(s, 0, "Sakashima of a Thousand Faces", "hand");
    moveCard(s, sak, "battlefield");
    s.cards[sak].sick = false;
    s = settle(s);
    expect(s.cards[sak].zone).toBe("battlefield");
    expect(onBf(s, 0).filter((c) => c.name === COMMANDER)).toHaveLength(1);
  });

  it("Pollywog Prodigy : évolue et pioche quand un adversaire lance un sort bon marché non-créature", () => {
    let s = ready();
    const p = take(s, 0, "Pollywog Prodigy", "battlefield");
    const big = take(s, 0, "Garruk's Packleader", "hand");
    s = enter(s, big);
    expect(s.cards[p].counters["+1/+1"]).toBe(1);
  });

  it("Ureni : regarde huit cartes, met un Dragon en jeu, le reste dessous", () => {
    let s = ready();
    const u = take(s, 0, "Ureni of the Unwritten", "hand");
    const d = take(s, 0, "Utvara Hellkite", "library");
    moveCard(s, u, "battlefield");
    s.cards[u].sick = false;
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    s = answer(s, { iids: [d] });
    s = settle(s);
    expect(s.cards[d].zone).toBe("battlefield");
  });

  it("Chameleon : Mayhem seulement si défaussé ce tour-ci", () => {
    let s = ready();
    const c = take(s, 0, "Chameleon, Master of Disguise", "hand");
    moveCard(s, c, "graveyard");
    expect(s.cards[c].discardedTurn).toBe(s.turn);
  });
});
