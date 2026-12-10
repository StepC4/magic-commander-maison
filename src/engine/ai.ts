// Intelligence artificielle locale : joue un siège à la place d'un humain.
//
// Principe : pour chaque décision, l'IA dresse la liste des coups possibles,
// les essaie « en coulisses » sur une copie de la partie (le moteur refuse les coups illégaux),
// laisse la situation se dénouer (résolution de la pile, fin du combat…) avec des choix rapides,
// puis note la position obtenue. Elle joue le coup qui donne la meilleure note.
// Rien ne sort de l'ordinateur : tout est calculé ici.

import { isActive, isOpponent, isTwoHeaded, nextTurnNumberOf, sameTeam, teammateOf } from "./teams.ts";
import type { CardDb, Card } from "../shared/cards.ts";
import { STARTING_LIFE } from "../shared/deckValidation.ts";
import { abilitiesLost, battlefieldOf, cardData, hasKeyword, isArtifact, isCreature, isLand, isPlaneswalker, power, toughness, canBlock } from "./characteristics.ts";
import {
  abilityList,
  additionalCost,
  altModes,
  applyAction,
  canAttack,
  canCastNow,
  activatedAbilities,
  cannotActivate,
  decider,
  cantAttackOwner,
  cantBeAttacked,
  attackBanned,
  attackTaxFor,
  requiredDefenders,
  keepsRedMana,
  manaOptions,
  planAutoTap,
  planManaPayment,
  playableExile,
  landFaces,
  playableLands,
  spellManaCost,
  stackItemSpecs,
  whoMustAct,
} from "./game.ts";
import { costOf, type AbilityCost } from "./cardScripts.ts";
import { nextPlayer } from "./ops.ts";
import { parseCost } from "./mana.ts";
import { possibleTargets, type TargetSpec } from "./targets.ts";
import { MAX_LOOP_REPEAT } from "./loop.ts";
import { saiForbidden, SAI_COMBOS, saiComboPending, saiComboPriority, saiComboValue, saiHandlesLoop } from "./aiSai.ts";
import { SLIVER_COMBOS, sliverTypeChoice } from "./aiSliver.ts";
import { counterChoice, counterSources, counterValue, storageBoosts, storageTaps, VOREL_COMBOS, vorelPriority } from "./aiVorel.ts";
import { animarSearch, comboAttacks, comboChoice, comboHold, comboPriority } from "./aiCombo.ts";
import { colorChoice } from "./aiColor.ts";
import { planBonus } from "./aiPlan.ts";
import { CHAIN_VALUE, chainCount, chainHold } from "./aiChain.ts";
import { artifactSearch, tezzeretPlan, tezzeretX, type TezzeretHelpers } from "./aiTezzeret.ts";
import { zellixChoice } from "./aiZellix.ts";
import { fetchPlan, landSearchChoice, shockChoice } from "./aiFetch.ts";
import type { Action, Attack, Block, CardInstance, GameState, ManaColor, Pending, Target } from "./types.ts";

// ───────────────────────── Réglages ─────────────────────────

export interface AiOptions {
  /** Temps de réflexion maximal par décision (millisecondes). */
  budgetMs?: number;
}

const DEFAULT_BUDGET = 1500;
/** Nombre maximal d'actions jouées pendant une simulation (garde-fou contre les boucles). */
const ROLLOUT_STEPS = 120;
/** Gain minimal pour qu'une capacité activée vaille la peine (évite les activations inutiles). */
const ABILITY_MIN_GAIN = 0.2;
/** Coût d'une capacité « de dernier moment » jouée trop tôt (bloqueur perdu, souplesse perdue). */
const LAST_MOMENT_PENALTY = 1.0;
/** Profondeur maximale des coups enchaînés regardés en phase principale (le coup joué + 3 coups suivants). */
const MAX_FOLLOW_DEPTH = 3;
/** Gain minimal d'un coup suivant pour qu'il compte au-delà du deuxième coup. */
const DEEP_MIN_GAIN = 1.0;

/** Horloge simple (tests et navigateur). */
const wallClock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
let clock: () => number = wallClock;
const now = () => clock();
/**
 * Remplace l'horloge du budget de réflexion (millisecondes). Les tests utilisent le temps processeur :
 * quand plusieurs fichiers de test tournent en parallèle, l'IA garde le même temps de calcul
 * au lieu de voir son budget mangé par les autres processus. Sans argument : horloge normale.
 */
export function setAiClock(fn?: () => number): void {
  clock = fn ?? wallClock;
}

// ───────────────────────── Évaluation d'une position ─────────────────────────

const KEYWORD_VALUE: Record<string, number> = {
  Flying: 0.8,
  Deathtouch: 0.8,
  Lifelink: 0.5,
  Trample: 0.4,
  "First strike": 0.6,
  "Double strike": 1.5,
  Hexproof: 0.6,
  Shroud: 0.4,
  Indestructible: 1.5,
  Vigilance: 0.3,
  Menace: 0.4,
  Reach: 0.2,
  Ward: 0.4,
};

/** Mots-clés qui font passer les blessures d'une grosse créature malgré les bloqueurs. */
const EVASION = ["Trample", "Flying", "Menace", "Unblockable", "Shadow"];
/** Endurance au-delà de laquelle une créature ne survit pas mieux (rendement décroissant). */
const TOUGHNESS_CAP = 15;
/** Bibelots : des artefacts à 0 qu'on sacrifie pour piocher une carte (tout de suite ou au prochain entretien). */
const BAUBLES = new Set(["Mishra's Bauble", "Urza's Bauble", "Conjurer's Bauble", "Lodestone Bauble"]);
/** Carte à piocher au prochain entretien (bibelots) : presque une carte en main. */
const UPKEEP_DRAW_VALUE = 1.0;

/** Valeur avec rendement décroissant au-delà de `cap` : chaque doublement ne rapporte plus qu'un demi-point. */
function diminish(x: number, cap: number): number {
  return x <= cap ? x : cap + 0.5 * Math.log2(x / cap);
}

/** Force utile d'une créature : de quoi tuer l'adversaire vivant qui a le plus de points de vie (au moins 10). */
function powerCap(s: GameState, me: number): number {
  let cap = 10;
  for (const q of s.players) if (isOpponent(s, me, q.id) && !q.lost) cap = Math.max(cap, q.life);
  return cap;
}

function safe<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

/** Valeur d'un permanent pour son contrôleur. */
export function permanentValue(db: CardDb, s: GameState, inst: CardInstance): number {
  const card = safe(() => cardData(db, inst), undefined as Card | undefined);
  if (!card) return 0;
  // Terrain animé jusqu'à la fin du tour (Den of the Bugbear…) : il redeviendra un simple terrain.
  const tempAnimated = !!inst.animated && !inst.animated.lasting && inst.animated.untilTurnOf === undefined;
  if (isLand(card) && (!isCreature(card) || tempAnimated)) return 1 + (safe(() => manaOptions(db, s, inst).length > 0, false) ? 1.5 : 0);
  let v = 0;
  if (isCreature(card)) {
    // Les bonus « jusqu'à la fin du tour » (boost) ne comptent pas dans la valeur durable : ils comptent
    // seulement par ce qu'ils font en combat (blessures infligées, créature qui survit).
    const p = Math.max(0, safe(() => power(db, s, inst), 0) - (inst.boost?.[0] ?? 0));
    const t = Math.max(0, safe(() => toughness(db, s, inst), 0) - (inst.boost?.[1] ?? 0));
    // Rendement décroissant : au-delà de ce qui tue un adversaire, la force (et l'endurance) ne rapporte presque plus
    // (Bristly Bill ne double plus ses marqueurs sur des créatures 200/200 au lieu de jouer ses cartes).
    const cap = powerCap(s, inst.controller);
    v = 1 + 0.35 * card.cmc + 1.2 * diminish(p, cap) + 0.8 * diminish(t, TOUGHNESS_CAP);
    for (const k of safe(() => card.keywords, [] as string[])) v += KEYWORD_VALUE[k] ?? 0;
    // Une grosse créature vaut surtout par les blessures qu'elle passe : piétinement, vol, imblocable.
    if (p >= 6 && inst.zone === "battlefield" && EVASION.some((k) => safe(() => hasKeyword(db, s, inst, k), false))) v += 0.12 * Math.min(p, cap);
    if (safe(() => hasKeyword(db, s, inst, "Indestructible"), false) && !card.keywords.includes("Indestructible")) v += 1.5;
  } else if (isPlaneswalker(card)) {
    v = 3 + 1.2 * (inst.counters.loyalty ?? 0) + ultimateThreat(db, s, inst);
  } else if (BAUBLES.has(inst.name)) {
    // Bibelot : il ne vaut que par la carte qu'il fera piocher une fois sacrifié.
    v = 0.4;
  } else {
    v = 1 + 0.6 * card.cmc;
  }
  // Sans ses capacités (Kenrith's Transformation, Darksteel Mutation…), un commandant ou une pièce de combo ne fait plus rien.
  const lost = inst.zone === "battlefield" && !!card.oracleText && safe(() => abilitiesLost(db, s, inst), false);
  // Le commandant est le moteur du deck : en jeu, il vaut plus que son corps.
  if (inst.isCommander) v += lost ? 0 : inst.zone === "battlefield" ? 4 : 2;
  // Animar : chaque créature en main coûtera moins cher (et le fera grandir), chaque marqueur rend les suivantes moins chères.
  // Le bonus par créature en main reste petit : sinon lancer une créature (qui quitte la main) ferait baisser la note.
  if (!lost && inst.zone === "battlefield" && inst.name === "Animar, Soul of Elements") {
    const creatures = s.players[inst.controller].hand.filter((i) => safe(() => isCreature(cardData(db, s.cards[i])), false)).length;
    v += 0.3 * Math.min(creatures, 5) + 0.5 * Math.min(inst.counters["+1/+1"] ?? 0, 6);
  }
  // Jhoira, Ageless Innovator : chaque marqueur d'ingéniosité rapproche d'un gros artefact posé gratuitement.
  v += 0.45 * Math.min(inst.counters.ingenuity ?? 0, 10);
  // … et plus encore quand un gros artefact attend en main : les marqueurs sont le chemin vers lui.
  if (inst.counters.ingenuity && inst.zone === "battlefield") {
    const target = Math.max(0, ...s.players[inst.controller].hand.map((i) => safe(() => (isArtifact(cardData(db, s.cards[i])) ? cardData(db, s.cards[i]).cmc : 0), 0)));
    v += 0.8 * Math.min(inst.counters.ingenuity, target);
  }
  if (inst.isToken && !isCreature(card)) v = Math.min(v, 1.2);
  // Marqueurs de charge, de temps, de stockage (Darksteel Reactor, Titan Forge, The Millennium Calendar…).
  v += safe(() => counterValue(db, s, inst), 0);
  // Protections contre les attaques (Ghostly Prison, Propaganda, Sphere of Safety, Blazing Archon) : elles gardent les points de vie.
  if (inst.zone === "battlefield" && /^Creatures can't attack you( or planeswalkers you control)?( unless|\.)/m.test(card.oracleText)) v += isGroupHug(s, inst.controller) ? 4.5 : 2.5;
  return v;
}

/**
 * Danger d'un planeswalker proche de son ultime (sa capacité de loyauté la plus chère) :
 * rien tant qu'il en est loin, puis de plus en plus à mesure qu'il s'en approche, et beaucoup s'il peut le lancer.
 * Ça pousse l'IA à protéger son planeswalker, et à attaquer celui d'un adversaire avant qu'il ne l'utilise.
 */
export function ultimateThreat(db: CardDb, s: GameState, inst: CardInstance): number {
  const loyalty = inst.counters.loyalty ?? 0;
  let ultimate = 0;
  for (const { ab } of safe(() => abilityList(db, s, inst), [])) {
    const c = safe(() => costOf(db, s, ab, inst), undefined);
    if (c?.loyalty !== undefined && c.loyalty < 0) ultimate = Math.max(ultimate, -c.loyalty);
  }
  // Un « ultime » à -3 ou moins n'est qu'une capacité ordinaire.
  if (ultimate < 5) return 0;
  if (loyalty >= ultimate) return 8;
  const gap = ultimate - loyalty;
  return gap <= 3 ? (4 - gap) * 1.5 : 0;
}

/** Valeur d'une carte en main (ou à choisir dans une liste). */
export function cardValue(db: CardDb, s: GameState, inst: CardInstance): number {
  const card = safe(() => cardData(db, inst), undefined as Card | undefined);
  if (!card) return 0;
  if (isLand(card)) return 1.5;
  return 1 + 0.5 * card.cmc;
}

/** Part de la note d'un joueur due à ses points de vie et poison (partagés en Troll à deux têtes). */
function lifeValue(s: GameState, id: number): number {
  return lifeScore(s.players[id].life) - s.players[id].poison * 3;
}

/** `me` joue-t-il le prochain tour ? (En Troll à deux têtes, son équipe.) */
function playsNext(s: GameState, me: number): boolean {
  return isTwoHeaded(s) ? nextTurnNumberOf(s, me) === s.turn + 1 : nextPlayer(s, s.activePlayer) === me;
}

function lifeScore(life: number): number {
  if (life <= 0) return -60;
  // Chaque point de vie compte davantage quand on en a peu.
  return life + (life < 15 ? (life - 15) * 0.8 : 0);
}

/**
 * Point de vue d'un joueur « group hug » (deck Kenrith) :
 * - `hugSelf` : sa propre position. Ses cartes en main valent plus (elles mènent aux victoires alternatives),
 *   ses PV au-delà de 30 valent moins (il ne gagne pas en survivant, et ses protections le gardent).
 * - `hugOpp` : la position d'un de ses adversaires. Les cartes, les terrains et les PV que les effets symétriques
 *   (Howling Mine, Minds Aglow, Collective Voyage…) leur donnent comptent peu : ils s'en servent surtout entre eux.
 */
type HugView = "hugSelf" | "hugOpp" | undefined;
const HUG_OPP_RESOURCES = 0.35;

function playerValue(db: CardDb, s: GameState, id: number, view?: HugView): number {
  const q = s.players[id];
  if (q.lost) return -1000;
  let v = lifeScore(q.life) - q.poison * 3;
  if (view === "hugSelf" && q.life > 30) v = lifeScore(30) + 0.2 * (q.life - 30) - q.poison * 3;
  if (view === "hugOpp" && q.life > 20) v = lifeScore(20) + 0.4 * (q.life - 20) - q.poison * 3;
  const cmdr = Math.max(0, ...Object.values(q.commanderDamage));
  if (cmdr >= 8) v -= (cmdr - 7) * 1.5;
  v += Math.min(q.hand.length, 8) * (view === "hugSelf" ? 1.6 : view === "hugOpp" ? 1.1 * HUG_OPP_RESOURCES + 0.15 : 1.1);
  // Pioches promises au prochain entretien (Mishra's Bauble, Urza's Bauble).
  v += (s.upkeepDraws ?? []).filter((who) => who === id).length * UPKEEP_DRAW_VALUE;
  // Cartes jouables ailleurs que dans la main ce tour-ci (Urza, aventure, présage…) : presque comme en main.
  for (const z of [q.exile, q.graveyard]) for (const iid of z) {
    const pl = s.cards[iid]?.playable;
    if (pl?.player === id && (pl.until === undefined || pl.until >= s.turn)) v += pl.free ? 0.6 + 0.3 * safe(() => cardData(db, s.cards[iid]).cmc, 0) : 0.8;
  }
  v += graveyardValue(db, s, id);
  const combo = comboValue(s, id);
  v += combo;
  // Plan de jeu du deck (court, moyen, long terme : src/engine/aiPlan.ts).
  if (!view) v += safe(() => planBonus(db, s, id, combo), 0);
  v += winProgress(db, s, id);
  v += saiComboValue(s, id);
  // Bibliothèque vide : la défaite à la prochaine pioche… sauf avec Laboratory Maniac, qui la change en victoire.
  if (q.library.length === 0 && !controlsName(db, s, id, "Laboratory Maniac")) v -= 40;
  // Bibliothèque presque vide (meule) : chaque carte qui manque rapproche de la défaite.
  else if (q.library.length <= 8 && !controlsName(db, s, id, "Laboratory Maniac")) v -= (9 - q.library.length) * 2;
  const lands = battlefieldOf(s, id).filter((i) => safe(() => isLand(cardData(db, i)), false)).length;
  for (const inst of battlefieldOf(s, id)) {
    let val = permanentValue(db, s, inst);
    if (view === "hugOpp" && safe(() => isLand(cardData(db, inst)), false)) val *= HUG_OPP_RESOURCES;
    // Le joueur group hug n'attaque pas : grandir ses créatures (Kenrith {1}{G}) compte moins que piocher.
    if (view === "hugSelf") val -= 1.0 * Math.max(0, inst.counters["+1/+1"] ?? 0);
    // Une aura ou un équipement posé chez l'adversaire (Pacifism…) n'aide pas sa créature : on le compte quand même pour son contrôleur.
    v += val;
  }
  // Les premiers terrains comptent plus : on a besoin de mana pour jouer.
  v += Math.min(lands, 7) * 0.6 * (view === "hugOpp" ? HUG_OPP_RESOURCES : 1);
  v += burdens(db, s, id);
  v += storedRedValue(db, s, id);
  return v;
}

/** Electro, Ashling : le mana rouge gardé dans la réserve est une ressource (sorts X, rituels, déclenchement d'Electro). */
const STORED_RED_VALUE = 0.3;
function storedRedValue(db: CardDb, s: GameState, id: number): number {
  const q = s.players[id];
  const red = q.manaPool.R + q.restricted.filter((r) => r.color === "R").reduce((n, r) => n + r.n, 0);
  if (!red || !safe(() => keepsRedMana(db, s, id), false)) return 0;
  return STORED_RED_VALUE * Math.min(red, 30);
}

/**
 * Sources que l'on peut engager pour stocker du mana rouge (Electro, Ashling) sans rien perdre :
 * terrains et artefacts non-créatures dégagés qui produisent {R} sans restriction ni coût,
 * et dont aucune autre capacité ne demande de les engager (Spinerock Knoll, Mines of Moria…).
 */
export function redStorageTaps(db: CardDb, s: GameState, me: number): Action[] {
  if (!safe(() => keepsRedMana(db, s, me), false)) return [];
  const out: Action[] = [];
  for (const inst of battlefieldOf(s, me)) {
    if (inst.tapped) continue;
    const card = safe(() => cardData(db, inst), null);
    if (!card || isCreature(card) || (!isLand(card) && !card.typeLine.includes("Artifact"))) continue;
    const opts = safe(() => manaOptions(db, s, inst), []);
    if (!opts.some((a) => a.colors.includes("R") && !a.only && !a.life && !a.pain && !a.sacrifice && !a.depletion)) continue;
    const list = safe(() => abilityList(db, s, inst), []);
    if (list.some(({ ab }) => !ab.isMana && safe(() => !!costOf(db, s, ab, inst)?.tap, true))) continue;
    out.push({ type: "tapForMana", player: me, iid: inst.iid, color: "R" });
  }
  return out;
}

/**
 * Permanents qui gênent un joueur sans qu'il les contrôle forcément (ou qui l'aident chez un autre) :
 * Public Enemy sur une de ses créatures, malédictions posées sur lui, Xantcha donnée à un adversaire.
 * La simulation s'arrête avant que leurs effets se fassent sentir : on les note ici.
 */
function burdens(db: CardDb, s: GameState, id: number): number {
  let v = 0;
  // Tours contrôlés à venir (Cruel Entertainment, Mindslaver) : perdre son tour coûte plus que ce que rapporte celui d'un autre.
  const controls = [...(s.turnControls ?? []), ...(s.mindslaver && s.mindslaver.turn === undefined ? [s.mindslaver] : [])];
  for (const c of controls) {
    if (c.by === id && c.target !== id) v += 4;
    if (c.target === id && c.by !== id) v -= 6.5;
  }
  for (const iid of s.battlefield) {
    const inst = s.cards[iid];
    if (!inst || inst.suppressed) continue;
    switch (inst.name) {
      case "Public Enemy": {
        // Toutes les créatures doivent attaquer le contrôleur de la créature enchantée.
        const host = inst.attachedTo ? s.cards[inst.attachedTo] : undefined;
        if (host?.zone !== "battlefield" || host.controller !== id) break;
        let foes = 0;
        for (const c of s.battlefield) {
          const o = s.cards[c];
          if (o && o.controller !== id && safe(() => isCreature(cardData(db, o)), false)) foes += Math.max(0, safe(() => power(db, s, o), 0));
        }
        v -= 2 + 0.6 * foes;
        break;
      }
      case "Grievous Wound":
        // Plus de gain de PV, et la moitié de sa vie à chaque blessure.
        if (inst.enchantedPlayer === id) v -= 3 + 0.12 * Math.max(0, s.players[id].life);
        break;
      case "Curse of Opulence":
        // Ceux qui l'attaquent gagnent de l'Or : il attire les attaques.
        if (inst.enchantedPlayer === id) v -= 1;
        break;
      case "Xantcha, Sleeper Agent":
        // Elle attaque les autres, ne peut pas attaquer son propriétaire, et n'importe qui peut faire perdre 2 PV à son contrôleur.
        if (inst.owner !== inst.controller) {
          if (inst.controller === id) v -= permanentValue(db, s, inst) + 2;
          else if (inst.owner === id) v += 2;
        }
        break;
    }
  }
  return v;
}

// ───────────────────────── Group hug (deck Kenrith) ─────────────────────────

/** Commandants des decks « group hug » : donner à tout le monde, un peu plus à soi, et gagner autrement qu'en attaquant. */
const GROUP_HUG_COMMANDERS = new Set(["Kenrith, the Returned King", "Kynaios and Tiro of Meletis", "Phelddagrif", "Zedruu the Greathearted"]);
const hugCache = new Map<string, boolean>();

/** Le joueur joue un deck group hug (son commandant est dans la liste ci-dessus). */
export function isGroupHug(s: GameState, id: number): boolean {
  const q = s.players[id];
  if (!q) return false;
  const key = `${s.seed}|${id}|${q.name}`;
  const hit = hugCache.get(key);
  if (hit !== undefined) return hit;
  let yes = false;
  for (const inst of Object.values(s.cards)) if (inst.owner === id && inst.isCommander && GROUP_HUG_COMMANDERS.has(inst.name)) yes = true;
  if (hugCache.size > 200) hugCache.clear();
  hugCache.set(key, yes);
  return yes;
}

/**
 * Coût d'une attaque pour un joueur group hug : chaque joueur attaqué devient un ennemi (rancune des IA,
 * vengeance des humains) qui ne lui laissera pas le temps d'assembler sa victoire alternative.
 * Une attaque ne vaut donc la peine que si elle élimine un joueur ou rapporte beaucoup.
 */
const HUG_ATTACK_COST = 3;
function hugAttackPenalty(s: GameState, end: GameState, attacks: Attack[]): number {
  let cost = 0;
  for (const d of new Set(attacks.map((a) => a.defender))) {
    if (end.players[d]?.lost) continue;
    const onlyWalkers = attacks.filter((a) => a.defender === d).every((a) => a.planeswalker);
    cost += onlyWalkers ? 1 : HUG_ATTACK_COST;
  }
  return cost;
}

/** Le joueur contrôle un permanent de ce nom (qui a ses capacités). */
function controlsName(db: CardDb, s: GameState, id: number, name: string): boolean {
  return battlefieldOf(s, id).some((i) => !i.suppressed && safe(() => cardData(db, i).name, i.name) === name);
}

/**
 * Avancée vers une victoire « alternative » (deck Kenrith) : plus le joueur s'en approche, plus la position vaut.
 * - Approach of the Second Sun : lancé une fois, puis le reprendre en main (ou le piocher) pour le relancer ;
 * - Revel in Riches : chaque Trésor rapproche des dix (victoire à l'entretien) ;
 * - Laboratory Maniac : vider sa bibliothèque devient un plan ;
 * - Happily Ever After : cinq couleurs, six types de carte, PV au moins à leur niveau de départ.
 */
export function winProgress(db: CardDb, s: GameState, id: number): number {
  const q = s.players[id];
  let v = 0;
  const approach = "Approach of the Second Sun";
  if ((q.castNames?.[approach] ?? 0) >= 1) {
    v += 6;
    if (q.hand.some((i) => s.cards[i]?.name === approach)) v += 14;
    else {
      const pos = q.library.findIndex((i) => s.cards[i]?.name === approach);
      if (pos >= 0) v += Math.max(0, 7 - pos) * 1.2;
    }
  }
  if (controlsName(db, s, id, "Revel in Riches")) {
    const t = battlefieldOf(s, id).filter((i) => safe(() => cardData(db, i).typeLine.includes("Treasure"), false)).length;
    v += 0.6 * Math.min(t, 10) + (t >= 6 ? (Math.min(t, 10) - 5) * 2 : 0) + (t >= 10 ? 12 : 0);
  }
  if (controlsName(db, s, id, "Laboratory Maniac")) v += Math.max(0, 15 - q.library.length) * 0.8 + (q.library.length === 0 ? 20 : 0);
  if (controlsName(db, s, id, "Happily Ever After")) {
    const colors = new Set<string>();
    for (const i of battlefieldOf(s, id)) for (const c of safe(() => cardData(db, i).colors, [] as string[])) colors.add(c);
    const types = new Set<string>();
    for (const i of [...battlefieldOf(s, id), ...q.graveyard.map((g) => s.cards[g]).filter(Boolean)]) {
      const front = safe(() => cardData(db, i).typeLine.split(" — ")[0], "");
      for (const t of ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"]) if (front.includes(t)) types.add(t);
    }
    const lifeOk = q.life >= STARTING_LIFE[s.format];
    v += 0.8 * colors.size + 0.6 * Math.min(types.size, 6) + (lifeOk ? 1 : 0);
    if (colors.size >= 5 && types.size >= 6 && lifeOk) v += 12;
  }
  return v;
}

/**
 * Combos connus des decks : chaque combo est une liste de pièces, chaque pièce une liste de cartes interchangeables.
 * L'IA ne sait pas « inventer » un combo : elle apprend ici quelles cartes vont ensemble,
 * pour les garder en main et aller chercher celle qui manque (Survival of the Fittest, Whir of Invention…).
 * Une fois les pièces en jeu, c'est la simulation et la détection des boucles qui font le reste.
 */
export const COMBOS: string[][][] = [
  // Animar
  [["Kiki-Jiki, Mirror Breaker"], ["Pestermite", "Deceiver Exarch", "Zealous Conscripts", "Restoration Angel"]],
  [["Aluren"], ["Shrieking Drake", "Man-o'-War"]],
  [["Animar, Soul of Elements"], ["Ancestral Statue"]],
  [["Animar, Soul of Elements"], ["Ancestral Statue"], ["Walking Ballista", "Purphoros, God of the Forge"]],
  // Painter's Servant sur blanc : Animar (protection contre le blanc et le noir) devient imblocable et intouchable.
  [["Animar, Soul of Elements"], ["Painter's Servant"]],
  [["Kiki-Jiki, Mirror Breaker"], ["Pestermite", "Deceiver Exarch"], ["Purphoros, God of the Forge"]],
  // Sai, Jhoira, Urza (les combos de Sai sont joués par aiSai.ts)
  ...SAI_COMBOS,
  // Slivers (Morophon)
  ...SLIVER_COMBOS,
  // Vorel (Darksteel Reactor : vingt marqueurs de charge = victoire)
  ...VOREL_COMBOS,
  [["Urza, Lord High Artificer"], ["Paradox Engine"]],
];
const COMBO_PIECES = new Map<string, number[]>();
COMBOS.forEach((combo, k) => {
  for (const piece of combo) for (const name of piece) COMBO_PIECES.set(name, [...(COMBO_PIECES.get(name) ?? []), k]);
});

/** Cartes d'un joueur qu'il peut utiliser pour un combo : en jeu, en main, en zone de commandement, sur le dessus de sa bibliothèque. */
function comboNames(s: GameState, id: number): Set<string> {
  const q = s.players[id];
  const names = new Set<string>();
  const add = (iid: string | undefined) => {
    const n = iid ? s.cards[iid]?.name : undefined;
    if (n && COMBO_PIECES.has(n)) names.add(n);
  };
  // Une pièce en jeu privée de ses capacités (Kenrith's Transformation…) ne compte plus.
  for (const iid of s.battlefield) if (s.cards[iid]?.controller === id && !s.cards[iid].suppressed) add(iid);
  for (const iid of q.hand) add(iid);
  for (const iid of q.command) add(iid);
  add(q.library[0]);
  return names;
}

/**
 * Combos que le joueur peut encore assembler : chaque pièce existe parmi ses cartes encore jouables
 * (bibliothèque, main, champ de bataille, zone de commandement). Painter's Servant sans Grindstone dans le deck
 * n'est pas une pièce de combo.
 */
const possibleCache = new WeakMap<object, Map<number, Set<number>>>();
function possibleCombos(s: GameState, id: number): Set<number> {
  // Mémorisé par état de partie (appelé à chaque évaluation de position).
  let byPlayer = possibleCache.get(s.cards);
  if (!byPlayer) possibleCache.set(s.cards, (byPlayer = new Map()));
  const hit = byPlayer.get(id);
  if (hit) return hit;
  const out = computePossibleCombos(s, id);
  byPlayer.set(id, out);
  return out;
}
function computePossibleCombos(s: GameState, id: number): Set<number> {
  const owned = new Set<string>();
  for (const inst of Object.values(s.cards)) {
    if (inst.owner !== id && inst.controller !== id) continue;
    if (inst.zone === "graveyard" || inst.zone === "exile") continue;
    if (COMBO_PIECES.has(inst.name)) owned.add(inst.name);
  }
  const out = new Set<number>();
  COMBOS.forEach((combo, k) => {
    if (combo.every((piece) => piece.some((n) => owned.has(n)))) out.add(k);
  });
  return out;
}

/** Nombre de pièces manquantes de chaque combo du joueur (seulement ceux dont il a au moins une pièce). */
function comboMissing(names: Set<string>, possible?: Set<number>): Map<number, number> {
  const out = new Map<number, number>();
  for (const name of names) for (const k of COMBO_PIECES.get(name) ?? []) {
    if (out.has(k) || (possible && !possible.has(k))) continue;
    out.set(k, COMBOS[k].filter((piece) => !piece.some((n) => names.has(n))).length);
  }
  return out;
}

/** Valeur des combos assemblés (ou presque) : garder ses pièces, aller chercher celle qui manque. */
function comboValue(s: GameState, id: number): number {
  let best = 0;
  for (const missing of comboMissing(comboNames(s, id), possibleCombos(s, id)).values()) best = Math.max(best, missing === 0 ? 6 : missing === 1 ? 1.5 : 0);
  return best;
}

/** La carte fait partie d'un combo dont le joueur a une autre pièce. */
function hasComboPartner(s: GameState, id: number, iid: string): boolean {
  const name = s.cards[iid]?.name ?? "";
  const ks = COMBO_PIECES.get(name);
  if (!ks) return false;
  const names = comboNames(s, id);
  names.delete(name);
  const possible = possibleCombos(s, id);
  return ks.some((k) => possible.has(k) && COMBOS[k].some((piece) => !piece.includes(name) && piece.some((n) => names.has(n))));
}

/** Une carte qui complète (ou fait avancer) un combo dont le joueur a déjà des pièces. */
function comboPieceScore(s: GameState, id: number, name: string): number {
  const ks = COMBO_PIECES.get(name);
  if (!ks) return 0;
  const names = comboNames(s, id);
  if (names.has(name)) return 0;
  const possible = possibleCombos(s, id);
  if (!ks.some((k) => possible.has(k))) return 0;
  const before = comboMissing(names, possible);
  let score = 0.5;
  for (const k of ks) {
    const m = before.get(k);
    if (m === 1) score = Math.max(score, 10);
    else if (m !== undefined) score = Math.max(score, 3);
  }
  return score;
}

/**
 * Cartes qui ramènent des artefacts du cimetière sur le champ de bataille.
 * Avec l'une d'elles, défausser un gros artefact (Daretti +2) prépare un coup gratuit.
 */
const ARTIFACT_RECURSION_PERMANENTS = new Set(["Daretti, Scrap Savant", "Feldon of the Third Path"]);
const ARTIFACT_RECURSION_SPELLS = new Set(["Trash for Treasure", "Scrap Mastery", "Daretti, Scrap Savant"]);

/** Valeur des artefacts chers du cimetière quand le joueur a de quoi les ramener. */
function graveyardValue(db: CardDb, s: GameState, id: number): number {
  const q = s.players[id];
  if (!q.graveyard.length || !hasArtifactRecursion(s, id)) return 0;
  const big = q.graveyard
    .map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined))
    .filter((c): c is Card => !!c && /Artifact/.test(c.typeLine) && !isLand(c))
    .map((c) => Math.max(0, c.cmc - 2) * 0.35)
    .sort((a, b) => b - a);
  // Les échanges se font un par un : seuls les deux meilleurs comptent vraiment.
  return (big[0] ?? 0) + 0.5 * (big[1] ?? 0);
}

/**
 * Menace d'un joueur : la force de ses créatures (son commandant compte double, à cause des 21 blessures),
 * ses autres permanents (planeswalkers, artefacts, enchantements), sa main, et surtout un combo prêt ou presque.
 */
export function threatOf(db: CardDb, s: GameState, id: number): number {
  let t = 0;
  for (const inst of battlefieldOf(s, id)) {
    const card = safe(() => cardData(db, inst), undefined as Card | undefined);
    if (!card || isLand(card)) continue;
    if (isCreature(card)) t += Math.max(0, safe(() => power(db, s, inst), 0)) * (inst.isCommander ? 2 : 1) + 0.5;
    else t += 0.4 * permanentValue(db, s, inst);
  }
  t += 0.4 * Math.min(s.players[id].hand.length, 8);
  // Une victoire alternative qui approche rend le joueur menaçant (Revel in Riches, Approach…).
  t += 0.6 * winProgress(db, s, id);
  for (const missing of comboMissing(comboNames(s, id), possibleCombos(s, id)).values()) t += missing === 0 ? 20 : missing === 1 ? 4 : 0;
  return t;
}

/**
 * Poids de chaque adversaire, fixé au début de la décision. En multijoueur, l'IA s'acharne
 * d'abord sur le joueur le plus menaçant (grosse armée, commandant dangereux, combo prêt) ;
 * viennent ensuite la rancune (ceux qui l'ont beaucoup blessée) et le joueur le plus faible (à achever).
 */
let focus: { me: number; weights: Record<number, number> } | null = null;

export function opponentWeights(s: GameState, me: number, db?: CardDb): Record<number, number> {
  const opps = s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost);
  const weights: Record<number, number> = {};
  const weakest = Math.min(...opps.map((q) => q.life - q.poison * 4 - Math.max(0, ...Object.values(q.commanderDamage))));
  const grudge = s.grudges?.[me] ?? {};
  const threats: Record<number, number> = {};
  if (db && opps.length > 1) for (const q of opps) threats[q.id] = threatOf(db, s, q.id);
  const top = Math.max(0, ...Object.values(threats));
  for (const q of opps) {
    let w = 1;
    // Menace : jusqu'à +2 pour le joueur le plus menaçant, si son avance est nette.
    if (top >= 4) w += 2 * Math.max(0, (threats[q.id] ?? 0) - top / 3) / (top - top / 3);
    // Le plus faible : on peut l'achever.
    if (opps.length > 1 && q.life - q.poison * 4 - Math.max(0, ...Object.values(q.commanderDamage)) === weakest) w += 0.5;
    // Rancune : jusqu'à +1 pour un joueur qui nous a fait très mal.
    w += Math.min(1, (grudge[q.id] ?? 0) / 15);
    weights[q.id] = w;
  }
  return weights;
}

/**
 * Note de la position du point de vue de `me` : sa valeur moins la moyenne (pondérée) de celle de ses adversaires.
 * Une partie gagnée vaut énormément, une partie perdue l'inverse.
 */
export function evaluate(db: CardDb, s: GameState, me: number): number {
  // Tour contrôlé (Mindslaver, Cruel Entertainment) : on joue pour le joueur visé, mais c'est le contrôleur qui juge.
  if (judging && me === judging.acting) me = judging.judge;
  if (s.players[me].lost) return -100000;
  // Troll à deux têtes : l'équipe gagne ou perd ensemble.
  if (s.winner !== null && sameTeam(s, s.winner, me)) return 100000;
  if (s.winner !== null) return -100000;
  const opps = s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost);
  if (!opps.length) return 100000;
  const weights = focus?.me === me ? focus.weights : opponentWeights(s, me, db);
  const hug = isGroupHug(s, me);
  let mine = playerValue(db, s, me, hug ? "hugSelf" : undefined);
  // Troll à deux têtes : le jeu du coéquipier compte presque autant que le sien (sans compter deux fois la vie partagée).
  const mate = teammateOf(s, me);
  if (mate !== undefined && !s.players[mate].lost) mine += 0.8 * (playerValue(db, s, mate, hug ? "hugSelf" : undefined) - lifeValue(s, mate));
  let total = 0;
  let wsum = 0;
  let top = -Infinity;
  for (const q of opps) {
    const v = playerValue(db, s, q.id, hug ? "hugOpp" : undefined);
    const w = weights[q.id] ?? 1;
    total += v * w;
    wsum += w;
    top = Math.max(top, v);
  }
  // Les adversaires éliminés comptent beaucoup (plus encore celui qu'on visait).
  let dead = 0;
  for (const q of s.players) if (isOpponent(s, me, q.id) && q.lost) dead += 60 * (weights[q.id] ?? 1);
  return mine - 0.8 * (total / wsum) - 0.2 * top + dead;
}

// ───────────────────────── Choix rapides (sans simulation) ─────────────────────────

const HARMFUL = /destroy|exile|damage|deals? \d|-\d+\/-\d+|gets? -|return target [^.]*to (its|their) owner's hand|tap target|counter target|sacrifice|can't (attack|block)|loses? all abilities|gain control|\bmills?\b/i;

function sourceText(db: CardDb, s: GameState, iid: string | undefined): string {
  if (!iid || !s.cards[iid]) return "";
  return safe(() => cardData(db, s.cards[iid]).oracleText, "");
}

function livingOpponents(s: GameState, me: number) {
  return s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost);
}

/** Note rapide d'une cible : plus c'est haut, mieux c'est (selon que l'effet est nuisible ou bénéfique). */
function quickTargetScore(db: CardDb, s: GameState, me: number, t: Target, harmful: boolean): number {
  if (t.kind === "player") {
    // Troll à deux têtes : le coéquipier est traité comme soi-même.
    const mine = sameTeam(s, t.player, me);
    if (harmful) return mine ? -50 : 20 - s.players[t.player].life * 0.2;
    return mine ? 20 : -50;
  }
  const inst = s.cards[t.iid];
  if (!inst) return -100;
  const mine = sameTeam(s, inst.controller, me);
  const value = inst.zone === "battlefield" ? permanentValue(db, s, inst) : cardValue(db, s, inst);
  if (inst.zone === "stack") return mine ? -50 : 10 + value;
  if (inst.zone === "graveyard") return mine ? value : value * 0.5; // la plupart des effets ciblant un cimetière profitent au lanceur
  return harmful === mine ? -value : value;
}

function quickTargets(db: CardDb, s: GameState, me: number, specs: TargetSpec[], sourceIid: string | undefined, harmful: boolean): Target[] | null {
  const out: Target[] = [];
  for (const spec of specs) {
    const options = safe(() => possibleTargets(s, db, spec, me, sourceIid), [] as Target[]).filter(
      (t) => !out.some((o) => o.kind === t.kind && (o.kind === "player" ? t.kind === "player" && o.player === t.player : t.kind === "card" && o.iid === t.iid)),
    );
    const all = options.length ? options : safe(() => possibleTargets(s, db, spec, me, sourceIid), [] as Target[]);
    if (!all.length) return null;
    all.sort((a, b) => quickTargetScore(db, s, me, b, harmful) - quickTargetScore(db, s, me, a, harmful));
    out.push(all[0]);
  }
  return out;
}

const MANA_ABILITY = /\{T\}[^.:]*: Add /;
const COLOR_SYMBOL: Record<string, RegExp> = { W: /\{W\}|Plains/, U: /\{U\}|Island/, B: /\{B\}|Swamp/, R: /\{R\}|Mountain/, G: /\{G\}|Forest/ };

/** Couleurs qu'un terrain (ou une source de mana) peut produire, d'après son texte et ses types. */
function producedColors(card: Card): string[] {
  const text = `${card.typeLine}\n${card.oracleText}`;
  if (/any color|any one color|mana of any|any type/i.test(text)) return ["W", "U", "B", "R", "G"];
  return Object.keys(COLOR_SYMBOL).filter((c) => COLOR_SYMBOL[c].test(text));
}

/**
 * Garde la main ? On compte les sources de mana (terrains, et pour moitié les petits artefacts
 * ou créatures qui produisent du mana : Sol Ring, Signets, elfes…), on vérifie qu'un terrain
 * donne une couleur du commandant et qu'il y a quelque chose à jouer dans les premiers tours.
 * Le premier mulligan est gratuit : on est exigeant ; ensuite on se contente de moins ; après deux, on garde.
 */
export function keepHand(db: CardDb, s: GameState, me: number): boolean {
  const p = s.players[me];
  if (p.mulligans >= 2) return true;
  const hand = p.hand.map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined)).filter((c): c is Card => !!c);
  const lands = hand.filter((c) => isLand(c));
  const spells = hand.filter((c) => !isLand(c));
  const rocks = spells.filter((c) => c.cmc <= 2 && MANA_ABILITY.test(c.oracleText));
  const sources = lands.length + 0.5 * rocks.length + (rocks.some((c) => c.name === "Sol Ring") ? 0.5 : 0);
  // Couleurs du commandant : au moins un terrain doit en produire une.
  const identity = new Set(Object.values(s.cards).filter((c) => c.owner === me && c.isCommander).flatMap((c) => safe(() => cardData(db, c).colorIdentity, [] as string[])));
  const colorOk = !identity.size || lands.length === 0 || lands.some((c) => producedColors(c).some((col) => identity.has(col as never)));
  // Quelque chose à jouer tôt : un sort qu'on pourra lancer d'ici le tour 3 avec ces sources.
  const early = spells.filter((c) => c.cmc <= Math.max(2, Math.floor(sources) + 1)).length;
  const strict = p.mulligans === 0;
  if (lands.length > (strict ? 5 : 6)) return false;
  if (lands.length === 0) return false;
  if (sources < (strict ? 2 : 1.5)) return false;
  if (!colorOk && strict) return false;
  if (early === 0 && strict && spells.length > 0) return false;
  // Commandant bon marché (Animar, Sai, Bristly Bill…) : c'est le moteur du deck, on veut le lancer
  // dès le tour 2 ou 3. Au mulligan gratuit, on refait une main qui ne donne pas toutes ses couleurs.
  if (strict && !commanderColorsCovered(db, s, me, hand)) return false;
  return true;
}

/** Les terrains et sources de mana de la main donnent-ils toutes les couleurs d'un commandant de valeur 3 ou moins ? */
function commanderColorsCovered(db: CardDb, s: GameState, me: number, hand: Card[]): boolean {
  const commanders = s.players[me].command.map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined)).filter((c): c is Card => !!c && c.cmc <= 3);
  if (!commanders.length) return true;
  const colors = new Set<string>();
  for (const c of hand) if (isLand(c) || (c.cmc <= 2 && MANA_ABILITY.test(c.oracleText))) for (const col of producedColors(c)) colors.add(col);
  return commanders.some((c) => (c.manaCost.match(/[WUBRG]/g) ?? []).every((col) => colors.has(col)));
}

/** Choix « défausse N cartes puis pioche autant » où l'on peut s'arrêter à zéro (Daretti +2, Restless Vents…). */
const LOOT_KEYS = new Set(["darettiLoot", "loot", "rummage"]);

/** Le joueur peut-il ramener un artefact de son cimetière (Daretti, Feldon, Scrap Mastery, emblème…) ? */
function hasArtifactRecursion(s: GameState, me: number): boolean {
  const q = s.players[me];
  const named = (iid: string, set: Set<string>) => set.has(s.cards[iid]?.name ?? "");
  return (
    !!q.darettiEmblem ||
    battlefieldOf(s, me).some((i) => ARTIFACT_RECURSION_PERMANENTS.has(i.name)) ||
    q.command.some((i) => named(i, ARTIFACT_RECURSION_SPELLS)) ||
    q.hand.some((i) => named(i, ARTIFACT_RECURSION_SPELLS))
  );
}

/**
 * Envie de défausser une carte de sa main (positif : mieux vaut la défausser et piocher à la place ;
 * négatif : à garder). Les gros artefacts partent au cimetière quand on peut les ramener (Daretti −2,
 * Scrap Mastery…), les terrains en trop et les cartes injouables aussi ; les autres sorts (destructions
 * de masse, Ugin, Chandra…) et les pièces de combo restent en main.
 */
function discardDesire(db: CardDb, s: GameState, me: number, iid: string, hand: string[]): number {
  const card = safe(() => cardData(db, s.cards[iid]), undefined as Card | undefined);
  if (!card) return 0;
  const lands = battlefieldOf(s, me).filter((i) => safe(() => isLand(cardData(db, i)), false));
  const landCount = lands.length;
  if (isLand(card)) {
    // On garde toujours un terrain à poser (le premier de la main), sauf avec énormément de mana.
    const firstLand = hand.find((i) => safe(() => isLand(cardData(db, s.cards[i])), false));
    if (iid === firstLand && landCount < 8) return -3;
    return landCount >= 6 ? 3 : landCount >= 4 ? 1 : -3;
  }
  if (hasComboPartner(s, me, iid)) return -20;
  // Couleur introuvable avec ses terrains (et ceux de sa main) : la carte ne se lancera pas.
  const sources = [...lands.map((i) => safe(() => cardData(db, i), undefined as Card | undefined)), ...hand.map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined))]
    .filter((c): c is Card => !!c && isLand(c));
  const colors = new Set(sources.flatMap(producedColors));
  const needed = [...new Set(card.manaCost.match(/[WUBRG]/g) ?? [])];
  if (sources.length && needed.some((c) => !colors.has(c))) return 4;
  if (/Artifact/.test(card.typeLine)) {
    // Gros artefact : défaussé, il revient gratuitement (Daretti −2, Scrap Mastery, Feldon…).
    if (hasArtifactRecursion(s, me) && card.cmc >= 5) return 4 + 0.3 * card.cmc;
    // Artefact qu'on ne lancera pas avant longtemps : on préfère une nouvelle carte.
    if (card.cmc > landCount + 3) return 1.5;
    if (hasArtifactRecursion(s, me) && card.cmc >= 4 && card.cmc > landCount + 1) return 0.5;
    return -1 - 0.2 * card.cmc;
  }
  // Les autres sorts (destructions de masse, planeswalkers, vol de cartes…) se gardent.
  return -3 - 0.3 * card.cmc;
}

/** Cartes de la main à défausser : les plus « défaussables » d'abord ; pour un pillage facultatif, seulement celles qu'on gagne à changer. */
function handDiscardChoice(db: CardDb, s: GameState, me: number, options: string[], min: number, max: number, optional: boolean): string[] {
  const hand = s.players[me].hand;
  const desire = new Map(options.map((i) => [i, discardDesire(db, s, me, i, hand)]));
  const ranked = [...options].sort((a, b) => desire.get(b)! - desire.get(a)!);
  const wanted = optional ? ranked.filter((i) => desire.get(i)! > 0).length : max;
  return ranked.slice(0, Math.max(min, Math.min(max, wanted)));
}

/** Un choix parmi les cartes de sa propre main (défausse) ? */
function isHandDiscard(s: GameState, p: Pending): boolean {
  if (p.kind !== "choosePermanents" || !p.options.length) return false;
  const hand = s.players[p.player].hand;
  return p.options.every((i) => hand.includes(i)) && /défauss|discard|loot|rummage|connive/i.test(`${p.key} ${p.prompt}`);
}

/** Cartes à mettre de côté (dessous de bibliothèque, défausse) : les moins utiles d'abord. */
function worstCards(db: CardDb, s: GameState, me: number, iids: string[], count: number): string[] {
  const lands = battlefieldOf(s, me).filter((i) => isLand(cardData(db, i))).length;
  const inHandLands = iids.filter((i) => isLand(cardData(db, s.cards[i]))).length;
  const score = (iid: string) => {
    const card = cardData(db, s.cards[iid]);
    if (isLand(card)) return lands + inHandLands >= 6 ? 0 : lands + inHandLands <= 3 ? 20 : 6;
    // On garde les pièces de combo dont on a déjà un partenaire, et les sorts qu'on pourra lancer bientôt.
    return 10 - Math.max(0, card.cmc - (lands + 1)) * 2 + (hasComboPartner(s, me, iid) ? 30 : 0);
  };
  return [...iids].sort((a, b) => score(a) - score(b)).slice(0, count);
}

function quickBlocks(db: CardDb, s: GameState, me: number): Block[] {
  const combat = s.combat;
  if (!combat) return [];
  // Les attaques sur nos planeswalkers se bloquent aussi (bon blocage ou échange), sans compter dans les dégâts au joueur.
  // Sans ça, les simulations d'attaque croyaient qu'un planeswalker n'est jamais défendu, et l'IA y envoyait ses créatures se faire tuer.
  // Troll à deux têtes : on bloque aussi les créatures qui attaquent son coéquipier (la vie est partagée).
  const incoming = combat.attacks.filter((a) => sameTeam(s, a.defender, me));
  const blockers = battlefieldOf(s, me).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false));
  const used = new Set<string>();
  const blocks: Block[] = [];
  let damage = incoming.filter((a) => !a.planeswalker).reduce((n, a) => n + Math.max(0, safe(() => power(db, s, s.cards[a.attacker]), 0)), 0);
  const life = s.players[me].life;
  const sorted = [...incoming].sort((a, b) => safe(() => power(db, s, s.cards[b.attacker]), 0) - safe(() => power(db, s, s.cards[a.attacker]), 0));
  for (const a of sorted) {
    const att = s.cards[a.attacker];
    if (!att || safe(() => hasKeyword(db, s, att, "Menace"), false)) continue;
    const options = blockers.filter((b) => !used.has(b.iid) && safe(() => canBlock(db, s, b, att), false));
    if (!options.length) continue;
    const outcome = (b: CardInstance) => fightOutcome(db, s, att, b);
    const good = options.filter((b) => outcome(b).blockerSurvives).sort((x, y) => Number(outcome(y).attackerDies) - Number(outcome(x).attackerDies) || permanentValue(db, s, x) - permanentValue(db, s, y))[0];
    let pick = good;
    if (!pick) {
      const trade = options.filter((b) => outcome(b).attackerDies && permanentValue(db, s, b) <= permanentValue(db, s, att)).sort((x, y) => permanentValue(db, s, x) - permanentValue(db, s, y))[0];
      pick = trade;
    }
    if (!pick && damage >= life && !a.planeswalker) pick = [...options].sort((x, y) => permanentValue(db, s, x) - permanentValue(db, s, y))[0];
    if (pick) {
      used.add(pick.iid);
      blocks.push({ blocker: pick.iid, attacker: a.attacker });
      if (!a.planeswalker && !safe(() => hasKeyword(db, s, att, "Trample"), false)) damage -= Math.max(0, safe(() => power(db, s, att), 0));
    }
  }
  return blocks;
}

/** Issue d'un duel entre un attaquant et un bloqueur (sans tours de magie). */
export function fightOutcome(db: CardDb, s: GameState, att: CardInstance, blk: CardInstance) {
  const ap = Math.max(0, safe(() => power(db, s, att), 0));
  const at = safe(() => toughness(db, s, att), 1) - att.damage;
  const bp = Math.max(0, safe(() => power(db, s, blk), 0));
  const bt = safe(() => toughness(db, s, blk), 1) - blk.damage;
  const kw = (i: CardInstance, k: string) => safe(() => hasKeyword(db, s, i, k), false);
  const indA = kw(att, "Indestructible");
  const indB = kw(blk, "Indestructible");
  const firstA = kw(att, "First strike") || kw(att, "Double strike");
  const firstB = kw(blk, "First strike") || kw(blk, "Double strike");
  const aKills = !indB && (ap >= bt || (ap > 0 && kw(att, "Deathtouch")));
  const bKills = !indA && (bp >= at || (bp > 0 && kw(blk, "Deathtouch")));
  if (firstA && !firstB && aKills) return { attackerDies: false, blockerSurvives: false };
  if (firstB && !firstA && bKills) return { attackerDies: true, blockerSurvives: true };
  return { attackerDies: bKills, blockerSurvives: !aKills };
}

/** Attaque rapide (pour les simulations) : les créatures qui ne risquent rien, vers l'adversaire le plus faible. */
function quickAttacks(db: CardDb, s: GameState, me: number): Attack[] {
  // Blazing Archon, Ghostly Prison, Sphere of Safety : l'attaque rapide évite les joueurs protégés.
  const foes = livingOpponents(s, me).filter((q) => !safe(() => cantBeAttacked(db, s, q.id), false) && safe(() => attackTaxFor(db, s, q.id), 0) === 0 && !attackBanned(s, me, q.id));
  if (!foes.length) return [];
  const weights = focus?.me === me ? focus.weights : opponentWeights(s, me, db);
  const target = [...foes].sort((a, b) => (weights[b.id] ?? 1) - (weights[a.id] ?? 1) || a.life - b.life)[0];
  const blockers = battlefieldOf(s, target.id).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false));
  return battlefieldOf(s, me)
    .filter((i) => safe(() => canAttack(db, s, i), false))
    .filter((i) => blockers.every((b) => !safe(() => canBlock(db, s, b, i), false) || !fightOutcome(db, s, i, b).attackerDies || !fightOutcome(db, s, i, b).blockerSurvives))
    .map((i) => ({ attacker: i.iid, defender: forcedDefender(s, i, me) ?? target.id }));
}

function forcedDefender(s: GameState, inst: CardInstance, me: number): number | undefined {
  if (inst.mustAttack !== undefined && !s.players[inst.mustAttack]?.lost) return inst.mustAttack;
  // Public Enemy : il faut attaquer le contrôleur de la créature enchantée.
  const db = aiDb;
  if (db) {
    const req = safe(() => requiredDefenders(db, s, inst), [] as number[]);
    if (req.length) return req.find((d) => d !== inst.goadedBy) ?? req[0];
  }
  // Xantcha : jamais contre son propriétaire.
  const barred = db && safe(() => cantAttackOwner(db, s, inst), false) ? inst.owner : undefined;
  // Adversaires qu'on peut vraiment attaquer : pas Blazing Archon, Orzhov Advokist, ni une attaque à payer (Ghostly Prison).
  const open = livingOpponents(s, me).filter(
    (q) =>
      q.id !== barred &&
      !inst.cantAttack?.includes(q.id) &&
      !attackBanned(s, me, q.id) &&
      (!db || (!safe(() => cantBeAttacked(db, s, q.id), false) && safe(() => attackTaxFor(db, s, q.id), 0) === 0)),
  );
  if (inst.goadedBy !== undefined) {
    // Provoquée (ou Maximum Carnage) : un autre joueur que celui qui l'a provoquée, sinon lui ; personne si aucun n'est attaquable.
    const other = open.find((q) => q.id !== inst.goadedBy) ?? open.find((q) => q.id === inst.goadedBy);
    return other?.id;
  }
  if (barred !== undefined) return open[0]?.id;
  return undefined;
}

/** Tour contrôlé en cours de décision : le joueur qui agit et celui qui juge les positions (son contrôleur). */
let judging: { acting: number; judge: number } | null = null;

/** Base de cartes de la dernière décision (pour les petites aides qui n'en reçoivent pas). */
let aiDb: CardDb | null = null;

/** Réponse rapide à un choix en attente (utilisée dans les simulations et en dernier recours). */
export function quickChoice(db: CardDb, s: GameState, p: Pending): Action[] {
  aiDb = db;
  const me = p.player;
  const copies = copyTargetChoice(db, s, p);
  if (copies) return copies;
  const scripted = scriptedChoice(db, s, p);
  if (scripted) return scripted;
  switch (p.kind) {
    case "mulligan":
      return [{ type: keepHand(db, s, me) ? "keep" : "mulligan", player: me }];
    case "bottom":
      return [{ type: "bottom", player: me, iids: worstCards(db, s, me, s.players[me].hand, p.count) }];
    case "discard":
      return [{ type: "discard", player: me, iids: worstCards(db, s, me, s.players[me].hand, p.count) }];
    case "declareAttackers":
      return [{ type: "declareAttackers", player: me, attacks: quickAttacks(db, s, me) }];
    case "declareBlockers":
      return [{ type: "declareBlockers", player: me, blocks: quickBlocks(db, s, me) }];
    case "search": {
      const land = safe(() => landSearchChoice(db, s, p), null);
      if (land) return land;
      // Une pièce de combo qui manque passe avant tout le reste.
      const score = (iid: string) => cardValue(db, s, s.cards[iid]) + comboPieceScore(s, me, s.cards[iid]?.name ?? "");
      const ranked = [...p.options].sort((a, b) => score(b) - score(a));
      const n = p.to === "exile" ? p.min : p.max;
      return [{ type: "choose", player: me, iids: ranked.slice(0, Math.max(p.min, Math.min(n, ranked.length))) }];
    }
    case "spellTargets": {
      const specs = safe(() => stackItemSpecs(db, s, { id: "", iid: p.iid, name: "", controller: me, targets: [], x: 0, label: "" }), [] as TargetSpec[]);
      const t = quickTargets(db, s, me, specs, p.iid, HARMFUL.test(sourceText(db, s, p.iid)));
      return [{ type: "choose", player: me, targets: t ?? [] }];
    }
    case "triggerTargets": {
      const specs = safe(() => stackItemSpecs(db, s, p.item), [] as TargetSpec[]);
      const text = sourceText(db, s, p.item.source) || p.item.label;
      const src = p.item.source ? s.cards[p.item.source] : undefined;
      // The Ozolith : des marqueurs -1/-1 se donnent à un adversaire, des +1/+1 à soi.
      const harmful = src?.name === "The Ozolith" ? counterBalance(src) < 0 : HARMFUL.test(text);
      const t = quickTargets(db, s, me, specs, p.item.source, harmful);
      return [{ type: "choose", player: me, targets: t ?? [] }];
    }
    case "yesNo":
      if (p.key === "ozolithMove") return [{ type: "choose", player: me, yes: ozolithWantsMove(s, me, p.data) }];
      return [{ type: "choose", player: me, yes: true }];
    case "chooseMode":
      return (
        safe(() => sliverTypeChoice(db, s, p), null) ??
        safe(() => revokerChoice(db, s, p), null) ??
        safe(() => colorChoice(db, s, p), null) ??
        safe(() => redirectChoice(db, s, p), null) ?? [{ type: "choose", player: me, mode: 0 }]
      );
    case "choosePermanents": {
      // Défausse depuis sa main : les cartes les moins utiles (gros artefacts à ramener, terrains en trop), jamais les meilleurs sorts.
      if (isHandDiscard(s, p)) return [{ type: "choose", player: me, iids: handDiscardChoice(db, s, me, p.options, p.min, p.min > 0 ? p.min : p.max, LOOT_KEYS.has(p.key)) }];
      // Seuls ses propres permanents en jeu se sacrifient ; une carte de son cimetière à reprendre se choisit au mieux.
      const own = p.options.filter((i) => s.cards[i]?.controller === me && s.cards[i]?.zone === "battlefield");
      // Choisir ses propres permanents = en général les sacrifier : les moins précieux, le minimum.
      if (own.length >= p.options.length / 2) {
        const ranked = [...p.options].sort((a, b) => valueAnywhere(db, s, a) - valueAnywhere(db, s, b));
        return [{ type: "choose", player: me, iids: ranked.slice(0, p.min) }];
      }
      const ranked = [...p.options].sort((a, b) => valueAnywhere(db, s, b) - valueAnywhere(db, s, a));
      return [{ type: "choose", player: me, iids: ranked.slice(0, p.max) }];
    }
  }
}

/** Bilan des marqueurs d'un permanent : positif s'ils aident la créature qui les porte (+1/+1, vol...), négatif sinon (-1/-1, étourdissement). */
function counterBalance(inst: CardInstance | undefined): number {
  let n = 0;
  for (const [k, v] of Object.entries(inst?.counters ?? {})) {
    if (v <= 0) continue;
    if (k === "-1/-1" || /stun|étourdissement/i.test(k)) n -= v;
    else if (k === "+1/+1") n += v;
    else n += 0.5 * v;
  }
  return n;
}

/** The Ozolith : déplacer ses marqueurs seulement si ça aide (bons marqueurs sur sa créature, mauvais sur celle d'un adversaire). */
function ozolithWantsMove(s: GameState, me: number, data: Record<string, unknown>): boolean {
  const target = s.cards[data.to as string];
  if (!target || target.zone !== "battlefield") return false;
  const balance = counterBalance(s.cards[data.from as string]);
  const mine = sameTeam(s, target.controller, me);
  return balance > 0 ? mine : balance < 0 ? !mine : false;
}

function valueAnywhere(db: CardDb, s: GameState, iid: string): number {
  const inst = s.cards[iid];
  if (!inst) return 0;
  return inst.zone === "battlefield" ? permanentValue(db, s, inst) : cardValue(db, s, inst);
}

// ───────────────────────── Simulation ─────────────────────────

/** Applique des actions ; renvoie null si le moteur les refuse. */
export function tryActions(db: CardDb, s: GameState, actions: Action[]): GameState | null {
  try {
    let t = s;
    for (const a of actions) t = applyAction(db, t, a);
    return t;
  } catch {
    return null;
  }
}

/** Copie légère pour simuler : sans le journal (inutile et coûteux à recopier). */
function simCopy(s: GameState): GameState {
  // Le hasard (mélanges) est tiré autrement que dans la vraie partie : l'IA ne connaît pas l'issue d'un mélange à l'avance.
  return { ...s, rng: (Math.imul(s.rng ^ 0x5bd1e995, 2654435761) >>> 0) || 1, log: [], loopWatch: undefined, loopOffer: undefined };
}

/**
 * Laisse la partie avancer avec des choix rapides (tout le monde passe, choix par défaut)
 * jusqu'à ce que `done` soit vrai, ou que la partie se termine.
 */
export function rollout(db: CardDb, start: GameState, done: (s: GameState) => boolean, steps = ROLLOUT_STEPS): GameState {
  let s = start;
  for (let k = 0; k < steps; k++) {
    if (s.winner !== null || done(s)) return s;
    const who = whoMustAct(s);
    if (who === null) return s;
    const actions: Action[] = s.pending ? quickChoice(db, s, s.pending) : [{ type: "pass", player: s.priority }];
    let next = tryActions(db, s, actions);
    if (!next && s.pending) next = fallbackChoice(db, s, s.pending);
    if (!next) return s;
    s = next;
  }
  return s;
}

/** Réponses simples à essayer quand le choix rapide est refusé. */
function fallbackTries(db: CardDb, s: GameState, p: Pending): Action[][] {
  const me = p.player;
  const tries: Action[][] = [];
  if (p.kind === "declareAttackers") {
    tries.push([{ type: "declareAttackers", player: me, attacks: [] }]);
    // Attaques obligatoires : toutes les créatures forcées, vers chaque adversaire possible.
    const able = battlefieldOf(s, me).filter((i) => safe(() => canAttack(db, s, i), false));
    for (const subset of [able.filter((i) => i.goadedBy !== undefined || i.mustAttack !== undefined), able]) {
      for (const foe of livingOpponents(s, me)) {
        tries.push([{ type: "declareAttackers", player: me, attacks: subset.map((i) => ({ attacker: i.iid, defender: forcedDefender(s, i, me) ?? foe.id })) }]);
      }
    }
  }
  if (p.kind === "declareBlockers") tries.push([{ type: "declareBlockers", player: me, blocks: [] }]);
  if (p.kind === "yesNo") tries.push([{ type: "choose", player: me, yes: false }]);
  if (p.kind === "chooseMode") for (let m = 1; m < p.modes.length; m++) tries.push([{ type: "choose", player: me, mode: m }]);
  if (p.kind === "search" || p.kind === "choosePermanents") {
    tries.push([{ type: "choose", player: me, iids: p.options.slice(0, p.min) }]);
    tries.push([{ type: "choose", player: me, iids: p.options.slice(0, p.max) }]);
  }
  if (p.kind === "spellTargets" || p.kind === "triggerTargets") tries.push([{ type: "choose", player: me, targets: [] }], [{ type: "choose", player: me, yes: false }]);
  if (p.kind === "discard" || p.kind === "bottom") tries.push([{ type: p.kind, player: me, iids: s.players[me].hand.slice(0, p.count) }]);
  if (p.kind === "mulligan") tries.push([{ type: "keep", player: me }]);
  return tries;
}

function fallbackChoice(db: CardDb, s: GameState, p: Pending): GameState | null {
  for (const t of fallbackTries(db, s, p)) {
    const next = tryActions(db, s, t);
    if (next) return next;
  }
  return null;
}

/** Point d'arrêt : plus de pile au-delà de `depth`, aucun choix en attente. */
function settledAt(depth: number) {
  return (s: GameState) => !s.pending && s.stack.length <= depth && !s.triggers.length;
}

/** Point d'arrêt : on a quitté l'étape (ou la phase de combat) en cours, pile vide. */
function pastStep(start: GameState) {
  const combat = ["beginCombat", "declareAttackers", "declareBlockers", "firstStrikeDamage", "combatDamage"];
  const inCombat = combat.includes(start.step);
  const turn = start.turn;
  return (s: GameState) => {
    if (s.pending || s.stack.length) return false;
    if (s.turn !== turn) return true;
    if (inCombat) return !combat.includes(s.step);
    return s.step !== start.step;
  };
}

// ───────────────────────── Coups candidats ─────────────────────────

interface Candidate {
  label: string;
  actions: Action[];
  /** Capacité activée : il faut un gain net pour la jouer. */
  ability?: boolean;
  /**
   * Capacité à garder pour le dernier moment : à vitesse d'éphémère, elle engage ou sacrifie une de nos créatures
   * (on perdrait un bloqueur) ou sacrifie son permanent (bibelot, Sakura-Tribe Elder). Le meilleur moment est la fin
   * du tour du joueur qui nous précède : la créature se dégage aussitôt, et la carte piochée arrive à notre entretien.
   */
  lastMoment?: boolean;
  /** La capacité engage la créature qui la porte ({T}) : elle ne pourrait plus attaquer ni bloquer. */
  tapsCreature?: boolean;
}

/** Choix des cartes à payer en coût supplémentaire : les moins précieuses. */
function cheapest(db: CardDb, s: GameState, iids: string[], n: number): string[] | null {
  if (iids.length < n) return null;
  // Jamais une pièce de combo dont on a le partenaire (défausse pour Survival of the Fittest…), sauf s'il le faut.
  const cost = (iid: string) => valueAnywhere(db, s, iid) + (hasComboPartner(s, s.cards[iid]?.controller ?? s.cards[iid]?.owner ?? 0, iid) ? 20 : 0);
  return [...iids].sort((a, b) => cost(a) - cost(b)).slice(0, n);
}

/** Cibles possibles d'un sort ou d'une capacité, élaguées aux plus intéressantes. */
function targetOptions(db: CardDb, s: GameState, me: number, specs: TargetSpec[], sourceIid: string | undefined, limit = 10): Target[][] {
  if (!specs.length) return [[]];
  const text = sourceText(db, s, sourceIid);
  const harmful = HARMFUL.test(text);
  const perSpec = specs.map((spec) => {
    const all = safe(() => possibleTargets(s, db, spec, me, sourceIid), [] as Target[]);
    // On garde les meilleures dans les deux sens (nuisible / bénéfique) : la simulation tranchera.
    const a = [...all].sort((x, y) => quickTargetScore(db, s, me, y, harmful) - quickTargetScore(db, s, me, x, harmful)).slice(0, 5);
    const b = [...all].sort((x, y) => quickTargetScore(db, s, me, y, !harmful) - quickTargetScore(db, s, me, x, !harmful)).slice(0, 2);
    const seen = new Set<string>();
    return [...a, ...b].filter((t) => {
      const k = t.kind === "player" ? `p${t.player}` : t.iid;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  });
  if (perSpec.some((o) => !o.length)) return [];
  // Produit cartésien limité, sans cibler deux fois la même chose.
  let combos: Target[][] = [[]];
  for (const opts of perSpec) {
    const next: Target[][] = [];
    for (const c of combos) for (const t of opts) {
      const k = t.kind === "player" ? `p${t.player}` : t.iid;
      if (c.some((o) => (o.kind === "player" ? `p${o.player}` : o.iid) === k) && opts.length > 1) continue;
      next.push([...c, t]);
      if (next.length >= limit) break;
    }
    combos = next.slice(0, limit);
  }
  return combos;
}

/** Plus grande valeur de X qu'on peut payer. */
function maxX(db: CardDb, s: GameState, me: number, iid: string, mode?: string): number {
  const sources = battlefieldOf(s, me).filter((i) => !i.tapped).length + Object.values(s.players[me].manaPool).reduce((a, b) => a + b, 0) + s.players[me].restricted.reduce((a, r) => a + r.n, 0);
  for (let x = Math.min(sources, 20); x >= 1; x--) if (planAutoTap(db, s, me, iid, x, mode)) return x;
  return 0;
}

/**
 * Mana supplémentaire tiré des capacités de mana qui engagent d'autres permanents
 * (Urza : « engager un artefact dégagé : ajouter {U} »). Le moteur ne les compte pas dans
 * le paiement automatique : on prépare des états avec 1, 2, 3… mana de plus dans la réserve.
 * On engage d'abord les artefacts inutiles (ni mana, ni créature), puis les plus petites créatures.
 */
export interface ManaBoost {
  pre: Action[];
  state: GameState;
}

export function manaBoosts(db: CardDb, s: GameState, me: number, limit = 16): ManaBoost[] {
  const out: ManaBoost[] = [{ pre: [], state: s }];
  let t = s;
  let pre: Action[] = [];
  for (let k = 0; k < limit; k++) {
    let step: Action | null = null;
    for (const inst of battlefieldOf(t, me)) {
      const list = safe(() => abilityList(db, t, inst), []);
      for (let index = 0; index < list.length && !step; index++) {
        const ab = list[index].ab;
        if (!ab.isMana) continue;
        const cost = safe(() => costOf(db, t, ab, inst), undefined);
        if (!cost?.tapCreatures || cost.mana || cost.life || cost.sacrifice || cost.sacrificeSelf) continue;
        if (safe(() => cannotActivate(db, t, me, inst, index), "x") !== null) continue;
        const options = battlefieldOf(t, me)
          .filter((i) => !i.tapped && i.iid !== inst.iid && safe(() => cost.tapCreatures!.filter(db, t, i), false))
          // Les artefacts qui produisent eux-mêmes du mana servent au paiement normal.
          .filter((i) => !safe(() => manaOptions(db, t, i).length > 0, false))
          .sort((a, b) => {
            const ca = safe(() => isCreature(cardData(db, a)), false) ? 1 : 0;
            const cb = safe(() => isCreature(cardData(db, b)), false) ? 1 : 0;
            return ca - cb || permanentValue(db, t, a) - permanentValue(db, t, b);
          });
        if (options.length < cost.tapCreatures.n) continue;
        step = { type: "activate", player: me, iid: inst.iid, ability: index, costChoices: options.slice(0, cost.tapCreatures.n).map((i) => i.iid) };
      }
      if (step) break;
    }
    if (!step) break;
    const next = tryActions(db, t, [step]);
    if (!next) break;
    t = next;
    pre = [...pre, step];
    out.push({ pre, state: t });
  }
  // Signets et terrains filtres (Izzet Signet, Cascade Bluffs…) : « {1}, {T} : ajouter deux manas ».
  const filters = safe(() => filterBoosts(db, t, pre, me), []);
  out.push(...filters);
  if (filters.length) ({ state: t, pre } = filters[filters.length - 1]);
  // Terrains de stockage (Rushwood Grove…) : retirer des marqueurs pour du mana, le moins possible d'abord.
  out.push(...safe(() => storageBoosts(db, t, pre, me), []));
  return out;
}

/** Couleurs demandées par les cartes en main (pour choisir quel mana un filtre produit). */
function handColorDemand(db: CardDb, s: GameState, me: number): Partial<Record<ManaColor, number>> {
  const demand: Partial<Record<ManaColor, number>> = {};
  for (const iid of [...s.players[me].hand, ...s.players[me].command]) {
    const mc = safe(() => cardData(db, s.cards[iid]).manaCost ?? "", "");
    for (const m of mc.matchAll(/\{([WUBRG])(?:\/[WUBRGP])?\}/g)) demand[m[1] as ManaColor] = (demand[m[1] as ManaColor] ?? 0) + 1;
  }
  return demand;
}

/**
 * Capacités de mana qui coûtent du mana en plus de {T} : Signets ({1}, {T} : ajouter {U}{R}) et terrains filtres
 * (Cascade Bluffs, Flooded Grove, Rugged Prairie : {U/R}, {T} : ajouter {U}{U}, {U}{R} ou {R}{R}).
 * Le paiement automatique ne sait engager que des sources « {T} : ajouter », donc ces cartes restaient inutilisées.
 * On prépare, à la suite, un état par activation possible : on paie le coût du filtre avec les autres sources,
 * puis on l'active. Chaque filtre donne un état par choix de couleurs ; on enchaîne avec celui qui sert le mieux la main.
 */
export function filterBoosts(db: CardDb, start: GameState, pre: Action[], me: number): ManaBoost[] {
  const out: ManaBoost[] = [];
  const demand = handColorDemand(db, start, me);
  let t = start;
  let done = pre;
  for (const inst of battlefieldOf(start, me)) {
    if (inst.tapped) continue;
    const list = safe(() => abilityList(db, t, inst), []);
    let best: { boost: ManaBoost; score: number } | null = null;
    for (let index = 0; index < list.length; index++) {
      const ab = list[index].ab;
      if (!ab.isMana) continue;
      const cost = safe(() => costOf(db, t, ab, inst), undefined);
      if (!cost?.tap || !cost.mana || cost.life || cost.sacrifice || cost.sacrificeSelf || cost.tapCreatures || cost.discard || cost.removeCounters || cost.putCounter || cost.exileSelf) continue;
      if (safe(() => cannotActivate(db, t, me, inst, index), "x") !== null) continue;
      const taps = safe(() => planManaPayment(db, t, me, cost.mana!, 0, { abilitySource: inst }), null);
      if (!taps || taps.some((m) => m.iid === inst.iid)) continue;
      const steps: Action[] = [
        ...taps.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })),
        { type: "activate", player: me, iid: inst.iid, ability: index, x: 0, targets: [] },
      ];
      const next = tryActions(db, t, steps);
      if (!next) continue;
      const boost = { pre: [...done, ...steps], state: next };
      out.push(boost);
      const before = t.players[me].manaPool;
      const after = next.players[me].manaPool;
      const score = (Object.keys(after) as ManaColor[]).reduce((n, c) => n + Math.max(0, after[c] - before[c]) * (demand[c] ?? 0), 0);
      if (!best || score > best.score) best = { boost, score };
    }
    if (best) {
      t = best.boost.state;
      done = best.boost.pre;
    }
  }
  return out;
}

/**
 * Convocation et improvisation : capacités de mana d'une carte en main (« engager une créature / un artefact
 * pour payer {1} »), réservées à ce sort (Chief Engineer, Chord of Calling, Whir of Invention, Kappa Cannoneer…).
 * Pour chaque état de départ, on ajoute 1, 2, 3… permanents engagés. Les artefacts « gratuits » (ni créature,
 * ni source de mana, ni capacité {T}) passent avant les terrains ; les créatures seulement s'il en faut.
 */
export function handTapBoosts(db: CardDb, s: GameState, me: number, iid: string, base: ManaBoost[]): ManaBoost[] {
  const inst = s.cards[iid];
  if (!inst || inst.zone !== "hand") return base;
  const list = safe(() => abilityList(db, s, inst), []);
  const index = list.findIndex(({ ab }) => ab.isMana && ab.zone === "hand" && !!safe(() => costOf(db, s, ab, inst), undefined)?.tapCreatures);
  if (index < 0) return base;
  const card = safe(() => cardData(db, inst), undefined as Card | undefined);
  if (!card) return base;
  const cmc = Math.max(card.cmc ?? 0, safe(() => parseCost(card.manaCost ?? "").generic, 0));
  const hasX = safe(() => parseCost(card.manaCost ?? "").x > 0, false);
  const max = hasX ? 10 : cmc;
  if (max <= 0) return base;
  const tapAbility = (t: GameState, i: CardInstance) => safe(() => abilityList(db, t, i).some(({ ab }) => !ab.isMana && !!costOf(db, t, ab, i)?.tap), false);
  const free = (t: GameState, i: CardInstance) => !safe(() => isCreature(cardData(db, i)), false) && !tapAbility(t, i);
  const extend = (b: ManaBoost): ManaBoost[] => {
    const steps: ManaBoost[] = [];
    let t = b.state;
    let pre = b.pre;
    for (let k = 0; k < max; k++) {
      const ab = safe(() => abilityList(db, t, t.cards[iid]), [])[index]?.ab;
      const cost = ab && safe(() => costOf(db, t, ab, t.cards[iid]), undefined);
      if (!cost?.tapCreatures) break;
      const pick = battlefieldOf(t, me)
        .filter((i) => !i.tapped && safe(() => cost.tapCreatures!.filter(db, t, i), false))
        // Les sources de mana servent déjà au paiement normal.
        .filter((i) => !safe(() => manaOptions(db, t, i).length > 0, false))
        .sort((a, c) => (free(t, a) ? 0 : 1) - (free(t, c) ? 0 : 1) || (tapAbility(t, a) ? 1 : 0) - (tapAbility(t, c) ? 1 : 0) || permanentValue(db, t, a) - permanentValue(db, t, c))[0];
      if (!pick) break;
      const step: Action = { type: "activate", player: me, iid, ability: index, costChoices: [pick.iid] };
      const next = tryActions(db, t, [step]);
      if (!next) break;
      t = next;
      pre = [...pre, step];
      steps.push({ pre, state: t, free: free(b.state, pick) } as ManaBoost & { free: boolean });
    }
    // D'abord tous les permanents gratuits (on garde les terrains), puis le moins de créatures possible.
    const nFree = (steps as (ManaBoost & { free: boolean })[]).filter((x) => x.free).length;
    return nFree > 0 && !hasX ? [steps[nFree - 1], b, ...steps.slice(nFree)] : [b, ...steps];
  };
  const last = base.length > 1 ? [base[base.length - 1]] : [];
  return [...extend(base[0]), ...base.slice(1, -1), ...last.flatMap(extend)];
}

/** Paie avec le moins de mana supplémentaire possible : renvoie les actions de mana, ou null. */
function payWith(boosts: ManaBoost[], plan: (t: GameState) => Action[] | null): Action[] | null {
  for (const b of boosts) {
    const taps = safe(() => plan(b.state), null);
    if (taps) return [...b.pre, ...taps];
  }
  return null;
}

/** Nombre de fois où le joueur a lancé ce sort pendant le tour (d'après le journal). */
function castsThisTurn(s: GameState, me: number, name: string): number {
  const who = `${s.players[me].name} lance ${name}`;
  let n = 0;
  for (let i = s.log.length - 1; i >= 0 && s.log[i].turn === s.turn; i--) if (s.log[i].text.startsWith(who)) n++;
  return n;
}

function castCandidates(db: CardDb, s: GameState, me: number, instantOnly: boolean, boosts: ManaBoost[] = [{ pre: [], state: s }]): Candidate[] {
  const p = s.players[me];
  const out: Candidate[] = [];
  const seenNames = new Set<string>();
  // Dessus de la bibliothèque : seulement s'il peut être lancé de là (Bolas's Citadel, Realmwalker…), vérifié par canCastNow.
  // Cimetières : flashback, Past in Flames, emblème de Jaya, The Great Work (les modes « depuis le cimetière »).
  const yards = s.players.flatMap((q) => q.graveyard).filter((iid) => s.cards[iid] && safe(() => altModes(db, s, me, s.cards[iid]).some((a) => a.fromGraveyard), false));
  for (const iid of [...new Set([...p.hand, ...p.command, ...playableExile(s, me), ...p.library.slice(0, 1), ...yards])]) {
    const inst = s.cards[iid];
    if (!inst) continue;
    const card = safe(() => cardData(db, inst), undefined as Card | undefined);
    if (!card || (isLand(card) && !card.faces)) continue;
    // Pièce de combo gardée pour le combo (Ancestral Statue avant qu'Animar ait ses marqueurs, Walking Ballista…).
    if (safe(() => comboHold(db, s, me, iid), false)) continue;
    // Petit sort qui attend son commandant moteur (Ornithopter avant Sai, un elfe avant Animar).
    if (safe(() => chainHold(db, s, me, iid), false)) continue;
    // Garde-fou : un même sort relancé sans fin dans le tour (boucle gratuite qui ne mène nulle part).
    if (castsThisTurn(s, me, inst.name) >= 12) continue;
    // Maximum Carnage force aussi nos propres créatures à attaquer ce tour-ci : on le garde pour après le combat.
    if (inst.name === "Maximum Carnage" && isActive(s, me) && s.step === "main1" && battlefieldOf(s, me).some((c) => safe(() => canAttack(db, s, c), false))) continue;
    const modes: (string | undefined)[] = [undefined, ...safe(() => altModes(db, s, me, inst).map((a) => a.key), [] as string[])];
    for (const mode of modes) {
      if (!safe(() => canCastNow(db, s, me, inst, mode), false)) continue;
      if (instantOnly && !/Instant/.test(card.typeLine) && !safe(() => hasKeyword(db, s, inst, "Flash"), false) && !card.keywords.includes("Flash")) continue;
      // Deux exemplaires identiques : on n'en essaie qu'un.
      const key = `${inst.name}|${mode ?? ""}|${inst.zone}`;
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      const cost = safe(() => spellManaCost(db, inst, mode), "");
      const hasX = safe(() => parseCost(cost).x > 0, false);
      const spellBoosts = safe(() => handTapBoosts(db, s, me, iid, boosts), boosts);
      const x = hasX ? Math.max(...spellBoosts.map((b) => maxX(db, b.state, me, iid, mode))) : 0;
      if (hasX && x === 0) continue;
      const taps = payWith(spellBoosts, (t) => planAutoTap(db, t, me, iid, x, mode)?.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })) ?? null);
      if (!taps) continue;
      let costChoices: string[] | undefined;
      const extra = safe(() => additionalCost(db, inst, mode), undefined);
      if (extra) {
        const pool = extra.zone === "hand" ? p.hand : battlefieldOf(s, me).map((i) => i.iid);
        const ok = pool.filter((c) => c !== iid && safe(() => extra.filter(db, s, s.cards[c], inst), false));
        const pick = cheapest(db, s, ok, extra.count ?? 1);
        if (!pick) continue;
        costChoices = pick;
      }
      const script = safe(() => stackItemSpecs(db, { ...s, cards: { ...s.cards, [iid]: { ...inst, castMode: mode } } }, { id: "", iid, name: "", controller: me, targets: [], x, label: "" }), [] as TargetSpec[]);
      for (const targets of targetOptions(db, s, me, script, iid)) {
        out.push({
          label: `${inst.name}${mode ? ` (${mode})` : ""}`,
          actions: [...taps, { type: "cast", player: me, iid, x, targets, mode, costChoices }],
        });
      }
    }
  }
  return out;
}

/** Capacité d'un terrain qui le transforme lui-même en créature (Mishra's Factory, Inkmoth Nexus, Mutavault…). */
function landAnimation(db: CardDb, s: GameState, inst: CardInstance, label: string): boolean {
  if (inst.zone !== "battlefield" || !/devient (un|une) /.test(label) || /un terrain|une de tes|une autre|un permanent|une créature devient|copie/.test(label)) return false;
  return safe(() => isLand(cardData(db, inst)), false) && !safe(() => isCreature(cardData(db, inst)), false);
}

/**
 * Animer un terrain dégagé ne sert qu'à attaquer (phase principale 1 de son tour, terrain là depuis le début du tour)
 * ou à bloquer (quand on est attaqué). Sinon on paie du mana pour rien.
 */
function animationUseful(s: GameState, me: number, inst: CardInstance): boolean {
  // Engagé, il ne pourrait ni attaquer ni bloquer.
  if (inst.tapped) return false;
  if (isActive(s, me)) return s.step === "main1" && !inst.sick;
  return s.step === "declareAttackers" && !!s.combat?.attacks.some((a) => sameTeam(s, a.defender, me));
}

/** Capacité qui ne coûte rien : ni mana, ni engagement, ni sacrifice, ni défausse, ni marqueurs, ni points de vie. */
function freeAbility(c: AbilityCost | undefined): boolean {
  if (!c) return true;
  const mana = !!c.mana && !/^(\{0\})?$/.test(c.mana.trim());
  return !mana && !c.tap && !c.life && !c.sacrificeSelf && !c.loyalty && !c.removeCounters && !c.putCounter && !c.sacrifice && !c.discard && !c.exileSelf && !c.discardSelf && !c.removeCounterFrom && !c.exileFromGraveyard && !c.tapCreatures;
}

function abilityCandidates(db: CardDb, s: GameState, me: number, instantOnly: boolean, boosts: ManaBoost[] = [{ pre: [], state: s }]): Candidate[] {
  const p = s.players[me];
  const out: Candidate[] = [];
  // Capacités que n'importe quel joueur peut activer (Xantcha) : aussi sur les permanents des autres.
  const shared = s.battlefield.map((i) => s.cards[i]).filter((c) => c && c.controller !== me && safe(() => abilityList(db, s, c).some(({ ab }) => ab.anyPlayer), false));
  const pool = [...battlefieldOf(s, me), ...shared, ...p.hand.map((i) => s.cards[i]), ...p.graveyard.map((i) => s.cards[i])].filter(Boolean);
  for (const inst of pool) {
    const list = safe(() => abilityList(db, s, inst), []);
    list.forEach(({ ab }, index) => {
      if (ab.isMana) return;
      if (instantOnly && ab.sorcery) return;
      // Le moteur compte les activations du tour sous « a<index> ».
      const used = inst.activations[`a${index}`] ?? 0;
      // Équipement : une seule fois par tour par l'IA (sinon va-et-vient sans fin avec un équipement à {0}).
      const equip = ab.label.startsWith("Équiper");
      if (equip && used >= 1) return;
      // Garde-fou : une capacité gratuite (sans mana, sans engager, sans rien sacrifier) pas plus de 8 fois par tour.
      // Les capacités qui coûtent quelque chose ne sont pas limitées : les boucles de combo (Sliver Queen…) en ont besoin.
      if (used >= 8 && freeAbility(ab.cost)) return;
      if (landAnimation(db, s, inst, ab.label) && !animationUseful(s, me, inst)) return;
      if (safe(() => cannotActivate(db, s, me, inst, index), "x") !== null) return;
      const cost = safe(() => costOf(db, s, ab, inst), undefined);
      if (!cost) return;
      // Pas de sacrifice de son commandant ni de soi-même sans raison : la simulation jugera.
      const hasX = !!cost.mana && safe(() => parseCost(cost.mana!).x > 0, false);
      let x = 0;
      let manaActions: Action[] = [];
      if (cost.mana) {
        const pay = (n: number) =>
          payWith(boosts, (t) => planManaPayment(db, t, me, cost.mana!, parseCost(cost.mana!).x * n, { abilitySource: inst })?.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })) ?? null);
        let found: Action[] | null = null;
        if (hasX) {
          for (x = Math.min(10, battlefieldOf(s, me).length + boosts.length); x >= 1 && !found; x--) found = pay(x);
          x++;
          if (!found || x < 1) return;
        } else found = pay(0);
        if (!found) return;
        // Un terrain qui s'anime en se payant lui-même finit engagé : il ne pourrait ni attaquer ni bloquer.
        if (landAnimation(db, s, inst, ab.label) && found.some((a) => a.type === "tapForMana" && a.iid === inst.iid)) return;
        manaActions = found;
      }
      let costChoices: string[] = [];
      const need = cost.sacrifice?.n ?? cost.tapCreatures?.n ?? cost.discard ?? 0;
      if (need > 0) {
        let options: string[];
        if (cost.sacrifice) options = battlefieldOf(s, me).filter((i) => safe(() => cost.sacrifice!.filter(db, s, i), false)).map((i) => i.iid);
        else if (cost.tapCreatures) options = battlefieldOf(s, me).filter((i) => !i.tapped && !(cost.tap && i.iid === inst.iid) && safe(() => cost.tapCreatures!.filter(db, s, i), false)).map((i) => i.iid);
        else options = p.hand.filter((i) => i !== inst.iid && (!cost.discardFilter || safe(() => cost.discardFilter!(db, s, s.cards[i]), false)));
        // Jan Jansen : on ne sacrifie pas un rocher de mana (Sol Ring…) pour deux petits jetons ; les Trésors, eux, servent à ça.
        if (cost.sacrifice && inst.name === "Jan Jansen, Chaos Crafter")
          options = options.filter((i) => !safe(() => manaOptions(db, s, s.cards[i]).length > 0 && !cardData(db, s.cards[i]).typeLine.includes("Treasure"), false));
        const minPower = cost.tapCreatures?.minPower;
        let pick: string[] | null = null;
        if (minPower !== undefined) {
          // Selle : les créatures les plus fortes d'abord, jusqu'à la force demandée.
          pick = [];
          let total = 0;
          for (const i of [...options].sort((a, b) => power(db, s, s.cards[b]) - power(db, s, s.cards[a]))) {
            if (total >= minPower) break;
            pick.push(i);
            total += power(db, s, s.cards[i]);
          }
          if (total < minPower) pick = null;
        } else pick = cheapest(db, s, options, need);
        if (!pick) return;
        costChoices = pick;
      }
      // Power Conduit : retirer un marqueur d'un de ses permanents (ceux où il coûte le moins ; la simulation tranche).
      const choiceSets = cost.removeCounterFrom ? safe(() => counterSources(db, s, me, permanentValue), [] as string[]).map((i) => [i]) : [costChoices];
      const taps = manaActions;
      const creature = (iid: string) => safe(() => isCreature(cardData(db, s.cards[iid])), false);
      const lastMoment =
        !ab.sorcery &&
        inst.zone === "battlefield" &&
        (!!cost.sacrificeSelf ||
          (!!cost.tap && inst.controller === me && creature(inst.iid)) ||
          ((!!cost.tapCreatures || !!cost.sacrifice) && costChoices.some(creature)));
      for (const targets of targetOptions(db, s, me, ab.targets ?? [], inst.iid, 6)) {
        // Rééquiper la créature qui porte déjà l'équipement ne sert à rien.
        if (equip && targets[0]?.kind === "card" && targets[0].iid === inst.attachedTo) continue;
        if (saiForbidden(s, me, { type: "activate", player: me, iid: inst.iid, ability: index, targets })) continue;
        for (const choices of choiceSets)
          out.push({
            label: `${inst.name} : ${ab.label}`,
            actions: [...taps, { type: "activate", player: me, iid: inst.iid, ability: index, x, targets, costChoices: choices }],
            ability: true,
            lastMoment,
            tapsCreature: !!cost.tap && inst.controller === me && creature(inst.iid),
          });
      }
    });
  }
  return out;
}

// ───────────────────────── Combat ─────────────────────────

/**
 * Estimation des dégâts que les adversaires peuvent nous infliger avant notre prochain tour.
 * Chaque adversaire attaque pendant son propre tour : nos créatures dégagées peuvent bloquer à chaque fois.
 * En multijoueur, on compte surtout l'adversaire le plus dangereux (les autres ne nous visent pas forcément).
 */
function crackBack(db: CardDb, s: GameState, me: number): number {
  const guards = battlefieldOf(s, me).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false)).length;
  // Blazing Archon : personne ne peut nous attaquer.
  if (safe(() => cantBeAttacked(db, s, me), false)) return 0;
  const tax = safe(() => attackTaxFor(db, s, me), 0);
  const bridges = s.battlefield.map((i) => s.cards[i]).filter((b) => b?.name === "Ensnaring Bridge" && !safe(() => abilitiesLost(db, s, b), false));
  const threats = livingOpponents(s, me).map((q) => {
    // Orzhov Advokist : ce joueur ne peut pas nous attaquer jusqu'à notre prochain tour.
    if (attackBanned(s, q.id, me)) return 0;
    let attackers = battlefieldOf(s, q.id)
      .filter((i) => safe(() => isCreature(cardData(db, i)), false) && !safe(() => hasKeyword(db, s, i, "Defender"), false))
      .map((i) => Math.max(0, safe(() => power(db, s, i), 0)))
      // Ensnaring Bridge : les créatures de force supérieure à la main de son contrôleur ne peuvent pas attaquer.
      .filter((pw) => !bridges.some((b) => pw > s.players[b.controller].hand.length))
      .sort((a, b) => b - a);
    // Ghostly Prison, Propaganda, Sphere of Safety : il faut payer chaque attaquant avec ses terrains.
    if (tax > 0) attackers = attackers.slice(0, Math.floor(battlefieldOf(s, q.id).filter((i) => safe(() => isLand(cardData(db, i)), false)).length / tax));
    // Chaque bloqueur arrête une attaque (la plus grosse).
    return attackers.slice(guards).reduce((a, b) => a + b, 0);
  });
  if (!threats.length) return 0;
  threats.sort((a, b) => b - a);
  return threats[0] + threats.slice(1).reduce((a, b) => a + b, 0) * 0.25;
}

function combatScore(db: CardDb, s: GameState, me: number): number {
  let v = evaluate(db, s, me);
  if (s.players[me].lost || s.winner !== null) return v;
  const danger = crackBack(db, s, me);
  const life = s.players[me].life;
  // Une contre-attaque mortelle est très grave ; sinon on compte une partie des dégâts attendus.
  if (danger >= life) v -= 40 + (danger - life);
  else v -= danger * 0.35;
  return v;
}

function simulateAttack(db: CardDb, s: GameState, me: number, attacks: Attack[], reserve?: Map<string, number>): number | null {
  const next = tryActions(db, simCopy(s), [{ type: "declareAttackers", player: me, attacks }]);
  if (!next) return null;
  const end = rollout(db, next, pastStep({ ...next, step: "declareAttackers" }), 200);
  // Une créature qui attaque (sans vigilance) reste engagée : elle ne pourra plus utiliser sa capacité {T} plus tard.
  let lost = 0;
  if (reserve?.size) for (const a of attacks) if (reserve.has(a.attacker) && !safe(() => hasKeyword(db, s, s.cards[a.attacker], "Vigilance"), false)) lost += reserve.get(a.attacker)!;
  return combatScore(db, end, me) - lost - (isGroupHug(s, me) ? hugAttackPenalty(s, end, attacks) : 0);
}

/**
 * Ce que rapporterait la capacité {T} de chaque attaquant possible si elle restait à la maison
 * (Jhoira, Ageless Innovator : deux marqueurs à la fin du tour adverse) : estimé en l'activant sur une copie, hors combat.
 */
function tapReserve(db: CardDb, s: GameState, me: number, attackers: CardInstance[], deadline: number): Map<string, number> {
  const reserve = new Map<string, number>();
  const ids = new Set(attackers.map((i) => i.iid));
  const st: GameState = { ...simCopy(s), pending: null, step: "main2", priority: me, combat: null };
  const base = safe(() => evaluate(db, rollout(db, simCopy(st), settledAt(0)), me), 0);
  for (const c of safe(() => abilityCandidates(db, st, me, true), [] as Candidate[])) {
    if (now() >= deadline) break;
    const last = c.actions[c.actions.length - 1];
    if (!c.tapsCreature || last.type !== "activate" || !ids.has(last.iid)) continue;
    const r = safe(() => simulateCandidate(db, st, me, c, 0, settledAt(0)), null);
    if (!r) continue;
    const gain = safe(() => evaluate(db, r.end, me), base) - base - ABILITY_MIN_GAIN;
    if (gain > (reserve.get(last.iid) ?? 0)) reserve.set(last.iid, gain);
  }
  return reserve;
}

/**
 * Attaques : on part d'un plan simple et on l'améliore créature par créature, en simulant le combat.
 * Chaque créature peut rester, attaquer un adversaire ou attaquer un de ses planeswalkers.
 */
function chooseAttacks(db: CardDb, s: GameState, me: number, deadline: number): Attack[] {
  const attackers = battlefieldOf(s, me).filter((i) => safe(() => canAttack(db, s, i), false));
  const foes = livingOpponents(s, me);
  if (!attackers.length || !foes.length) return [];
  const reserve = safe(() => tapReserve(db, s, me, attackers, now() + (deadline - now()) / 4), new Map<string, number>());
  // Cible d'une attaque : « p2 » pour le joueur 2, « w<iid> » pour un planeswalker.
  const walkers = foes.flatMap((q) => battlefieldOf(s, q.id)).filter((i) => safe(() => isPlaneswalker(cardData(db, i)), false));
  const options = (inst: CardInstance): (string | null)[] => {
    const forced = forcedDefender(s, inst, me);
    if (forced !== undefined) return [`p${forced}`];
    const players = foes.filter((q) => !inst.cantAttack?.includes(q.id) && !safe(() => cantBeAttacked(db, s, q.id), false) && !attackBanned(s, me, q.id));
    const pws = walkers.filter((w) => !inst.cantAttack?.includes(w.controller) && inst.goadedBy !== w.controller && !attackBanned(s, me, w.controller));
    return [null, ...players.map((q) => `p${q.id}`), ...pws.map((w) => `w${w.iid}`)];
  };
  const toAttack = (attacker: string, target: string): Attack =>
    target.startsWith("w")
      ? { attacker, defender: s.cards[target.slice(1)].controller, planeswalker: target.slice(1) }
      : { attacker, defender: Number(target.slice(1)) };
  const plan = new Map<string, string | null>();
  for (const inst of attackers) plan.set(inst.iid, options(inst)[0]);
  const toAttacks = (m: Map<string, string | null>): Attack[] =>
    [...m].flatMap(([attacker, target]) => (target === null ? [] : [toAttack(attacker, target)]));
  // Plans de départ : personne, l'attaque rapide, tout le monde sur chaque adversaire, puis sur chaque planeswalker.
  const starts: Map<string, string | null>[] = [new Map(plan)];
  const quick = quickAttacks(db, s, me);
  const qm = new Map(plan);
  for (const a of quick) qm.set(a.attacker, `p${a.defender}`);
  starts.push(qm);
  for (const target of [...foes.map((q) => `p${q.id}`), ...walkers.map((w) => `w${w.iid}`)]) {
    const all = new Map(plan);
    for (const inst of attackers) if (options(inst).includes(target)) all.set(inst.iid, target);
    starts.push(all);
  }
  // L'attaque rapide, sauf juste assez de créatures pour abattre chaque planeswalker (les plus petites d'abord).
  for (const w of walkers) {
    const pwPlan = new Map(qm);
    let loyalty = w.counters.loyalty ?? 0;
    const sent = [...attackers]
      .filter((i) => options(i).includes(`w${w.iid}`))
      .sort((a, b) => safe(() => power(db, s, a), 0) - safe(() => power(db, s, b), 0));
    for (const inst of sent) {
      if (loyalty <= 0) break;
      const p = safe(() => power(db, s, inst), 0);
      if (p <= 0) continue;
      pwPlan.set(inst.iid, `w${w.iid}`);
      loyalty -= p;
    }
    starts.push(pwPlan);
  }
  let best = plan;
  let bestScore = -Infinity;
  for (const st of starts) {
    if (now() >= deadline && bestScore > -Infinity) break;
    const sc = simulateAttack(db, s, me, toAttacks(st), reserve);
    if (sc !== null && sc > bestScore) {
      bestScore = sc;
      best = st;
    }
  }
  // Amélioration locale : changer l'affectation d'une créature à la fois.
  let improved = true;
  let rounds = 0;
  while (improved && rounds++ < 3 && now() < deadline) {
    improved = false;
    for (const inst of attackers) {
      if (now() >= deadline) break;
      for (const d of options(inst)) {
        if (best.get(inst.iid) === d) continue;
        const trial = new Map(best);
        trial.set(inst.iid, d);
        const sc = simulateAttack(db, s, me, toAttacks(trial), reserve);
        if (sc !== null && sc > bestScore + 0.01) {
          bestScore = sc;
          best = trial;
          improved = true;
        }
      }
    }
  }
  return bestScore === -Infinity ? quick : toAttacks(best);
}

function simulateBlocks(db: CardDb, s: GameState, me: number, blocks: Block[]): number | null {
  const next = tryActions(db, simCopy(s), [{ type: "declareBlockers", player: me, blocks }]);
  if (!next) return null;
  const end = rollout(db, next, pastStep({ ...next, step: "declareBlockers" }), 200);
  return evaluate(db, end, me);
}

/** Blocages : plan rapide puis améliorations (ajouter, changer ou retirer un bloqueur), en simulant les dégâts. */
function chooseBlocks(db: CardDb, s: GameState, me: number, deadline: number): Block[] {
  const combat = s.combat;
  if (!combat) return [];
  const incoming = combat.attacks.filter((a) => sameTeam(s, a.defender, me));
  const blockers = battlefieldOf(s, me).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false));
  if (!incoming.length || !blockers.length) return [];
  const can = new Map<string, string[]>();
  for (const b of blockers) can.set(b.iid, incoming.filter((a) => safe(() => canBlock(db, s, b, s.cards[a.attacker]), false)).map((a) => a.attacker));
  let best: Block[] = [];
  let bestScore = -Infinity;
  for (const start of [[], quickBlocks(db, s, me)]) {
    const sc = simulateBlocks(db, s, me, start);
    if (sc !== null && sc > bestScore) {
      bestScore = sc;
      best = start;
    }
  }
  let improved = true;
  let rounds = 0;
  while (improved && rounds++ < 3 && now() < deadline) {
    improved = false;
    for (const b of blockers) {
      if (now() >= deadline) break;
      const current = best.find((x) => x.blocker === b.iid)?.attacker ?? null;
      for (const target of [null, ...(can.get(b.iid) ?? [])]) {
        if (target === current) continue;
        // Beaucoup d'attaquants (armée de copies) : chaque essai coûte cher, on respecte le temps imparti.
        if (now() >= deadline) break;
        const trial = best.filter((x) => x.blocker !== b.iid);
        if (target) trial.push({ blocker: b.iid, attacker: target });
        const sc = simulateBlocks(db, s, me, trial);
        if (sc !== null && sc > bestScore + 0.01) {
          bestScore = sc;
          best = trial;
          improved = true;
        }
      }
    }
  }
  return best;
}

// ───────────────────────── Choix en attente (simulés) ─────────────────────────

function pendingCandidates(db: CardDb, s: GameState, p: Pending): Action[][] {
  const me = p.player;
  const quick = quickChoice(db, s, p);
  const out: Action[][] = [quick];
  const choose = (extra: Partial<Extract<Action, { type: "choose" }>>): Action[] => [{ type: "choose", player: me, ...extra }];
  switch (p.kind) {
    case "yesNo":
      out.push(choose({ yes: false }));
      break;
    case "chooseMode":
      for (let m = 1; m < p.modes.length && m < 12; m++) out.push(choose({ mode: m }));
      break;
    case "spellTargets":
    case "triggerTargets": {
      const specs = p.kind === "spellTargets"
        ? safe(() => stackItemSpecs(db, s, { id: "", iid: p.iid, name: "", controller: me, targets: [], x: 0, label: "" }), [] as TargetSpec[])
        : safe(() => stackItemSpecs(db, s, p.item), [] as TargetSpec[]);
      const source = p.kind === "spellTargets" ? p.iid : p.item.source;
      for (const t of targetOptions(db, s, me, specs, source, 8)) out.push(choose({ targets: t }));
      break;
    }
    case "search":
    case "choosePermanents": {
      const byValue = [...p.options].sort((a, b) => valueAnywhere(db, s, b) - valueAnywhere(db, s, a));
      const low = [...byValue].reverse();
      const sizes = [...new Set([p.min, p.max, Math.min(p.max, Math.max(p.min, 1))])].filter((n) => n <= p.options.length);
      for (const n of sizes) {
        out.push(choose({ iids: byValue.slice(0, n) }));
        out.push(choose({ iids: low.slice(0, n) }));
      }
      // Une seule carte à choisir parmi peu : on les essaie toutes.
      if (p.max === 1 && p.options.length <= 10) for (const o of p.options) out.push(choose({ iids: [o] }));
      // Recherche dans la bibliothèque : chaque pièce de combo possible (un exemplaire par nom).
      if (p.kind === "search" && p.max >= 1) {
        const seen = new Set<string>();
        for (const o of p.options) {
          const name = s.cards[o]?.name ?? "";
          if (seen.has(name) || !comboPieceScore(s, me, name)) continue;
          seen.add(name);
          out.push(choose({ iids: [o] }));
        }
      }
      break;
    }
    default:
      break;
  }
  return out;
}

/** Choix en attente pour lequel on simule les réponses possibles. */
function decidePending(db: CardDb, s: GameState, p: Pending, deadline: number): Action[] {
  const me = p.player;
  if (p.kind === "mulligan" || p.kind === "bottom" || p.kind === "discard") return quickChoice(db, s, p);
  aiDb = db;
  const copies = copyTargetChoice(db, s, p);
  if (copies) return copies;
  const scripted = scriptedChoice(db, s, p) ?? saiComboPending(db, s, p) ?? safe(() => sliverTypeChoice(db, s, p), null);
  if (scripted) return scripted;
  // Combo en cours (Pestermite qui dégage Kiki-Jiki, Ancestral Statue qui se renvoie…).
  const combo = safe(() => comboChoice(db, s, p), null);
  if (combo) return combo;
  if (p.kind === "declareAttackers") {
    // Une attaque qui tue tous les adversaires (armée de copies de Kiki-Jiki…).
    const lethal = safe(() => comboAttacks(db, s, me), null);
    if (lethal) return [{ type: "declareAttackers", player: me, attacks: lethal }];
  }
  if (p.kind === "declareAttackers") return [{ type: "declareAttackers", player: me, attacks: chooseAttacks(db, s, me, deadline) }];
  if (p.kind === "declareBlockers") return [{ type: "declareBlockers", player: me, blocks: chooseBlocks(db, s, me, deadline) }];
  const depth = s.stack.length;
  const tried: { actions: Action[]; end: GameState; score: number }[] = [];
  for (const actions of pendingCandidates(db, s, p)) {
    if (tried.length && now() >= deadline) break;
    const next = tryActions(db, simCopy(s), actions);
    if (!next) continue;
    const end = rollout(db, next, settledAt(depth));
    tried.push({ actions, end, score: evaluate(db, end, me) });  }
  if (!tried.length) return quickChoice(db, s, p);
  // Pendant sa phase principale, un choix peut préparer le coup suivant sans rien rapporter tout de suite
  // (Pestermite qui dégage Kiki-Jiki, Peregrine Drake qui dégage les terrains…) : on regarde le meilleur coup d'après.
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (main && tried.length > 1) {
    // Les choix identiques (même réponse proposée deux fois) ne sont regardés qu'une fois.
    const seen = new Set<string>();
    const promising = [...tried]
      .sort((a, b) => b.score - a.score)
      .filter((t) => {
        const k = JSON.stringify(t.actions);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 8);
    for (const t of promising) {
      if (now() >= deadline) break;
      const e = t.end;
      if (e.priority !== me || !isActive(e, me) || e.pending || e.stack.length || e.step !== s.step || e.winner !== null) continue;
      const follow = bestFollowUp(db, e, me, deadline);
      if (follow > 0) t.score += 0.9 * follow;
    }
  }
  let best = tried[0];
  for (const t of tried) if (t.score > best.score) best = t;
  return best.actions;
}

// ───────────────────────── Priorité ─────────────────────────

/**
 * Répéter la boucle détectée par le moteur : on essaie plusieurs nombres de répétitions
 * et on garde le meilleur (une boucle qui gagne la partie est jouée jusqu'au bout).
 */
function bestLoop(db: CardDb, s: GameState, me: number, deadline: number): Action[] | null {
  const base = evaluate(db, s, me);
  let best: Action[] | null = null;
  let bestScore = base + 0.5;
  // Coût d'une répétition, mesuré sur le premier essai : une boucle chère (des centaines de jetons…)
  // n'est pas essayée 500 fois, sinon la décision peut durer des minutes.
  let perRepeat = 0;
  for (const times of [3, 20, 100, MAX_LOOP_REPEAT]) {
    if (best && now() >= deadline) break;
    if (perRepeat && times * perRepeat > Math.max(deadline - now(), 0) + 1000) break;
    const action: Action = { type: "repeatLoop", player: me, times };
    const t0 = now();
    const next = tryActions(db, s, [action]);
    perRepeat = Math.max(perRepeat, (now() - t0) / times);
    if (!next) continue;
    const end = rollout(db, simCopy(next), settledAt(s.stack.length));
    const sc = evaluate(db, end, me);
    // Plus de répétitions seulement si cela rapporte vraiment plus.
    if (sc > bestScore + 0.5) {
      bestScore = sc;
      best = [action];
    }
    if (sc >= 100000) break;
  }
  return best;
}

/**
 * Terrain qui apporte une couleur qui nous manque : celles du commandant (en zone de commandement)
 * comptent le plus, puis celles des sorts en main. Ex. : Ketria Triome pour lancer Animar ({G}{U}{R}).
 * `after` est la partie où le terrain vient d'être posé : pour une carte double face (Pathway),
 * c'est la face réellement jouée qui compte.
 */
function newColorsBonus(db: CardDb, after: GameState, me: number, landIid: string): number {
  const played = safe(() => cardData(db, after.cards[landIid]), undefined as Card | undefined);
  if (!played) return 0;
  // Face avant d'une carte double face : seulement son texte (cardData garde le texte des deux faces).
  const land = played.faces ? { ...played, typeLine: played.faces[0].typeLine, oracleText: played.faces[0].oracleText } : played;
  const have = new Set<string>();
  for (const inst of battlefieldOf(after, me)) {
    if (inst.iid === landIid) continue;
    const c = safe(() => cardData(db, inst), undefined as Card | undefined);
    if (c && (isLand(c) || MANA_ABILITY.test(c.oracleText))) for (const col of producedColors(c)) have.add(col);
  }
  const colorsOf = (iid: string) => safe(() => cardData(db, after.cards[iid]).manaCost.match(/[WUBRG]/g) ?? [], [] as string[]);
  const fromCommander = new Set(after.players[me].command.flatMap(colorsOf));
  const fromHand = new Set(after.players[me].hand.filter((i) => i !== landIid).flatMap(colorsOf));
  let bonus = 0;
  for (const col of producedColors(land)) {
    if (have.has(col)) continue;
    if (fromCommander.has(col)) bonus += 1.2;
    else if (fromHand.has(col)) bonus += 0.4;
  }
  return bonus;
}

/** Ce que l'IA fait quand elle a la priorité. */
function decidePriority(db: CardDb, s: GameState, me: number, deadline: number): Action[] {
  const startedAt = now();
  const pass: Action[] = [{ type: "pass", player: me }];
  const active = isActive(s, me);
  const main = active && (s.step === "main1" || s.step === "main2") && s.stack.length === 0;
  // Combos du deck Sai (Basalt Monolith + Rings of Brighthearth, Painter's Servant + Grindstone) : joués pas à pas.
  const saiCombo = saiComboPriority(db, s, me);
  if (saiCombo) return saiCombo;
  // Deck Vorel : marqueurs de charge gratuits sur Darksteel Reactor avant de doubler.
  const vorelFirst = safe(() => vorelPriority(db, s, me, permanentValue), null);
  if (vorelFirst) return vorelFirst;
  const topIsMine = s.stack.length > 0 && s.stack[s.stack.length - 1].controller === me;
  if (topIsMine) return pass;

  // 0. Un combo gagnant est prêt (Kiki-Jiki + Pestermite, Animar + Ancestral Statue + Walking Ballista…) : on le joue.
  const combo = safe(() => comboPriority(db, s, me), null);
  if (combo) return combo;

  // 0 bis. Une boucle vient d'être détectée (Animar + Ancestral Statue…) : la répéter si elle rapporte.
  const name = s.players[me].name;
  const repeats = s.log.filter((l) => l.turn === s.turn && l.text.startsWith(`${name} répète la boucle`)).length;
  if (s.loopOffer?.player === me && !s.pending && repeats < 2 && !saiHandlesLoop(s)) {
    const loop = bestLoop(db, s, me, deadline);
    if (loop) return loop;
  }

  // 0 ter. Avant le combat : si une attaque tue un adversaire dès maintenant, on y va tout de suite
  // (inutile de poser ses autres cartes d'abord ; elles attendront la deuxième phase principale).
  if (main && s.step === "main1" && safe(() => lethalAttack(db, s, me, deadline), false)) return pass;

  // 1. Phase principale : un terrain d'abord.
  if (main) {
    const lands = safe(() => playableLands(db, s, me), [] as string[]);
    if (lands.length) {
      let bestLand: Action[] | null = null;
      let bestScore = -Infinity;
      const distinctLands = new Set(lands.map((i) => s.cards[i]?.name)).size;
      for (const [iid, back] of lands.flatMap((iid) => safe(() => landFaces(db, s.cards[iid]), [false]).map((b) => [iid, b] as const))) {
        const actions: Action[] = [{ type: "playLand", player: me, iid, back }];
        const next = tryActions(db, simCopy(s), actions);
        if (!next) continue;
        const end = rollout(db, next, settledAt(0));
        // Un terrain qui arrive dégagé vaut un peu plus (on pourra s'en servir tout de suite).
        const landInst = end.cards[iid];
        let sc = evaluate(db, end, me) + (landInst && landInst.zone === "battlefield" && !landInst.tapped ? 0.5 : 0) + newColorsBonus(db, next, me, iid);
        // Ce que le terrain permet de lancer tout de suite (Forêt puis Birds of Paradise au tour 1…).
        if (distinctLands > 1 && now() < deadline && end.priority === me && !end.pending && !end.stack.length) {
          const follow = bestFollowUp(db, end, me, now() + (deadline - now()) / lands.length);
          if (follow > 0) sc += 0.9 * follow;
        }
        if (sc > bestScore) {
          bestScore = sc;
          bestLand = actions;
        }
      }
      if (bestLand) return bestLand;
    }
  }

  // 1 bis. Fetchlands : cassés dès la phase principale (avant les sorts) ou au dernier moment, pour les couleurs qui manquent
  // (avec Yavimaya, Cradle of Growth, le fetchland donnait déjà {G} et l'IA ne le cassait jamais : pas de rouge pour Animar).
  const fetch = safe(() => fetchPlan(db, s, me, { main, lastMoment: isLastMoment(s, me) && s.stack.length === 0 }), null);
  if (fetch) return fetch;

  // 1 ter. Electro, Ashling : à l'étape de fin, on engage les sources de mana rouge restées inutilisées.
  // Le mana reste dans la réserve (sorts X, éphémères, déclenchement d'Electro s'il meurt pendant le tour adverse)
  // et les terrains se dégagent à notre prochain tour : le mana d'un tour n'est jamais perdu.
  if (s.step === "end" && s.stack.length === 0 && !s.pending && (active || playsNext(s, me))) {
    const taps = redStorageTaps(db, s, me);
    if (taps.length) {
      const stored = tryActions(db, simCopy(s), taps);
      if (stored) return taps;
    }
  }

  // 1 quater. Terrains de stockage restés dégagés à la fin du tour du joueur qui nous précède : un marqueur de plus.
  if (!active && s.step === "end" && playsNext(s, me)) {
    const storage = safe(() => storageTaps(db, s, me), []);
    if (storage.length) return storage;
  }

  // 2. Quand agir à vitesse d'éphémère ?
  const opponentOnStack = s.stack.length > 0 && !topIsMine;
  const endOfOpponentTurn = !active && s.step === "end" && s.stack.length === 0;
  const combatTrick = s.step === "declareBlockers" && s.stack.length === 0 && !!s.combat?.attacks.length;
  const instantWindow = opponentOnStack || endOfOpponentTurn || combatTrick;
  if (!main && !instantWindow) return pass;

  const boosts = manaBoosts(db, s, me);
  let candidates = [...castCandidates(db, s, me, !main, boosts), ...abilityCandidates(db, s, me, !main, boosts)];
  if (!candidates.length) return pass;

  // Tezzeret the Seeker : tuteur d'abord (−X), et seulement une fois le reste joué, sauf pièce de combo à aller chercher.
  const tez = main ? safe(() => tezzeretPlan(db, s, me, candidates.map((c) => c.actions), tezHelpers()), null) : null;
  if (tez?.now) return tez.now;
  if (tez) {
    candidates = candidates.filter((c) => !tez.held(c.actions));
    if (!candidates.length) return tez.later ?? pass;
  }

  // Horizon commun : en phase principale, la pile vidée ; sinon la fin de l'étape (ou du combat).
  const depth = s.stack.length;
  const horizon = main ? settledAt(0) : opponentOnStack ? settledAt(depth - 1) : pastStep(s);
  const base = rollout(db, simCopy(s), horizon);
  const baseScore = main ? evaluate(db, s, me) : evaluate(db, base, me);

  // Les sorts les plus chers d'abord : ils utilisent mieux le mana si le temps manque.
  const costOfCandidate = (c: Candidate) => {
    const last = c.actions[c.actions.length - 1];
    const iid = last.type === "cast" || last.type === "activate" ? last.iid : "";
    return safe(() => cardData(db, s.cards[iid]).cmc, 0);
  };
  // Premier passage : une seule version (meilleures cibles rapides) de chaque sort ou capacité ;
  // les autres choix de cibles viennent ensuite, s'il reste du temps.
  const firstOf = new Set<string>();
  const primary: Candidate[] = [];
  const secondary: Candidate[] = [];
  for (const c of candidates) {
    const last = c.actions[c.actions.length - 1];
    const key = last.type === "activate" ? `${last.iid}#${last.ability}` : `${c.label}`;
    if (firstOf.has(key)) secondary.push(c);
    else {
      firstOf.add(key);
      primary.push(c);
    }
  }
  primary.sort((a, b) => costOfCandidate(b) - costOfCandidate(a));
  candidates.length = 0;
  candidates.push(...primary, ...secondary);

  // Fin du tour du joueur qui nous précède : le dernier moment pour engager ou sacrifier nos créatures
  // (elles se dégagent aussitôt) et pour casser un bibelot (la carte arrive à notre entretien).
  const lastMomentNow = isLastMoment(s, me);
  const refDanger = lastMomentNow ? 0 : safe(() => crackBack(db, main ? s : base, me), 0);
  const baseKills = kills(s, base, me);
  // Animar, Sai : combien de sorts déclencheurs on peut encore enchaîner ce tour (voir aiChain.ts).
  const chainBase = main ? safe(() => chainCount(db, s, me), 0) : 0;
  const tried: { c: Candidate; play: Action[]; end: GameState; gain: number }[] = [];
  for (const c of candidates) {
    if (now() >= deadline) break;
    const r = simulateCandidate(db, s, me, c, depth, horizon);
    if (!r) continue;
    // Un adversaire tué (ou la partie gagnée) : on le fait tout de suite, sans chercher plus loin.
    if (!baseKills && kills(s, r.end, me)) return r.play;
    let gain = evaluate(db, r.end, me) - baseScore;
    if (c.ability) gain -= ABILITY_MIN_GAIN;
    if (main) gain += CHAIN_VALUE * (safe(() => chainCount(db, r.end, me), 0) - chainBase);
    if (c.lastMoment && !lastMomentNow) gain -= lastMomentCost(db, r.end, me, refDanger);
    tried.push({ c, play: r.play, end: r.end, gain });
  }

  // Deuxième coup : en phase principale, un coup sans gain immédiat peut préparer le suivant
  // (Urza : payer {5} pour une carte gratuite, Paradox Engine qui dégage tout…). On regarde,
  // pour les coups les plus prometteurs, le meilleur coup qu'ils permettent ensuite.
  // S'il reste plus de la moitié du temps, on regarde plus loin (jusqu'à quatre coups à la suite)
  // pour les trois meilleurs : approfondissement progressif, jamais au-delà du temps donné.
  if (main) {
    const promising = [...tried].sort((a, b) => b.gain - a.gain).slice(0, 6);
    const own = (t: (typeof tried)[number]) =>
      t.end.priority === me && isActive(t.end, me) && !t.end.pending && !t.end.stack.length && t.end.step === s.step;
    const immediate = new Map(promising.map((t) => [t, t.gain]));
    // Une capacité qui ne rapporte rien par elle-même (Lightning Greaves rééquipée, va-et-vient gratuit…)
    // ne vaut que ce qu'elle débloque en plus de ce qu'on peut déjà faire maintenant : sinon, en regardant
    // « un coup plus loin » à chaque fois, l'IA la rejouerait sans fin sans jamais avancer.
    const bestNow = Math.max(0, ...tried.map((t) => t.gain));
    const credit = (t: (typeof tried)[number], follow: number) => (t.c.ability && immediate.get(t)! <= 0 ? Math.max(0, follow - bestNow) : follow);
    const follows = new Map<(typeof tried)[number], number>();
    for (const t of promising) {
      if (now() >= deadline) break;
      if (!own(t)) continue;
      const follow = credit(t, bestFollowUp(db, t.end, me, deadline));
      follows.set(t, follow);
      if (follow > 0) t.gain += 0.9 * follow;
    }
    for (let level = 2; level <= MAX_FOLLOW_DEPTH; level++) {
      if (now() >= startedAt + (deadline - startedAt) / 2) break;
      // Un niveau n'est retenu que s'il est fini pour tous : sinon les coups déjà approfondis seraient avantagés.
      const top = [...follows.keys()].sort((a, b) => b.gain - a.gain).slice(0, 3);
      const deeper = top.map((t) => credit(t, bestFollowUp(db, t.end, me, deadline, level)));
      if (now() >= deadline) break;
      top.forEach((t, k) => {
        if (deeper[k] > (follows.get(t) ?? 0) + DEEP_MIN_GAIN / 2) {
          follows.set(t, deeper[k]);
          t.gain = immediate.get(t)! + 0.9 * deeper[k];
        }
      });
    }
  }

  let best: (typeof tried)[number] | null = null;
  for (const t of tried) if (t.gain > (best?.gain ?? 0) + 1e-6) best = t;
  if (best) return best.play;
  if (tez?.later) return tez.later;
  return pass;
}

/**
 * Depuis la phase principale 1 : une attaque simple (tout le monde sur un adversaire, ou l'attaque rapide)
 * tue-t-elle un adversaire, bloqueurs compris ?
 */
function lethalAttack(db: CardDb, s: GameState, me: number, deadline: number): boolean {
  const attackers = battlefieldOf(s, me).filter((i) => safe(() => canAttack(db, s, i), false));
  if (!attackers.length) return false;
  const total = attackers.reduce((n, i) => n + Math.max(0, safe(() => power(db, s, i), 0)), 0);
  const commander = Math.max(0, ...attackers.filter((i) => i.isCommander).map((i) => safe(() => power(db, s, i), 0)));
  const foes = livingOpponents(s, me);
  // Filtre rapide : assez de force pour les points de vie d'un adversaire (ou pour finir aux blessures de commandant).
  if (!foes.some((q) => total >= q.life || (commander > 0 && commander + Math.max(0, ...Object.values(q.commanderDamage)) >= 21))) return false;
  const combatSteps = ["declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat", "main2", "end", "cleanup"];
  const atCombat = rollout(db, simCopy(s), (t) => t.pending?.kind === "declareAttackers" || t.turn !== s.turn || combatSteps.includes(t.step), 40);
  if (atCombat.pending?.kind !== "declareAttackers" || atCombat.pending.player !== me) return false;
  const able = battlefieldOf(atCombat, me).filter((i) => safe(() => canAttack(db, atCombat, i), false));
  const plans: Attack[][] = [quickAttacks(db, atCombat, me)];
  for (const q of foes) {
    if (safe(() => cantBeAttacked(db, atCombat, q.id), false) || attackBanned(atCombat, me, q.id)) continue;
    plans.push(able.filter((i) => !i.cantAttack?.includes(q.id)).map((i) => ({ attacker: i.iid, defender: forcedDefender(atCombat, i, me) ?? q.id })));
  }
  for (const attacks of plans) {
    if (now() >= deadline) return false;
    if (!attacks.length) continue;
    let t = tryActions(db, simCopy(atCombat), [{ type: "declareAttackers", player: me, attacks }]);
    if (!t) continue;
    // Les défenseurs bloquent au pire pour nous : chaque bloqueur arrête le plus gros attaquant qu'il peut bloquer
    // (bloqueurs sacrifiés compris), pour ne pas renoncer à ses cartes sur une attaque qui ne tuera pas.
    const done = pastStep({ ...t, step: "declareAttackers" });
    for (let k = 0; k < 6 && t; k++) {
      t = rollout(db, t, (u) => done(u) || u.pending?.kind === "declareBlockers", 200);
      if (t.pending?.kind !== "declareBlockers") break;
      const blocks = worstBlocks(db, t, t.pending.player);
      t = tryActions(db, t, [{ type: "declareBlockers", player: t.pending.player, blocks }]) ?? tryActions(db, t, quickChoice(db, t, t.pending));
    }
    if (!t) continue;
    const end = rollout(db, t, done, 200);
    if (kills(s, end, me)) return true;
  }
  return false;
}

/** Blocages les plus gênants pour l'attaquant : chaque créature bloque le plus gros attaquant qu'elle peut arrêter. */
function worstBlocks(db: CardDb, s: GameState, defender: number): Block[] {
  const attackers = (s.combat?.attacks ?? [])
    .filter((a) => a.defender === defender && !a.planeswalker)
    .map((a) => s.cards[a.attacker])
    .filter(Boolean)
    .sort((a, b) => safe(() => power(db, s, b), 0) - safe(() => power(db, s, a), 0));
  const free = new Set(attackers.map((a) => a.iid));
  const blocks: Block[] = [];
  for (const b of battlefieldOf(s, defender).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false))) {
    const target = attackers.find((a) => free.has(a.iid) && safe(() => canBlock(db, s, b, a), false));
    if (!target) continue;
    free.delete(target.iid);
    blocks.push({ blocker: b.iid, attacker: target.iid });
  }
  return blocks;
}

/** C'est la fin du tour du joueur qui nous précède (on joue juste après). */
function isLastMoment(s: GameState, me: number): boolean {
  return !isActive(s, me) && (s.step === "end" || s.step === "cleanup") && safe(() => playsNext(s, me), false);
}

/** Ce que coûte une capacité de dernier moment jouée maintenant : un peu de souplesse, et les blessures qu'on ne pourra plus bloquer. */
function lastMomentCost(db: CardDb, end: GameState, me: number, refDanger: number): number {
  const danger = safe(() => crackBack(db, end, me), refDanger);
  return LAST_MOMENT_PENALTY + 0.35 * Math.max(0, danger - refDanger);
}

/** Le coup a tué un adversaire encore en vie avant, ou gagné la partie. */
function kills(before: GameState, after: GameState, me: number): boolean {
  if (after.players[me]?.lost) return false;
  if (after.winner === me) return true;
  return after.players.some((q) => isOpponent(after, me, q.id) && q.lost && !before.players[q.id].lost);
}

/** Joue un coup candidat sur une copie et laisse la situation se dénouer. */
function simulateCandidate(db: CardDb, s: GameState, me: number, c: Candidate, depth: number, horizon: (t: GameState) => boolean): { play: Action[]; end: GameState } | null {
  let next = tryActions(db, simCopy(s), c.actions);
  let play = c.actions;
  if (!next) {
    // Le mana a déclenché une capacité (City of Brass…) qui bloque un sort de rituel :
    // on engage d'abord, on laisse la capacité se résoudre, puis on lance le sort au coup suivant.
    const taps = c.actions.slice(0, -1);
    if (!taps.length) return null;
    const tapped = tryActions(db, simCopy(s), taps);
    if (!tapped) return null;
    const calm = rollout(db, tapped, (t) => settledAt(depth)(t) || t.step !== s.step);
    if (calm.step !== s.step || calm.priority !== me) return null;
    next = tryActions(db, calm, [c.actions[c.actions.length - 1]]);
    if (!next) return null;
    play = taps;
  }
  return { play, end: rollout(db, next, horizon) };
}

/**
 * Meilleur gain d'une suite de coups joués juste après : un seul coup (depth = 1),
 * ou jusqu'à `depth` coups à la suite (pour les 3 meilleurs de chaque niveau), chaque coup suivant compté à 90 %.
 */
function bestFollowUp(db: CardDb, s: GameState, me: number, deadline: number, depth = 1): number {
  const base = evaluate(db, s, me);
  const boosts = manaBoosts(db, s, me);
  const options = [...castCandidates(db, s, me, false, boosts), ...abilityCandidates(db, s, me, false, boosts)];
  // Une version par sort ou capacité, les plus chers d'abord.
  const seen = new Set<string>();
  const list = options.filter((c) => {
    const last = c.actions[c.actions.length - 1];
    const key = last.type === "activate" ? `${last.iid}#${last.ability}` : c.label;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let best = 0;
  const results: { gain: number; end: GameState }[] = [];
  for (const c of list.slice(0, 10)) {
    if (now() >= deadline) break;
    const r = simulateCandidate(db, s, me, c, 0, settledAt(0));
    if (!r) continue;
    if (kills(s, r.end, me)) return evaluate(db, r.end, me) - base;
    const gain = evaluate(db, r.end, me) - base - (c.ability ? ABILITY_MIN_GAIN : 0) - (c.lastMoment ? LAST_MOMENT_PENALTY : 0);
    if (gain > best) best = gain;
    results.push({ gain, end: r.end });
  }
  if (depth > 1) {
    for (const r of results.sort((a, b) => b.gain - a.gain).slice(0, 3)) {
      if (now() >= deadline) break;
      const e = r.end;
      if (e.priority !== me || !isActive(e, me) || e.pending || e.stack.length || e.step !== s.step) continue;
      const follow = bestFollowUp(db, e, me, deadline, depth - 1);
      // Seule une vraie suite compte (un sort qui devient possible…) : pas une chaîne de petits gains de capacités.
      if (follow > DEEP_MIN_GAIN && r.gain + 0.9 * follow > best) best = r.gain + 0.9 * follow;
    }
  }
  return best;
}

/**
 * Décision de l'IA pour le joueur `me` : la liste d'actions à appliquer (souvent une seule,
 * ou les engagements de mana suivis du sort). Renvoie [] si ce n'est pas à `me` d'agir.
 */
export function aiDecide(db: CardDb, s: GameState, me: number, opts: AiOptions = {}): Action[] {
  if (whoMustAct(s) !== me) return [];
  const deadline = now() + (opts.budgetMs ?? DEFAULT_BUDGET);
  // Pendant un tour contrôlé, `me` est le joueur visé : ses coups sont choisis pour le plus grand bien de son contrôleur.
  const judge = safe(() => decider(s, me), me);
  judging = judge !== me ? { acting: me, judge } : null;
  focus = { me: judge, weights: opponentWeights(s, judge, db) };
  let actions: Action[];
  try {
    actions = s.pending ? decidePending(db, s, s.pending, deadline) : decidePriority(db, s, me, deadline);
  } finally {
    focus = null;
    judging = null;
  }
  // Répéter une boucle (combo) : pas de vérification, trop coûteuse avec des centaines de répétitions ;
  // le moteur arrête proprement la répétition si un tour de boucle échoue.
  // On vérifie seulement qu'un tour de boucle se rejoue.
  if (actions.length === 1 && actions[0].type === "repeatLoop" && s.loopOffer?.player === me) {
    if (tryActions(db, s, [{ ...actions[0], times: 1 }])) return actions;
    actions = [{ type: "pass", player: me }];
  }
  // Dernière vérification : si le moteur refuse, on se rabat sur un coup sûr.
  if (tryActions(db, s, actions)) return actions;
  if (s.pending) {
    const quick = quickChoice(db, s, s.pending);
    if (tryActions(db, s, quick)) return quick;
    const fb = fallbackActions(db, s, s.pending);
    if (fb) return fb;
    return [];
  }
  return [{ type: "pass", player: me }];
}

/** Variante de fallbackChoice qui renvoie les actions plutôt que l'état. */
function fallbackActions(db: CardDb, s: GameState, p: Pending): Action[] | null {
  for (const actions of [...pendingCandidates(db, s, p), ...fallbackTries(db, s, p)]) if (tryActions(db, s, actions)) return actions;
  return null;
}

// ───────────────────────── Cibles des copies (tempête, réplique…) ─────────────────────────

const targetKey = (t: Target) => (t.kind === "player" ? `p${t.player}` : t.iid);

/**
 * Répartition de `units` copies qui infligent chacune `d` blessures (Grapeshot…) :
 * d'abord achever les adversaires qu'on peut tuer, puis détruire les meilleurs permanents adverses
 * (le plus de valeur par copie dépensée), et le reste sur l'adversaire visé.
 * `assigned` : blessures déjà prévues par les sorts qui sont déjà sur la pile.
 */
export function damagePlan(db: CardDb, s: GameState, me: number, candidates: Target[], assigned: Map<string, number>, units: number, d: number): Target[] {
  const plan: Target[] = [];
  const got = new Map(assigned);
  const seen = new Set<string>();
  const cands = candidates.filter((t) => {
    const k = targetKey(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const need = (t: Target): number | null => {
    const already = got.get(targetKey(t)) ?? 0;
    if (t.kind === "player") {
      const q = s.players[t.player];
      if (!q || q.lost) return null;
      return Math.max(0, Math.ceil((q.life - already) / d));
    }
    const inst = s.cards[t.iid];
    if (!inst || inst.zone !== "battlefield") return null;
    const card = safe(() => cardData(db, inst), undefined as Card | undefined);
    if (!card) return null;
    let hp = Infinity;
    if (isCreature(card) && !safe(() => hasKeyword(db, s, inst, "Indestructible"), false)) hp = safe(() => toughness(db, s, inst), Infinity) - (inst.damage ?? 0);
    if (isPlaneswalker(card)) hp = Math.min(hp, inst.counters.loyalty ?? 0);
    if (!Number.isFinite(hp)) return null;
    return Math.max(0, Math.ceil((hp - already) / d));
  };
  const give = (t: Target, n: number) => {
    for (let i = 0; i < n; i++) plan.push(t);
    got.set(targetKey(t), (got.get(targetKey(t)) ?? 0) + n * d);
  };
  const left = () => units - plan.length;
  const foes = cands.filter((t) => t.kind === "player" && t.player !== me);
  // 1. Les adversaires qu'on peut éliminer, du plus facile au plus difficile.
  for (const t of [...foes].sort((a, b) => (need(a) ?? 1e9) - (need(b) ?? 1e9))) {
    const n = need(t);
    if (n !== null && n > 0 && n <= left()) give(t, n);
  }
  // 2. Les permanents adverses qu'on peut détruire : le plus de valeur par copie.
  const perms = cands
    .filter((t) => t.kind === "card" && s.cards[t.iid] && isOpponent(s, me, s.cards[t.iid].controller))
    .map((t) => ({ t, n: need(t), v: t.kind === "card" ? permanentValue(db, s, s.cards[t.iid]) : 0 }))
    .filter((x): x is { t: Target; n: number; v: number } => x.n !== null && x.n > 0 && x.v > 0)
    .sort((a, b) => b.v / b.n - a.v / a.n);
  for (const x of perms) {
    const n = need(x.t);
    if (n !== null && n > 0 && n <= left()) give(x.t, n);
  }
  // 3. Le reste sur l'adversaire visé (menace, rancune, le plus faible).
  if (left() > 0) {
    const weights = opponentWeights(s, me, db);
    const alive = foes.filter((t) => t.kind === "player" && !s.players[t.player].lost && (need(t) ?? 0) > 0);
    const face = alive.sort((a, b) => {
      const pa = a.kind === "player" ? a.player : 0;
      const pb = b.kind === "player" ? b.player : 0;
      return (weights[pb] ?? 1) - (weights[pa] ?? 1) || s.players[pa].life - s.players[pb].life;
    })[0];
    if (face) give(face, left());
  }
  return plan;
}

/** Blessures déjà prévues par les sorts du même nom sur la pile (hors copies encore à décider). */
function plannedDamage(s: GameState, me: number, name: string, skip: Set<string>, d: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of s.stack) {
    if (it.controller !== me || it.name !== name || skip.has(it.id) || !it.targets[0]) continue;
    const k = targetKey(it.targets[0]);
    out.set(k, (out.get(k) ?? 0) + d);
  }
  return out;
}

/**
 * Choix dont la bonne réponse se voit mal à court terme (la simulation s'arrête trop tôt) :
 * porteur de l'Anneau (la plus forte créature), Jon Irenicus (donner la créature la moins utile, qui ira attaquer les autres),
 * Agitator Ant (deux marqueurs sur sa meilleure créature).
 */
function scriptedChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  // Electro quitte le champ de bataille : tout le mana disponible part en blessures (sinon il serait perdu).
  if (p.kind === "chooseMode" && p.key === "electroPay") return [{ type: "choose", player: p.player, mode: p.modes.length - 1 }];
  // Tezzeret the Seeker −X : le X qui atteint le meilleur artefact de la bibliothèque (une pièce de combo d'abord), sans loyauté gâchée.
  if (p.kind === "chooseMode" && p.key === "tezzeretX") return tezzeretX(db, s, p, tezHelpers());
  // Artefact cherché et mis en jeu (Tezzeret, Whir of Invention…) : celui qui rapporte le plus dans la situation.
  const artifact = safe(() => artifactSearch(db, s, p, tezHelpers()), null);
  if (artifact) return artifact;
  // Recherche qui complète un combo (une seule pièce manque) : on prend cette pièce, sans simuler (le gain n'apparaît qu'au coup suivant).
  if (p.kind === "search" && p.max >= 1 && p.min <= 1) {
    // Animar prêt : la pièce qui fait gagner (Statue, puis Walking Ballista), avant Painter's Servant.
    const animar = safe(() => animarSearch(db, s, p), null);
    if (animar) return animar;
    const finisher = [...p.options].sort((a, b) => comboPieceScore(s, p.player, s.cards[b]?.name ?? "") - comboPieceScore(s, p.player, s.cards[a]?.name ?? ""))[0];
    if (finisher && comboPieceScore(s, p.player, s.cards[finisher]?.name ?? "") >= 10) return [{ type: "choose", player: p.player, iids: [finisher] }];
    // Fetchland, Farseek… : le terrain qui apporte les couleurs qui manquent.
    return safe(() => landSearchChoice(db, s, p), null);
  }
  // Shockland : 2 PV seulement si ce mana sert à lancer un sort ce tour.
  const shock = safe(() => shockChoice(db, s, p), null);
  if (shock) return shock;
  const hug = safe(() => hugChoice(db, s, p), null);
  if (hug) return hug;
  // Deck Zellix : Scion of Halaster, Demonic Consultation, Fact or Fiction, Ponder, Treachery, Illithid Harvester.
  const zellix = safe(() => zellixChoice(db, s, p), null);
  if (zellix) return zellix;
  const named = safe(() => revokerChoice(db, s, p), null);
  if (named) return named;
  // Couleur choisie pour de bon (Gauntlet of Power, Painter's Servant, Coldsteel Heart…) : celle qui profite au deck.
  const color = safe(() => colorChoice(db, s, p, true), null);
  if (color) return color;
  // Spellskite : détourner le sort adverse qui vise son meilleur permanent.
  const redirect = safe(() => redirectChoice(db, s, p), null);
  if (redirect) return redirect;
  // Marqueurs (deck Vorel) : proliférer, doubler, Zimone, Energy Chamber, marqueur retiré pour Power Conduit.
  const counters = safe(() => counterChoice(db, s, p, permanentValue), null);
  if (counters) return counters;
  if (p.kind !== "choosePermanents") return null;
  const me = p.player;
  const pick = (iids: string[]): Action[] => [{ type: "choose", player: me, iids }];
  // Pillage (Daretti +2…) et défausses imposées : la simulation ne voit que le nombre de cartes en main,
  // pas leur qualité ; on choisit donc directement les cartes à défausser.
  if (isHandDiscard(s, p) && (LOOT_KEYS.has(p.key) || p.min > 0)) return pick(handDiscardChoice(db, s, me, p.options, p.min, p.min > 0 ? p.min : p.max, LOOT_KEYS.has(p.key)));
  const strongest = (opts: string[]) => [...opts].sort((a, b) => safe(() => power(db, s, s.cards[b]) - power(db, s, s.cards[a]), 0) || valueAnywhere(db, s, b) - valueAnywhere(db, s, a));
  if (p.key === "ringBearer" || p.key === "agitatorAnt") return p.options.length ? pick(strongest(p.options).slice(0, 1)) : null;
  if (p.key === "jonGive") {
    const ok = p.options.filter((i) => !s.cards[i]?.isCommander && s.cards[i]?.name !== "Jon Irenicus, Shattered One");
    const worst = [...ok].sort((a, b) => valueAnywhere(db, s, a) - valueAnywhere(db, s, b))[0];
    return pick(worst ? [worst] : []);
  }
  return null;
}

/** Fonctions passées à aiTezzeret.ts. */
const tezHelpers = (): TezzeretHelpers => ({ evaluate, comboPieceScore, permanentValue, danger: crackBack });

/**
 * Choix des sorts group hug du deck Kenrith, que la simulation voit mal :
 * - forces unies (Minds Aglow, Collective Voyage) : le lanceur paie tout le mana qu'il peut (c'est lui qui en profite le plus),
 *   sans vider sa bibliothèque avec Minds Aglow (sauf avec Laboratory Maniac) ; dans les simulations, les autres ne paient rien ;
 * - Pir's Whim : tout le monde est « ami » (un terrain), sauf l'adversaire le plus menaçant s'il a un artefact ou un enchantement à perdre.
 */
function hugChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode") return null;
  const me = p.player;
  if (p.key === "joinForcesPay") {
    if (p.data.owner !== me) return null;
    let n = p.modes.length - 1;
    if (p.data.key === "mindsAglow" && !controlsName(db, s, me, "Laboratory Maniac")) n = Math.min(n, Math.max(0, s.players[me].library.length - 3));
    return [{ type: "choose", player: me, mode: n }];
  }
  if (p.key === "pirsWhim" && isGroupHug(s, me)) {
    const who = (p.data.order as number[])[p.data.idx as number];
    if (who === me) return [{ type: "choose", player: me, mode: 0 }];
    const weights = focus?.me === me ? focus.weights : opponentWeights(s, me, db);
    const opps = livingOpponents(s, me).map((q) => q.id);
    const top = [...opps].sort((a, b) => (weights[b] ?? 1) - (weights[a] ?? 1))[0];
    const hasTarget = battlefieldOf(s, who).some((c) => safe(() => /Artifact|Enchantment/.test(cardData(db, c).typeLine), false));
    const clearTop = (weights[top] ?? 1) >= 1.8;
    return [{ type: "choose", player: me, mode: who === top && clearTop && hasTarget ? 1 : 0 }];
  }
  return null;
}

/**
 * Spellskite (« changer la cible d'un sort ou d'une capacité vers Spellskite ») : le sort ou la capacité adverse
 * qui vise le permanent le plus précieux de l'IA (Animar, une pièce de combo…) ; « Aucune » si rien ne vaut le coup.
 * Sans ce choix, la simulation prenait toujours « Aucune » et l'IA n'activait jamais Spellskite.
 */
export function redirectChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || p.key !== "redirect") return null;
  const me = p.player;
  const to = s.cards[p.data.to as string];
  const items = (p.data.items as string[]) ?? [];
  let best = 0;
  let bestScore = 0;
  items.forEach((id, k) => {
    const item = s.stack.find((x) => x.id === id);
    if (!item || item.controller === me) return;
    const text = sourceText(db, s, item.ability ? item.source : item.iid) || item.label;
    if (!HARMFUL.test(text) && !/becomes? (a|an) [^.]*\d+\/\d+|loses all abilities/i.test(text)) return;
    let sc = 0;
    for (const t of item.targets) {
      if (t.kind !== "card") continue;
      const inst = s.cards[t.iid];
      if (!inst || inst.controller !== me || inst.zone !== "battlefield" || inst.iid === to?.iid) continue;
      sc = Math.max(sc, permanentValue(db, s, inst) + (inst.isCommander ? 4 : 0) + (hasComboPartner(s, me, inst.iid) ? 4 : 0));
    }
    if (to) sc -= 0.6 * permanentValue(db, s, to);
    if (sc > bestScore) {
      best = k + 1;
      bestScore = sc;
    }
  });
  return [{ type: "choose", player: me, mode: best }];
}

const NAMERS = new Set(["Pithing Needle", "Phyrexian Revoker", "Sorcerous Spyglass"]);

/**
 * Nom choisi par Pithing Needle, Phyrexian Revoker ou Sorcerous Spyglass : la carte adverse dont les capacités activées
 * menacent le plus (pièce de combo, planeswalker, commandant, capacités nombreuses), jamais une de ses propres cartes.
 * La simulation ne voit pas la différence (rien ne change tout de suite) : sans ce choix, l'IA prenait le premier nom de la liste.
 */
export function revokerChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || p.key !== "revokerName" || !p.modes.length) return null;
  const source = s.cards[p.data.iid as string];
  if (!source || !NAMERS.has(source.name)) return null;
  const me = p.player;
  const mana = source.name === "Phyrexian Revoker";
  const weights = focus?.me === me ? focus.weights : opponentWeights(s, me, db);
  const scores = new Map<string, number>(p.modes.map((n) => [n, 0]));
  for (const inst of Object.values(s.cards)) {
    if (inst.zone !== "battlefield" && inst.zone !== "command") continue;
    const card = safe(() => cardData(db, inst), null);
    if (!card || !scores.has(card.name)) continue;
    const abilities = safe(() => activatedAbilities(db, s, inst), []);
    const manaAbilities = mana && !isLand(card) ? safe(() => manaOptions(db, s, inst).length, 0) : 0;
    let v = abilities.filter((a) => !a.isMana).length * 3 + Math.min(2, manaAbilities) * 1.5;
    if (isPlaneswalker(card)) v += 5;
    if (!v) continue;
    const owner = inst.controller ?? inst.owner;
    if (COMBO_PIECES.has(card.name)) v += 4 + (hasComboPartner(s, owner, inst.iid) ? 6 : 0);
    if (inst.isCommander) v += 3;
    if (inst.zone === "command") v *= 0.4;
    const sign = sameTeam(s, owner, me) ? -1.5 : s.players[owner]?.lost ? 0 : (weights[owner] ?? 1);
    scores.set(card.name, (scores.get(card.name) ?? 0) + sign * v);
  }
  let best = 0;
  p.modes.forEach((n, k) => {
    if ((scores.get(n) ?? 0) > (scores.get(p.modes[best]) ?? 0)) best = k;
  });
  // Rien d'adverse à bloquer : un nom que personne n'a en jeu plutôt qu'une de ses propres cartes.
  if ((scores.get(p.modes[best]) ?? 0) < 0) best = Math.max(0, p.modes.findIndex((n) => (scores.get(n) ?? 0) === 0));
  return [{ type: "choose", player: me, mode: best }];
}

/** Choix des cibles des copies d'un sort de blessures (Grapeshot) : selon le plan de répartition. */
function copyTargetChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || (p.key !== "copyTargetsAll" && p.key !== "newTarget")) return null;
  const d = (p.data.hint as { damage?: number } | undefined)?.damage;
  if (!d) return null;
  const me = p.player;
  const ids = p.data.ids as string[];
  const pos = p.key === "newTarget" ? ((p.data.pos as number) ?? 0) : 0;
  const options = p.data.options as Target[];
  const keep = p.data.keep as number;
  const item = s.stack.find((x) => x.id === ids[pos]);
  if (!item || (p.key === "newTarget" && ((p.data.idx as number) ?? 0) !== 0)) return null;
  const current = item.targets[0];
  const rest = ids.slice(pos);
  const assigned = plannedDamage(s, me, item.name, new Set(rest), d);
  const plan = damagePlan(db, s, me, current ? [current, ...options] : options, assigned, rest.length, d);
  const same = (a: Target | undefined, b: Target | undefined) => !!a && !!b && targetKey(a) === targetKey(b);
  const choose = (mode: number): Action[] => [{ type: "choose", player: me, mode }];
  if (p.key === "copyTargetsAll") {
    if (plan.length === rest.length && plan.every((t) => same(t, plan[0]))) {
      if (keep && same(plan[0], current)) return choose(0);
      const k = options.findIndex((t) => same(t, plan[0]));
      if (k >= 0) return choose(keep + 1 + k);
    }
    return choose(keep);
  }
  const want = plan[0];
  if (!want || same(want, current)) {
    // Toutes les copies restantes gardent la cible : on s'arrête là.
    if ((p.data.stop as number) && plan.every((t) => same(t, current))) return choose(keep + options.length);
    return choose(0);
  }
  const k = options.findIndex((t) => same(t, want));
  return choose(k >= 0 ? keep + k : 0);
}
