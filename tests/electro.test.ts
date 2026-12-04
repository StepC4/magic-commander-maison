import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, altModes, applyAction, canCastNow, cantBeCountered, createGame } from "../src/engine/game.ts";
import { cardData, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { dealDamage } from "../src/engine/ops.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState, Step } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/electro-assaulting-battery.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => n !== "Mountain");
const me = { name: "Me", commanders: ["Electro, Assaulting Battery"], cards: [{ name: "Mountain", count: 19 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Lightning Bolt", count: 1 }, { name: "Llanowar Elves", count: 1 }, { name: "Sol Ring", count: 1 }] };

function ready(players = 2): GameState {
  const setups = [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }].slice(0, players);
  let s = createGame(cards, setups, "multi", 11);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const iid of [...p.hand]) {
      p.hand.splice(p.hand.indexOf(iid), 1);
      p.library.push(iid);
      s.cards[iid].zone = "library";
    }
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard" | "library"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else if (to === "library") p.library.unshift(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 60;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

function advanceTo(s: GameState, player: number, step: Step): GameState {
  let guard = 200;
  while (!(s.activePlayer === player && s.step === step && !s.stack.length) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const abilityIndex = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));
const red = (s: GameState, n: number) => (s.players[0].manaPool.R += n);

describe("deck Electro : couverture", () => {
  it("le deck fait 100 cartes et chaque carte a son texte entièrement géré", () => {
    const total = [...DECK.main, ...DECK.commanders].reduce((n, c) => n + c.count, 0);
    expect(total).toBe(100);
    const missing = [...DECK.main, ...DECK.commanders]
      .map((c) => c.name)
      .filter((name) => {
        const card = lookupCard(cards, name);
        return !card || (card.oracleText.trim() && !scriptFor(cards, card).complete);
      });
    expect(missing).toEqual([]);
  });
});

describe("deck Electro : moteur", () => {
  it("Electro : le mana rouge reste d'une étape à l'autre, et chaque éphémère ou rituel lancé ajoute {R}", () => {
    let s = ready();
    take(s, 0, "Electro, Assaulting Battery", "battlefield");
    const ritual = take(s, 0, "Pyretic Ritual", "hand");
    red(s, 2);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ritual }));
    // 2 payés, +1 (Electro) +3 (rituel)
    expect(s.players[0].manaPool.R).toBe(4);
    s.players[0].manaPool.G = 2;
    s = advanceTo(s, 0, "main2");
    expect(s.players[0].manaPool.R).toBe(4);
    expect(s.players[0].manaPool.G).toBe(0);
  });

  it("Electro quitte le champ de bataille : payer {X} pour X blessures au joueur ciblé", () => {
    let s = ready();
    const electro = Object.values(s.cards).find((c) => c.name === "Electro, Assaulting Battery")!;
    s.players[0].command.splice(s.players[0].command.indexOf(electro.iid), 1);
    electro.zone = "battlefield";
    s.battlefield.push(electro.iid);
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    red(s, 4);
    s.players[1].manaPool.R = 1;
    s.priority = 1;
    s = act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "card", iid: electro.iid }] });
    s = resolveAll(s);
    // Le commandant va au cimetière : on le laisse là.
    if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: 0, yes: false });
    s = resolveAll(s);
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 4 });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(40 - 4);
  });

  it("Dictate of the Twin Gods double, Fiery Emancipation triple, Solphim double les blessures hors combat aux adversaires", () => {
    const s = ready();
    const chandra = take(s, 0, "Rodeo Pyromancers", "battlefield");
    take(s, 0, "Fiery Emancipation", "battlefield");
    dealDamage(s, cards, s.cards[chandra], { kind: "player", player: 1 }, 2);
    expect(s.players[1].life).toBe(40 - 6);
    take(s, 0, "Solphim, Mayhem Dominus", "battlefield");
    dealDamage(s, cards, s.cards[chandra], { kind: "player", player: 1 }, 1);
    expect(s.players[1].life).toBe(34 - 6);
    take(s, 0, "Dictate of the Twin Gods", "battlefield");
    // Source adverse : seul Dictate s'applique.
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    dealDamage(s, cards, s.cards[dragon], { kind: "player", player: 0 }, 3);
    expect(s.players[0].life).toBe(40 - 6);
  });

  it("Artist's Talent : niveau 2, sorts non-créature à {1} de moins ; niveau 3, +2 blessures aux adversaires", () => {
    let s = ready();
    const talent = take(s, 0, "Artist's Talent", "battlefield");
    red(s, 6);
    s = resolveAll(act(s, { type: "activate", player: 0, iid: talent, ability: abilityIndex(s, talent, "Niveau 2") }));
    s = resolveAll(act(s, { type: "activate", player: 0, iid: talent, ability: abilityIndex(s, talent, "Niveau 3") }));
    expect(s.cards[talent].classLevel).toBe(3);
    const abrade = take(s, 0, "Abrade", "hand");
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    s.players[0].manaPool.R = 1;
    s = act(s, { type: "cast", player: 0, iid: abrade, targets: [{ kind: "card", iid: elves }] });
    expect(s.players[0].manaPool.R).toBe(0);
    // Le déclenchement du niveau 1 (défausse facultative) : rien à défausser.
    s = resolveAll(s);
    expect(s.cards[elves].zone).toBe("graveyard");
    const pyro = take(s, 0, "Rodeo Pyromancers", "battlefield");
    dealDamage(s, cards, s.cards[pyro], { kind: "player", player: 1 }, 1);
    expect(s.players[1].life).toBe(40 - 3);
  });

  it("Past in Flames : les éphémères et rituels déjà au cimetière gagnent le flashback, puis sont exilés", () => {
    let s = ready();
    const pif = take(s, 0, "Past in Flames", "hand");
    const ritual = take(s, 0, "Seething Song", "graveyard");
    red(s, 4);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: pif }));
    expect(altModes(cards, s, 0, s.cards[ritual]).map((a) => a.key)).toContain("yardcast");
    // Past in Flames lui-même vient d'arriver au cimetière : pas de flashback donné, mais le sien ({4}{R}).
    expect(altModes(cards, s, 0, s.cards[pif]).map((a) => a.key)).toEqual(["flashback"]);
    red(s, 3);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ritual, mode: "yardcast" }));
    expect(s.players[0].manaPool.R).toBe(5);
    expect(s.cards[ritual].zone).toBe("exile");
  });

  it("Reverberate copie Abrade en gardant le mode choisi (détruire un artefact)", () => {
    let s = ready();
    const abrade = take(s, 0, "Abrade", "hand");
    const rev = take(s, 0, "Reverberate", "hand");
    const ring = take(s, 1, "Sol Ring", "battlefield");
    const ring2 = take(s, 1, "Goldspan Dragon", "battlefield");
    red(s, 4);
    s = act(s, { type: "cast", player: 0, iid: abrade, mode: "artifact", targets: [{ kind: "card", iid: ring }] });
    s = act(s, { type: "cast", player: 0, iid: rev, targets: [{ kind: "card", iid: abrade }] });
    s = act(s, { type: "pass", player: 0 });
    s = act(s, { type: "pass", player: 1 });
    // Nouvelle cible pour la copie : on garde (seul artefact).
    if (s.pending?.kind === "chooseMode") s = act(s, { type: "choose", player: 0, mode: 0 });
    s = resolveAll(s);
    expect(s.cards[ring]?.zone ?? "graveyard").toBe("graveyard");
    expect(s.cards[ring2].zone).toBe("battlefield");
  });

  it("Firebending Student : prouesse, puis maîtrise du feu égale à sa force jusqu'à la fin du combat", () => {
    let s = ready();
    const student = take(s, 0, "Firebending Student", "battlefield");
    const ritual = take(s, 0, "Pyretic Ritual", "hand");
    red(s, 2);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: ritual }));
    expect(power(cards, s, s.cards[student])).toBe(2);
    s.players[0].manaPool.R = 0;
    s = advanceTo(s, 0, "declareAttackers");
    s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: student, defender: 1 }] });
    s = resolveAll(s);
    expect(s.players[0].manaPool.R).toBe(2);
    s = act(s, { type: "pass", player: s.priority });
    while (s.step !== "combatDamage" && s.step !== "endCombat") {
      if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: 1, blocks: [] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.players[0].manaPool.R).toBe(2);
    s = advanceTo(s, 0, "main2");
    expect(s.players[0].manaPool.R).toBe(0);
  });

  it("Irencrag Feat : sept {R}, puis un seul sort de plus ce tour-ci", () => {
    let s = ready();
    const feat = take(s, 0, "Irencrag Feat", "hand");
    const a = take(s, 0, "Pyretic Ritual", "hand");
    const b = take(s, 0, "Seething Song", "hand");
    red(s, 4);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: feat }));
    expect(s.players[0].manaPool.R).toBe(7);
    expect(canCastNow(cards, s, 0, s.cards[a])).toBe(true);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: a }));
    expect(canCastNow(cards, s, 0, s.cards[b])).toBe(false);
  });

  it("Jaya's Immolating Inferno : rituel légendaire, seulement avec une créature ou un planeswalker légendaire", () => {
    const s = ready();
    const inferno = take(s, 0, "Jaya's Immolating Inferno", "hand");
    expect(canCastNow(cards, s, 0, s.cards[inferno])).toBe(false);
    take(s, 0, "Zuko, Exiled Prince", "battlefield");
    expect(canCastNow(cards, s, 0, s.cards[inferno])).toBe(true);
  });

  it("Banefire : X ≥ 5, ne peut pas être contrecarré", () => {
    let s = ready();
    const fire = take(s, 0, "Banefire", "hand");
    red(s, 6);
    s = act(s, { type: "cast", player: 0, iid: fire, x: 5, targets: [{ kind: "player", player: 1 }] });
    expect(cantBeCountered(cards, s, s.stack[s.stack.length - 1])).toBe(true);
    s = resolveAll(s);
    expect(s.players[1].life).toBe(35);
  });

  it("Urabrask : après trois éphémères ou rituels, il se transforme en The Great Work (chapitre I)", () => {
    let s = ready(3);
    const ura = take(s, 0, "Urabrask // The Great Work", "battlefield");
    for (const name of ["Pyretic Ritual", "Seething Song", "Desperate Ritual"]) {
      const iid = take(s, 0, name, "hand");
      red(s, 3);
      s = act(s, { type: "cast", player: 0, iid });
      if (s.pending?.kind === "yesNo") s = act(s, { type: "choose", player: 0, yes: false }); // greffe
      // Déclenchement d'Urabrask : 1 blessure à un adversaire.
      if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
      s = resolveAll(s);
    }
    expect(s.players[1].life).toBe(37);
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: ura, ability: abilityIndex(s, ura, "{R}") });
    s = resolveAll(s);
    expect(s.cards[ura].transformed).toBe(true);
    expect(cardData(cards, s.cards[ura]).name).toBe("The Great Work");
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.players[1].life).toBe(34);
    expect(s.cards[elves].zone).toBe("graveyard");
  });

  it("Wheel of Misfortune : le plus grand nombre blesse ceux qui l'ont choisi ; les autres que le plus petit refont leur main", () => {
    let s = ready();
    const wheel = take(s, 0, "Wheel of Misfortune", "hand");
    take(s, 1, "Lightning Bolt", "hand");
    red(s, 3);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: wheel }));
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 0 });
    s = act(s, { type: "choose", player: 1, mode: 5 });
    expect(s.players[1].life).toBe(35);
    expect(s.players[0].life).toBe(40);
    expect(s.players[1].hand.length).toBe(7);
    expect(s.players[0].hand.length).toBe(0);
  });

  it("Reforge the Soul : miracle quand c'est la première carte piochée du tour", () => {
    let s = ready();
    const reforge = take(s, 0, "Reforge the Soul", "library");
    s = advanceTo(s, 1, "main1");
    s = advanceTo(s, 0, "draw");
    s = resolveAll(s);
    expect(s.cards[reforge].zone).toBe("hand");
    expect(s.pending?.kind).toBe("yesNo");
    s.players[0].manaPool.R = 2;
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.stack.some((x) => x.iid === reforge)).toBe(true);
    s = resolveAll(s);
    expect(s.players[0].hand.length).toBe(7);
    expect(s.players[1].hand.length).toBe(7);
  });

  it("Dwarven Mine : dégagé avec trois autres Montagnes, et crée alors un Nain", () => {
    let s = ready();
    for (let i = 0; i < 3; i++) take(s, 0, "Mountain", "battlefield");
    const mine = take(s, 0, "Dwarven Mine", "hand");
    s = resolveAll(act(s, { type: "playLand", player: 0, iid: mine }));
    expect(s.cards[mine].tapped).toBe(false);
    expect(Object.values(s.cards).some((c) => c.name === "Dwarf" && c.controller === 0)).toBe(true);
  });

  it("Elemental Eruption : tempête, un Dragon Élémental par copie", () => {
    let s = ready();
    const a = take(s, 0, "Pyretic Ritual", "hand");
    const eruption = take(s, 0, "Elemental Eruption", "hand");
    red(s, 2);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: a }));
    red(s, 3);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: eruption }));
    const dragons = Object.values(s.cards).filter((c) => c.name === "Dragon Elemental" && c.controller === 0);
    expect(dragons.length).toBe(2);
    expect(toughness(cards, s, dragons[0])).toBe(4);
  });

  it("Doubling Cube double la réserve", () => {
    let s = ready();
    const cube = take(s, 0, "Doubling Cube", "battlefield");
    red(s, 5);
    s = act(s, { type: "activate", player: 0, iid: cube, ability: 0 });
    expect(s.players[0].manaPool.R).toBe(4);
  });

  it("Valakut : une Montagne arrive avec cinq autres → 3 blessures (facultatif)", () => {
    let s = ready();
    take(s, 0, "Valakut, the Molten Pinnacle", "battlefield");
    for (let i = 0; i < 5; i++) take(s, 0, "Mountain", "battlefield");
    const m = take(s, 0, "Mountain", "hand");
    s = act(s, { type: "playLand", player: 0, iid: m });
    expect(s.pending?.kind).toBe("triggerTargets");
    s = act(s, { type: "choose", player: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.players[1].life).toBe(37);
  });

  it("Maximum Carnage : les créatures adverses doivent attaquer un autre joueur que moi", () => {
    let s = ready(3);
    const saga = take(s, 0, "Maximum Carnage", "hand");
    red(s, 5);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: saga }));
    expect(s.carnage).toEqual([0]);
    const elves = take(s, 1, "Llanowar Elves", "battlefield");
    s = advanceTo(s, 1, "main1");
    s = advanceTo(s, 1, "declareAttackers");
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: [] })).toThrow();
    expect(() => act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: elves, defender: 0 }] })).toThrow();
    s = act(s, { type: "declareAttackers", player: 1, attacks: [{ attacker: elves, defender: 2 }] });
    expect(s.combat?.attacks.length).toBe(1);
  });

  it("Throne of Eldraine : quatre manas de la couleur choisie, seulement pour des sorts monocolores de cette couleur", () => {
    let s = ready();
    const throne = take(s, 0, "Throne of Eldraine", "hand");
    red(s, 5);
    s = resolveAll(act(s, { type: "cast", player: 0, iid: throne }));
    s = resolveAll(s);
    s = act(s, { type: "choose", player: 0, mode: 3 });
    s.cards[throne].sick = false;
    s = act(s, { type: "tapForMana", player: 0, iid: throne, color: "R" });
    expect(s.players[0].restricted).toEqual([{ color: "R", n: 4, only: "mono:R" }]);
    const song = take(s, 0, "Seething Song", "hand");
    s = resolveAll(act(s, { type: "cast", player: 0, iid: song }));
    expect(s.players[0].manaPool.R).toBe(5);
  });

  it("IA : avec l'emblème de Jaya, elle relance un sort depuis son cimetière", () => {
    const s = ready();
    s.players[0].emblems = ["jaya"];
    const abrade = take(s, 0, "Abrade", "graveyard");
    take(s, 1, "Sol Ring", "battlefield");
    red(s, 2);
    s.ai = [0];
    const actions = aiDecide(cards, s, 0, { budgetMs: 400 });
    expect(actions.some((a) => a.type === "cast" && a.iid === abrade && a.mode === "yardcast:artifact")).toBe(true);
  });
});
