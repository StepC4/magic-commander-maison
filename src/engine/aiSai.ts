// IA : les combos du deck Sai, Master Thopterist (et de tout deck qui en a les pièces).
//
// La simulation de l'IA voit un coup à l'avance : elle ne trouve pas seule une boucle qui demande
// de répondre à sa propre capacité (engager Basalt Monolith pendant que son dégagement est sur la pile).
// Ce module joue ces combos pas à pas, puis laisse la détection des boucles (loop.ts) les répéter :
//
// - Basalt Monolith + Rings of Brighthearth : mana incolore infini. Un tour de boucle :
//   engager le Monolith (3), payer {3} pour le dégager, payer {2} pour copier le dégagement (Rings),
//   la copie le dégage, on le réengage en réponse, puis le dégagement d'origine le dégage : +1 mana.
// - avec Walking Ballista : quatre tours de boucle, un marqueur +1/+1, une blessure à un adversaire.
//   Ce « grand tour » revient à la même situation avec un point de vie en moins chez l'adversaire :
//   le moteur le reconnaît comme une boucle et l'IA le répète autant de fois que l'adversaire a de PV.
// - Painter's Servant + Grindstone : toutes les cartes partagent une couleur, Grindstone meule
//   toute la bibliothèque d'un adversaire (et la copie de Rings, celle d'un deuxième).
//
// Les pièces sont connues de l'IA (COMBOS dans ai.ts) : elle les garde en main et les cherche
// avec ses tuteurs (Whir of Invention, Tezzeret, Arcum Dagsson, Trinket Mage, Tolaria West…).
import { isActive, isOpponent, sameTeam } from "./teams.ts";
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, power } from "./characteristics.ts";
import { abilityList, applyAction, planManaPayment } from "./game.ts";
import { MAX_LOOP_REPEAT } from "./loop.ts";
import type { Action, CardInstance, GameState, ManaColor, Pending } from "./types.ts";

export const MONOLITH = "Basalt Monolith";
export const RINGS = "Rings of Brighthearth";
export const BALLISTA = "Walking Ballista";
export const PAINTER = "Painter's Servant";
export const GRINDSTONE = "Grindstone";
export const EMRY = "Emry, Lurker of the Loch";
export const PARADOX = "Paradox Engine";
export const PETAL = "Lotus Petal";
export const URZA = "Urza, Lord High Artificer";
export const AETHERFLUX = "Aetherflux Reservoir";
export const FAIR = "Inventors' Fair";
export const ARCUM = "Arcum Dagsson";
export const BRIDGE = "Ensnaring Bridge";
export const FLUTE = "Citanul Flute";
/** Créatures-artefacts à 0 que Citanul Flute (X = 0) va chercher pour relancer Paradox Engine. */
const ZERO_DROPS = ["Ornithopter", "Memnite"];

/** Combos du deck Sai (même format que COMBOS dans ai.ts). */
export const SAI_COMBOS: string[][][] = [
  [[MONOLITH], [RINGS], [BALLISTA]],
  [[PAINTER], [GRINDSTONE]],
  [[EMRY], [PARADOX], [PETAL]],
];

/** Créatures qui sont des pièces de combo, avec les cartes qui les complètent. */
const PROTECTED: [string, string[]][] = [
  [BALLISTA, [MONOLITH, RINGS]],
  [PAINTER, [GRINDSTONE]],
  [EMRY, [PARADOX, PETAL, BALLISTA]],
  [URZA, [PARADOX, MONOLITH]],
];

/** Nombre maximal de répétitions de la boucle de Walking Ballista par tour (garde-fou). */
const MAX_BALLISTA_REPEATS = 12;
/** Mana visé avec la boucle du Monolith quand il n'y a pas de Walking Ballista. */
const PUMP_TARGET = 30;
/** Avec Urza : de quoi payer beaucoup d'activations ({5} chacune). */
const URZA_PUMP_TARGET = 150;
/** Cartes jouées gratuitement avec Urza au plus par tour (garde-fou : chaque activation passe par la pile). */
const MAX_URZA_PLAYS = 40;
/** Cartes laissées dans la bibliothèque par Urza. */
const URZA_LIBRARY_RESERVE = 5;
/** Tours de boucle Emry + Paradox Engine sans Aetherflux Reservoir (Thopters de Sai, mana). */
const EMRY_LOOPS = 10;

const COLORS: ManaColor[] = ["C", "U", "W", "B", "R", "G"];

function tryActions(db: CardDb, s: GameState, actions: Action[]): GameState | null {
  try {
    let t = s;
    for (const a of actions) t = applyAction(db, t, a);
    return t;
  } catch {
    return null;
  }
}

/** Engagements pour payer `cost` avec ses terrains et artefacts (null : impossible). */
function safePlan(db: CardDb, s: GameState, me: number, cost: string): Action[] | null {
  try {
    const plan = planManaPayment(db, s, me, cost, 0);
    return plan ? plan.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })) : null;
  } catch {
    return null;
  }
}

function mine(s: GameState, me: number, name: string): CardInstance | undefined {
  return battlefieldOf(s, me).find((i) => i.name === name && !i.suppressed);
}

function abilityIndex(db: CardDb, s: GameState, inst: CardInstance, label: RegExp, mana = false): number {
  try {
    return abilityList(db, s, inst).findIndex(({ ab }) => !!ab.isMana === mana && label.test(ab.label));
  } catch {
    return -1;
  }
}

function isArtifactInst(db: CardDb, _s: GameState, inst: CardInstance): boolean {
  try {
    return isArtifact(cardData(db, inst));
  } catch {
    return false;
  }
}

function poolTotal(s: GameState, me: number): number {
  return Object.values(s.players[me].manaPool).reduce((a, b) => a + b, 0);
}

function quiet(s: GameState): boolean {
  return !s.stack.length && !s.pending && !s.queue.length && !s.triggers.length && !s.events.length && s.winner === null;
}

function livingOpponents(s: GameState, me: number): number[] {
  return s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost).map((q) => q.id);
}

/** Adversaires dans l'ordre où ils jouent après `me` (jamais le coéquipier en Troll à deux têtes). */
function opponentsInTurnOrder(s: GameState, me: number): number[] {
  const n = s.players.length;
  const out: number[] = [];
  for (let k = 1; k < n; k++) {
    const id = (me + k) % n;
    if (!s.players[id].lost && isOpponent(s, me, id)) out.push(id);
  }
  return out;
}

/** Painter's Servant (couleur choisie) et Grindstone : chaque activation vide une bibliothèque. */
function painterActive(s: GameState, me: number): boolean {
  const painter = mine(s, me, PAINTER);
  return !!painter?.chosenColor;
}

function ballistaCounters(inst: CardInstance | undefined): number {
  return inst?.counters["+1/+1"] ?? 0;
}

/**
 * Valeur des combos du deck pour l'évaluation : les pièces posées valent plus que celles en main,
 * un combo prêt à partir vaut beaucoup (l'IA les pose en priorité et les protège).
 */
export function saiComboValue(s: GameState, id: number): number {
  let v = 0;
  const field = (name: string) => !!mine(s, id, name);
  const q = s.players[id];
  const inHand = (name: string) => q.hand.some((i) => s.cards[i]?.name === name);
  const monolith = field(MONOLITH);
  const rings = field(RINGS);
  if (monolith && rings) {
    v += 4;
    if (field(BALLISTA) && ballistaCounters(mine(s, id, BALLISTA)) > 0) v += 12;
    else if (inHand(BALLISTA)) v += 8;
  } else if ((monolith || rings) && (monolith || inHand(MONOLITH)) && (rings || inHand(RINGS))) v += 1.5;
  const petal = q.graveyard.some((i) => s.cards[i]?.name === PETAL) || inHand(PETAL) || field(PETAL);
  if (field(EMRY) && field(PARADOX) && petal) v += field(AETHERFLUX) ? 12 : 4;
  if (field(URZA) && field(PARADOX)) v += field(AETHERFLUX) ? 8 : 4;
  // Créatures pièces de combo : ne pas les perdre en combat (bloquer, attaquer dans un mauvais échange).
  // Elles valent plus quand une autre pièce de leur combo est déjà là.
  for (const [piece, partners] of PROTECTED) {
    const inst = mine(s, id, piece);
    if (!inst || (piece === BALLISTA && ballistaCounters(inst) === 0)) continue;
    v += 2.5;
    if (partners.some((n) => field(n) || inHand(n))) v += 3.5;
  }
  if (painterActive(s, id) && field(GRINDSTONE)) v += 5;
  else if ((field(PAINTER) || inHand(PAINTER)) && (field(GRINDSTONE) || inHand(GRINDSTONE)) && (field(PAINTER) || field(GRINDSTONE))) v += 1.5;
  return v;
}

/** Engager un terrain ou un artefact (pas le Monolith) pour avoir de quoi payer Rings of Brighthearth. */
function tapSomething(db: CardDb, s: GameState, me: number, avoid: Set<string>): Action[] | null {
  for (const inst of battlefieldOf(s, me)) {
    if (inst.tapped || avoid.has(inst.iid)) continue;
    for (const color of COLORS) {
      const a: Action = { type: "tapForMana", player: me, iid: inst.iid, color };
      const t = tryActions(db, s, [a]);
      if (t && poolTotal(t, me) > poolTotal(s, me)) return [a];
    }
  }
  return null;
}

/** Nombre de fois que `me` a déjà répété une boucle contenant `label` ce tour-ci. */
function repeatsThisTurn(s: GameState, me: number, label: string): number {
  const name = s.players[me].name;
  return s.log.filter((l) => l.turn === s.turn && l.text.startsWith(`${name} répète la boucle`) && l.text.includes(label)).length;
}

/** Adversaire visé par Walking Ballista : le plus près de la mort (un éliminé de plus à chaque fois). */
function ballistaTarget(s: GameState, me: number): number | undefined {
  const opps = livingOpponents(s, me).filter((id) => s.players[id].life > 0);
  opps.sort((a, b) => s.players[a].life - s.players[b].life);
  return opps[0];
}

/** Boucle Monolith + Rings (+ Walking Ballista) pendant sa phase principale. */
function monolithStep(db: CardDb, s: GameState, me: number): Action[] | null {
  const mono = mine(s, me, MONOLITH);
  const rings = mine(s, me, RINGS);
  if (!mono || !rings) return null;
  const untapIdx = abilityIndex(db, s, mono, /dégager Basalt Monolith/);
  if (untapIdx < 0) return null;
  const top = s.stack[s.stack.length - 1];
  // Le dégagement d'origine est encore sur la pile et la copie a déjà dégagé le Monolith : on le réengage.
  if (top && top.controller === me && top.source === mono.iid && !mono.tapped && !s.pending) {
    const tap: Action = { type: "tapForMana", player: me, iid: mono.iid, color: "C" };
    return tryActions(db, s, [tap]) ? [tap] : null;
  }
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (!main || !quiet(s) || s.priority !== me) return null;
  if (!livingOpponents(s, me).length) return null;

  const pool = poolTotal(s, me);
  const ballista = mine(s, me, BALLISTA);
  const ballistaInHand = s.players[me].hand.find((i) => s.cards[i]?.name === BALLISTA);
  const mini = (): Action[] | null => {
    if (mono.tapped) {
      // Engagé plus tôt (il ne se dégage pas tout seul) : on paie {3} pour le dégager, Rings le copie, et la boucle démarre.
      const activate: Action = { type: "activate", player: me, iid: mono.iid, ability: untapIdx };
      if (pool >= 3) return tryActions(db, s, [activate]) ? [activate] : null;
      const plan = safePlan(db, s, me, "{3}");
      if (!plan) return null;
      const acts: Action[] = [...plan, activate];
      return tryActions(db, s, acts) ? acts : null;
    }
    if (pool < 2) return tapSomething(db, s, me, new Set([mono.iid]));
    const acts: Action[] = [
      { type: "tapForMana", player: me, iid: mono.iid, color: "C" },
      { type: "activate", player: me, iid: mono.iid, ability: untapIdx },
    ];
    return tryActions(db, s, acts) ? acts : null;
  };

  if (ballista && ballistaCounters(ballista) > 0) {
    const addIdx = abilityIndex(db, s, ballista, /marqueur \+1\/\+1/);
    const pingIdx = abilityIndex(db, s, ballista, /blessure/);
    if (addIdx < 0 || pingIdx < 0) return null;
    // Le grand tour (mana, marqueur, blessure) a été reconnu comme une boucle : on le répète jusqu'à la mort de la cible.
    const offer = s.loopOffer;
    if (offer?.player === me && offer.label.includes(BALLISTA) && offer.label.includes(MONOLITH)) {
      const ping = offer.actions.find((a) => a.type === "activate" && a.iid === ballista.iid && a.ability === pingIdx);
      const target = ping?.type === "activate" ? ping.targets?.[0] : undefined;
      const victim = target?.kind === "player" ? s.players[target.player] : undefined;
      if (victim && !victim.lost && victim.life > 0 && repeatsThisTurn(s, me, BALLISTA) < MAX_BALLISTA_REPEATS) {
        // (aiDecide vérifie le coup avant de le jouer : pas de deuxième essai ici, la répétition coûte cher.)
        return [{ type: "repeatLoop", player: me, times: Math.min(MAX_LOOP_REPEAT, victim.life) }];
      }
    }
    const target = ballistaTarget(s, me);
    if (target === undefined) return null;
    // Walking Ballista garde toujours un marqueur (sinon elle meurt) : on tire avec les autres.
    if (ballistaCounters(ballista) >= 2) {
      const ping: Action = { type: "activate", player: me, iid: ballista.iid, ability: pingIdx, targets: [{ kind: "player", player: target }] };
      return tryActions(db, s, [ping]) ? [ping] : null;
    }
    if (pool >= 6) {
      const add: Action = { type: "activate", player: me, iid: ballista.iid, ability: addIdx };
      return tryActions(db, s, [add]) ? [add] : null;
    }
    return mini();
  }

  // Walking Ballista au cimetière : Emry permet de la relancer depuis le cimetière.
  const ballistaYard = s.players[me].graveyard.find((i) => s.cards[i]?.name === BALLISTA);
  const emry = mine(s, me, EMRY);
  if (!ballistaInHand && ballistaYard && (emry || s.cards[ballistaYard].playable?.player === me)) {
    const pl = s.cards[ballistaYard].playable;
    if (pl?.player === me && (pl.until === undefined || pl.until >= s.turn)) {
      if (pool >= 4) {
        const cast: Action = { type: "cast", player: me, iid: ballistaYard, x: 1 };
        if (tryActions(db, s, [cast])) return [cast];
      }
      return mini();
    }
    if (emry && !emry.tapped) {
      const idx = abilityIndex(db, s, emry, /cimetière/);
      const a: Action = { type: "activate", player: me, iid: emry.iid, ability: idx, targets: [{ kind: "card", iid: ballistaYard }] };
      if (idx >= 0 && tryActions(db, s, [a])) return [a];
    }
  }

  if (ballistaInHand) {
    // Walking Ballista en main : on la lance avec un marqueur (en gardant {2} pour Rings).
    if (pool >= 4) {
      const cast: Action = { type: "cast", player: me, iid: ballistaInHand, x: 1 };
      if (tryActions(db, s, [cast])) return [cast];
    }
    return mini();
  }

  // Pas de Walking Ballista : on se fait une bonne réserve de mana pour le reste de la main
  // (deux fois par tour au plus, pour ne pas tourner en rond).
  const pumps = repeatsThisTurn(s, me, MONOLITH);
  const urza = !!mine(s, me, URZA) && s.players[me].library.length > URZA_LIBRARY_RESERVE;
  const target = urza ? URZA_PUMP_TARGET : PUMP_TARGET;
  if (pumps >= 2 || pool >= target) return null;
  if (!s.players[me].hand.length && !urza) return null;
  const offer = s.loopOffer;
  if (offer?.player === me && offer.label === MONOLITH) {
    const repeat: Action = { type: "repeatLoop", player: me, times: Math.min(MAX_LOOP_REPEAT, target - pool) };
    if (tryActions(db, s, [repeat])) return [repeat];
  }
  // Deux tours de boucle au plus à la main avant que le moteur la reconnaisse (puis on la répète).
  const manual = s.log.filter((l) => l.turn === s.turn && l.text.startsWith(`${s.players[me].name} copie « ${MONOLITH}`)).length;
  if (pumps > 0 || manual >= 3) return null;
  return mini();
}

/** Painter's Servant + Grindstone : vider la bibliothèque d'un adversaire. */
function grindstoneStep(db: CardDb, s: GameState, me: number): Action[] | null {
  if (!quiet(s) || s.priority !== me) return null;
  const grind = mine(s, me, GRINDSTONE);
  if (!grind || grind.tapped || !painterActive(s, me)) return null;
  // Pendant sa phase principale, ou à la fin du tour de l'adversaire qui joue juste avant nous (Grindstone se dégage aussitôt).
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  const next = opponentsInTurnOrder(s, s.activePlayer)[0];
  const lastEnd = !isActive(s, me) && s.step === "end" && next !== undefined && sameTeam(s, next, me);
  if (!main && !lastEnd) return null;
  const idx = abilityIndex(db, s, grind, /meule/);
  if (idx < 0) return null;
  const targets = opponentsInTurnOrder(s, me).filter((id) => s.players[id].library.length > 0);
  if (!targets.length) return null;
  const taps = payGeneric(db, s, me, 3);
  if (!taps) return null;
  for (const target of targets) {
    const acts: Action[] = [...taps, { type: "activate", player: me, iid: grind.iid, ability: idx, targets: [{ kind: "player", player: target }] }];
    if (tryActions(db, s, acts)) return acts;
  }
  return null;
}

/**
 * Mana générique pour `n` : terrains et pierres d'abord, puis Urza engage des artefacts pour {U}
 * (jamais les pièces de combo ni Painter's Servant). `reserved` : permanents à ne pas engager (Inventors' Fair…).
 */
function payGeneric(db: CardDb, s: GameState, me: number, n: number, reserved: string[] = []): Action[] | null {
  if (n <= 0) return [];
  let view = s;
  if (reserved.length) {
    view = structuredClone(s);
    for (const iid of reserved) if (view.cards[iid]) view.cards[iid].tapped = true;
  }
  const direct = safePlan(db, view, me, `{${n}}`);
  if (direct) return direct;
  const urza = mine(s, me, URZA);
  const mana = urza ? abilityIndex(db, s, urza, /ajouter \{U\}/, true) : -1;
  if (!urza || mana < 0) return null;
  const artifacts = battlefieldOf(view, me).filter((i) => !i.tapped && !KEEP_UNTAPPED.has(i.name) && i.name !== PAINTER && isArtifactInst(db, view, i));
  const taps: Action[] = [];
  for (const art of artifacts) {
    const a: Action = { type: "activate", player: me, iid: urza.iid, ability: mana, costChoices: [art.iid] };
    try {
      view = applyAction(db, view, a);
    } catch {
      continue;
    }
    taps.push(a);
    const rest = safePlan(db, view, me, `{${n}}`);
    if (rest) return [...taps, ...rest];
  }
  return null;
}

/**
 * Painter's Servant en jeu sans Grindstone : la lancer depuis la main, ou aller la chercher avec Inventors' Fair,
 * quand le mana du tour suffit pour la lancer et l'activer aussitôt (la bibliothèque visée est vidée sur-le-champ).
 */
function grindstoneTutorStep(db: CardDb, s: GameState, me: number): Action[] | null {
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (!main || !quiet(s) || s.priority !== me || !painterActive(s, me) || mine(s, me, GRINDSTONE)) return null;
  if (!opponentsInTurnOrder(s, me).some((id) => s.players[id].library.length > 0)) return null;
  const q = s.players[me];
  const inHand = q.hand.find((i) => s.cards[i]?.name === GRINDSTONE);
  if (inHand) {
    // {1} pour la lancer, {3} pour l'activer.
    if (!payGeneric(db, s, me, 4)) return null;
    const pay = payGeneric(db, s, me, 1);
    if (!pay) return null;
    const acts: Action[] = [...pay, { type: "cast", player: me, iid: inHand }];
    return tryActions(db, s, acts) ? acts : null;
  }
  if (!q.library.some((i) => s.cards[i]?.name === GRINDSTONE)) return null;
  const fair = mine(s, me, FAIR);
  if (!fair || fair.tapped) return null;
  const idx = abilityIndex(db, s, fair, /chercher un artefact/);
  if (idx < 0) return null;
  // {4} pour Inventors' Fair, puis {1} + {3} pour Grindstone.
  if (!payGeneric(db, s, me, 8, [fair.iid])) return null;
  const pay = payGeneric(db, s, me, 4, [fair.iid]);
  if (!pay) return null;
  const acts: Action[] = [...pay, { type: "activate", player: me, iid: fair.iid, ability: idx }];
  return tryActions(db, s, acts) ? acts : null;
}

/** Puissance des créatures adverses qu'Ensnaring Bridge arrêterait (force supérieure à notre main). */
function bridgeStops(db: CardDb, s: GameState, me: number): number {
  const hand = s.players[me].hand.length;
  let total = 0;
  for (const id of livingOpponents(s, me)) {
    for (const i of battlefieldOf(s, id)) {
      let p = 0;
      try {
        if (!isCreature(cardData(db, i))) continue;
        p = power(db, s, i);
      } catch {
        continue;
      }
      if (p > hand) total += p;
    }
  }
  return total;
}

/** Artefacts bon marché de la main qu'on peut lancer maintenant (sort lancé = Paradox Engine dégage tout, Sai donne un Thopter). */
function cheapArtifacts(db: CardDb, s: GameState, me: number): CardInstance[] {
  return s.players[me].hand
    .map((i) => s.cards[i])
    .filter((c) => {
      if (!c || c.name === BALLISTA || c.name === "Hangarback Walker") return false;
      try {
        const card = cardData(db, c);
        if (!isArtifact(card) || !/^(\{\d+\})*$/.test(card.manaCost ?? "")) return false;
        // Citanul Flute aussi, si on peut la payer : la lancer dégage tout et elle devient le moteur.
        return card.cmc <= 1 || (c.name === FLUTE && !!payGeneric(db, s, me, card.cmc));
      } catch {
        return false;
      }
    })
    .sort((a, b) => (cardData(db, a).cmc ?? 0) - (cardData(db, b).cmc ?? 0));
}

/**
 * Chaîne d'Arcum Dagsson (ligne de Stéphane) : Arcum va chercher Paradox Engine, puis Citanul Flute ;
 * chaque sort lancé (Ornithopter, Memnite… trouvés par la Flûte à X = 0) dégage Arcum et la Flûte
 * et donne un Thopter à sacrifier ; Arcum assemble Rings of Brighthearth + Basalt Monolith,
 * puis la Flûte trouve Walking Ballista (mana infini → Ballista tue tout le monde).
 */
function arcumChainWant(db: CardDb, s: GameState, me: number): string | null {
  const q = s.players[me];
  const lib = new Set(q.library.map((i) => s.cards[i]?.name));
  const has = (n: string) => !!mine(s, me, n);
  const inHand = (n: string) => q.hand.some((i) => s.cards[i]?.name === n);
  const missing = [RINGS, MONOLITH].filter((n) => !has(n));
  if (missing.some((n) => !lib.has(n))) return null;
  const fluteReach = has(FLUTE) || lib.has(FLUTE) || inHand(FLUTE);
  const ballistaReach = has(BALLISTA) || inHand(BALLISTA) || (lib.has(BALLISTA) && fluteReach);
  if (!ballistaReach) return null;
  const needFlute = !has(FLUTE) && !inHand(FLUTE) && (lib.has(BALLISTA) && !inHand(BALLISTA) && !has(BALLISTA));
  if (!has(PARADOX)) {
    if (!lib.has(PARADOX) || !missing.length) return null;
    // Chaque activation d'Arcum après Paradox Engine demande un sort lancé pour le dégager.
    const needed = missing.length + (needFlute ? 1 : 0);
    const zero = fluteReach ? q.library.filter((i) => ZERO_DROPS.includes(s.cards[i]?.name)).length : 0;
    return cheapArtifacts(db, s, me).length + zero >= needed ? PARADOX : null;
  }
  if (needFlute || (!has(FLUTE) && lib.has(FLUTE) && missing.length && !cheapArtifacts(db, s, me).length)) return FLUTE;
  return missing[0] ?? null;
}

/** L'artefact non-créature qu'Arcum Dagsson doit aller chercher (null : rien qui vaille un sacrifice). */
export function arcumWant(db: CardDb, s: GameState, me: number): string | null {
  const lib = new Set(s.players[me].library.map((i) => s.cards[i]?.name));
  const has = (n: string) => !!mine(s, me, n);
  // Gagner tout de suite : Grindstone avec Painter's Servant.
  if (painterActive(s, me) && !has(GRINDSTONE) && lib.has(GRINDSTONE)) return GRINDSTONE;
  const chain = arcumChainWant(db, s, me);
  if (chain) return chain;
  // Se protéger : une grosse attaque se prépare, Ensnaring Bridge l'arrête.
  if (!has(BRIDGE) && lib.has(BRIDGE) && bridgeStops(db, s, me) * 2 >= s.players[me].life) return BRIDGE;
  // Compléter un combo.
  if (has(MONOLITH) && !has(RINGS) && lib.has(RINGS)) return RINGS;
  if (has(RINGS) && !has(MONOLITH) && lib.has(MONOLITH)) return MONOLITH;
  if ((has(URZA) || (has(EMRY) && (has(PETAL) || s.players[me].hand.some((i) => s.cards[i]?.name === PETAL)))) && !has(PARADOX) && lib.has(PARADOX)) return PARADOX;
  if (!has(BRIDGE) && lib.has(BRIDGE) && bridgeStops(db, s, me) > 0) return BRIDGE;
  return null;
}

/** Arcum engagé avec Paradox Engine en jeu : lancer un petit artefact pour tout dégager (et un Thopter de Sai). */
function arcumUntapStep(db: CardDb, s: GameState, me: number): Action[] | null {
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (!main || !quiet(s) || s.priority !== me || !mine(s, me, PARADOX)) return null;
  const arcum = mine(s, me, ARCUM);
  if (!arcum?.tapped || !arcumWant(db, s, me)) return null;
  for (const c of cheapArtifacts(db, s, me)) {
    const cost = cardData(db, c).cmc ?? 0;
    const pay = payGeneric(db, s, me, cost);
    if (!pay) continue;
    const acts: Action[] = [...pay, { type: "cast", player: me, iid: c.iid }];
    if (tryActions(db, s, acts)) return acts;
  }
  return null;
}

/**
 * Citanul Flute à X = 0 : Walking Ballista quand Monolith + Rings tournent ;
 * sinon Ornithopter ou Memnite pour relancer la chaîne d'Arcum (Paradox Engine en jeu, Arcum engagé, rien d'autre à lancer).
 */
function fluteStep(db: CardDb, s: GameState, me: number): Action[] | null {
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (!main || !quiet(s) || s.priority !== me) return null;
  const flute = mine(s, me, FLUTE);
  if (!flute || flute.tapped) return null;
  const q = s.players[me];
  const inLib = (n: string) => q.library.some((i) => s.cards[i]?.name === n);
  const ballista = mine(s, me, MONOLITH) && mine(s, me, RINGS) && inLib(BALLISTA) && !mine(s, me, BALLISTA) && !q.hand.some((i) => s.cards[i]?.name === BALLISTA);
  const arcum = mine(s, me, ARCUM);
  const chain = !!mine(s, me, PARADOX) && !!arcum?.tapped && !!arcumWant(db, s, me) && !cheapArtifacts(db, s, me).length && ZERO_DROPS.some(inLib);
  if (!ballista && !chain) return null;
  const idx = abilityIndex(db, s, flute, /chercher une créature/);
  if (idx < 0) return null;
  const a: Action = { type: "activate", player: me, iid: flute.iid, ability: idx, x: 0 };
  return tryActions(db, s, [a]) ? [a] : null;
}

/** Arcum Dagsson : sacrifier une de NOS créatures-artefacts (jeton d'abord) pour la pièce qui manque. */
function arcumStep(db: CardDb, s: GameState, me: number): Action[] | null {
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (!main || !quiet(s) || s.priority !== me) return null;
  const arcum = mine(s, me, ARCUM);
  if (!arcum || arcum.tapped || !arcumWant(db, s, me)) return null;
  const idx = abilityIndex(db, s, arcum, /créature-artefact/);
  if (idx < 0) return null;
  const keep = new Set([PAINTER, BALLISTA, EMRY, "Sai, Master Thopterist", "Hangarback Walker"]);
  const fodder = battlefieldOf(s, me)
    .filter((i) => !keep.has(i.name) && isArtifactInst(db, s, i))
    .filter((i) => {
      try {
        return isCreature(cardData(db, i));
      } catch {
        return false;
      }
    })
    .sort((a, b) => Number(!!b.token) - Number(!!a.token));
  for (const f of fodder) {
    const a: Action = { type: "activate", player: me, iid: arcum.iid, ability: idx, targets: [{ kind: "card", iid: f.iid }] };
    if (tryActions(db, s, [a])) return [a];
  }
  return null;
}

/** Arcum Dagsson ne vise jamais la créature d'un adversaire (c'est lui qui irait chercher un artefact). */
export function saiForbidden(s: GameState, me: number, a: Action): boolean {
  if (a.type !== "activate" || s.cards[a.iid]?.name !== ARCUM) return false;
  return (a.targets ?? []).some((t) => t.kind === "card" && s.cards[t.iid]?.controller !== me);
}

/** Points de vie à atteindre pour tuer tous les adversaires avec Aetherflux Reservoir (50 PV par activation, en gardant 1 PV). */
function aetherfluxLifeNeeded(s: GameState, me: number): number {
  return 1 + 50 * livingOpponents(s, me).reduce((n, id) => n + Math.max(1, Math.ceil(s.players[id].life / 50)), 0);
}

/** Aetherflux Reservoir : payer 50 PV pour 50 blessures dès qu'on peut tuer un adversaire. */
function aetherfluxStep(db: CardDb, s: GameState, me: number): Action[] | null {
  if (s.stack.length || s.priority !== me) return null;
  const flux = mine(s, me, AETHERFLUX);
  if (!flux || s.players[me].life <= 50) return null;
  const idx = abilityIndex(db, s, flux, /50 PV/);
  if (idx < 0) return null;
  // L'adversaire qui meurt d'un coup d'abord (le plus de PV parmi eux), sinon celui qui a le moins de PV.
  const opps = livingOpponents(s, me).filter((id) => s.players[id].life > 0);
  const killable = opps.filter((id) => s.players[id].life <= 50).sort((a, b) => s.players[b].life - s.players[a].life);
  const order = killable.length ? killable : [...opps].sort((a, b) => s.players[a].life - s.players[b].life);
  // Sans mort à la clé, seulement si on a de quoi tirer encore après (boucle d'Emry en cours ou PV en trop).
  if (!killable.length && s.players[me].life < aetherfluxLifeNeeded(s, me)) return null;
  for (const target of order) {
    const a: Action = { type: "activate", player: me, iid: flux.iid, ability: idx, targets: [{ kind: "player", player: target }] };
    if (tryActions(db, s, [a])) return [a];
  }
  return null;
}

/**
 * Emry + Paradox Engine + Lotus Petal : Emry permet de relancer le Petal depuis le cimetière, le lancer dégage Emry
 * (et tous les artefacts) grâce à Paradox Engine, on sacrifie le Petal pour un mana et on recommence.
 * Chaque tour donne un Thopter (Sai), un mana, et des PV avec Aetherflux Reservoir (puis 50 blessures par adversaire).
 */
function emryStep(db: CardDb, s: GameState, me: number): Action[] | null {
  const emry = mine(s, me, EMRY);
  if (!emry || !mine(s, me, PARADOX)) return null;
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (!main || !quiet(s) || s.priority !== me || !livingOpponents(s, me).length) return null;
  const q = s.players[me];
  const flux = !!mine(s, me, AETHERFLUX);
  // Combien de tours de boucle faut-il encore ?
  let wanted: number;
  if (flux) {
    const need = aetherfluxLifeNeeded(s, me);
    let life = q.life;
    let cast = q.spellsCast;
    wanted = 0;
    while (life < need && wanted < MAX_LOOP_REPEAT) {
      cast++;
      life += cast;
      wanted++;
    }
  } else {
    const done = s.log.filter((l) => l.turn === s.turn && l.text === `${q.name} lance ${PETAL}.`).length + (repeatsThisTurn(s, me, EMRY) ? EMRY_LOOPS : 0);
    wanted = Math.max(0, EMRY_LOOPS - done);
  }
  if (wanted <= 0) return null;

  const petalField = battlefieldOf(s, me).find((i) => i.name === PETAL);
  const petalYard = q.graveyard.find((i) => s.cards[i]?.name === PETAL);
  // La boucle est reconnue : on la répète.
  const offer = s.loopOffer;
  if (offer?.player === me && offer.label.includes(EMRY) && petalYard && repeatsThisTurn(s, me, EMRY) < 3) {
    return [{ type: "repeatLoop", player: me, times: Math.min(MAX_LOOP_REPEAT, wanted) }];
  }
  if (petalField) {
    // Le Petal vient de se résoudre : on le sacrifie (un mana), il retourne au cimetière.
    if (!petalYard && !emry.tapped) {
      const tap: Action = { type: "tapForMana", player: me, iid: petalField.iid, color: "U" };
      if (tryActions(db, s, [tap])) return [tap];
    }
    return null;
  }
  if (!petalYard) return null;
  const pl = s.cards[petalYard].playable;
  if (pl?.player === me && (pl.until === undefined || pl.until >= s.turn)) {
    const cast: Action = { type: "cast", player: me, iid: petalYard };
    if (tryActions(db, s, [cast])) return [cast];
  }
  if (emry.tapped) return null;
  const idx = abilityIndex(db, s, emry, /cimetière/);
  if (idx < 0) return null;
  const a: Action = { type: "activate", player: me, iid: emry.iid, ability: idx, targets: [{ kind: "card", iid: petalYard }] };
  return tryActions(db, s, [a]) ? [a] : null;
}

/** Cartes exilées par Urza, jouables gratuitement ce tour-ci. */
function urzaFreeCards(s: GameState, me: number): string[] {
  return s.players[me].exile.filter((i) => {
    const pl = s.cards[i]?.playable;
    return pl?.player === me && pl.free && (pl.until === undefined || pl.until >= s.turn);
  });
}

/** Artefacts qu'Urza ne doit pas engager pour son mana (pièces d'autres combos). */
const KEEP_UNTAPPED = new Set([MONOLITH, GRINDSTONE, "Retrofitter Foundry", EMRY]);

/**
 * Urza, Lord High Artificer : {5} pour jouer gratuitement la carte du dessus.
 * Avec Paradox Engine, chaque carte jouée dégage les artefacts, qu'Urza engage pour {U} chacun :
 * avec cinq artefacts ou plus, on enchaîne toute la bibliothèque. Avec du mana infini (Monolith + Rings), pareil.
 */
function urzaStep(db: CardDb, s: GameState, me: number): Action[] | null {
  const urza = mine(s, me, URZA);
  if (!urza) return null;
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (!main || !quiet(s) || s.priority !== me || !livingOpponents(s, me).length) return null;
  const q = s.players[me];
  const paradox = !!mine(s, me, PARADOX);
  const pool = poolTotal(s, me);
  // Pas de moteur : on laisse l'IA ordinaire décider (une activation de temps en temps).
  if (!paradox && pool < 5) return null;
  const plays = s.log.filter((l) => l.turn === s.turn && l.text.startsWith(`${q.name} exile `) && l.text.endsWith("jouable gratuitement ce tour-ci.")).length;
  // D'abord la carte exilée (lancée, elle redégage tout avec Paradox Engine).
  for (const iid of urzaFreeCards(s, me)) {
    for (const a of [{ type: "cast", player: me, iid } as Action, { type: "playLand", player: me, iid } as Action]) {
      if (tryActions(db, s, [a])) return [a];
    }
  }
  // On garde quelques cartes : une bibliothèque vide ferait perdre à la prochaine pioche.
  if (plays >= MAX_URZA_PLAYS || q.library.length <= URZA_LIBRARY_RESERVE) return null;
  const mana = abilityIndex(db, s, urza, /ajouter \{U\}/, true);
  const dig = abilityIndex(db, s, urza, /jouer gratuitement/);
  if (dig < 0) return null;
  const activate: Action = { type: "activate", player: me, iid: urza.iid, ability: dig };
  if (pool >= 5) return tryActions(db, s, [activate]) ? [activate] : null;
  if (mana < 0) return null;
  const artifacts = battlefieldOf(s, me).filter((i) => !i.tapped && !KEEP_UNTAPPED.has(i.name) && isArtifactInst(db, s, i));
  if (pool + artifacts.length < 5) return null;
  const taps: Action[] = artifacts.slice(0, 5 - pool).map((i) => ({ type: "activate", player: me, iid: urza.iid, ability: mana, costChoices: [i.iid] }));
  const acts = [...taps, activate];
  return tryActions(db, s, acts) ? acts : null;
}

/** Boucle du Monolith : c'est ce module qui décide combien de fois la répéter (ai.ts ne l'essaie pas lui-même). */
export function saiHandlesLoop(s: GameState): boolean {
  return !!s.loopOffer && (s.loopOffer.label.includes(MONOLITH) || s.loopOffer.label.includes(EMRY));
}

/** Coup imposé par un combo du deck Sai quand `me` a la priorité (null : décision ordinaire). */
export function saiComboPriority(db: CardDb, s: GameState, me: number): Action[] | null {
  if (s.pending || s.winner !== null) return null;
  return aetherfluxStep(db, s, me) ?? grindstoneStep(db, s, me) ?? grindstoneTutorStep(db, s, me) ?? arcumStep(db, s, me) ?? arcumUntapStep(db, s, me) ?? fluteStep(db, s, me) ?? emryStep(db, s, me) ?? urzaStep(db, s, me) ?? monolithStep(db, s, me);
}

/** Réponses imposées pendant un combo : copier (ou non) avec Rings of Brighthearth, cible de la copie de Grindstone. */
export function saiComboPending(db: CardDb, s: GameState, p: Pending): Action[] | null {
  const me = p.player;
  if (p.kind === "yesNo" && p.key === "ringsCopy") {
    const item = s.stack.find((x) => x.id === (p.data?.item as string | undefined));
    const source = item?.source ? s.cards[item.source]?.name : undefined;
    if (source === MONOLITH && mine(s, me, MONOLITH)) return [{ type: "choose", player: me, yes: true }];
    if (source === BALLISTA && mine(s, me, MONOLITH)) return [{ type: "choose", player: me, yes: false }];
    // Boucles d'Emry et d'Urza : pas de copie (elle coûterait {2} à chaque tour de boucle).
    if (source === EMRY && (mine(s, me, PARADOX) || mine(s, me, MONOLITH))) return [{ type: "choose", player: me, yes: false }];
    if (source === URZA && (mine(s, me, PARADOX) || poolTotal(s, me) >= 5)) return [{ type: "choose", player: me, yes: false }];
    // Chaîne d'Arcum : on garde le mana pour lancer la boucle du Monolith (la copie coûte {2}).
    if ((source === ARCUM || source === FLUTE) && (mine(s, me, PARADOX) || mine(s, me, MONOLITH))) return [{ type: "choose", player: me, yes: poolTotal(s, me) >= 6 }];
    if (source === GRINDSTONE && painterActive(s, me)) {
      const first = item?.targets[0];
      const others = opponentsInTurnOrder(s, me).filter((id) => s.players[id].library.length > 0 && !(first?.kind === "player" && first.player === id));
      return [{ type: "choose", player: me, yes: others.length > 0 }];
    }
    return null;
  }
  // Arcum Dagsson : la pièce voulue.
  if (p.kind === "search" && p.max >= 1 && p.prompt.startsWith("Arcum")) {
    const want = arcumWant(db, s, me);
    const pick = want ? p.options.find((i) => s.cards[i]?.name === want) : undefined;
    if (pick) return [{ type: "choose", player: me, iids: [pick] }];
  }
  // Citanul Flute : Walking Ballista si Monolith + Rings tournent, sinon une créature-artefact à 0.
  if (p.kind === "search" && p.max >= 1 && p.prompt.startsWith("Choisis une créature de valeur de mana") && mine(s, me, FLUTE)) {
    const name = (i: string) => s.cards[i]?.name;
    const pick = mine(s, me, MONOLITH) && mine(s, me, RINGS)
      ? p.options.find((i) => name(i) === BALLISTA)
      : mine(s, me, PARADOX) && mine(s, me, ARCUM)
        ? p.options.find((i) => ZERO_DROPS.includes(name(i)))
        : undefined;
    if (pick) return [{ type: "choose", player: me, iids: [pick] }];
  }
  // Recherche avec Painter's Servant en jeu : Grindstone d'abord.
  if (p.kind === "search" && p.max >= 1 && painterActive(s, me) && !mine(s, me, GRINDSTONE)) {
    const grind = p.options.find((i) => s.cards[i]?.name === GRINDSTONE);
    if (grind) return [{ type: "choose", player: me, iids: [grind] }];
  }
  if (p.kind === "chooseMode" && p.key === "newTarget") {
    const ids = p.data.ids as string[];
    const item = s.stack.find((x) => x.id === ids[(p.data.pos as number) ?? 0]);
    if (!item?.source || s.cards[item.source]?.name !== GRINDSTONE) return null;
    const options = p.data.options as { kind: string; player?: number }[];
    const keep = p.data.keep as number;
    const milled = new Set(s.stack.filter((x) => x.source === item.source && x.id !== item.id).flatMap((x) => x.targets.map((t) => (t.kind === "player" ? t.player : -1))));
    const want = opponentsInTurnOrder(s, me).find((id) => s.players[id].library.length > 0 && !milled.has(id));
    const k = options.findIndex((t) => t.kind === "player" && t.player === want);
    return [{ type: "choose", player: me, mode: k >= 0 ? keep + k : 0 }];
  }
  return null;
}
