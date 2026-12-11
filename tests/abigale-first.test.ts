// Plantage 0.2.55 (« Cannot read properties of null (reading 'battlefield forge') ») : la toute première résolution
// d'Abigale dans une partie lisait une base de cartes gardée en mémoire, vide tant qu'aucun choix Abigale n'avait été fait.
// Fichier séparé : l'état du module doit être neuf.
import { describe, expect, it } from "vitest";
import { act, harness, settle, untilChoice } from "./setup/deck-harness.ts";
import type { Action } from "../src/engine/types.ts";

const { ready, take } = harness("killian-decisive-mentor.txt", "Killian, Decisive Mentor", ["Plains", "Swamp", "Plains"]);

describe("Abigale, Eloquent First-Year : première résolution de la partie", () => {
  it("propose les autres créatures sans planter", () => {
    let s = ready();
    take(s, 1, "Mountain", "battlefield");
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const ab = take(s, 0, "Abigale, Eloquent First-Year", "hand");
    s.players[0].manaPool.W += 1;
    s.players[0].manaPool.B += 1;
    s.players[0].manaPool.G += 1;
    s = untilChoice(act(s, { type: "cast", player: 0, iid: ab, targets: [] } as Action));
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(s.pending && "options" in s.pending ? s.pending.options : []).toContain(foe);
    s = settle(s);
    expect(s.battlefield).toContain(ab);
  });
});
