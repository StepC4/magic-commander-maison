// IA : choix de couleur (Gauntlet of Power, Painter's Servant), terrains de stockage, rendement décroissant des marqueurs
// (Bristly Bill), Spellskite qui protège Animar. Situations simulées directement, à 4 joueurs, petit budget.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const BUDGET = 100;

/** Partie à 4 joueurs, phase principale d'Alice (commandant donné), mains et champ de bataille vidés. */
function table(commander: string, extra: string[], foeExtra: string[] = []): GameState {
  const deck = { name: "IA", commanders: [commander], cards: [{ name: "Forest", count: 10 }, { name: "Island", count: 10 }, { name: "Mountain", count: 10 }, ...extra.map((name) => ({ name, count: 1 }))] };
  const foeDeck = { name: "Adversaire", commanders: ["Kenrith, the Returned King"], cards: [{ name: "Forest", count: 50 }, ...foeExtra.map((name) => ({ name, count: 1 }))] };
  const list = [{ name: "Alice", deck, ai: true }, ...[1, 2, 3].map((i) => ({ name: `Bob${i}`, deck: foeDeck, ai: true }))];
  let s = createGame(cards, list, "multi", 7);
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

function put(s: GameState, name: string, to: "hand" | "battlefield", owner = 0, counters: Record<string, number> = {}): string {
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[owner];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = owner;
  inst.tapped = false;
  inst.counters = { ...counters };
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Pose un choix de couleur en attente pour Alice et renvoie la couleur que l'IA nomme. */
function namedColor(s: GameState, key: string, iid: string): string {
  s.pending = { kind: "chooseMode", player: 0, prompt: "couleur ?", modes: COLOR_NAMES, key, data: { iid } } as never;
  const a = aiDecide(cards, s, 0, { budgetMs: BUDGET });
  expect(a[0]?.type).toBe("choose");
  return COLOR_NAMES[(a[0] as { mode: number }).mode];
}

describe("IA : choix de couleur", () => {
  it("Gauntlet of Power dans un deck rouge nomme le rouge (plus le blanc)", () => {
    const s = table("Daretti, Scrap Savant", ["Gauntlet of Power"]);
    for (let i = 0; i < 5; i++) put(s, "Mountain", "battlefield");
    const g = put(s, "Gauntlet of Power", "battlefield");
    expect(namedColor(s, "gauntletColor", g)).toBe("Rouge");
  });

  it("Painter's Servant avec Animar nomme le blanc ou le noir", () => {
    const s = table("Animar, Soul of Elements", ["Painter's Servant"]);
    for (let i = 0; i < 3; i++) put(s, "Forest", "battlefield");
    const p = put(s, "Painter's Servant", "battlefield");
    expect(["Blanc", "Noir"]).toContain(namedColor(s, "sprawlColor", p));
  });

  it("Painter's Servant sans Animar suit la couleur du deck", () => {
    const s = table("Daretti, Scrap Savant", ["Painter's Servant"]);
    for (let i = 0; i < 3; i++) put(s, "Mountain", "battlefield");
    const p = put(s, "Painter's Servant", "battlefield");
    expect(namedColor(s, "sprawlColor", p)).toBe("Rouge");
  });
});

describe("IA : terrains de stockage (Vorel)", () => {
  it("engage Rushwood Grove pour un marqueur à la fin du tour du joueur qui la précède", () => {
    const s = table("Vorel of the Hull Clade", ["Rushwood Grove"]);
    const grove = put(s, "Rushwood Grove", "battlefield");
    s.activePlayer = 3;
    s.step = "end";
    s.priority = 0;
    const a = aiDecide(cards, s, 0, { budgetMs: BUDGET });
    expect(a[0]).toMatchObject({ type: "activate", iid: grove });
    let t = run(s, a);
    for (let k = 0; k < 8 && t.stack.length; k++) t = act(t, { type: "pass", player: t.priority });
    expect(t.cards[grove].counters.storage).toBe(1);
  });

  it("paie un sort avec les marqueurs de stockage", () => {
    const s = table("Vorel of the Hull Clade", ["Rushwood Grove", "Sakura-Tribe Elder"]);
    const grove = put(s, "Rushwood Grove", "battlefield", 0, { storage: 3 });
    const elder = put(s, "Sakura-Tribe Elder", "hand");
    let t = s;
    for (let k = 0; k < 6 && t.cards[elder].zone === "hand"; k++) t = run(t, aiDecide(cards, t, whoMustAct(t)!, { budgetMs: BUDGET }));
    expect(t.cards[elder].zone).not.toBe("hand");
    expect(t.cards[grove].counters.storage).toBe(1);
  });
});

describe("IA : Bristly Bill, rendement décroissant", () => {
  it("joue sa carte au lieu de doubler des marqueurs sur des créatures déjà énormes", () => {
    const s = table("Bristly Bill, Spine Sower", ["Endurance", "Llanowar Elves", "Fyndhorn Elves"]);
    for (let i = 0; i < 8; i++) put(s, "Forest", "battlefield");
    const bill = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Bristly Bill, Spine Sower")!;
    put(s, "Bristly Bill, Spine Sower", "battlefield", 0, { "+1/+1": 200 });
    put(s, "Llanowar Elves", "battlefield", 0, { "+1/+1": 200 });
    const endurance = put(s, "Endurance", "hand");
    // Créatures arrivées ce tour-ci : pas d'attaque mortelle (sinon l'IA passe directement au combat).
    for (const c of Object.values(s.cards)) if (c.zone === "battlefield" && c.controller === 0) c.sick = true;
    const a = aiDecide(cards, s, 0, { budgetMs: BUDGET });
    const last = a[a.length - 1];
    expect(last.type === "activate" && last.iid === bill.iid).toBe(false);
    expect(last).toMatchObject({ type: "cast", iid: endurance });
  });

  it("double encore quand ses créatures sont petites", () => {
    const s = table("Bristly Bill, Spine Sower", ["Llanowar Elves"]);
    for (let i = 0; i < 5; i++) put(s, "Forest", "battlefield");
    const bill = put(s, "Bristly Bill, Spine Sower", "battlefield", 0, { "+1/+1": 3 });
    put(s, "Llanowar Elves", "battlefield", 0, { "+1/+1": 3 });
    const a = aiDecide(cards, s, 0, { budgetMs: BUDGET });
    expect(a[a.length - 1]).toMatchObject({ type: "activate", iid: bill });
  });
});

describe("IA : Spellskite protège Animar", () => {
  it("détourne Kenrith's Transformation lancée sur Animar", () => {
    const s = table("Animar, Soul of Elements", ["Spellskite"], ["Kenrith's Transformation"]);
    const animar = put(s, "Animar, Soul of Elements", "battlefield", 0, { "+1/+1": 4 });
    const skite = put(s, "Spellskite", "battlefield");
    for (let i = 0; i < 2; i++) put(s, "Island", "battlefield");
    for (let i = 0; i < 3; i++) put(s, "Forest", "battlefield", 1);
    const kt = put(s, "Kenrith's Transformation", "hand", 1);
    // Tour de Bob1 : il lance l'aura sur Animar.
    s.activePlayer = 1;
    s.priority = 1;
    const forests = s.battlefield.filter((i) => s.cards[i].controller === 1);
    let t = run(s, [
      ...forests.map((iid): Action => ({ type: "tapForMana", player: 1, iid, color: "G" })),
      { type: "cast", player: 1, iid: kt, targets: [{ kind: "card", iid: animar }] },
    ]);
    // Tout le monde joue (IA) jusqu'à la résolution de l'aura.
    for (let k = 0; k < 30 && t.cards[kt].zone === "stack"; k++) {
      const who = whoMustAct(t)!;
      t = run(t, who === 0 ? aiDecide(cards, t, 0, { budgetMs: BUDGET }) : t.pending ? aiDecide(cards, t, who, { budgetMs: BUDGET }) : [{ type: "pass", player: who }]);
    }
    if (process.env.DEBUG_LOG) console.log(t.log.map((l) => l.text).join("\n"));
    expect(t.cards[animar].suppressed).toBeFalsy();
    expect(t.cards[skite].suppressed).toBe(true);
  });
});
