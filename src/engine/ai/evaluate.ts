// IA : évaluation d'une position (valeur des permanents, des joueurs, menaces, adversaire visé).
import { isOpponent, isTwoHeaded, nextTurnNumberOf, sameTeam, teammateOf } from "../teams.ts";
import type { CardDb, Card } from "../../shared/cards.ts";
import { withFrozenState, cardData, isLand, isCreature, power, combatAmount, assignsToughness, toughness, hasKeyword, isPlaneswalker, isBattle, printedDefense, abilitiesLost, isArtifact, battlefieldOf } from "../characteristics.ts";
import { manaOptions, abilityList, keepsRedMana } from "../game.ts";
import { costOf } from "../cardScripts.ts";
import { nextPlayer } from "../ops.ts";
import { saiComboValue } from "../aiSai.ts";
import { counterValue } from "../aiVorel.ts";
import { planBonus } from "../aiPlan.ts";
import type { GameState, CardInstance, Action } from "../types.ts";
import { isGroupHug } from "./groupHug.ts";
import { comboValue, winProgress, controlsName, comboMissing, comboNames, possibleCombos } from "./combos.ts";
import { hasArtifactRecursion, judging } from "./quick.ts";
import { ongoingValue } from "./ongoing.ts";
import { DEFAULT_WEIGHTS, weightsFor, type Weights } from "./weights.ts";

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
/**
 * Bibelot : un petit artefact qui ne fait que se sacrifier pour piocher une carte (Mishra's Bauble, Chromatic Star…),
 * reconnu à son texte. Il ne vaut que par la carte qu'il fera piocher.
 */
const baubleCache = new Map<string, boolean>();
function isBauble(card: Card): boolean {
  let hit = baubleCache.get(card.name);
  if (hit === undefined) {
    const text = card.oracleText ?? "";
    hit = card.cmc <= 1 && /Artifact/.test(card.typeLine) && !isCreature(card) && /Sacrifice (this artifact|~|[^:]*Bauble)/.test(text) && /[Dd]raw a card/.test(text);
    baubleCache.set(card.name, hit);
  }
  return hit;
}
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

export function safe<T>(f: () => T, fallback: T): T {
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
    const t = Math.max(0, safe(() => toughness(db, s, inst), 0) - (inst.boost?.[1] ?? 0));
    // Arcades, Doran, High Alert : elle frappe avec son endurance.
    const p = safe(() => assignsToughness(db, s, inst), false) ? t : Math.max(0, safe(() => power(db, s, inst), 0) - (inst.boost?.[0] ?? 0));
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
  } else if (isBattle(card)) {
    // Bataille : elle vaut surtout par sa face arrière, de plus en plus proche à mesure que sa défense baisse ;
    // une fois vaincue, la créature (ou autre) lancée gratuitement prend le relais dans l'évaluation.
    const printed = Math.max(1, printedDefense(card));
    const left = Math.max(0, inst.counters.defense ?? printed);
    return 1 + 0.4 * card.cmc + 4 * (1 - Math.min(left, printed) / printed) + (inst.defeated ? 2 : 0);
  } else if (isBauble(card)) {
    // Bibelot : il ne vaut que par la carte qu'il fera piocher une fois sacrifié.
    v = 0.4;
  } else {
    v = 1 + 0.6 * card.cmc;
  }
  // Sans ses capacités (Kenrith's Transformation, Darksteel Mutation…), un commandant ou une pièce de combo ne fait plus rien.
  const lost = inst.zone === "battlefield" && !!card.oracleText && safe(() => abilitiesLost(db, s, inst), false);
  // Le commandant est le moteur du deck : en jeu, il vaut plus que son corps.
  if (inst.isCommander) v += lost ? 0 : inst.zone === "battlefield" ? 4 : 2;
  // Ce qu'il rapportera aux tours suivants, d'après son texte (mana, pioche, jetons, drain, réductions de coût).
  if (!lost && inst.zone === "battlefield" && !inst.isToken) v += ongoingValue(card);
  // Animar : chaque créature en main coûtera moins cher (et le fera grandir), chaque marqueur rend les suivantes moins chères.
  // Le bonus par créature en main reste petit : sinon lancer une créature (qui quitte la main) ferait baisser la note.
  if (!lost && inst.zone === "battlefield" && inst.name === "Animar, Soul of Elements") {
    const creatures = s.players[inst.controller].hand.filter((i) => safe(() => isCreature(cardData(db, s.cards[i])), false)).length;
    v += 0.3 * Math.min(creatures, 5) + 0.5 * Math.min(inst.counters["+1/+1"] ?? 0, 6);
  }
  if (inst.isToken && !isCreature(card)) v = Math.min(v, 1.2);
  // Marqueurs que la carte utilise (charge, temps, stockage, ingéniosité… : Darksteel Reactor, Titan Forge, Jhoira).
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
export function playsNext(s: GameState, me: number): boolean {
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

function playerValue(db: CardDb, s: GameState, id: number, view?: HugView, W: Weights = DEFAULT_WEIGHTS): number {
  const q = s.players[id];
  if (q.lost) return -1000;
  let v = W.life * lifeScore(q.life) - q.poison * 3;
  if (view === "hugSelf" && q.life > 30) v = lifeScore(30) + 0.2 * (q.life - 30) - q.poison * 3;
  if (view === "hugOpp" && q.life > 20) v = lifeScore(20) + 0.4 * (q.life - 20) - q.poison * 3;
  const cmdr = Math.max(0, ...Object.values(q.commanderDamage));
  if (cmdr >= 8) v -= (cmdr - 7) * 1.5;
  v += W.hand * Math.min(q.hand.length, 8) * (view === "hugSelf" ? 1.6 : view === "hugOpp" ? 1.1 * HUG_OPP_RESOURCES + 0.15 : 1.1);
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
  if (!view) v += W.plan * safe(() => planBonus(db, s, id, combo), 0);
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
    v += W.perm * val;
  }
  // Les premiers terrains comptent plus : on a besoin de mana pour jouer.
  v += W.land * Math.min(lands, 7) * 0.6 * (view === "hugOpp" ? HUG_OPP_RESOURCES : 1);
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

/** Valeur des artefacts chers du cimetière quand le joueur a de quoi les ramener. */
function graveyardValue(db: CardDb, s: GameState, id: number): number {
  const q = s.players[id];
  if (!q.graveyard.length || !hasArtifactRecursion(s, id, db)) return 0;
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
    if (isCreature(card)) t += Math.max(0, safe(() => combatAmount(db, s, inst), 0)) * (inst.isCommander ? 2 : 1) + 0.5;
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
export let focus: { me: number; weights: Record<number, number> } | null = null;
export function setFocus(v: { me: number; weights: Record<number, number> } | null) {
  focus = v;
}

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
  return withFrozenState(s, () => evaluateFrozen(db, s, me));
}

function evaluateFrozen(db: CardDb, s: GameState, me: number): number {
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
  const W = weightsFor(db, s, me);
  let mine = playerValue(db, s, me, hug ? "hugSelf" : undefined, W);
  // Troll à deux têtes : le jeu du coéquipier compte presque autant que le sien (sans compter deux fois la vie partagée).
  const mate = teammateOf(s, me);
  if (mate !== undefined && !s.players[mate].lost) mine += 0.8 * (playerValue(db, s, mate, hug ? "hugSelf" : undefined, W) - lifeValue(s, mate));
  let total = 0;
  let wsum = 0;
  let top = -Infinity;
  for (const q of opps) {
    const v = playerValue(db, s, q.id, hug ? "hugOpp" : undefined, W);
    const w = weights[q.id] ?? 1;
    total += v * w;
    wsum += w;
    top = Math.max(top, v);
  }
  // Les adversaires éliminés comptent beaucoup (plus encore celui qu'on visait).
  let dead = 0;
  for (const q of s.players) if (isOpponent(s, me, q.id) && q.lost) dead += 60 * (weights[q.id] ?? 1);
  return mine - 0.8 * W.oppAvg * (total / wsum) - 0.2 * W.oppTop * top + dead;
}
