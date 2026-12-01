import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame, playableLands } from "../src/engine/game.ts";
import { dealDamage } from "../src/engine/ops.ts";
import { cardData, isArtifact, power } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Birthing Pod",
  "Sunshower Druid",
  "Imperial Recruiter",
  "Chord of Calling",
  "Elvish Spirit Guide",
  "Supportive Parents",
  "Badgermole Cub",
  "Phyrexian Metamorph",
  "Hydroelectric Specimen // Hydroelectric Laboratory",
  "Mental Misstep",
  "Spider-Punk",
  "Hexing Squelcher",
  "Batroc the Leaper",
  "Summoner's Pact",
  "Wan Shi Tong, Librarian",
  "Vibrance",
  "Phyrexian Revoker",
  "Tam, Mindful First-Year",
  "Yoshimaru, Scrappy Stray",
  "Spellskite",
  "Sicarian Infiltrator",
];
const animar = {
  name: "Animar",
  commanders: ["Animar, Soul of Elements"],
  cards: [{ name: "Forest", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["Bristly Bill, Spine Sower"],
  cards: [{ name: "Forest", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Sakura-Tribe Elder", count: 1 }, { name: "Walking Ballista", count: 1 }, { name: "Essence Sliver", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: animar }, { name: "Bob", deck: foe }], "duel", 7);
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

function resolveAll(s: GameState): GameState {
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

const abilityIndex = (s: GameState, iid: string, re: RegExp) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => re.test(a.label));

describe("Animar", () => {
  it("protection contre le blanc : les blessures d'une source blanche sont prévenues", () => {
    const s = ready();
    const animarId = take(s, 0, "Animar, Soul of Elements", "battlefield");
    const white = take(s, 1, "Essence Sliver", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "graveyard");
    dealDamage(s, cards, s.cards[white], { kind: "card", iid: animarId }, 3);
    expect(s.cards[animarId].damage).toBe(0);
    dealDamage(s, cards, s.cards[bolt], { kind: "card", iid: animarId }, 1);
    expect(s.cards[animarId].damage).toBe(1);
  });

  it("chaque créature lancée ajoute un marqueur, qui réduit le coût des créatures", () => {
    let s = ready();
    const animarId = take(s, 0, "Animar, Soul of Elements", "battlefield");
    const druid = take(s, 0, "Sunshower Druid", "hand");
    s.players[0].manaPool.G = 1;
    s = act(s, { type: "cast", player: 0, iid: druid });
    s = resolveAll(s);
    expect(s.cards[animarId].counters["+1/+1"]).toBe(1);
    // Imperial Recruiter ({2}{R}) coûte maintenant {1}{R}.
    const rec = take(s, 0, "Imperial Recruiter", "hand");
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: animarId }] });
    s = resolveAll(s);
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 1, C: 0 };
    s = act(s, { type: "cast", player: 0, iid: rec });
    expect(s.cards[rec].zone).toBe("stack");
  });
});

describe("recherches et coûts", () => {
  it("Birthing Pod sacrifie une créature pour chercher celle de valeur de mana +1", () => {
    let s = ready();
    const pod = take(s, 0, "Birthing Pod", "battlefield");
    const druid = take(s, 0, "Sunshower Druid", "battlefield");
    s.players[0].manaPool.G = 2;
    s = act(s, { type: "activate", player: 0, iid: pod, ability: 0, costChoices: [druid] });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("search");
    const options = (s.pending as { options: string[] }).options.map((i) => s.cards[i].name);
    expect(options).toContain("Badgermole Cub");
    expect(options).not.toContain("Imperial Recruiter");
  });

  it("Chord of Calling : la convocation engage une créature pour payer", () => {
    let s = ready();
    const chord = take(s, 0, "Chord of Calling", "hand");
    const druid = take(s, 0, "Sunshower Druid", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: chord, ability: abilityIndex(s, chord, /Convocation/), costChoices: [druid] });
    expect(s.cards[druid].tapped).toBe(true);
    s.players[0].manaPool.G = 3;
    s = act(s, { type: "cast", player: 0, iid: chord, x: 1 });
    expect(s.cards[chord].zone).toBe("stack");
    expect(s.players[0].manaPool.G).toBe(0);
  });

  it("Elvish Spirit Guide s'exile de la main pour {G}", () => {
    let s = ready();
    const esg = take(s, 0, "Elvish Spirit Guide", "hand");
    s = act(s, { type: "activate", player: 0, iid: esg, ability: 0 });
    expect(s.players[0].manaPool.G).toBe(1);
    expect(s.cards[esg].zone).toBe("exile");
  });

  it("Supportive Parents engage deux créatures ; Badgermole Cub ajoute {G} quand une créature s'engage pour du mana", () => {
    let s = ready();
    const parents = take(s, 0, "Supportive Parents", "battlefield");
    const druid = take(s, 0, "Sunshower Druid", "battlefield");
    take(s, 0, "Badgermole Cub", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: parents, ability: 0, costChoices: [parents, druid] });
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 1 });
    expect(s.players[0].manaPool.U).toBe(1);
    expect(s.cards[druid].tapped).toBe(true);
  });

  it("Summoner's Pact : sans payer à l'entretien, on perd la partie", () => {
    let s = ready();
    const pact = take(s, 0, "Summoner's Pact", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: pact }));
    expect(s.pending?.kind).toBe("search");
    s = act(s, { type: "choose", player: 0, iids: [] });
    expect(s.players[0].pacts).toBe(1);
    let guard = 80;
    while (!(s.pending?.kind === "yesNo" && s.pending.key === "pactPay") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    s = act(s, { type: "choose", player: 0, yes: false });
    expect(s.players[0].lost).toBe(true);
  });
});

describe("copies et cartes doubles", () => {
  it("Phyrexian Metamorph copie une créature et devient un artefact", () => {
    let s = ready();
    const ballista = take(s, 1, "Walking Ballista", "battlefield");
    s.cards[ballista].counters["+1/+1"] = 2;
    const meta = take(s, 0, "Phyrexian Metamorph", "hand");
    take(s, 0, "Sunshower Druid", "battlefield");
    s.players[0].manaPool = { W: 0, U: 1, B: 0, R: 0, G: 0, C: 3 };
    s = resolveAll(act(s, { type: "cast", player: 0, iid: meta }));
    expect(s.pending?.kind).toBe("choosePermanents");
    const druid = Object.values(s.cards).find((c) => c.name === "Sunshower Druid")!.iid;
    s = act(s, { type: "choose", player: 0, iids: [druid] });
    const card = cardData(cards, s.cards[meta]);
    expect(card.name).toBe("Sunshower Druid");
    expect(isArtifact(card)).toBe(true);
    expect(s.cards[meta].zone).toBe("battlefield");
    // La capacité « quand arrive » de la copie se déclenche.
    expect(s.pending?.kind).toBe("triggerTargets");
  });

  it("Phyrexian Metamorph copiant une légende : la règle des légendes s'applique", () => {
    let s = ready();
    const yoshi = take(s, 0, "Yoshimaru, Scrappy Stray", "battlefield");
    const meta = take(s, 0, "Phyrexian Metamorph", "hand");
    s.players[0].manaPool = { W: 0, U: 1, B: 0, R: 0, G: 0, C: 3 };
    s = resolveAll(act(s, { type: "cast", player: 0, iid: meta }));
    s = act(s, { type: "choose", player: 0, iids: [yoshi] });
    const yoshis = s.battlefield.filter((i) => cardData(cards, s.cards[i]).name === "Yoshimaru, Scrappy Stray");
    expect(yoshis).toHaveLength(1);
  });

  it("Hydroelectric Laboratory se joue comme terrain (face arrière)", () => {
    let s = ready();
    const hyd = take(s, 0, "Hydroelectric Specimen // Hydroelectric Laboratory", "hand");
    expect(playableLands(cards, s, 0)).toContain(hyd);
    s = act(s, { type: "playLand", player: 0, iid: hyd });
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: false });
    expect(s.cards[hyd].tapped).toBe(true);
    s.cards[hyd].tapped = false;
    s = act(s, { type: "tapForMana", player: 0, iid: hyd, color: "U" });
    expect(s.players[0].manaPool.U).toBe(1);
  });
});

describe("contre-sorts et protections", () => {
  it("Spellskite ne peut prendre que les cibles pour lesquelles il est légal", () => {
    let s = ready();
    const skite = take(s, 0, "Spellskite", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    const misstep = take(s, 0, "Mental Misstep", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "cast", player: 0, iid: misstep, targets: [{ kind: "card", iid: bolt }] });
    s = act(s, { type: "activate", player: 0, iid: skite, ability: 0 });
    s = act(s, { type: "pass", player: 0 });
    s = act(s, { type: "pass", player: 1 });
    // Mental Misstep cible un sort : Spellskite n'est pas une cible légale, seul Lightning Bolt est proposé.
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = s.pending?.kind === "chooseMode" ? s.pending.modes : [];
    expect(modes).toHaveLength(2);
    expect(modes[1]).toContain("Lightning Bolt");
  });

  it("Escouade : on choisit le nombre de copies, réduction d'Animar comprise", () => {
    let s = ready();
    const animarId = take(s, 0, "Animar, Soul of Elements", "battlefield");
    s.cards[animarId].counters["+1/+1"] = 4;
    const sic = take(s, 0, "Sicarian Infiltrator", "hand");
    // {X}{X}{2}{U} avec X = 4 : 10 génériques - 4 (Animar) = 6.
    s.players[0].manaPool = { W: 0, U: 1, B: 0, R: 0, G: 0, C: 6 };
    s = act(s, { type: "cast", player: 0, iid: sic, mode: "squad", x: 4 });
    let guard = 20;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: s.pending.player, yes: true });
      else if (s.pending) break;
      else s = act(s, { type: "pass", player: s.priority });
    }
    const copies = s.battlefield.filter((i) => s.cards[i].name === "Sicarian Infiltrator");
    expect(copies).toHaveLength(5);
  });

  it("Mental Misstep contrecarre un sort de valeur de mana 1, sauf avec Spider-Punk", () => {
    let s = ready();
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    const misstep = take(s, 0, "Mental Misstep", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    s = act(s, { type: "pass", player: 1 });
    s.players[0].manaPool.U = 1;
    s = act(s, { type: "cast", player: 0, iid: misstep, targets: [{ kind: "card", iid: bolt }] });
    s = resolveAll(s);
    expect(s.cards[bolt].zone).toBe("graveyard");
    expect(s.players[0].life).toBe(20);

    let t = ready();
    take(t, 0, "Spider-Punk", "battlefield");
    const bolt2 = take(t, 1, "Lightning Bolt", "hand");
    const misstep2 = take(t, 0, "Mental Misstep", "hand");
    t.priority = 1;
    t.players[1].manaPool.R = 1;
    t = act(t, { type: "cast", player: 1, iid: bolt2, targets: [{ kind: "player", player: 0 }] });
    t = act(t, { type: "pass", player: 1 });
    t.players[0].manaPool.U = 1;
    t = act(t, { type: "cast", player: 0, iid: misstep2, targets: [{ kind: "card", iid: bolt2 }] });
    t = resolveAll(t);
    expect(t.players[0].life).toBe(17);
  });

  it("Hexing Squelcher : ward — payer 2 PV", () => {
    let s = ready();
    const sq = take(s, 0, "Hexing Squelcher", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: sq }] });
    let guard = 10;
    while (!s.pending && s.stack.length && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 1, yes: true });
    expect(s.players[1].life).toBe(18);
    s = resolveAll(s);
    expect(s.cards[sq].zone).toBe("graveyard");
  });

  it("Tam : les sorts adverses de la même couleur ne peuvent pas cibler tes autres créatures", () => {
    let s = ready();
    take(s, 0, "Tam, Mindful First-Year", "battlefield");
    const punk = take(s, 0, "Spider-Punk", "battlefield");
    const druid = take(s, 0, "Sunshower Druid", "battlefield");
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 2;
    expect(() => act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: punk }] })).toThrow();
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: druid }] });
    expect(s.cards[bolt].zone).toBe("stack");
  });

  it("Phyrexian Revoker bloque les capacités de la carte nommée", () => {
    let s = ready();
    const ballista = take(s, 1, "Walking Ballista", "battlefield");
    s.cards[ballista].counters["+1/+1"] = 2;
    const rev = take(s, 0, "Phyrexian Revoker", "hand");
    s.players[0].manaPool.C = 2;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: rev }));
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = (s.pending as { modes: string[] }).modes;
    s = act(s, { type: "choose", player: 0, mode: modes.indexOf("Walking Ballista") });
    s.priority = 1;
    expect(() => act(s, { type: "activate", player: 1, iid: ballista, ability: 1, targets: [{ kind: "player", player: 0 }] })).toThrow(/Revoker/);
  });
});

describe("kicker, X et mana dépensé", () => {
  it("Batroc avec deux kicks : deux marqueurs et deux cibles", () => {
    let s = ready();
    const batroc = take(s, 0, "Batroc the Leaper", "hand");
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 5, C: 0 };
    s = resolveAll(act(s, { type: "cast", player: 0, iid: batroc, mode: "kick2" }));
    s = resolveAll(s);
    expect(s.cards[batroc].counters["+1/+1"]).toBe(2);
    expect(power(cards, s, s.cards[batroc])).toBe(4);
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = (s.pending as { modes: string[] }).modes;
    s = act(s, { type: "choose", player: 0, mode: modes.indexOf("Bob") });
    expect(s.players[1].life).toBe(16);
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 0 });
    expect(s.pending).toBeNull();
  });

  it("Wan Shi Tong : X marqueurs, et pioche quand un adversaire fouille sa bibliothèque", () => {
    let s = ready();
    const wst = take(s, 0, "Wan Shi Tong, Librarian", "hand");
    s.players[0].manaPool = { W: 0, U: 2, B: 0, R: 0, G: 4, C: 0 };
    const hand = s.players[0].hand.length;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: wst, x: 4 }));
    s = resolveAll(s);
    expect(s.cards[wst].counters["+1/+1"]).toBe(4);
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
    const elder = take(s, 1, "Sakura-Tribe Elder", "battlefield");
    s.priority = 1;
    s = act(s, { type: "activate", player: 1, iid: elder, ability: 0 });
    s = resolveAll(s);
    s = act(s, { type: "choose", player: 1, iids: [] });
    s = resolveAll(s);
    expect(s.cards[wst].counters["+1/+1"]).toBe(5);
  });

  it("Vibrance lancée avec {R}{R} inflige 3 blessures", () => {
    let s = ready();
    const vib = take(s, 0, "Vibrance", "hand");
    s.players[0].manaPool = { W: 0, U: 0, B: 0, R: 2, G: 0, C: 0 };
    s = act(s, { type: "cast", player: 0, iid: vib, mode: "evoke" });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(17);
    expect(s.cards[vib].zone).toBe("graveyard");
  });
});
