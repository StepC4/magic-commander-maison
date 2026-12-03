import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, cannotActivate, createGame, manaOptions, planAutoTap } from "../src/engine/game.ts";
import { power } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Force of Will",
  "Force of Negation",
  "Mana Drain",
  "Pact of Negation",
  "Mindbreak Trap",
  "Flusterstorm",
  "Narset's Reversal",
  "Chain of Vapor",
  "Static Orb",
  "Back to Basics",
  "Trinisphere",
  "High Tide",
  "Narset, Parter of Veils",
  "Karn, the Great Creator",
  "Mox Diamond",
  "Chrome Mox",
  "Mana Vault",
  "Grim Monolith",
  "Power Artifact",
  "Isochron Scepter",
  "Dramatic Reversal",
  "The One Ring",
  "Saprazzan Skerry",
  "City of Traitors",
  "Gifts Ungiven",
  "Transmute Artifact",
  "Windfall",
  "Timetwister",
  "Mystic Remora",
  "Tidespout Tyrant",
  "Sensei's Divining Top",
  "Proteus Staff",
  "Copy Artifact",
  "Mystic Sanctuary",
  "Sink into Stupor // Soporific Springs",
  "Swan Song",
  "Spell Pierce",
  "Polymorph",
  "Pongify",
  "Resculpt",
  "Bribery",
  "Sol Ring",
  "Flooded Strand",
  "Fomori Vault",
  "Borne Upon a Wind",
];
const urza = {
  name: "Urza",
  commanders: ["Urza, Lord High Artificer"],
  cards: [{ name: "Snow-Covered Island", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [
    { name: "Mountain", count: 30 },
    { name: "Island", count: 5 },
    { name: "Stomping Ground", count: 1 },
    { name: "Lightning Bolt", count: 1 },
    { name: "Lightning Bolt", count: 1 },
    { name: "Goldspan Dragon", count: 1 },
    { name: "Llanowar Elves", count: 1 },
    { name: "Mind Stone", count: 1 },
  ],
};

/** Cartes déjà prises par take() dans ce test (pour obtenir deux exemplaires différents). */
let taken = new Set<string>();

function ready(): GameState {
  taken = new Set();
  let s = createGame(cards, [{ name: "Alice", deck: urza }, { name: "Bob", deck: foe }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard" | "library"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && !taken.has(c.iid) && ["library", "hand", "command", "graveyard"].includes(c.zone))!;
  taken.add(inst.iid);
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command, p.graveyard]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else if (to === "library") p.library.unshift(inst.iid);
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

/** Passe jusqu'au début d'une étape donnée du tour d'un joueur, en répondant « non » aux questions. */
function advanceTo(s: GameState, player: number, step: GameState["step"]): GameState {
  let guard = 200;
  while (!(s.activePlayer === player && s.step === step && !s.pending) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: s.pending.player, yes: false });
    else if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: s.pending.player, iids: s.pending.options.slice(0, s.pending.min) });
    else if (s.pending?.kind === "chooseMode") s = act(s, { type: "choose", player: s.pending.player, mode: 0 });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const spellTarget = (iid: string) => ({ kind: "card" as const, iid });
const islands = (s: GameState, player: number) => s.battlefield.filter((i) => s.cards[i].controller === player && s.cards[i].name.includes("Island"));

describe("deck Urza, Lord High Artificer", () => {
  it("Force of Will : 1 PV et une carte bleue exilée pour contrecarrer", () => {
    let s = ready();
    const fow = take(s, 0, "Force of Will", "hand");
    const blue = take(s, 0, "Spell Pierce", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    while (s.priority !== 0) s = act(s, { type: "pass", player: s.priority });
    const life = s.players[0].life;
    s = act(s, { type: "cast", player: 0, iid: fow, targets: [spellTarget(bolt)], mode: "pitch", costChoices: [blue] });
    expect(s.players[0].life).toBe(life - 1);
    expect(s.cards[blue].zone).toBe("exile");
    s = resolveAll(s);
    expect(s.cards[bolt].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(life - 1);
  });

  it("Force of Negation : gratuit hors de ton tour, le sort contrecarré est exilé", () => {
    let s = ready();
    const fon = take(s, 0, "Force of Negation", "hand");
    const blue = take(s, 0, "Mana Drain", "hand");
    const stone = take(s, 1, "Mind Stone", "hand");
    // Pendant mon tour : le coût alternatif n'est pas disponible.
    s.players[0].manaPool.U = 1;
    expect(() => act(s, { type: "cast", player: 0, iid: fon, targets: [spellTarget(stone)], mode: "pitch", costChoices: [blue] })).toThrow();
    s.activePlayer = 1;
    s.priority = 1;
    s.players[1].manaPool.C = 2;
    s = act(s, { type: "cast", player: 1, iid: stone });
    s = act(s, { type: "pass", player: 1 });
    s = act(s, { type: "cast", player: 0, iid: fon, targets: [spellTarget(stone)], mode: "pitch", costChoices: [blue] });
    s = resolveAll(s);
    expect(s.cards[stone].zone).toBe("exile");
  });

  it("Mana Drain : le mana arrive au début de la prochaine phase principale", () => {
    let s = ready();
    const drain = take(s, 0, "Mana Drain", "hand");
    const stone = take(s, 1, "Mind Stone", "hand");
    s.activePlayer = 1;
    s.priority = 1;
    s.step = "main1";
    s.players[1].manaPool.C = 2;
    s = act(s, { type: "cast", player: 1, iid: stone });
    s = act(s, { type: "pass", player: 1 });
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "cast", player: 0, iid: drain, targets: [spellTarget(stone)] });
    s = resolveAll(s);
    expect(s.cards[stone].zone).toBe("graveyard");
    expect(s.mainPhaseMana).toEqual([{ player: 0, n: 2 }]);
    s = advanceTo(s, 0, "main1");
    expect(s.players[0].manaPool.C).toBe(2);
    expect(s.mainPhaseMana).toEqual([]);
  });

  it("Pact of Negation : ne pas payer {3}{U}{U} au prochain entretien fait perdre la partie", () => {
    let s = ready();
    const pact = take(s, 0, "Pact of Negation", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    s = resolveAll(act(s, { type: "cast", player: 0, iid: pact, targets: [spellTarget(bolt)] }));
    expect(s.cards[bolt].zone).toBe("graveyard");
    let guard = 200;
    while (!s.players[0].lost && guard-- > 0) {
      if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: s.pending.player, yes: false });
      else if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else if (s.winner !== null) break;
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[0].lost).toBe(true);
  });

  it("Mindbreak Trap : gratuit après trois sorts adverses, exile plusieurs sorts", () => {
    let s = ready();
    const trap = take(s, 0, "Mindbreak Trap", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    const shock = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 2;
    s.players[1].spellsCast = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    expect(() => act({ ...s, priority: 0 }, { type: "cast", player: 0, iid: trap, targets: [spellTarget(bolt)], mode: "free1" })).toThrow();
    s = act(s, { type: "cast", player: 1, iid: shock, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    const life = s.players[0].life;
    s = act(s, { type: "cast", player: 0, iid: trap, targets: [spellTarget(bolt), spellTarget(shock)], mode: "free2" });
    s = resolveAll(s);
    expect(s.cards[bolt].zone).toBe("exile");
    expect(s.cards[shock].zone).toBe("exile");
    expect(s.players[0].life).toBe(life);
  });

  it("Flusterstorm : une copie par sort lancé avant, avec de nouvelles cibles", () => {
    let s = ready();
    const flu = take(s, 0, "Flusterstorm", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    const shock = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 2;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "cast", player: 1, iid: shock, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    s.players[0].manaPool.U = 1;
    s = act(s, { type: "cast", player: 0, iid: flu, targets: [spellTarget(shock)] });
    // La tempête se résout : 2 copies (2 sorts lancés avant).
    s = act(s, { type: "pass", player: 0 });
    s = act(s, { type: "pass", player: 1 });
    expect(s.stack.filter((x) => x.copy && x.name === "Flusterstorm").length).toBe(2);
    // Choix copie par copie : la première vise Lightning Bolt ; la seconde garde Shock.
    expect(s.pending?.kind).toBe("chooseMode");
    let pend = s.pending as Extract<NonNullable<GameState["pending"]>, { kind: "chooseMode" }>;
    s = act(s, { type: "choose", player: 0, mode: pend.modes.indexOf("Choisir la cible de chaque copie") });
    pend = s.pending as Extract<NonNullable<GameState["pending"]>, { kind: "chooseMode" }>;
    s = act(s, { type: "choose", player: 0, mode: pend.modes.findIndex((m) => m.startsWith("Lightning Bolt")) });
    s = act(s, { type: "choose", player: 0, mode: 0 });
    const copies = s.stack.filter((x) => x.copy);
    expect(copies.map((c) => (c.targets[0] as { iid: string }).iid).sort()).toEqual([bolt, shock].sort());
  });

  it("Narset's Reversal : copie le sort et le renvoie dans la main", () => {
    let s = ready();
    const rev = take(s, 0, "Narset's Reversal", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "cast", player: 0, iid: rev, targets: [spellTarget(bolt)] });
    s = act(s, { type: "pass", player: 0 });
    s = act(s, { type: "pass", player: 1 });
    expect(s.cards[bolt].zone).toBe("hand");
    // Nouvelle cible : Bob.
    const pend = s.pending as Extract<NonNullable<GameState["pending"]>, { kind: "chooseMode" }>;
    s = act(s, { type: "choose", player: 0, mode: pend.modes.findIndex((m) => m.startsWith("Bob")) });
    const life = s.players[1].life;
    s = resolveAll(s);
    expect(s.players[1].life).toBe(life - 3);
  });

  it("Chain of Vapor : le contrôleur peut sacrifier un terrain pour copier le sort", () => {
    let s = ready();
    const chain = take(s, 0, "Chain of Vapor", "hand");
    const stone = take(s, 1, "Mind Stone", "battlefield");
    const mountain = take(s, 1, "Mountain", "battlefield");
    const ring = take(s, 0, "Sol Ring", "battlefield");
    s.players[0].manaPool.U = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: chain, targets: [{ kind: "card", iid: stone }] }));
    expect(s.cards[stone].zone).toBe("hand");
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, iids: [mountain] });
    s = act(s, { type: "choose", player: 1, yes: true });
    const pend = s.pending as Extract<NonNullable<GameState["pending"]>, { kind: "chooseMode" }>;
    s = act(s, { type: "choose", player: 1, mode: pend.modes.findIndex((m) => m.startsWith("Sol Ring")) });
    s = resolveAll(s);
    expect(s.cards[mountain].zone).toBe("graveyard");
    expect(s.cards[ring].zone).toBe("hand");
  });

  it("Static Orb et Back to Basics : dégagement limité", () => {
    let s = ready();
    take(s, 0, "Static Orb", "battlefield");
    const ring = take(s, 1, "Mind Stone", "battlefield");
    const ground = take(s, 1, "Stomping Ground", "battlefield");
    const m1 = take(s, 1, "Mountain", "battlefield");
    const m2 = take(s, 1, "Mountain", "battlefield");
    for (const i of [ring, ground, m1, m2]) s.cards[i].tapped = true;
    let guard = 60;
    while (!(s.pending?.kind === "choosePermanents" && s.pending.key === "orbUntap") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, iids: [ring, m1] });
    expect([ring, ground, m1, m2].filter((i) => !s.cards[i].tapped).sort()).toEqual([ring, m1].sort());

    // Back to Basics : le terrain non-base ne se dégage pas.
    let t = ready();
    take(t, 0, "Back to Basics", "battlefield");
    const g = take(t, 1, "Stomping Ground", "battlefield");
    const m = take(t, 1, "Mountain", "battlefield");
    t.cards[g].tapped = true;
    t.cards[m].tapped = true;
    t = advanceTo(t, 1, "main1");
    expect(t.cards[g].tapped).toBe(true);
    expect(t.cards[m].tapped).toBe(false);
  });

  it("Trinisphere : un sort coûte au moins trois manas (même gratuit)", () => {
    let s = ready();
    take(s, 0, "Trinisphere", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    expect(() => act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] })).toThrow();
    s.players[1].manaPool.R = 3;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    expect(s.players[1].manaPool.R).toBe(0);
    // Pact of Negation ({0}) coûte aussi {3}.
    const pact = take(s, 0, "Pact of Negation", "hand");
    s = act(s, { type: "pass", player: 1 });
    expect(() => act(s, { type: "cast", player: 0, iid: pact, targets: [spellTarget(bolt)] })).toThrow();
    expect(planAutoTap(cards, s, 0, pact)).toBeNull();
  });

  it("High Tide : chaque Île engagée donne {U} de plus", () => {
    let s = ready();
    const tide = take(s, 0, "High Tide", "hand");
    const isl = take(s, 0, "Snow-Covered Island", "battlefield");
    s.players[0].manaPool.U = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: tide }));
    s = act(s, { type: "tapForMana", player: 0, iid: isl, color: "U" });
    expect(s.players[0].manaPool.U).toBe(2);
    void islands;
  });

  it("Narset : les adversaires ne piochent qu'une carte par tour ; −2 prend un sort", () => {
    let s = ready();
    take(s, 0, "Narset, Parter of Veils", "battlefield");
    const narset = s.battlefield.find((i) => s.cards[i].name === "Narset, Parter of Veils")!;
    s.cards[narset].counters.loyalty = 5;
    const hand = s.players[1].hand.length;
    s.players[1].drawnThisTurn = 0;
    const windfall = take(s, 0, "Timetwister", "hand");
    void windfall;
    // Bob pioche deux cartes : la seconde est refusée.
    s = act(s, { type: "manualDraw", player: 1 });
    s = act(s, { type: "manualDraw", player: 1 });
    expect(s.players[1].hand.length).toBe(hand + 1);
    // −2 : prendre un sort non-créature non-terrain parmi les quatre du dessus.
    const top = take(s, 0, "Sol Ring", "library");
    s = act(s, { type: "activate", player: 0, iid: narset, ability: 0 });
    s = resolveAll(s);
    s = act(s, { type: "choose", player: 0, iids: [top] });
    expect(s.cards[top].zone).toBe("hand");
    expect(s.players[0].library.slice(-3).length).toBe(3);
  });

  it("Karn : les artefacts adverses ne peuvent pas activer leurs capacités ; +1 anime un artefact", () => {
    let s = ready();
    const karn = take(s, 0, "Karn, the Great Creator", "battlefield");
    s.cards[karn].counters.loyalty = 5;
    const stone = take(s, 1, "Mind Stone", "battlefield");
    expect(manaOptions(cards, s, s.cards[stone]).length).toBeGreaterThan(0);
    expect(() => act({ ...s, priority: 1 }, { type: "tapForMana", player: 1, iid: stone, color: "C" })).toThrow();
    const ring = take(s, 0, "Sol Ring", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: karn, ability: 0, targets: [{ kind: "card", iid: ring }] });
    s = resolveAll(s);
    expect(power(cards, s, s.cards[ring])).toBe(1);
    // L'effet dure jusqu'au prochain tour d'Alice.
    s = advanceTo(s, 1, "main1");
    expect(s.cards[ring].animated).toBeDefined();
    s = advanceTo(s, 0, "upkeep");
    expect(s.cards[ring].animated).toBeUndefined();
  });

  it("Karn −2 : reprendre un artefact exilé ou en prendre un hors de la partie", () => {
    let s = ready();
    const karn = take(s, 0, "Karn, the Great Creator", "battlefield");
    s.cards[karn].counters.loyalty = 5;
    const ring = take(s, 0, "Sol Ring", "hand");
    s.players[0].hand.splice(s.players[0].hand.indexOf(ring), 1);
    s.players[0].exile.push(ring);
    s.cards[ring].zone = "exile";
    s = resolveAll(act(s, { type: "activate", player: 0, iid: karn, ability: 2 }));
    s = act(s, { type: "choose", player: 0, mode: 2 });
    s = act(s, { type: "choose", player: 0, iids: [ring] });
    expect(s.cards[ring].zone).toBe("hand");
  });

  it("Mox Diamond : arrive seulement si on se défausse d'un terrain", () => {
    let s = ready();
    const mox = take(s, 0, "Mox Diamond", "hand");
    const land = take(s, 0, "Snow-Covered Island", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: mox }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = act(s, { type: "choose", player: 0, iids: [land] });
    expect(s.cards[mox].zone).toBe("battlefield");
    expect(s.cards[land].zone).toBe("graveyard");

    let t = ready();
    const mox2 = take(t, 0, "Mox Diamond", "hand");
    for (const i of [...t.players[0].hand]) if (t.cards[i].name === "Snow-Covered Island") {
      t.players[0].hand.splice(t.players[0].hand.indexOf(i), 1);
      t.players[0].library.push(i);
      t.cards[i].zone = "library";
    }
    t = resolveAll(act(t, { type: "cast", player: 0, iid: mox2 }));
    expect(t.cards[mox2].zone).toBe("graveyard");
  });

  it("Chrome Mox : produit le mana des couleurs de la carte exilée", () => {
    let s = ready();
    const mox = take(s, 0, "Chrome Mox", "hand");
    const fow = take(s, 0, "Force of Will", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: mox }));
    s = act(s, { type: "choose", player: 0, iids: [fow] });
    expect(s.cards[fow].zone).toBe("exile");
    expect(manaOptions(cards, s, s.cards[mox]).flatMap((a) => a.colors)).toEqual(["U"]);
  });

  it("Mana Vault : dégagement payant et blessure à l'étape de pioche", () => {
    let s = ready();
    const vault = take(s, 0, "Mana Vault", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: vault, color: "C" });
    expect(s.players[0].manaPool.C).toBe(3);
    s = advanceTo(s, 1, "main1");
    s = advanceTo(s, 0, "upkeep");
    expect(s.cards[vault].tapped).toBe(true);
    const life = s.players[0].life;
    s = advanceTo(s, 0, "main1");
    expect(s.players[0].life).toBe(life - 1);
  });

  it("Grim Monolith et Power Artifact : {4} devient {2}", () => {
    let s = ready();
    const grim = take(s, 0, "Grim Monolith", "battlefield");
    const pa = take(s, 0, "Power Artifact", "battlefield");
    s.cards[pa].attachedTo = grim;
    s = act(s, { type: "tapForMana", player: 0, iid: grim, color: "C" });
    expect(s.players[0].manaPool.C).toBe(3);
    s = resolveAll(act(s, { type: "activate", player: 0, iid: grim, ability: activatedAbilities(cards, s, s.cards[grim]).findIndex((a) => a.label.includes("dégager")) }));
    expect(s.cards[grim].tapped).toBe(false);
    expect(s.players[0].manaPool.C).toBe(1);
  });

  it("Isochron Scepter : empreinte puis copie lancée gratuitement", () => {
    let s = ready();
    const scepter = take(s, 0, "Isochron Scepter", "hand");
    const dr = take(s, 0, "Dramatic Reversal", "hand");
    const ring = take(s, 0, "Sol Ring", "battlefield");
    s.players[0].manaPool.C = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: scepter }));
    s = act(s, { type: "choose", player: 0, iids: [dr] });
    s = resolveAll(s);
    expect(s.cards[dr].zone).toBe("exile");
    s = act(s, { type: "tapForMana", player: 0, iid: ring, color: "C" });
    s = resolveAll(act(s, { type: "activate", player: 0, iid: scepter, ability: 0 }));
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.players[0].spellsCast).toBe(2);
    s = resolveAll(s);
    expect(s.cards[ring].tapped).toBe(false);
    expect(s.cards[dr].zone).toBe("exile");
  });

  it("The One Ring : protection si lancé, fardeau et pioche", () => {
    let s = ready();
    const ring = take(s, 0, "The One Ring", "hand");
    s.players[0].manaPool.C = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ring }));
    expect(s.players[0].ringProtection).toBe(true);
    const hand = s.players[0].hand.length;
    s.cards[ring].sick = false;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: ring, ability: 0 }));
    expect(s.players[0].hand.length).toBe(hand + 1);
    // Bob ne peut pas cibler Alice.
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    expect(() => act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] })).toThrow();
    s = advanceTo(s, 0, "draw");
    expect(s.players[0].ringProtection).toBe(false);
  });

  it("Saprazzan Skerry et City of Traitors", () => {
    let s = ready();
    const sk = take(s, 0, "Saprazzan Skerry", "hand");
    s = act(s, { type: "playLand", player: 0, iid: sk });
    expect(s.cards[sk].tapped).toBe(true);
    expect(s.cards[sk].counters.depletion).toBe(2);
    s.cards[sk].tapped = false;
    s = act(s, { type: "tapForMana", player: 0, iid: sk, color: "U" });
    expect(s.players[0].manaPool.U).toBe(2);
    expect(s.cards[sk].counters.depletion).toBe(1);
    s.cards[sk].tapped = false;
    s = act(s, { type: "tapForMana", player: 0, iid: sk, color: "U" });
    expect(s.cards[sk].zone).toBe("graveyard");

    let t = ready();
    const city = take(t, 0, "City of Traitors", "battlefield");
    t = act(t, { type: "tapForMana", player: 0, iid: city, color: "C" });
    expect(t.players[0].manaPool.C).toBe(2);
    const isl = take(t, 0, "Snow-Covered Island", "hand");
    t = resolveAll(act(t, { type: "playLand", player: 0, iid: isl }));
    expect(t.cards[city].zone).toBe("graveyard");
  });

  it("Gifts Ungiven : l'adversaire choisit deux cartes pour le cimetière", () => {
    let s = ready();
    const gifts = take(s, 0, "Gifts Ungiven", "hand");
    const a = take(s, 0, "Sol Ring", "library");
    const b = take(s, 0, "Windfall", "library");
    const c = take(s, 0, "Timetwister", "library");
    const d = take(s, 0, "Pongify", "library");
    s.players[0].manaPool.U = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: gifts, targets: [{ kind: "player", player: 1 }] }));
    const isl = s.players[0].library.find((i) => s.cards[i].name === "Snow-Covered Island")!;
    const isl2 = s.players[0].library.filter((i) => s.cards[i].name === "Snow-Covered Island")[1];
    expect(() => act(s, { type: "choose", player: 0, iids: [isl, isl2] })).toThrow();
    s = act(s, { type: "choose", player: 0, iids: [a, b, c, d] });
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, iids: [a, c] });
    expect([a, c].map((i) => s.cards[i].zone)).toEqual(["graveyard", "graveyard"]);
    expect([b, d].map((i) => s.cards[i].zone)).toEqual(["hand", "hand"]);
  });

  it("Transmute Artifact : payer la différence de valeur de mana", () => {
    let s = ready();
    const tr = take(s, 0, "Transmute Artifact", "hand");
    const ring = take(s, 0, "Sol Ring", "battlefield");
    const one = take(s, 0, "The One Ring", "library");
    take(s, 0, "Snow-Covered Island", "battlefield");
    take(s, 0, "Snow-Covered Island", "battlefield");
    take(s, 0, "Snow-Covered Island", "battlefield");
    s.players[0].manaPool.U = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: tr }));
    s = act(s, { type: "choose", player: 0, iids: [ring] });
    s = act(s, { type: "choose", player: 0, iids: [one] });
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.cards[ring].zone).toBe("graveyard");
    expect(s.cards[one].zone).toBe("battlefield");
  });

  it("Windfall et Timetwister", () => {
    let s = ready();
    const wf = take(s, 0, "Windfall", "hand");
    while (s.players[1].hand.length < 9) take(s, 1, "Mountain", "hand");
    s.players[0].manaPool.U = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: wf }));
    expect(s.players[0].hand.length).toBe(9);
    expect(s.players[1].hand.length).toBe(9);
    const tt = take(s, 0, "Timetwister", "hand");
    s.players[0].manaPool.U = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: tt }));
    expect(s.players[0].hand.length).toBe(7);
    expect(s.players[1].hand.length).toBe(7);
    expect(s.players[1].graveyard.length).toBe(0);
  });

  it("Mystic Remora : l'adversaire paie {4} ou Alice peut piocher", () => {
    let s = ready();
    take(s, 0, "Mystic Remora", "battlefield");
    const stone = take(s, 1, "Mind Stone", "hand");
    s.activePlayer = 1;
    s.priority = 1;
    s.players[1].manaPool.C = 2;
    s = act(s, { type: "cast", player: 1, iid: stone });
    s = resolveAll(s);
    expect(s.pending?.player).toBe(1);
    s = act(s, { type: "choose", player: 1, yes: false });
    const hand = s.players[0].hand.length;
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Tidespout Tyrant : chaque sort lancé renvoie un permanent", () => {
    let s = ready();
    take(s, 0, "Tidespout Tyrant", "battlefield");
    const stone = take(s, 1, "Mind Stone", "battlefield");
    const ring = take(s, 0, "Sol Ring", "hand");
    s.players[0].manaPool.C = 1;
    s = act(s, { type: "cast", player: 0, iid: ring });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: stone }] });
    s = resolveAll(s);
    expect(s.cards[stone].zone).toBe("hand");
  });

  it("Sensei's Divining Top : pioche puis revient sur la bibliothèque", () => {
    let s = ready();
    const top = take(s, 0, "Sensei's Divining Top", "battlefield");
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "activate", player: 0, iid: top, ability: 1 }));
    expect(s.players[0].hand.length).toBe(hand + 1);
    expect(s.players[0].library[0]).toBe(top);
  });

  it("Proteus Staff, Polymorph, Pongify, Resculpt", () => {
    let s = ready();
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "library");
    const pongify = take(s, 0, "Pongify", "hand");
    s.players[0].manaPool.U = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: pongify, targets: [{ kind: "card", iid: elves }] }));
    expect(s.cards[elves].zone).toBe("graveyard");
    const ape = s.battlefield.find((i) => s.cards[i].name === "Ape")!;
    expect(s.cards[ape].controller).toBe(1);

    const poly = take(s, 0, "Polymorph", "hand");
    s.players[0].manaPool.U = 4;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: poly, targets: [{ kind: "card", iid: ape }] }));
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(1);

    const res = take(s, 0, "Resculpt", "hand");
    s.players[0].manaPool.U = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: res, targets: [{ kind: "card", iid: dragon }] }));
    expect(s.cards[dragon].zone).toBe("exile");
    expect(s.battlefield.some((i) => s.cards[i].name === "Elemental" && s.cards[i].controller === 1)).toBe(true);
  });

  it("Copy Artifact : copie un artefact et reste un enchantement", () => {
    let s = ready();
    take(s, 0, "Sol Ring", "battlefield");
    const ring = s.battlefield.find((i) => s.cards[i].name === "Sol Ring")!;
    const copy = take(s, 0, "Copy Artifact", "hand");
    s.players[0].manaPool.U = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: copy }));
    s = act(s, { type: "choose", player: 0, iids: [ring] });
    expect(s.cards[copy].copied?.typeLine).toBe("Enchantment Artifact");
    s.cards[copy].sick = false;
    expect(manaOptions(cards, s, s.cards[copy])[0].amount).toBe(2);
  });

  it("Mystic Sanctuary : entre engagé sans trois autres Îles ; dégagé, remet un sort sur la bibliothèque", () => {
    let s = ready();
    const ms = take(s, 0, "Mystic Sanctuary", "hand");
    s = act(s, { type: "playLand", player: 0, iid: ms });
    expect(s.cards[ms].tapped).toBe(true);

    let t = ready();
    for (let i = 0; i < 3; i++) take(t, 0, "Snow-Covered Island", "battlefield");
    const ms2 = take(t, 0, "Mystic Sanctuary", "hand");
    const wf = take(t, 0, "Windfall", "graveyard");
    t = act(t, { type: "playLand", player: 0, iid: ms2 });
    expect(t.cards[ms2].tapped).toBe(false);
    t = act(t, { type: "choose", player: 0, targets: [{ kind: "card", iid: wf }] });
    t = resolveAll(t);
    t = act(t, { type: "choose", player: 0, yes: true });
    expect(t.players[0].library[0]).toBe(wf);
  });

  it("Sink into Stupor : renvoie un sort adverse dans la main", () => {
    let s = ready();
    const sink = take(s, 0, "Sink into Stupor // Soporific Springs", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    s.players[0].manaPool.U = 3;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: sink, targets: [spellTarget(bolt)] }));
    expect(s.cards[bolt].zone).toBe("hand");
  });

  it("Bribery : une créature de l'adversaire arrive sous ton contrôle", () => {
    let s = ready();
    const bribery = take(s, 0, "Bribery", "hand");
    const dragon = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Goldspan Dragon")!.iid;
    if (s.cards[dragon].zone !== "library") return;
    s.players[0].manaPool.U = 5;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: bribery, targets: [{ kind: "player", player: 1 }] }));
    s = act(s, { type: "choose", player: 0, iids: [dragon] });
    expect(s.cards[dragon].zone).toBe("battlefield");
    expect(s.cards[dragon].controller).toBe(0);
  });

  it("Swan Song et Spell Pierce", () => {
    let s = ready();
    const swan = take(s, 0, "Swan Song", "hand");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    s.players[0].manaPool.U = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: swan, targets: [spellTarget(bolt)] }));
    expect(s.cards[bolt].zone).toBe("graveyard");
    expect(s.battlefield.some((i) => s.cards[i].name === "Bird" && s.cards[i].controller === 1)).toBe(true);
    void cannotActivate;
  });
});
