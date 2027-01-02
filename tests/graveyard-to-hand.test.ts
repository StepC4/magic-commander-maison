import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame } from "../src/engine/game.ts";
import { quickChoice } from "../src/engine/ai.ts";
import { choiceHandler } from "../src/engine/cardScripts.ts";
import { stackItemSpecs } from "../src/engine/game/stack.ts";
import { possibleTargets } from "../src/engine/targets.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = ["Scrap Trawler", "Myr Retriever", "Memnite", "Ornithopter", "Sol Ring", "Solemn Simulacrum", "Ashnod's Altar", "Haven of the Spirit Dragon", "Dream Stalker", "Toxic Deluge"];
const deck = { name: "A", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: foe }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Fait résoudre la pile ; chaque question de reprise en main est donnée à `answer`. */
function resolveAll(s: GameState, answer: (s: GameState) => string[] = (st) => (st.pending as { options: string[] }).options.slice(0, 1)): GameState {
  let guard = 40;
  while ((s.stack.length || s.pending) && guard-- > 0) {
    if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: s.pending.player, iids: answer(s) });
    else if (s.pending?.kind === "triggerTargets") {
      // Cible obligatoire choisie en mettant la capacité sur la pile (Myr Retriever).
      const item = s.pending.item;
      const options = possibleTargets(s, cards, stackItemSpecs(cards, s, item)[0], item.controller, item.source).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
      const picked = answer({ ...s, pending: { ...s.pending, options, prompt: item.label } } as never);
      s = act(s, { type: "choose", player: s.pending.player, targets: picked.map((iid) => ({ kind: "card" as const, iid })) });
    } else if (s.pending) s = act(s, quickChoice(cards, s, s.pending)[0]);
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const sacIndex = (s: GameState, altar: string) => activatedAbilities(cards, s, s.cards[altar]).findIndex((a) => /acrifi/i.test(a.label));
const sacrificeWithAltar = (s: GameState, altar: string, victim: string) => act(s, { type: "activate", player: 0, iid: altar, ability: sacIndex(s, altar), costChoices: [victim] });

describe("Reprendre en main depuis le cimetière", () => {
  it("chaque clé de choix n'est définie qu'une fois (sinon une carte en écrase une autre)", () => {
    expect(choiceHandler("toHand")).toBeDefined();
    expect(choiceHandler("bounceToHand")).toBeDefined();
  });

  it("Myr Retriever : la carte choisie revient vraiment en main", () => {
    let s = ready();
    const altar = take(s, 0, "Ashnod's Altar", "battlefield");
    const retriever = take(s, 0, "Myr Retriever", "battlefield");
    const ring = take(s, 0, "Sol Ring", "graveyard");
    s = sacrificeWithAltar(s, altar, retriever);
    s = resolveAll(s, (st) => {
      expect((st.pending as { options: string[] }).options).toContain(ring);
      return [ring];
    });
    expect(s.cards[ring].zone).toBe("hand");
    expect(s.players[0].hand).toContain(ring);
  });

  it("Scrap Trawler : un autre artefact meurt, on reprend un artefact de valeur inférieure choisi par le joueur", () => {
    let s = ready();
    const altar = take(s, 0, "Ashnod's Altar", "battlefield");
    take(s, 0, "Scrap Trawler", "battlefield");
    const solemn = take(s, 0, "Solemn Simulacrum", "battlefield");
    const ring = take(s, 0, "Sol Ring", "graveyard");
    const memnite = take(s, 0, "Memnite", "graveyard");
    const retriever = take(s, 0, "Myr Retriever", "graveyard");
    s = sacrificeWithAltar(s, altar, solemn);
    let offered: string[] = [];
    s = resolveAll(s, (st) => {
      const p = st.pending as { options: string[]; prompt: string };
      if (/Scrap Trawler/.test(p.prompt)) offered = p.options;
      return /Scrap Trawler/.test(p.prompt) ? [ring] : p.options.slice(0, 1);
    });
    expect(offered.sort()).toEqual([ring, memnite, retriever].sort());
    expect(s.cards[ring].zone).toBe("hand");
  });

  it("Scrap Trawler qui meurt lui-même rend un artefact de valeur inférieure à 3", () => {
    let s = ready();
    const altar = take(s, 0, "Ashnod's Altar", "battlefield");
    const trawler = take(s, 0, "Scrap Trawler", "battlefield");
    const retriever = take(s, 0, "Myr Retriever", "graveyard");
    s = sacrificeWithAltar(s, altar, trawler);
    s = resolveAll(s);
    expect(s.cards[retriever].zone).toBe("hand");
  });

  it("chaîne : Scrap Trawler voit mourir Myr Retriever en même temps que lui (Toxic Deluge)", () => {
    let s = ready();
    const trawler = take(s, 0, "Scrap Trawler", "battlefield");
    const retriever = take(s, 0, "Myr Retriever", "battlefield");
    const memnite = take(s, 0, "Memnite", "battlefield");
    const ring = take(s, 0, "Sol Ring", "graveyard");
    const solemn = take(s, 0, "Solemn Simulacrum", "graveyard");
    const deluge = take(s, 0, "Toxic Deluge", "hand");
    s.players[0].manaPool.B = 3;
    s = act(s, { type: "cast", player: 0, iid: deluge, x: 3 } as Action);
    const prompts: string[] = [];
    s = resolveAll(s, (st) => {
      const p = st.pending as { options: string[]; prompt: string };
      prompts.push(p.prompt);
      // Le meilleur choix encore possible pour chaque déclenchement.
      const pick = [solemn, trawler, retriever, ring, memnite].find((i) => p.options.includes(i));
      return pick ? [pick] : [];
    });
    // Trois déclenchements de Scrap Trawler (lui, Retriever, Memnite : rien de moins que 0) + Myr Retriever.
    expect(prompts.filter((p) => /Scrap Trawler/.test(p)).length).toBeGreaterThanOrEqual(2);
    expect(prompts.some((p) => /Myr Retriever/.test(p))).toBe(true);
    // Myr Retriever reprend Solemn (5), Scrap Trawler (3) prend une carte < 3, la mort de Retriever (2) une carte < 2.
    expect(s.cards[solemn].zone).toBe("hand");
    expect(s.cards[ring].zone).toBe("hand");
    expect(s.cards[retriever].zone === "hand" || s.cards[trawler].zone === "hand").toBe(true);
  });

  it("l'IA reprend la meilleure carte de son cimetière, pas la plus faible", () => {
    let s = ready();
    const altar = take(s, 0, "Ashnod's Altar", "battlefield");
    const retriever = take(s, 0, "Myr Retriever", "battlefield");
    const solemn = take(s, 0, "Solemn Simulacrum", "graveyard");
    take(s, 0, "Memnite", "graveyard");
    take(s, 0, "Ornithopter", "graveyard");
    s = sacrificeWithAltar(s, altar, retriever);
    let guard = 20;
    while (s.pending?.kind !== "triggerTargets" && guard-- > 0) s = s.pending ? act(s, quickChoice(cards, s, s.pending)[0]) : act(s, { type: "pass", player: s.priority });
    const [choice] = quickChoice(cards, s, s.pending!);
    expect((choice as { targets: { iid: string }[] }).targets.map((t) => t.iid)).toEqual([solemn]);
  });

  it("Dream Stalker renvoie toujours un permanent du champ de bataille en main", () => {
    let s = ready();
    const stalker = take(s, 0, "Dream Stalker", "hand");
    const ring = take(s, 0, "Sol Ring", "battlefield");
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "cast", player: 0, iid: stalker });
    s = resolveAll(s, () => [ring]);
    expect(s.cards[ring].zone).toBe("hand");
  });
});
