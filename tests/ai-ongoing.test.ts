// IA : valeur durable d'un permanent, lue dans son texte (sans réglage carte par carte).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { Card, CardDb } from "../src/shared/cards.ts";
import { ongoingValue } from "../src/engine/ai/ongoing.ts";

const cards = db as unknown as CardDb;
const v = (name: string) => ongoingValue(cards[name.toLowerCase()] as Card);

describe("valeur durable lue dans le texte", () => {
  it("compte le mana gagné chaque tour", () => {
    expect(v("Sol Ring")).toBeGreaterThan(v("Arcane Signet"));
    expect(v("Izzet Signet")).toBeCloseTo(v("Arcane Signet")); // {1}, {T} : deux mana, un de gagné
    expect(v("Basalt Monolith")).toBeGreaterThan(v("Sol Ring"));
    expect(v("Llanowar Elves")).toBeGreaterThan(0);
  });
  it("distingue la pioche pour soi de la pioche partagée", () => {
    expect(v("Rhystic Study")).toBeGreaterThan(v("Howling Mine"));
    expect(v("Phyrexian Arena")).toBeGreaterThan(v("Rites of Flourishing"));
  });
  it("compte jetons, drain et réductions de coût", () => {
    expect(v("Blood Artist")).toBeGreaterThan(0);
    expect(v("Impact Tremors")).toBeGreaterThan(0);
    expect(v("Etherium Sculptor")).toBeGreaterThan(0);
    expect(v("Krenko, Tin Street Kingpin")).toBeGreaterThan(0);
  });
  it("ne donne rien aux terrains ni aux cartes sans moteur", () => {
    expect(v("Forest")).toBe(0);
    expect(v("Memnite")).toBe(0);
  });
});

describe("déclenchements conditionnels", () => {
  it("un équipement ne vaut que par la créature qui le porte", () => {
    expect(v("Sword of Fire and Ice")).toBe(0);
  });
});
