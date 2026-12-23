import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { expectDeckCovered, harness } from "./setup/deck-harness.ts";

const { DECK } = harness("tyranid-swarm.txt", "The Swarmlord", ["Forest", "Island", "Mountain"]);

describe("deck Tyranid Swarm", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "The Swarmlord");
    expect(PLANS["The Swarmlord"]).toBeTruthy();
  });
});
