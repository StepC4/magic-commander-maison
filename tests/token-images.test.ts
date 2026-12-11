import { describe, expect, it } from "vitest";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { knownTokens, tokenKey } from "../src/engine/ops.ts";
import { TOKEN_IMAGES } from "../src/shared/tokenImages.ts";

// Jetons sans image sur Scryfall (aucun jeton de ce nom n'existe) : l'application affiche alors une carte générique.
const NO_IMAGE_ON_SCRYFALL = new Set(["Nymph|2/2|W|"]);

describe("images des jetons", () => {
  it("chaque jeton que l'application peut créer a une image (sinon : npm run fetch-token-images)", () => {
    const missing = knownTokens()
      .filter(({ key, def }) => tokenKey(def) === key && !TOKEN_IMAGES[key] && !NO_IMAGE_ON_SCRYFALL.has(key))
      .map(({ label }) => label);
    expect(missing).toEqual([]);
  });
});
