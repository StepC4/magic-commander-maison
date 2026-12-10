// Lecteur automatique (src/engine/reader.ts) : cartes Scryfall sans script écrit à la main.
import { describe, expect, it } from "vitest";
import base from "../data/cards.json";
import extra from "./fixtures/reader-cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { compileCard } from "../src/engine/compile.ts";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = { ...(base as unknown as CardDb), ...(extra as unknown as CardDb) };
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const card = (name: string) => cards[name.toLowerCase()];

const NAMES = Object.values(extra as unknown as CardDb).map((c) => c.name);
const deck = (commander: string) => ({ name: commander, commanders: [commander], cards: [{ name: "Mountain", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))] });

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: deck("The Ur-Dragon") }, { name: "Bob", deck: deck("The Ur-Dragon") }], "duel", 5);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) p.manaPool = { W: 9, U: 9, B: 9, R: 9, G: 9, C: 9 } as never;
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 30;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

const ofName = (s: GameState, name: string, player: number) => Object.values(s.cards).filter((c) => c.zone === "battlefield" && c.controller === player && c.name === name);

describe("lecteur automatique : ce qu'il reconnaît", () => {
  it("lit entièrement les cartes simples", () => {
    for (const name of ["Volcanic Hammer", "Lich's Caress", "Drag Under", "Hop to It", "Nimble Thopterist", "Hornet Queen", "Putrid Leech", "Sunbeam Spellbomb", "Opt", "Overrun", "Fountain of Renewal", "Ember Hauler"]) {
      expect(compileCard(card(name)).complete, name).toBe(true);
    }
  });

  it("refuse une phrase dont le sens dépend d'une phrase précédente (« It gets… ») : carte à écrire à la main", () => {
    expect(compileCard(card("Spidery Grasp")).complete).toBe(false);
  });

  it("ne touche pas aux cartes qui ont un script écrit à la main", () => {
    // Lightning Bolt est écrit à la main (spells.ts) : le compilateur seul ne la gère pas, et le lecteur ne s'en mêle pas.
    expect(compileCard(card("Lightning Bolt")).complete).toBe(false);
    expect(compileCard(card("Lightning Bolt")).spell).toBeUndefined();
  });
});

describe("lecteur automatique : les cartes jouent leur texte", () => {
  it("Volcanic Hammer inflige 3 blessures au joueur ciblé", () => {
    let s = ready();
    const h = take(s, 0, "Volcanic Hammer", "hand");
    const life = s.players[1].life;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: h, targets: [{ kind: "player", player: 1 }] }));
    expect(s.players[1].life).toBe(life - 3);
  });

  it("Lich's Caress détruit la créature et fait gagner 3 PV ; sans cible valide, rien ne se passe", () => {
    let s = ready();
    const wolf = take(s, 1, "Brazen Wolves", "battlefield");
    const lc = take(s, 0, "Lich's Caress", "hand");
    const life = s.players[0].life;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: lc, targets: [{ kind: "card", iid: wolf }] }));
    expect(s.cards[wolf].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(life + 3);

    let t = ready();
    const wolf2 = take(t, 1, "Brazen Wolves", "battlefield");
    const lc2 = take(t, 0, "Lich's Caress", "hand");
    t = act(t, { type: "cast", player: 0, iid: lc2, targets: [{ kind: "card", iid: wolf2 }] });
    // La cible quitte le champ de bataille avant la résolution.
    t.battlefield.splice(t.battlefield.indexOf(wolf2), 1);
    t.cards[wolf2].zone = "hand";
    t.players[1].hand.push(wolf2);
    const life2 = t.players[0].life;
    t = resolveAll(t);
    expect(t.players[0].life).toBe(life2);
  });

  it("Drag Under renvoie la créature en main et fait piocher", () => {
    let s = ready();
    const wolf = take(s, 1, "Brazen Wolves", "battlefield");
    const d = take(s, 0, "Drag Under", "hand");
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: d, targets: [{ kind: "card", iid: wolf }] }));
    expect(s.cards[wolf].zone).toBe("hand");
    expect(s.players[0].hand.length).toBe(hand); // -1 (le sort) +1 (pioche)
  });

  it("Hop to It crée trois Lapins 1/1 blancs", () => {
    let s = ready();
    const h = take(s, 0, "Hop to It", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: h }));
    const rabbits = ofName(s, "Rabbit", 0);
    expect(rabbits).toHaveLength(3);
    expect(power(cards, s, rabbits[0])).toBe(1);
    expect(toughness(cards, s, rabbits[0])).toBe(1);
  });

  it("Hornet Queen : à l'arrivée, quatre Insectes 1/1 vol et contact mortel", () => {
    let s = ready();
    const q = take(s, 0, "Hornet Queen", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: q }));
    s = resolveAll(s);
    const insects = ofName(s, "Insect", 0);
    expect(insects).toHaveLength(4);
    expect(hasKeyword(cards, s, insects[0], "Flying")).toBe(true);
    expect(hasKeyword(cards, s, insects[0], "Deathtouch")).toBe(true);
  });

  it("Putrid Leech : payer 2 PV pour +2/+2, une seule fois par tour", () => {
    let s = ready();
    const l = take(s, 0, "Putrid Leech", "battlefield");
    const life = s.players[0].life;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: l, ability: 0 }));
    expect(s.players[0].life).toBe(life - 2);
    expect(power(cards, s, s.cards[l])).toBe(4);
    expect(() => act(s, { type: "activate", player: 0, iid: l, ability: 0 })).toThrow();
  });

  it("Ember Hauler : se sacrifier pour infliger 2 blessures", () => {
    let s = ready();
    const e = take(s, 0, "Ember Hauler", "battlefield");
    const life = s.players[1].life;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: e, ability: 0, targets: [{ kind: "player", player: 1 }] }));
    expect(s.cards[e].zone).toBe("graveyard");
    expect(s.players[1].life).toBe(life - 2);
  });

  it("Opt : regard 1, puis pioche (dans cet ordre)", () => {
    let s = ready();
    const o = take(s, 0, "Opt", "hand");
    const top = s.players[0].library[0];
    s = resolveAll(act(s, { type: "cast", player: 0, iid: o }));
    expect(s.pending?.kind).toBe("choosePermanents");
    // La carte regardée va au-dessous : on pioche donc la suivante.
    const next = s.players[0].library[1];
    s = act(s, { type: "choose", player: 0, iids: [top] });
    expect(s.players[0].hand).toContain(next);
    expect(s.players[0].hand).not.toContain(top);
  });

  it("Overrun : tes créatures gagnent +3/+3 et le piétinement", () => {
    let s = ready();
    const w = take(s, 0, "Brazen Wolves", "battlefield");
    const foe = take(s, 1, "Tattered Mummy", "battlefield");
    const o = take(s, 0, "Overrun", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: o }));
    expect(power(cards, s, s.cards[w])).toBe(5);
    expect(hasKeyword(cards, s, s.cards[w], "Trample")).toBe(true);
    expect(power(cards, s, s.cards[foe])).toBe(1);
  });

  it("Brotherhood Patriarch : en mourant, chaque adversaire perd 2 PV et tu en gagnes 2", () => {
    let s = ready();
    const p = take(s, 0, "Brotherhood Patriarch", "battlefield");
    const t = take(s, 1, "Throttle", "hand");
    const [a, b] = [s.players[0].life, s.players[1].life];
    s.priority = 1;
    s = resolveAll(act(s, { type: "cast", player: 1, iid: t, targets: [{ kind: "card", iid: p }] }));
    s = resolveAll(s);
    expect(s.cards[p].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(a + 2);
    expect(s.players[1].life).toBe(b - 2);
  });

  it("False Summoning contrecarre un sort de créature", () => {
    let s = ready();
    const q = take(s, 0, "Hornet Queen", "hand");
    s = act(s, { type: "cast", player: 0, iid: q });
    s = act(s, { type: "pass", player: 0 });
    expect(s.priority).toBe(1);
    const f = take(s, 1, "False Summoning", "hand");
    s = act(s, { type: "cast", player: 1, iid: f, targets: [{ kind: "card", iid: q }] });
    s = resolveAll(s);
    expect(s.cards[q].zone).toBe("graveyard");
  });
});
