import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide, evaluate, opponentWeights } from "../src/engine/ai.ts";
import { starterDecks } from "../src/shared/starterDecks.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const NAMES = ["Lightning Bolt", "Llanowar Elves", "Scavenging Ooze", "Wurmcoil Engine", "Kalonian Hydra", "Wayfarer's Bauble"];
const deck = {
  name: "Deck",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};

/** Partie (à deux par défaut), au début de la phase principale du joueur `who`. */
function ready(who = 0, players = 2): GameState {
  const names = ["Alice", "Bob", "Carole", "David"].slice(0, players);
  let s = createGame(cards, names.map((name) => ({ name, deck, ai: true })), players === 2 ? "duel" : "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== who || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  // Main et champ de bataille vides pour des situations nettes.
  for (const p of s.players) {
    for (const iid of p.hand) {
      s.cards[iid].zone = "library";
      p.library.push(iid);
    }
    p.hand = [];
  }
  for (const iid of [...s.battlefield]) {
    const inst = s.cards[iid];
    inst.zone = "library";
    s.players[inst.owner].library.push(iid);
  }
  s.battlefield = [];
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "graveyard", "exile"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.graveyard, p.exile]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  inst.tapped = false;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Fait jouer l'IA pour tous les joueurs jusqu'à ce que `until` soit vrai. */
function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 200): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs: 300 });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  return s;
}

describe("IA : décisions", () => {
  describe("mulligan", () => {
    const HAND_CARDS = ["Sol Ring", "Izzet Signet", "Llanowar Elves", "Lightning Bolt", "Wurmcoil Engine", "Sundering Titan", "Steel Hellkite", "Myr Battlesphere", "Memnite"];
    const handDeck = {
      name: "Mains",
      commanders: ["Daretti, Scrap Savant"],
      cards: [{ name: "Mountain", count: 20 }, { name: "Island", count: 10 }, ...HAND_CARDS.map((name) => ({ name, count: 2 }))],
    };
    /** Décision de l'IA (garder ou mulligan) pour une main donnée, après `mulligans` mulligans. */
    function decide(names: string[], mulligans = 0): string {
      const s = createGame(cards, [{ name: "Alice", deck: handDeck }, { name: "Bob", deck: handDeck }], "duel", 3);
      const me = s.pending!.player;
      const p = s.players[me];
      for (const iid of p.hand) {
        s.cards[iid].zone = "library";
        p.library.push(iid);
      }
      p.hand = [];
      for (const name of names) {
        const iid = p.library.find((i) => s.cards[i].name === name)!;
        expect(iid, name).toBeTruthy();
        p.library.splice(p.library.indexOf(iid), 1);
        s.cards[iid].zone = "hand";
        p.hand.push(iid);
      }
      p.mulligans = mulligans;
      return aiDecide(cards, s, me)[0].type;
    }

    it("garde 3 terrains et des sorts jouables", () => {
      expect(decide(["Mountain", "Mountain", "Island", "Lightning Bolt", "Memnite", "Wurmcoil Engine", "Steel Hellkite"])).toBe("keep");
    });
    it("garde 1 terrain avec Sol Ring et une Signet", () => {
      expect(decide(["Mountain", "Sol Ring", "Izzet Signet", "Memnite", "Wurmcoil Engine", "Steel Hellkite", "Sundering Titan"])).toBe("keep");
    });
    it("refait une main sans terrain, ou avec un seul terrain et rien pour l'aider", () => {
      expect(decide(["Sol Ring", "Izzet Signet", "Memnite", "Lightning Bolt", "Wurmcoil Engine", "Steel Hellkite", "Sundering Titan"])).toBe("mulligan");
      expect(decide(["Mountain", "Lightning Bolt", "Memnite", "Wurmcoil Engine", "Steel Hellkite", "Sundering Titan", "Myr Battlesphere"])).toBe("mulligan");
    });
    it("refait une main de 2 terrains où tout coûte 6 ou plus", () => {
      expect(decide(["Mountain", "Island", "Wurmcoil Engine", "Steel Hellkite", "Sundering Titan", "Myr Battlesphere", "Wurmcoil Engine"])).toBe("mulligan");
    });
    it("refait une main dont les terrains ne donnent pas la couleur du commandant", () => {
      expect(decide(["Island", "Island", "Island", "Lightning Bolt", "Memnite", "Wurmcoil Engine", "Steel Hellkite"])).toBe("mulligan");
      // Après un mulligan, on s'en contente.
      expect(decide(["Island", "Island", "Island", "Lightning Bolt", "Memnite", "Wurmcoil Engine", "Steel Hellkite"], 1)).toBe("keep");
    });
    it("refait une main de 6 terrains", () => {
      expect(decide(["Mountain", "Mountain", "Mountain", "Island", "Island", "Island", "Memnite"])).toBe("mulligan");
    });
  });

  it("foudroie la créature adverse plutôt que la sienne", () => {
    const s = ready(0);
    take(s, 0, "Mountain", "battlefield");
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    take(s, 0, "Scavenging Ooze", "battlefield");
    const ooze = take(s, 1, "Scavenging Ooze", "battlefield");
    const actions = aiDecide(cards, s, 0, { budgetMs: 2000 });
    const cast = actions.find((a) => a.type === "cast");
    expect(cast).toMatchObject({ type: "cast", iid: bolt, targets: [{ kind: "card", iid: ooze }] });
  });

  it("joue un terrain puis lance une créature", () => {
    let s = ready(0);
    for (let i = 0; i < 5; i++) take(s, 0, "Mountain", "battlefield");
    take(s, 0, "Mountain", "hand");
    const wurm = take(s, 0, "Wurmcoil Engine", "hand");
    s = aiPlay(s, (t) => t.step !== "main1");
    expect(s.cards[wurm].zone).toBe("battlefield");
    expect(s.players[0].landsPlayed).toBe(1);
  });

  it("attaque avec une grosse créature quand l'adversaire n'a rien pour bloquer", () => {
    let s = ready(0);
    take(s, 0, "Wurmcoil Engine", "battlefield");
    const life = s.players[1].life;
    s = aiPlay(s, (t) => t.step === "main2" || t.turn > 50);
    expect(s.players[1].life).toBe(life - 6);
  });

  it("n'attaque pas dans un bloqueur qui tue sans mourir", () => {
    let s = ready(0);
    const elves = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 1, "Wurmcoil Engine", "battlefield");
    s = aiPlay(s, (t) => t.step === "main2");
    expect(s.cards[elves].zone).toBe("battlefield");
    expect(s.cards[elves].attackedTurn).toBeUndefined();
  });

  it("bloque pour ne pas mourir, même en perdant sa créature", () => {
    let s = ready(1);
    s.players[0].life = 5;
    const elves = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 1, "Wurmcoil Engine", "battlefield");
    s = aiPlay(s, (t) => t.step === "main2");
    expect(s.players[0].lost).toBe(false);
    expect(s.cards[elves].zone).not.toBe("battlefield");
  });

  it("note mieux une position avec plus de vie et de créatures", () => {
    const s = ready(0);
    const base = evaluate(cards, s, 0);
    take(s, 0, "Wurmcoil Engine", "battlefield");
    expect(evaluate(cards, s, 0)).toBeGreaterThan(base);
    s.players[1].life -= 10;
    expect(evaluate(cards, s, 0)).toBeGreaterThan(base + 5);
  });
});

describe("IA : parties complètes avec les decks de départ", () => {
  const decks = starterDecks(cards);
  const setup = (i: number) => ({ name: `IA ${i + 1}`, deck: { name: decks[i].name, commanders: decks[i].commanders, cards: decks[i].cards }, ai: true });

  /** Partie entière jouée par l'IA ; vérifie qu'elle avance sans jamais bloquer. */
  function fullGame(seats: number[], seed: number, maxTurns: number) {
    let s = createGame(cards, seats.map(setup), seats.length === 2 ? "duel" : "multi", seed);
    expect(s.ai).toEqual(seats.map((_, i) => i));
    let actions = 0;
    while (s.winner === null && s.turn <= maxTurns && actions < 4000) {
      const who = whoMustAct(s)!;
      const decided = aiDecide(cards, s, who, { budgetMs: 60 });
      expect(decided.length).toBeGreaterThan(0);
      s = run(s, decided);
      actions += decided.length;
    }
    return s;
  }

  for (const [seats, seed] of [[[0, 6], 11], [[3, 9], 12], [[1, 4, 8], 13]] as [number[], number][]) {
    it(`${seats.map((i) => decks[i].name).join(" / ")} : la partie avance jusqu'au bout`, () => {
      const s = fullGame(seats, seed, seats.length === 2 ? 25 : 12);
      expect(s.winner !== null || s.turn > (seats.length === 2 ? 25 : 12)).toBe(true);
    }, 240_000);
  }
});

describe("IA : multijoueur", () => {
  it("attaque d'abord le joueur le plus faible", () => {
    let s = ready(0, 3);
    s.players[2].life = 12;
    take(s, 0, "Wurmcoil Engine", "battlefield");
    s = aiPlay(s, (t) => t.step === "main2");
    expect(s.players[2].life).toBe(6);
    expect(s.players[1].life).toBe(40);
  });

  it("s'acharne sur le joueur le plus menaçant plutôt que sur le plus faible", () => {
    let s = ready(0, 3);
    s.players[2].life = 30;
    take(s, 0, "Wurmcoil Engine", "battlefield");
    // Bob a une grosse armée (engagée : elle vient d'attaquer).
    for (const name of ["Wurmcoil Engine", "Kalonian Hydra", "Scavenging Ooze"]) s.cards[take(s, 1, name, "battlefield")].tapped = true;
    s = aiPlay(s, (t) => t.step === "main2");
    expect(s.players[1].life).toBe(34);
    expect(s.players[2].life).toBe(30);
  });

  it("vise le joueur qui a un combo prêt", () => {
    const kikiDeck = { name: "Kiki", commanders: ["Animar, Soul of Elements"], cards: [{ name: "Mountain", count: 30 }, { name: "Kiki-Jiki, Mirror Breaker", count: 1 }, { name: "Pestermite", count: 1 }] };
    const t = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: kikiDeck }, { name: "Carole", deck }], "multi", 7);
    t.players[1].hand = [];
    for (const name of ["Kiki-Jiki, Mirror Breaker", "Pestermite"]) {
      const iid = Object.values(t.cards).find((c) => c.owner === 1 && c.name === name)!.iid;
      const lib = t.players[1].library;
      if (lib.includes(iid)) lib.splice(lib.indexOf(iid), 1);
      t.players[1].hand.push(iid);
      t.cards[iid].zone = "hand";
    }
    t.players[2].hand = [];
    const w = opponentWeights(t, 0, cards);
    expect(w[1]).toBeGreaterThan(w[2] + 1);
  });

  it("est rancunière : vise le joueur qui l'a blessée", () => {
    let s = ready(0, 3);
    s.grudges = { 0: { 1: 20 } };
    take(s, 0, "Wurmcoil Engine", "battlefield");
    s = aiPlay(s, (t) => t.step === "main2");
    expect(s.players[1].life).toBe(34);
    expect(s.players[2].life).toBe(40);
  });

  it("retient les blessures reçues et les permanents détruits", () => {
    const s = ready(0, 3);
    take(s, 1, "Mountain", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    let t = act(s, { type: "pass", player: 0 });
    expect(t.priority).toBe(1);
    const mountain = t.battlefield.find((i) => t.cards[i].controller === 1)!;
    t = act(t, { type: "tapForMana", player: 1, iid: mountain, color: "R" });
    t = act(t, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    while (t.stack.length) t = act(t, { type: "pass", player: t.priority });
    expect(t.grudges?.[0]?.[1]).toBe(3);
  });
});

describe("IA : boucles", () => {
  it("Animar + Ancestral Statue : l'IA lance la boucle puis la répète", () => {
    const animarDeck = { name: "Animar", commanders: ["Animar, Soul of Elements"], cards: [{ name: "Forest", count: 40 }, { name: "Ancestral Statue", count: 1 }] };
    let s = createGame(cards, [{ name: "Alice", deck: animarDeck, ai: true }, { name: "Bob", deck, ai: true }], "duel", 5);
    s = act(s, { type: "keep", player: s.pending!.player });
    s = act(s, { type: "keep", player: s.pending!.player });
    let guard = 60;
    while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    s.players[0].command = s.players[0].command.filter((i) => i !== animar);
    Object.assign(s.cards[animar], { zone: "battlefield", controller: 0, sick: false, counters: { "+1/+1": 4 } });
    s.battlefield.push(animar);
    const statue = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Ancestral Statue")!.iid;
    const p0 = s.players[0];
    for (const z of [p0.library, p0.hand, p0.graveyard]) if (z.includes(statue)) z.splice(z.indexOf(statue), 1);
    p0.hand.push(statue);
    s.cards[statue].zone = "hand";
    s = aiPlay(s, (t) => t.step !== "main1" || t.cards[animar].counters["+1/+1"] >= 20, 300);
    expect(s.cards[animar].counters["+1/+1"]).toBeGreaterThanOrEqual(20);
    expect(s.log.some((l) => l.text.includes("répète la boucle"))).toBe(true);
  });
});

describe("IA : Daretti, Scrap Savant", () => {
  /** Daretti en jeu (loyauté 3) chez Alice, en phase principale. */
  function withDaretti(): { s: GameState; daretti: string } {
    const s = ready(0);
    const daretti = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Daretti, Scrap Savant")!.iid;
    s.players[0].command = s.players[0].command.filter((i) => i !== daretti);
    Object.assign(s.cards[daretti], { zone: "battlefield", controller: 0, sick: false, counters: { loyalty: 3 } });
    s.battlefield.push(daretti);
    take(s, 0, "Mountain", "battlefield");
    take(s, 0, "Mountain", "battlefield");
    s.players[0].landsPlayed = 1;
    return { s, daretti };
  }

  it("+2 : défausse son gros artefact (trop cher à lancer) pour le ramener plus tard", () => {
    const { s: start, daretti } = withDaretti();
    const wurm = take(start, 0, "Wurmcoil Engine", "hand");
    take(start, 0, "Llanowar Elves", "hand");
    const s = aiPlay(start, (t) => t.step !== "main1", 100);
    expect(s.log.some((l) => l.text.includes("Daretti") || l.text.includes("défausse"))).toBe(true);
    expect(s.cards[daretti].counters.loyalty).toBe(5);
    expect(s.cards[wurm].zone).toBe("graveyard");
  });

  it("−2 : sacrifie un petit artefact pour ramener le gros du cimetière", () => {
    const { s, daretti } = withDaretti();
    const bauble = take(s, 0, "Wayfarer's Bauble", "battlefield");
    const wurm = take(s, 0, "Wurmcoil Engine", "hand");
    s.players[0].hand = s.players[0].hand.filter((i) => i !== wurm);
    s.players[0].graveyard.push(wurm);
    s.cards[wurm].zone = "graveyard";
    const t = aiPlay(s, (x) => x.step !== "main1", 100);
    expect(t.cards[wurm].zone).toBe("battlefield");
    expect(t.cards[bauble].zone).toBe("graveyard");
    expect(t.cards[daretti].counters.loyalty).toBe(1);
  });
});

describe("IA : moteurs de mana (Urza + Paradox Engine)", () => {
  it("engage ses artefacts avec Urza pour payer {5}, joue la carte gratuite et recommence grâce à Paradox Engine", () => {
    const urzaDeck = {
      name: "Urza",
      commanders: ["Urza, Lord High Artificer"],
      cards: [
        { name: "Island", count: 2 },
        ...["Paradox Engine", "Spellskite", "Aetherflux Reservoir"].map((name) => ({ name, count: 1 })),
        // Bibliothèque pleine de petits artefacts : la carte gratuite d'Urza est presque toujours jouable.
        ...["Ornithopter", "Memnite", "Myr Retriever", "Etherium Sculptor", "Sol Ring"].map((name) => ({ name, count: 6 })),
      ],
    };
    let s = createGame(cards, [{ name: "Alice", deck: urzaDeck, ai: true }, { name: "Bob", deck, ai: true }], "duel", 9);
    while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
    let guard = 80;
    while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    // Situation de la capture d'écran : Urza, Paradox Engine et des artefacts inutiles, peu de terrains, main vide.
    const p0 = s.players[0];
    for (const iid of [...p0.hand]) {
      s.cards[iid].zone = "library";
      p0.library.push(iid);
    }
    p0.hand = [];
    for (const iid of [...s.battlefield]) {
      s.cards[iid].zone = "library";
      s.players[s.cards[iid].owner].library.push(iid);
    }
    s.battlefield = [];
    const urza = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Urza, Lord High Artificer")!.iid;
    p0.command = p0.command.filter((i) => i !== urza);
    Object.assign(s.cards[urza], { zone: "battlefield", controller: 0, sick: false });
    s.battlefield.push(urza);
    for (const name of ["Paradox Engine", "Spellskite", "Aetherflux Reservoir", "Ornithopter"]) take(s, 0, name, "battlefield");
    take(s, 0, "Island", "battlefield");
    take(s, 0, "Island", "battlefield");
    s.players[0].landsPlayed = 1;
    s = aiPlay(s, (t) => t.step !== "main1", 400);
    const uses = s.log.filter((l) => l.text.includes("exile") && l.text.includes("jouable gratuitement")).length;
    expect(uses).toBeGreaterThanOrEqual(2);
    // Avec Aetherflux Reservoir, les sorts gratuits font gagner assez de vie pour tuer Bob.
    expect(s.winner).toBe(0);
  });
});
