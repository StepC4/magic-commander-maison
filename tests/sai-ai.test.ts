// IA : les combos du deck Sai, Master Thopterist, en partie à quatre.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { targetOptions } from "../src/engine/ai/candidates.ts";
import { damagePlan } from "../src/engine/ai/choices.ts";
import { saiComboValue } from "../src/engine/aiSai.ts";
import { autoAction } from "../src/engine/autoPass.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const foe = (name: string) => ({ name, commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] });

/** Partie à quatre, phase principale d'Alice (Sai), mains et champ de bataille vidés. */
function table(extra: string[], seed = 7, teams?: number[]): GameState {
  const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 30 }, ...extra.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "Alice", deck, ai: true }, { name: "Bob", deck: foe("Bob"), ai: true }, { name: "Carl", deck: foe("Carl"), ai: true }, { name: "Dana", deck: foe("Dana"), ai: true }].map((p, i) => (teams ? { ...p, team: teams[i] } : p)), "multi", seed);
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

function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 600, budgetMs = 200): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  if (process.env.DEBUG_LOG) console.log(s.log.map((l) => `[${l.turn}] ${l.text}`).join("\n"));
  return s;
}

describe("IA Sai : Basalt Monolith + Rings of Brighthearth + Walking Ballista", () => {
  it("fait du mana infini et tue les trois adversaires avec Walking Ballista pendant son tour", () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Walking Ballista"]);
    put(s0, "Basalt Monolith", "battlefield");
    put(s0, "Rings of Brighthearth", "battlefield");
    const ballista = put(s0, "Walking Ballista", "battlefield");
    s0.cards[ballista].counters["+1/+1"] = 1;
    for (let i = 0; i < 2; i++) put(s0, "Island", "battlefield");
    // Moins de PV que d'habitude : le test reste rapide (la boucle est la même).
    for (const p of s0.players.slice(1)) p.life = 15;
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    expect(s.winner).toBe(0);
    expect(s.turn).toBe(t0);
    expect(s.log.some((l) => l.text.includes("répète la boucle") && l.text.includes("Walking Ballista"))).toBe(true);
  }, 120_000);

  it("lance Walking Ballista depuis sa main quand Monolith et Rings sont en jeu", () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Walking Ballista"]);
    put(s0, "Basalt Monolith", "battlefield");
    put(s0, "Rings of Brighthearth", "battlefield");
    put(s0, "Walking Ballista", "hand");
    for (let i = 0; i < 2; i++) put(s0, "Island", "battlefield");
    for (const p of s0.players.slice(1)) p.life = 10;
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    expect(s.winner).toBe(0);
  }, 120_000);
});

describe("IA Sai : Painter's Servant + Grindstone", () => {
  it("vide la bibliothèque d'un adversaire (et d'un deuxième avec la copie de Rings)", () => {
    const s0 = table(["Painter's Servant", "Grindstone", "Rings of Brighthearth"]);
    const painter = put(s0, "Painter's Servant", "battlefield");
    s0.cards[painter].chosenColor = "U";
    put(s0, "Grindstone", "battlefield");
    put(s0, "Rings of Brighthearth", "battlefield");
    for (let i = 0; i < 6; i++) put(s0, "Island", "battlefield");
    const s = aiPlay(s0, (t) => t.step !== "main1");
    const empty = s.players.filter((p) => p.id !== 0 && p.library.length === 0).length;
    expect(empty).toBe(2);
  }, 120_000);
});

describe("IA Sai en Troll à deux têtes : jamais la bibliothèque du coéquipier", () => {
  // Bob, coéquipier d'Alice, est assis juste après elle ; Carl et Dana sont les adversaires.
  const teams = [0, 0, 1, 1];
  it("Painter's Servant + Grindstone (et la copie de Rings) vident les deux adversaires", () => {
    const s0 = table(["Painter's Servant", "Grindstone", "Rings of Brighthearth"], 7, teams);
    s0.cards[put(s0, "Painter's Servant", "battlefield")].chosenColor = "U";
    put(s0, "Grindstone", "battlefield");
    put(s0, "Rings of Brighthearth", "battlefield");
    for (let i = 0; i < 6; i++) put(s0, "Island", "battlefield");
    const before = s0.players[1].library.length;
    const s = aiPlay(s0, (t) => t.step !== "main1");
    expect(s.players[1].library.length).toBe(before);
    expect(s.players[2].library.length).toBe(0);
    expect(s.players[3].library.length).toBe(0);
  }, 120_000);

  it("Grindstone seule : le coéquipier n'est pas une cible proposée", () => {
    const s0 = table(["Grindstone"], 7, teams);
    const grind = put(s0, "Grindstone", "battlefield");
    const targets = targetOptions(cards, s0, 0, [{ kind: "player", label: "" }], grind).flat();
    expect(targets).toContainEqual({ kind: "player", player: 2 });
    expect(targets).not.toContainEqual({ kind: "player", player: 1 });
  });

  it("répartir des blessures : rien sur le coéquipier, même facile à tuer", () => {
    const s0 = table([], 7, teams);
    const plan = damagePlan(cards, s0, 0, [0, 1, 2, 3].map((player) => ({ kind: "player" as const, player })), new Map(), 80, 1);
    expect(plan.length).toBeGreaterThan(0);
    expect(plan.every((t) => t.kind === "player" && t.player >= 2)).toBe(true);
  });
});

describe("IA Sai : chercher la pièce qui manque", () => {
  it("Whir of Invention va chercher Rings of Brighthearth quand Basalt Monolith est en jeu et Walking Ballista en main", () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Walking Ballista", "Whir of Invention", "Sword of Fire and Ice", "Shimmer Dragon", "Steel Overseer"]);
    put(s0, "Basalt Monolith", "battlefield");
    put(s0, "Walking Ballista", "hand");
    const whir = put(s0, "Whir of Invention", "hand");
    const rings = Object.values(s0.cards).find((c) => c.owner === 0 && c.name === "Rings of Brighthearth")!.iid;
    for (let i = 0; i < 7; i++) put(s0, "Island", "battlefield");
    const s = aiPlay(s0, (t) => t.cards[whir].zone === "graveyard" && !t.pending && !t.stack.length, 200, 400);
    expect(s.cards[rings].zone).toBe("battlefield");
  }, 120_000);

  it("Trinket Mage va chercher Grindstone quand Painter's Servant est en jeu", () => {
    const s0 = table(["Painter's Servant", "Grindstone", "Trinket Mage", "Mox Opal", "Chromatic Star", "Mishra's Bauble", "Walking Ballista"]);
    const painter = put(s0, "Painter's Servant", "battlefield");
    s0.cards[painter].chosenColor = "U";
    const mage = put(s0, "Trinket Mage", "hand");
    const grind = Object.values(s0.cards).find((c) => c.owner === 0 && c.name === "Grindstone")!.iid;
    for (let i = 0; i < 3; i++) put(s0, "Island", "battlefield");
    const s = aiPlay(s0, (t) => t.cards[mage].zone === "battlefield" && !t.pending && !t.stack.length, 200, 400);
    expect(s.cards[grind].zone).toBe("hand");
  }, 120_000);
});

describe("IA Sai : Inventors' Fair va chercher Grindstone", () => {
  it("avec Painter's Servant en jeu et Urza pour le mana, cherche Grindstone, la lance et vide une bibliothèque dans le tour", () => {
    const s0 = table(["Painter's Servant", "Grindstone", "Inventors' Fair", "Urza, Lord High Artificer", "Sai, Master Thopterist", "Skullclamp", "Meekstone", "Chromatic Star", "Sword of Fire and Ice"]);
    const painter = put(s0, "Painter's Servant", "battlefield");
    s0.cards[painter].chosenColor = "W";
    for (const n of ["Inventors' Fair", "Urza, Lord High Artificer", "Sai, Master Thopterist", "Skullclamp", "Meekstone", "Chromatic Star", "Sword of Fire and Ice"]) put(s0, n, "battlefield");
    for (let i = 0; i < 4; i++) put(s0, "Island", "battlefield");
    const grind = Object.values(s0.cards).find((c) => c.owner === 0 && c.name === "Grindstone")!.iid;
    const s = aiPlay(s0, (t) => t.players.some((q) => q.id !== 0 && q.library.length === 0) || t.activePlayer !== 0, 200, 300);
    expect(s.cards[grind].zone).toBe("battlefield");
    expect(s.players.some((q) => q.id !== 0 && q.library.length === 0)).toBe(true);
  }, 120_000);

  it("sans assez de mana pour finir dans le tour, garde Inventors' Fair", () => {
    const s0 = table(["Painter's Servant", "Grindstone", "Inventors' Fair", "Skullclamp", "Meekstone", "Chromatic Star"]);
    const painter = put(s0, "Painter's Servant", "battlefield");
    s0.cards[painter].chosenColor = "W";
    const fair = put(s0, "Inventors' Fair", "battlefield");
    for (const n of ["Skullclamp", "Meekstone", "Chromatic Star"]) put(s0, n, "battlefield");
    for (let i = 0; i < 4; i++) put(s0, "Island", "battlefield");
    const s = aiPlay(s0, (t) => t.activePlayer !== 0, 200, 300);
    expect(s.cards[fair].zone).toBe("battlefield");
  }, 120_000);
});

/** Donne à Bob (joueur 1) une carte du paquet d'Alice, sur le champ de bataille. */
function giveBob(s: GameState, name: string, counters = 0): string {
  const iid = put(s, name, "battlefield");
  s.cards[iid].owner = 1;
  s.cards[iid].controller = 1;
  if (counters) s.cards[iid].counters["+1/+1"] = counters;
  return iid;
}

describe("IA Sai : Arcum Dagsson", () => {
  it("sacrifie son propre jeton (jamais la créature-artefact adverse) et va chercher Ensnaring Bridge face à un gros board", () => {
    const s0 = table(["Arcum Dagsson", "Ensnaring Bridge", "Retrofitter Foundry", "Lightning Greaves", "Sicarian Infiltrator", "Animar, Soul of Elements", "Craterhoof Behemoth", "Ornithopter"]);
    const arcum = put(s0, "Arcum Dagsson", "battlefield");
    put(s0, "Ornithopter", "battlefield");
    for (let i = 0; i < 3; i++) put(s0, "Island", "battlefield");
    const infiltrator = giveBob(s0, "Sicarian Infiltrator");
    giveBob(s0, "Animar, Soul of Elements", 6);
    giveBob(s0, "Craterhoof Behemoth");
    s0.players[0].life = 20;
    const bridge = Object.values(s0.cards).find((c) => c.owner === 0 && c.name === "Ensnaring Bridge")!.iid;
    const s = aiPlay(s0, (t) => t.activePlayer !== 0, 200, 300);
    expect(s.cards[infiltrator].zone).toBe("battlefield");
    expect(s.cards[arcum].tapped || s.cards[bridge].zone === "battlefield").toBe(true);
    expect(s.cards[bridge].zone).toBe("battlefield");
  }, 120_000);
});

describe("IA Sai : chaîne d'Arcum Dagsson (Paradox Engine + Citanul Flute)", () => {
  it("Arcum → Paradox Engine → Flûte → Ornithopter/Memnite → Rings + Monolith → Ballista, et gagne dans le tour", () => {
    const s0 = table(["Sai, Master Thopterist", "Arcum Dagsson", "Paradox Engine", "Citanul Flute", "Ornithopter", "Memnite", "Rings of Brighthearth", "Basalt Monolith", "Walking Ballista", "Retrofitter Foundry", "Aetherflux Reservoir", "Grindstone", "Ensnaring Bridge"]);
    for (const n of ["Sai, Master Thopterist", "Arcum Dagsson", "Retrofitter Foundry", "Aetherflux Reservoir", "Grindstone"]) put(s0, n, "battlefield");
    put(s0, "Citanul Flute", "hand");
    // Un Servo à sacrifier pour la première activation d'Arcum.
    s0.players[0].life = 20;
    const foundry = s0.battlefield.find((i) => s0.cards[i].name === "Retrofitter Foundry")!;
    for (let i = 0; i < 7; i++) put(s0, "Island", "battlefield");
    s0.players[0].manaPool.C = 2;
    let s1 = act(s0, { type: "activate", player: 0, iid: foundry, ability: 1 });
    for (let k = 0; k < 10 && s1.stack.length; k++) s1 = act(s1, { type: "pass", player: s1.priority });
    for (const p of s1.players) if (p.id !== 0) p.life = 8;
    const s = aiPlay(s1, (t) => t.activePlayer !== 0, 400, 300);
    if (s.winner !== 0) console.log(s.log.filter((l) => l.turn === s1.turn).map((l) => l.text).join("\n"));
    expect(s.winner).toBe(0);
  }, 180_000);
});

describe("IA : terrains qui deviennent des créatures", () => {
  it.each([
    ["en phase principale 2", (t: GameState) => { t.step = "main2"; }],
    ["quand le terrain est déjà engagé", (t: GameState) => { t.cards[t.battlefield.find((i) => t.cards[i].name === "Mishra's Factory")!].tapped = true; }],
  ])("n'anime pas Mishra's Factory %s", (_label, setup) => {
    const s0 = table(["Mishra's Factory", "Inkmoth Nexus"]);
    put(s0, "Mishra's Factory", "battlefield");
    put(s0, "Inkmoth Nexus", "battlefield");
    for (let i = 0; i < 4; i++) put(s0, "Island", "battlefield");
    s0.cards[s0.battlefield.find((i) => s0.cards[i].name === "Inkmoth Nexus")!].tapped = true;
    setup(s0);
    const s = aiPlay(s0, (t) => t.activePlayer !== 0, 100, 150);
    expect(s.log.some((l) => l.text.includes("devient un"))).toBe(false);
  }, 60_000);

  it("ne paie jamais l'animation de Mishra's Factory avec Mishra's Factory elle-même", () => {
    const s0 = table(["Mishra's Factory"]);
    const factory = put(s0, "Mishra's Factory", "battlefield");
    // Les adversaires sans bloqueurs : attaquer avec l'Assembly-Worker serait tentant.
    let s = s0;
    for (let k = 0; k < 100 && s.activePlayer === 0 && s.winner === null; k++) {
      const who = whoMustAct(s)!;
      for (const a of aiDecide(cards, s, who, { budgetMs: 150 })) {
        if (a.type === "tapForMana" && a.iid === factory) expect(s.cards[factory].animated, "Factory paie sa propre animation").toBeFalsy();
        s = act(s, a);
      }
    }
    expect(s.log.some((l) => l.text.includes("Mishra's Factory : {1} : devient"))).toBe(false);
  }, 60_000);
});

describe("IA Sai : Basalt Monolith déjà engagé", () => {
  it("paie {3} pour le dégager et lance quand même la boucle", () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Walking Ballista"]);
    const mono = put(s0, "Basalt Monolith", "battlefield");
    s0.cards[mono].tapped = true;
    put(s0, "Rings of Brighthearth", "battlefield");
    const ballista = put(s0, "Walking Ballista", "battlefield");
    s0.cards[ballista].counters["+1/+1"] = 1;
    for (let i = 0; i < 5; i++) put(s0, "Island", "battlefield");
    for (const p of s0.players.slice(1)) p.life = 5;
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    expect(s.winner).toBe(0);
  }, 120_000);
});

describe("IA Sai : mana infini sans Walking Ballista", () => {
  it("fait assez de mana avec Monolith et Rings pour lancer toute sa main", () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Ugin, the Ineffable", "Paradox Engine"]);
    put(s0, "Basalt Monolith", "battlefield");
    put(s0, "Rings of Brighthearth", "battlefield");
    const ugin = put(s0, "Ugin, the Ineffable", "hand");
    const engine = put(s0, "Paradox Engine", "hand");
    for (let i = 0; i < 2; i++) put(s0, "Island", "battlefield");
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0, 600, 400);
    expect(s.cards[ugin].zone).toBe("battlefield");
    expect(s.cards[engine].zone).toBe("battlefield");
  }, 120_000);
});

function toGraveyard(s: GameState, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone === "library")!;
  expect(inst, name).toBeTruthy();
  const p = s.players[0];
  p.library.splice(p.library.indexOf(inst.iid), 1);
  inst.zone = "graveyard";
  p.graveyard.push(inst.iid);
  return inst.iid;
}

describe("IA Sai : Emry + Paradox Engine + Lotus Petal", () => {
  it("boucle avec Aetherflux Reservoir et tue les trois adversaires (50 blessures chacun)", () => {
    const s0 = table(["Emry, Lurker of the Loch", "Paradox Engine", "Lotus Petal", "Aetherflux Reservoir"]);
    for (const n of ["Emry, Lurker of the Loch", "Paradox Engine", "Aetherflux Reservoir"]) put(s0, n, "battlefield");
    toGraveyard(s0, "Lotus Petal");
    put(s0, "Island", "battlefield");
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    expect(s.winner).toBe(0);
    expect(s.turn).toBe(t0);
  }, 120_000);

  it("sans Aetherflux : fait une dizaine de Thopters avec Sai", () => {
    const s0 = table(["Emry, Lurker of the Loch", "Paradox Engine", "Lotus Petal"]);
    for (const n of ["Sai, Master Thopterist", "Emry, Lurker of the Loch", "Paradox Engine"]) put(s0, n, "battlefield");
    toGraveyard(s0, "Lotus Petal");
    put(s0, "Island", "battlefield");
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0 || t.step === "end");
    const thopters = s.battlefield.filter((i) => s.cards[i].name === "Thopter" && s.cards[i].controller === 0).length;
    expect(thopters).toBeGreaterThanOrEqual(8);
  }, 120_000);
});

describe("IA Sai : Urza, Lord High Artificer", () => {
  it("avec Paradox Engine et cinq artefacts, enchaîne les cartes gratuites", () => {
    const s0 = table(["Urza, Lord High Artificer", "Paradox Engine", "Memnite", "Ornithopter", "Mox Opal", "Mishra's Bauble", "Chromatic Sphere", "Myr Retriever", "Steel Overseer", "Hangarback Walker", "Chromatic Star", "Spellskite", "Phyrexian Walker", "Shield Sphere", "Etherium Sculptor", "Metallic Mimic", "Scrap Trawler", "Jeweled Amulet", "Witching Well"]);
    for (const n of ["Urza, Lord High Artificer", "Paradox Engine", "Memnite", "Ornithopter", "Mox Opal", "Myr Retriever"]) put(s0, n, "battlefield");
    // Bibliothèque sans terrains (Urza la mélange avant chaque carte) : les Îles vont au cimetière.
    const p0 = s0.players[0];
    for (const i of p0.library.filter((i) => s0.cards[i].name === "Island")) {
      s0.cards[i].zone = "graveyard";
      p0.graveyard.push(i);
    }
    p0.library = p0.library.filter((i) => s0.cards[i].name !== "Island");
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    const plays = s.log.filter((l) => l.turn === t0 && l.text.includes("jouable gratuitement")).length;
    expect(plays).toBeGreaterThanOrEqual(6);
    expect(s.players[0].library.length).toBeGreaterThan(0);
  }, 120_000);
});

describe("IA Sai : Urza + mana infini", () => {
  it("Basalt Monolith + Rings donnent le mana pour beaucoup de cartes gratuites d'Urza", () => {
    const s0 = table(["Urza, Lord High Artificer", "Basalt Monolith", "Rings of Brighthearth", "Memnite", "Ornithopter", "Mishra's Bauble", "Chromatic Sphere", "Steel Overseer", "Chromatic Star", "Spellskite", "Phyrexian Walker", "Shield Sphere", "Etherium Sculptor", "Metallic Mimic", "Scrap Trawler", "Jeweled Amulet"]);
    for (const n of ["Urza, Lord High Artificer", "Basalt Monolith", "Rings of Brighthearth"]) put(s0, n, "battlefield");
    for (let i = 0; i < 2; i++) put(s0, "Island", "battlefield");
    const p0 = s0.players[0];
    for (const i of p0.library.filter((i) => s0.cards[i].name === "Island")) {
      s0.cards[i].zone = "graveyard";
      p0.graveyard.push(i);
    }
    p0.library = p0.library.filter((i) => s0.cards[i].name !== "Island");
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    const plays = s.log.filter((l) => l.turn === t0 && l.text.includes("jouable gratuitement")).length;
    expect(plays).toBeGreaterThanOrEqual(6);
  }, 120_000);
});

describe("IA Sai : Walking Ballista au cimetière", () => {
  it("Emry la relance depuis le cimetière, puis Monolith + Rings tuent la table", () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Walking Ballista", "Emry, Lurker of the Loch"]);
    for (const n of ["Basalt Monolith", "Rings of Brighthearth", "Emry, Lurker of the Loch"]) put(s0, n, "battlefield");
    toGraveyard(s0, "Walking Ballista");
    for (let i = 0; i < 2; i++) put(s0, "Island", "battlefield");
    for (const p of s0.players.slice(1)) p.life = 8;
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    expect(s.winner).toBe(0);
  }, 120_000);
});

describe("IA Sai : protéger les pièces de combo en combat", () => {
  it.each([
    ["Trinket Mage", 2, []],
    ["Metallic Mimic", 2, []],
    ["Memnite", 1, []],
    ["Arcum Dagsson", 2, []],
    // Rings déjà en jeu : Walking Ballista ne participe pas à un double blocage où elle meurt.
    ["Lodestone Golem", 2, ["Rings of Brighthearth", "Ornithopter", "Memnite"]],
  ])("ne bloque pas avec Walking Ballista pour l'échanger contre %s", (attacker, counters, extraField) => {
    let s = table(["Walking Ballista", attacker as string, ...(extraField as string[])]);
    const ballista = put(s, "Walking Ballista", "battlefield");
    s.cards[ballista].counters["+1/+1"] = counters as number;
    const arcum = put(s, attacker as string, "battlefield");
    s.cards[arcum].controller = 1;
    for (const n of extraField as string[]) put(s, n, "battlefield");
    // Jusqu'aux attaques de Bob.
    for (let guard = 0; guard < 100 && !(s.pending?.kind === "declareAttackers" && s.pending.player === 1); guard++) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    s = act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: arcum, defender: 0 }] });
    for (let guard = 0; guard < 20 && s.pending?.kind !== "declareBlockers"; guard++) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending).toMatchObject({ kind: "declareBlockers", player: 0 });
    const [a] = aiDecide(cards, s, 0, { budgetMs: 800 });
    if (process.env.DEBUG_LOG) console.log(attacker, JSON.stringify(a));
    expect(a).toMatchObject({ type: "declareBlockers" });
    expect(a.type === "declareBlockers" && a.blocks.some((b) => b.blocker === ballista)).toBe(false);
  }, 60_000);
});

describe("IA Sai : valeur des pièces de combo", () => {
  it("Walking Ballista vaut plus quand Rings of Brighthearth est déjà en jeu", () => {
    const s = table(["Walking Ballista", "Rings of Brighthearth"]);
    const ballista = put(s, "Walking Ballista", "battlefield");
    s.cards[ballista].counters["+1/+1"] = 2;
    const alone = saiComboValue(s, 0);
    put(s, "Rings of Brighthearth", "battlefield");
    expect(alone).toBeGreaterThan(0);
    expect(saiComboValue(s, 0)).toBeGreaterThan(alone + 3);
  });
});

describe("IA Sai : situation de Stéphane (Monolith + Rings, Ballista dans la bibliothèque)", () => {
  it("fait du mana, lance Citanul Flute, va chercher Walking Ballista et tue la table", () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Walking Ballista", "Citanul Flute", "Paradox Engine", "Spellskite", "Chief Engineer", "Mycosynth Wellspring", "Inventors' Fair"]);
    for (const n of ["Sai, Master Thopterist", "Basalt Monolith", "Rings of Brighthearth", "Spellskite", "Chief Engineer", "Mycosynth Wellspring", "Inventors' Fair"]) put(s0, n, "battlefield");
    put(s0, "Citanul Flute", "hand");
    put(s0, "Paradox Engine", "hand");
    for (let i = 0; i < 6; i++) put(s0, "Island", "battlefield");
    for (const p of s0.players.slice(1)) p.life = 10;
    const t0 = s0.turn;
    const s = aiPlay(s0, (t) => t.turn > t0);
    expect(s.winner).toBe(0);
  }, 120_000);
});

describe("IA Sai : comme dans l'application (arrêts automatiques activés)", () => {
  /** Comme GameBoard : après chaque coup de l'IA, les passes automatiques des arrêts automatiques. */
  function appPlay(s: GameState, until: (s: GameState) => boolean, isAi: (p: number) => boolean): GameState {
    for (let k = 0; k < 600 && !until(s) && s.winner === null; k++) {
      s = run(s, aiDecide(cards, s, whoMustAct(s)!, { budgetMs: 200 }));
      let guard = 400;
      for (let a = autoAction(cards, s, true, isAi); a && guard-- > 0; a = autoAction(cards, s, true, isAi)) s = act(s, a);
    }
    return s;
  }
  const setup = () => {
    const s0 = table(["Basalt Monolith", "Rings of Brighthearth", "Walking Ballista"]);
    put(s0, "Basalt Monolith", "battlefield");
    put(s0, "Rings of Brighthearth", "battlefield");
    const ballista = put(s0, "Walking Ballista", "battlefield");
    s0.cards[ballista].counters["+1/+1"] = 1;
    for (let i = 0; i < 2; i++) put(s0, "Island", "battlefield");
    for (const p of s0.players.slice(1)) p.life = 5;
    return s0;
  };

  it("l'ordinateur engage lui-même le Monolith en réponse à son dégagement (pas de passe automatique)", () => {
    const s0 = setup();
    const t0 = s0.turn;
    const s = appPlay(s0, (t) => t.turn > t0, () => true);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("même avec les arrêts automatiques d'un humain, la boucle passe (on garde la main pour engager le Monolith)", () => {
    const s0 = setup();
    const t0 = s0.turn;
    const s = appPlay(s0, (t) => t.turn > t0, () => false);
    expect(s.winner).toBe(0);
  }, 120_000);
});
