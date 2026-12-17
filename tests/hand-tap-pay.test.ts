// Paiement au clic de la convocation / improvisation (table) : engager un permanent paie le sort, sans menu.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, planAutoTap, activatedAbilities } from "../src/engine/game.ts";
import { handTapAbility, tapToPayChoices, reservedFor, canTapToPay } from "../src/engine/handTapPay.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const foe = (name: string) => ({ name, commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] });

/** Partie à quatre, phase principale d'Alice (Sai), mains et champ de bataille vidés. */
function table(extra: string[], seed = 7): GameState {
  const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 30 }, ...extra.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "Alice", deck, ai: true }, { name: "Bob", deck: foe("Bob"), ai: true }, { name: "Carl", deck: foe("Carl"), ai: true }, { name: "Dana", deck: foe("Dana"), ai: true }], "multi", seed);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 200;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const iid of p.hand) {
      s.cards[iid].zone = "library";
      p.library.push(iid);
    }
    p.hand = [];
  }
  for (const iid of [...s.battlefield]) {
    s.cards[iid].zone = "library";
    s.players[s.cards[iid].owner].library.push(iid);
  }
  s.battlefield = [];
  s.players[0].landsPlayed = 1;
  return s;
}

function put(s: GameState, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = 0;
  inst.tapped = false;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}


/** Ce que fait la table à chaque clic sur un permanent pendant le paiement. */
function tapToPay(s: GameState, spell: string, perm: string): GameState {
  expect(canTapToPay(cards, s, 0, s.cards[spell], s.cards[perm])).toBe(true);
  return act(s, { type: "activate", player: 0, iid: spell, ability: handTapAbility(cards, s, s.cards[spell]), targets: [], x: 0, costChoices: [perm] });
}

describe("Paiement au clic : convocation et improvisation", () => {
  it("convocation (Chief Engineer) : trois créatures engagées paient Scrap Trawler, sans terrain", () => {
    let s = table(["Chief Engineer", "Ornithopter", "Memnite", "Scrap Trawler"]);
    const eng = put(s, "Chief Engineer", "battlefield");
    const orni = put(s, "Ornithopter", "battlefield");
    const mem = put(s, "Memnite", "battlefield");
    const island = put(s, "Island", "battlefield");
    const trawler = put(s, "Scrap Trawler", "hand");
    expect(handTapAbility(cards, s, s.cards[trawler])).toBeGreaterThanOrEqual(0);
    // L'île n'est pas une créature : on ne peut pas l'engager pour convoquer.
    expect(tapToPayChoices(cards, s, 0, s.cards[trawler]).sort()).toEqual([eng, orni, mem].sort());
    s = tapToPay(s, trawler, orni);
    expect(s.cards[orni].tapped).toBe(true);
    expect(reservedFor(s, 0, trawler)).toBe(1);
    s = tapToPay(s, trawler, mem);
    expect(planAutoTap(cards, s, 0, trawler)).not.toEqual([]); // il manque encore 1
    expect(canTapToPay(cards, s, 0, s.cards[trawler], s.cards[mem])).toBe(false); // déjà engagée
    s = tapToPay(s, trawler, eng);
    expect(planAutoTap(cards, s, 0, trawler)).toEqual([]); // tout est payé : la table lance d'elle-même
    s = act(s, { type: "cast", player: 0, iid: trawler, x: 0, targets: [] });
    expect(s.cards[trawler].zone).toBe("stack");
    expect(s.cards[island].tapped).toBe(false);
  });

  it("improvisation (Whir of Invention) : les artefacts paient X, le reste avec les terrains", () => {
    let s = table(["Whir of Invention", "Ornithopter", "Memnite", "Sol Ring"]);
    const orni = put(s, "Ornithopter", "battlefield");
    const mem = put(s, "Memnite", "battlefield");
    put(s, "Island", "battlefield");
    put(s, "Island", "battlefield");
    put(s, "Island", "battlefield");
    const whir = put(s, "Whir of Invention", "hand");
    const ab = activatedAbilities(cards, s, s.cards[whir])[handTapAbility(cards, s, s.cards[whir])];
    expect(ab.label).toMatch(/^Improvisation/);
    s = tapToPay(s, whir, orni);
    s = tapToPay(s, whir, mem);
    // {X}{U}{U}{U} avec X = 2 : les deux artefacts paient X, les trois îles le reste.
    const plan = planAutoTap(cards, s, 0, whir, 2);
    expect(plan?.length).toBe(3);
    for (const t of plan!) s = act(s, { type: "tapForMana", player: 0, iid: t.iid, color: t.color });
    s = act(s, { type: "cast", player: 0, iid: whir, x: 2, targets: [] });
    expect(s.cards[whir].zone).toBe("stack");
  });

  it("rien à engager pour un sort sans convocation", () => {
    const s = table(["Memnite", "Scrap Trawler"]);
    put(s, "Memnite", "battlefield");
    const trawler = put(s, "Scrap Trawler", "hand");
    expect(handTapAbility(cards, s, s.cards[trawler])).toBe(-1);
    expect(tapToPayChoices(cards, s, 0, s.cards[trawler])).toEqual([]);
  });
});

describe("Engager N d'un coup", () => {
  it("prend d'abord les permanents qui ne produisent pas de mana", async () => {
    const { pickToPay, stillToPay } = await import("../src/engine/handTapPay.ts");
    const s = table(["Chief Engineer", "Ornithopter", "Memnite", "Scrap Trawler", "Llanowar Elves"]);
    const elves = put(s, "Llanowar Elves", "battlefield");
    put(s, "Chief Engineer", "battlefield");
    put(s, "Ornithopter", "battlefield");
    put(s, "Memnite", "battlefield");
    const trawler = put(s, "Scrap Trawler", "hand");
    expect(stillToPay(cards, s, 0, s.cards[trawler])).toBe(3);
    const picked = pickToPay(cards, s, 0, s.cards[trawler], 3);
    expect(picked).toHaveLength(3);
    expect(picked).not.toContain(elves);
  });
});
