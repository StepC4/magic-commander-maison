import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { modalCastKey, scriptFor } from "../src/engine/cardScripts.ts";
import { cardData } from "../src/engine/characteristics.ts";
import "../src/engine/cards/index.ts";

const cards = db as unknown as CardDb;
const modalOf = (name: string) => {
  const card = cards[name] ?? Object.values(cards).find((c) => c.name === name);
  return scriptFor(cards, card!).spell?.modal;
};

describe("sorts à modes : sélection dans une liste", () => {
  it("Return of the Wildspeaker : un seul mode, chaque mode a son lancement", () => {
    const m = modalOf("Return of the Wildspeaker")!;
    expect(m.min).toBe(1);
    expect(m.max).toBe(1);
    expect(modalCastKey(m, [0])).toEqual({ key: undefined });
    expect(modalCastKey(m, [1])?.key).toBe("modes1");
    expect(modalCastKey(m, [0, 1])).toBeNull();
  });
  it("Kozilek's Command : deux modes parmi quatre, dans n'importe quel ordre", () => {
    const m = modalOf("Kozilek's Command")!;
    expect(m.min).toBe(2);
    expect(m.max).toBe(2);
    expect(modalCastKey(m, [3, 1])).toEqual(modalCastKey(m, [1, 3]));
    expect(modalCastKey(m, [1, 3])?.key).toBeTruthy();
    expect(modalCastKey(m, [1, 1])).toBeNull();
  });
  it("toute combinaison permise est cochable dans la liste", () => {
    for (const card of Object.values(cards)) {
      const m = scriptFor(cards, card).spell?.modal;
      for (const { combo } of m?.entries ?? []) {
        expect(combo.length, card.name).toBeGreaterThanOrEqual(m!.min);
        expect(combo.length, card.name).toBeLessThanOrEqual(m!.max);
        if (new Set(combo).size < combo.length) expect(m!.repeat, card.name).toBe(true);
      }
    }
  });
});
