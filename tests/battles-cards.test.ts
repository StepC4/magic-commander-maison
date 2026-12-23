// Les 36 batailles : chacune se lance, résout son effet d'arrivée, puis, vaincue, se lance transformée, sans erreur.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, stackItemSpecs } from "../src/engine/game.ts";
import { cardData, power } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import { createToken, dealDamage, tokenDef } from "../src/engine/ops.ts";
import { abilityList } from "../src/engine/game/abilities.ts";
import { manaAbilities } from "../src/engine/mana.ts";
import { possibleTargets } from "../src/engine/targets.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import type { TargetSpec } from "../src/engine/targets.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const BATTLES = Object.values(cards).filter((c) => c.typeLine.startsWith("Battle")).map((c) => c.name).sort();
const FILLER = ["Memnite", "Llanowar Elves", "Wurmcoil Engine", "Sol Ring", "Lightning Bolt"];

function game(battle: string): GameState {
  const deck = { name: "D", commanders: ["Kenrith, the Returned King"], cards: [{ name: "Plains", count: 30 }, ...FILLER.map((name) => ({ name, count: 2 })), { name: battle, count: 1 }] };
  let s = createGame(cards, [{ name: "A", deck }, { name: "B", deck }, { name: "C", deck }], "multi", 3);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  // Une créature de chaque côté, des cartes au cimetière, pour que les cibles existent.
  for (const p of [0, 1, 2]) {
    for (const name of ["Memnite", "Wurmcoil Engine"]) {
      const c = Object.values(s.cards).find((x) => x.owner === p && x.name === name && x.zone === "library")!;
      s.players[p].library.splice(s.players[p].library.indexOf(c.iid), 1);
      c.zone = "battlefield";
      c.sick = false;
      s.battlefield.push(c.iid);
    }
    for (let k = 0; k < 3; k++) {
      const land = Object.values(s.cards).find((x) => x.owner === p && x.name === "Plains" && x.zone === "library")!;
      s.players[p].library.splice(s.players[p].library.indexOf(land.iid), 1);
      land.zone = "battlefield";
      land.tapped = true;
      s.battlefield.push(land.iid);
    }
    const g = Object.values(s.cards).find((x) => x.owner === p && x.name === "Llanowar Elves" && x.zone === "library")!;
    s.players[p].library.splice(s.players[p].library.indexOf(g.iid), 1);
    g.zone = "graveyard";
    s.players[p].graveyard.push(g.iid);
  }
  return s;
}

function firstTargets(s: GameState, specs: TargetSpec[], player: number, source?: string): Target[] {
  return specs.map((spec) => possibleTargets(s, cards, spec, player, source).find((t) => t.kind !== "player" || t.player !== player) ?? possibleTargets(s, cards, spec, player, source)[0]);
}

function settle(s: GameState): GameState {
  let guard = 80;
  while (guard-- > 0 && s.winner === null) {
    const p = s.pending;
    if (p?.kind === "chooseMode") s = act(s, { type: "choose", player: p.player, mode: 0 });
    else if (p?.kind === "yesNo") s = act(s, { type: "choose", player: p.player, yes: true });
    else if (p?.kind === "triggerTargets") s = act(s, { type: "choose", player: p.player, targets: firstTargets(s, stackItemSpecs(cards, s, p.item), p.player, p.item.source) });
    else if (p?.kind === "spellTargets") s = act(s, { type: "choose", player: p.player, targets: firstTargets(s, scriptFor(cards, cardData(cards, s.cards[p.iid])).spell?.targets ?? [], p.player, p.iid) });
    else if (p?.kind === "choosePermanents" || p?.kind === "search") s = act(s, { type: "choose", player: p.player, iids: p.options.slice(0, Math.max(p.min, Math.min(1, p.max))) });
    else if (p?.kind === "discard") s = act(s, { type: "discard", player: p.player, iids: s.players[p.player].hand.slice(0, p.count) });
    else if (p?.kind === "orderTriggers") s = act(s, { type: "choose", player: p.player, order: p.items.map((i) => i.id) });
    else if (p) throw new Error(`Choix inattendu : ${p.kind}`);
    else if (s.stack.length) s = act(s, { type: "pass", player: s.priority });
    else break;
  }
  return s;
}

describe("Les 36 batailles", () => {
  it("toutes les faces avant et arrière sont gérées", () => {
    const missing: string[] = [];
    for (const name of BATTLES) {
      const card = cards[Object.keys(cards).find((k) => cards[k].name === name)!];
      if (!scriptFor(cards, card).complete) missing.push(name);
      const back = cardData(cards, { iid: "x", name, owner: 0, controller: 0, zone: "battlefield", counters: {}, grants: [], activations: {}, boost: [0, 0], damage: 0, tapped: false, sick: false, transformed: true } as never);
      if (!scriptFor(cards, back).complete) missing.push(back.name);
    }
    expect(missing).toEqual([]);
  });

  for (const name of BATTLES) {
    it(name, () => {
      let s = game(name);
      const iid = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name)!.iid;
      const p = s.players[0];
      p.library.splice(p.library.indexOf(iid), 1);
      p.hand.push(iid);
      s.cards[iid].zone = "hand";
      for (const c of ["W", "U", "B", "R", "G", "W", "U", "B", "R", "G"] as const) s = act(s, { type: "manualMana", player: 0, target: 0, color: c, amount: 1 });
      const card = cardData(cards, s.cards[iid]);
      const x = card.manaCost.includes("{X}") ? 2 : undefined;
      const specs = scriptFor(cards, card).spell?.targets ?? [];
      s = act(s, { type: "cast", player: 0, iid, ...(x ? { x } : {}), ...(specs.length ? { targets: firstTargets(s, specs, 0, iid) } : {}) });
      s = settle(s);
      expect(s.cards[iid].zone).toBe("battlefield");
      expect(s.cards[iid].protector).toBeDefined();
      dealDamage(s, cards, null, { kind: "card", iid }, 20);
      s = act(s, { type: "pass", player: s.priority });
      s = settle(s);
      const after = s.cards[iid];
      if (/Sorcery/.test(card.faces![1].typeLine)) expect(after.zone).toBe("graveyard");
      else {
        expect(after.zone).toBe("battlefield");
        // Lazotep Convert arrive en copie de la créature du cimetière (Llanowar Elves), en Zombie 4/4.
        if (name.endsWith("Lazotep Convert")) expect(cardData(cards, after).typeLine).toContain("Zombie");
        else expect(cardData(cards, after).name).toBe(name.split(" // ")[1]);
      }
    });
  }
});

describe("Faces arrière : détails", () => {
  const put = (s: GameState, name: string, zone: "battlefield" | "hand", transformed = false) => {
    const c = Object.values(s.cards).find((x) => x.owner === 0 && x.zone === "library" && x.name === name) ?? Object.values(s.cards).find((x) => x.owner === 0 && x.zone === "library" && x.name.startsWith(name))!;
    s.players[0].library.splice(s.players[0].library.indexOf(c.iid), 1);
    c.zone = zone;
    if (zone === "hand") s.players[0].hand.push(c.iid);
    else s.battlefield.push(c.iid);
    if (transformed) c.transformed = true;
    c.sick = false;
    return c;
  };

  it("Caetus donne la convocation aux sorts non-créatures de la main", () => {
    const s = game("Invasion of Segovia // Caetus, Sea Tyrant of Segovia");
    put(s, "Invasion of Segovia", "battlefield", true);
    const bolt = put(s, "Lightning Bolt", "hand");
    const elves = put(s, "Llanowar Elves", "hand");
    expect(abilityList(cards, s, bolt).some(({ ab }) => ab.label.startsWith("Convocation"))).toBe(true);
    expect(abilityList(cards, s, elves).some(({ ab }) => ab.label.startsWith("Convocation"))).toBe(false);
  });

  it("Awakened Skyclave produit un mana de n'importe quelle couleur", () => {
    const s = game("Invasion of Zendikar // Awakened Skyclave");
    const c = put(s, "Invasion of Zendikar", "battlefield", true);
    expect(manaAbilities(cardData(cards, c)).length).toBeGreaterThan(0);
  });

  it("Emblème de Teferi : les Chevaliers ont +1/+0", () => {
    const s = game("Invasion of New Phyrexia // Teferi Akosa of Zhalfir");
    s.players[0].emblems = ["siegeTeferi"];
    createToken(s, 0, tokenDef("Knight", "Token Creature — Knight", 2, 2, ["W"], []), 1);
    const knight = Object.values(s.cards).find((c) => c.isToken && c.name === "Knight")!;
    expect(power(cards, s, knight)).toBe(3);
  });

  it("Pyre of the World Tree : défausser un terrain pour 2 blessures", () => {
    let s = game("Invasion of Kaldheim // Pyre of the World Tree");
    const pyre = put(s, "Invasion of Kaldheim", "battlefield", true);
    const plains = put(s, "Plains", "hand");
    const idx = abilityList(cards, s, pyre).findIndex(({ ab }) => ab.label.startsWith("Se défausser"));
    const life = s.players[1].life;
    s = act(s, { type: "activate", player: 0, iid: pyre.iid, ability: idx, targets: [{ kind: "player", player: 1 }], costChoices: [plains.iid] });
    expect(s.cards[plains.iid].zone).toBe("graveyard");
    s = settle(s);
    expect(s.players[1].life).toBe(life - 2);
  });
});
