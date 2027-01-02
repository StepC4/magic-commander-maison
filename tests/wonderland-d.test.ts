import { describe, expect, it } from "vitest";
import { ab, act, answer, cards, expectDeckCovered, harness, settle, untilChoice } from "./setup/deck-harness.ts";
import type { GameState } from "../src/engine/types.ts";

const { DECK, ready, take } = harness("wonderland.txt", "Plargg and Nassari", ["Mountain"]);
const rich = (s: GameState, p = 0) => {
  Object.assign(s.players[p].manaPool, { R: 9, C: 9 });
  return s;
};
const cast = (s: GameState, name: string, targets: unknown[] = [], mode?: string, costChoices?: string[], who = 0) => {
  const iid = take(s, who, name, "hand");
  return { iid, s: act(rich(s, who), { type: "cast", player: who, iid, targets: targets as never, mode, costChoices }) };
};
const logText = (s: GameState) => s.log.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");
const handle = (s: GameState) => {
  let g = 30;
  while ((s.pending || s.stack.length) && g-- > 0) {
    if (s.pending) return s;
    s = act(s, { type: "pass", player: s.priority });
  }
  return s;
};

describe("Wonderland groupe D", () => {
  it("cartes gérées", () => {
    for (const n of ["Dualcaster Mage", "Chef's Kiss", "Panoptic Mirror", "Flare of Duplication", "Redirect Lightning", "Bolt Bend"]) expect(DECK.main.some((c) => c.name === n)).toBe(true);
    void expectDeckCovered;
  });

  it("Flare of Duplication : sacrifier une créature rouge non-jeton copie un rituel", () => {
    let s = ready();
    const keeper = take(s, 0, "Keeper of Secrets", "battlefield");
    const song = cast(s, "Seething Song");
    s = song.s;
    const f = cast(s, "Flare of Duplication", [{ kind: "card", iid: song.iid }], "flare", [keeper]);
    s = settle(f.s);
    expect(s.cards[keeper].zone).toBe("graveyard");
    expect(logText(s)).toContain("copie Seething Song");
  });

  it("Dualcaster Mage copie un rituel", () => {
    let s = ready();
    const song = cast(s, "Seething Song");
    s = song.s;
    const m = cast(s, "Dualcaster Mage");
    s = untilChoice(m.s);
    if (s.pending?.kind === "triggerTargets") s = answer(s, { targets: [{ kind: "card", iid: song.iid }] } as never);
    s = settle(s);
    expect(logText(s)).toContain("copie Seething Song");
  });

  // Un sort à cible unique sur la pile : Vandalblast sur un artefact adverse.
  const withVandalblast = () => {
    let s = ready();
    const sol = take(s, 1, "Sol Ring", "battlefield");
    const mind = take(s, 2, "Mind Stone", "battlefield");
    const v = cast(s, "Vandalblast", [{ kind: "card", iid: sol }]);
    return { s: v.s, sol, mind, v: v.iid };
  };

  it("Redirect Lightning : payer 5 PV au lieu de {2}, cible un sort à cible unique", () => {
    const { s, v } = withVandalblast();
    const life = s.players[0].life;
    const r = cast(s, "Redirect Lightning", [{ kind: "card", iid: v }], "life");
    expect(r.s.players[0].life).toBe(life - 5);
    expect(r.s.cards[r.iid].zone).toBe("stack");
    expect(r.s.stack.find((i) => i.iid === r.iid)?.targets).toEqual([{ kind: "card", iid: v }]);
  });

  it("Redirect Lightning : il faut un sort ou une capacité à cible unique", () => {
    const s = ready();
    expect(() => cast(s, "Redirect Lightning", [])).toThrow();
    expect(() => cast(s, "Redirect Lightning", [{ kind: "card", iid: take(s, 1, "Sol Ring", "battlefield") }])).toThrow();
  });

  it("Redirect Lightning change la cible d'un sort", () => {
    let { s, mind, v } = withVandalblast();
    const r = cast(s, "Redirect Lightning", [{ kind: "card", iid: v }]);
    s = handle(r.s);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("chooseMode");
    s = answer(s, { mode: 0 });
    if (s.pending) s = answer(s, { mode: 0 });
    const item = s.stack.find((i) => i.iid === v);
    expect(item?.targets[0]).toEqual({ kind: "card", iid: mind });
  });

  it("Redirect Lightning peut aussi viser une capacité à cible unique", () => {
    let s = ready();
    const song = cast(s, "Seething Song");
    s = song.s;
    const m = cast(s, "Dualcaster Mage");
    s = untilChoice(m.s);
    for (let g = 10; g-- > 0 && !s.stack.some((i) => i.ability); ) {
      if (s.pending?.kind === "triggerTargets") s = answer(s, { targets: [{ kind: "card", iid: song.iid }] } as never);
      else s = act(s, { type: "pass", player: s.priority });
    }
    const trig = s.stack.find((i) => i.ability && i.targets.length === 1);
    expect(trig).toBeTruthy();
    const r = cast(s, "Redirect Lightning", [{ kind: "ability", id: trig!.id }]);
    expect(r.s.stack.find((i) => i.iid === r.iid)?.targets).toEqual([{ kind: "ability", id: trig!.id }]);
  });

  it("Bolt Bend coûte {3} de moins avec une créature de force 4+", () => {
    const { s, v } = withVandalblast();
    take(s, 0, "Etali, Primal Storm", "battlefield");
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 0, C: 0 } as never;
    const iid = take(s, 0, "Bolt Bend", "hand");
    const s2 = act(s, { type: "cast", player: 0, iid, targets: [{ kind: "card", iid: v }] });
    expect(s2.cards[iid].zone).toBe("stack");
  });

  it("Panoptic Mirror : exile un rituel de valeur X, puis le copie à l'entretien", () => {
    let s = ready();
    const mirror = take(s, 0, "Panoptic Mirror", "battlefield");
    const song = take(s, 0, "Seething Song", "hand");
    Object.assign(s.players[0].manaPool, { R: 9 });
    const i = ab(s, mirror, "Empreinte");
    expect(i).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: mirror, ability: i, x: 3 });
    s = untilChoice(s);
    expect(s.pending).toBeTruthy();
    s = settle(answer(s, { iids: [song] }));
    expect(s.cards[song].zone).toBe("exile");
    expect(s.cards[mirror].linked).toContain(song);
  });

  it("Chef's Kiss : prend le contrôle du sort, le copie et le redirige au hasard", () => {
    let s = ready();
    const sol = take(s, 1, "Sol Ring", "battlefield");
    take(s, 2, "Mind Stone", "battlefield");
    const mine = take(s, 0, "Sol Ring", "battlefield");
    const v = cast(s, "Vandalblast", [{ kind: "card", iid: sol }]);
    s = v.s;
    const k = cast(s, "Chef's Kiss", [{ kind: "card", iid: v.iid }]);
    s = handle(k.s);
    while (s.pending) s = answer(s, { mode: 0, yes: false });
    expect(logText(s)).toContain("prend le contrôle de Vandalblast");
    expect(logText(s)).not.toContain(mine + "x");
  });
});
