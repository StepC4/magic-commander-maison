// Capacités déclenchées à modes : le mode (et ses cibles) se choisit en mettant la capacité sur la pile (règle 603.3c),
// pas à sa résolution. Situations posées, sans partie complète.
import { describe, expect, it } from "vitest";
import { flushTriggers, keywordTrigger, processEvents } from "../src/engine/events.ts";
import { quickChoice } from "../src/engine/ai/quick.ts";
import { destroy, moveCard } from "../src/engine/ops.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { act, answer, cards, cardsHarness, settle, untilChoice } from "./setup/deck-harness.ts";

const { ready, take } = cardsHarness(
  ["Monument to Endurance", "Breeches, Eager Pillager", "Shadrix Silverquill", "Kairi, the Swirling Sky", "Hullbreaker Horror", "Caesar, Legion's Emperor", "Sol Ring", "Arcane Signet", "Llanowar Elves", "Wurmcoil Engine", "Lightning Bolt", "Tishana's Tidebinder", "Ertai Resurrected"],
  "Yidris, Maelstrom Wielder",
);

const fire = (s: GameState, event: Record<string, unknown>) => {
  s.events.push(event as never);
  processEvents(cards, s);
  flushTriggers(cards, s);
  return s;
};
const modes = (s: GameState) => (s.pending?.kind === "chooseMode" ? s.pending.modes : []);
const card = (iid: string) => ({ kind: "card" as const, iid });

describe("déclenchements à modes : choix à la mise sur la pile", () => {
  it("Monument to Endurance : deux défausses en même temps, le second déclenchement ne peut plus prendre le mode du premier", () => {
    const s = ready();
    take(s, 0, "Monument to Endurance", "battlefield");
    const a = take(s, 0, "Island", "hand");
    const b = take(s, 0, "Swamp", "hand");
    moveCard(s, a, "graveyard");
    moveCard(s, b, "graveyard");
    let t = fire(s, {});
    // Premier déclenchement : les trois modes, rien n'est encore résolu.
    expect(modes(t)).toEqual(["Piocher une carte", "Créer un Trésor", "Chaque adversaire perd 3 PV"]);
    t = answer(t, { mode: 1 });
    // Le premier est sur la pile avec son mode ; le second ne propose plus « Trésor ».
    expect(t.stack.at(-1)?.label).toContain("Créer un Trésor");
    expect(modes(t)).toEqual(["Piocher une carte", "Chaque adversaire perd 3 PV"]);
    t = answer(t, { mode: 1 });
    expect(t.stack).toHaveLength(2);
    const life = t.players[1].life;
    t = settle(t);
    expect(t.players[1].life).toBe(life - 3);
    expect(t.battlefield.filter((i) => t.cards[i].name === "Treasure")).toHaveLength(1);
    // Troisième défausse : seul « Piocher » reste, choisi d'office.
    const c = take(t, 0, "Mountain", "hand");
    moveCard(t, c, "graveyard");
    t = fire(t, {});
    expect(t.pending).toBeNull();
    expect(t.stack.at(-1)?.label).toContain("Piocher une carte");
  });

  it("Breeches : la cible du mode « ne peut pas bloquer » se choisit sur la pile, et ce mode n'est plus proposé ensuite", () => {
    const s = ready();
    const br = take(s, 0, "Breeches, Eager Pillager", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    let t = fire(s, { kind: "attacks", iid: br });
    expect(modes(t)).toHaveLength(3);
    t = answer(t, { mode: 1 });
    expect(t.pending?.kind).toBe("triggerTargets");
    t = act(t, { type: "choose", player: 0, targets: [card(elf)] } as Action);
    expect(t.stack.at(-1)?.targets).toEqual([card(elf)]);
    t = settle(t);
    expect(t.cards[elf].grants).toContain("CantBlock");
    t = fire(t, { kind: "attacks", iid: br });
    expect(modes(t).some((m) => m.includes("ne peut pas bloquer"))).toBe(false);
  });

  it("Hullbreaker Horror : « jusqu'à un mode », aucun mode possible", () => {
    const s = ready();
    take(s, 0, "Hullbreaker Horror", "battlefield");
    take(s, 1, "Wurmcoil Engine", "battlefield");
    const t = fire(s, { kind: "cast", player: 0 });
    // Pas de sort adverse sur la pile : seul le renvoi d'un permanent, ou rien.
    expect(modes(t)).toEqual(["Renvoyer un permanent non-terrain ciblé dans la main de son propriétaire", "Aucun mode"]);
    const u = answer(t, { mode: 1 });
    expect(u.pending).toBeNull();
    expect(u.stack.at(-1)?.label).toContain("aucun mode");
  });

  it("Shadrix Silverquill : deux modes ou aucun, chacun ciblant un joueur différent", () => {
    const s = ready();
    take(s, 0, "Shadrix Silverquill", "battlefield");
    let t = fire(s, { kind: "beginCombat", player: 0 });
    expect(modes(t)).toHaveLength(4); // trois paires de modes, ou aucun
    expect(modes(t).at(-1)).toBe("Aucun mode");
    t = answer(t, { mode: 0 }); // Encrier + pioche
    expect(t.pending?.kind).toBe("triggerTargets");
    expect(() => act(t, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }, { kind: "player", player: 1 }] } as Action)).toThrow("joueur différent");
    t = act(t, { type: "choose", player: 0, targets: [{ kind: "player", player: 0 }, { kind: "player", player: 1 }] } as Action);
    const hand = t.players[1].hand.length;
    t = settle(t);
    expect(t.battlefield.some((i) => t.cards[i].name === "Inkling" && t.cards[i].controller === 0)).toBe(true);
    expect(t.players[1].hand.length).toBe(hand + 1);
  });

  it("Kairi : les permanents à renvoyer sont ciblés sur la pile (valeur de mana totale 6 au plus)", () => {
    const s = ready();
    const kairi = take(s, 0, "Kairi, the Swirling Sky", "battlefield");
    const wurm = take(s, 1, "Wurmcoil Engine", "battlefield");
    const ring = take(s, 1, "Sol Ring", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    destroy(s, cards, kairi);
    let t = fire(s, {});
    expect(modes(t)).toHaveLength(2);
    t = answer(t, { mode: 0 });
    expect(t.pending?.kind).toBe("choosePermanents");
    // Wurmcoil (6) + Sol Ring (1) = 7 : refusé.
    expect(() => answer(t, { iids: [wurm, ring] })).toThrow("6 au plus");
    t = answer(t, { iids: [ring, elf] });
    expect(t.stack.at(-1)?.targets).toEqual([card(ring), card(elf)]);
    t = settle(t);
    expect(t.cards[ring].zone).toBe("hand");
    expect(t.cards[elf].zone).toBe("hand");
    expect(t.cards[wurm].zone).toBe("battlefield");
  });

  it("Caesar : la capacité réflexe « choisis deux » se met sur la pile avec ses modes et sa cible", () => {
    const s = ready();
    const caesar = take(s, 0, "Caesar, Legion's Emperor", "battlefield");
    const elf = take(s, 0, "Llanowar Elves", "battlefield");
    let t = fire(s, { kind: "attackersDeclared", player: 0, iids: [caesar] });
    t = untilChoice(t);
    expect(t.pending?.kind).toBe("choosePermanents");
    t = answer(t, { iids: [elf] });
    processEvents(cards, t);
    flushTriggers(cards, t);
    expect(t.cards[elf].zone).toBe("graveyard");
    expect(modes(t)).toHaveLength(3);
    const k = modes(t).findIndex((m) => m.startsWith("Piocher") && m.includes("Blessures"));
    t = answer(t, { mode: k });
    expect(t.pending?.kind).toBe("triggerTargets");
    t = act(t, { type: "choose", player: 0, targets: [{ kind: "player", player: 2 }] } as Action);
    expect(t.stack.at(-1)?.label).toContain("Piocher une carte et perdre 1 PV + Blessures");
  });

  it("Tishana's Tidebinder : la capacité à contrecarrer se cible sur la pile (ou aucune), sa source perd ses capacités", () => {
    const s = ready();
    const dragon = take(s, 1, "Wurmcoil Engine", "battlefield");
    const foeItem = keywordTrigger(s, "alRebound", 1, "Wurmcoil Engine : capacité adverse", { kind: "upkeep", player: 1 } as never, dragon);
    s.stack.push(foeItem);
    const tb = take(s, 0, "Tishana's Tidebinder", "battlefield");
    let t = fire(s, { kind: "etb", iid: tb });
    expect(t.pending?.kind).toBe("triggerTargets");
    // L'ordinateur vise la capacité adverse.
    expect(quickChoice(cards, t, t.pending!)[0]).toMatchObject({ targets: [{ kind: "ability", id: foeItem.id }] });
    // « Aucune cible » est permis.
    const none = act(t, { type: "choose", player: 0, targets: [] } as Action);
    expect(none.stack.at(-1)?.label).toContain("aucune cible");
    t = act(t, { type: "choose", player: 0, targets: [{ kind: "ability", id: foeItem.id }] } as Action);
    t = act(t, { type: "pass", player: t.priority } as Action);
    let guard = 10;
    while (t.stack.some((x) => x.source === tb) && guard-- > 0) t = act(t, { type: "pass", player: t.priority } as Action);
    expect(t.stack.some((x) => x.id === foeItem.id)).toBe(false);
    expect(t.cards[dragon].suppressed).toBe(true);
  });

  it("Tishana's Tidebinder : seule sa propre capacité sur la pile, l'ordinateur ne cible rien", () => {
    const s = ready();
    const mine = keywordTrigger(s, "alRebound", 0, "ma capacité", { kind: "upkeep", player: 0 } as never);
    s.stack.push(mine);
    const tb = take(s, 0, "Tishana's Tidebinder", "battlefield");
    const t = fire(s, { kind: "etb", iid: tb });
    expect(quickChoice(cards, t, t.pending!)[0]).toMatchObject({ targets: [] });
  });
});
