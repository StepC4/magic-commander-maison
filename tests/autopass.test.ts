import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { shouldAutoPass } from "../src/engine/autoPass.ts";
import type { Action, Attack, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const deck = {
  name: "Deck",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Wurmcoil Engine", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    inst.tapped = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Comme l'interface : on passe automatiquement tant que personne n'a rien à faire. */
function autoPass(s: GameState): GameState {
  let guard = 200;
  while (guard-- > 0 && shouldAutoPass(cards, s)) s = act(s, { type: "pass", player: s.priority });
  return s;
}

/** Alice attaque Bob avec Wurmcoil Engine ; Bob a (ou non) un Lightning Bolt et une Montagne. */
function attack(bobHasBolt: boolean): GameState {
  let s = ready();
  const wurm = take(s, 0, "Wurmcoil Engine", "battlefield");
  if (bobHasBolt) {
    take(s, 1, "Lightning Bolt", "hand");
    take(s, 1, "Mountain", "battlefield");
  } else {
    // Bob n'a rien d'instantané en main.
    const bolt = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Lightning Bolt")!;
    if (bolt.zone === "hand") {
      s.players[1].hand.splice(s.players[1].hand.indexOf(bolt.iid), 1);
      s.players[1].library.push(bolt.iid);
      bolt.zone = "library";
    }
  }
  s = act(s, { type: "pass", player: 0 }); // Alice quitte sa phase principale
  s = autoPass(s);
  let guard = 10;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = autoPass(act(s, { type: "pass", player: s.priority }));
  const attacks: Attack[] = [{ attacker: wurm, defender: 1 }];
  return autoPass(act(s, { type: "declareAttackers", player: 0, attacks }));
}

describe("Priorité pendant le combat", () => {
  it("après la déclaration des attaquants, le défenseur peut répondre avant de bloquer", () => {
    const s = attack(true);
    expect(s.step).toBe("declareAttackers");
    expect(s.pending).toBeNull();
    expect(s.priority).toBe(1);
  });

  it("le défenseur peut lancer un éphémère pendant l'étape des attaquants", () => {
    let s = attack(true);
    const bolt = s.players[1].hand.find((i) => s.cards[i].name === "Lightning Bolt")!;
    const mountain = s.battlefield.find((i) => s.cards[i].controller === 1 && s.cards[i].name === "Mountain" && !s.cards[i].tapped)!;
    s = act(s, { type: "tapForMana", player: 1, iid: mountain, color: "R" });
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    expect(s.stack.length).toBe(1);
    expect(s.step).toBe("declareAttackers");
  });

  it("sans rien à jouer, le défenseur passe directement à la déclaration des bloqueurs", () => {
    const s = attack(false);
    expect(s.step).toBe("declareBlockers");
    expect(s.pending?.kind).toBe("declareBlockers");
  });

  it("après les bloqueurs, le défenseur peut encore agir avant les blessures", () => {
    let s = attack(true);
    s = autoPass(act(s, { type: "pass", player: 1 }));
    expect(s.pending?.kind).toBe("declareBlockers");
    s = autoPass(act(s, { type: "declareBlockers", player: 1, blocks: [] }));
    expect(s.step).toBe("declareBlockers");
    expect(s.priority).toBe(1);
  });

  it("au début du combat, le défenseur peut agir avant la déclaration des attaquants", () => {
    let s = ready();
    take(s, 0, "Wurmcoil Engine", "battlefield");
    take(s, 1, "Lightning Bolt", "hand");
    take(s, 1, "Mountain", "battlefield");
    s = autoPass(act(s, { type: "pass", player: 0 }));
    expect(s.step).toBe("beginCombat");
    expect(s.priority).toBe(1);
  });
});
