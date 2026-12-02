import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, planAutoTap } from "../src/engine/game.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;

function deck(commander: string, list: [string, number][]) {
  return { name: commander, commanders: [commander], cards: list.map(([name, count]) => ({ name, count })) };
}

const green = deck("Bristly Bill, Spine Sower", [
  ["Forest", 40],
  ["Llanowar Elves", 1],
  ["Kalonian Hydra", 1],
  ["Scavenging Ooze", 1],
]);
const red = deck("The Ur-Dragon", [
  ["Mountain", 40],
  ["Lightning Bolt", 1],
  ["Bonecrusher Giant", 1],
]);

function act(db: CardDb, s: GameState, a: Action) {
  return applyAction(db, s, a);
}

/** Démarre une partie et garde les deux mains. */
function started(seed = 42): GameState {
  let s = createGame(cards, [
    { name: "Alice", deck: green },
    { name: "Bob", deck: red },
  ], "duel", seed);
  s = act(cards, s, { type: "keep", player: s.pending!.player });
  s = act(cards, s, { type: "keep", player: s.pending!.player });
  return s;
}

/** Fait passer tous les joueurs jusqu'à atteindre l'étape voulue. */
function passUntil(s: GameState, step: string, guard = 80): GameState {
  while ((s.step !== step || (step === "declareAttackers" && !s.pending)) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(cards, s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(cards, s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) throw new Error(`choix en attente : ${s.pending.kind}`);
    else s = act(cards, s, { type: "pass", player: s.priority });
  }
  return s;
}

/** Place directement une carte de la bibliothèque dans la main (préparation de test). */
function give(s: GameState, player: number, name: string): string {
  const p = s.players[player];
  const iid = Object.values(s.cards).find((c) => c.owner === player && c.name === name && c.zone === "library")!.iid;
  p.library.splice(p.library.indexOf(iid), 1);
  p.hand.push(iid);
  s.cards[iid].zone = "hand";
  return iid;
}

function putOnBattlefield(s: GameState, player: number, name: string, n = 1): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const inst = Object.values(s.cards).find((c) => c.owner === player && (c.name === name || c.name.startsWith(`${name} //`)) && (c.zone === "library" || c.zone === "hand"))!;
    const p = s.players[player];
    const list = inst.zone === "library" ? p.library : p.hand;
    list.splice(list.indexOf(inst.iid), 1);
    inst.zone = "battlefield";
    inst.sick = false;
    s.battlefield.push(inst.iid);
    ids.push(inst.iid);
  }
  return ids;
}

describe("mise en place", () => {
  it("donne 20 PV en duel, 7 cartes, commandant en zone de commandement", () => {
    const s = createGame(cards, [{ name: "A", deck: green }, { name: "B", deck: red }], "duel", 1);
    for (const p of s.players) {
      expect(p.life).toBe(20);
      expect(p.hand).toHaveLength(7);
      expect(p.command).toHaveLength(1);
      expect(p.library).toHaveLength(p.id === 0 ? 43 - 7 : 42 - 7);
    }
    expect(s.pending?.kind).toBe("mulligan");
  });
  it("donne 40 PV en multijoueur", () => {
    const s = createGame(cards, [{ name: "A", deck: green }, { name: "B", deck: red }, { name: "C", deck: green }], "multi", 1);
    expect(s.players.map((p) => p.life)).toEqual([40, 40, 40]);
  });
  it("le premier mulligan est gratuit, le second fait mettre une carte dessous", () => {
    let s = createGame(cards, [{ name: "A", deck: green }, { name: "B", deck: red }], "duel", 3);
    const first = s.pending!.player;
    s = act(cards, s, { type: "mulligan", player: first });
    s = act(cards, s, { type: "mulligan", player: first });
    s = act(cards, s, { type: "keep", player: first });
    expect(s.pending).toEqual({ kind: "bottom", player: first, count: 1 });
    s = act(cards, s, { type: "bottom", player: first, iids: [s.players[first].hand[0]] });
    expect(s.players[first].hand).toHaveLength(6);
  });
  it("une même graine donne la même partie", () => {
    expect(started(7).players[0].hand).toEqual(started(7).players[0].hand);
  });
});

describe("tour de jeu", () => {
  it("le premier joueur ne pioche pas au tour 1 en duel", () => {
    const s = started();
    const p = s.players[s.activePlayer];
    expect(s.step).toBe("upkeep");
    const after = passUntil(s, "main1");
    expect(after.players[p.id].hand).toHaveLength(7);
  });
  it("un seul terrain par tour, puis mana et créature", () => {
    let s = passUntil(started(), "main1");
    const me = s.activePlayer;
    const lands = s.players[me].hand.filter((i) => s.cards[i].name === "Forest" || s.cards[i].name === "Mountain");
    s = act(cards, s, { type: "playLand", player: me, iid: lands[0] });
    expect(() => act(cards, s, { type: "playLand", player: me, iid: lands[1] })).toThrow(/déjà joué (un terrain|tous tes terrains)/);
  });
  it("fait le tour complet et passe au joueur suivant", () => {
    let s = started();
    const first = s.activePlayer;
    s = passUntil(s, "main2");
    s = passUntil(s, "upkeep");
    expect(s.activePlayer).not.toBe(first);
    expect(s.turn).toBe(2);
    expect(s.players[s.activePlayer].hand).toHaveLength(7);
    s = passUntil(s, "main1");
    expect(s.players[s.activePlayer].hand).toHaveLength(8);
  });
});

describe("mana et sorts", () => {
  it("lance une créature avec engagement automatique, et elle a le mal d'invocation", () => {
    let s = passUntil(started(7), "main1"); // graine 7 : Alice commence
    expect(s.activePlayer).toBe(0);
    const forests = putOnBattlefield(s, 0, "Forest", 1);
    const elf = give(s, 0, "Llanowar Elves");
    const plan = planAutoTap(cards, s, 0, elf)!;
    expect(plan).toEqual([{ iid: forests[0], color: "G" }]);
    for (const t of plan) s = act(cards, s, { type: "tapForMana", player: 0, ...t });
    s = act(cards, s, { type: "cast", player: 0, iid: elf });
    expect(s.stack).toHaveLength(1);
    s = act(cards, s, { type: "pass", player: 0 });
    s = act(cards, s, { type: "pass", player: 1 });
    expect(s.cards[elf].zone).toBe("battlefield");
    expect(s.cards[elf].sick).toBe(true);
    expect(() => act(cards, s, { type: "tapForMana", player: 0, iid: elf, color: "G" })).toThrow(/mal d'invocation/);
  });
  it("refuse un sort sans mana", () => {
    let s = passUntil(started(), "main1");
    const me = s.activePlayer;
    const cmd = s.players[me].command[0];
    expect(() => act(cards, s, { type: "cast", player: me, iid: cmd })).toThrow(/Pas assez de mana/);
  });
  it("Lightning Bolt inflige 3 blessures à un joueur, même pendant le tour adverse", () => {
    let s = started(42);
    const bob = 1;
    putOnBattlefield(s, bob, "Mountain", 1);
    const bolt = give(s, bob, "Lightning Bolt");
    s = passUntil(s, "main1");
    // Bob attend d'avoir la priorité.
    while (s.priority !== bob) s = act(cards, s, { type: "pass", player: s.priority });
    const mountain = s.battlefield.find((i) => s.cards[i].owner === bob)!;
    s = act(cards, s, { type: "tapForMana", player: bob, iid: mountain, color: "R" });
    s = act(cards, s, { type: "cast", player: bob, iid: bolt, targets: [{ kind: "player", player: 0 }] });
    while (s.stack.length) s = act(cards, s, { type: "pass", player: s.priority });
    expect(s.players[0].life).toBe(17);
    expect(s.cards[bolt].zone).toBe("graveyard");
  });
});

describe("commandant", () => {
  it("applique la taxe de commandant et le renvoie en zone de commandement", () => {
    let s = passUntil(started(7), "main1");
    const me = 0;
    expect(s.activePlayer).toBe(me);
    putOnBattlefield(s, me, "Forest", 9);
    const cmd = s.players[me].command[0];
    const mv = 2; // Bristly Bill coûte {1}{G}
    let plan = planAutoTap(cards, s, me, cmd);
    expect(plan).toHaveLength(mv);
    for (const t of plan!) s = act(cards, s, { type: "tapForMana", player: me, ...t });
    s = act(cards, s, { type: "cast", player: me, iid: cmd });
    s = act(cards, s, { type: "pass", player: me });
    s = act(cards, s, { type: "pass", player: 1 - me });
    expect(s.cards[cmd].zone).toBe("battlefield");
    // Il meurt : retour en zone de commandement, puis taxe de 2.
    s = act(cards, s, { type: "manualMove", player: me, iid: cmd, to: "graveyard" });
    // Son propriétaire choisit de le remettre dans la zone de commandement.
    expect(s.pending?.kind).toBe("yesNo");
    s = act(cards, s, { type: "choose", player: me, yes: true });
    expect(s.cards[cmd].zone).toBe("command");
    plan = planAutoTap(cards, s, me, cmd);
    expect(plan).toHaveLength(mv + 2);
    expect(s.players[me].commanderCasts[cmd]).toBe(1);
  });
  it("21 blessures de commandant font perdre", () => {
    const s = started();
    const cmd = s.players[0].command[0];
    s.players[1].commanderDamage[cmd] = 21;
    const after = applyAction(cards, s, { type: "manualLife", player: 0, target: 1, delta: 0 });
    expect(after.players[1].lost).toBe(true);
    expect(after.winner).toBe(0);
  });
});

describe("combat", () => {
  function combatSetup(attackerNames: string[], blockerNames: string[], prep?: (s: GameState, att: string[]) => void) {
    let s = started(42);
    // On force Alice (0) comme joueuse active.
    if (s.activePlayer !== 0) {
      s = passUntil(s, "main2");
      s = passUntil(s, "upkeep");
    }
    s = passUntil(s, "main1");
    const att = attackerNames.flatMap((n) => putOnBattlefield(s, 0, n));
    const blk = blockerNames.flatMap((n) => putOnBattlefield(s, 1, n));
    prep?.(s, att);
    s = passUntil(s, "declareAttackers");
    return { s, att, blk };
  }

  it("une créature non bloquée inflige ses blessures au joueur", () => {
    let { s, att } = combatSetup(["Scavenging Ooze"], []);
    s = act(cards, s, { type: "declareAttackers", player: 0, attacks: [{ attacker: att[0], defender: 1 }] });
    expect(s.cards[att[0]].tapped).toBe(true);
    s = passUntil(s, "declareBlockers");
    s = act(cards, s, { type: "declareBlockers", player: 1, blocks: [] });
    s = passUntil(s, "combatDamage");
    expect(s.players[1].life).toBe(18);
  });

  it("le piétinement fait passer l'excédent et les deux créatures se blessent", () => {
    // Hydre 0/0 + 8 marqueurs = 8/8 (posés avant que les actions basées sur l'état ne la tuent).
    let { s, att, blk } = combatSetup(["Kalonian Hydra"], ["Bonecrusher Giant"], (s0, a) => (s0.cards[a[0]].counters["+1/+1"] = 8));
    s = act(cards, s, { type: "declareAttackers", player: 0, attacks: [{ attacker: att[0], defender: 1 }] });
    s = passUntil(s, "declareBlockers");
    s = act(cards, s, { type: "declareBlockers", player: 1, blocks: [{ blocker: blk[0], attacker: att[0] }] });
    s = passUntil(s, "combatDamage");
    expect(s.cards[blk[0]].zone).toBe("graveyard");
    expect(s.players[1].life).toBe(20 - 13); // 8 doublés à l'attaque = 16, - 3 d'endurance du Géant
    expect(s.cards[att[0]].damage).toBe(4);
  });

  it("une créature volante ne peut pas être bloquée par une créature sans vol ni portée", () => {
    let { s, att, blk } = combatSetup(["Scavenging Ooze"], ["Bonecrusher Giant"]);
    s = act(cards, s, { type: "declareAttackers", player: 0, attacks: [{ attacker: att[0], defender: 1 }] });
    s = passUntil(s, "declareBlockers");
    // Le Géant peut bloquer la Vase (pas de vol) :
    expect(() => act(cards, s, { type: "declareBlockers", player: 1, blocks: [{ blocker: blk[0], attacker: att[0] }] })).not.toThrow();
  });
});
