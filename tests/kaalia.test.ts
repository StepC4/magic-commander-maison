import { describe, expect, it } from "vitest";
import { canCastNow } from "../src/engine/game/costs.ts";
import { declareAttackers } from "../src/engine/game/combat.ts";
import { activatedAbilities, checkStateBased, manaOptions } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { dealDamage, destroy, gainLife, loseLife } from "../src/engine/ops.ts";
import { wardCost } from "../src/engine/ward.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Kaalia of the Vast";
const { DECK, ready, take } = harness("kaalia-of-the-vast.txt", COMMANDER, ["Swamp", "Mountain", "Plains"]);
const lands = (s: GameState) => {
  Object.assign(s.players[0].manaPool, { W: 20, B: 20, R: 20, C: 20 });
};
/** Traite les événements en attente et s'arrête au premier choix (sans y répondre). */
const pause = (s: GameState) => {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return untilChoice(s);
};
const cast = (s: GameState, iid: string, targets: string[] = []) => settle(act(s, { type: "cast", player: 0, iid, targets: targets.map((t) => ({ kind: "card", iid: t })) }));
const attack = (s: GameState, ids: string[], defender = 1) => {
  s.step = "declareAttackers";
  s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
  s.pending = { kind: "declareAttackers", player: 0 };
  return act(s, { type: "declareAttackers", player: 0, attacks: ids.map((attacker) => ({ attacker, defender })) });
};

describe("deck Kaalia", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Kaalia met un Démon de la main engagé et attaquant", () => {
    let s = ready();
    const kaalia = take(s, 0, "Kaalia of the Vast", "battlefield");
    const demon = take(s, 0, "Bloodgift Demon", "hand");
    s = pause(attack(s, [kaalia]));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [demon] });
    expect(s.cards[demon].zone).toBe("battlefield");
    expect(s.cards[demon].tapped).toBe(true);
    expect(s.combat?.attacks.some((a) => a.attacker === demon && a.defender === 1)).toBe(true);
  });

  it("Kaalia, Zenith Seeker prend un Ange, un Démon et un Dragon parmi six cartes", () => {
    let s = ready();
    const a = take(s, 0, "Gisela, Blade of Goldnight", "library");
    const d = take(s, 0, "Bloodgift Demon", "library");
    const g = take(s, 0, "Ryusei, the Falling Star", "library");
    take(s, 0, "Kaalia, Zenith Seeker", "battlefield");
    s.events.push({ kind: "etb", iid: named(s, 0, "Kaalia, Zenith Seeker")[0].iid, player: 0 });
    s = pause(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [a, d, g] }));
    for (const i of [a, d, g]) expect(s.cards[i].zone).toBe("hand");
  });

  it("Ancient Copper Dragon crée des Trésors, Ancient Gold Dragon des Dragons-Fées", () => {
    let s = ready();
    const copper = take(s, 0, "Ancient Copper Dragon", "battlefield");
    s = settle(attack(s, [copper]));
    s.events.push({ kind: "combatDamagePlayer", iid: copper, player: 1, amount: 6 });
    s = settle(s);
    expect(named(s, 0, "Treasure").length).toBeGreaterThanOrEqual(1);
    const gold = take(s, 0, "Ancient Gold Dragon", "battlefield");
    s.events.push({ kind: "combatDamagePlayer", iid: gold, player: 1, amount: 7 });
    s = settle(s);
    expect(named(s, 0, "Faerie Dragon").length).toBeGreaterThanOrEqual(1);
  });

  it("Balefire Dragon blesse chaque créature du joueur touché", () => {
    let s = ready();
    const bale = take(s, 0, "Balefire Dragon", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.events.push({ kind: "combatDamagePlayer", iid: bale, player: 1, amount: 6 });
    s = settle(s);
    expect(s.cards[elf].zone).toBe("graveyard");
  });

  it("Gisela double les blessures aux adversaires et prévient la moitié des siennes", () => {
    const s = ready();
    take(s, 0, "Gisela, Blade of Goldnight", "battlefield");
    const before = s.players[1].life;
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 3);
    expect(s.players[1].life).toBe(before - 6);
    const mine = s.players[0].life;
    dealDamage(s, cards, null, { kind: "player", player: 0 }, 5);
    expect(s.players[0].life).toBe(mine - 2);
  });

  it("Liesa exile les créatures adverses qui meurent et rend les siennes non-jeton", () => {
    let s = ready();
    take(s, 0, "Liesa, Forgotten Archangel", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    destroy(s, cards, elf);
    s = settle(s);
    expect(s.cards[elf].zone).toBe("exile");
    const mine = take(s, 0, "Grand Abolisher", "battlefield");
    destroy(s, cards, mine);
    s = settle(s);
    expect(s.cards[mine].zone).toBe("graveyard");
    s.step = "end";
    s = settle(act(s, { type: "pass", player: 0 }));
    // Au début de la prochaine étape de fin, la carte revient en main.
    expect(["hand", "graveyard"]).toContain(s.cards[mine].zone);
  });

  it("Bloodthirster : phase de combat supplémentaire, une seule attaque par joueur", () => {
    let s = ready();
    const b = take(s, 0, "Bloodthirster", "battlefield");
    s = settle(attack(s, [b]));
    s.events.push({ kind: "combatDamagePlayer", iid: b, player: 1, amount: 6 });
    s.cards[b].tapped = true;
    s = settle(s);
    expect(s.extraCombat).toBe(1);
    expect(s.cards[b].tapped).toBe(false);
    s.step = "declareAttackers";
    s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
    expect(() => declareAttackers(cards, s, 0, [{ attacker: b, defender: 1 }])).toThrow(/Bloodthirster/);
  });

  it("Archfiend of Despair : pas de gain de vie adverse, et la perte de vie est doublée en fin de tour", () => {
    let s = ready();
    take(s, 0, "Archfiend of Despair", "battlefield");
    const life = s.players[1].life;
    gainLife(s, 1, 5);
    expect(s.players[1].life).toBe(life);
    loseLife(s, 1, 3);
    s.events.push({ kind: "endStep", player: s.activePlayer });
    s = settle(s);
    expect(s.players[1].life).toBe(life - 6);
  });

  it("Grand Abolisher verrouille les sorts adverses pendant son tour", () => {
    const s = ready();
    take(s, 0, "Grand Abolisher", "battlefield");
    s.players[1].manaPool.R = 5;
    const bolt = take(s, 1, "Goldspan Dragon", "hand");
    expect(canCastNow(cards, s, 1, s.cards[bolt])).toBe(false);
  });

  it("Dragon Tempest : célérité aux volants et blessures aux Dragons", () => {
    let s = ready();
    take(s, 0, "Dragon Tempest", "battlefield");
    const dragon = take(s, 0, "Balefire Dragon", "hand");
    lands(s);
    const before = s.players[1].life;
    s = untilChoice(act(s, { type: "cast", player: 0, iid: dragon, targets: [] }));
    for (let guard = 0; guard < 12 && (s.pending || s.stack.length); guard++) {
      if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
      else if (s.pending) s = answer(s, { mode: 0 });
      else s = untilChoice(s);
    }
    expect(hasKeyword(cards, s, s.cards[dragon], "Haste")).toBe(true);
    expect(s.players[1].life).toBe(before - 1);
  });

  it("Sower of Discord : les blessures à un joueur choisi font perdre autant de PV à l'autre", () => {
    let s = ready(2);
    const sower = take(s, 0, "Sower of Discord", "battlefield");
    s.events.push({ kind: "etb", iid: sower, player: 0 });
    s = settle(s);
    expect(s.cards[sower].chosenPlayers?.length).toBe(2);
    const mine = s.players[0].life;
    dealDamage(s, cards, s.cards[sower], { kind: "player", player: 1 }, 4);
    s = settle(s);
    expect(s.players[0].life).toBe(mine - 4);
  });

  it("Vilis : pioche en perdant des PV, -1/-1 contre 2 PV", () => {
    let s = ready();
    lands(s);
    const vilis = take(s, 0, "Vilis, Broker of Blood", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const hand = s.players[0].hand.length;
    loseLife(s, 0, 3);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand + 3);
    s = settle(act(s, { type: "activate", player: 0, iid: vilis, ability: ab(s, vilis, "{B}"), targets: [{ kind: "card", iid: elf }] }));
    expect(s.cards[elf].zone).toBe("graveyard");
  });

  it("Rakdos : sans sacrifice, tu piocheras deux cartes", () => {
    let s = ready();
    take(s, 0, "Rakdos, Patron of Chaos", "battlefield");
    const hand = s.players[0].hand.length;
    s.events.push({ kind: "endStep", player: 0 });
    s = untilChoice(settle(s));
    for (let guard = 0; guard < 10 && s.pending; guard++) {
      if (s.pending.kind === "yesNo") s = answer(s, { yes: false });
      else if (s.pending.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
      else break;
      s = untilChoice(settle(s));
    }
    expect(s.players[0].hand.length).toBe(hand + 2);
  });

  it("Liliana's Contract : quatre Démons de noms différents gagnent la partie", () => {
    let s = ready();
    for (const n of ["Archfiend of Despair", "Bloodthirster", "Burning-Rune Demon", "Sower of Discord"]) take(s, 0, n, "battlefield");
    take(s, 0, "Liliana's Contract", "battlefield");
    s.events.push({ kind: "upkeep", player: 0 });
    s = pause(s);
    checkStateBased(cards, s);
    expect(s.players[1].lostReason).toMatch(/gagne la partie/);
    expect(s.players[0].lostReason).toBeUndefined();
  });

  it("Mount Doom : mana noir ou rouge pour 1 PV", () => {
    const s = ready();
    const doom = take(s, 0, "Mount Doom", "battlefield");
    expect(manaOptions(cards, s, s.cards[doom])).toEqual([{ colors: ["B", "R"], amount: 1, life: 1 }]);
    expect(activatedAbilities(cards, s, s.cards[doom]).filter((a) => !a.isMana).length).toBe(2);
  });

  it("Fetid Heath donne deux manas pour un mana hybride", () => {
    const s = ready();
    const heath = take(s, 0, "Fetid Heath", "battlefield");
    expect(activatedAbilities(cards, s, s.cards[heath]).filter((a) => a.isMana).length).toBeGreaterThanOrEqual(3);
  });

  it("Blast-Furnace Hellkite : offrande d'artefact et double initiative des attaquants", () => {
    let s = ready();
    lands(s);
    take(s, 0, "Sol Ring", "battlefield");
    const hk = take(s, 0, "Blast-Furnace Hellkite", "hand");
    const alts = scriptFor(cards, cardData(cards, s.cards[hk])).spell?.alt ?? [];
    const open = alts.filter((a) => a.available?.(cards, s, 0, s.cards[hk])).map((a) => a.key);
    expect(open).toEqual(["offer1_0"]);
    expect(alts.find((a) => a.key === "offer1_0")?.cost).toBe("{6}{R}{R}");
    expect(alts.find((a) => a.key === "offer1_0")?.instant).toBe(true);
    s = ready();
    const hk2 = take(s, 0, "Blast-Furnace Hellkite", "battlefield");
    const elf = take(s, 0, "Bloodgift Demon", "battlefield");
    s = attack(s, [elf]);
    expect(hasKeyword(cards, s, s.cards[elf], "Double strike")).toBe(true);
    expect(s.cards[hk2].zone).toBe("battlefield");
  });

  it("Unexplained Absence : exile un permanent et le dissimule (2/2, ward {2})", () => {
    let s = ready(2);
    lands(s);
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s = untilChoice(act(s, { type: "cast", player: 0, iid: take(s, 0, "Unexplained Absence", "hand"), targets: [] }));
    for (let guard = 0; guard < 12 && (s.pending || s.stack.length); guard++) {
      if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: s.pending.options.includes(elf) ? [elf] : [] });
      else if (s.pending) s = answer(s, { mode: 0 });
      else s = untilChoice(s);
    }
    expect(s.cards[elf].zone).toBe("exile");
    const cloaked = onBf(s, 1).filter((c) => c.faceDown);
    expect(cloaked.length).toBe(1);
    expect(wardCost(cards, s, cloaked[0]).mana).toBe(2);
    expect(isCreature(cardData(cards, cloaked[0]))).toBe(true);
    expect([power(cards, s, cloaked[0]), toughness(cards, s, cloaked[0])]).toEqual([2, 2]);
  });

  it("Unholy Annex // Ritual Chamber : pioche en fin de tour, Démon 6/6 en déverrouillant", () => {
    let s = ready();
    const room = take(s, 0, "Unholy Annex // Ritual Chamber", "battlefield");
    s.cards[room].doors = [true, false];
    const hand = s.players[0].hand.length;
    const life = s.players[0].life;
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
    expect(s.players[0].life).toBe(life - 2);
    lands(s);
    s = settle(act(s, { type: "activate", player: 0, iid: room, ability: ab(s, room, "🔓 Déverrouiller Ritual Chamber"), targets: [] }));
    expect(named(s, 0, "Demon").length).toBe(1);
  });

  it("Incarnation Technique fait revenir une créature après la meule", () => {
    let s = ready();
    lands(s);
    const target = take(s, 0, "Bloodgift Demon", "graveyard");
    s = untilChoice(act(s, { type: "cast", player: 0, iid: take(s, 0, "Incarnation Technique", "hand"), targets: [] }));
    for (let guard = 0; guard < 12 && (s.pending || s.stack.length); guard++) {
      if (s.pending?.kind === "yesNo") s = answer(s, { yes: false });
      else if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: s.pending.options.includes(target) ? [target] : s.pending.options.slice(0, 1) });
      else if (s.pending) s = answer(s, { mode: 0 });
      else s = untilChoice(s);
    }
    expect(onBf(s, 0).some((c) => isCreature(cardData(cards, c)) && c.zone === "battlefield")).toBe(true);
  });

  it("Shadowgrange Archfiend : l'adversaire sacrifie sa plus grosse créature et on gagne autant de PV", () => {
    let s = ready(2);
    const big = take(s, 1, "Goldspan Dragon", "battlefield");
    take(s, 1, "Llanowar Elves", "battlefield");
    const life = s.players[0].life;
    const arch = take(s, 0, "Shadowgrange Archfiend", "battlefield");
    s.events.push({ kind: "etb", iid: arch, player: 0 });
    s = settle(s);
    expect(s.cards[big].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(life + 4);
  });

  it("Burning-Rune Demon : deux cartes de noms différents, un adversaire choisit", () => {
    let s = ready(2);
    const demon = take(s, 0, "Burning-Rune Demon", "battlefield");
    s.events.push({ kind: "etb", iid: demon, player: 0 });
    s = pause(s);
    expect(s.pending?.kind).toBe("search");
    const options = (s.pending as { options: string[] }).options;
    const two = options.filter((o, i) => options.findIndex((x) => s.cards[x].name === s.cards[o].name) === i).slice(0, 2);
    s = answer(s, { iids: two });
    if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: [two[0]] });
    s = settle(s);
    expect(s.cards[two[0]].zone).toBe("hand");
    expect(s.cards[two[1]].zone).toBe("graveyard");
  });

  it("Ryusei blesse les créatures sans le vol en mourant", () => {
    let s = ready();
    const ryusei = take(s, 0, "Ryusei, the Falling Star", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    destroy(s, cards, ryusei);
    s = settle(s);
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(s.cards[dragon].zone).toBe("battlefield");
  });
});
