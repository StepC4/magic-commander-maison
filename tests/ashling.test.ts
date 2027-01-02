import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { cardData, hasKeyword, isCreature, power } from "../src/engine/characteristics.ts";
import { altModes } from "../src/engine/game.ts";
import { dealDamage, destroy } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, harness, missingCards, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("ashling-the-limitless.txt", "Ashling, the Limitless", ["Island", "Mountain", "Forest"]);
const mana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);

describe("deck Ashling", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    const all = [...DECK.main, ...DECK.commanders];
    expect(all.reduce((n, c) => n + c.count, 0)).toBe(100);
    // Eclipsed Realms et Elemental Bond : programmées avec le deck Doran.
    expect(missingCards(all.map((c) => c.name)).filter((n) => !["Eclipsed Realms", "Elemental Bond"].includes(n))).toEqual([]);
    expect(PLANS["Ashling, the Limitless"]).toBeTruthy();
  });
  it("évocation {4} donnée par Ashling : sacrifié en arrivant, copie avec la célérité", () => {
    let s = ready();
    take(s, 0, "Ashling, the Limitless", "battlefield");
    const om = take(s, 0, "Shinestriker", "hand");
    expect(altModes(cards, s, 0, s.cards[om]).some((a) => a.key === "ashlingEvoke")).toBe(true);
    mana(s, { C: 4 });
    s = settle(cast(s, om, { mode: "ashlingEvoke" }));
    expect(s.cards[om].zone).toBe("graveyard");
    const copy = named(s, 0, "Shinestriker").find((c) => c.isToken)!;
    expect(hasKeyword(cards, s, copy, "Haste")).toBe(true);
  });
  it("Champion of the Path exile un Élémental et le rend quand il part", () => {
    let s = ready();
    const m = take(s, 0, "Mulldrifter", "hand");
    const champ = take(s, 0, "Champion of the Path", "hand");
    mana(s, { R: 4 });
    s = settle(cast(s, champ, { costChoices: [m] }));
    expect(s.cards[m].zone).toBe("exile");
    destroy(s, cards, champ);
    s = settle(s);
    expect(s.cards[m].zone).toBe("hand");
  });
  it("Smokebraider : mana réservé aux Élémentaux", () => {
    let s = ready();
    const sb = take(s, 0, "Smokebraider", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: sb, color: "U" } as Action);
    expect(s.players[0].restricted).toEqual([{ color: "U", n: 2, only: "elemental" }]);
  });
  it("Twinflame Travelers double le déclenchement d'un autre Élémental", () => {
    let s = ready();
    take(s, 0, "Twinflame Travelers", "battlefield");
    const hand = s.players[0].hand.length;
    const sh = take(s, 0, "Shroudstomper", "hand");
    mana(s, { W: 2, B: 2, C: 3 });
    const life = s.players[1].life;
    s = settle(cast(s, sh));
    expect(life - s.players[1].life).toBe(4);
    expect(s.players[0].hand.length).toBe(hand + 2);
  });
  it("Jubilation en rappel : un jeton par adversaire, sacrifié à la fin du tour", () => {
    let s = ready();
    const j = take(s, 0, "Jubilation", "graveyard");
    mana(s, { G: 9 });
    s = settle(act(s, { type: "activate", player: 0, iid: j, ability: ab(s, j, "Rappel"), targets: [] } as Action));
    const toks = named(s, 0, "Jubilation");
    expect(toks.length).toBe(2);
    expect(toks.every((t) => t.sacrificeAtEnd && t.mustAttack !== undefined)).toBe(true);
  });
  it("Titan of Industry : deux modes, le bouclier protège", () => {
    let s = ready();
    const titan = take(s, 0, "Titan of Industry", "hand");
    mana(s, { G: 7 });
    s = untilChoice(cast(s, titan));
    // Les deux modes se choisissent ensemble en mettant la capacité sur la pile (combinaisons dans l'ordre imprimé).
    expect(s.pending?.kind).toBe("chooseMode");
    const modes = (s.pending as { modes: string[] }).modes;
    expect(modes).toHaveLength(3); // aucun artefact ni enchantement : le mode « détruire » ne peut pas être choisi
    s = untilChoice(answer(s, { mode: modes.findIndex((m) => m.startsWith("Un jeton Guerrier") && m.includes("bouclier")) }));
    s = untilChoice(answer(s, { iids: [titan] }));
    s = settle(s);
    expect(named(s, 0, "Rhino Warrior").length).toBe(1);
    expect(s.cards[titan].counters.shield).toBe(1);
    dealDamage(s, cards, null, { kind: "card", iid: titan }, 9);
    expect(s.cards[titan].damage).toBe(0);
    expect(s.cards[titan].counters.shield).toBe(0);
  });
  it("Liege of the Tangle éveille les terrains en 8/8 ; Vernal Sovereign crée un Élémental à la taille de l'armée", () => {
    let s = ready();
    const land = take(s, 0, "Forest", "battlefield");
    s.cards[land].counters.awakening = 1;
    expect(isCreature(cardData(cards, s.cards[land]))).toBe(true);
    expect(power(cards, s, s.cards[land])).toBe(8);
    const v = take(s, 0, "Vernal Sovereign", "hand");
    mana(s, { G: 5, W: 1 });
    s = settle(cast(s, v));
    const tok = onBf(s, 0).find((c) => c.isToken)!;
    expect(power(cards, s, tok)).toBe(3);
  });
  it("Not Dead After All : la créature revient avec un Rôle Méchant", () => {
    let s = ready();
    const m = take(s, 0, "Mulldrifter", "battlefield");
    const spell = take(s, 0, "Not Dead After All", "hand");
    mana(s, { B: 1 });
    s = settle(act(s, { type: "cast", player: 0, iid: spell, targets: [{ kind: "card", iid: m }] } as Action));
    destroy(s, cards, m);
    s = settle(s);
    expect(s.cards[m].zone).toBe("battlefield");
    expect(named(s, 0, "Wicked Role").length).toBe(1);
  });
});
