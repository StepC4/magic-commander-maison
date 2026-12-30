import { describe, expect, it } from "vitest";
import { act, harness, named, onBf, settle } from "./setup/deck-harness.ts";
import { missingCards } from "./setup/deck-harness.ts";
import type { GameState } from "../src/engine/types.ts";

const { ready, take } = harness("wonderland.txt", "Plargg and Nassari", ["Mountain"]);
const rich = (s: GameState) => {
  Object.assign(s.players[0].manaPool, { R: 12, C: 12 });
  return s;
};
const life = (s: GameState) => s.players.map((p) => p.life);
const total = (s: GameState) => s.players[1].life + s.players[2].life;

/** Lance une carte depuis l'exil (jouable ce tour-ci). */
const castExile = (s: GameState, name: string) => {
  const iid = take(s, 0, name, "exile");
  s.cards[iid].playable = { player: 0, until: s.turn };
  return { iid, s: settle(act(rich(s), { type: "cast", player: 0, iid, targets: [] })) };
};
const castHand = (s: GameState, name: string) => {
  const iid = take(s, 0, name, "hand");
  return { iid, s: settle(act(rich(s), { type: "cast", player: 0, iid, targets: [] })) };
};

describe("deck Wonderland, groupe C", () => {
  it("les six cartes sont gérées", () => {
    expect(missingCards(["Wild-Magic Sorcerer", "Nalfeshnee", "Keeper of Secrets", "Passionate Archaeologist", "Iraxxa, Empress of Mars", "Spider-Verse"])).toEqual([]);
  });

  it("Keeper of Secrets : un sort lancé depuis l'exil blesse un adversaire de sa valeur de mana, pas un sort de la main", () => {
    let s = ready();
    take(s, 0, "Keeper of Secrets", "battlefield");
    const before = total(s);
    s = castHand(s, "Fire Diamond").s;
    expect(total(s)).toBe(before);
    s = castExile(s, "Thought Vessel").s;
    expect(total(s)).toBe(before - 2);
  });

  it("Passionate Archaeologist : le commandant que l'on possède blesse un adversaire", () => {
    let s = ready();
    take(s, 0, "Plargg and Nassari", "battlefield");
    take(s, 0, "Passionate Archaeologist", "battlefield");
    const before = total(s);
    s = castExile(s, "Fire Diamond").s;
    expect(total(s)).toBe(before - 2);
  });

  it("Iraxxa : un sort hors de la main crée un Guerrier 2/2 rouge ; cri de guerre", () => {
    let s = ready();
    take(s, 0, "Iraxxa, Empress of Mars", "battlefield");
    s = castHand(s, "Fire Diamond").s;
    expect(named(s, 0, "Alien Warrior")).toHaveLength(0);
    s = castExile(s, "Thought Vessel").s;
    expect(named(s, 0, "Alien Warrior")).toHaveLength(1);
  });

  it("Nalfeshnee : copie d'un sort de permanent lancé depuis l'exil, hâtive et sacrifiée en fin de tour", () => {
    let s = ready();
    take(s, 0, "Nalfeshnee", "battlefield");
    s = castExile(s, "Iron Myr").s;
    const myr = onBf(s, 0).filter((c) => c.name === "Iron Myr");
    expect(myr).toHaveLength(2);
    const tok = myr.find((c) => c.token)!;
    expect(tok.grants).toContain("Haste");
    expect(tok.sacrificeAtEnd).toBe(true);
    expect(myr.filter((c) => !c.token)[0].sacrificeAtEnd).toBeFalsy();
  });

  it("Nalfeshnee : rien depuis la main", () => {
    let s = ready();
    take(s, 0, "Nalfeshnee", "battlefield");
    s = castHand(s, "Iron Myr").s;
    expect(onBf(s, 0).filter((c) => c.name === "Iron Myr")).toHaveLength(1);
  });

  it("Wild-Magic Sorcerer : cascade seulement pour le premier sort lancé depuis l'exil", () => {
    let s = ready();
    take(s, 0, "Wild-Magic Sorcerer", "battlefield");
    // Une carte à valeur de mana 1 sur le dessus de la bibliothèque : la cascade du sort de valeur 3 la trouve.
    const top = take(s, 0, "Sol Ring", "library");
    s = castExile(s, "Fire Diamond").s;
    s = castExile(s, "Thought Vessel").s;
    expect(s.cards[top].zone).toBe("battlefield");
    expect(onBf(s, 0).filter((c) => c.name === "Sol Ring")).toHaveLength(1);
    const top2 = take(s, 0, "Arcane Signet", "library");
    s = castExile(s, "Cursed Mirror").s;
    expect(s.cards[top2].zone).toBe("library");
  });

  it("Spider-Verse : copie (au choix) une fois par tour un sort lancé hors de la main", () => {
    let s = ready();
    take(s, 0, "Spider-Verse", "battlefield");
    s = castExile(s, "Iron Myr").s;
    expect(onBf(s, 0).filter((c) => c.name === "Iron Myr")).toHaveLength(2);
    s = castExile(s, "Fire Diamond").s;
    expect(onBf(s, 0).filter((c) => c.name === "Fire Diamond")).toHaveLength(1);
    s = castHand(s, "Thought Vessel").s;
    expect(onBf(s, 0).filter((c) => c.name === "Thought Vessel")).toHaveLength(1);
  });
});
