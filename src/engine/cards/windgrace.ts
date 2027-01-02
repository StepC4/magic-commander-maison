// Cartes du deck « Lord Windgrace » (terrains, bracket 3, Archidekt).
// Règles ajoutées au moteur pour ces cartes : characteristics.ts (Grist créature hors du champ de bataille, Tom, Bert et William
// devenus artefact, imminence, octroi, Dryad of the Ilysian Grove), game/costs.ts (rappel donné par Six), game/stack.ts
// (imminence, octroi, mana de Tecutlan), game/actions.ts (rappel contrecarré), ops.ts (dragage de Life from the Loam).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type AltCost, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasKeyword, hasLandType, isArtifact, isCreature, isEnchantment, isLand, isPermanentCard, isPlaneswalker, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, autoPay, castWithoutPaying, newInstance } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, loseLife, log, mill, moveCard, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { alive, choose, make, onHost, self, spell, targetCard } from "./lib/base.ts";
import { copyTokens } from "./lib/actions.ts";
import { chosenTargets, legalTargets } from "./lib/chosenTargets.ts";
import { modalSpell } from "./lib/common.ts";
import { crew } from "./lib/keywords.ts";
import { explore } from "./lib/library.ts";
import { fixEtbController, reanimate } from "./lib/zones.ts";
import { discover } from "./electro.ts";

// ───────────────────────── Jetons ─────────────────────────

const CAT_WARRIOR = tokenDef("Cat Warrior", "Token Creature — Cat Warrior", 2, 2, ["G"], ["Forestwalk"]);
const INSECT_BG = tokenDef("Insect", "Token Creature — Insect", 1, 1, ["B", "G"]);
const INSECT_G = tokenDef("Insect", "Token Creature — Insect", 1, 1, ["G"]);
const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);
const SHAPESHIFTER = tokenDef("Shapeshifter", "Token Creature — Shapeshifter", 0, 0, [], ["Changeling", "Deathtouch"], "Changeling\nDeathtouch");
const TREEFOLK = tokenDef("Treefolk", "Token Creature — Treefolk", 3, 4, ["G"], ["Reach"]);
const TARMOGOYF = tokenDef("Tarmogoyf", "Token Creature — Lhurgoyf", 0, 1, ["G"], [], "Tarmogoyf's power is equal to the number of card types among cards in all graveyards and its toughness is equal to that number plus 1.");

// ───────────────────────── Aides ─────────────────────────

const landsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isLand(cardData(db, i)));
const yard = (db: CardDb, state: GameState, player: number, pred: (i: string) => boolean) => state.players[player].graveyard.filter(pred);
const yardLands = (db: CardDb, state: GameState, player: number) => yard(db, state, player, (i) => isLand(cardData(db, state.cards[i])));
const yardCreatures = (db: CardDb, state: GameState, player: number) => yard(db, state, player, (i) => isCreature(cardData(db, state.cards[i])));
const cname = (db: CardDb, state: GameState, iid: string) => cardData(db, state.cards[iid]).name;
const myLandfall: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;
const meEvent: TriggeredAbility["condition"] = (_db, _s, me, e) => e.iid === me.iid;
/** « Une ou plusieurs … » : la capacité ne se met qu'une fois sur la pile pour un même lot d'événements. */
const onceFor = (state: GameState, me: CardInstance, label: string) => !state.triggers.some((t) => t.source === me.iid && t.label.includes(label));

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"];
/** Nombre de types de carte parmi les cartes de tous les cimetières. */
function graveTypes(db: CardDb, state: GameState | null, players?: number[]): number {
  if (!state) return 0;
  const found = new Set<string>();
  for (const p of state.players) {
    if (players && !players.includes(p.id)) continue;
    for (const i of p.graveyard) {
      const front = cardData(db, state.cards[i]).typeLine.split(" // ")[0].split("—")[0];
      for (const t of CARD_TYPES) if (front.includes(t)) found.add(t);
    }
  }
  return found.size;
}
const goyf = (plusPower: number) => ({
  label: "Force = nombre de types de carte dans les cimetières",
  appliesTo: (_db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => me.iid === o.iid,
  power: (db: CardDb, state: GameState) => graveTypes(db, state) + plusPower,
  toughness: (db: CardDb, state: GameState) => graveTypes(db, state) + plusPower,
});
defineCard("Tarmogoyf", { complete: true, statics: [goyf(0)] });

// ───────────────────────── Commandant et planeswalkers ─────────────────────────

const loyalty = (label: string, n: number, resolve: ActivatedAbility["resolve"]): ActivatedAbility => ({ label, cost: { loyalty: n }, sorcery: true, resolve });

defineCard("Lord Windgrace", {
  complete: true,
  activated: [
    loyalty("+2 : défausse une carte puis pioche (une de plus si c'est un terrain)", 2, ({ state, controller }) => {
      const hand = state.players[controller].hand;
      if (hand.length) choose(state, controller, "Lord Windgrace : défausse une carte.", [...hand], 1, 1, "wgWindDiscard");
      else drawCards(state, controller, 1);
    }),
    loyalty("−3 : renvoie jusqu'à deux cartes de terrain de ton cimetière sur le champ de bataille", -3, ({ db, state, controller }) => {
      choose(state, controller, "Lord Windgrace : jusqu'à deux terrains à renvoyer.", yardLands(db, state, controller), 0, 2, "wgReturnLands");
    }),
    loyalty("−11 : détruit jusqu'à six permanents non-terrain, puis six Chats Guerriers 2/2", -11, ({ db, state, controller }) => {
      const opts = state.battlefield.filter((i) => !isLand(cardData(db, state.cards[i])));
      if (opts.length) choose(state, controller, "Lord Windgrace : jusqu'à six permanents non-terrain à détruire.", opts, 0, 6, "wgWindUlt");
      else make(state, controller, CAT_WARRIOR, 6);
    }),
  ],
});
defineChoice("wgWindDiscard", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  let land = false;
  if (iid && state.cards[iid]?.zone === "hand") {
    land = isLand(cardData(db, state.cards[iid]));
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
  }
  drawCards(state, player, land ? 2 : 1);
});
defineChoice("wgReturnLands", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) reanimate(db, state, i, player);
});
defineChoice("wgWindUlt", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) destroy(state, db, i);
  make(state, player, CAT_WARRIOR, 6);
});

/** Grist : « créez un Insecte puis meulez une carte ; si c'est un Insecte, loyauté +1 et recommencez ». */
function gristPlus(db: CardDb, state: GameState, player: number, source: string | undefined) {
  for (let guard = 0; guard < 100; guard++) {
    make(state, player, INSECT_BG, 1);
    const [top] = mill(state, player, 1);
    if (!top || !cardData(db, state.cards[top]).typeLine.includes("Insect")) return;
    if (source && state.cards[source]?.zone === "battlefield") addCounters(state, source, "loyalty", 1);
  }
}
defineCard("Grist, the Hunger Tide", {
  complete: true, // créature Insecte 1/1 hors du champ de bataille : characteristics.ts
  activated: [
    loyalty("+1 : un Insecte 1/1, puis meule une carte (recommence sur un Insecte)", 1, ({ db, state, controller, source }) => gristPlus(db, state, controller, source?.iid)),
    loyalty("−2 : sacrifie une créature pour détruire une créature ou un planeswalker", -2, ({ db, state, controller }) => {
      choose(state, controller, "Grist : sacrifie une créature ? (aucune = non)", battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid), 0, 1, "wgGristSac");
    }),
    loyalty("−5 : chaque adversaire perd autant de PV que de cartes de créature dans ton cimetière", -5, ({ db, state, controller }) => {
      const n = yardCreatures(db, state, controller).length;
      for (const p of state.players) if (!p.lost && isOpponent(state, controller, p.id)) loseLife(state, p.id, n);
    }),
  ],
});
defineChoice("wgGristSac", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "battlefield") return;
  sacrifice(state, iid);
  // Capacité réflexive : on choisit la cible une fois le sacrifice fait (les adversaires d'abord).
  const opts = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) || isPlaneswalker(cardData(db, state.cards[i])));
  opts.sort((a, b) => Number(state.cards[a].controller === player) - Number(state.cards[b].controller === player));
  choose(state, player, "Grist : détruis une créature ou un planeswalker.", opts, 1, 1, "wgDestroy");
});
defineChoice("wgDestroy", (db, state, _p, answer) => {
  for (const i of answer.iids ?? []) destroy(state, db, i);
});

/** Chaque joueur concerné choisit des permanents à sacrifier (dans l'ordre du tour), puis tous les sacrifices ont lieu ensemble. */
function eachSacrifices(db: CardDb, state: GameState, n: number, controller: number, who: string, todo?: number[], picked: string[] = []) {
  const order = todo ?? state.players.map((_, k) => (state.activePlayer + k) % state.players.length).filter((p) => !state.players[p].lost);
  while (order.length) {
    const p = order.shift()!;
    const opts = battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
    if (opts.length > n) {
      choose(state, p, `${who} : choisis ${n} créature${n > 1 ? "s" : ""} à sacrifier.`, opts, n, n, "wgEachSac", { n, controller, who, order, picked });
      return;
    }
    picked.push(...opts);
  }
  for (const i of picked) if (state.cards[i]?.zone === "battlefield") sacrifice(state, i);
}
defineChoice("wgEachSac", (db, state, _p, answer, data) => {
  eachSacrifices(db, state, data.n as number, data.controller as number, data.who as string, [...(data.order as number[])], [...(data.picked as string[]), ...(answer.iids ?? [])]);
});

const PERMANENT_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Land", "Planeswalker"];
/** Liliana −9 : chaque adversaire garde un permanent de chaque type et sacrifie le reste. */
function lilianaUlt(db: CardDb, state: GameState, todo: number[], k: number, kept: string[], doomed: string[]) {
  while (todo.length) {
    const p = todo[0];
    for (; k < PERMANENT_TYPES.length; k++) {
      const opts = battlefieldOf(state, p).filter((i) => cardData(db, i).typeLine.split(" // ")[0].includes(PERMANENT_TYPES[k])).map((i) => i.iid);
      if (opts.length > 1) {
        choose(state, p, `Liliana : choisis le permanent « ${PERMANENT_TYPES[k]} » que tu gardes.`, opts, 1, 1, "wgLiliKeep", { todo, k, kept, doomed });
        return;
      }
      kept.push(...opts);
    }
    doomed.push(...battlefieldOf(state, p).map((i) => i.iid).filter((i) => !kept.includes(i)));
    todo = todo.slice(1);
    k = 0;
  }
  for (const i of doomed) if (state.cards[i]?.zone === "battlefield") sacrifice(state, i);
}
defineChoice("wgLiliKeep", (db, state, _p, answer, data) => {
  lilianaUlt(db, state, data.todo as number[], (data.k as number) + 1, [...(data.kept as string[]), ...(answer.iids ?? [])], data.doomed as string[]);
});

defineCard("Liliana, Dreadhorde General", {
  complete: true,
  triggered: [{ label: "Une créature à toi meurt : pioche une carte", event: "dies", condition: (db, _s, me, e) => e.snapshot?.controller === me.controller && !!e.snapshot && isCreature(cardData(db, e.snapshot)), resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
  activated: [
    loyalty("+1 : un Zombie 2/2", 1, ({ state, controller }) => void make(state, controller, ZOMBIE, 1)),
    loyalty("−4 : chaque joueur sacrifie deux créatures", -4, ({ db, state, controller }) => eachSacrifices(db, state, 2, controller, "Liliana")),
    loyalty("−9 : chaque adversaire ne garde qu'un permanent de chaque type", -9, ({ db, state, controller }) => {
      lilianaUlt(db, state, state.players.filter((p) => !p.lost && isOpponent(state, controller, p.id)).map((p) => p.id), 0, [], []);
    }),
  ],
});

defineCard("Nissa of Shadowed Boughs", {
  complete: true,
  triggered: [{ label: "Atterrissage : un marqueur de loyauté", event: "landfall", condition: myLandfall, resolve: ({ state, source }) => void (alive(state, source?.iid) && addCounters(state, source!.iid, "loyalty", 1)) }],
  activated: [
    loyalty("+1 : dégage un terrain à toi, qui peut devenir un Élémental 3/3 (célérité, menace)", 1, ({ db, state, controller }) => {
      choose(state, controller, "Nissa : quel terrain dégager ?", landsOf(db, state, controller).map((i) => i.iid), 0, 1, "wgNissaLand");
    }),
    loyalty("−5 : mets une créature (main ou cimetière) sur le champ de bataille avec deux marqueurs +1/+1", -5, ({ db, state, controller }) => {
      const max = landsOf(db, state, controller).length;
      const opts = [...state.players[controller].hand, ...state.players[controller].graveyard].filter((i) => {
        const c = cardData(db, state.cards[i]);
        return isCreature(c) && c.cmc <= max;
      });
      choose(state, controller, `Nissa : une créature de valeur de mana ${max} ou moins (aucune = non).`, opts, 0, 1, "wgNissaPut");
    }),
  ],
});
defineChoice("wgNissaLand", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "battlefield") return;
  state.cards[iid].tapped = false;
  ask(state, { kind: "yesNo", player, prompt: `${state.cards[iid].name} devient-il un Élémental 3/3 avec la célérité et la menace jusqu'à la fin du tour ?`, key: "wgNissaAnimate", data: { iid } });
});
defineChoice("wgNissaAnimate", (_db, state, _p, answer, data) => {
  const inst = alive(state, data.iid as string);
  if (answer.yes && inst) inst.animated = { power: 3, toughness: 3, type: "Elemental", keywords: ["Haste", "Menace"] };
});
defineChoice("wgNissaPut", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid) return;
  const zone = state.cards[iid]?.zone;
  if (zone !== "hand" && zone !== "graveyard") return;
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  inst.controller = player;
  fixEtbController(state, iid, player);
  addCounters(state, iid, "+1/+1", 2);
  log(state, `${playerName(state, player)} met ${inst.name} sur le champ de bataille avec deux marqueurs +1/+1.`);
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Barrowgoyf", {
  complete: true,
  statics: [
    {
      label: "Force = types de carte dans les cimetières, endurance = ce nombre + 1",
      appliesTo: (_db, _s, me, o) => me.iid === o.iid,
      // « 1+* » : l'endurance imprimée vaut déjà 1.
      power: (db, state) => graveTypes(db, state),
      toughness: (db, state) => graveTypes(db, state),
    },
  ],
  triggered: [
    {
      label: "Blessures de combat à un joueur : tu peux meuler autant et garder une créature",
      event: "combatDamagePlayer",
      condition: meEvent,
      resolve: ({ state, controller, event }) => void ask(state, { kind: "yesNo", player: controller, prompt: `Barrowgoyf : meuler ${event.amount ?? 0} carte(s) ?`, key: "wgBarrow", data: { n: event.amount ?? 0 } }),
    },
  ],
});
defineChoice("wgBarrow", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const milled = mill(state, player, data.n as number);
  choose(state, player, "Barrowgoyf : une carte de créature parmi les cartes meulées à mettre en main ?", milled.filter((i) => state.cards[i]?.zone === "graveyard" && isCreature(cardData(db, state.cards[i]))), 0, 1, "wgToHand");
});
defineChoice("wgToHand", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    if (state.cards[i]?.zone !== "graveyard") continue;
    moveCard(state, i, "hand");
    log(state, `${playerName(state, player)} met ${state.cards[i].name} dans sa main.`);
  }
});

defineCard("Blossoming Tortoise", {
  complete: true, // la réduction des capacités des terrains : extra.ts (setActivationCostHook)
  triggered: (["etb", "attacks"] as const).map((event): TriggeredAbility => ({
    label: "Meule trois cartes puis renvoie un terrain de ton cimetière engagé",
    event,
    condition: meEvent,
    resolve: ({ db, state, controller }) => {
      mill(state, controller, 3);
      choose(state, controller, "Blossoming Tortoise : quel terrain renvoyer sur le champ de bataille engagé ?", yardLands(db, state, controller), 1, 1, "wgTortoise");
    },
  })),
});
defineChoice("wgTortoise", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) reanimate(db, state, i, player, { tapped: true });
});

defineCard("Captain Kathryn Janeway", {
  complete: true, // le terrain supplémentaire est lu dans son texte (game/lands.ts : landLimit)
  triggered: [
    {
      label: "Une de tes créatures arrive : elle explore",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, event }) => void (event.iid && explore(db, state, event.iid)),
    },
  ],
});

defineCard("Disa the Restless", {
  complete: true,
  triggered: [
    {
      label: "Une carte Lhurgoyf de permanent va dans ton cimetière : elle arrive sur le champ de bataille",
      event: "toGraveyard",
      condition: (db, state, me, e) => e.player === me.controller && e.from !== "battlefield" && !!e.iid && !!state.cards[e.iid] && isPermanentCard(cardData(db, state.cards[e.iid])) && cardData(db, state.cards[e.iid]).typeLine.includes("Lhurgoyf"),
      resolve: ({ db, state, controller, event }) => void reanimate(db, state, event.iid, controller),
    },
    {
      label: "Tes créatures blessent un joueur au combat : un Tarmogoyf",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && !state.triggers.some((t) => t.source === me.iid && t.label.includes("un Tarmogoyf") && (t.data?.event as { defender?: number; player?: number } | undefined)?.player === e.player),
      resolve: ({ state, controller }) => void createToken(state, controller, TARMOGOYF, 1),
    },
  ],
});

defineCard("Dread Presence", {
  complete: true,
  triggered: [
    {
      label: "Un Marais à toi arrive : pioche et perds 1 PV, ou 2 blessures et gagne 2 PV",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && hasLandType(db, state, state.cards[e.iid], "Swamp"),
      resolve: ({ state, controller, source }) => void ask(state, { kind: "chooseMode", player: controller, prompt: "Dread Presence : quel effet ?", modes: ["Piocher une carte et perdre 1 PV", "2 blessures à n'importe quelle cible et gagner 2 PV"], key: "wgDread", data: { source: source?.iid } }),
    },
  ],
});
/** « N'importe quelle cible », choisie à la résolution : joueurs, puis créatures et planeswalkers. */
function anyTargets(db: CardDb, state: GameState, player: number): { t: Target; label: string }[] {
  const out: { t: Target; label: string }[] = state.players.filter((p) => !p.lost).map((p) => ({ t: { kind: "player", player: p.id }, label: p.name }));
  for (const i of state.battlefield) {
    const c = cardData(db, state.cards[i]);
    if ((isCreature(c) || isPlaneswalker(c)) && !(state.cards[i].controller !== player && hasKeyword(db, state, state.cards[i], "Hexproof"))) out.push({ t: { kind: "card", iid: i }, label: `${state.cards[i].name} (${playerName(state, state.cards[i].controller)})` });
  }
  // Les adversaires d'abord : c'est le choix le plus probable.
  const mine = (t: Target) => (t.kind === "player" ? !isOpponent(state, player, t.player) : t.kind === "card" && state.cards[t.iid].controller === player);
  return out.sort((a, b) => Number(mine(a.t)) - Number(mine(b.t)));
}
defineChoice("wgDread", (db, state, player, answer, data) => {
  if ((answer.mode ?? 0) === 0) {
    drawCards(state, player, 1);
    loseLife(state, player, 1);
    return;
  }
  const opts = anyTargets(db, state, player);
  ask(state, { kind: "chooseMode", player, prompt: "Dread Presence : 2 blessures à quelle cible ?", modes: opts.map((o) => o.label), key: "wgDreadHit", data: { source: data.source, targets: opts.map((o) => o.t) } });
});
defineChoice("wgDreadHit", (db, state, player, answer, data) => {
  const t = (data.targets as Target[])[answer.mode ?? 0];
  if (t) dealDamage(state, db, state.cards[data.source as string] ?? null, t, 2);
  gainLife(state, player, 2);
});

defineCard("Dryad of the Ilysian Grove", { complete: true }); // terrain en plus : texte ; tous les types : characteristics.ts

defineCard("Emeritus of Abundance // Regrowth", {
  complete: true,
  etb: { prepared: true },
  activated: [
    {
      label: "Préparé : lancer une copie de Regrowth",
      cost: { mana: "{1}{G}" },
      sorcery: true,
      immediate: true,
      restriction: (_db, state, inst) => (!inst.prepared ? "Cette créature n'est pas préparée." : state.players[inst.controller].graveyard.length ? null : "Ton cimetière est vide."),
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        source.prepared = false;
        castRegrowth(db, state, controller);
      },
    },
  ],
  triggered: [
    {
      label: "Attaque avec huit terrains : redevient préparé",
      event: "attacks",
      condition: (db, state, me, e) => e.iid === me.iid && landsOf(db, state, me.controller).length >= 8,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) me.prepared = true;
      },
    },
  ],
});
const YOUR_CARD: TargetSpec = { kind: "yourGraveyardCard", label: "Cible : une carte de ton cimetière" };
spell("Regrowth", {
  targets: [YOUR_CARD],
  summary: "Renvoie une carte de ton cimetière dans ta main.",
  resolve: ({ state, targets }) => {
    const iid = targetCard(targets[0]);
    if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
  },
});
/** La copie du sort de préparation : lancée (coût déjà payé), elle cesse d'exister en quittant la pile. */
function castRegrowth(db: CardDb, state: GameState, player: number) {
  const iid = `t${state.nextId++}`;
  const card = { id: "regrowth-copy", name: "Regrowth", manaCost: "{1}{G}", cmc: 2, typeLine: "Sorcery", oracleText: "Return target card from your graveyard to your hand.", colors: ["G" as const], colorIdentity: ["G" as const], keywords: [], layout: "copy" };
  state.cards[iid] = { ...newInstance(iid, "Regrowth", player, "exile", false), isToken: true, token: card as never };
  state.players[player].exile.push(iid);
  if (!castWithoutPaying(db, state, player, iid)) {
    state.players[player].exile = state.players[player].exile.filter((i) => i !== iid);
    delete state.cards[iid];
  }
}

defineCard("Gladiolus Amicitia", {
  complete: true,
  triggered: [
    { label: "Arrive : cherche un terrain, qui arrive engagé", event: "etb", condition: meEvent, resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isLand, { to: "battlefield", tapped: true, prompt: "Gladiolus : choisis un terrain." }) },
    {
      label: "Atterrissage : une autre de tes créatures gagne +2/+2 et le piétinement",
      event: "landfall",
      condition: myLandfall,
      resolve: ({ db, state, controller, source }) => {
        const opts = battlefieldOf(state, controller).filter((i) => i.iid !== source?.iid && isCreature(cardData(db, i)));
        opts.sort((a, b) => power(db, state, b) - power(db, state, a));
        choose(state, controller, "Gladiolus : quelle créature gagne +2/+2 et le piétinement ?", opts.map((i) => i.iid), 1, 1, "wgGladio");
      },
    },
  ],
});
defineChoice("wgGladio", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) {
    pump(state, i, 2, 2);
    grantUntilEndOfTurn(state, i, "Trample");
  }
});

defineCard("Six", {
  complete: true, // le rappel des cartes de permanent pendant ton tour : game/costs.ts
  triggered: [
    {
      label: "Attaque : meule trois cartes, tu peux garder un terrain",
      event: "attacks",
      condition: meEvent,
      resolve: ({ db, state, controller }) => {
        const milled = mill(state, controller, 3);
        choose(state, controller, "Six : un terrain parmi les cartes meulées à mettre en main ?", milled.filter((i) => state.cards[i]?.zone === "graveyard" && isLand(cardData(db, state.cards[i]))), 0, 1, "wgToHand");
      },
    },
  ],
});

defineCard("Springheart Nantuko", {
  complete: true,
  spell: { targets: [], summary: "Octroi {1}{G} : enchante une créature (+1/+1).", alt: [{ key: "bestow", label: "Octroi {1}{G} (aura sur une créature)", cost: "{1}{G}", targets: [{ kind: "creature", label: "Cible : une créature" }] }], resolve: () => undefined },
  // « La créature enchantée gagne +1/+1 » est lu par le compilateur.
  triggered: [
    {
      label: "Atterrissage : copie la créature enchantée en payant {1}{G}, sinon un Insecte 1/1",
      event: "landfall",
      condition: myLandfall,
      resolve: ({ state, controller, source }) => {
        const host = source?.attachedTo ? state.cards[source.attachedTo] : undefined;
        if (host && host.zone === "battlefield" && host.controller === controller) ask(state, { kind: "yesNo", player: controller, prompt: `Springheart Nantuko : payer {1}{G} pour copier ${host.name} ?`, key: "wgNantuko", data: { iid: host.iid } });
        else make(state, controller, INSECT_G, 1);
      },
    },
  ],
});
defineChoice("wgNantuko", (db, state, player, answer, data) => {
  const host = alive(state, data.iid as string);
  if (answer.yes && host && autoPay(db, state, player, "{1}{G}")) copyTokens(db, state, player, host, 1);
  else make(state, player, INSECT_G, 1);
});

/** Nombre de terrains de noms différents. */
const landNames = (db: CardDb, state: GameState, player: number) => new Set(landsOf(db, state, player).map((i) => cardData(db, i).name)).size;
defineCard("Survey Mechan", {
  complete: true,
  activated: [
    {
      label: "Sacrifice : 3 blessures à une cible, un joueur pioche trois cartes et gagne 3 PV",
      cost: { mana: "{10}", sacrificeSelf: true },
      costFor: (db, state, inst) => ({ mana: `{${Math.max(0, 10 - landNames(db, state, inst.controller))}}`, sacrificeSelf: true }),
      targets: [{ kind: "any", label: "Cible des blessures" }, { kind: "player", label: "Joueur qui pioche" }],
      resolve: ({ db, state, source, targets }) => {
        dealDamage(state, db, source ?? null, targets[0], 3);
        if (targets[1]?.kind === "player") {
          drawCards(state, targets[1].player, 3);
          gainLife(state, targets[1].player, 3);
        }
      },
    },
  ],
});

defineCard("The Gitrog Monster", {
  complete: true,
  triggered: [
    {
      label: "Entretien : sacrifie-le sauf si tu sacrifies un terrain",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const lands = landsOf(db, state, controller).map((i) => i.iid);
        if (lands.length) choose(state, controller, "The Gitrog Monster : quel terrain sacrifier ? (aucun = sacrifier le Gitrog)", lands, 0, 1, "wgGitrog", { iid: me.iid });
        else sacrifice(state, me.iid);
      },
    },
    {
      label: "Des terrains vont dans ton cimetière : pioche une carte",
      event: "toGraveyard",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isLand(cardData(db, state.cards[e.iid])) && onceFor(state, me, "Des terrains vont dans ton cimetière"),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});
defineChoice("wgGitrog", (_db, state, _p, answer, data) => {
  const land = answer.iids?.[0];
  if (land && state.cards[land]?.zone === "battlefield") sacrifice(state, land);
  else if (state.cards[data.iid as string]?.zone === "battlefield") sacrifice(state, data.iid as string);
});

defineCard("Tom, Bert, and William", {
  complete: true,
  activated: [
    {
      label: "Sacrifie une autre créature : pioche autant que sa force, puis défausse une carte",
      cost: { mana: "{1}", sacrifice: { n: 1, label: "une autre créature", filter: (db, _s, i, source) => i.iid !== source?.iid && isCreature(cardData(db, i)) } },
      resolve: ({ state, controller, item }) => {
        const n = (item.data?.costPower as number[] | number | undefined) ?? 0;
        drawCards(state, controller, Math.max(0, Array.isArray(n) ? (n[0] ?? 0) : n));
        const hand = state.players[controller].hand;
        if (hand.length) choose(state, controller, "Tom, Bert, and William : défausse une carte.", [...hand], 1, 1, "wgDiscard");
      },
    },
  ],
  triggered: [
    {
      label: "Meurt en tant que créature : revient comme artefact",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => e.iid === me.iid && !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ db, state, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        if (me?.zone !== "graveyard") return;
        const back = reanimate(db, state, me.iid, me.owner);
        if (back) back.artifactOnly = true;
      },
    },
  ],
});
defineChoice("wgDiscard", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    if (state.cards[i]?.zone !== "hand") continue;
    moveCard(state, i, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[i].name}.`);
  }
});

defineCard("Overlord of the Balemurk", {
  complete: true,
  spell: { targets: [], summary: "Imminence 5 — {1}{B}.", alt: [{ key: "impending", label: "Imminence {1}{B} (cinq marqueurs « temps »)", cost: "{1}{B}", targets: [] }], resolve: () => undefined },
  triggered: [
    ...(["etb", "attacks"] as const).map((event): TriggeredAbility => ({
      label: "Meule quatre cartes, puis tu peux reprendre une créature non-Avatar ou un planeswalker",
      event,
      condition: meEvent,
      resolve: ({ db, state, controller }) => {
        mill(state, controller, 4);
        const opts = yard(db, state, controller, (i) => {
          const c = cardData(db, state.cards[i]);
          return (isCreature(c) && !c.typeLine.includes("Avatar")) || isPlaneswalker(c);
        });
        choose(state, controller, "Overlord of the Balemurk : reprendre quelle carte ? (aucune = non)", opts, 0, 1, "wgToHand");
      },
    })),
    {
      label: "Imminence : retire un marqueur « temps »",
      event: "endStep",
      condition: (_db, _s, me, e) => !!me.impending && (me.counters.time ?? 0) > 0 && e.player === me.controller,
      resolve: ({ state, source }) => void (alive(state, source?.iid) && addCounters(state, source!.iid, "time", -1, true)),
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell(
  "Blasphemous Edict",
  {
    targets: [],
    summary: "Chaque joueur sacrifie treize créatures.",
    alt: [{ key: "cheap", label: "Payer {B} (treize créatures ou plus)", cost: "{B}", targets: [], available: (db, state) => state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i]))).length >= 13 }],
    resolve: ({ db, state, controller }) => eachSacrifices(db, state, 13, controller, "Blasphemous Edict"),
  },
);

const destroyArtifact: TargetSpec = { kind: "artifact", label: "Cible : un artefact" };
spell(
  "Rakdos Charm",
  modalSpell({
    cost: "{B}{R}",
    instant: true,
    pick: 1,
    summary: "Exile un cimetière ; détruis un artefact ; ou chaque créature inflige 1 blessure à son contrôleur.",
    modes: [
      {
        name: "Exiler le cimetière d'un joueur",
        targets: [{ kind: "player", label: "Cible : un joueur" }],
        run: ({ state }, t) => {
          if (t[0]?.kind !== "player") return;
          for (const i of [...state.players[t[0].player].graveyard]) moveCard(state, i, "exile");
          log(state, `Le cimetière de ${playerName(state, t[0].player)} est exilé.`);
        },
      },
      { name: "Détruire un artefact", targets: [destroyArtifact], run: ({ db, state }, t) => void (targetCard(t[0]) && destroy(state, db, targetCard(t[0])!)) },
      {
        name: "Chaque créature inflige 1 blessure à son contrôleur",
        targets: [],
        run: ({ db, state }) => {
          for (const i of [...state.battlefield]) {
            const c = state.cards[i];
            if (isCreature(cardData(db, c))) dealDamage(state, db, c, { kind: "player", player: c.controller }, 1);
          }
        },
      },
    ],
  }),
);

spell(
  "Witherbloom Command",
  modalSpell({
    cost: "{B}{G}",
    pick: 2,
    summary: "Choisis deux : meule trois cartes et reprends un terrain ; détruis un permanent non-créature non-terrain (VM ≤ 2) ; -3/-1 ; un adversaire perd 2 PV.",
    modes: [
      {
        name: "Un joueur meule trois cartes, puis tu reprends un terrain",
        targets: [{ kind: "player", label: "Cible : le joueur qui meule" }],
        run: ({ db, state, controller }, t) => {
          if (t[0]?.kind === "player") mill(state, t[0].player, 3);
          choose(state, controller, "Witherbloom Command : quel terrain reprendre en main ?", yardLands(db, state, controller), 1, 1, "wgToHand");
        },
      },
      {
        name: "Détruire un permanent non-créature, non-terrain de VM 2 ou moins",
        targets: [{ kind: "nonlandPermanent", label: "Cible : non-créature, non-terrain (VM ≤ 2)", where: (state, db, iid) => { const c = cardData(db, state.cards[iid]); return !isCreature(c) && c.cmc <= 2; } }],
        run: ({ db, state }, t) => void (targetCard(t[0]) && destroy(state, db, targetCard(t[0])!)),
      },
      {
        name: "Une créature gagne -3/-1",
        targets: [{ kind: "creature", label: "Cible : la créature qui gagne -3/-1" }],
        run: ({ state }, t) => void (targetCard(t[0]) && pump(state, targetCard(t[0])!, -3, -1)),
      },
      {
        name: "Un adversaire perd 2 PV et tu en gagnes 2",
        targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
        run: ({ state, controller }, t) => {
          if (t[0]?.kind === "player") loseLife(state, t[0].player, 2);
          gainLife(state, controller, 2);
        },
      },
    ],
  }),
);

defineCard("Smuggler's Surprise", { complete: true, spell: surprise() });
function surprise(): SpellScript {
  const sp = modalSpell({
    cost: "{G}",
    pick: "any",
    instant: true,
    costOf: (combo) => {
      const generic = combo.reduce((n, m) => n + [2, 4, 1][m], 0);
      return `{${generic}}${combo.includes(1) ? "{G}{G}" : "{G}"}`;
    },
    summary: "Spree : {2} meule quatre cartes et en reprendre deux ; {4}{G} mets deux créatures de ta main en jeu ; {1} tes grosses créatures gagnent la défense talismanique et l'indestructibilité.",
    modes: [
      {
        name: "meuler quatre cartes et reprendre jusqu'à deux créatures ou terrains",
        targets: [],
        run: ({ db, state, controller }) => {
          const milled = mill(state, controller, 4).filter((i) => {
            const c = cardData(db, state.cards[i]);
            return state.cards[i].zone === "graveyard" && (isCreature(c) || isLand(c));
          });
          choose(state, controller, "Smuggler's Surprise : jusqu'à deux créatures ou terrains à prendre en main.", milled, 0, 2, "wgToHand");
        },
      },
      {
        name: "mettre jusqu'à deux créatures de ta main sur le champ de bataille",
        targets: [],
        run: ({ db, state, controller }) => choose(state, controller, "Smuggler's Surprise : jusqu'à deux créatures de ta main.", state.players[controller].hand.filter((i) => isCreature(cardData(db, state.cards[i]))), 0, 2, "wgPutHand"),
      },
      {
        name: "créatures de force 4 ou plus : défense talismanique et indestructibilité",
        targets: [],
        run: ({ db, state, controller }) => {
          for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c)) && power(db, state, c) >= 4) grantUntilEndOfTurn(state, c.iid, "Hexproof", "Indestructible");
        },
      },
    ],
  });
  return { targets: sp.targets, summary: sp.summary, resolve: sp.resolve, modal: sp.modal, alt: sp.alt, baseCost: sp.baseCost };
}
defineChoice("wgPutHand", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    if (state.cards[i]?.zone !== "hand") continue;
    moveCard(state, i, "battlefield");
    state.cards[i].controller = player;
    applyEtbRules(db, state, i, 0);
  }
});

spell("Formless Genesis", {
  targets: [],
  summary: "Un jeton Métamorphe X/X (changelin, contact mortel), X = terrains dans ton cimetière. Rappel.",
  alt: [
    {
      key: "retrace",
      label: "Rappel : depuis le cimetière, en défaussant un terrain",
      cost: "{2}{G}",
      targets: [],
      fromGraveyard: true,
      retrace: true,
      additional: { label: "une carte de terrain", zone: "hand", discard: true, filter: (db, _s, i) => isLand(cardData(db, i)) },
    } satisfies AltCost,
  ],
  resolve: ({ db, state, controller }) => {
    const x = yardLands(db, state, controller).length;
    for (const i of createToken(state, controller, SHAPESHIFTER, 1)) state.cards[i].baseXY = x;
    log(state, `Formless Genesis : un Métamorphe ${x}/${x}.`);
  },
});

const LOAM = chosenTargets({ key: "wgLoam", name: "Life from the Loam", spec: { kind: "yourGraveyardCard", label: "Cible : un terrain de ton cimetière", where: (st, d, i) => isLand(cardData(d, st.cards[i])) }, count: () => ({ min: 0, max: 3 }), label: () => "jusqu'à trois terrains de ton cimetière à reprendre" });
spell("Life from the Loam", {
  targets: [],
  ...LOAM,
  summary: "Renvoie jusqu'à trois terrains ciblés de ton cimetière dans ta main. Dragage 3.",
  resolve: ({ db, state, controller, item }) => {
    for (const iid of legalTargets(db, state, controller, item, LOAM.anyTargets)) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
  },
});

const FORCE = chosenTargets({ key: "wgForce", name: "Force of Vigor", spec: { kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }, count: () => ({ min: 0, max: 2 }), label: () => "jusqu'à deux artefacts et/ou enchantements à détruire" });
spell("Force of Vigor", {
  targets: [],
  ...FORCE,
  summary: "Détruit jusqu'à deux artefacts et/ou enchantements ciblés.",
  alt: [
    {
      key: "pitch",
      label: "Exiler une carte verte de ta main (hors de ton tour)",
      cost: "",
      targets: [],
      ...FORCE,
      instant: true,
      available: (_db, state, player) => state.activePlayer !== player,
      additional: { label: "une autre carte verte de ta main", zone: "hand", filter: (db, _s, i, s) => i.iid !== s.iid && cardData(db, i).colors.includes("G") },
    },
  ],
  resolve: ({ db, state, controller, item }) => {
    for (const iid of legalTargets(db, state, controller, item, FORCE.anyTargets)) if (alive(state, iid)) destroy(state, db, iid);
  },
});

spell("Fell the Profane // Fell Mire", {
  targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
  summary: "Détruit une créature ou un planeswalker (ou joue le terrain Fell Mire).",
  resolve: ({ db, state, targets }) => void (targetCard(targets[0]) && destroy(state, db, targetCard(targets[0])!)),
});

const artEnch: TargetSpec = { kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" };
const exileTarget = (state: GameState, t: Target | undefined) => {
  const iid = targetCard(t);
  if (iid && state.cards[iid]?.zone === "battlefield") {
    log(state, `${state.cards[iid].name} est exilé.`);
    moveCard(state, iid, "exile");
  }
};
spell("Tear Asunder", {
  targets: [artEnch],
  summary: "Exile un artefact ou un enchantement ; kické : un permanent non-terrain.",
  alt: [{ key: "kicked", label: "Avec kicker {1}{B} (un permanent non-terrain)", cost: "{2}{B}{G}", instant: true, targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }], resolve: ({ state, targets }) => exileTarget(state, targets[0]) }],
  resolve: ({ state, targets }) => exileTarget(state, targets[0]),
});

spell("Planar Engineering", {
  targets: [],
  summary: "Sacrifie deux terrains, puis cherche quatre terrains de base qui arrivent engagés.",
  resolve: ({ db, state, controller }) => {
    const lands = landsOf(db, state, controller).map((i) => i.iid);
    if (lands.length) choose(state, controller, "Planar Engineering : sacrifie deux terrains.", lands, 2, 2, "wgPlanar");
    else searchBasics(db, state, controller);
  },
});
const searchBasics = (db: CardDb, state: GameState, player: number) => searchLibrary(db, state, player, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, max: 4, prompt: "Jusqu'à quatre terrains de base." });
defineChoice("wgPlanar", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) sacrifice(state, i);
  searchBasics(db, state, player);
});

spell("Realms Uncharted", {
  targets: [],
  summary: "Cherche jusqu'à quatre terrains de noms différents ; un adversaire en met deux au cimetière.",
  resolve: ({ db, state, controller }) => {
    state.events.push({ kind: "search", player: controller });
    const lands = state.players[controller].library.filter((i) => isLand(cardData(db, state.cards[i])));
    if (lands.length) choose(state, controller, "Realms Uncharted : jusqu'à quatre terrains de noms différents.", lands, 0, 4, "wgRealms", { caster: controller });
    else shuffle(state, state.players[controller].library);
  },
});
defineChoice("wgRealms", (db, state, player, answer) => {
  const names = new Set<string>();
  const picked = (answer.iids ?? []).filter((i) => {
    const n = cname(db, state, i);
    return names.has(n) ? false : !!names.add(n);
  });
  const opp = state.players.find((p) => !p.lost && isOpponent(state, player, p.id))?.id;
  log(state, `Realms Uncharted révèle ${picked.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
  if (opp !== undefined && picked.length > 2) choose(state, opp, "Realms Uncharted : choisis les deux terrains qui vont au cimetière.", picked, 2, 2, "wgRealmsOpp", { caster: player, picked });
  else realmsFinish(state, player, picked, picked);
});
defineChoice("wgRealmsOpp", (_db, state, _p, answer, data) => realmsFinish(state, data.caster as number, data.picked as string[], answer.iids ?? []));
function realmsFinish(state: GameState, player: number, picked: string[], toYard: string[]) {
  for (const i of picked) if (state.cards[i]?.zone === "library") moveCard(state, i, toYard.includes(i) ? "graveyard" : "hand");
  shuffle(state, state.players[player].library);
}

spell("Traverse the Ulvenwald", {
  targets: [],
  summary: "Cherche un terrain de base ; délire : une créature ou un terrain.",
  resolve: ({ db, state, controller }) => {
    const delirium = graveTypes(db, state, [controller]) >= 4;
    searchLibrary(db, state, controller, (c) => (delirium ? isCreature(c) || isLand(c) : isLand(c) && c.typeLine.includes("Basic")), { to: "hand", reveal: true, prompt: delirium ? "Traverse the Ulvenwald : une créature ou un terrain." : "Traverse the Ulvenwald : un terrain de base." });
  },
});

// ───────────────────────── Artefacts, enchantements, terrains ─────────────────────────

defineCard("Cauldron of Essence", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi meurt : chaque adversaire perd 1 PV et tu gagnes 1 PV",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller }) => {
        for (const p of state.players) if (!p.lost && isOpponent(state, controller, p.id)) loseLife(state, p.id, 1);
        gainLife(state, controller, 1);
      },
    },
  ],
  activated: [
    {
      label: "Sacrifie une créature : renvoie une créature de ton cimetière",
      cost: { mana: "{1}{B}{G}", tap: true, sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      sorcery: true,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => void reanimate(db, state, targetCard(targets[0]), controller),
    },
  ],
});

defineCard("Crucible of Worlds", {
  complete: true,
  statics: [{ label: "Jouer des terrains depuis ton cimetière", appliesTo: (db, _s, me, o) => o.zone === "graveyard" && o.owner === me.controller && isLand(cardData(db, o)), landFromGraveyard: true }],
});

defineCard("Sapling Nursery", {
  complete: true,
  selfReduction: (db, state, player) => battlefieldOf(state, player).filter((i) => isLand(cardData(db, i)) && hasLandType(db, state, i, "Forest")).length,
  triggered: [{ label: "Atterrissage : un Sylvin 3/4 avec la portée", event: "landfall", condition: myLandfall, resolve: ({ state, controller }) => void make(state, controller, TREEFOLK, 1) }],
  activated: [
    {
      label: "Exile cet enchantement : tes Sylvins et Forêts gagnent l'indestructibilité",
      cost: { mana: "{1}{G}", exileSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (hasLandType(db, state, c, "Forest") || cardData(db, c).typeLine.includes("Treefolk")) grantUntilEndOfTurn(state, c.iid, "Indestructible");
      },
    },
  ],
});

defineCard("Tarmogoyf Nest", {
  complete: true,
  statics: [
    {
      label: "Le terrain enchanté peut créer des Tarmogoyfs",
      appliesTo: onHost,
      activated: [{ label: "{1}{G}, {T} : un jeton Tarmogoyf", cost: { mana: "{1}{G}", tap: true }, resolve: ({ state, controller }) => void createToken(state, controller, TARMOGOYF, 1) }],
    },
  ],
});

defineCard("Valakut Exploration", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : exile la carte du dessus, jouable tant qu'elle reste exilée",
      event: "landfall",
      condition: myLandfall,
      resolve: ({ state, controller, source }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        state.cards[top].playable = { player: controller };
        state.cards[top].valakutBy = source?.iid;
        log(state, `Valakut Exploration exile ${state.cards[top].name}.`);
      },
    },
    {
      label: "Étape de fin : les cartes exilées vont au cimetière et blessent les adversaires",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && Object.values(state.cards).some((c) => c.zone === "exile" && c.valakutBy === me.iid),
      resolve: ({ db, state, controller, source }) => {
        const cards = Object.values(state.cards).filter((c) => c.zone === "exile" && c.valakutBy === source?.iid);
        for (const c of cards) moveCard(state, c.iid, "graveyard");
        for (const p of state.players) if (!p.lost && isOpponent(state, controller, p.id)) dealDamage(state, db, source ?? null, { kind: "player", player: p.id }, cards.length);
      },
    },
  ],
});

defineCard("Hedge Shredder", {
  complete: true,
  activated: [crew(1, { power: 5, toughness: 5, type: "", keywords: [], artifact: true })],
  triggered: [
    { label: "Attaque : tu peux meuler deux cartes", event: "attacks", condition: meEvent, resolve: ({ state, controller }) => void ask(state, { kind: "yesNo", player: controller, prompt: "Hedge Shredder : meuler deux cartes ?", key: "wgShred", data: {} }) },
    {
      label: "Un terrain va de ta bibliothèque au cimetière : il arrive engagé",
      event: "toGraveyard",
      condition: (db, state, me, e) => e.player === me.controller && e.from === "library" && !!e.iid && !!state.cards[e.iid] && isLand(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, event }) => void reanimate(db, state, event.iid, controller, { tapped: true }),
    },
  ],
});
defineChoice("wgShred", (_db, state, player, answer) => {
  if (answer.yes) mill(state, player, 2);
});

defineCard("Demolition Field", {
  complete: true,
  activated: [
    {
      label: "Sacrifice : détruis un terrain non-base adverse, puis chacun cherche un terrain de base",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      targets: [{ kind: "nonbasicLandOpponent", label: "Cible : un terrain non-base adverse" }],
      resolve: ({ db, state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        const land = alive(state, iid);
        const owner = land?.controller;
        if (land) destroy(state, db, land.iid);
        const basic = (p: number) => searchLibrary(db, state, p, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", prompt: "Demolition Field : un terrain de base ?" });
        if (owner !== undefined) basic(owner);
        basic(controller);
      },
    },
  ],
});

// Brass's Tunnel-Grinder // Tecutlan, the Searing Rift
defineCard("Brass's Tunnel-Grinder // Tecutlan, the Searing Rift", {
  complete: true,
  triggered: [
    {
      label: "Arrive : défausse des cartes puis pioches-en autant plus une",
      event: "etb",
      condition: meEvent,
      resolve: ({ state, controller }) => {
        const hand = [...state.players[controller].hand];
        if (hand.length) choose(state, controller, "Brass's Tunnel-Grinder : défausse autant de cartes que tu veux.", hand, 0, hand.length, "wgGrinder");
        else drawCards(state, controller, 1);
      },
    },
    {
      label: "Étape de fin : marqueur de forage si tu es descendu (trois : transformation)",
      event: "endStep",
      condition: (_db, state, me, e) => !me.transformed && e.player === me.controller && state.players[me.controller].descended === state.turn,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "bore", 1);
        if ((me.counters.bore ?? 0) >= 3) {
          addCounters(state, me.iid, "bore", -me.counters.bore, true);
          me.transformed = true;
          log(state, `Brass's Tunnel-Grinder se transforme en Tecutlan, the Searing Rift.`);
        }
      },
    },
    {
      label: "Sort de permanent payé avec le mana de Tecutlan : découverte",
      event: "cast",
      condition: (db, state, me, e) => !!me.transformed && !!e.discover && e.player === me.controller && !!e.iid && isPermanentCard(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, event }) => discover(db, state, controller, cardData(db, state.cards[event.iid!]).cmc, "Tecutlan"),
    },
  ],
});
defineChoice("wgGrinder", (_db, state, player, answer) => {
  const ids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const i of ids) moveCard(state, i, "graveyard");
  if (ids.length) log(state, `${playerName(state, player)} défausse ${ids.length} carte(s).`);
  drawCards(state, player, ids.length + 1);
});
