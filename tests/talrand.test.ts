import { describe, expect, it } from "vitest";
import "../src/engine/cards/talrand.ts";
import { cardData, hasKeyword, hasLandType, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { lookupCard } from "../src/shared/cards.ts";
import { costReduction } from "../src/engine/game/costs.ts";
import { moveCard } from "../src/engine/ops.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { applyEtbRules, manaOptions } from "../src/engine/game.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import { act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Talrand, Sky Summoner";
const { DECK, ready, take } = harness("talrand-sky-summoner.txt", COMMANDER, ["Island", "Swamp"]);
const blue = (s: GameState, n: number) => void (s.players[0].manaPool.U += n);
const cast = (s: GameState, iid: string, targets: Target[] = [], extra: Record<string, unknown> = {}, player = 0) => act(s, { type: "cast", player, iid, targets, ...extra } as Action);
const card = (iid: string): Target => ({ kind: "card", iid });
const theirs = (s: GameState, name: string) => {
  const c = Object.values(s.cards).find((x) => x.owner === 1 && x.name === name)!;
  for (const z of [s.players[1].library, s.players[1].hand]) if (z.includes(c.iid)) z.splice(z.indexOf(c.iid), 1);
  c.zone = "battlefield";
  c.controller = 1;
  c.sick = false;
  s.battlefield.push(c.iid);
  return c.iid;
};
const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  applyEtbRules(cards, s, iid, 0);
  return settle(s);
};
/** Comme `enter`, mais sans résoudre les choix : les fenêtres de choix restent ouvertes. */
const enterRaw = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  applyEtbRules(cards, s, iid, 0);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
};
const hand = (s: GameState) => s.players[0].hand.map((i) => s.cards[i].name);

describe("deck Talrand", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Talrand : un Drake 2/2 volant quand on lance un éphémère", () => {
    let s = ready();
    take(s, 0, COMMANDER, "battlefield");
    const a = take(s, 0, "Anticipate", "hand");
    blue(s, 2);
    s = settle(cast(s, a));
    const drake = named(s, 0, "Drake");
    expect(drake).toHaveLength(1);
    expect([power(cards, s, drake[0]), toughness(cards, s, drake[0])]).toEqual([2, 2]);
  });

  it("Anticipate : une carte des trois du dessus en main, les autres au-dessous", () => {
    let s = ready();
    const a = take(s, 0, "Anticipate", "hand");
    const top = s.players[0].library.slice(0, 3);
    blue(s, 2);
    s = untilChoice(cast(s, a));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [top[1]] });
    s = settle(s);
    expect(s.cards[top[1]].zone).toBe("hand");
    expect(s.players[0].library.slice(-2).sort()).toEqual([top[0], top[2]].sort());
  });

  it("Telling Time : une carte en main, une sur le dessus, une au-dessous", () => {
    let s = ready();
    const a = take(s, 0, "Telling Time", "hand");
    const top = s.players[0].library.slice(0, 3);
    blue(s, 2);
    s = untilChoice(cast(s, a));
    s = answer(s, { iids: [top[0]] });
    s = answer(s, { iids: [top[2]] });
    expect(s.cards[top[0]].zone).toBe("hand");
    expect(s.players[0].library[0]).toBe(top[2]);
    expect(s.players[0].library.at(-1)).toBe(top[1]);
  });

  it("Consult the Star Charts : deux cartes avec le kicker", () => {
    let s = ready();
    for (let i = 0; i < 4; i++) take(s, 0, "Island", "battlefield");
    const a = take(s, 0, "Consult the Star Charts", "hand");
    const top = s.players[0].library.slice(0, 4);
    blue(s, 4);
    s = untilChoice(cast(s, a, [], { mode: "kicked" }));
    s = answer(s, { iids: [top[0], top[3]] });
    s = settle(s);
    expect(top.filter((i) => s.cards[i].zone === "hand")).toEqual([top[0], top[3]]);
  });

  it("Enduring Curiosity : revient comme enchantement, pas comme créature", () => {
    let s = ready();
    const c = take(s, 0, "Enduring Curiosity", "battlefield");
    moveCard(s, c, "graveyard");
    s = settle(s);
    expect(s.cards[c].zone).toBe("battlefield");
    expect(isCreature(cardData(cards, s.cards[c]))).toBe(false);
    moveCard(s, c, "graveyard");
    s = settle(s);
    expect(s.cards[c].zone).toBe("graveyard");
  });

  it("Archmage of Runes : éphémères moins chers et pioche", () => {
    let s = ready();
    const m = take(s, 0, "Archmage of Runes", "battlefield");
    const a = take(s, 0, "Anticipate", "hand");
    expect(costReduction(cards, s, 0, s.cards[a])).toBe(1);
    expect(costReduction(cards, s, 0, s.cards[m])).toBe(0);
    const before = s.players[0].hand.length;
    blue(s, 1);
    s = settle(cast(s, a));
    expect(s.players[0].hand.length).toBe(before + 1); // Anticipate part (-1), Archmage pioche (+1), Anticipate en prend une (+1)
  });

  it("Hermes : un Oiseau 1/1 volant et vigilance par sort non-créature", () => {
    let s = ready();
    take(s, 0, "Hermes, Overseer of Elpis", "battlefield");
    const a = take(s, 0, "Telling Time", "hand");
    blue(s, 2);
    s = settle(cast(s, a));
    const bird = named(s, 0, "Bird")[0];
    expect(bird).toBeTruthy();
    expect(cardData(cards, bird).keywords).toEqual(expect.arrayContaining(["Flying", "Vigilance"]));
  });

  it("Eluge : marqueur d'inondation = Île, force et endurance = Îles, réduction du premier éphémère", () => {
    let s = ready();
    for (let i = 0; i < 2; i++) take(s, 0, "Island", "battlefield");
    const swamp = take(s, 0, "Swamp", "battlefield");
    const eluge = take(s, 0, "Eluge, the Shoreless Sea", "hand");
    s = enter(s, eluge);
    const flooded = onBf(s, 0).filter((c) => (c.counters.flood ?? 0) > 0);
    expect(flooded).toHaveLength(1);
    expect(hasLandType(cards, s, flooded[0], "Island")).toBe(true);
    const islands = onBf(s, 0).filter((c) => cardData(cards, c).typeLine.includes("Land") && hasLandType(cards, s, c, "Island")).length;
    expect(power(cards, s, s.cards[eluge])).toBe(islands);
    expect(toughness(cards, s, s.cards[eluge])).toBe(islands);
    // Une Île inondée produit {U}.
    s.cards[swamp].counters.flood = 1;
    expect(manaOptions(cards, s, s.cards[swamp]).some((m) => m.colors.includes("U"))).toBe(true);
    // Première éphémère : {1}{U} coûte {U} de moins par terrain inondé (2 inondés = {1}{U} gratuit).
    const a = take(s, 0, "Anticipate", "hand");
    expect(costReduction(cards, s, 0, s.cards[a])).toBe(1);
    s.players[0].instantSorceryCast = { turn: s.turn, n: 1 };
    expect(costReduction(cards, s, 0, s.cards[a])).toBe(0);
  });

  it("Delay : contrecarre et exile avec trois marqueurs de temps", () => {
    let s = ready();
    const foeCard = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Sol Ring")!;
    s.players[1].library.splice(s.players[1].library.indexOf(foeCard.iid), 1);
    s.players[1].hand.push(foeCard.iid);
    foeCard.zone = "hand";
    s.activePlayer = 1;
    s.priority = 1;
    s.players[1].manaPool.C += 1;
    s = cast(s, foeCard.iid, [], {}, 1);
    const item = s.stack.at(-1)!;
    expect(item.iid).toBe(foeCard.iid);
    const delay = take(s, 0, "Delay", "hand");
    blue(s, 2);
    s.priority = 0;
    s = act(s, { type: "cast", player: 0, iid: delay, targets: [card(foeCard.iid)] } as Action);
    s = settle(s);
    expect(s.cards[foeCard.iid].zone).toBe("exile");
    expect(s.cards[foeCard.iid].counters.time).toBe(3);
    expect(s.cards[foeCard.iid].suspendedBy).toBe(1);
  });

  it("Delay : au dernier marqueur, le propriétaire PEUT lancer la carte (il peut refuser)", () => {
    for (const yes of [true, false]) {
      let s = ready();
      const sol = take(s, 1, "Sol Ring", "exile");
      s.cards[sol].counters.time = 1;
      s.cards[sol].suspendedBy = 1;
      s.activePlayer = 1;
      s.step = "untap";
      s = settle(act(s, { type: "pass", player: s.priority } as Action));
      let guard = 20;
      while (s.pending?.kind !== "yesNo" && guard-- > 0 && s.step !== "main1") s = act(s, { type: "pass", player: s.priority } as Action);
      expect(s.pending?.kind).toBe("yesNo");
      expect(s.pending!.player).toBe(1);
      s = settle(answer(s, { yes }));
      expect(s.cards[sol].zone).toBe(yes ? "battlefield" : "exile");
    }
  });

  it("Submerge : gratuit si un adversaire a une Forêt et que tu as une Île ; créature sur le dessus", () => {
    let s = ready();
    take(s, 0, "Island", "battlefield");
    const mountain = theirs(s, "Mountain");
    const target = theirs(s, "Llanowar Elves");
    const sub = take(s, 0, "Submerge", "hand");
    // Sans Forêt adverse, le mode gratuit n'est pas possible.
    expect(() => cast(s, sub, [card(target)], { mode: "free" })).toThrow();
    s.cards[mountain].copied = structuredClone(lookupCard(cards, "Forest")!);
    s = settle(cast(s, sub, [card(target)], { mode: "free" }));
    expect(s.players[1].library[0]).toBe(target);
    expect(s.cards[target].zone).toBe("library");
  });

  it("Into the Flood Maw : le cadeau donne un Poisson engagé et permet de viser un permanent non-terrain", () => {
    let s = ready();
    const rock = theirs(s, "Sol Ring");
    const f = take(s, 0, "Into the Flood Maw", "hand");
    blue(s, 1);
    s = untilChoice(cast(s, f, [card(rock)], { mode: "gift" }));
    s = answer(s, { mode: 0 });
    s = settle(s);
    expect(s.cards[rock].zone).toBe("hand");
    const fish = named(s, 1, "Fish");
    expect(fish).toHaveLength(1);
    expect(fish[0].tapped).toBe(true);
  });

  it("Mirrorform : tes permanents non-terrains deviennent des copies", () => {
    let s = ready();
    take(s, 0, "Island", "battlefield");
    const a = take(s, 0, "Archmage of Runes", "battlefield");
    const b = take(s, 0, "Enduring Curiosity", "battlefield");
    const m = take(s, 0, "Mirrorform", "hand");
    blue(s, 6);
    s = settle(cast(s, m, [card(a)]));
    expect(s.cards[b].copied?.name).toBe("Archmage of Runes");
    expect(power(cards, s, s.cards[b])).toBe(3);
  });

  it("Mission Briefing : un rituel du cimetière jouable ce tour-ci, exilé ensuite", () => {
    let s = ready();
    const yard = take(s, 0, "Flow State", "graveyard");
    const mb = take(s, 0, "Mission Briefing", "hand");
    blue(s, 2);
    s = untilChoice(cast(s, mb));
    // surveillance 2 : on ne met rien au cimetière, puis on choisit Flow State
    let guard = 10;
    while (s.pending?.kind === "choosePermanents" && guard-- > 0) {
      const p = s.pending;
      s = answer(s, { iids: p.options.includes(yard) ? [yard] : p.options.slice(0, p.min) });
    }
    expect(s.cards[yard].playable?.player).toBe(0);
    expect(s.cards[yard].exileInstead).toBe(true);
  });

  it("Katara : marqueur d'expérience en lançant un sort pendant le tour adverse", () => {
    let s = ready();
    take(s, 0, "Katara, Waterbending Master", "battlefield");
    const a = take(s, 0, "Telling Time", "hand");
    s.activePlayer = 1;
    blue(s, 2);
    s = settle(cast(s, a));
    expect(s.players[0].experience).toBe(1);
  });

  it("Theorist's Sanctum : arrive engagé sans Jace ; Empower Jace 2 crée un Jace", () => {
    let s = ready();
    take(s, 0, "Island", "battlefield");
    take(s, 0, "Island", "battlefield");
    const t = take(s, 0, "Theorist's Sanctum", "hand");
    s = enter(s, t);
    expect(s.cards[t].tapped).toBe(true);
    s.cards[t].tapped = false;
    blue(s, 3);
    s = settle(act(s, { type: "activate", player: 0, iid: t, ability: 0, targets: [] } as Action));
    const jace = named(s, 0, "Jace")[0];
    expect(jace?.counters.loyalty).toBe(2);
  });

  it("Ni'Var Science Academy : le mode et la cible se choisissent quand la capacité est mise sur la pile", () => {
    let s = ready();
    for (let i = 0; i < 2; i++) take(s, 0, "Island", "battlefield");
    const elf = theirs(s, "Llanowar Elves");
    s.cards[elf].zone = "battlefield";
    s.players[1].library.splice(s.players[1].library.indexOf(elf), 1);
    s.battlefield.push(elf);
    const n = take(s, 0, "Ni'Var Science Academy", "hand");
    s = enterRaw(s, n);
    expect(s.pending?.kind).toBe("chooseMode");
    expect(s.pending!.player).toBe(0);
    s = answer(s, { mode: 0 });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [card(elf)] } as Action);
    expect(s.stack.at(-1)?.targets).toEqual([card(elf)]);
    s = settle(s);
    expect(hasKeyword(cards, s, s.cards[elf], "Flying")).toBe(true);
    // Mode surveillance : pas de cible. Sans aucune créature, le mode « vol » ne peut pas être choisi (pas de cible) :
    // la surveillance est choisie d'office.
    let t = ready();
    for (let i = 0; i < 2; i++) take(t, 0, "Island", "battlefield");
    const n2 = take(t, 0, "Ni'Var Science Academy", "hand");
    t = enterRaw(t, n2);
    expect(t.stack.at(-1)?.label).toContain("Surveillance 1");
    t = untilChoice(t);
    expect(t.pending?.kind).toBe("choosePermanents");
    expect((t.pending as { key: string }).key).toBe("tlSurveil1");
  });

  it("Theorist's Sanctum : évoquer un Jace (contrôlé ou en main) le fait arriver dégagé, au choix du joueur", () => {
    let s = ready();
    const t = take(s, 0, "Theorist's Sanctum", "hand");
    s = enterRaw(s, t);
    expect(s.cards[t].tapped).toBe(true); // aucun Jace à évoquer
    let u = ready();
    const jace = take(u, 0, "Island", "battlefield");
    u.cards[jace].copied = structuredClone(lookupCard(cards, "Jace, the Mind Sculptor")!);
    const t2 = take(u, 0, "Theorist's Sanctum", "hand");
    u = enterRaw(u, t2);
    expect(u.pending?.kind).toBe("yesNo");
    u = answer(u, { yes: false });
    expect(u.cards[t2].tapped).toBe(true); // « si vous ne le faites pas » : engagé
    let v = ready();
    const hj = take(v, 0, "Island", "hand");
    v.cards[hj].copied = structuredClone(lookupCard(cards, "Jace, the Mind Sculptor")!);
    const t3 = take(v, 0, "Theorist's Sanctum", "hand");
    v = enterRaw(v, t3);
    expect(v.pending?.kind).toBe("yesNo");
    v = answer(v, { yes: true });
    expect(v.cards[t3].tapped).toBe(false);
  });

  it("Ni'Var Science Academy : engagé avec moins de deux autres terrains, surveillance sinon", () => {
    let s = ready();
    const n = take(s, 0, "Ni'Var Science Academy", "hand");
    s = enter(s, n);
    expect(s.cards[n].tapped).toBe(true);
    let t = ready();
    for (let i = 0; i < 2; i++) take(t, 0, "Island", "battlefield");
    const n2 = take(t, 0, "Ni'Var Science Academy", "hand");
    t = enter(t, n2);
    expect(t.cards[n2].tapped).toBe(false);
  });

  it("Vulture : marqueurs +1/+1 et pioche quand des volantes blessent un joueur", () => {
    let s = ready();
    const v = take(s, 0, "Vulture, Feathered Fiend", "battlefield");
    const d = take(s, 0, "Archmage of Runes", "battlefield");
    s.cards[d].grants.push("Flying");
    const before = s.players[0].hand.length;
    s.events.push({ kind: "combatDamagePlayer", iid: v, player: 1, amount: 2 });
    s.events.push({ kind: "combatDamagePlayer", iid: d, player: 1, amount: 3 });
    s = settle(s);
    expect(s.cards[v].counters["+1/+1"]).toBe(1);
    expect(s.cards[d].counters["+1/+1"]).toBe(1);
    expect(s.players[0].hand.length).toBe(before + 1);
  });
});
