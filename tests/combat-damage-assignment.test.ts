import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, autoAssignDamage } from "../src/engine/game.ts";
import { createToken, tokenDef } from "../src/engine/ops.ts";
import { quickChoice } from "../src/engine/ai/quick.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

// Un Archidruide 3/3 attaque ; il est bloqué par Myr Battlesphere 4/7 et deux Myr 1/1.
// Règles de Foundations (510.1c) : son contrôleur répartit librement ses 3 blessures entre les bloqueurs.
function blocked(attackerAi: boolean, grants: string[] = []) {
  const deckA = { name: "A", commanders: ["Voja, Jaws of the Conclave"], cards: [{ name: "Forest", count: 40 }, { name: "Elvish Archdruid", count: 1 }] };
  const deckB = { name: "B", commanders: ["Daretti, Scrap Savant"], cards: [{ name: "Mountain", count: 40 }, { name: "Myr Battlesphere", count: 1 }] };
  let s = createGame(cards, [{ name: "Moi", deck: deckA, ai: attackerAi }, { name: "Bot", deck: deckB, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const i of p.hand) {
      s.cards[i].zone = "library";
      p.library.push(i);
    }
    p.hand = [];
  }
  const take = (player: number, name: string) => {
    const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && c.zone !== "battlefield")!;
    const p = s.players[player];
    for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
    Object.assign(inst, { zone: "battlefield", controller: player, tapped: false, sick: false });
    s.battlefield.push(inst.iid);
    return inst.iid;
  };
  const arch = take(0, "Elvish Archdruid");
  s.cards[arch].counters["+1/+1"] = 1;
  s.cards[arch].grants.push(...grants);
  const sphere = take(1, "Myr Battlesphere");
  const [m1, m2] = createToken(s, 1, tokenDef("Myr", "Token Artifact Creature — Myr", 1, 1, []), 2);
  guard = 40;
  while (s.pending?.kind !== "declareBlockers" && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: arch, defender: 1 }] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  s = act(s, { type: "declareBlockers", player: 1, blocks: [sphere, m1, m2].map((blocker) => ({ blocker, attacker: arch })) });
  guard = 20;
  while (s.step !== "combatDamage" && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return { s, arch, sphere, m1, m2 };
}

describe("répartition des blessures de combat entre plusieurs bloqueurs", () => {
  it("le joueur humain choisit : tout sur la Battlesphere", () => {
    let { s, arch, sphere, m1, m2 } = blocked(false);
    expect(s.pending).toMatchObject({ kind: "assignDamage", player: 0, source: arch, amount: 3 });
    s = act(s, { type: "assignDamage", player: 0, assign: { [sphere]: 3, [m1]: 0, [m2]: 0 } });
    expect(s.cards[sphere].damage).toBe(3);
    expect(s.cards[m1].zone).toBe("battlefield");
    expect(s.cards[m2].zone).toBe("battlefield");
  });

  it("une répartition qui ne fait pas le bon total est refusée", () => {
    const { s, sphere, m1 } = blocked(false);
    expect(() => act(s, { type: "assignDamage", player: 0, assign: { [sphere]: 1, [m1]: 1 } })).toThrow(/exactement 3/);
  });

  it("piétinement : rien au joueur tant qu'un bloqueur n'a pas ses blessures mortelles", () => {
    const { s, sphere, m1, m2 } = blocked(false, ["Trample"]);
    expect(() => act(s, { type: "assignDamage", player: 0, assign: { [sphere]: 0, [m1]: 1, [m2]: 1, defender: 1 } })).toThrow(/Piétinement/);
  });

  it("contact mortel + piétinement : 1 blessure par bloqueur suffit, le reste va au joueur", () => {
    const { s, arch, sphere, m1, m2 } = blocked(false, ["Trample"]);
    expect(autoAssignDamage(cards, s, arch, [sphere, m1, m2], 5, true, true)).toEqual({ [sphere]: 1, [m1]: 1, [m2]: 1, defender: 2 });
  });

  it("l'ordinateur tue le plus de bloqueurs possible, sans demander", () => {
    const { s, sphere, m1, m2 } = blocked(true);
    expect(s.pending).toBeNull();
    // Les jetons Myr meurent (et disparaissent) ; la blessure restante va sur la Battlesphere.
    expect(s.battlefield).not.toContain(m1);
    expect(s.battlefield).not.toContain(m2);
    expect(s.cards[sphere].damage).toBe(1);
  });

  it("l'IA préfère tuer le bloqueur qui vaut le plus quand elle ne peut pas tout tuer", () => {
    const { s, arch, sphere, m1 } = blocked(false);
    s.cards[arch].counters["+1/+1"] = 6; // 8/8 : de quoi tuer la Battlesphere (7) ou les deux Myr, pas les trois
    const split = autoAssignDamage(cards, s, arch, [sphere, m1], 8, false, false);
    expect(split[sphere]).toBe(7);
    const pending = { kind: "assignDamage" as const, player: 0, source: arch, amount: 3, recipients: [sphere, m1], blocking: false, trample: false, deathtouch: false, firstStrike: false };
    expect(quickChoice(cards, s, pending)[0]).toMatchObject({ type: "assignDamage", player: 0 });
  });
});

// Deux jetons 3/3 attaquent ; Myr Battlesphere (4/7) peut bloquer une créature de plus et les bloque tous les deux.
function doubleBlock(blockerAi: boolean, grant = true) {
  const deckA = { name: "A", commanders: ["Voja, Jaws of the Conclave"], cards: [{ name: "Forest", count: 41 }] };
  const deckB = { name: "B", commanders: ["Daretti, Scrap Savant"], cards: [{ name: "Mountain", count: 40 }, { name: "Myr Battlesphere", count: 1 }] };
  let s = createGame(cards, [{ name: "Bot", deck: deckA, ai: true }, { name: "Moi", deck: deckB, ai: blockerAi }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  const sphereInst = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Myr Battlesphere")!;
  const p1 = s.players[1];
  for (const z of [p1.library, p1.hand]) if (z.includes(sphereInst.iid)) z.splice(z.indexOf(sphereInst.iid), 1);
  Object.assign(sphereInst, { zone: "battlefield", controller: 1, tapped: false, sick: false });
  s.battlefield.push(sphereInst.iid);
  if (grant) sphereInst.grants.push("BlockAdditional");
  const sphere = sphereInst.iid;
  const [w1, w2] = createToken(s, 0, tokenDef("Wolf", "Token Creature — Wolf", 3, 3, ["G"]), 2);
  for (const w of [w1, w2]) s.cards[w].sick = false;
  guard = 40;
  while (s.pending?.kind !== "declareBlockers" && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: w1, defender: 1 }, { attacker: w2, defender: 1 }] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return { s, sphere, w1, w2 };
}

const toDamage = (s: GameState) => {
  let guard = 20;
  while (s.step !== "combatDamage" && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
};

describe("un bloqueur qui bloque plusieurs attaquants répartit ses blessures", () => {
  it("sans capacité, une créature ne bloque qu'un attaquant", () => {
    const { s, sphere, w1, w2 } = doubleBlock(false, false);
    expect(() => act(s, { type: "declareBlockers", player: 1, blocks: [{ blocker: sphere, attacker: w1 }, { blocker: sphere, attacker: w2 }] })).toThrow(/bloque déjà/);
  });

  it("le joueur humain choisit : 3 sur le premier loup, 1 sur le second", () => {
    const b = doubleBlock(false);
    let s = act(b.s, { type: "declareBlockers", player: 1, blocks: [{ blocker: b.sphere, attacker: b.w1 }, { blocker: b.sphere, attacker: b.w2 }] });
    s = toDamage(s);
    expect(s.pending).toMatchObject({ kind: "assignDamage", player: 1, source: b.sphere, amount: 4, blocking: true, trample: false });
    s = act(s, { type: "assignDamage", player: 1, assign: { [b.w1]: 3, [b.w2]: 1 } });
    expect(s.battlefield).not.toContain(b.w1);
    expect(s.cards[b.w2].damage).toBe(1);
    // La Battlesphere reçoit les 6 blessures des deux loups et survit (7 d'endurance).
    expect(s.cards[b.sphere].damage).toBe(6);
  });

  it("l'ordinateur tue un des deux attaquants au lieu de blesser les deux", () => {
    const b = doubleBlock(true);
    let s = act(b.s, { type: "declareBlockers", player: 1, blocks: [{ blocker: b.sphere, attacker: b.w1 }, { blocker: b.sphere, attacker: b.w2 }] });
    s = toDamage(s);
    expect(s.pending).toBeNull();
    expect([b.w1, b.w2].filter((w) => s.battlefield.includes(w))).toHaveLength(1);
  });
});
