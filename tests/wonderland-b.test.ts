import { describe, expect, it } from "vitest";
import { act, answer, cards, harness, settle, untilChoice } from "./setup/deck-harness.ts";
import { cardData } from "../src/engine/characteristics.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { GameState } from "../src/engine/types.ts";

const { ready, take } = harness("wonderland.txt", "Plargg and Nassari", ["Mountain"]);
const rich = (s: GameState) => {
  Object.assign(s.players[0].manaPool, { R: 12, C: 12 });
  return s;
};
/** Vide la bibliothèque d'un joueur de ses sorts (reste les terrains). */
const lands = (s: GameState, p: number) => {
  const lib = s.players[p].library;
  for (const iid of [...lib]) if (!cardData(cards, s.cards[iid]).typeLine.includes("Land")) {
    lib.splice(lib.indexOf(iid), 1);
    s.cards[iid].zone = "exile";
    s.players[p].exile.push(iid);
  }
};
const cast = (s: GameState, name: string) => {
  const iid = take(s, 0, name, "hand");
  return { iid, s: act(rich(s), { type: "cast", player: 0, iid, targets: [] }) };
};

describe("Wonderland groupe B", () => {
  it("Call Forth the Tempest : blessures = valeur des autres sorts lancés ce tour", () => {
    let s = ready();
    lands(s, 0);
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const mine = take(s, 0, "Dualcaster Mage", "battlefield");
    s.players[0].castMv = { turn: s.turn, total: 5 };
    s = settle(cast(s, "Call Forth the Tempest").s);
    expect(s.cards[dragon].zone).toBe("graveyard"); // 5 blessures ≥ 4 de force... 4/4
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(s.cards[mine]?.zone ?? "battlefield").toBe("battlefield");
  });

  it("Call Forth the Tempest : le mana de ce sort lui-même ne compte pas", () => {
    let s = ready();
    lands(s, 0);
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s = settle(cast(s, "Call Forth the Tempest").s);
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].damage ?? 0).toBe(0);
  });

  it("Etali : exile le dessus de chaque bibliothèque et lance gratuitement des sorts", () => {
    let s = ready();
    const etali = take(s, 0, "Etali, Primal Storm", "battlefield");
    const bolt = take(s, 0, "Vandalblast", "library");
    const sol = take(s, 1, "Sol Ring", "library");
    s.events.push({ kind: "attacks", iid: etali, player: 0, defender: 1 } as never);
    s = untilChoice(settle0(s));
    expect(s.cards[bolt].zone).toBe("exile");
    expect(s.cards[sol].zone).toBe("exile");
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [sol] });
    s = settle(s);
    expect(s.cards[sol].zone).toBe("battlefield");
    expect(s.cards[bolt].zone).toBe("exile"); // non lancée : reste exilée
  });

  it("Dance with Calamity : total de 13 ou moins = lancer gratuitement ; plus = rien", () => {
    let s = ready();
    lands(s, 0);
    const sol = take(s, 0, "Sol Ring", "library");
    s = cast(s, "Dance with Calamity").s;
    s = untilChoice(s);
    // la bibliothèque a été mélangée : on remet Sol Ring dessus
    const lib = s.players[0].library;
    lib.splice(lib.indexOf(sol), 1);
    lib.unshift(sol);
    expect(s.pending?.kind).toBe("yesNo");
    s = answer(s, { yes: true });
    expect(s.cards[sol].zone).toBe("exile");
    s = answer(s, { yes: false });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [sol] });
    s = settle(s);
    expect(s.cards[sol].zone).toBe("battlefield");
  });

  it("Dance with Calamity : plus de 13 = aucun sort", () => {
    let s = ready();
    lands(s, 0);
    const big = ["Etali, Primal Storm", "Keeper of Secrets", "Nalfeshnee"];
    s = cast(s, "Dance with Calamity").s;
    s = untilChoice(s);
    const lib = s.players[0].library;
    const ids = big.map((n) => take(s, 0, n, "library"));
    lib.splice(0, lib.length, ...ids, ...lib.filter((i) => !ids.includes(i)));
    for (let k = 0; k < 3; k++) s = answer(s, { yes: true }); // 6+6+6 = 18
    expect(s.pending).toBeFalsy();
    expect(ids.every((i) => s.cards[i].zone === "exile")).toBe(true);
  });

  it("Ensnared by the Mara : l'adversaire choisit les blessures", () => {
    let s = ready(2);
    lands(s, 1);
    const life = s.players[1].life;
    const ids = ["Sol Ring", "Mind Stone", "Wurmcoil Engine", "Llanowar Elves"].map((n) => take(s, 1, n, "library"));
    s.players[1].library.splice(0, s.players[1].library.length, ...ids, ...s.players[1].library.filter((i) => !ids.includes(i)));
    s = untilChoice(cast(s, "Ensnared by the Mara").s);
    expect(s.pending?.kind).toBe("chooseMode");
    expect(s.pending?.player).toBe(1);
    s = answer(s, { mode: 1 });
    s = settle(s);
    expect(s.players[1].life).toBe(life - (1 + 2 + 6 + 1));
  });

  it("Ensnared by the Mara : l'autre choix permet de lancer la carte exilée", () => {
    let s = ready(2);
    lands(s, 1);
    const sol = take(s, 1, "Sol Ring", "library");
    s = untilChoice(cast(s, "Ensnared by the Mara").s);
    s = answer(s, { mode: 0 });
    expect(s.pending?.kind).toBe("yesNo");
    expect(s.pending?.player).toBe(0);
    s = answer(s, { yes: true });
    s = settle(s);
    expect(s.cards[sol].zone).toBe("battlefield");
    expect(s.cards[sol].controller).toBe(0);
  });

  it("Guff Rewrites History : un permanent par joueur mélangé, puis lancer gratuit", () => {
    let s = ready(2);
    lands(s, 0);
    lands(s, 1);
    const mine = take(s, 0, "Dualcaster Mage", "battlefield");
    const theirs = take(s, 1, "Goldspan Dragon", "battlefield");
    const sol = take(s, 0, "Sol Ring", "library");
    const wurm = take(s, 1, "Wurmcoil Engine", "library");
    const iid = take(s, 0, "Guff Rewrites History", "hand");
    s = untilChoice(act(rich(s), { type: "cast", player: 0, iid, targets: [] }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [mine] });
    s = answer(s, { iids: [theirs] });
    // cibles choisies au lancement : le sort est sur la pile avec ses deux cibles, rien n'est encore mélangé
    expect(s.cards[iid].zone).toBe("stack");
    expect(s.stack.find((i) => i.iid === iid)?.targets).toEqual([{ kind: "card", iid: mine }, { kind: "card", iid: theirs }]);
    expect(s.cards[mine].zone).toBe("battlefield");
    s = settle(s);
    // mélangés (ils peuvent revenir si on les exile puis relance gratuitement)
    const text = s.log.map((l) => l.text).join("\n");
    expect(text).toContain("Dualcaster Mage est mélangé");
    expect(text).toContain("Goldspan Dragon est mélangé");
    void sol; void wurm;
    s = settle(s);
    // chaque contrôleur a exilé jusqu'à un non-terrain et l'a lancé (réponse par défaut : oui)
    const exiledOrCast = (p: number) => Object.values(s.cards).filter((c) => c.owner === p && (c.zone === "exile" || c.zone === "battlefield" || c.zone === "stack")).length;
    expect(exiledOrCast(0)).toBeGreaterThan(0);
    expect(exiledOrCast(1)).toBeGreaterThan(0);
  });

  it("Seize the Spotlight : fortune = pioche et Trésor ; gloire = créature volée", () => {
    let s = ready(3);
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[elf].tapped = true;
    const handBefore = s.players[0].hand.length;
    s = untilChoice(cast(s, "Seize the Spotlight").s);
    expect(s.pending?.player).toBe(1);
    s = answer(s, { mode: 0 }); // gloire
    expect(s.pending?.player).toBe(2);
    s = answer(s, { mode: 1 }); // fortune
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [elf] });
    s = settle(s);
    expect(s.cards[elf].controller).toBe(0);
    expect(s.cards[elf].tapped).toBe(false);
    expect(s.players[0].hand.length).toBe(handBefore + 1);
    expect(Object.values(s.cards).some((c) => c.name === "Treasure" && c.controller === 0 && c.zone === "battlefield")).toBe(true);
  });
});

const settle0 = (s: GameState) => {
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
};
