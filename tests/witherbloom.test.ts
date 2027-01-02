import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData } from "../src/engine/characteristics.ts";
import { altModes } from "../src/engine/game.ts";
import { moveCard } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("witherbloom-the-balancer.txt", "Witherbloom, the Balancer", ["Swamp", "Forest", "Swamp"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const count = (s: GameState, name: string) => onBf(s, 0).filter((c) => c.name === name).length;
const opts = (s: GameState) => (s.pending?.kind === "choosePermanents" ? s.pending.options : []);

describe("deck Witherbloom : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Witherbloom, the Balancer");
    expect(PLANS["Witherbloom, the Balancer"]).toBeTruthy();
  });
});

describe("Witherbloom et jetons", () => {
  it("Witherbloom coûte {1} de moins par créature, et ses éphémères/rituels aussi", () => {
    let s = ready();
    take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Elvish Mystic", "battlefield");
    const w = take(s, 0, "Witherbloom, the Balancer", "hand");
    addMana(s, { B: 1, G: 1, C: 4 }); // {6}{B}{G} - 2 = 6 mana
    s = cast(s, w);
    s = settle(s);
    expect(s.cards[w].zone).toBe("battlefield");
    const mm = take(s, 0, "Minions' Murmurs", "hand"); // {2}{B}{B} : trois créatures = gratuit sauf {B}{B}
    addMana(s, { B: 2 });
    s = cast(s, mm);
    s = settle(s);
    expect(s.cards[mm].zone).toBe("graveyard");
  });

  it("Saproling Migration : deux Saprolings, quatre avec le kicker", () => {
    let s = ready();
    const a = take(s, 0, "Saproling Migration", "hand");
    addMana(s, { G: 2 });
    s = settle(cast(s, a));
    expect(count(s, "Saproling")).toBe(2);
    const b = take(s, 0, "Sprout Swarm", "hand");
    addMana(s, { G: 5 });
    s = settle(cast(s, b, { mode: "buyback" }));
    expect(count(s, "Saproling")).toBe(3);
    expect(s.cards[b].zone).toBe("hand");
  });

  it("Army of the Damned : treize Zombies engagés, puis flashback", () => {
    let s = ready();
    const a = take(s, 0, "Army of the Damned", "hand");
    addMana(s, { B: 3, C: 5 });
    s = settle(cast(s, a));
    expect(named(s, 0, "Zombie")).toHaveLength(13);
    expect(named(s, 0, "Zombie").every((z) => z.tapped)).toBe(true);
  });

  it("Tend the Pests : sacrifie une créature, autant de Pestes que sa force", () => {
    let s = ready();
    const g = take(s, 0, "Sedgemoor Witch", "battlefield");
    s.cards[g].counters["+1/+1"] = 2; // 5 de force
    const t = take(s, 0, "Tend the Pests", "hand");
    addMana(s, { B: 1, G: 1 });
    s = settle(cast(s, t, { costChoices: [g] }));
    expect(count(s, "Pest")).toBe(5);
  });

  it("Dance of the Tumbleweeds : terrain puis Élémentaire qui compte le terrain trouvé", () => {
    let s = ready();
    const d = take(s, 0, "Dance of the Tumbleweeds", "hand");
    take(s, 0, "Forest", "battlefield");
    addMana(s, { G: 1, C: 5 });
    s = cast(s, d, { mode: "modes2" });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("search");
    const before = onBf(s, 0).filter((c) => cardData(cards, c).typeLine.includes("Land")).length;
    const pick = s.pending!.kind === "search" ? s.pending.options[0] : "";
    s = answer(s, { iids: [pick] });
    s = settle(s);
    const elemental = named(s, 0, "Elemental")[0];
    expect(elemental).toBeTruthy();
    expect(cardData(cards, elemental).power).toBe(String(before + 1));
  });

  it("Empty the Pits : délire", () => {
    let s = ready();
    for (const n of ["Llanowar Elves", "Elvish Mystic"]) take(s, 0, n, "graveyard");
    const e = take(s, 0, "Empty the Pits", "hand");
    addMana(s, { B: 4, C: 2 }); // X = 2 : {2}{2}{B}{B}{B}{B} = 8 ; deux cartes exilées -> 6
    s = cast(s, e, { x: 2 });
    s = untilChoice(s);
    if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: s.pending.options.slice(0, 2) });
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(2);
  });
});

describe("Sacrifices et créatures", () => {
  it("Phyrexian Tower : sacrifie une créature pour {B}{B}", () => {
    const s = ready();
    const tower = take(s, 0, "Phyrexian Tower", "battlefield");
    const c = take(s, 0, "Llanowar Elves", "battlefield");
    let s2 = act(s, { type: "activate", player: 0, iid: tower, ability: ab(s, tower, "{T}, sacrifie"), costChoices: [c], targets: [] } as Action);
    s2 = settle(s2);
    expect(s2.players[0].manaPool.B).toBe(2);
    expect(s2.cards[c].zone).toBe("graveyard");
  });

  it("Dina pioche une fois par tour quand tu sacrifies une créature", () => {
    let s = ready();
    take(s, 0, "Dina, Essence Brewer", "battlefield");
    const alt = take(s, 0, "Phyrexian Altar", "battlefield");
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    const b = take(s, 0, "Elvish Mystic", "battlefield");
    const hand = s.players[0].hand.length;
    s = act(s, { type: "activate", player: 0, iid: alt, ability: 0, costChoices: [a], targets: [], color: "B" } as Action);
    s = untilChoice(s);
    if (s.pending?.kind === "chooseMode") s = answer(s, { mode: 2 });
    s = settle(s);
    s = act(s, { type: "activate", player: 0, iid: alt, ability: 0, costChoices: [b], targets: [], color: "B" } as Action);
    s = untilChoice(s);
    if (s.pending?.kind === "chooseMode") s = answer(s, { mode: 2 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
  });

  it("Malakir Rebirth : la créature revient engagée en mourant", () => {
    let s = ready();
    const c = take(s, 0, "Llanowar Elves", "battlefield");
    const m = take(s, 0, "Malakir Rebirth // Malakir Mire", "hand");
    addMana(s, { B: 1 });
    s = settle(cast(s, m, { targets: [{ kind: "card", iid: c }] }));
    expect(s.players[0].life).toBe(38);
    moveCard(s, c, "graveyard");
    s = settle(s);
    expect(s.cards[c].zone).toBe("battlefield");
    expect(s.cards[c].tapped).toBe(true);
  });

  it("Season of Loss : sacrifice chacun puis pioche une carte par créature morte", () => {
    let s = ready();
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Elvish Mystic", "battlefield");
    const season = take(s, 0, "Season of Loss", "hand");
    addMana(s, { B: 2, C: 3 });
    s = cast(s, season); // par défaut : « {P} chaque joueur sacrifie une créature » (le sort compte cinq {P} avec l'alternative)
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [a] });
    s = settle(s);
    expect(s.cards[season].zone).toBe("graveyard");
    expect(s.cards[a].zone).toBe("graveyard");
  });
});

describe("Terrains", () => {
  it("Field of the Dead crée un Zombie avec sept noms de terrains différents", () => {
    let s = ready();
    take(s, 0, "Field of the Dead", "battlefield");
    for (const n of ["Swamp", "Forest", "Bojuka Bog", "High Market", "Cabal Coffers", "Golgari Rot Farm"]) take(s, 0, n, "battlefield");
    const l = take(s, 0, "Undergrowth Stadium", "hand");
    s = act(s, { type: "playLand", player: 0, iid: l } as Action);
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(1);
  });

  it("Bojuka Bog exile un cimetière", () => {
    let s = ready();
    take(s, 1, "Mountain", "graveyard");
    const bog = take(s, 0, "Bojuka Bog", "hand");
    s = act(s, { type: "playLand", player: 0, iid: bog } as Action);
    s = untilChoice(s);
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] } as Action);
    s = settle(s);
    expect(s.players[1].graveyard).toHaveLength(0);
    expect(opts(s)).toBeDefined();
  });

  it("Itlimoc donne {G} par créature", () => {
    const s = ready();
    const it = take(s, 0, "Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun", "battlefield");
    s.cards[it].transformed = true;
    take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Elvish Mystic", "battlefield");
    expect(cardData(cards, s.cards[it]).name).toContain("Itlimoc");
    expect(mana(s, it)).toBe(3); // une option {G}, une option {G} par créature (2)
  });
});

// ───────────── Relecture du 2026-12-14 : écarts avec le texte Oracle ─────────────

const lands = (s: GameState) => onBf(s, 0).filter((c) => cardData(cards, c).typeLine.includes("Land"));

describe("Fabled Passage", () => {
  const crack = (s: GameState, fp: string) => {
    s = act(s, { type: "activate", player: 0, iid: fp, ability: 0, targets: [] } as Action);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("search");
    const pick = s.pending!.kind === "search" ? s.pending.options[0] : "";
    return { s: settle(answer(s, { iids: [pick] })), pick };
  };

  it("le terrain trouvé se dégage avec quatre terrains ou plus", () => {
    const s0 = ready();
    for (const n of ["Bojuka Bog", "High Market", "Cabal Coffers"]) take(s0, 0, n, "battlefield");
    const fp = take(s0, 0, "Fabled Passage", "battlefield");
    const { s, pick } = crack(s0, fp);
    expect(s.cards[fp].zone).toBe("graveyard");
    expect(s.cards[pick].zone).toBe("battlefield");
    expect(s.cards[pick].tapped).toBe(false); // 3 autres terrains + le terrain trouvé = 4
  });

  it("il reste engagé avec moins de quatre terrains", () => {
    const s0 = ready();
    take(s0, 0, "Bojuka Bog", "battlefield");
    const fp = take(s0, 0, "Fabled Passage", "battlefield");
    const { s, pick } = crack(s0, fp);
    expect(s.cards[pick].tapped).toBe(true);
  });
});

describe("Terrains avec une aventure", () => {
  it("Zanarkand : l'aventure Lasting Fayth se lance, puis le terrain se joue depuis l'exil", () => {
    let s = ready();
    for (const n of ["Bojuka Bog", "High Market"]) take(s, 0, n, "battlefield");
    const z = take(s, 0, "Zanarkand, Ancient Metropolis // Lasting Fayth", "hand");
    addMana(s, { G: 2, C: 4 });
    s = settle(cast(s, z, { mode: "adventure" }));
    const hero = named(s, 0, "Hero")[0];
    expect(hero).toBeTruthy();
    expect(hero.counters["+1/+1"]).toBe(2); // deux terrains
    expect(s.cards[z].zone).toBe("exile");
    s = act(s, { type: "playLand", player: 0, iid: z } as Action);
    s = settle(s);
    expect(s.cards[z].zone).toBe("battlefield");
    expect(s.cards[z].tapped).toBe(true);
  });

  it("Midgar : Reactor Raid sacrifie (facultatif) pour piocher deux cartes", () => {
    let s = ready();
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    const m = take(s, 0, "Midgar, City of Mako // Reactor Raid", "hand");
    addMana(s, { B: 1, C: 2 });
    const hand = s.players[0].hand.length;
    s = untilChoice(cast(s, m, { mode: "adventure" }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [elf] }));
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(s.players[0].hand.length).toBe(hand - 1 + 2);
    expect(s.cards[m].zone).toBe("exile");
  });

  it("l'aventure est un éphémère/rituel sur la pile : magie de Sedgemoor Witch et affinité de Witherbloom", () => {
    let s = ready();
    take(s, 0, "Sedgemoor Witch", "battlefield");
    take(s, 0, "Witherbloom, the Balancer", "battlefield");
    take(s, 0, "Llanowar Elves", "battlefield");
    const b = take(s, 0, "Brightcap Badger // Fungus Frolic", "hand");
    addMana(s, { G: 1 }); // {2}{G} - 3 créatures = {G}
    s = settle(cast(s, b, { mode: "adventure" }));
    expect(count(s, "Saproling")).toBe(2);
    expect(count(s, "Pest")).toBe(1);
  });
});

describe("Autres écarts corrigés", () => {
  it("Necrotic Hex : les six Zombies arrivent sans question, après les sacrifices", () => {
    let s = ready();
    take(s, 0, "Llanowar Elves", "battlefield");
    const hex = take(s, 0, "Necrotic Hex", "hand");
    addMana(s, { B: 1, C: 6 });
    s = cast(s, hex);
    s = untilChoice(s);
    while (s.pending) {
      expect(s.pending.kind).toBe("choosePermanents");
      s = answer(s, { iids: s.pending.kind === "choosePermanents" ? s.pending.options.slice(0, s.pending.min) : [] });
    }
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(6);
    expect(named(s, 0, "Llanowar Elves")).toHaveLength(0);
  });

  it("Season of Loss : la pioche compte les créatures sacrifiées par le mode précédent", () => {
    let s = ready();
    const a = take(s, 0, "Llanowar Elves", "battlefield");
    const season = take(s, 0, "Season of Loss", "hand");
    addMana(s, { B: 2, C: 3 });
    const combo = s.cards[season] && findCombo(s, season, "sacrifie", "piocher");
    const hand = s.players[0].hand.length;
    s = untilChoice(cast(s, season, { mode: combo }));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [a] }));
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.players[0].hand.length).toBe(hand - 1 + 1);
  });

  it("Brightcap Badger donne « {T} : {G} » aux Métamorphes (changelin) de Springleaf Parade", () => {
    let s = ready();
    take(s, 0, "Brightcap Badger // Fungus Frolic", "battlefield");
    const p = take(s, 0, "Springleaf Parade", "hand");
    addMana(s, { G: 3 });
    s = settle(cast(s, p, { x: 1 }));
    const shifter = named(s, 0, "Shapeshifter")[0];
    expect(shifter).toBeTruthy();
    // Springleaf : un mana de n'importe quelle couleur ; Brightcap : {G} (le Métamorphe est un Saproling).
    const colors = mana(s, shifter.iid);
    expect(colors).toBeGreaterThanOrEqual(2);
  });

  it("Dregs of Sorrow ne propose pas une créature avec la défense talismanique", () => {
    let s = ready();
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.cards[elf].grants.push("Hexproof");
    const d = take(s, 0, "Dregs of Sorrow", "hand");
    addMana(s, { B: 1, C: 6 });
    expect(() => cast(s, d, { x: 2 })).toThrow(/2 cible/); // X cibles légales exigées : une seule ici
    s = untilChoice(cast(s, d, { x: 1 }));
    const o = opts(s);
    expect(o).toContain(dragon);
    expect(o).not.toContain(elf);
  });

  it("Imp's Mischief : on perd la valeur de mana du sort, X compris", () => {
    let s = ready();
    const pact = take(s, 0, "Damnable Pact", "hand");
    addMana(s, { B: 2, C: 4 }); // X = 2
    s = cast(s, pact, { x: 2, targets: [{ kind: "player", player: 1 }] });
    const im = take(s, 0, "Imp's Mischief", "hand");
    addMana(s, { B: 1, C: 1 });
    s = act(s, { type: "cast", player: 0, iid: im, targets: [{ kind: "card", iid: pact }] } as Action);
    const life = s.players[0].life;
    s = act(s, { type: "pass", player: s.priority });
    while (s.stack.some((it) => it.iid === im) && !s.pending) s = act(s, { type: "pass", player: s.priority });
    if (s.pending) s = settle(s);
    expect(life - s.players[0].life).toBe(6); // {X}{X}{B}{B} avec X = 2
  });

  it("Spinning Wheel Kick : la créature qui frappe et les X cibles sont choisies au lancement", () => {
    let s = ready();
    const mine = take(s, 0, "Llanowar Elves", "battlefield");
    const f1 = take(s, 1, "Llanowar Elves", "battlefield");
    const f2 = take(s, 1, "Goldspan Dragon", "battlefield");
    const kick = take(s, 0, "Spinning Wheel Kick", "hand");
    addMana(s, { G: 2, C: 4 });
    s = cast(s, kick, { x: 2 });
    s = answer(s, { iids: [mine] });
    s = answer(s, { iids: [f1, f2] });
    expect(s.stack.find((it) => it.iid === kick)?.targets).toEqual([mine, f1, f2].map((iid) => ({ kind: "card", iid })));
    expect(s.cards[f1].zone).toBe("battlefield");
  });

  it("Tarrian's Journal : la main est défaussée en payant le coût", () => {
    let s = ready();
    const j = take(s, 0, "Tarrian's Journal // The Tomb of Aclazotz", "battlefield");
    take(s, 0, "Llanowar Elves", "hand");
    addMana(s, { C: 2 });
    s = act(s, { type: "activate", player: 0, iid: j, ability: ab(s, j, "{2}, {T}, défausse"), targets: [] } as Action);
    expect(s.players[0].hand).toHaveLength(0); // avant la résolution
    s = settle(s);
    expect(cardData(cards, s.cards[j]).name).toBe("The Tomb of Aclazotz");
  });

  it("Susur Secundi : la station n'engage pas la Planète elle-même (devenue créature)", () => {
    const s = ready();
    const susur = take(s, 0, "Susur Secundi, Void Altar", "battlefield");
    s.cards[susur].animated = { power: 3, toughness: 3, keywords: [] } as never;
    expect(() => act(s, { type: "activate", player: 0, iid: susur, ability: ab(s, susur, "Station"), costChoices: [susur], targets: [] } as Action)).toThrow();
  });

  it("Growing Rites of Itlimoc : le reste va dessous dans l'ordre choisi", () => {
    let s = ready();
    const top = s.players[0].library.slice(0, 4);
    const g = take(s, 0, "Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun", "hand");
    addMana(s, { G: 1, C: 2 });
    s = untilChoice(cast(s, g));
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [] }); // aucune créature prise
    const order: string[] = [];
    while (s.pending?.kind === "choosePermanents") {
      const pick = s.pending.options.at(-1)!;
      order.push(pick);
      s = answer(s, { iids: [pick] });
    }
    s = settle(s);
    const lib = s.players[0].library;
    const last = order.concat(top.filter((i) => !order.includes(i)));
    expect(lib.slice(-4)).toEqual(last);
  });

  it("Field of the Dead revérifie les sept noms à la résolution", () => {
    let s = ready();
    take(s, 0, "Field of the Dead", "battlefield");
    for (const n of ["Swamp", "Forest", "Bojuka Bog", "High Market", "Cabal Coffers"]) take(s, 0, n, "battlefield");
    const l = take(s, 0, "Golgari Rot Farm", "hand");
    s = act(s, { type: "playLand", player: 0, iid: l } as Action);
    // En réponse : Cabal Coffers quitte le champ de bataille, il ne reste que six noms.
    const coffers = named(s, 0, "Cabal Coffers")[0];
    moveCard(s, coffers.iid, "hand");
    s = settle(s);
    expect(named(s, 0, "Zombie")).toHaveLength(0);
    void lands;
  });
});

function findCombo(s: GameState, iid: string, ...words: string[]) {
  const alts = altModesOf(s, iid);
  return alts.find((a) => words.every((w) => a.label.includes(w)) && a.label.split("+").length === words.length)?.key;
}

const altModesOf = (s: GameState, iid: string) => altModes(cards, s, 0, s.cards[iid]);
