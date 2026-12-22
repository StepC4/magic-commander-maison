import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { canBlock } from "../src/engine/characteristics.ts";
import { applyAction, createGame, isSorcerySpeed } from "../src/engine/game.ts";
import { dealDamage, gainLife, opponents } from "../src/engine/ops.ts";
import { isActive, teamOf } from "../src/engine/teams.ts";
import type { Action, GameState } from "../src/engine/types.ts";

// Troll à deux têtes (règles 810) : vie partagée, tours d'équipe, attaque et blocage en équipe, défaite commune.

const cards = db as unknown as CardDb;
const deck = (commander: string, list: [string, number][]) => ({ name: commander, commanders: [commander], cards: list.map(([name, count]) => ({ name, count })) });
const green = deck("Bristly Bill, Spine Sower", [["Forest", 40], ["Llanowar Elves", 1], ["Kalonian Hydra", 1], ["Scavenging Ooze", 1]]);
const red = deck("The Ur-Dragon", [["Mountain", 40], ["Lightning Bolt", 1], ["Bonecrusher Giant", 1]]);

const act = (s: GameState, a: Action) => applyAction(cards, s, a);

/** Alice et Carole (équipe 0) contre Bob et Dan (équipe 1), sièges alternés pour vérifier que l'ordre des sièges n'importe pas. */
function started(seed = 5): GameState {
  let s = createGame(
    cards,
    [
      { name: "Alice", deck: green, team: 0 },
      { name: "Bob", deck: red, team: 1 },
      { name: "Carole", deck: green, team: 0 },
      { name: "Dan", deck: red, team: 1 },
    ],
    "multi",
    seed,
  );
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  return s;
}

function passUntil(s: GameState, step: string, guard = 200): GameState {
  while ((s.step !== step || (step === "declareAttackers" && !s.pending)) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) throw new Error(`choix en attente : ${s.pending.kind}`);
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function put(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && (c.name === name || c.name.startsWith(`${name} //`)) && (c.zone === "library" || c.zone === "hand"))!;
  const list = inst.zone === "library" ? s.players[player].library : s.players[player].hand;
  list.splice(list.indexOf(inst.iid), 1);
  inst.zone = "battlefield";
  inst.sick = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}

describe("Troll à deux têtes", () => {
  it("forme deux équipes à 60 points de vie ; le coéquipier n'est pas un adversaire", () => {
    const s = started();
    expect(s.teams).toEqual([[0, 2], [1, 3]]);
    for (const p of s.players) expect(p.life).toBe(60);
    expect(opponents(s, 0).sort()).toEqual([1, 3]);
    expect(teamOf(s, 3)).toEqual([1, 3]);
  });

  it("les deux joueurs de l'équipe qui commence jouent ensemble et ne piochent pas au premier tour", () => {
    let s = started();
    s = passUntil(s, "main1");
    const team = teamOf(s, s.activePlayer);
    for (const id of team) {
      expect(isActive(s, id)).toBe(true);
      expect(s.players[id].hand).toHaveLength(7);
    }
    // Chacun peut jouer un terrain pendant le tour de l'équipe.
    for (const id of team) {
      const land = s.players[id].hand.find((i) => ["Forest", "Mountain"].includes(s.cards[i].name))!;
      expect(isSorcerySpeed(s, id)).toBe(true);
      s = act(s, { type: "playLand", player: id, iid: land });
    }
    expect(team.every((id) => s.players[id].landsPlayed === 1)).toBe(true);
    // Au tour suivant, c'est l'autre équipe, qui pioche.
    s = passUntil(s, "upkeep");
    s = passUntil(s, "main1");
    const other = teamOf(s, s.activePlayer);
    expect(other).not.toEqual(team);
    for (const id of other) expect(s.players[id].hand).toHaveLength(8);
  });

  it("partage les points de vie : blessures et gains changent le total de l'équipe", () => {
    const s = started();
    dealDamage(s, cards, null, { kind: "player", player: 1 }, 7);
    expect(s.players[1].life).toBe(53);
    expect(s.players[3].life).toBe(53);
    expect(s.players[0].life).toBe(60);
    gainLife(s, 3, 2);
    expect(s.players[1].life).toBe(55);
  });

  it("chaque joueur actif déclare ses attaquants ; le coéquipier du défenseur peut bloquer", () => {
    let s = started(5);
    s = passUntil(s, "main1");
    const [a1, a2] = teamOf(s, s.activePlayer);
    const [d1, d2] = teamOf(s, s.players.find((p) => !isActive(s, p.id))!.id);
    const att1 = put(s, a1, a1 % 2 === 0 ? "Scavenging Ooze" : "Bonecrusher Giant");
    const att2 = put(s, a2, a2 % 2 === 0 ? "Scavenging Ooze" : "Bonecrusher Giant");
    const blocker = put(s, d2, d2 % 2 === 0 ? "Scavenging Ooze" : "Bonecrusher Giant");
    s = passUntil(s, "declareAttackers");
    expect(s.pending).toEqual({ kind: "declareAttackers", player: a1 });
    // On ne peut pas attaquer son coéquipier, ni déclarer la créature du coéquipier.
    expect(() => act(s, { type: "declareAttackers", player: a1, attacks: [{ attacker: att1, defender: a2 }] })).toThrow();
    expect(() => act(s, { type: "declareAttackers", player: a1, attacks: [{ attacker: att2, defender: d1 }] })).toThrow();
    s = act(s, { type: "declareAttackers", player: a1, attacks: [{ attacker: att1, defender: d1 }] });
    expect(s.pending).toEqual({ kind: "declareAttackers", player: a2 });
    s = act(s, { type: "declareAttackers", player: a2, attacks: [{ attacker: att2, defender: d1 }] });
    expect(s.combat!.attacks).toHaveLength(2);
    // Tout le monde passe : les deux défenseurs déclarent leurs bloqueurs.
    while (s.step !== "declareBlockers") s = act(s, { type: "pass", player: s.priority });
    const asked: number[] = [];
    while (s.pending?.kind === "declareBlockers") {
      const who = s.pending.player;
      asked.push(who);
      s = act(s, { type: "declareBlockers", player: who, blocks: who === d2 ? [{ blocker, attacker: att1 }] : [] });
    }
    expect(asked.sort()).toEqual([d1, d2].sort());
    expect(s.combat!.blocks).toEqual([{ blocker, attacker: att1 }]);
    const before = s.players[d1].life;
    s = passUntil(s, "endCombat");
    const dmg = s.cards[att2].name.startsWith("Bonecrusher Giant") ? 4 : 2;
    expect(s.players[d1].life).toBe(before - dmg);
    expect(s.players[d2].life).toBe(before - dmg);
  });

  it("une équipe perd ensemble (vie à 0, abandon) et l'autre gagne", () => {
    let s = started();
    s = act(s, { type: "manualLife", player: 0, target: 1, delta: -60 });
    expect(s.players[1].lost && s.players[3].lost).toBe(true);
    expect(s.step).toBe("gameOver");
    expect([0, 2]).toContain(s.winner);

    let t = started();
    t = act(t, { type: "concede", player: 2 });
    expect(t.players[0].lost && t.players[2].lost).toBe(true);
    expect([1, 3]).toContain(t.winner);
  });

  it("perd à 15 marqueurs poison partagés, et à 21 blessures d'un commandant sur un seul joueur", () => {
    let s = started();
    s.players[1].poison = 14;
    s.players[3].poison = 14;
    s = act(s, { type: "manualLife", player: 0, target: 0, delta: 0 });
    expect(s.winner).toBeNull();
    s.players[1].poison = 15;
    s.players[3].poison = 15;
    s = act(s, { type: "manualLife", player: 0, target: 0, delta: 0 });
    expect(s.players[1].lost && s.players[3].lost).toBe(true);

    let t = started();
    const cmd = t.players[0].command[0];
    t.players[1].commanderDamage[cmd] = 11;
    t.players[3].commanderDamage[cmd] = 11;
    t = act(t, { type: "manualLife", player: 0, target: 0, delta: 0 });
    expect(t.winner).toBeNull();
    t.players[3].commanderDamage[cmd] = 21;
    t = act(t, { type: "manualLife", player: 0, target: 0, delta: 0 });
    expect(t.players[1].lost && t.players[3].lost).toBe(true);
  });
  it("traversée : si un défenseur contrôle le terrain, son coéquipier ne peut pas bloquer non plus (810.7d)", () => {
    const s = started();
    const att = put(s, 0, "Llanowar Elves");
    s.cards[att].grants.push("Mountainwalk");
    const blocker = put(s, 3, "Bonecrusher Giant");
    expect(canBlock(cards, s, s.cards[blocker], s.cards[att])).toBe(true);
    put(s, 1, "Mountain");
    expect(canBlock(cards, s, s.cards[blocker], s.cards[att])).toBe(false);
    // Sans équipes, un joueur sans montagne peut toujours bloquer.
    s.teams = undefined;
    expect(canBlock(cards, s, s.cards[blocker], s.cards[att])).toBe(true);
  });
});
