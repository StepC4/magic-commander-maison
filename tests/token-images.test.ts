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

describe("images des permanents face cachée", () => {
  it("une créature manifestée montre l'image de sa vraie carte (pas un carré sans image)", async () => {
    const { cardImage } = await import("../src/renderer/game/cardImage.ts");
    const { default: db } = await import("../data/cards.json");
    const name = "Necrotic Hex";
    const inst = { iid: "x", name, zone: "battlefield", counters: {}, faceDown: {} } as never;
    expect(cardImage(db as never, inst, "small")).toMatch(/^https:\/\/cards\.scryfall\.io\//);
  });
});
