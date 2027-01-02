// Sort à modes lancé sans payer (rebond, cascade…) : les modes se rechoisissent, le mode du lancement précédent ne reste pas.
import { describe, expect, it } from "vitest";
import { castWithoutPaying } from "../src/engine/game/stack.ts";
import { quickChoice } from "../src/engine/ai/quick.ts";
import { pendingCandidates } from "../src/engine/ai/pending.ts";
import type { Action } from "../src/engine/types.ts";
import { act, cards, cardsHarness, settle } from "./setup/deck-harness.ts";

const { ready, take } = cardsHarness(["Sapphire Charm", "Llanowar Elves"], "Yidris, Maelstrom Wielder");

describe("sort à modes lancé sans payer", () => {
  it("Sapphire Charm rebondit après le mode « hors phase » : on choisit à nouveau le mode, l'ordinateur ne bloque plus", () => {
    const s = ready();
    const sc = take(s, 0, "Sapphire Charm", "exile");
    take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[sc].castMode = "modes2";
    castWithoutPaying(cards, s, 0, sc);
    expect(s.pending?.kind).toBe("chooseMode");
    if (s.pending?.kind !== "chooseMode") return;
    expect(s.pending.modes).toEqual(["Un joueur pioche au prochain entretien", "Une créature gagne le vol", "Une créature adverse passe hors phase"]);
    // L'ordinateur a toujours une réponse valable, à chaque étape.
    let t = act(s, quickChoice(cards, s, s.pending)[0]);
    expect(t.pending?.kind).toBe("spellTargets");
    const a = quickChoice(cards, t, t.pending!)[0];
    t = act(t, a);
    expect(t.stack.at(-1)?.name).toBe("Sapphire Charm");
    // Mode 3 choisi par un humain : la cible est une créature adverse.
    let h = act(s, { type: "choose", player: 0, mode: 2 } as Action);
    expect(h.pending?.kind === "spellTargets" && h.pending.mode).toBe("modes2");
    expect(pendingCandidates(cards, h, h.pending!).length).toBeGreaterThan(0);
    const elf = h.battlefield.find((i) => h.cards[i].name === "Llanowar Elves")!;
    h = act(h, { type: "choose", player: 0, targets: [{ kind: "card", iid: elf }] } as Action);
    h = settle(h);
    expect(h.cards[elf].phasedBy ?? h.phased.includes(elf)).toBeTruthy();
  });

  it("sans créature adverse, le mode « hors phase » n'est pas proposé", () => {
    const s = ready();
    const sc = take(s, 0, "Sapphire Charm", "exile");
    take(s, 0, "Llanowar Elves", "battlefield");
    castWithoutPaying(cards, s, 0, sc);
    expect(s.pending?.kind === "chooseMode" && s.pending.modes).toEqual(["Un joueur pioche au prochain entretien", "Une créature gagne le vol"]);
  });
});
