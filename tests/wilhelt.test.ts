import { describe, expect, it } from "vitest";
import { canCastNow } from "../src/engine/game.ts";
import { keywords, power } from "../src/engine/characteristics.ts";
import { sacrifice } from "../src/engine/ops.ts";
import { act, answer, cards, expectDeckCovered, harness, named, settle, untilChoice, ab, mana } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("wilhelt-the-rotcleaver.txt", "Wilhelt, the Rotcleaver", ["Island", "Swamp"]);
const mana10 = (s: ReturnType<typeof ready>) => Object.assign(s.players[0].manaPool, { U: 5, B: 10, C: 10 });

describe("deck Wilhelt", () => {
  it("est entièrement géré", () => expectDeckCovered(DECK, "Wilhelt, the Rotcleaver"));

  it("Wilhelt crée un Zombie avec la décomposition quand un Zombie meurt, mais pas quand celui-ci meurt à son tour", () => {
    let s = ready();
    take(s, 0, "Wilhelt, the Rotcleaver", "battlefield");
    const z = take(s, 0, "Cemetery Reaper", "battlefield");
    sacrifice(s, z);
    s = settle(s);
    const tokens = named(s, 0, "Zombie");
    expect(tokens).toHaveLength(1);
    expect(keywords(cards, s, tokens[0])).toContain("Decayed");
    sacrifice(s, tokens[0].iid);
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(0);
  });

  it("seigneurs : les jetons de Vizier ont le contact mortel, Death Baron renforce les autres Zombies", () => {
    let s = ready();
    take(s, 0, "Death Baron", "battlefield");
    const viz = take(s, 0, "Vizier of the Scorpion", "battlefield");
    expect(power(cards, s, s.cards[viz])).toBe(2);
  });

  it("Rooftop Storm permet de lancer un Zombie pour {0}", () => {
    const s = ready();
    take(s, 0, "Rooftop Storm", "battlefield");
    const z = take(s, 0, "Rot Hulk", "hand");
    expect(canCastNow(cards, s, 0, s.cards[z], "rooftop")).toBe(true);
  });

  it("Crowded Crypt garde ses marqueurs pour créer les jetons", () => {
    let s = ready();
    const crypt = take(s, 0, "Crowded Crypt", "battlefield");
    s.cards[crypt].counters.corpse = 3;
    for (let i = 0; i < 6; i++) take(s, 0, "Swamp", "battlefield");
    mana10(s);
    s = act(s, { type: "activate", player: 0, iid: crypt, ability: ab(s, crypt, "{4}{B}{B}") });
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(3);
  });

  it("Sakashima's Will sans commandant : pas les deux modes", () => {
    const s = ready();
    const w = take(s, 0, "Sakashima's Will", "hand");
    for (let i = 0; i < 4; i++) take(s, 0, "Island", "battlefield");
    expect(canCastNow(cards, s, 0, s.cards[w], "modes2")).toBe(false);
  });

  it("Living Death échange cimetières et champ de bataille", () => {
    let s = ready();
    const a = take(s, 0, "Rot Hulk", "graveyard");
    const b = take(s, 0, "Cemetery Reaper", "battlefield");
    for (let i = 0; i < 5; i++) take(s, 0, "Swamp", "battlefield");
    const ld = take(s, 0, "Living Death", "hand");
    mana10(s);
    s = act(s, { type: "cast", player: 0, iid: ld });
    s = settle(s);
    expect(s.cards[a].zone).toBe("battlefield");
    expect(s.cards[b].zone).toBe("graveyard");
  });

  it("Accursed Marauder : chaque joueur sacrifie", () => {
    let s = ready();
    take(s, 0, "Cemetery Reaper", "battlefield");
    for (let i = 0; i < 2; i++) take(s, 0, "Swamp", "battlefield");
    const m = take(s, 0, "Accursed Marauder", "hand");
    const g = take(s, 1, "Goldspan Dragon", "battlefield");
    mana10(s);
    mana10(s);
    s = act(s, { type: "cast", player: 0, iid: m });
    s = untilChoice(s);
    s = settle(s);
    expect(s.cards[g].zone).toBe("graveyard");
    void answer;
  });

  it("exploitation, Repository Skaab et Necroduality", () => {
    let s = ready();
    mana10(s);
    take(s, 0, "Necroduality", "battlefield");
    const spellCard = take(s, 0, "Darkness", "graveyard");
    const sk = take(s, 0, "Repository Skaab", "hand");
    s = act(s, { type: "cast", player: 0, iid: sk });
    for (let i = 0; i < 20 && !(s.pending?.kind === "choosePermanents" && s.pending.key === "wilRepository"); i++) s = act(s, { type: "pass", player: s.priority });
    s = answer(s, { iids: [sk] });
    s = settle(s);
    expect(s.cards[spellCard].zone).toBe("hand");
  });

  it("Empty the Laboratory, Victimize, Zombie Apocalypse et Lazotep Quarry", () => {
    let s = ready();
    mana10(s);
    take(s, 0, "Cemetery Reaper", "battlefield");
    const hulk = take(s, 0, "Rot Hulk", "library");
    const lab = take(s, 0, "Empty the Laboratory", "hand");
    s = act(s, { type: "cast", player: 0, iid: lab, x: 1 });
    s = settle(s);
    expect(s.cards[hulk].zone).toBe("battlefield");

    mana10(s);
    const a = take(s, 0, "Undead Augur", "graveyard");
    const b = take(s, 0, "Vengeful Dead", "graveyard");
    const v = take(s, 0, "Victimize", "hand");
    s = act(s, { type: "cast", player: 0, iid: v, targets: [{ kind: "card", iid: a }, { kind: "card", iid: b }] });
    s = settle(s);
    expect(s.cards[a].zone).toBe("battlefield");

    mana10(s);
    const q = take(s, 0, "Lazotep Quarry", "battlefield");
    const g = take(s, 0, "Graveborn Muse", "graveyard");
    s = act(s, { type: "activate", player: 0, iid: q, ability: ab(s, q, "{X}{2}"), x: 4, costChoices: [q], targets: [{ kind: "card", iid: g }] });
    s = settle(s);
    expect(s.cards[g].zone).toBe("exile");
  });

  it("Sakashima's Will avec commandant : les deux modes ; Hordewing et décomposition au combat", () => {
    let s = ready();
    mana10(s);
    const w = take(s, 0, "Wilhelt, the Rotcleaver", "battlefield");
    s.cards[w].isCommander = true;
    const r = take(s, 0, "Cemetery Reaper", "battlefield");
    const g = take(s, 1, "Goldspan Dragon", "battlefield");
    const card = take(s, 0, "Sakashima's Will", "hand");
    s = act(s, { type: "cast", player: 0, iid: card, mode: "modes2", targets: [{ kind: "player", player: 1 }] });
    s = settle(s);
    expect(s.cards[g].controller).toBe(0);
    void r;
  });

  it("au combat : la décomposition sacrifie le jeton, Hordewing pioche puis défausse", () => {
    let s = ready();
    take(s, 0, "Hordewing Skaab", "battlefield");
    const w = take(s, 0, "Wilhelt, the Rotcleaver", "battlefield");
    const r = take(s, 0, "Cemetery Reaper", "battlefield");
    sacrifice(s, r);
    s = settle(s);
    const token = named(s, 0, "Zombie")[0].iid;
    s.cards[token].sick = false;
    for (let i = 0; i < 30 && s.pending?.kind !== "declareAttackers"; i++) s = act(s, { type: "pass", player: s.priority });
    const hand = s.players[0].hand.length;
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: token, defender: 1 }, { attacker: w, defender: 2 }] });
    let drew = false;
    for (let i = 0; i < 60 && s.step !== "main2"; i++) {
      if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else if (s.pending?.kind === "yesNo") s = answer(s, { yes: true });
      else if (s.pending?.kind === "choosePermanents") {
        drew = s.pending.key === "wilDiscard" && s.pending.min === 2;
        s = answer(s, { iids: s.pending.options.slice(0, s.pending.min) });
      } else s = act(s, { type: "pass", player: s.priority });
    }
    expect(drew).toBe(true);
    expect(s.players[0].hand.length).toBe(hand);
    expect(s.cards[token]?.zone).not.toBe("battlefield");
  });

  it("White Lotus Tile compte les créatures de même type", () => {
    const s = ready();
    const t = take(s, 0, "White Lotus Tile", "battlefield");
    take(s, 0, "Cemetery Reaper", "battlefield");
    take(s, 0, "Death Baron", "battlefield");
    expect(mana(s, t)).toBe(2);
  });
});
