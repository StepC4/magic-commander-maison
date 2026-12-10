// IA : règles générales lues dans le texte des cartes (au lieu de listes de noms).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { Card, CardDb } from "../src/shared/cards.ts";
import { returnsArtifacts } from "../src/engine/ai/quick.ts";
import { counterValue } from "../src/engine/aiVorel.ts";
import type { CardInstance, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const card = (name: string) => cards[name.toLowerCase()] as Card;
const inst = (name: string, counters: Record<string, number>) =>
  ({ iid: "x", name, zone: "battlefield", controller: 0, owner: 0, counters }) as unknown as CardInstance;
const state = { players: [{ hand: [] }], cards: {} } as unknown as GameState;

describe("règles générales", () => {
  it("reconnaît les cartes qui ramènent des artefacts du cimetière", () => {
    for (const n of ["Daretti, Scrap Savant", "Goblin Welder", "Trash for Treasure", "Scrap Mastery"]) expect(returnsArtifacts(card(n))).toBe(true);
    expect(returnsArtifacts(card("Goblin Engineer"))).toBe(false); // petits artefacts seulement
    expect(returnsArtifacts(card("Feldon of the Third Path"))).toBe(false); // copie une créature
  });
  it("un marqueur vaut quelque chose seulement si la carte en parle", () => {
    expect(counterValue(cards, state, inst("Jhoira, Ageless Innovator", { ingenuity: 4 }))).toBeGreaterThan(1);
    expect(counterValue(cards, state, inst("Sol Ring", { charge: 4 }))).toBe(0);
  });
});
