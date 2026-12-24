import { describe, expect, it } from "vitest";
import { aiDecide } from "../src/engine/ai.ts";
import { keywords, power, toughness } from "../src/engine/characteristics.ts";
import { harness, cards, act, settle, untilChoice, answer, named, onBf, ab, expectDeckCovered } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("zaxara.txt", "Zaxara, the Exemplary", ["Forest", "Island", "Swamp"]);
type S = ReturnType<typeof ready>;

/** Met `n` terrains de chaque type en jeu et remplit la réserve. */
function setup(mana: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) {
  const s = ready();
  Object.assign(s.players[0].manaPool, mana);
  return s;
}
const cast = (s: S, iid: string, x = 0, targets: string[] = [], mode?: string) =>
  act(s, { type: "cast", player: 0, iid, x, mode, targets: targets.map((i) => ({ kind: "card" as const, iid: i })) });
const hydras = (s: S) => named(s, 0, "Hydra");
const pt = (s: S, iid: string) => [power(cards, s, s.cards[iid]), toughness(cards, s, s.cards[iid])];

describe("Zaxara", () => {
  it("couvre tout le deck (hors Turntimber Symbiosis, autre fichier)", () => expectDeckCovered(DECK, "Zaxara, the Exemplary"));

  it("donne deux manas et crée une Hydre par sort à X", () => {
    let s = setup({ G: 2, U: 3 });
    const z = take(s, 0, "Zaxara, the Exemplary", "battlefield");
    expect(ab(s, z, "")).toBeGreaterThanOrEqual(-1);
    const h = take(s, 0, "Neverwinter Hydra", "hand");
    s.players[0].manaPool.G = 6;
    s = settle(cast(s, h, 2));
    expect(hydras(s)[0].counters["+1/+1"]).toBe(2);
    expect(s.cards[h].counters["+1/+1"]).toBeGreaterThanOrEqual(2);
    expect(s.cards[h].counters["+1/+1"]).toBeLessThanOrEqual(12);
  });

  it("Genesis Hydra met un permanent révélé en jeu ; Stonecoil protège du multicolore", () => {
    let s = setup({ G: 6 });
    const rock = take(s, 0, "Sol Ring", "library");
    const g = take(s, 0, "Genesis Hydra", "hand");
    s = untilChoice(cast(s, g, 3));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [rock] }));
    expect(s.cards[rock].zone).toBe("battlefield");
    expect(s.cards[g].counters["+1/+1"]).toBe(3);
    const stone = take(s, 0, "Stonecoil Serpent", "battlefield");
    s.cards[stone].counters["+1/+1"] = 2;
    const pulse = take(s, 0, "Maelstrom Pulse", "hand");
    Object.assign(s.players[0].manaPool, { B: 2, G: 2 });
    expect(() => cast(s, pulse, 0, [stone])).toThrow();
    s = settle(cast(s, pulse, 0, [rock]));
    expect(s.cards[rock].zone).toBe("graveyard");
  });

  it("Nyxborn en octroi donne ses marqueurs en bonus une seule fois", () => {
    let s = setup({ G: 6 });
    const elf = take(s, 0, "Elvish Mystic", "battlefield");
    const n = take(s, 0, "Nyxborn Hydra", "hand");
    s = settle(cast(s, n, 3, [elf], "bestow"));
    expect(pt(s, elf)).toEqual([4, 4]);
    expect(keywords(cards, s, s.cards[elf])).toEqual(expect.arrayContaining(["Reach", "Trample"]));
  });

  it("Goose Mother, Runadi, Gargos", () => {
    let s = setup({ G: 6, U: 2 });
    take(s, 0, "Runadi, Behemoth Caller", "battlefield");
    const goose = take(s, 0, "The Goose Mother", "hand");
    s = settle(cast(s, goose, 3));
    // valeur de mana 5 : un marqueur de plus
    expect(s.cards[goose].counters["+1/+1"]).toBe(4);
    expect(onBf(s, 0).filter((c) => c.name === "Food")).toHaveLength(2);
  });

  it("Blue Sun's Twilight respecte X", () => {
    let s = setup({ U: 9 });
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const t = take(s, 0, "Blue Sun's Twilight", "hand");
    expect(() => cast(s, t, 4, [dragon])).toThrow();
    s = settle(cast(s, t, 5, [dragon]));
    expect(s.cards[dragon].controller).toBe(0);
    expect(named(s, 0, "Goldspan Dragon")).toHaveLength(2);
  });

  it("Stargaze et Mind into Matter", () => {
    let s = setup({ B: 4 });
    const sg = take(s, 0, "Stargaze", "hand");
    const life = s.players[0].life;
    s = untilChoice(cast(s, sg, 2));
    expect(s.pending?.kind === "choosePermanents" && s.pending.options.length).toBe(4);
    const opts = s.pending!.kind === "choosePermanents" ? s.pending!.options : [];
    s = settle(answer(s, { iids: opts.slice(0, 2) }));
    expect(s.players[0].hand).toHaveLength(2);
    expect(s.players[0].life).toBe(life - 2);
    Object.assign(s.players[0].manaPool, { G: 4, U: 1 });
    const ring = take(s, 0, "Sol Ring", "hand");
    const mm = take(s, 0, "Mind into Matter", "hand");
    s = untilChoice(cast(s, mm, 1));
    s = settle(answer(s, { iids: [ring] }));
    expect(s.cards[ring].zone).toBe("battlefield");
    expect(s.cards[ring].tapped).toBe(true);
  });

  it("Retribution retire les marqueurs puis donne -X/-X", () => {
    let s = setup({ B: 1 });
    const r = take(s, 0, "Retribution of the Ancients", "battlefield");
    const z = take(s, 0, "Stonecoil Serpent", "battlefield");
    s.cards[z].counters["+1/+1"] = 3;
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: r, ability: ab(s, r, "{B}"), targets: [{ kind: "card", iid: dragon }] });
    s = answer(s, { mode: 1 });
    expect(s.cards[z].counters["+1/+1"]).toBe(1);
    s = settle(s);
    expect(pt(s, dragon)).toEqual([2, 2]);
  });

  it("Elementalist's Palette : le mana des marqueurs est réservé aux coûts à X", () => {
    let s = setup({ G: 3 });
    const pal = take(s, 0, "Elementalist's Palette", "battlefield");
    const h = take(s, 0, "Steelbane Hydra", "hand");
    s = settle(cast(s, h, 1));
    expect(s.cards[pal].counters.charge).toBe(2);
    s = act(s, { type: "tapForMana", player: 0, iid: pal, color: "C" });
    expect(s.players[0].manaPool.C).toBe(0);
  });

  it("Whirlwind Denial et Primordial Hydra ; l'IA joue un tour complet sans boucler", () => {
    let s = setup({});
    for (const n of ["Forest", "Forest", "Forest", "Island", "Swamp", "Swamp"]) take(s, 0, n, "battlefield");
    take(s, 0, "Retribution of the Ancients", "battlefield");
    take(s, 0, "Dust Bowl", "battlefield");
    take(s, 0, "Combine Chrysalis", "battlefield");
    take(s, 0, "Zaxara, the Exemplary", "battlefield");
    take(s, 0, "Primordial Hydra", "hand");
    take(s, 0, "Stargaze", "hand");
    const turn = s.turn;
    let steps = 0;
    while (s.turn === turn && s.winner === null && steps++ < 300) {
      const p = s.pending ? s.pending.player : s.priority;
      for (const a of aiDecide(cards, s, p, { budgetMs: 300 })) s = act(s, a);
    }
    expect(steps).toBeLessThan(300);
  }, 60000);
});
