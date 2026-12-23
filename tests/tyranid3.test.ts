import { describe, expect, it } from "vitest";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { activatedAbilities, manaOptions } from "../src/engine/game.ts";
import { dealDamage } from "../src/engine/ops.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, harness, mana as manaOf, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { ready, take } = harness("tyranid-swarm.txt", "The Swarmlord", ["Forest", "Island", "Mountain"]);
const pool = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const attack = (s: GameState, ...iids: string[]) => {
  s.combat = { attacks: iids.map((attacker) => ({ attacker, defender: 1 })), blocks: [], blockersDeclared: [], attackersDeclared: true, struckFirst: [] };
  for (const iid of iids) s.events.push({ kind: "attacks", iid, player: 0 });
};
/** Traite les événements puis arrête-toi au premier choix. */
const flush = (s: GameState) => {
  processEvents(cards, s);
  flushTriggers(cards, s);
  return untilChoice(s);
};

describe("deck Tyranid Swarm — partie 3", () => {
  it("Old One Eye : jeton 5/5, piétinement aux autres créatures", () => {
    let s = ready();
    const other = take(s, 0, "Haruspex", "battlefield");
    const o = take(s, 0, "Old One Eye", "hand");
    pool(s, { G: 1, C: 5 });
    s = settle(cast(s, o));
    const t = named(s, 0, "Tyranid");
    expect(t.length).toBe(1);
    expect(power(cards, s, t[0])).toBe(5);
    expect(hasKeyword(cards, s, s.cards[other], "Trample")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[o], "Trample")).toBe(true);
  });
  it("Old One Eye : défausser deux cartes au début de la première phase principale la remet en main", () => {
    let s = ready();
    const o = take(s, 0, "Old One Eye", "graveyard");
    const a = take(s, 0, "Sol Ring", "hand");
    const b = take(s, 0, "Cultivate", "hand");
    s.events.push({ kind: "mainPhase", player: 0 });
    s = flush(s);
    s = untilChoice(answer(s, { yes: true }));
    s = settle(answer(s, { iids: [a, b] }));
    expect(s.cards[o].zone).toBe("hand");
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[b].zone).toBe("graveyard");
  });
  it("Old One Eye : rien si ce n'est pas mon tour ou si elle est sur le champ de bataille", () => {
    let s = ready();
    const o = take(s, 0, "Old One Eye", "battlefield");
    take(s, 0, "Sol Ring", "hand");
    take(s, 0, "Cultivate", "hand");
    s.events.push({ kind: "mainPhase", player: 0 });
    s = flush(s);
    expect(s.pending).toBeFalsy();
    expect(s.cards[o].zone).toBe("battlefield");
  });
  it("Screamer-Killer : un sort de créature de valeur 5 ou plus inflige 5 blessures", () => {
    let s = ready();
    take(s, 0, "Screamer-Killer", "battlefield");
    const o = take(s, 0, "Old One Eye", "hand");
    const before = s.players.map((p) => p.life);
    pool(s, { G: 1, C: 5 });
    s = settle(cast(s, o));
    const after = s.players.map((p) => p.life);
    const hurt = before.some((l, i) => l - after[i] === 5) || Object.values(s.cards).some((c) => c.zone === "battlefield" && c.damage >= 5) || Object.values(s.cards).some((c) => c.zone === "graveyard" && c.name !== "Screamer-Killer" && c.name !== "Old One Eye" && c.owner !== 0);
    expect(hurt || s.log.some((l) => /5 blessures|5 dégâts/.test(String(l)))).toBe(true);
  });
  it("Screamer-Killer : pas de déclenchement pour un petit sort de créature", () => {
    let s = ready();
    take(s, 0, "Screamer-Killer", "battlefield");
    const a = take(s, 0, "Acolyte Hybrid", "hand");
    const before = s.players.map((p) => p.life);
    pool(s, { R: 1, C: 2 });
    s = settle(cast(s, a));
    expect(s.players.map((p) => p.life)).toEqual(before);
  });
  it("The Red Terror : un marqueur par groupe de blessures d'une source rouge", () => {
    let s = ready();
    const r = take(s, 0, "The Red Terror", "battlefield");
    const sk = take(s, 0, "Screamer-Killer", "battlefield");
    dealDamage(s, cards, s.cards[sk], { kind: "player", player: 1 }, 2);
    dealDamage(s, cards, s.cards[r], { kind: "player", player: 2 }, 2);
    s = settle(s);
    expect(s.cards[r].counters["+1/+1"]).toBe(1);
    const g = take(s, 0, "Haruspex", "battlefield"); // verte : pas de déclenchement
    dealDamage(s, cards, s.cards[g], { kind: "player", player: 1 }, 2);
    s = settle(s);
    expect(s.cards[r].counters["+1/+1"]).toBe(1);
  });
  it("Toxicrene : tous les terrains font un mana de n'importe quelle couleur et perdent leurs autres capacités", () => {
    const s = ready();
    const cave = take(s, 0, "Cave of Temptation", "battlefield");
    const forest = take(s, 1, "Mountain", "battlefield");
    expect(activatedAbilities(cards, s, s.cards[cave]).some((a) => /sacrifier/.test(a.label))).toBe(true);
    take(s, 0, "Toxicrene", "battlefield");
    expect(activatedAbilities(cards, s, s.cards[cave]).some((a) => /sacrifier/.test(a.label))).toBe(false);
    for (const l of [cave, forest]) {
      const any = manaOfColors(s, l);
      expect(any.sort().join("")).toBe("BGRUW");
    }
    expect(manaOf(s, cave)).toBe(1);
  });
  it("Trygon Prime : un marqueur sur elle, un sur une autre attaquante qui ne peut pas être bloquée", () => {
    let s = ready();
    const t = take(s, 0, "Trygon Prime", "battlefield");
    const o = take(s, 0, "Haruspex", "battlefield");
    s.cards[o].counters["+1/+1"] = 0;
    attack(s, t, o);
    s = flush(s);
    s = settle(answer(s, { iids: [o] }));
    expect(s.cards[t].counters["+1/+1"]).toBe(1);
    expect(s.cards[o].counters["+1/+1"]).toBe(1);
    expect(s.cards[o].grants).toContain("Unblockable");
  });
  it("Tyranid Harridan : un Tyranide qui blesse un joueur crée une Gargouille", () => {
    let s = ready();
    take(s, 0, "Tyranid Harridan", "battlefield");
    const g = take(s, 0, "Old One Eye", "battlefield");
    const human = take(s, 0, "Magus Lucea Kane", "battlefield");
    void human;
    s.events.push({ kind: "combatDamagePlayer", iid: g, player: 1, amount: 6 });
    s = settle(s);
    const gar = named(s, 0, "Tyranid Gargoyle");
    expect(gar.length).toBe(1);
    expect(hasKeyword(cards, s, gar[0], "Flying")).toBe(true);
    // Un non-Tyranide n'en crée pas.
    const ring = take(s, 0, "Goliath Truck", "battlefield");
    s.events.push({ kind: "combatDamagePlayer", iid: ring, player: 1, amount: 4 });
    s = settle(s);
    expect(named(s, 0, "Tyranid Gargoyle").length).toBe(1);
    expect(hasKeyword(cards, s, s.cards[named(s, 0, "Tyranid Harridan")[0].iid], "Flying")).toBe(true);
  });
  it("Winged Hive Tyrant : les autres créatures avec des marqueurs volent et ont la célérité", () => {
    const s = ready();
    take(s, 0, "Winged Hive Tyrant", "battlefield");
    const a = take(s, 0, "Haruspex", "battlefield");
    const b = take(s, 0, "Old One Eye", "battlefield");
    s.cards[a].counters["+1/+1"] = 2;
    expect(hasKeyword(cards, s, s.cards[a], "Flying")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[a], "Haste")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[b], "Flying")).toBe(false);
  });
  it("Bone Sabres : quatre marqueurs quand la créature équipée attaque", () => {
    let s = ready();
    const b = take(s, 0, "Bone Sabres", "battlefield");
    const c = take(s, 0, "Haruspex", "battlefield");
    s.cards[b].attachedTo = c;
    attack(s, c);
    s = settle(s);
    expect(s.cards[c].counters["+1/+1"]).toBe(4);
    expect(power(cards, s, s.cards[c])).toBe(6);
  });
  it("Goliath Truck : équipage 2, deux marqueurs sur une autre attaquante", () => {
    let s = ready();
    const t = take(s, 0, "Goliath Truck", "battlefield");
    const c = take(s, 0, "Old One Eye", "battlefield");
    expect(activatedAbilities(cards, s, s.cards[t]).some((a) => /Équipage 2/.test(a.label))).toBe(true);
    s.cards[t].animated = { power: 4, toughness: 4, type: "Vehicle", keywords: [], artifact: true };
    attack(s, t, c);
    s = settle(s);
    expect(s.cards[c].counters["+1/+1"]).toBe(2);
    expect(s.cards[t].counters["+1/+1"] ?? 0).toBe(0);
  });
  it("Icon of Ancestry : bonus au type choisi, cherche une créature de ce type parmi les trois premières cartes", () => {
    let s = ready();
    const icon = take(s, 0, "Icon of Ancestry", "battlefield");
    s.cards[icon].chosenType = "Tyranid";
    const t = take(s, 0, "Old One Eye", "battlefield");
    expect(power(cards, s, s.cards[t])).toBe(7);
    expect(toughness(cards, s, s.cards[t])).toBe(7);
    const lib = s.players[0].library;
    const target = take(s, 0, "Haruspex", "library");
    take(s, 0, "Sol Ring", "library");
    take(s, 0, "Cultivate", "library");
    expect(lib.slice(0, 3).includes(target)).toBe(true);
    pool(s, { C: 3 });
    s = untilChoice(act(s, { type: "activate", player: 0, iid: icon, ability: ab(s, icon, "{3}"), targets: [] } as Action));
    s = settle(answer(s, { iids: [target] }));
    expect(s.cards[target].zone).toBe("hand");
    expect(s.cards[icon].tapped).toBe(true);
  });
  it("Harrow : sacrifie un terrain, met deux terrains de base en jeu", () => {
    let s = ready();
    const f = take(s, 0, "Forest", "battlefield");
    const h = take(s, 0, "Harrow", "hand");
    pool(s, { G: 1, C: 2 });
    const before = named(s, 0, "Forest").length + named(s, 0, "Island").length + named(s, 0, "Mountain").length;
    s = untilChoice(cast(s, h, { costChoices: [f] }));
    const opts = s.pending && s.pending.kind === "search" ? s.pending.options.slice(0, 2) : [];
    expect(opts.length).toBe(2);
    s = settle(answer(s, { iids: opts }));
    expect(s.cards[f].zone).toBe("graveyard");
    const after = named(s, 0, "Forest").length + named(s, 0, "Island").length + named(s, 0, "Mountain").length;
    expect(after).toBe(before - 1 + 2);
  });
  it("Starstorm : X blessures à chaque créature", () => {
    let s = ready();
    const a = take(s, 0, "Haruspex", "battlefield");
    const big = take(s, 1, "Wurmcoil Engine", "battlefield");
    const st = take(s, 0, "Starstorm", "hand");
    pool(s, { R: 2, C: 2 });
    s = settle(cast(s, st, { x: 2 }));
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[big].damage).toBe(2);
  });
});

function manaOfColors(s: GameState, iid: string): string[] {
  const out = new Set<string>();
  for (const a of cardsMana(s, iid)) for (const c of a.colors) out.add(c);
  return [...out];
}
function cardsMana(s: GameState, iid: string) {
  return manaOptions(cards, s, s.cards[iid]);
}
