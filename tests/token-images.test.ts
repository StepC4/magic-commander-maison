import { describe, expect, it } from "vitest";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { knownTokens, tokenKey } from "../src/engine/ops.ts";
import { TOKEN_IMAGES } from "../src/shared/tokenImages.ts";

// Jetons sans image sur Scryfall : mettre l'image dans src/renderer/public/tokens/ et la référencer (./tokens/x.jpg) dans tokenImages.ts.
const NO_IMAGE_ON_SCRYFALL = new Set<string>();

describe("images des jetons", () => {
  it("chaque jeton que l'application peut créer a une image (sinon : npm run fetch-token-images)", () => {
    const missing = knownTokens()
      .filter(({ key, def }) => tokenKey(def) === key && !TOKEN_IMAGES[key] && !NO_IMAGE_ON_SCRYFALL.has(key))
      .map(({ label }) => label);
    expect(missing).toEqual([]);
  });
});

describe("créatures face cachée : information cachée", () => {
  const inst = { iid: "x", name: "Necrotic Hex", zone: "battlefield", counters: {}, faceDown: {}, controller: 1 } as never;
  it("le contrôleur voit la vraie carte", async () => {
    const { cardImage, shownName } = await import("../src/renderer/game/cardImage.ts");
    const { default: db } = await import("../data/cards.json");
    expect(cardImage(db as never, inst, "small", 1)).toMatch(/^https:\/\/cards\.scryfall\.io\//);
    expect(shownName(inst, 1)).toBe("Necrotic Hex");
  });
  it("les adversaires et un point de vue inconnu ne voient ni image ni nom", async () => {
    const { cardImage, shownName } = await import("../src/renderer/game/cardImage.ts");
    const { default: db } = await import("../data/cards.json");
    for (const v of [0, 2, undefined]) {
      expect(cardImage(db as never, inst, "small", v)).toBeUndefined();
      expect(cardImage(db as never, inst, "large", v)).toBeUndefined();
      expect(shownName(inst, v)).not.toContain("Necrotic");
    }
  });
});
