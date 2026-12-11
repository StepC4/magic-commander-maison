import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { moveCard } from "../src/engine/ops.ts";
import type { Action, Attack, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("excava-the-risen-past.txt", "Excava, the Risen Past", ["Plains", "Mountain", "Plains"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const target = (iid: string) => [{ kind: "card", iid }];
const pt = (s: GameState, iid: string) => [power(cards, s, s.cards[iid]), toughness(cards, s, s.cards[iid])];
const flush = (s: GameState): GameState => settle(s);
function fight(s: GameState, attacks: Attack[]): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks });
  return s;
}

describe("deck Excava : couverture", () => {
  it("96 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Excava, the Risen Past");
    expect(PLANS["Excava, the Risen Past"]).toBeTruthy();
  });
});

describe("Sorts et sagas", () => {
  it("Split Up : détruit les créatures engagées seulement", () => {
    let s = ready();
    const a = take(s, 0, "Mother of Runes", "battlefield");
    const b = take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[a].tapped = true;
    const sp = take(s, 0, "Split Up", "hand");
    addMana(s, { W: 2, C: 1 });
    s = settle(cast(s, sp, { alt: "modes1" }));
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[b].zone).toBe("battlefield");
  });

  it("Ceaseless Conflict : un Esprit 3/2 par créature non-jeton à moi détruite", () => {
    let s = ready();
    const a = take(s, 0, "Mother of Runes", "battlefield");
    const b = take(s, 0, "Benevolent Bodyguard", "battlefield");
    take(s, 1, "Llanowar Elves", "battlefield");
    const sp = take(s, 0, "Ceaseless Conflict", "hand");
    addMana(s, { W: 2, C: 3 });
    s = settle(cast(s, sp));
    expect(s.cards[a].zone).toBe("graveyard");
    expect(s.cards[b].zone).toBe("graveyard");
    const spirits = named(s, 0, "Spirit");
    expect(spirits.length).toBe(2);
    expect(pt(s, spirits[0].iid)).toEqual([3, 2]);
  });

  it("Erode : détruit la créature, son contrôleur cherche un terrain de base engagé", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const sp = take(s, 0, "Erode", "hand");
    addMana(s, { W: 1 });
    const lands = onBf(s, 1).filter((c) => c.name === "Mountain").length;
    s = untilChoice(cast(s, sp, { targets: target(foe) }));
    if (s.pending?.kind === "search") s = answer(s, { iids: [s.pending.options[0]] });
    s = settle(s);
    expect(s.cards[foe].zone).toBe("graveyard");
    expect(onBf(s, 1).filter((c) => c.name === "Mountain").length).toBe(lands + 1);
  });

  it("Fable of the Mirror-Breaker : chapitre I crée le Gobelin Chaman ; chapitre III la transforme", () => {
    let s = ready();
    const f = take(s, 0, "Fable of the Mirror-Breaker // Reflection of Kiki-Jiki", "hand");
    addMana(s, { R: 1, C: 2 });
    s = flush(cast(s, f));
    expect(named(s, 0, "Goblin Shaman").length).toBe(1);
    expect(s.cards[f].counters.lore).toBe(1);
    s.cards[f].counters.lore = 2;
    s = flush(untilChoice(s));
    // Chapitre III : passe les deux premiers chapitres à la main.
    s.cards[f].counters.lore = 2;
    s.events.push({ kind: "lore", iid: f, amount: 3 });
    s = flush(settle(s));
    expect(s.cards[f].transformed).toBe(true);
    expect(s.cards[f].zone).toBe("battlefield");
  });

  it("Static Prison : exile un permanent adverse, donne deux énergies", () => {
    let s = ready();
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    const sp = take(s, 0, "Static Prison", "hand");
    addMana(s, { W: 1 });
    s = flush(cast(s, sp));
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: target(foe) } as Action);
    s = settle(s);
    expect(s.cards[foe].zone).toBe("exile");
    expect(s.players[0].energy).toBe(2);
    moveCard(s, sp, "graveyard");
    s = settle(s);
    expect(s.cards[foe].zone).toBe("battlefield");
  });

  it("Dawn of a New Age : arrive avec un marqueur par créature", () => {
    let s = ready();
    take(s, 0, "Mother of Runes", "battlefield");
    take(s, 0, "Benevolent Bodyguard", "battlefield");
    const d = take(s, 0, "Dawn of a New Age", "hand");
    addMana(s, { W: 2 });
    s = flush(cast(s, d));
    expect(s.cards[d].counters.hope).toBe(2);
  });
});

describe("Créatures", () => {
  it("Skyclave Apparition exile, puis son départ donne un Illusion X/X au propriétaire", () => {
    let s = ready();
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const k = take(s, 0, "Skyclave Apparition", "hand");
    addMana(s, { W: 2, C: 1 });
    s = untilChoice(cast(s, k));
    if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: [foe] });
    s = settle(s);
    expect(s.cards[foe].zone).toBe("exile");
    moveCard(s, k, "graveyard");
    s = settle(s);
    const ill = named(s, 1, "Illusion");
    expect(ill.length).toBe(1);
    expect(pt(s, ill[0].iid)).toEqual([1, 1]);
  });

  it("Excava : à l'attaque, ramène un permanent de valeur 3 ou moins avec finalité (Esprit 1/1 volant)", () => {
    let s = ready();
    const ex = take(s, 0, "Excava, the Risen Past", "battlefield");
    const grave = take(s, 0, "Mother of Runes", "graveyard");
    s = untilChoice(fight(s, [{ attacker: ex, defender: 1 }]));
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: target(grave) } as Action);
    s = settle(s);
    const back = s.cards[grave];
    expect(back.zone).toBe("battlefield");
    expect(back.counters.finality).toBe(1);
    expect(pt(s, grave)).toEqual([1, 1]);
    expect(hasKeyword(cards, s, back, "Flying")).toBe(true);
    expect(cardData(cards, back).typeLine).toContain("Spirit");
    moveCard(s, grave, "graveyard");
    expect(s.cards[grave].zone).toBe("exile");
  });

  it("Gau : à la fin du tour, blesse les adversaires si une carte a quitté mon cimetière", () => {
    let s = ready();
    take(s, 0, "Gau, Feral Youth", "battlefield");
    const g = take(s, 0, "Mother of Runes", "graveyard");
    const life = s.players[1].life;
    moveCard(s, g, "exile");
    while (s.step !== "end" && s.step !== "cleanup") {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [] });
      else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    s = flush(s);
    expect(s.players[1].life).toBeLessThan(life);
  });

  it("Hardened Academic : un seul marqueur pour plusieurs cartes quittant le cimetière à la fois", () => {
    let s = ready();
    const h = take(s, 0, "Hardened Academic", "battlefield");
    const a = take(s, 0, "Mother of Runes", "graveyard");
    const b = take(s, 0, "Benevolent Bodyguard", "graveyard");
    moveCard(s, a, "exile");
    moveCard(s, b, "exile");
    s = flush(s);
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: target(h) } as Action);
    s = settle(s);
    expect(s.cards[h].counters["+1/+1"] ?? 0).toBe(1);
  });

  it("Smuggler's Copter : équipage 1, 3/3 volant", () => {
    let s = ready();
    const c = take(s, 0, "Smuggler's Copter", "battlefield");
    const pilot = take(s, 0, "Mother of Runes", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: c, ability: ab(s, c, "Équipage"), costChoices: [pilot] }));
    expect(isCreature(cardData(cards, s.cards[c]))).toBe(true);
    expect(pt(s, c)).toEqual([3, 3]);
  });
});

describe("Fear of Missing Out (blocage IA, 0.2.54)", () => {
  it("défausse obligatoire puis pioche ; l'IA répond au choix", async () => {
    const { aiDecide } = await import("../src/engine/ai.ts");
    let s = ready();
    const f = take(s, 0, "Fear of Missing Out", "hand");
    take(s, 0, "Mother of Runes", "hand");
    take(s, 0, "Split Up", "hand");
    addMana(s, { R: 1, W: 1 });
    s = untilChoice(cast(s, f));
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.pending && "min" in s.pending && s.pending.min).toBe(1);
    // Rien d'exécutable dans l'état : l'application interdit `new Function` (CSP).
    expect(JSON.stringify(s.pending)).not.toContain("=>");
    const acts = aiDecide(cards, s, 0, { budgetMs: 50 });
    expect(acts.length).toBeGreaterThan(0);
    const before = s.players[0].hand.length;
    s = settle(act(s, acts[0]));
    expect(s.players[0].hand.length).toBe(before);
    expect(s.players[0].graveyard.length).toBe(1);
  });
});

describe("Pas de code évalué à l'exécution", () => {
  it("aucun new Function / eval dans le moteur (refusé par la CSP de l'application)", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(`${d}/${f}`).isDirectory() ? walk(`${d}/${f}`) : [`${d}/${f}`]));
    const bad = walk("src").filter((f) => /\.tsx?$/.test(f) && /new Function\(|\beval\(/.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });
});
