import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { moveCard } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, untilChoice, cards, expectDeckCovered, harness, named, onBf, settle } from "./setup/deck-harness.ts";
import { availableModal, modalCastKey, scriptFor } from "../src/engine/cardScripts.ts";

const { DECK, ready, take } = harness("kykar-winds-fury.txt", "Kykar, Wind's Fury", ["Island", "Mountain", "Plains"]);

const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const addMana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const life = (s: GameState, p: number) => s.players[p].life;

describe("deck Kykar : couverture", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Kykar, Wind's Fury");
    expect(PLANS["Kykar, Wind's Fury"]).toBeTruthy();
  });
});

describe("Kykar, Wind's Fury", () => {
  it("un sort non-créature crée un Esprit 1/1 blanc volant, qu'on sacrifie pour {R}", () => {
    let s = ready();
    const k = take(s, 0, "Kykar, Wind's Fury", "battlefield");
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    addMana(s, { R: 1 });
    s = cast(s, bolt, { targets: [{ kind: "player", player: 1 }] });
    s = settle(s);
    const spirits = named(s, 0, "Spirit");
    expect(spirits).toHaveLength(1);
    expect(cardData(cards, spirits[0]).keywords).toContain("Flying");
    expect(power(cards, s, spirits[0])).toBe(1);
    const i = ab(s, k, "Sacrifie un Esprit");
    expect(i).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: k, ability: i, x: 0, targets: [], costChoices: [spirits[0].iid] } as Action);
    s = settle(s);
    expect(named(s, 0, "Spirit")).toHaveLength(0);
    expect(s.players[0].manaPool.R).toBe(1);
  });
});

describe("Favorable Winds", () => {
  it("+1/+1 aux créatures volantes seulement", () => {
    const s = ready();
    take(s, 0, "Favorable Winds", "battlefield");
    const k = take(s, 0, "Kykar, Wind's Fury", "battlefield");
    const gs = take(s, 0, "Guttersnipe", "battlefield");
    expect(power(cards, s, s.cards[k])).toBe(4);
    expect(toughness(cards, s, s.cards[k])).toBe(4);
    expect(power(cards, s, s.cards[gs])).toBe(2);
  });
});

describe("Guttersnipe et Fiery Inscription", () => {
  it("2 blessures à chaque adversaire par éphémère ou rituel ; Fiery Inscription en plus", () => {
    let s = ready();
    take(s, 0, "Guttersnipe", "battlefield");
    take(s, 0, "Fiery Inscription", "battlefield");
    const bp = take(s, 0, "Brainstorm", "hand");
    addMana(s, { U: 1 });
    s = cast(s, bp);
    s = settle(s);
    expect(life(s, 1)).toBe(40 - 4);
    expect(life(s, 2)).toBe(40 - 4);
  });
  it("Fiery Inscription : l'Anneau te tente en arrivant", () => {
    let s = ready();
    const f = take(s, 0, "Fiery Inscription", "hand");
    addMana(s, { R: 1, U: 2 });
    s = cast(s, f);
    s = settle(s);
    expect(s.players[0].ringLevel).toBe(1);
  });
});

describe("Harmonic Prodigy", () => {
  it("la capacité déclenchée d'un Chaman (Guttersnipe) se déclenche une fois de plus", () => {
    let s = ready();
    take(s, 0, "Guttersnipe", "battlefield");
    take(s, 0, "Harmonic Prodigy", "battlefield");
    const bp = take(s, 0, "Brainstorm", "hand");
    addMana(s, { U: 1 });
    s = cast(s, bp);
    s = settle(s);
    expect(life(s, 1)).toBe(40 - 4);
  });
  it("Wizard's Staff donne aussi un déclenchement de plus à la créature équipée", () => {
    let s = ready();
    const g = take(s, 0, "Guttersnipe", "battlefield");
    const staff = take(s, 0, "Wizard's Staff", "battlefield");
    s.cards[staff].attachedTo = g;
    const bp = take(s, 0, "Brainstorm", "hand");
    addMana(s, { U: 1 });
    s = cast(s, bp);
    s = settle(s);
    expect(life(s, 1)).toBe(40 - 4);
  });
});

describe("Anointed Procession", () => {
  it("double les jetons (Kykar crée deux Esprits)", () => {
    let s = ready();
    take(s, 0, "Kykar, Wind's Fury", "battlefield");
    take(s, 0, "Anointed Procession", "battlefield");
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    addMana(s, { R: 1 });
    s = cast(s, bolt, { targets: [{ kind: "player", player: 1 }] });
    s = settle(s);
    expect(named(s, 0, "Spirit")).toHaveLength(2);
  });
});

describe("Birgi, God of Storytelling // Harnfel, Horn of Bounty", () => {
  it("chaque sort ajoute {R} qui reste jusqu'à la fin du tour", () => {
    let s = ready();
    take(s, 0, "Birgi, God of Storytelling // Harnfel, Horn of Bounty", "battlefield");
    const bp = take(s, 0, "Brainstorm", "hand");
    addMana(s, { U: 1 });
    s = cast(s, bp);
    s = settle(s);
    expect(s.players[0].manaPool.R).toBe(1);
    // Passer à une autre étape : le {R} est gardé.
    s = act(s, { type: "pass", player: 0 } as Action);
    while (s.pending && s.pending.kind !== "declareAttackers") s = act(s, { type: "choose", player: s.pending.player, mode: 0, yes: true } as Action);
    expect(s.players[0].manaPool.R).toBe(1);
    expect(s.players[0].keptRed?.turn).toBe(s.turn);
  });
  it("Harnfel se lance comme artefact légendaire ({4}{R}) et défausse pour exiler deux cartes jouables", () => {
    let s = ready();
    const b = take(s, 0, "Birgi, God of Storytelling // Harnfel, Horn of Bounty", "hand");
    take(s, 0, "Sol Ring", "hand");
    addMana(s, { R: 5 });
    s = cast(s, b, { mode: "back" });
    s = settle(s);
    const c = s.cards[b];
    expect(c.zone).toBe("battlefield");
    expect(cardData(cards, c).typeLine).toContain("Artifact");
    const i = ab(s, b, "Harnfel");
    expect(i).toBeGreaterThanOrEqual(0);
    const top = s.players[0].library.slice(0, 2);
    s = act(s, { type: "activate", player: 0, iid: b, ability: i, x: 0, targets: [], costChoices: [s.players[0].hand[0]] } as Action);
    s = settle(s);
    for (const t of top) {
      expect(s.cards[t].zone).toBe("exile");
      expect(s.cards[t].playable?.player).toBe(0);
    }
  });
});

describe("Sorcerer Class", () => {
  it("arrive : pioche deux, défausse deux ; niveau 2 : les créatures font {U} ou {R} pour les éphémères et rituels", () => {
    let s = ready();
    const c = take(s, 0, "Sorcerer Class", "hand");
    addMana(s, { U: 1, R: 1 });
    s = cast(s, c);
    s = settle(s);
    expect(s.cards[c].zone).toBe("battlefield");
    const gs = take(s, 0, "Guttersnipe", "battlefield");
    addMana(s, { U: 1, R: 1 });
    const i = ab(s, c, "Niveau 2");
    s = act(s, { type: "activate", player: 0, iid: c, ability: i, x: 0, targets: [] } as Action);
    s = settle(s);
    expect(s.cards[c].classLevel).toBe(2);
    const opts = (s.cards[gs] ? cardsMana(s, gs) : 0);
    expect(opts).toBeGreaterThan(0);
  });
});
import { altModes, manaOptions } from "../src/engine/game.ts";
const cardsMana = (s: GameState, iid: string) => manaOptions(cards, s, s.cards[iid]).filter((a) => a.only === "instantSorceryClass").length;

describe("Narset, Enlightened Exile", () => {
  it("donne la prouesse aux créatures", () => {
    let s = ready();
    take(s, 0, "Narset, Enlightened Exile", "battlefield");
    const gs = take(s, 0, "Harmonic Prodigy", "battlefield");
    const mw = take(s, 0, "Guttersnipe", "battlefield");
    expect(hasKeyword(cards, s, s.cards[mw], "Prowess")).toBe(true);
    const bp = take(s, 0, "Brainstorm", "hand");
    addMana(s, { U: 1 });
    s = cast(s, bp);
    s = settle(s);
    expect(power(cards, s, s.cards[mw])).toBe(3);
    void gs;
  });
  it("attaque : exile une carte non-créature de valeur de mana inférieure à sa force et en lance une copie", () => {
    let s = ready();
    const n = take(s, 0, "Narset, Enlightened Exile", "battlefield");
    const bolt = take(s, 0, "Lightning Bolt", "graveyard");
    let guard = 40;
    while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: n, defender: 1 }] } as never);
    s = untilChoice(s);
    for (let g = 0; g < 6 && s.pending; g++) {
      if (s.pending.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "card", iid: bolt }] } as Action);
      else if (s.pending.kind === "yesNo") s = answer(s, { yes: true });
      else if (s.pending.kind === "spellTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] } as Action);
      else break;
      s = untilChoice(s);
    }
    s = settle(s);
    expect(s.cards[bolt].zone).toBe("exile");
    expect(life(s, 1)).toBeLessThan(40);
  });
});

describe("Flashback", () => {
  it("l'éphémère du cimetière se lance ensuite depuis le cimetière pour son coût de mana", () => {
    let s = ready();
    const bolt = take(s, 0, "Lightning Bolt", "graveyard");
    const f = take(s, 0, "Flashback", "hand");
    addMana(s, { R: 2 });
    s = cast(s, f, { targets: [{ kind: "card", iid: bolt }] });
    s = settle(s);
    expect(s.players[0].flashbackGrant?.iids).toContain(bolt);
    s = cast(s, bolt, { targets: [{ kind: "player", player: 1 }], mode: "yardcast" });
    s = settle(s);
    expect(life(s, 1)).toBe(37);
    expect(s.cards[bolt].zone).toBe("exile");
  });
});

describe("Pioche et filtrage", () => {
  it("Frantic Search : pioche deux, défausse deux, dégage trois terrains", () => {
    let s = ready();
    const lands = [take(s, 0, "Island", "battlefield"), take(s, 0, "Island", "battlefield"), take(s, 0, "Island", "battlefield")];
    for (const l of lands) s.cards[l].tapped = true;
    const f = take(s, 0, "Frantic Search", "hand");
    addMana(s, { U: 3 });
    s = cast(s, f);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: s.pending!.kind === "choosePermanents" ? s.pending.options.slice(0, 2) : [] });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: s.pending!.kind === "choosePermanents" ? s.pending.options.slice(0, 3) : [] });
    s = settle(s);
    for (const l of lands) expect(s.cards[l].tapped).toBe(false);
  });
  it("Treasure Cruise : délire puis pioche trois cartes", () => {
    let s = ready();
    for (let k = 0; k < 7; k++) moveCard(s, s.players[0].library[0], "graveyard");
    const c = take(s, 0, "Treasure Cruise", "hand");
    const before = s.players[0].hand.length;
    addMana(s, { U: 1 });
    s = cast(s, c);
    s = untilChoice(s);
    s = answer(s, { iids: s.players[0].graveyard.slice(0, 7) });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before - 1 + 3);
  });
  it("Winged Words coûte {1} de moins avec une créature volante", () => {
    let s = ready();
    take(s, 0, "Kykar, Wind's Fury", "battlefield");
    const w = take(s, 0, "Winged Words", "hand");
    const before = s.players[0].hand.length;
    addMana(s, { U: 2 });
    s = cast(s, w);
    s = settle(s);
    expect(s.players[0].hand.length).toBe(before - 1 + 2);
  });
  it("Expressive Iteration : une carte en main, une exilée jouable, une au-dessous", () => {
    let s = ready();
    const top = s.players[0].library.slice(0, 3);
    const e = take(s, 0, "Expressive Iteration", "hand");
    const topNow = s.players[0].library.slice(0, 3);
    expect(topNow.length).toBe(3);
    addMana(s, { U: 1, R: 1 });
    s = cast(s, e);
    s = untilChoice(s);
    s = answer(s, { iids: [topNow[0]] });
    s = untilChoice(s);
    s = answer(s, { iids: [topNow[1]] });
    s = settle(s);
    expect(s.cards[topNow[0]].zone).toBe("hand");
    expect(s.cards[topNow[1]].zone).toBe("exile");
    expect(s.cards[topNow[1]].playable?.player).toBe(0);
    expect(s.players[0].library.at(-1)).toBe(topNow[2]);
    void top;
  });
});

describe("Shark Typhoon et Saheeli", () => {
  it("un sort non-créature crée un Requin X/X (X = sa valeur de mana)", () => {
    let s = ready();
    take(s, 0, "Shark Typhoon", "battlefield");
    const bolt = take(s, 0, "Fiery Inscription", "hand");
    addMana(s, { R: 3 });
    s = cast(s, bolt);
    s = settle(s);
    const sharks = named(s, 0, "Shark");
    expect(sharks).toHaveLength(1);
    expect(power(cards, s, sharks[0])).toBe(3);
  });
  it("cyclage : pioche une carte et crée un Requin X/X", () => {
    let s = ready();
    const st = take(s, 0, "Shark Typhoon", "hand");
    addMana(s, { U: 1, W: 1, R: 2 });
    const i = ab(s, st, "Cyclage");
    expect(i).toBeGreaterThanOrEqual(0);
    s = act(s, { type: "activate", player: 0, iid: st, ability: i, x: 2, targets: [] } as Action);
    s = settle(s);
    const sharks = named(s, 0, "Shark");
    expect(sharks).toHaveLength(1);
    expect(power(cards, s, sharks[0])).toBe(2);
  });
  it("Saheeli : un Servo par sort non-créature", () => {
    let s = ready();
    const sa = take(s, 0, "Saheeli, Sublime Artificer", "battlefield");
    s.cards[sa].counters.loyalty = 5;
    const bp = take(s, 0, "Brainstorm", "hand");
    addMana(s, { U: 1 });
    s = cast(s, bp);
    s = settle(s);
    expect(named(s, 0, "Servo")).toHaveLength(1);
  });
});

describe("Jeska's Will, Flame of Anor, Snap", () => {
  it("Jeska's Will : exile trois cartes jouables (mode 2)", () => {
    let s = ready();
    const j = take(s, 0, "Jeska's Will", "hand");
    addMana(s, { R: 3 });
    const top = s.players[0].library.slice(0, 3);
    s = cast(s, j, { mode: "modes1" });
    s = settle(s);
    for (const t of top) expect(s.cards[t].zone).toBe("exile");
  });
  it("Jeska's Will : les deux modes avec un commandant en jeu, cochables dans la liste", () => {
    let s = ready();
    const j = take(s, 0, "Jeska's Will", "hand");
    const printed = scriptFor(cards, cardData(cards, s.cards[j])).spell!.modal!;
    const menu = () => availableModal(printed, altModes(cards, s, 0, s.cards[j]).map((a) => a.key));
    expect(menu().max).toBe(1);
    expect(modalCastKey(menu(), [0, 1])).toBeNull();
    const cmd = take(s, 0, "Kykar, Wind's Fury", "battlefield");
    s.cards[cmd].isCommander = true;
    expect(menu().max).toBe(2);
    expect(modalCastKey(menu(), [0, 1])?.key).toBe("modes2");
    addMana(s, { R: 3 });
    const inHand = s.players[1].hand.length;
    const top = s.players[0].library.slice(0, 3);
    s = cast(s, j, { targets: [{ kind: "player", player: 1 }], mode: "modes2" });
    s = settle(s);
    expect(s.players[0].manaPool.R).toBe(inHand);
    for (const t of top) expect(s.cards[t].zone).toBe("exile");
  });
  it("Flame of Anor : 5 blessures à une créature", () => {
    let s = ready();
    const wurm = take(s, 1, "Goldspan Dragon", "battlefield");
    const f = take(s, 0, "Flame of Anor", "hand");
    addMana(s, { U: 1, R: 2 });
    s = cast(s, f, { targets: [{ kind: "card", iid: wurm }], mode: "modes2" });
    s = settle(s);
    expect(s.cards[wurm].zone).not.toBe("battlefield");
  });
  it("Snap : renvoie une créature et dégage deux terrains", () => {
    let s = ready();
    const lands = [take(s, 0, "Island", "battlefield"), take(s, 0, "Island", "battlefield")];
    for (const l of lands) s.cards[l].tapped = true;
    const wurm = take(s, 1, "Wurmcoil Engine", "battlefield");
    const sn = take(s, 0, "Snap", "hand");
    addMana(s, { U: 2 });
    s = cast(s, sn, { targets: [{ kind: "card", iid: wurm }] });
    s = untilChoice(s);
    s = answer(s, { iids: lands });
    s = settle(s);
    expect(s.cards[wurm].zone).toBe("hand");
    for (const l of lands) expect(s.cards[l].tapped).toBe(false);
  });
});

describe("Terrains", () => {
  it("Sea of Clouds arrive engagé à moins de deux adversaires, dégagé à trois joueurs", () => {
    let s = ready(2);
    const l = take(s, 0, "Sea of Clouds", "hand");
    s = act(s, { type: "playLand", player: 0, iid: l } as Action);
    s = settle(s);
    expect(s.cards[l].tapped).toBe(true);
    let t = ready(3);
    const l2 = take(t, 0, "Sea of Clouds", "hand");
    t = act(t, { type: "playLand", player: 0, iid: l2 } as Action);
    t = settle(t);
    expect(t.cards[l2].tapped).toBe(false);
  });
  it("Mystic Gate filtre {W/U} en deux manas", () => {
    let s = ready();
    const g = take(s, 0, "Mystic Gate", "battlefield");
    expect(ab(s, g, "{W/U}, {T} : ajouter {U}{U}")).toBeGreaterThanOrEqual(0);
    expect(onBf(s, 0).length).toBeGreaterThan(0);
  });
});

describe("Vivi Ornitier et Aziza", () => {
  it("Vivi : un sort non-créature donne un marqueur et 1 blessure ; {0} ajoute X mana", () => {
    let s = ready();
    const v = take(s, 0, "Vivi Ornitier", "battlefield");
    const bp = take(s, 0, "Brainstorm", "hand");
    addMana(s, { U: 1 });
    s = cast(s, bp);
    s = settle(s);
    expect(s.cards[v].counters["+1/+1"]).toBe(1);
    expect(life(s, 1)).toBe(39);
    const i = ab(s, v, "{0}");
    s = act(s, { type: "activate", player: 0, iid: v, ability: i, x: 0, targets: [] } as Action);
    s = untilChoice(s);
    s = answer(s, { mode: 1 }); // X = 1 (0 de force + un marqueur) : une {U}
    s = settle(s);
    expect(s.players[0].manaPool.U).toBe(1);
  });
  it("Aziza : engager trois créatures copie l'éphémère", () => {
    let s = ready();
    take(s, 0, "Aziza, Mage Tower Captain", "battlefield");
    const a = take(s, 0, "Guttersnipe", "battlefield");
    const b = take(s, 0, "Harmonic Prodigy", "battlefield");
    const bolt = take(s, 0, "Lightning Bolt", "hand");
    addMana(s, { R: 1 });
    s = cast(s, bolt, { targets: [{ kind: "player", player: 1 }] });
    s = untilChoice(s);
    for (let g = 0; g < 4 && s.pending; g++) {
      if (s.pending.kind === "choosePermanents") s = answer(s, { iids: s.pending.options.slice(0, 3) });
      else if (s.pending.kind === "chooseMode") s = answer(s, { mode: 0 });
      else if (s.pending.kind === "spellTargets" || s.pending.kind === "triggerTargets") break;
      else s = answer(s, { yes: true });
      s = untilChoice(s);
    }
    s = settle(s);
    expect(s.cards[a].tapped && s.cards[b].tapped).toBe(true);
    // Éclair (3) + copie (3) + 2 blessures de Guttersnipe : 40 - 8.
    expect(life(s, 1)).toBeLessThanOrEqual(34);
  });
});
