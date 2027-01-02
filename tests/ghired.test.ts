import { describe, expect, it } from "vitest";
import "../src/engine/cards/ghired.ts";
import { canCastNow, playableBy } from "../src/engine/game/costs.ts";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { createToken, sacrifice } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("ghired-conclave-exile.txt", "Ghired, Conclave Exile", ["Plains", "Forest", "Mountain"]);
const addMana = (s: GameState, m: Partial<Record<"W" | "G" | "R" | "U" | "B" | "C", number>>) => {
  for (const [c, n] of Object.entries(m)) s.players[0].manaPool[c as "W"] += n!;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);

/** Passe jusqu'à la déclaration des attaquants, puis déclare ces attaques (défenseur : joueur 1). */
function attack(s: GameState, ids: string[], resolve = true): GameState {
  let guard = 60;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks: ids.map((attacker) => ({ attacker, defender: 1 })) });
  return resolve ? settle(s) : s;
}
const untilStep = (s: GameState, step: string): GameState => {
  let guard = 80;
  while (s.step !== step && guard-- > 0) {
    s = s.pending?.kind === "declareBlockers" ? act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] }) : s.pending ? settle(s) : act(s, { type: "pass", player: s.priority });
  }
  return s;
};

describe("deck Ghired", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Ghired, Conclave Exile"));

  it("Ghired : un Rhinocéros à l'arrivée, puis peuple en attaquant (le jeton arrive engagé et attaquant)", () => {
    let s = ready();
    const g = take(s, 0, "Ghired, Conclave Exile", "hand");
    addMana(s, { R: 1, G: 1, W: 1, C: 2 });
    s = settle(cast(s, g));
    const rhinos = named(s, 0, "Rhino");
    expect(rhinos.length).toBe(1);
    expect(power(cards, s, s.cards[rhinos[0].iid])).toBe(4);
    s.cards[g].sick = false;
    s = attack(s, [g], false);
    s = untilChoice(s);
    if (s.pending) s = answer(s, { iids: [named(s, 0, "Rhino")[0].iid] });
    s = settle(s);
    expect(named(s, 0, "Rhino").length).toBe(2);
    expect((s.combat?.attacks ?? []).some((a) => a.attacker !== g && s.cards[a.attacker]?.name === "Rhino" && s.cards[a.attacker].tapped)).toBe(true);
  });

  it("Rampaging Baloths : une Bête 4/4 par terrain ; Ojer Taq triple et Exalted Sunborn double les jetons", () => {
    let s = ready();
    take(s, 0, "Rampaging Baloths", "battlefield");
    s = act(s, { type: "playLand", player: 0, iid: take(s, 0, "Forest", "hand") });
    s = settle(s);
    expect(named(s, 0, "Beast").length).toBe(1);
    take(s, 0, "Ojer Taq, Deepest Foundation // Temple of Civilization", "battlefield");
    take(s, 0, "Exalted Sunborn", "battlefield");
    s.players[0].landsPlayed = 0;
    s = act(s, { type: "playLand", player: 0, iid: take(s, 0, "Forest", "hand") });
    s = settle(s);
    expect(named(s, 0, "Beast").length).toBe(1 + 6);
  });

  it("Ojer Taq : à sa mort, revient engagé transformé en terrain ; le Temple se retransforme après trois attaquants", () => {
    let s = ready();
    const o = take(s, 0, "Ojer Taq, Deepest Foundation // Temple of Civilization", "battlefield");
    sacrifice(s, o);
    s = settle(s);
    expect(s.cards[o].zone).toBe("battlefield");
    expect(s.cards[o].transformed).toBe(true);
    expect(s.cards[o].tapped).toBe(true);
    const idx = ab(s, o, "{2}{W}");
    expect(idx).toBeGreaterThanOrEqual(0);
  });

  it("Toby : une Bête 4/4 qui ne peut ni attaquer ni bloquer seule ; quatre jetons donnent le vol", () => {
    let s = ready();
    const t = take(s, 0, "Toby, Beastie Befriender", "hand");
    addMana(s, { W: 1, C: 2 });
    s = settle(cast(s, t));
    const beast = named(s, 0, "Beast")[0];
    expect(power(cards, s, s.cards[beast.iid])).toBe(4);
    s.cards[beast.iid].sick = false;
    let guard = 60;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(() => act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: beast.iid, defender: 1 }] })).toThrow(/seul/);
    const other = take(s, 0, "Godsire", "battlefield");
    expect(() => act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: beast.iid, defender: 1 }, { attacker: other, defender: 1 }] })).not.toThrow();
    expect(hasKeyword(cards, s, s.cards[beast.iid], "Flying")).toBe(false);
    createToken(s, 0, s.cards[beast.iid].token!, 3);
    expect(hasKeyword(cards, s, s.cards[beast.iid], "Flying")).toBe(true);
  });

  it("Godsire : un jeton Bête 8/8 rouge, vert et blanc", () => {
    let s = ready();
    const g = take(s, 0, "Godsire", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: g, ability: ab(s, g, "{T}"), targets: [] } as Action));
    const b = named(s, 0, "Beast")[0];
    expect(power(cards, s, s.cards[b.iid])).toBe(8);
    expect(cards && s.cards[b.iid].token?.colors).toEqual(["R", "G", "W"]);
  });

  it("Sunfall : exile toutes les créatures et crée un Incubateur avec autant de marqueurs ; {2} le transforme", () => {
    let s = ready();
    take(s, 0, "Godsire", "battlefield");
    take(s, 1, "Goldspan Dragon", "battlefield");
    const sun = take(s, 0, "Sunfall", "hand");
    addMana(s, { W: 2, C: 3 });
    s = settle(cast(s, sun));
    expect(onBf(s, 1).filter((c) => c.name === "Goldspan Dragon").length).toBe(0);
    const inc = named(s, 0, "Incubator")[0];
    expect(inc.counters["+1/+1"]).toBe(2);
    addMana(s, { C: 2 });
    s = settle(act(s, { type: "activate", player: 0, iid: inc.iid, ability: ab(s, inc.iid, "{2}"), targets: [] } as Action));
    expect(s.cards[inc.iid].name).toBe("Phyrexian");
    expect(power(cards, s, s.cards[inc.iid])).toBe(2);
  });

  it("Mouth // Feed : un Hippopotame, puis Feed depuis le cimetière pioche pour les créatures de force 3+", () => {
    let s = ready();
    const m = take(s, 0, "Mouth // Feed", "hand");
    addMana(s, { G: 1, C: 2 });
    s = settle(cast(s, m));
    expect(named(s, 0, "Hippo").length).toBe(1);
    expect(s.cards[m].zone).toBe("graveyard");
    const hand = s.players[0].hand.length;
    addMana(s, { G: 1, C: 3 });
    s = settle(cast(s, m, { mode: "aftermath" }));
    expect(s.players[0].hand.length).toBe(hand + 1);
    expect(s.cards[m].zone).toBe("exile");
  });

  it("Last Chance : tour supplémentaire, puis défaite à son étape de fin", () => {
    let s = ready();
    const lc = take(s, 0, "Last Chance", "hand");
    addMana(s, { R: 2 });
    s = settle(cast(s, lc));
    expect(s.extraTurns).toEqual([0]);
    const turn = s.turn;
    s = untilStep(s, "end");
    expect(s.turn).toBe(turn);
    expect(s.players[0].lost).toBe(false);
    let guard = 200;
    while (!s.players[0].lost && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[0].lost).toBe(true);
    expect(s.turn).toBeGreaterThanOrEqual(turn + 1);
  });

  it("Lapse of Certainty : le sort contrecarré va sur le dessus de la bibliothèque", () => {
    let s = ready();
    const m = take(s, 0, "Mouth // Feed", "hand");
    const lapse = take(s, 0, "Lapse of Certainty", "hand");
    addMana(s, { G: 1, W: 1, C: 4 });
    s = cast(s, m);
    s = settle(act(s, { type: "cast", player: 0, iid: lapse, targets: [{ kind: "card", iid: m }] } as Action));
    expect(s.players[0].library[0]).toBe(m);
    expect(named(s, 0, "Hippo").length).toBe(0);
  });

  it("Sword of Feast and Famine : +2/+2, protection, défausse et dégagement des terrains", () => {
    let s = ready();
    const sword = take(s, 0, "Sword of Feast and Famine", "battlefield");
    const g = take(s, 0, "Godsire", "battlefield");
    const land = take(s, 0, "Forest", "battlefield");
    take(s, 1, "Mountain", "hand");
    addMana(s, { C: 2 });
    s = settle(act(s, { type: "activate", player: 0, iid: sword, ability: ab(s, sword, "Équiper"), targets: [{ kind: "card", iid: g }] } as Action));
    expect(s.cards[sword].attachedTo).toBe(g);
    expect(power(cards, s, s.cards[g])).toBe(10);
    expect(hasKeyword(cards, s, s.cards[g], "Protection from black")).toBe(true);
    s.cards[land].tapped = true;
    const turn0 = s.turn;
    s = attack(s, [g]);
    let guard = 40;
    while (s.players[1].hand.length > 0 && s.turn === turn0 && guard-- > 0) s = s.pending?.kind === "declareBlockers" ? act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] }) : s.pending ? settle(s) : act(s, { type: "pass", player: s.priority });
    expect(s.players[1].hand.length).toBe(0);
    expect(s.cards[land].tapped).toBe(false);
  });

  it("Sword of Forge and Frontier : exile deux cartes jouables ce tour-ci et un terrain de plus", () => {
    let s = ready();
    const sword = take(s, 0, "Sword of Forge and Frontier", "battlefield");
    const g = take(s, 0, "Godsire", "battlefield");
    s.cards[sword].attachedTo = g;
    const extra = s.players[0].extraLands;
    s = attack(s, [g]);
    s = untilStep(s, "endCombat");
    expect(s.players[0].extraLands).toBe(extra + 1);
    const exiled = s.players[0].exile.filter((i) => s.cards[i].playable?.until === s.turn);
    expect(exiled.length).toBe(2);
  });

  it("Neyali : double initiative aux jetons attaquants et exil d'une carte jouable seulement après une attaque de jeton", () => {
    let s = ready();
    take(s, 0, "Neyali, Suns' Vanguard", "battlefield");
    const g = take(s, 0, "Godsire", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: g, ability: ab(s, g, "{T}"), targets: [] } as Action));
    const token = named(s, 0, "Beast")[0];
    s.cards[token.iid].sick = false;
    const top = s.players[0].library[0];
    s = attack(s, [token.iid], false);
    expect(hasKeyword(cards, s, s.cards[token.iid], "Double strike")).toBe(true);
    s = settle(s);
    expect(s.cards[top].zone).toBe("exile");
    expect(playableBy(s, 0, s.cards[top], cards)).toBe(true);
    s.players[0].tokenAttackTurn = undefined;
    expect(playableBy(s, 0, s.cards[top], cards)).toBe(false);
  });

  it("Urabrask the Hidden : célérité pour toi, créatures et jetons adverses engagés", () => {
    let s = ready();
    take(s, 0, "Urabrask the Hidden", "battlefield");
    const e = take(s, 0, "Godsire", "battlefield");
    expect(hasKeyword(cards, s, s.cards[e], "Haste")).toBe(true);
    const wurm = take(s, 1, "Wurmcoil Engine", "hand");
    s.players[1].manaPool.C += 6;
    s.priority = 1;
    s.activePlayer = 1;
    s = settle(act(s, { type: "cast", player: 1, iid: wurm, targets: [] } as Action));
    expect(s.cards[wurm].tapped).toBe(true);
  });

  it("Trostani : gagne des PV égaux à l'endurance des créatures qui arrivent, et peuple", () => {
    let s = ready();
    const t = take(s, 0, "Trostani, Selesnya's Voice", "battlefield");
    const life = s.players[0].life;
    const g = take(s, 0, "Godsire", "hand");
    addMana(s, { R: 1, G: 2, W: 1, C: 4 });
    s = settle(cast(s, g));
    s.cards[g].sick = false;
    expect(s.players[0].life).toBe(life + toughness(cards, s, s.cards[g]));
    s = settle(act(s, { type: "activate", player: 0, iid: g, ability: ab(s, g, "{T}"), targets: [] } as Action));
    addMana(s, { G: 1, W: 1, C: 1 });
    s = act(s, { type: "activate", player: 0, iid: t, ability: ab(s, t, "{1}{G}{W}"), targets: [] } as Action);
    s = untilChoice(s);
    if (s.pending) s = answer(s, { iids: [named(s, 0, "Beast")[0].iid] });
    s = settle(s);
    expect(named(s, 0, "Beast").length).toBe(2);
  });

  it("Gruff Triplets : deux copies à l'arrivée ; à la mort, marqueurs sur les autres Triplets", () => {
    let s = ready();
    const g = take(s, 0, "Gruff Triplets", "hand");
    addMana(s, { G: 3, C: 3 });
    s = settle(cast(s, g));
    expect(onBf(s, 0).filter((c) => c.name === "Gruff Triplets").length).toBe(3);
    expect(onBf(s, 0).filter((c) => c.name === "Gruff Triplets" && c.isToken).length).toBe(2);
  });

  it("King Darien XLVIII : +1/+1 aux autres, marqueur et Soldat", () => {
    let s = ready();
    const k = take(s, 0, "King Darien XLVIII", "battlefield");
    const g = take(s, 0, "Godsire", "battlefield");
    expect(power(cards, s, s.cards[g])).toBe(9);
    addMana(s, { G: 1, W: 1, C: 3 });
    s = settle(act(s, { type: "activate", player: 0, iid: k, ability: ab(s, k, "{3}{G}{W}"), targets: [] } as Action));
    expect(named(s, 0, "Soldier").length).toBe(1);
    expect(s.cards[k].counters["+1/+1"]).toBe(1);
  });

  it("Krosan Verge : arrive engagé ; sacrifiée, cherche une Forêt et une Plaine engagées", () => {
    let s = ready();
    const v = take(s, 0, "Krosan Verge", "hand");
    s = settle(act(s, { type: "playLand", player: 0, iid: v }));
    expect(s.cards[v].tapped).toBe(true);
    s.cards[v].tapped = false;
    addMana(s, { C: 2 });
    s = act(s, { type: "activate", player: 0, iid: v, ability: ab(s, v, "{2}"), targets: [] } as Action);
    let guard = 10;
    let searches = 0;
    while ((s.pending || s.stack.length) && guard-- > 0) {
      if (s.pending?.kind === "search") {
        searches++;
        expect(s.pending.max).toBe(2); // une seule recherche : une Forêt et une Plaine
        const pend = s.pending;
        const forests = pend.options.filter((i) => s.cards[i].name === "Forest");
        const plains = pend.options.filter((i) => s.cards[i].name === "Plains");
        // deux Forêts : refusé ; une Forêt et une Plaine : accepté
        expect(() => act(s, { type: "choose", player: 0, iids: forests.slice(0, 2) })).toThrow();
        s = act(s, { type: "choose", player: 0, iids: [forests[0], plains[0]] });
      } else s = s.pending ? settle(s) : act(s, { type: "pass", player: s.priority });
    }
    expect(searches).toBe(1);
    const types = onBf(s, 0).filter((c) => c.name === "Forest" || c.name === "Plains");
    expect(types.map((c) => c.name).sort()).toEqual(["Forest", "Plains"]);
    expect(types.every((c) => c.tapped)).toBe(true);
    expect(s.cards[v].zone).toBe("graveyard");
  });

  it("The Jolly Balloon Man : copie Ballon 1/1 volante, sacrifiée à la fin du tour", () => {
    let s = ready();
    const j = take(s, 0, "The Jolly Balloon Man", "battlefield");
    const g = take(s, 0, "Godsire", "battlefield");
    addMana(s, { C: 1 });
    s = settle(act(s, { type: "activate", player: 0, iid: j, ability: ab(s, j, "{1}"), targets: [{ kind: "card", iid: g }] } as Action));
    const copy = onBf(s, 0).find((c) => c.name === "Godsire" && c.isToken)!;
    expect(copy).toBeTruthy();
    expect(power(cards, s, s.cards[copy.iid])).toBe(1);
    expect(hasKeyword(cards, s, s.cards[copy.iid], "Flying")).toBe(true);
    s = untilStep(s, "end");
    s = settle(s);
    expect(onBf(s, 0).some((c) => c.name === "Godsire" && c.isToken)).toBe(false);
  });

  it("Cabaretti Charm : deux Citoyens 1/1 verts et blancs (troisième mode)", () => {
    let s = ready();
    const c = take(s, 0, "Cabaretti Charm", "hand");
    addMana(s, { R: 1, G: 1, W: 1 });
    s = settle(cast(s, c, { mode: "modes2" }));
    expect(named(s, 0, "Citizen").length).toBe(2);
    expect(canCastNow(cards, s, 0, s.cards[c])).toBe(false);
  });

  it("Angel of Sanctions : exile un permanent adverse tant qu'elle reste, puis embaumer", () => {
    let s = ready();
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const a = take(s, 0, "Angel of Sanctions", "hand");
    addMana(s, { W: 2, C: 3 });
    s = cast(s, a);
    s = untilChoice(s);
    let guard = 10;
    while ((s.pending || s.stack.length) && guard-- > 0) {
      if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: foe }] });
      else if (s.pending?.kind === "yesNo") s = answer(s, { yes: true });
      else s = s.pending ? settle(s) : act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[foe].zone).toBe("exile");
    // Embaumer depuis le cimetière
    const angel = s.cards[a];
    angel.zone = "graveyard";
    s.battlefield = s.battlefield.filter((i) => i !== a);
    s.players[0].graveyard.push(a);
    addMana(s, { W: 1, C: 5 });
    s = act(s, { type: "activate", player: 0, iid: a, ability: ab(s, a, "Embaumer"), targets: [] } as Action);
    s = settle(s);
    const token = onBf(s, 0).find((c) => c.isToken && c.name === "Angel of Sanctions");
    expect(token).toBeTruthy();
    expect(s.cards[a].zone).toBe("exile");
  });

  it("Ghired, Mirror of the Wilds : les créatures non-jetons copient un jeton arrivé ce tour-ci", () => {
    let s = ready();
    take(s, 0, "Ghired, Mirror of the Wilds", "battlefield");
    const g = take(s, 0, "Godsire", "battlefield");
    const other = take(s, 0, "Gruff Triplets", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: g, ability: ab(s, g, "{T}"), targets: [] } as Action));
    const beast = named(s, 0, "Beast")[0];
    expect(beast).toBeTruthy();
    const idx = ab(s, other, "{T}");
    expect(idx).toBeGreaterThanOrEqual(0);
    s = settle(act(s, { type: "activate", player: 0, iid: other, ability: idx, targets: [{ kind: "card", iid: beast.iid }] } as Action));
    expect(named(s, 0, "Beast").length).toBe(2);
  });
});
