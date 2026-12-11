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
