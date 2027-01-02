import { describe, expect, it } from "vitest";
import { canBlock, cardData, hasKeyword, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { dealDamage, destroy } from "../src/engine/ops.ts";
import { act, ab, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Light-Paws, Emperor's Voice";
const { DECK, ready, take } = harness("light-paws.txt", COMMANDER, ["Plains"]);

const cast = (s: ReturnType<typeof ready>, iid: string, target?: string) => {
  s.players[0].manaPool = { W: 10, U: 0, B: 0, R: 0, G: 0, C: 10 };
  return act(s, { type: "cast", player: 0, iid, x: 0, targets: target ? [{ kind: "card", iid: target }] : [] });
};

describe("deck Light-Paws", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Light-Paws cherche une Aura quand une Aura est lancée", () => {
    let s = ready();
    const lp = take(s, 0, COMMANDER, "battlefield");
    const aura = take(s, 0, "Ethereal Armor", "hand");
    s = untilChoice(cast(s, aura, lp));
    let guard = 10;
    while (s.pending?.kind !== "search" && guard-- > 0) s = untilChoice(s.pending ? answer(s, { yes: true }) : s);
    const p = s.pending as Extract<typeof s.pending, { kind: "search" }>;
    const rancor = p!.options.find((i) => s.cards[i].name === "Hyena Umbra")!;
    s = answer(s, { iids: [rancor] });
    expect(s.cards[rancor].attachedTo).toBe(lp);
    expect(power(cards, s, s.cards[lp])).toBeGreaterThanOrEqual(2 + 2 + 1);
  });

  it("armure de fétiche et Unquestioned Authority", () => {
    let s = ready();
    const lp = take(s, 0, COMMANDER, "battlefield");
    const umbra = take(s, 0, "Hyena Umbra", "battlefield");
    s.cards[umbra].attachedTo = lp;
    expect(destroy(s, cards, lp)).toBe(false);
    expect(s.cards[umbra].zone).toBe("graveyard");
    const auth = take(s, 0, "Unquestioned Authority", "battlefield");
    s.cards[auth].attachedTo = lp;
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    expect(canBlock(cards, s, s.cards[foe], s.cards[lp])).toBe(false);
    dealDamage(s, cards, s.cards[foe], { kind: "card", iid: lp }, 3);
    expect(s.cards[lp].damage).toBe(0);
  });

  it("Pariah redirige les blessures ; Daybreak Coronet tombe sans autre Aura", () => {
    let s = ready();
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const pariah = take(s, 0, "Pariah", "battlefield");
    s.cards[pariah].attachedTo = foe;
    const life = s.players[0].life;
    dealDamage(s, cards, s.cards[foe], { kind: "player", player: 0 }, 2);
    expect(s.players[0].life).toBe(life);
    expect(s.cards[foe].damage).toBe(2);
    const lp = take(s, 0, COMMANDER, "battlefield");
    const coronet = take(s, 0, "Daybreak Coronet", "battlefield");
    s.cards[coronet].attachedTo = lp;
    s = settle(s);
    expect(s.cards[coronet].zone).toBe("graveyard");
  });

  it("Swift Reconfiguration : la créature devient un Véhicule pilotable", () => {
    let s = ready();
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const swift = take(s, 0, "Swift Reconfiguration", "hand");
    s = settle(cast(s, swift, foe));
    expect(isCreature(cardData(cards, s.cards[foe]))).toBe(false);
  });

  it("Lost Jitte, Entangler, Avatar's Wrath", () => {
    let s = ready();
    const lp = take(s, 0, COMMANDER, "battlefield");
    const jitte = take(s, 0, "Lost Jitte", "battlefield");
    s.cards[jitte].attachedTo = lp;
    s.cards[jitte].counters.charge = 1;
    s = settle(act(s, { type: "activate", player: 0, iid: jitte, ability: ab(s, jitte, "Retirer une charge : marqueur"), targets: [] } as never));
    expect(toughness(cards, s, s.cards[lp])).toBe(3);
    const ent = take(s, 0, "Entangler", "battlefield");
    s.cards[ent].attachedTo = lp;
    expect(hasKeyword(cards, s, s.cards[lp], "BlockAny")).toBe(true);
    const foe = take(s, 1, "Goldspan Dragon", "battlefield");
    const wrath = take(s, 0, "Avatar's Wrath", "hand");
    s = untilChoice(cast(s, wrath));
    s = settle(answer(s, { iids: [lp] }));
    expect(s.cards[foe].zone).toBe("exile");
    expect(s.cards[foe].playable?.cost).toBe("{2}");
    expect(named(s, 0, COMMANDER)).toHaveLength(1);
  });
});
