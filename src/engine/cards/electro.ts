// Cartes du deck « Electro, Assaulting Battery » de Stéphane (ajout du 2026-12-04).
// Règles générales ajoutées au moteur pour ces cartes :
// - game.ts : mana rouge conservé d'une étape à l'autre (Electro, Ashling), mana de maîtrise du feu gardé jusqu'à la fin du combat,
//   Maximum Carnage (chaque créature attaque), éphémères et rituels lancés depuis un cimetière (Past in Flames, Will of the Jeskai,
//   emblème de Jaya, The Great Work), Irencrag Feat (un seul sort de plus), rituels légendaires, mana de Throne of Eldraine
//   et de Jaya Ballard, greffe sur un sort Arcane (Desperate Ritual), les copies gardent le mode choisi, Banefire (X ≥ 5) ;
// - ops.ts : blessures doublées ou triplées (Dictate of the Twin Gods, Fiery Emancipation, Solphim), +2 (Artist's Talent),
//   blessures reçues par tour (Spinerock Knoll) ;
// - events.ts : prouesse, miracle, emblème de Koth, Fire of Resistance ; magie (magecraft) quand un sort est copié.
import type { Card, CardDb } from "../../shared/cards.ts";
import { lookupCard } from "../../shared/cards.ts";
import { choiceHandler, defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type EffectCtx, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { addedLandTypes, battlefieldOf, cardData, hasKeyword, isArtifact, isCreature, isInstant, isLand, isSorcery, power as powerOf } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay, castWithoutPaying, copySpell, costReduction, landLimit, newInstance, offerNewTargets, planManaPayment, targetChoiceLabel } from "../game.ts";
import { addCounters, canBeSacrificed, createToken, dealDamage, destroy, drawCards, log, moveCard, nextPlayer, opponents, playerName, shuffle, tokenDef } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, ManaColor, StackItem, Target } from "../types.ts";
import { alive, classLevel, levelUp, self, targetCard } from "./brago.ts";
import { changeTarget, itemSpecs } from "./davros.ts";
import { choose, createTreasures } from "./urdragon.ts";
import { castCardCopy } from "./urza.ts";

// ───────────────────────── Aides ─────────────────────────

const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const isIS = (c: Card) => isInstant(c) || isSorcery(c);

const DRAGON_5 = tokenDef("Dragon", "Token Creature — Dragon", 5, 5, ["R"], ["Flying"]);
const DRAGON_ELEMENTAL = tokenDef("Dragon Elemental", "Token Creature — Dragon Elemental", 4, 4, ["R"], ["Flying", "Prowess"]);
const DWARF = tokenDef("Dwarf", "Token Creature — Dwarf", 1, 1, ["R"]);

function addMana(state: GameState, player: number, color: ManaColor, n: number, why: string) {
  if (n <= 0) return;
  state.players[player].manaPool[color] += n;
  log(state, `${playerName(state, player)} ajoute ${n} mana ${color === "R" ? "rouge" : COLOR_NAMES[COLORS.indexOf(color)]?.toLowerCase() ?? color} (${why}).`);
}

/** Demande une couleur puis ajoute N manas de cette couleur. */
function askColorMana(state: GameState, player: number, n: number, why: string) {
  if (n <= 0) return;
  ask(state, { kind: "chooseMode", player, prompt: `${why} : ${n} mana de quelle couleur ?`, modes: COLOR_NAMES, key: "elColorMana", data: { n, why } });
}
defineChoice("elColorMana", (_db, state, player, answer, data) => addMana(state, player, COLORS[answer.mode ?? 3], data.n as number, data.why as string));

const isMountain = (db: CardDb, state: GameState, inst: CardInstance) => cardData(db, inst).typeLine.includes("Mountain") || addedLandTypes(db, state, inst).includes("Mountain");
/** Nombre de Montagnes que ce joueur contrôle. */
export function mountainsOf(db: CardDb, state: GameState, player: number): number {
  return battlefieldOf(state, player).filter((i) => isLand(cardData(db, i)) && isMountain(db, state, i)).length;
}

/** Vous lancez un sort d'éphémère ou de rituel. */
const youCastIS: TriggeredAbility["condition"] = (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isIS(cardData(db, state.cards[e.iid]));
const yourUpkeep: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;

/** Source des blessures d'un sort (la carte sur la pile, ou un objet temporaire pour une copie). */
function spellSource(db: CardDb, state: GameState, item: StackItem): CardInstance | null {
  const inst = item.iid ? state.cards[item.iid] : undefined;
  if (inst) {
    if (inst.zone === "stack") inst.controller = item.controller;
    return inst;
  }
  const card = lookupCard(db, item.name);
  if (!card) return null;
  return { ...newInstance(`copy-${item.id}`, item.name, item.controller, "stack", false), token: card };
}

/** Le sort a-t-il été lancé depuis cette zone ? */
const castFrom = (state: GameState, item: StackItem, zone: string) => !item.copy && !!item.iid && state.cards[item.iid]?.castFrom === zone;

/** Prochain numéro de tour de ce joueur (Galvanic Relay). */
function nextTurnOf(state: GameState, player: number): number {
  let t = state.turn;
  let p = state.activePlayer;
  for (let i = 0; i < 20; i++) {
    p = nextPlayer(state, p);
    t++;
    if (p === player) return t;
  }
  return state.turn + 1;
}

/** Défausser des cartes (au choix du joueur), puis enchaîner sur un autre choix. */
function discardThen(db: CardDb, state: GameState, player: number, min: number, max: number, prompt: string, then: { key: string; data: Record<string, unknown> }) {
  const hand = [...state.players[player].hand];
  if (!hand.length || max <= 0) {
    choiceHandler(then.key)?.(db, state, player, { iids: [] }, then.data);
    return;
  }
  choose(state, player, prompt, hand, min, max, "elDiscardThen", { then });
}
defineChoice("elDiscardThen", (db, state, player, answer, data) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const iid of chosen) moveCard(state, iid, "graveyard");
  if (chosen.length) log(state, `${playerName(state, player)} se défausse de ${chosen.map((i) => state.cards[i].name).join(", ")}.`);
  const then = data.then as { key: string; data: Record<string, unknown> };
  choiceHandler(then.key)?.(db, state, player, { iids: chosen }, then.data);
});
/** Piocher autant de cartes que demandé (après une défausse). */
defineChoice("elDraw", (_db, state, player, answer, data) => {
  const n = data.perDiscard ? (answer.iids?.length ?? 0) : ((data.n as number) ?? 0);
  if (data.ifDiscarded && !(answer.iids?.length ?? 0)) return;
  drawCards(state, player, n);
});

/** Chaque joueur se défausse de sa main puis pioche sept cartes (Wheel of Fortune, Reforge the Soul). */
function wheel(state: GameState, players: number[], n: number) {
  for (const id of players) {
    const p = state.players[id];
    if (p.lost) continue;
    const hand = [...p.hand];
    for (const i of hand) moveCard(state, i, "graveyard");
    if (hand.length) log(state, `${p.name} se défausse de sa main (${hand.length} carte${hand.length > 1 ? "s" : ""}).`);
  }
  for (const id of players) if (!state.players[id].lost) drawCards(state, id, n);
}

/** Exile la carte du dessus ; le joueur peut la jouer (ou la lancer) pendant la période indiquée. */
function exileTopPlayable(state: GameState, player: number, playable: NonNullable<CardInstance["playable"]>, why: string): string | null {
  const top = state.players[player].library[0];
  if (!top) return null;
  moveCard(state, top, "exile");
  state.cards[top].playable = playable;
  log(state, `${why} : ${playerName(state, player)} exile ${state.cards[top].name}.`);
  return top;
}

/** Tempête : une copie par sort lancé avant celui-ci ce tour-ci. */
function storm(name: string, newTargets: boolean): TriggeredAbility {
  return {
    label: "Tempête : une copie par sort lancé avant lui ce tour-ci",
    event: "cast",
    condition: (_db, state, me, e) => {
      if (e.iid !== me.iid) return false;
      e.amount = state.players.reduce((n, p) => n + p.spellsCast, 0) - 1;
      return true;
    },
    fromGraveyard: true,
    resolve: ({ db, state, controller, event }) => {
      const n = event.amount ?? 0;
      const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
      if (!original || n <= 0) return;
      const ids: string[] = [];
      for (let i = 0; i < n; i++) ids.push(copySpell(state, original, controller).id);
      log(state, `Tempête : ${n} copie(s) de ${name}.`);
      if (newTargets) offerNewTargets(db, state, controller, ids);
    },
  };
}

/** Coût dont le mana coloré peut être payé avec n'importe quel type de mana (Summon: Esper Valigarmanda). */
const anyTypeCost = (cost: string) => {
  let generic = 0;
  for (const m of cost.split(" // ")[0].matchAll(/\{([^}]+)\}/g)) {
    if (/^\d+$/.test(m[1])) generic += parseInt(m[1], 10);
    else if (m[1] !== "X") generic++;
  }
  return generic ? `{${generic}}` : "";
};

/** Lance une carte en payant ce coût (miracle, Summon: Esper Valigarmanda). */
function castPaying(db: CardDb, state: GameState, player: number, iid: string, cost: string, why: string): boolean {
  if (cost && !autoPay(db, state, player, cost)) {
    log(state, `${why} : pas assez de mana pour payer ${cost}.`);
    return false;
  }
  if (cost) log(state, `${playerName(state, player)} paie ${cost} (${why}).`);
  return castWithoutPaying(db, state, player, iid);
}

/** Réduit le générique d'un coût de mana. */
function reduceGeneric(cost: string, n: number): string {
  if (n <= 0) return cost;
  const m = /\{(\d+)\}/.exec(cost);
  if (!m) return cost;
  const g = Math.max(0, parseInt(m[1], 10) - n);
  return cost.replace(m[0], g ? `{${g}}` : "");
}

/** Joueurs vivants dans l'ordre du tour, à partir de `from`. */
function turnOrder(state: GameState, from: number): number[] {
  const out: number[] = [];
  let p = from;
  for (let i = 0; i < state.players.length; i++) {
    if (!state.players[p].lost && !out.includes(p)) out.push(p);
    p = (p + 1) % state.players.length;
  }
  return out;
}

const stackItem = (state: GameState, id: unknown) => state.stack.find((s) => s.id === id);

/** Copier une capacité activée ou déclenchée que l'on contrôle (Lithoform Engine, Peter Parker's Camera). */
function copyAbility(state: GameState, player: number, who: string) {
  const options = state.stack.filter((s) => s.ability && s.controller === player);
  if (!options.length) {
    log(state, `${who} : aucune capacité à copier.`);
    return;
  }
  ask(state, { kind: "chooseMode", player, prompt: `${who} : quelle capacité copier ?`, modes: options.map((s) => s.label), key: "elCopyAbility", data: { ids: options.map((s) => s.id) } });
}
defineChoice("elCopyAbility", (db, state, player, answer, data) => {
  const item = stackItem(state, (data.ids as string[])[answer.mode ?? 0]);
  if (!item) return;
  const copy = copySpell(state, item, player);
  offerNewTargets(db, state, player, [copy.id]);
});
const abilityOnStack = (_db: CardDb, state: GameState, inst: CardInstance) => (state.stack.some((s) => s.ability && s.controller === inst.controller) ? null : "Il n'y a aucune capacité à toi sur la pile.");

/** Copier un sort ciblé et proposer de nouvelles cibles. */
function copyTargetSpell(db: CardDb, state: GameState, player: number, t: Target | undefined, times: number) {
  const iid = targetCard(t);
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  if (!item) return;
  const ids: string[] = [];
  for (let i = 0; i < times; i++) ids.push(copySpell(state, item, player).id);
  offerNewTargets(db, state, player, ids);
}
const spellYouControl = (label: string, ok: (c: Card) => boolean): TargetSpec => ({
  kind: "spell",
  label,
  where: (state, db, iid, sourceIid) => {
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    const me = sourceIid ? state.cards[sourceIid]?.controller : undefined;
    return !!item && (me === undefined || item.controller === me) && ok(cardData(db, state.cards[iid]));
  },
});

/** Maîtrise du feu (firebending) : ajoute N {R} qui restent jusqu'à la fin du combat. */
function firebend(state: GameState, player: number, n: number, who: string) {
  if (n <= 0) return;
  const p = state.players[player];
  p.manaPool.R += n;
  p.combatMana = (p.combatMana ?? 0) + n;
  log(state, `${who} : maîtrise du feu, ${playerName(state, player)} ajoute ${n} mana rouge jusqu'à la fin du combat.`);
}

/** Découverte N : exiler jusqu'à une carte non-terrain de valeur de mana N ou moins ; la lancer sans payer ou la prendre en main. */
function discover(db: CardDb, state: GameState, player: number, n: number, who: string) {
  const p = state.players[player];
  const exiled: string[] = [];
  let hit: string | null = null;
  while (p.library.length) {
    const top = p.library[0];
    moveCard(state, top, "exile");
    const c = cardData(db, state.cards[top]);
    if (!isLand(c) && c.cmc <= n) {
      hit = top;
      break;
    }
    exiled.push(top);
  }
  log(state, `${who} : découverte ${n}${hit ? `, ${playerName(state, player)} révèle ${state.cards[hit].name}` : ", aucune carte trouvée"}.`);
  shuffle(state, exiled);
  for (const iid of exiled) if (state.cards[iid]?.zone === "exile") moveCard(state, iid, "library", "bottom");
  if (hit) ask(state, { kind: "chooseMode", player, prompt: `Découverte : ${state.cards[hit].name}`, modes: ["Le lancer sans payer son coût de mana", "Le mettre dans ta main"], key: "elDiscover", data: { iid: hit } });
}
defineChoice("elDiscover", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "exile") return;
  if ((answer.mode ?? 0) === 0 && castWithoutPaying(db, state, player, iid)) return;
  moveCard(state, iid, "hand");
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} dans sa main.`);
});

const ctrlsCommander = (state: GameState, player: number) => battlefieldOf(state, player).some((i) => i.isCommander);

// ───────────────────────── Commandant ─────────────────────────

defineCard("Electro, Assaulting Battery", {
  complete: true, // « vous ne perdez pas le mana rouge non dépensé » : dans le moteur (game.ts)
  triggered: [
    { label: "Tu lances un éphémère ou un rituel : ajouter {R}", event: "cast", condition: youCastIS, resolve: ({ state, controller }) => addMana(state, controller, "R", 1, "Electro") },
    {
      label: "Quitte le champ de bataille : payer {X} pour X blessures à un joueur",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        let max = 0;
        while (max < 60 && planManaPayment(db, state, controller, `{${max + 1}}`, 0)) max++;
        if (!max) {
          log(state, "Electro : pas de mana pour payer {X}.");
          return;
        }
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Electro quitte le champ de bataille : payer {X} ? (il inflige X blessures au joueur ciblé)",
          modes: ["Ne pas payer", ...Array.from({ length: max }, (_, i) => `X = ${i + 1}`)],
          key: "electroPay",
          data: { iid: event.iid },
        });
      },
    },
  ],
});
defineChoice("electroPay", (db, state, player, answer, data) => {
  const x = answer.mode ?? 0;
  if (!x) return;
  if (!autoPay(db, state, player, `{${x}}`)) {
    log(state, `Electro : pas assez de mana pour payer {${x}}.`);
    return;
  }
  log(state, `${playerName(state, player)} paie {${x}} (Electro).`);
  state.triggers.push({ id: `s${state.nextId++}`, name: "Electro", controller: player, source: data.iid as string, targets: [], x, label: `Electro : ${x} blessure(s) au joueur ciblé`, ability: "@electroShock", data: { event: { kind: "leaves" }, src: data.iid } });
});
defineKeywordAbility("electroShock", {
  label: "Electro : X blessures au joueur ciblé",
  event: "leaves",
  condition: () => true,
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  resolve: ({ db, state, item, targets }) => {
    const src = state.cards[item.data?.src as string] ?? null;
    if (targets[0]) dealDamage(state, db, src, targets[0], item.x);
  },
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Ashling, Flame Dancer", {
  complete: true, // mana rouge conservé : dans le moteur
  triggered: [
    { label: "Magie : se défausser, piocher (2e fois : 2 blessures aux adversaires et à leurs créatures ; 3e fois : {R}{R}{R}{R})", event: "cast", condition: youCastIS, resolve: (ctx) => ashling(ctx) },
    { label: "Magie (copie) : se défausser, piocher (2e fois : 2 blessures ; 3e fois : {R}{R}{R}{R})", event: "spellCopied", condition: (_db, _s, me, e) => e.player === me.controller, resolve: (ctx) => ashling(ctx) },
  ],
});
function ashling({ db, state, controller, source }: EffectCtx) {
  const src = source && state.cards[source.iid];
  const n = src ? (src.activations.ashlingResolved = (src.activations.ashlingResolved ?? 0) + 1) : 1;
  discardThen(db, state, controller, 1, 1, "Ashling : défausse une carte (puis pioche une carte).", { key: "ashlingAfter", data: { n, src: source?.iid } });
}
defineChoice("ashlingAfter", (db, state, player, _answer, data) => {
  drawCards(state, player, 1);
  const n = data.n as number;
  const src = state.cards[data.src as string] ?? null;
  if (n === 2) {
    log(state, "Ashling (deuxième fois ce tour-ci) : 2 blessures à chaque adversaire et à chaque créature qu'il contrôle.");
    for (const o of opponents(state, player)) {
      dealDamage(state, db, src, { kind: "player", player: o }, 2);
      for (const c of battlefieldOf(state, o)) if (isCreature(cardData(db, c))) dealDamage(state, db, src, { kind: "card", iid: c.iid }, 2);
    }
  }
  if (n === 3) addMana(state, player, "R", 4, "Ashling, troisième fois ce tour-ci");
});

defineCard("Firebending Student", {
  complete: true, // prouesse : dans le moteur
  triggered: [
    {
      label: "Attaque : maîtrise du feu X (X = sa force)",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        firebend(state, controller, me ? Math.max(0, powerOf(db, state, me)) : 0, "Firebending Student");
      },
    },
  ],
});

defineCard("Zuko, Exiled Prince", {
  complete: true,
  triggered: [{ label: "Attaque : maîtrise du feu 3", event: "attacks", condition: self, resolve: ({ state, controller }) => firebend(state, controller, 3, "Zuko") }],
  activated: [
    {
      label: "{3} : exiler la carte du dessus ; tu peux la jouer ce tour-ci",
      cost: { mana: "{3}" },
      resolve: ({ state, controller }) => void exileTopPlayable(state, controller, { player: controller, until: state.turn }, "Zuko"),
    },
  ],
});

defineCard("Molten Man, Inferno Incarnate", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chercher une Montagne de base et la mettre sur le champ de bataille engagée",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => c.typeLine.includes("Basic") && c.typeLine.includes("Mountain"), { to: "battlefield", tapped: true, prompt: "Molten Man : choisis une Montagne de base (elle arrive engagée)." }),
    },
    {
      label: "Quitte le champ de bataille : sacrifier un terrain",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, controller }) => {
        const lands = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i)) && canBeSacrificed(i));
        if (!lands.length) return;
        choose(state, controller, "Molten Man : sacrifie un terrain.", lands.map((i) => i.iid), 1, 1, "elSacrifice");
      },
    },
  ],
  statics: [
    {
      label: "+1/+1 pour chaque Montagne que tu contrôles",
      appliesTo: (_db, _s, me, o) => me.iid === o.iid,
      power: (db, s, me) => mountainsOf(db, s, me.controller),
      toughness: (db, s, me) => mountainsOf(db, s, me.controller),
    },
  ],
});
defineChoice("elSacrifice", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    const inst = alive(state, iid);
    if (!inst || !canBeSacrificed(inst)) continue;
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} sacrifie ${inst.name}.`);
  }
});

defineCard("Priest of Urabrask", {
  complete: true,
  triggered: [{ label: "Arrive : ajouter {R}{R}{R}", event: "etb", condition: self, resolve: ({ state, controller }) => addMana(state, controller, "R", 3, "Priest of Urabrask") }],
});

defineCard("Rodeo Pyromancers", {
  complete: true,
  triggered: [
    {
      label: "Tu lances ton premier sort du tour : ajouter {R}{R}",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].spellsCast === 1,
      resolve: ({ state, controller }) => addMana(state, controller, "R", 2, "Rodeo Pyromancers"),
    },
  ],
});

defineCard("Soulbright Flamekin", {
  complete: true,
  activated: [
    {
      label: "{2} : une créature gagne le piétinement (3e fois ce tour-ci : tu peux ajouter huit {R})",
      cost: { mana: "{2}" },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, targets, source }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) {
          grantUntilEndOfTurn(state, t.iid, "Trample");
          log(state, `${t.name} gagne le piétinement jusqu'à la fin du tour.`);
        }
        const src = source && state.cards[source.iid];
        const n = src ? (src.activations.soulbrightResolved = (src.activations.soulbrightResolved ?? 0) + 1) : 1;
        if (n === 3) askYesNo(state, controller, "Soulbright Flamekin (troisième fois ce tour-ci) : ajouter {R}{R}{R}{R}{R}{R}{R}{R} ?", "soulbrightMana", {});
      },
    },
  ],
});
defineChoice("soulbrightMana", (_db, state, player, answer) => {
  if (answer.yes) addMana(state, player, "R", 8, "Soulbright Flamekin");
});

defineCard("Solphim, Mayhem Dominus", {
  complete: true, // blessures doublées : dans le moteur (ops.ts)
  activated: [
    {
      label: "{1}{R/P}{R/P}, défausser deux cartes : un marqueur d'indestructible sur Solphim",
      cost: { mana: "{1}{R/P}{R/P}", discard: 2 },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "indestructible", 1);
        log(state, `${me.name} reçoit un marqueur d'indestructible.`);
      },
    },
  ],
});

// Urabrask // The Great Work : créature qui se transforme en saga.
defineCard("Urabrask // The Great Work", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un éphémère ou un rituel : 1 blessure à un adversaire, ajouter {R}",
      event: "cast",
      condition: youCastIS,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, controller, targets, source }) => {
        if (targets[0]) dealDamage(state, db, source ? (state.cards[source.iid] ?? source) : null, targets[0], 1);
        addMana(state, controller, "R", 1, "Urabrask");
      },
    },
  ],
  activated: [
    {
      label: "{R} : exiler Urabrask puis le renvoyer transformé (The Great Work)",
      cost: { mana: "{R}" },
      sorcery: true,
      restriction: (_db, state, inst) => {
        const n = state.players[inst.controller].instantSorceryCast;
        return n?.turn === state.turn && n.n >= 3 ? null : "Il faut avoir lancé au moins trois éphémères ou rituels ce tour-ci.";
      },
      resolve: ({ db, state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "exile");
        const back = state.cards[me.iid];
        if (back?.zone !== "exile") return;
        moveCard(state, me.iid, "battlefield");
        back.transformed = true;
        log(state, "Urabrask revient transformé : The Great Work.");
        applyEtbRules(db, state, me.iid, 0);
      },
    },
  ],
});
defineCard("The Great Work", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre I : 3 blessures à un adversaire et à chaque créature qu'il contrôle",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, targets, source }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const src = source ? (state.cards[source.iid] ?? null) : null;
        dealDamage(state, db, src, t, 3);
        for (const c of battlefieldOf(state, t.player)) if (isCreature(cardData(db, c))) dealDamage(state, db, src, { kind: "card", iid: c.iid }, 3);
      },
    },
    { label: "Chapitre II : créer trois Trésors", event: "lore", condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 2, resolve: ({ state, controller }) => createTreasures(state, controller, 3) },
    {
      label: "Chapitre III : éphémères et rituels de n'importe quel cimetière ce tour-ci ; la saga revient sur sa face avant",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 3,
      resolve: ({ db, state, controller, source }) => {
        state.players[controller].anyGraveyardTurn = state.turn;
        log(state, `${playerName(state, controller)} peut lancer ce tour-ci les éphémères et rituels de n'importe quel cimetière (ils seront exilés).`);
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "exile");
        if (state.cards[me.iid]?.zone !== "exile") return;
        moveCard(state, me.iid, "battlefield");
        log(state, "The Great Work revient sur le champ de bataille, face avant visible (Urabrask).");
        applyEtbRules(db, state, me.iid, 0);
      },
    },
  ],
});

// ───────────────────────── Sagas créatures (Summon) ─────────────────────────

defineCard("Summon: Esper Valigarmanda", {
  complete: true,
  etb: { saga: 4 },
  triggered: [
    {
      label: "Chapitre I : exiler un éphémère ou un rituel de chaque cimetière",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
      resolve: ({ db, state, controller, source }) => valigarmandaExile(db, state, controller, source?.iid, turnOrder(state, controller)),
    },
    ...[2, 3, 4].map(
      (n): TriggeredAbility => ({
        label: `Chapitre ${["", "I", "II", "III", "IV"][n]} : {R} par marqueur de savoir ; lancer un éphémère ou un rituel exilé avec elle`,
        event: "lore",
        condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === n,
        resolve: ({ db, state, controller, source }) => {
          const me = source ? state.cards[source.iid] : undefined;
          addMana(state, controller, "R", me?.zone === "battlefield" ? (me.counters.lore ?? n) : n, "Summon: Esper Valigarmanda");
          const exiled = (me?.linked ?? []).filter((i) => state.cards[i]?.zone === "exile" && isIS(cardData(db, state.cards[i])));
          choose(state, controller, "Summon: Esper Valigarmanda : lancer un éphémère ou un rituel exilé avec elle ? (le mana de n'importe quel type peut servir)", exiled, 0, 1, "valigarmandaCast");
        },
      }),
    ),
  ],
});
function valigarmandaExile(db: CardDb, state: GameState, player: number, saga: string | undefined, order: number[]) {
  const [who, ...rest] = order;
  if (who === undefined) return;
  const options = state.players[who].graveyard.filter((i) => isIS(cardData(db, state.cards[i])));
  if (!options.length) return valigarmandaExile(db, state, player, saga, rest);
  ask(state, { kind: "choosePermanents", player, prompt: `Summon: Esper Valigarmanda : quel éphémère ou rituel exiler du cimetière de ${playerName(state, who)} ?`, options, min: 1, max: 1, key: "valigarmandaExile", data: { saga, rest } });
}
defineChoice("valigarmandaExile", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") {
    moveCard(state, iid, "exile");
    log(state, `Summon: Esper Valigarmanda exile ${state.cards[iid].name}.`);
    const saga = state.cards[data.saga as string];
    if (saga) (saga.linked ??= []).push(iid);
  }
  valigarmandaExile(db, state, player, data.saga as string | undefined, data.rest as number[]);
});
defineChoice("valigarmandaCast", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "exile") return;
  castPaying(db, state, player, iid, anyTypeCost(cardData(db, state.cards[iid]).manaCost), "Summon: Esper Valigarmanda");
});

defineCard("Summon: G.F. Ifrit", {
  complete: true,
  etb: { saga: 4 },
  triggered: [
    ...[1, 2].map(
      (n): TriggeredAbility => ({
        label: `Chapitre ${n === 1 ? "I" : "II"} : tu peux te défausser d'une carte ; si tu le fais, pioche une carte`,
        event: "lore",
        condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === n,
        resolve: ({ db, state, controller }) => discardThen(db, state, controller, 0, 1, "Summon: G.F. Ifrit : te défausser d'une carte pour en piocher une ? (facultatif)", { key: "elDraw", data: { n: 1, ifDiscarded: true } }),
      }),
    ),
    ...[3, 4].map(
      (n): TriggeredAbility => ({
        label: `Chapitre ${n === 3 ? "III" : "IV"} : ajouter {R}`,
        event: "lore",
        condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === n,
        resolve: ({ state, controller }) => addMana(state, controller, "R", 1, "Summon: G.F. Ifrit"),
      }),
    ),
  ],
});

// ───────────────────────── Planeswalkers ─────────────────────────

defineCard("Jaya Ballard", {
  complete: true,
  activated: [
    {
      label: "+1 : ajouter {R}{R}{R} (seulement pour des éphémères ou des rituels)",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        const entry = p.restricted.find((r) => r.color === "R" && r.only === "instantSorcery");
        if (entry) entry.n += 3;
        else p.restricted.push({ color: "R", n: 3, only: "instantSorcery" });
        log(state, `${p.name} ajoute {R}{R}{R} (Jaya Ballard, seulement pour des éphémères ou des rituels).`);
      },
    },
    {
      label: "+1 : te défausser de jusqu'à trois cartes, puis piocher autant",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => discardThen(db, state, controller, 0, 3, "Jaya Ballard : défausse jusqu'à trois cartes (tu en pioches autant).", { key: "elDraw", data: { perDiscard: true } }),
    },
    {
      label: "−8 : emblème (lancer des éphémères et des rituels depuis ton cimetière)",
      cost: { loyalty: -8 },
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("jaya");
        log(state, `${playerName(state, controller)} obtient l'emblème de Jaya Ballard.`);
      },
    },
  ],
});

defineCard("Koth, Fire of Resistance", {
  complete: true,
  activated: [
    {
      label: "+2 : chercher une Montagne de base, la révéler et la mettre dans ta main",
      cost: { loyalty: 2 },
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => c.typeLine.includes("Basic") && c.typeLine.includes("Mountain"), { to: "hand", reveal: true, prompt: "Koth : choisis une Montagne de base." }),
    },
    {
      label: "−3 : blessures à une créature égales au nombre de Montagnes que tu contrôles",
      cost: { loyalty: -3 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, controller, targets, source }) => {
        if (targets[0]) dealDamage(state, db, source ? (state.cards[source.iid] ?? null) : null, targets[0], mountainsOf(db, state, controller));
      },
    },
    {
      label: "−7 : emblème (une Montagne arrive sous ton contrôle : 4 blessures)",
      cost: { loyalty: -7 },
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("kothResistance");
        log(state, `${playerName(state, controller)} obtient l'emblème de Koth, Fire of Resistance.`);
      },
    },
  ],
});
defineKeywordAbility("kothEmblem", {
  label: "Emblème de Koth : 4 blessures à n'importe quelle cible",
  event: "etb",
  condition: () => true,
  targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
  resolve: ({ db, state, targets }) => {
    if (targets[0]) dealDamage(state, db, null, targets[0], 4);
  },
});

// ───────────────────────── Mots-clés du moteur ─────────────────────────

defineKeywordAbility("prowess", {
  label: "Prouesse : +1/+1 jusqu'à la fin du tour",
  event: "cast",
  condition: () => true,
  resolve: ({ state, source }) => {
    const me = alive(state, source?.iid);
    if (me) pump(state, me.iid, 1, 1);
  },
});

defineKeywordAbility("miracle", {
  label: "Miracle",
  event: "draw",
  condition: () => true,
  resolve: ({ db, state, controller, item, source }) => {
    const inst = source ? state.cards[source.iid] : undefined;
    if (!inst || inst.zone !== "hand") return;
    const cost = reduceGeneric(item.data?.cost as string, costReduction(db, state, controller, inst));
    askYesNo(state, controller, `Miracle : révéler ${inst.name} et le lancer pour ${cost || "{0}"} ?`, "elMiracle", { iid: inst.iid, cost });
  },
});
defineChoice("elMiracle", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "hand") return;
  log(state, `${playerName(state, player)} révèle ${state.cards[iid].name} (miracle).`);
  castPaying(db, state, player, iid, data.cost as string, "miracle");
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Doubling Cube", {
  complete: true,
  activated: [
    {
      label: "{3}, {T} : doubler le mana de chaque type dans ta réserve",
      cost: { mana: "{3}", tap: true },
      isMana: true,
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        for (const c of Object.keys(p.manaPool) as ManaColor[]) p.manaPool[c] *= 2;
        for (const r of p.restricted) r.n *= 2;
        log(state, `${p.name} double le mana de sa réserve (Doubling Cube).`);
      },
    },
  ],
});

defineCard("Glittering Stockpile", {
  complete: true,
  activated: [
    {
      label: "{T} : ajouter {R} et mettre un marqueur de réserve",
      cost: { tap: true },
      isMana: true,
      resolve: ({ state, controller, source }) => {
        state.players[controller].manaPool.R++;
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "stash", 1, true);
      },
    },
    {
      label: "{T}, sacrifier : ajouter X manas d'une couleur (X = marqueurs de réserve)",
      cost: { tap: true },
      isMana: true,
      restriction: (_db, _s, inst) => (canBeSacrificed(inst) ? null : `${inst.name} ne peut pas être sacrifié.`),
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const n = me.counters.stash ?? 0;
        moveCard(state, me.iid, "graveyard");
        log(state, `${playerName(state, controller)} sacrifie Glittering Stockpile (${n} marqueur${n > 1 ? "s" : ""}).`);
        askColorMana(state, controller, n, "Glittering Stockpile");
      },
    },
  ],
});

defineCard("Lavabrink Floodgates", {
  complete: true,
  triggered: [
    {
      label: "Entretien de chaque joueur : ajouter ou retirer un marqueur de destin (3 ou plus : sacrifiée, 6 blessures à chaque créature)",
      event: "upkeep",
      condition: () => true,
      resolve: ({ state, controller, source, event }) => {
        const who = event.player ?? controller;
        const me = alive(state, source?.iid);
        if (!me) return;
        ask(state, {
          kind: "chooseMode",
          player: who,
          prompt: `Lavabrink Floodgates (${me.counters.doom ?? 0} marqueur(s) de destin) : que fais-tu ?`,
          modes: ["Ajouter un marqueur de destin", "Retirer un marqueur de destin", "Ne rien faire"],
          key: "floodgates",
          data: { iid: me.iid, controller },
        });
      },
    },
  ],
});
defineChoice("floodgates", (_db, state, player, answer, data) => {
  const me = alive(state, data.iid as string);
  if (!me) return;
  const mode = answer.mode ?? 2;
  if (mode === 0) addCounters(state, me.iid, "doom", 1, true);
  if (mode === 1 && (me.counters.doom ?? 0) > 0) addCounters(state, me.iid, "doom", -1, true);
  log(state, `${playerName(state, player)} ${mode === 0 ? "ajoute un marqueur de destin sur" : mode === 1 ? "retire un marqueur de destin de" : "ne touche pas à"} Lavabrink Floodgates (${me.counters.doom ?? 0}).`);
  if ((me.counters.doom ?? 0) < 3 || !canBeSacrificed(me)) return;
  const ctrl = me.controller;
  moveCard(state, me.iid, "graveyard");
  log(state, `${playerName(state, ctrl)} sacrifie Lavabrink Floodgates.`);
  state.triggers.push({ id: `s${state.nextId++}`, name: "Lavabrink Floodgates", controller: ctrl, source: me.iid, targets: [], x: 0, label: "Lavabrink Floodgates : 6 blessures à chaque créature", ability: "@floodgatesBlast", data: { event: { kind: "upkeep" }, src: me.iid } });
});
defineKeywordAbility("floodgatesBlast", {
  label: "Lavabrink Floodgates : 6 blessures à chaque créature",
  event: "upkeep",
  condition: () => true,
  resolve: ({ db, state, item }) => {
    const src = state.cards[item.data?.src as string] ?? null;
    for (const iid of [...state.battlefield]) if (state.cards[iid] && isCreature(cardData(db, state.cards[iid]))) dealDamage(state, db, src, { kind: "card", iid }, 6);
  },
});

defineCard("Lithoform Engine", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : copier une capacité activée ou déclenchée que tu contrôles",
      cost: { mana: "{2}", tap: true },
      restriction: abilityOnStack,
      copiesAbility: true,
      resolve: ({ state, controller }) => copyAbility(state, controller, "Lithoform Engine"),
    },
    {
      label: "{3}, {T} : copier un sort d'éphémère ou de rituel que tu contrôles",
      cost: { mana: "{3}", tap: true },
      targets: [spellYouControl("Cible : un sort d'éphémère ou de rituel que tu contrôles", isIS)],
      resolve: ({ db, state, controller, targets }) => copyTargetSpell(db, state, controller, targets[0], 1),
    },
    {
      label: "{4}, {T} : copier un sort de permanent que tu contrôles (la copie devient un jeton)",
      cost: { mana: "{4}", tap: true },
      targets: [spellYouControl("Cible : un sort de permanent que tu contrôles", (c) => !isIS(c))],
      resolve: ({ db, state, controller, targets }) => copyTargetSpell(db, state, controller, targets[0], 1),
    },
  ],
});

defineCard("Peter Parker's Camera", {
  complete: true,
  etb: { withCounters: { film: 3 } },
  activated: [
    {
      label: "{2}, {T}, retirer un marqueur de pellicule : copier une capacité activée ou déclenchée que tu contrôles",
      cost: { mana: "{2}", tap: true, removeCounters: { kind: "film", n: 1 } },
      restriction: abilityOnStack,
      copiesAbility: true,
      resolve: ({ state, controller }) => copyAbility(state, controller, "Peter Parker's Camera"),
    },
  ],
});

defineCard("Throne of Eldraine", {
  complete: true, // mana de la couleur choisie (sorts monocolores de cette couleur) : dans le moteur
  triggered: [
    {
      label: "Arrive : choisir une couleur",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Throne of Eldraine : quelle couleur ?", modes: COLOR_NAMES, key: "throneColor", data: { iid: source?.iid } }),
    },
  ],
  activated: [
    {
      label: "{3}, {T} : piocher deux cartes (seulement avec du mana de la couleur choisie)",
      cost: { tap: true },
      costFor: (_db, _s, inst) => ({ tap: true, mana: `{${inst.chosenColor ?? "R"}}`.repeat(3) }),
      restriction: (_db, _s, inst) => (inst.chosenColor ? null : "Aucune couleur choisie."),
      resolve: ({ state, controller }) => drawCards(state, controller, 2),
    },
  ],
});
defineChoice("throneColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  inst.chosenColor = COLORS[answer.mode ?? 3];
  log(state, `Throne of Eldraine : couleur choisie, ${COLOR_NAMES[answer.mode ?? 3].toLowerCase()}.`);
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Artist's Talent", {
  complete: true, // niveau 3 (+2 blessures) : dans le moteur (ops.ts)
  activated: [levelUp(2, "{2}{R}"), levelUp(3, "{2}{R}")],
  triggered: [
    {
      label: "Tu lances un sort non-créature : tu peux te défausser d'une carte pour en piocher une",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && !isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller }) => discardThen(db, state, controller, 0, 1, "Artist's Talent : te défausser d'une carte pour en piocher une ? (facultatif)", { key: "elDraw", data: { n: 1, ifDiscarded: true } }),
    },
  ],
  costReductions: [{ label: "Niveau 2 : les sorts non-créature coûtent {1} de moins", amount: (db, _s, self, spell) => (classLevel(self) >= 2 && !isCreature(cardData(db, spell)) ? 1 : 0) }],
});

defineCard("Braid of Fire", {
  complete: true,
  triggered: [
    {
      label: "Entretien cumulatif — ajouter {R} par marqueur d'âge",
      event: "upkeep",
      condition: yourUpkeep,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "age", 1, true);
        const n = me.counters.age ?? 1;
        askYesNo(state, controller, `Braid of Fire (${n} marqueur(s) d'âge) : payer l'entretien en ajoutant ${"{R}".repeat(n)} ? Sinon, il est sacrifié.`, "braidUpkeep", { iid: me.iid, n });
      },
    },
  ],
});
defineChoice("braidUpkeep", (_db, state, player, answer, data) => {
  const me = alive(state, data.iid as string);
  if (!me) return;
  if (answer.yes) addMana(state, player, "R", data.n as number, "Braid of Fire");
  else if (canBeSacrificed(me)) {
    moveCard(state, me.iid, "graveyard");
    log(state, `${playerName(state, player)} sacrifie Braid of Fire.`);
  }
});

defineCard("Dictate of the Twin Gods", { complete: true }); // blessures doublées : dans le moteur (ops.ts)
defineCard("Fiery Emancipation", { complete: true }); // blessures triplées : dans le moteur (ops.ts)

defineCard("Maximum Carnage", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre I : jusqu'à ton prochain tour, chaque créature attaque à chaque combat, un autre joueur que toi si possible",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
      resolve: ({ state, controller }) => {
        if (!(state.carnage ??= []).includes(controller)) state.carnage.push(controller);
        log(state, `Maximum Carnage : jusqu'au prochain tour de ${playerName(state, controller)}, chaque créature attaque à chaque combat si elle le peut (un autre joueur que lui).`);
      },
    },
    { label: "Chapitre II : ajouter {R}{R}{R}", event: "lore", condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 2, resolve: ({ state, controller }) => addMana(state, controller, "R", 3, "Maximum Carnage") },
    {
      label: "Chapitre III : 5 blessures à chaque adversaire",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 3,
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ? (state.cards[source.iid] ?? null) : null, { kind: "player", player: o }, 5);
      },
    },
  ],
});

defineCard("Rite of the Dragoncaller", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un éphémère ou un rituel : créer un Dragon 5/5 volant",
      event: "cast",
      condition: youCastIS,
      resolve: ({ state, controller }) => {
        createToken(state, controller, DRAGON_5, 1);
        log(state, `${playerName(state, controller)} crée un jeton Dragon 5/5 rouge volant.`);
      },
    },
  ],
});

defineCard("Vance's Blasting Cannons // Spitfire Bastion", {
  complete: true,
  triggered: [
    {
      label: "Entretien : exiler la carte du dessus (non-terrain : tu peux la lancer ce tour-ci)",
      event: "upkeep",
      condition: yourUpkeep,
      resolve: ({ db, state, controller }) => {
        const iid = exileTopPlayable(state, controller, { player: controller, until: state.turn, spellOnly: true }, "Vance's Blasting Cannons");
        if (iid && isLand(cardData(db, state.cards[iid]))) delete state.cards[iid].playable;
      },
    },
    {
      label: "Tu lances ton troisième sort du tour : tu peux le transformer (Spitfire Bastion)",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].spellsCast === 3,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (me && !me.transformed) askYesNo(state, controller, "Transformer Vance's Blasting Cannons en Spitfire Bastion ?", "vanceTransform", { iid: me.iid });
      },
    },
  ],
});
defineChoice("vanceTransform", (_db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  if (!answer.yes || !me || me.transformed) return;
  me.transformed = true;
  log(state, "Vance's Blasting Cannons se transforme : Spitfire Bastion.");
});
defineCard("Spitfire Bastion", {
  complete: true,
  activated: [
    {
      label: "{2}{R}, {T} : 3 blessures à n'importe quelle cible",
      cost: { mana: "{2}{R}", tap: true },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, targets, source }) => {
        if (targets[0]) dealDamage(state, db, source ? (state.cards[source.iid] ?? null) : null, targets[0], 3);
      },
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Castle Embereth", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => mountainsOf(db, state, ctrl) > 0 },
  activated: [
    {
      label: "{1}{R}{R}, {T} : tes créatures gagnent +1/+0 jusqu'à la fin du tour",
      cost: { mana: "{1}{R}{R}", tap: true },
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) pump(state, c.iid, 1, 0);
        log(state, `Les créatures de ${playerName(state, controller)} gagnent +1/+0 jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Dwarven Mine", {
  complete: true,
  // Le terrain qui arrive est lui-même une Montagne : il en faut trois autres.
  etb: { tapped: true, untappedIf: (db, state, ctrl) => mountainsOf(db, state, ctrl) - 1 >= 3 },
  triggered: [
    {
      label: "Arrive dégagé : créer un Nain 1/1 rouge",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.tapped,
      resolve: ({ state, controller }) => {
        createToken(state, controller, DWARF, 1);
        log(state, `${playerName(state, controller)} crée un jeton Nain 1/1 rouge.`);
      },
    },
  ],
});

defineCard("Hidden Volcano", {
  complete: true,
  etb: { tapped: true },
  activated: [
    {
      label: "{4}{R}, {T}, sacrifier ce terrain : découverte 4 (rituel)",
      cost: { mana: "{4}{R}", tap: true, sacrificeSelf: true },
      sorcery: true,
      resolve: ({ db, state, controller }) => discover(db, state, controller, 4, "Hidden Volcano"),
    },
  ],
});

defineCard("Looming Spires", {
  complete: true,
  etb: { tapped: true },
  triggered: [
    {
      label: "Arrive : une créature gagne +1/+1 et l'initiative jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        pump(state, t.iid, 1, 1);
        grantUntilEndOfTurn(state, t.iid, "First strike");
        log(state, `${t.name} gagne +1/+1 et l'initiative jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Smoldering Spires", {
  complete: true,
  etb: { tapped: true },
  triggered: [
    {
      label: "Arrive : une créature ne peut pas bloquer ce tour-ci",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "CantBlock");
        log(state, `${t.name} ne peut pas bloquer ce tour-ci.`);
      },
    },
  ],
});

defineCard("Spinerock Knoll", {
  complete: true,
  etb: { tapped: true },
  triggered: [
    {
      label: "Repaire 4 : regarder les quatre cartes du dessus, en exiler une face cachée",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const top = state.players[controller].library.slice(0, 4);
        if (!top.length) return;
        choose(state, controller, "Spinerock Knoll (repaire 4) : quelle carte exiler face cachée ? (les autres vont au-dessous dans un ordre aléatoire)", top, 1, 1, "hideaway", { top, src: source?.iid });
      },
    },
  ],
  activated: [
    {
      label: "{R}, {T} : jouer la carte exilée sans payer son coût (si un adversaire a reçu 7 blessures ou plus ce tour-ci)",
      cost: { mana: "{R}", tap: true },
      resolve: ({ db, state, controller, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        const hidden = (me?.linked ?? []).find((i) => state.cards[i]?.zone === "exile");
        if (!hidden) {
          log(state, "Spinerock Knoll : aucune carte exilée.");
          return;
        }
        const hurt = opponents(state, controller).some((o) => {
          const d = state.players[o].damageTaken;
          return d?.turn === state.turn && d.n >= 7;
        });
        if (!hurt) {
          log(state, "Spinerock Knoll : aucun adversaire n'a reçu 7 blessures ou plus ce tour-ci.");
          return;
        }
        askYesNo(state, controller, `Spinerock Knoll : jouer ${state.cards[hidden].name} sans payer son coût ?`, "hideawayPlay", { iid: hidden });
        void db;
      },
    },
  ],
});
defineChoice("hideaway", (_db, state, player, answer, data) => {
  const top = data.top as string[];
  const chosen = answer.iids?.[0];
  if (chosen && state.cards[chosen]?.zone === "library") {
    moveCard(state, chosen, "exile");
    const src = state.cards[data.src as string];
    if (src) (src.linked ??= []).push(chosen);
    log(state, `${playerName(state, player)} exile une carte face cachée (repaire).`);
  }
  const rest = top.filter((i) => i !== chosen && state.cards[i]?.zone === "library");
  shuffle(state, rest);
  for (const iid of rest) moveCard(state, iid, "library", "bottom");
});
defineChoice("hideawayPlay", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "exile") return;
  const card = cardData(db, state.cards[iid]);
  if (isLand(card)) {
    const p = state.players[player];
    if (p.landsPlayed >= landLimit(db, state, player)) {
      log(state, `${p.name} a déjà joué son terrain ce tour-ci : ${card.name} reste en exil.`);
      return;
    }
    p.landsPlayed++;
    moveCard(state, iid, "battlefield");
    state.cards[iid].controller = player;
    applyEtbRules(db, state, iid, 0);
    state.events.push({ kind: "landPlayed", iid, player });
    log(state, `${p.name} joue ${card.name} (Spinerock Knoll).`);
    return;
  }
  castWithoutPaying(db, state, player, iid);
});

defineCard("Valakut, the Molten Pinnacle", {
  complete: true,
  etb: { tapped: true },
  triggered: [
    {
      label: "Une Montagne arrive sous ton contrôle (avec cinq autres Montagnes) : tu peux infliger 3 blessures",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || c.zone !== "battlefield" || c.controller !== me.controller || !isMountain(db, state, c)) return false;
        return mountainsOf(db, state, me.controller) - 1 >= 5;
      },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, controller, targets, source, event }) => {
        // « Si vous contrôlez au moins cinq autres Montagnes » : vérifié aussi à la résolution.
        const entered = event.iid ? state.cards[event.iid] : undefined;
        const others = mountainsOf(db, state, controller) - (entered?.zone === "battlefield" && entered.controller === controller && isMountain(db, state, entered) ? 1 : 0);
        if (others < 5 || !targets[0]) return;
        askYesNo(state, controller, `Valakut : infliger 3 blessures à ${targetChoiceLabel(state, targets[0])} ?`, "valakutDamage", { target: targets[0], src: source?.iid });
      },
    },
  ],
});
defineChoice("valakutDamage", (db, state, _p, answer, data) => {
  if (answer.yes) dealDamage(state, db, state.cards[data.src as string] ?? null, data.target as Target, 3);
});

// ───────────────────────── Éphémères ─────────────────────────

defineCard("Abrade", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Au choix : 3 blessures à une créature, ou détruire un artefact.",
    alt: [
      {
        key: "artifact",
        label: "Mode 2 : détruire un artefact",
        cost: "{1}{R}",
        targets: [{ kind: "artifact", label: "Cible : un artefact" }],
        instant: true,
        resolve: ({ db, state, targets }) => {
          const t = alive(state, targetCard(targets[0]));
          if (t && destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
        },
      },
    ],
    resolve: ({ db, state, item, targets }) => {
      if (targets[0]) dealDamage(state, db, spellSource(db, state, item), targets[0], 3);
    },
  },
});

defineCard("Demand Answers", {
  complete: true,
  spell: {
    targets: [],
    summary: "Coût supplémentaire : sacrifier un artefact ou se défausser d'une carte. Pioche deux cartes.",
    additional: { label: "un artefact à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isArtifact(cardData(db, inst)) },
    alt: [
      {
        key: "discard",
        label: "En te défaussant d'une carte (au lieu de sacrifier un artefact)",
        cost: "{1}{R}",
        targets: [],
        instant: true,
        additional: { label: "une carte à défausser", zone: "hand", discard: true, filter: () => true },
        resolve: ({ state, controller }) => drawCards(state, controller, 2),
      },
    ],
    resolve: ({ state, controller }) => drawCards(state, controller, 2),
  },
});

const ritual = (name: string, n: number) =>
  defineCard(name, {
    complete: true, // greffe (Desperate Ritual) : dans le moteur
    spell: { targets: [], summary: `Ajoute ${"{R}".repeat(n)}.`, resolve: ({ state, controller }) => addMana(state, controller, "R", n, name) },
  });
ritual("Desperate Ritual", 3);
ritual("Pyretic Ritual", 3);
ritual("Seething Song", 5);

defineCard("Electrodominance", {
  complete: true,
  spell: {
    targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
    summary: "X blessures à n'importe quelle cible ; tu peux lancer un sort de valeur de mana X ou moins depuis ta main sans payer son coût.",
    resolve: ({ db, state, controller, item, targets }) => {
      if (targets[0]) dealDamage(state, db, spellSource(db, state, item), targets[0], item.x);
      const options = state.players[controller].hand.filter((i) => {
        const c = cardData(db, state.cards[i]);
        return !isLand(c) && c.cmc <= item.x;
      });
      choose(state, controller, `Electrodominance : lancer un sort de valeur de mana ${item.x} ou moins depuis ta main sans payer son coût ? (facultatif)`, options, 0, 1, "elCastFree");
    },
  },
});
defineChoice("elCastFree", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "hand") castWithoutPaying(db, state, player, iid);
});

defineCard("Explosive Welcome", {
  complete: true,
  spell: {
    targets: [
      { kind: "any", label: "Cible : n'importe quelle cible (5 blessures)" },
      { kind: "any", label: "Cible : une autre cible (3 blessures)" },
    ],
    summary: "5 blessures à une cible et 3 blessures à une autre cible. Ajoute {R}{R}{R}.",
    resolve: ({ db, state, controller, item, targets }) => {
      const src = spellSource(db, state, item);
      const [a, b] = targets;
      if (a) dealDamage(state, db, src, a, 5);
      if (b && JSON.stringify(a) !== JSON.stringify(b)) dealDamage(state, db, src, b, 3);
      else if (b) log(state, "Explosive Welcome : la seconde cible doit être différente de la première.");
      addMana(state, controller, "R", 3, "Explosive Welcome");
    },
  },
});

defineCard("Increasing Vengeance", {
  complete: true,
  spell: {
    targets: [spellYouControl("Cible : un sort d'éphémère ou de rituel que tu contrôles", isIS)],
    summary: "Copie un sort d'éphémère ou de rituel que tu contrôles (deux fois s'il a été lancé depuis un cimetière). Flashback {3}{R}{R}.",
    alt: [
      {
        key: "flashback",
        label: "Flashback {3}{R}{R} (depuis le cimetière)",
        cost: "{3}{R}{R}",
        targets: [spellYouControl("Cible : un sort d'éphémère ou de rituel que tu contrôles", isIS)],
        fromGraveyard: true,
        instant: true,
        resolve: (ctx) => increasingVengeance(ctx),
      },
    ],
    resolve: (ctx) => increasingVengeance(ctx),
  },
});
function increasingVengeance({ db, state, controller, item, targets }: EffectCtx) {
  copyTargetSpell(db, state, controller, targets[0], castFrom(state, item, "graveyard") ? 2 : 1);
}

defineCard("Reverberate", {
  complete: true,
  spell: {
    targets: [{ kind: "spell", label: "Cible : un sort d'éphémère ou de rituel", where: (state, db, iid) => isIS(cardData(db, state.cards[iid])) }],
    summary: "Copie un sort d'éphémère ou de rituel (nouvelles cibles possibles).",
    resolve: ({ db, state, controller, targets }) => copyTargetSpell(db, state, controller, targets[0], 1),
  },
});

defineCard("Untimely Malfunction", {
  complete: true,
  spell: {
    targets: [{ kind: "artifact", label: "Cible : un artefact" }],
    summary: "Au choix : détruire un artefact ; changer la cible d'un sort ou d'une capacité à cible unique ; une ou deux créatures ne peuvent pas bloquer ce tour-ci.",
    alt: [
      {
        key: "redirect",
        label: "Mode 2 : changer la cible d'un sort ou d'une capacité à cible unique",
        cost: "{1}{R}",
        targets: [],
        instant: true,
        resolve: ({ db, state, controller }) => {
          const options = state.stack.filter((s) => s.targets.length === 1 && itemSpecs(db, state, s).length === 1);
          if (!options.length) {
            log(state, "Untimely Malfunction : aucun sort ni capacité à cible unique.");
            return;
          }
          ask(state, { kind: "chooseMode", player: controller, prompt: "Untimely Malfunction : de quel sort ou capacité changer la cible ?", modes: options.map((s) => s.label), key: "malfunctionRedirect", data: { ids: options.map((s) => s.id) } });
        },
      },
      { key: "noblock1", label: "Mode 3 : une créature ne peut pas bloquer ce tour-ci", cost: "{1}{R}", targets: [{ kind: "creature", label: "Cible : une créature" }], instant: true, resolve: (ctx) => cantBlock(ctx) },
      {
        key: "noblock2",
        label: "Mode 3 : deux créatures ne peuvent pas bloquer ce tour-ci",
        cost: "{1}{R}",
        targets: [
          { kind: "creature", label: "Cible : une créature" },
          { kind: "creature", label: "Cible : une autre créature" },
        ],
        instant: true,
        resolve: (ctx) => cantBlock(ctx),
      },
    ],
    resolve: ({ db, state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (t && destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
    },
  },
});
function cantBlock({ state, targets }: EffectCtx) {
  for (const iid of new Set(targets.map(targetCard))) {
    const t = alive(state, iid);
    if (!t) continue;
    grantUntilEndOfTurn(state, t.iid, "CantBlock");
    log(state, `${t.name} ne peut pas bloquer ce tour-ci.`);
  }
}
defineChoice("malfunctionRedirect", (db, state, player, answer, data) => {
  const item = stackItem(state, (data.ids as string[])[answer.mode ?? 0]);
  if (item) changeTarget(db, state, player, item);
});

// ───────────────────────── Rituels ─────────────────────────

defineCard("Apex of Power", {
  complete: true,
  spell: {
    targets: [],
    summary: "Exile les sept cartes du dessus : tu peux lancer des sorts parmi elles ce tour-ci. Lancé depuis ta main : ajoute dix manas d'une couleur.",
    resolve: ({ state, controller, item }) => {
      const top = state.players[controller].library.slice(0, 7);
      for (const iid of top) {
        moveCard(state, iid, "exile");
        state.cards[iid].playable = { player: controller, until: state.turn, spellOnly: true };
      }
      log(state, `Apex of Power : ${playerName(state, controller)} exile ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
      if (castFrom(state, item, "hand")) askColorMana(state, controller, 10, "Apex of Power");
    },
  },
});

defineCard("Banefire", {
  complete: true, // X ≥ 5 : ne peut pas être contrecarré (game.ts)
  spell: {
    targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
    summary: "X blessures à n'importe quelle cible. Si X ≥ 5, il ne peut pas être contrecarré et les blessures ne peuvent pas être prévenues.",
    resolve: ({ db, state, item, targets }) => {
      if (targets[0]) dealDamage(state, db, spellSource(db, state, item), targets[0], item.x, false, item.x >= 5);
    },
  },
});

defineCard("Chain Reaction", {
  complete: true,
  spell: {
    targets: [],
    summary: "X blessures à chaque créature (X = nombre de créatures sur le champ de bataille).",
    resolve: ({ db, state, item }) => {
      const creatures = state.battlefield.filter((i) => state.cards[i] && isCreature(cardData(db, state.cards[i])));
      const x = creatures.length;
      log(state, `Chain Reaction : ${x} blessure(s) à chaque créature.`);
      const src = spellSource(db, state, item);
      for (const iid of creatures) dealDamage(state, db, src, { kind: "card", iid }, x);
    },
  },
});

defineCard("Earthquake", {
  complete: true,
  spell: {
    targets: [],
    summary: "X blessures à chaque créature sans le vol et à chaque joueur.",
    resolve: ({ db, state, item }) => {
      const src = spellSource(db, state, item);
      for (const iid of [...state.battlefield]) {
        const c = state.cards[iid];
        if (c && isCreature(cardData(db, c)) && !hasKeyword(db, state, c, "Flying")) dealDamage(state, db, src, { kind: "card", iid }, item.x);
      }
      for (const p of state.players) if (!p.lost) dealDamage(state, db, src, { kind: "player", player: p.id }, item.x);
    },
  },
});

defineCard("Elemental Eruption", {
  complete: true,
  spell: {
    targets: [],
    summary: "Crée un Dragon Élémental 4/4 rouge volant avec la prouesse. Tempête.",
    resolve: ({ state, controller }) => {
      createToken(state, controller, DRAGON_ELEMENTAL, 1);
      log(state, `${playerName(state, controller)} crée un jeton Dragon Élémental 4/4 rouge volant avec la prouesse.`);
    },
  },
  triggered: [storm("Elemental Eruption", false)],
});

defineCard("Galvanic Relay", {
  complete: true,
  spell: {
    targets: [],
    summary: "Exile la carte du dessus : tu pourras la jouer pendant ton prochain tour. Tempête.",
    resolve: ({ state, controller }) => {
      const t = nextTurnOf(state, controller);
      exileTopPlayable(state, controller, { player: controller, fromTurn: t, until: t }, "Galvanic Relay");
    },
  },
  triggered: [storm("Galvanic Relay", false)],
});

defineCard("Grab the Prize", {
  complete: true,
  spell: {
    targets: [],
    summary: "Coût supplémentaire : se défausser d'une carte. Pioche deux cartes ; si la carte défaussée n'était pas un terrain, 2 blessures à chaque adversaire.",
    additional: { label: "une carte à défausser", zone: "hand", discard: true, filter: () => true },
    resolve: ({ db, state, controller, item }) => {
      drawCards(state, controller, 2);
      const discarded = (item.data?.costChoices as string[] | undefined)?.[0];
      const wasLand = discarded && state.cards[discarded] ? isLand(cardData(db, state.cards[discarded])) : true;
      if (wasLand) return;
      const src = spellSource(db, state, item);
      for (const o of opponents(state, controller)) dealDamage(state, db, src, { kind: "player", player: o }, 2);
    },
  },
});

defineCard("Inner Fire", {
  complete: true,
  spell: { targets: [], summary: "Ajoute {R} pour chaque carte dans ta main.", resolve: ({ state, controller }) => addMana(state, controller, "R", state.players[controller].hand.length, "Inner Fire") },
});

defineCard("Irencrag Feat", {
  complete: true,
  spell: {
    targets: [],
    summary: "Ajoute sept {R}. Tu ne peux lancer plus qu'un seul sort ce tour-ci.",
    resolve: ({ state, controller }) => {
      addMana(state, controller, "R", 7, "Irencrag Feat");
      const p = state.players[controller];
      const n = p.spellsCast + 1;
      p.castLimit = p.castLimit?.turn === state.turn ? { turn: state.turn, n: Math.min(p.castLimit.n, n) } : { turn: state.turn, n };
      log(state, `${p.name} ne peut plus lancer qu'un seul sort ce tour-ci.`);
    },
  },
});

const infernoResolve: SpellScript["resolve"] = ({ db, state, item, targets }) => {
  const src = spellSource(db, state, item);
  const seen = new Set<string>();
  for (const t of targets) {
    const k = JSON.stringify(t);
    if (seen.has(k)) continue;
    seen.add(k);
    dealDamage(state, db, src, t, item.x);
  }
};
const anyTargets = (n: number): TargetSpec[] => Array.from({ length: n }, (_, i) => ({ kind: "any" as const, label: `Cible : n'importe quelle cible (${i + 1}/${n})` }));
defineCard("Jaya's Immolating Inferno", {
  complete: true, // rituel légendaire : dans le moteur
  spell: {
    targets: anyTargets(3),
    summary: "X blessures à chacune de jusqu'à trois cibles (rituel légendaire).",
    alt: [
      { key: "one", label: "Avec une seule cible", cost: "{X}{R}{R}", targets: anyTargets(1), resolve: infernoResolve },
      { key: "two", label: "Avec deux cibles", cost: "{X}{R}{R}", targets: anyTargets(2), resolve: infernoResolve },
    ],
    resolve: infernoResolve,
  },
});

defineCard("Mana Geyser", {
  complete: true,
  spell: {
    targets: [],
    summary: "Ajoute {R} pour chaque terrain engagé que tes adversaires contrôlent.",
    resolve: ({ db, state, controller }) => {
      const n = state.battlefield.filter((i) => {
        const c = state.cards[i];
        return c && c.controller !== controller && c.tapped && isLand(cardData(db, c));
      }).length;
      addMana(state, controller, "R", n, "Mana Geyser");
    },
  },
});

defineCard("Mizzix's Mastery", {
  complete: true,
  spell: {
    targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère ou un rituel de ton cimetière", where: (state, db, iid) => isIS(cardData(db, state.cards[iid])) }],
    summary: "Exile un éphémère ou un rituel de ton cimetière ; tu peux lancer une copie sans payer son coût. Surcharge {5}{R}{R}{R}. Puis exile Mizzix's Mastery.",
    alt: [
      {
        key: "overload",
        label: "Surcharge {5}{R}{R}{R} (chaque éphémère et rituel de ton cimetière)",
        cost: "{5}{R}{R}{R}",
        targets: [],
        resolve: ({ db, state, controller, item }) => {
          const cards = state.players[controller].graveyard.filter((i) => isIS(cardData(db, state.cards[i])));
          mizzix(db, state, controller, item, cards);
        },
      },
    ],
    resolve: ({ db, state, controller, item, targets }) => {
      const iid = targetCard(targets[0]);
      mizzix(db, state, controller, item, iid && state.cards[iid]?.zone === "graveyard" ? [iid] : []);
    },
  },
});
function mizzix(db: CardDb, state: GameState, player: number, item: StackItem, cards: string[]) {
  for (const iid of cards) moveCard(state, iid, "exile");
  if (cards.length) log(state, `Mizzix's Mastery exile ${cards.map((i) => state.cards[i].name).join(", ")}.`);
  const exiled = cards.filter((i) => state.cards[i]?.zone === "exile");
  choose(state, player, "Mizzix's Mastery : de quelles cartes lancer une copie sans payer son coût ?", exiled, 0, exiled.length, "mizzixCast");
  // « Exilez Mizzix's Mastery. »
  if (!item.copy && item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
}
defineChoice("mizzixCast", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]) castCardCopy(db, state, player, state.cards[iid].name);
});

defineCard("Past in Flames", {
  complete: true, // flashback donné : dans le moteur (game.ts)
  spell: {
    targets: [],
    summary: "Chaque éphémère et rituel de ton cimetière gagne le flashback (pour son coût de mana) jusqu'à la fin du tour. Flashback {4}{R}.",
    alt: [{ key: "flashback", label: "Flashback {4}{R} (depuis le cimetière)", cost: "{4}{R}", targets: [], fromGraveyard: true, resolve: (ctx) => grantFlashback(ctx.db, ctx.state, ctx.controller) }],
    resolve: ({ db, state, controller }) => grantFlashback(db, state, controller),
  },
});
function grantFlashback(db: CardDb, state: GameState, player: number) {
  const p = state.players[player];
  const iids = p.graveyard.filter((i) => isIS(cardData(db, state.cards[i])));
  const before = p.flashbackGrant?.turn === state.turn ? p.flashbackGrant.iids : [];
  p.flashbackGrant = { turn: state.turn, iids: [...new Set([...before, ...iids])] };
  log(state, `Les éphémères et rituels du cimetière de ${p.name} gagnent le flashback jusqu'à la fin du tour (${iids.length} carte${iids.length > 1 ? "s" : ""}).`);
}

defineCard("Reforge the Soul", {
  complete: true, // miracle : dans le moteur (events.ts)
  spell: { targets: [], summary: "Chaque joueur se défausse de sa main, puis pioche sept cartes. Miracle {1}{R}.", resolve: ({ state, controller }) => wheel(state, turnOrder(state, controller), 7) },
});
defineCard("Wheel of Fortune", {
  complete: true,
  spell: { targets: [], summary: "Chaque joueur se défausse de sa main, puis pioche sept cartes.", resolve: ({ state, controller }) => wheel(state, turnOrder(state, controller), 7) },
});

defineCard("Romantic Rendezvous", {
  complete: true,
  spell: {
    targets: [],
    summary: "Défausse une carte, puis pioche deux cartes.",
    resolve: ({ db, state, controller }) => discardThen(db, state, controller, 1, 1, "Romantic Rendezvous : défausse une carte (puis pioche deux cartes).", { key: "elDraw", data: { n: 2 } }),
  },
});

defineCard("Sorceress's Schemes", {
  complete: true,
  spell: {
    targets: [schemesTarget()],
    summary: "Renvoie dans ta main un éphémère ou un rituel de ton cimetière (ou une carte exilée avec le flashback que tu possèdes). Ajoute {R}. Flashback {4}{R}.",
    alt: [{ key: "flashback", label: "Flashback {4}{R} (depuis le cimetière)", cost: "{4}{R}", targets: [schemesTarget()], fromGraveyard: true, resolve: (ctx) => schemes(ctx) }],
    resolve: (ctx) => schemes(ctx),
  },
});
function schemesTarget(): TargetSpec {
  return {
    kind: "yourGraveyardOrExileCard",
    label: "Cible : un éphémère ou un rituel de ton cimetière, ou une carte exilée avec le flashback",
    where: (state, db, iid) => {
      const inst = state.cards[iid];
      const c = cardData(db, inst);
      if (inst.zone === "graveyard") return isIS(c);
      return inst.zone === "exile" && c.keywords.includes("Flashback");
    },
  };
}
function schemes({ state, controller, targets }: EffectCtx) {
  const iid = targetCard(targets[0]);
  const inst = iid ? state.cards[iid] : undefined;
  if (inst && (inst.zone === "graveyard" || inst.zone === "exile") && inst.owner === controller) {
    moveCard(state, inst.iid, "hand");
    log(state, `${playerName(state, controller)} renvoie ${inst.name} dans sa main.`);
  }
  addMana(state, controller, "R", 1, "Sorceress's Schemes");
}

defineCard("Vandalblast", {
  complete: true,
  spell: {
    targets: [{ kind: "artifactOpponent", label: "Cible : un artefact que tu ne contrôles pas" }],
    summary: "Détruit un artefact que tu ne contrôles pas. Surcharge {4}{R} : chaque artefact que tu ne contrôles pas.",
    alt: [
      {
        key: "overload",
        label: "Surcharge {4}{R} (chaque artefact que tu ne contrôles pas)",
        cost: "{4}{R}",
        targets: [],
        resolve: ({ db, state, controller }) => {
          for (const iid of [...state.battlefield]) {
            const c = state.cards[iid];
            if (c && c.controller !== controller && isArtifact(cardData(db, c))) destroy(state, db, iid);
          }
          log(state, "Vandalblast détruit chaque artefact que son lanceur ne contrôle pas.");
        },
      },
    ],
    resolve: ({ db, state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (t && destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
    },
  },
});

defineCard("Wheel of Misfortune", {
  complete: true,
  spell: {
    targets: [],
    summary: "Chaque joueur choisit secrètement un nombre ; le plus grand nombre inflige autant de blessures à ceux qui l'ont choisi ; ceux qui n'ont pas choisi le plus petit se défaussent de leur main et piochent sept cartes.",
    resolve: ({ state, controller, item }) => misfortuneAsk(state, turnOrder(state, controller), 0, {}, item.iid ?? null),
  },
});
function misfortuneAsk(state: GameState, order: number[], idx: number, picks: Record<number, number>, src: string | null) {
  const who = order[idx];
  const max = Math.min(99, Math.max(20, ...state.players.filter((p) => !p.lost).map((p) => p.life)));
  ask(state, {
    kind: "chooseMode",
    player: who,
    prompt: "Wheel of Misfortune : choisis secrètement un nombre (0 ou plus).",
    modes: Array.from({ length: max + 1 }, (_, i) => String(i)),
    key: "misfortunePick",
    data: { order, idx, picks, src },
  });
}
defineChoice("misfortunePick", (db, state, player, answer, data) => {
  const order = data.order as number[];
  const idx = data.idx as number;
  const picks = { ...(data.picks as Record<number, number>), [player]: answer.mode ?? 0 };
  log(state, `${playerName(state, player)} a choisi son nombre (secret).`);
  if (idx + 1 < order.length) return misfortuneAsk(state, order, idx + 1, picks, data.src as string | null);
  const values = order.map((p) => picks[p] ?? 0);
  const high = Math.max(...values);
  const low = Math.min(...values);
  log(state, `Wheel of Misfortune : ${order.map((p) => `${playerName(state, p)} ${picks[p] ?? 0}`).join(", ")}.`);
  const src = data.src ? (state.cards[data.src as string] ?? null) : null;
  if (high > 0) for (const p of order) if ((picks[p] ?? 0) === high) dealDamage(state, db, src, { kind: "player", player: p }, high);
  wheel(
    state,
    order.filter((p) => (picks[p] ?? 0) !== low),
    7,
  );
});

defineCard("Will of the Jeskai", {
  complete: true,
  spell: {
    targets: [],
    summary: "Au choix (les deux si tu contrôles un commandant) : chaque joueur peut se défausser de sa main et piocher cinq cartes ; tes éphémères et rituels du cimetière gagnent le flashback jusqu'à la fin du tour.",
    alt: [
      { key: "flashback", label: "Mode 2 : flashback pour tes éphémères et rituels du cimetière", cost: "{3}{R}", targets: [], resolve: (ctx) => grantFlashback(ctx.db, ctx.state, ctx.controller) },
      {
        key: "both",
        label: "Les deux modes (tu contrôles un commandant)",
        cost: "{3}{R}",
        targets: [],
        available: (_db, state, player) => ctrlsCommander(state, player),
        resolve: (ctx) => {
          jeskaiWheel(ctx.state, ctx.controller);
          grantFlashback(ctx.db, ctx.state, ctx.controller);
        },
      },
    ],
    resolve: ({ state, controller }) => jeskaiWheel(state, controller),
  },
});
function jeskaiWheel(state: GameState, controller: number) {
  for (const p of turnOrder(state, controller)) askYesNo(state, p, "Will of the Jeskai : te défausser de ta main et piocher cinq cartes ?", "jeskaiWheel", {});
}
defineChoice("jeskaiWheel", (_db, state, player, answer) => {
  if (answer.yes) wheel(state, [player], 5);
});
