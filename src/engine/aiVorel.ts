// IA : le deck Vorel of the Hull Clade (marqueurs), et tout deck qui joue ses cartes.
//
// La note de position (ai.ts) ne voyait que les marqueurs +1/+1 (par la force des créatures) et la loyauté :
// un marqueur de charge sur Darksteel Reactor ou Titan Forge, un marqueur de temps sur The Millennium Calendar
// ne valaient rien. L'IA n'avait donc aucune raison de doubler, de proliférer ou d'utiliser Power Conduit.
// Ce module donne une valeur à ces marqueurs (counterValue), choisit où les mettre et d'où les retirer
// (proliférer, doubler, Energy Chamber, Zimone, Power Conduit), et décrit le combo du deck :
// Vorel + Darksteel Reactor (chaque activation de Vorel double les marqueurs de charge : vingt = victoire).
import { isActive } from "./teams.ts";
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isCreature } from "./characteristics.ts";
import { abilityList, applyAction } from "./game.ts";
import type { Action, CardInstance, GameState, Pending } from "./types.ts";

export const VOREL = "Vorel of the Hull Clade";
export const REACTOR = "Darksteel Reactor";
const TOAD = "Twenty-Toed Toad";
const CALENDAR = "The Millennium Calendar";

/** Combos du deck Vorel (même format que COMBOS dans ai.ts) : l'IA garde Darksteel Reactor et va le chercher (Tezzeret the Seeker). */
export const VOREL_COMBOS: string[][][] = [[[VOREL], [REACTOR]]];

/** Cartes qui doublent des marqueurs (activation répétable ou effet permanent). */
const DOUBLERS = new Set([VOREL, "Zimone, Paradox Sculptor", "Aetheric Amplifier", "Doubling Season", "Vorinclex, Monstrous Raider"]);

const safe = <T>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

const live = (inst: CardInstance) => inst.zone === "battlefield" && !inst.suppressed;

/** Le joueur contrôle de quoi doubler des marqueurs : les doublements à venir rapprochent des vingt marqueurs. */
function hasDoubler(s: GameState, id: number): boolean {
  return battlefieldOf(s, id).some((i) => live(i) && DOUBLERS.has(i.name));
}

/**
 * Valeur des marqueurs d'un permanent qui ne se voient pas dans sa force (charge, temps, stockage…).
 * Les marqueurs +1/+1 des créatures comptent déjà par leur force, la loyauté par la valeur du planeswalker.
 */
/** Par marqueur dont parle le texte de la carte (hors +1/+1, -1/-1 et loyauté, comptés ailleurs). */
const COUNTER_VALUE = 0.4;
const usedCache = new Map<string, string[]>();
/** Types de marqueurs nommés dans le texte de la carte (« charge counter », « ingenuity counters »…). */
function usedCounters(db: CardDb, inst: CardInstance): string[] {
  let hit = usedCache.get(inst.name);
  if (!hit) {
    const text = safe(() => cardData(db, inst).oracleText, "").replace(/\([^)]*\)/g, "");
    const kinds = new Set<string>();
    for (const m of text.matchAll(/\b([a-z]+) counters?\b/g)) if (!["loyalty", "a", "the", "those", "that", "of", "more", "each", "all", "any", "these"].includes(m[1])) kinds.add(m[1]);
    hit = [...kinds];
    usedCache.set(inst.name, hit);
  }
  return hit;
}

/**
 * « Put a(n) <type> card with mana value X or less from your hand onto the battlefield, where X is the number of <kind> counters »
 * (Jhoira, Ageless Innovator) : les marqueurs sont le chemin vers la plus grosse carte de ce type en main.
 */
const payoffCache = new Map<string, { type: string; kind: string } | null>();
function handPayoff(db: CardDb, s: GameState, inst: CardInstance): number {
  let p = payoffCache.get(inst.name);
  if (p === undefined) {
    const text = safe(() => cardData(db, inst).oracleText, "");
    const m = /put an? (\w+) card with mana value X or less from your hand onto the battlefield, where X is the number of (\w+) counters/i.exec(text);
    p = m ? { type: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), kind: m[2].toLowerCase() } : null;
    payoffCache.set(inst.name, p);
  }
  const n = p ? inst.counters[p.kind] ?? 0 : 0;
  if (!p || n <= 0) return 0;
  const target = Math.max(0, ...s.players[inst.controller].hand.map((i) => safe(() => (cardData(db, s.cards[i]).typeLine.includes(p!.type) ? cardData(db, s.cards[i]).cmc : 0), 0)));
  return 0.8 * Math.min(n, target);
}

export function counterValue(db: CardDb, s: GameState, inst: CardInstance): number {
  if (inst.zone !== "battlefield") return 0;
  const c = inst.counters;
  const charge = Math.max(0, c.charge ?? 0);
  let v = 0;
  switch (inst.name) {
    case REACTOR: {
      // Vingt marqueurs = victoire. Avec un doubleur, le combo est en place (un marqueur par entretien, puis on double),
      // et chaque doublement en moins à faire vaut beaucoup.
      const doubler = hasDoubler(s, inst.controller);
      if (doubler) v += 6;
      if (charge <= 0) break;
      v += 0.5 * Math.min(charge, 20);
      if (doubler) {
        const doublings = Math.ceil(Math.log2(20 / Math.min(charge, 20)));
        v += 2.5 * Math.max(0, 5 - doublings);
      }
      break;
    }
    case CALENDAR: {
      const t = Math.max(0, c.time ?? 0);
      if (t > 0) v += 1.2 * Math.log2(1 + Math.min(t, 1000)) + (t >= 250 ? 8 : t >= 125 ? 4 : 0);
      break;
    }
    case "Titan Forge":
      // Trois marqueurs = un Golem 9/9.
      v += 1.4 * Math.min(charge, 9) + 0.3 * Math.max(0, charge - 9);
      break;
    case "Lux Cannon":
      // Trois marqueurs = détruire un permanent.
      v += 0.8 * Math.min(charge, 6) + 0.2 * Math.max(0, charge - 6);
      break;
    case "Everflowing Chalice":
    case "Astral Cornucopia":
      // Chaque marqueur est un mana de plus à chaque tour.
      v += 1.3 * Math.min(charge, 8) + 0.2 * Math.max(0, charge - 8);
      break;
    case "Insight Engine":
      // Pioche une carte par marqueur à chaque activation.
      v += 0.6 * Math.min(charge, 6);
      break;
    case "Uthros, Titanic Godcore":
      // Douze marqueurs : un {U} par artefact.
      v += 0.35 * Math.min(charge, 12) + (charge >= 12 ? 3 : 0);
      break;
    case "Surge Node":
      v += 0.3 * Math.min(charge, 12);
      break;
    case TOAD: {
      const total = Object.values(c).reduce((a, n) => a + Math.max(0, n), 0);
      // Elle gagne en attaquant avec vingt marqueurs (ou vingt cartes en main).
      if (total >= 20 || s.players[inst.controller].hand.length >= 20) v += 15;
      else v += 0.15 * total;
      break;
    }
    default:
      // Règle générale : un marqueur dont parle le texte de la carte (« Remove a charge counter », « for each ingenuity counter »…)
      // la rapproche de son effet. Les autres (posés par prolifération sur une carte qui n'en fait rien) ne valent rien.
      for (const kind of usedCounters(db, inst)) if ((c[kind] ?? 0) > 0) v += (kind === "storage" ? 0.25 : COUNTER_VALUE) * Math.min(c[kind], 10);
      v += handPayoff(db, s, inst);
  }
  // Illusionist's Bracers sur Vorel : chaque activation est copiée (deux doublements).
  if (inst.name === "Illusionist's Bracers" && inst.attachedTo && s.cards[inst.attachedTo]?.name === VOREL && s.cards[inst.attachedTo]?.controller === inst.controller) v += 2.5;
  return v;
}

// ───────────────────────── Choix des permanents qui reçoivent des marqueurs ─────────────────────────

type ValueFn = (db: CardDb, s: GameState, inst: CardInstance) => number;

/** Gain de valeur d'un permanent pour son contrôleur si ses marqueurs deviennent `next` (essai sur place, puis remis). */
function gainWith(db: CardDb, s: GameState, inst: CardInstance, next: Record<string, number>, value: ValueFn): number {
  const before = safe(() => value(db, s, inst), 0);
  const saved = inst.counters;
  inst.counters = next;
  try {
    let after = safe(() => value(db, s, inst), 0);
    // Une créature qui n'a plus d'endurance meurt.
    if (safe(() => isCreature(cardData(db, inst)), false) && (next["-1/-1"] ?? 0) > (saved["-1/-1"] ?? 0)) after -= 0.5;
    return after - before;
  } finally {
    inst.counters = saved;
  }
}

const plusOne = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).map(([k, n]) => [k, n > 0 ? n + 1 : n]));
const doubled = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).map(([k, n]) => [k, n > 0 ? 2 * n : n]));
const minusOne = (c: Record<string, number>, kind: string) => ({ ...c, [kind]: (c[kind] ?? 0) - 1 });

/** Bénéfice pour `me` (son gain, ou la perte d'un adversaire) de changer les marqueurs d'un permanent. */
function benefit(db: CardDb, s: GameState, me: number, iid: string, change: (c: Record<string, number>) => Record<string, number>, value: ValueFn): number {
  const inst = s.cards[iid];
  if (!inst || inst.zone !== "battlefield") return 0;
  const g = gainWith(db, s, inst, change(inst.counters), value);
  // Les marqueurs de Darksteel Reactor (ou du Calendrier) d'un adversaire le rapprochent de la victoire : à éviter absolument.
  return inst.controller === me ? g : -g;
}

/** Choix qui mettent un marqueur de chaque sorte (proliférer) ou doublent les marqueurs des permanents choisis. */
const PROLIFERATE_KEYS = new Set(["proliferate", "voRipples"]);
const DOUBLE_KEYS = new Set(["voDouble"]);
/** Choix qui mettent un marqueur +1/+1 (Zimone) ou un marqueur d'une sorte (Energy Chamber) sur des permanents choisis. */
const ADD_KEYS: Record<string, string> = { voZimoneCounter: "+1/+1" };

/** Les meilleurs permanents (bénéfice positif) parmi les options, au plus `max`, au moins `min`. */
function bestOf(options: string[], score: (iid: string) => number, min: number, max: number): string[] {
  const ranked = options.map((iid) => ({ iid, sc: score(iid) })).sort((a, b) => b.sc - a.sc);
  const good = ranked.filter((r) => r.sc > 0.01).slice(0, max);
  const out = good.length >= min ? good : ranked.slice(0, min);
  return out.map((r) => r.iid);
}

/** Choix des permanents pour les effets de marqueurs du deck (proliférer, doubler, Zimone, Energy Chamber, Ripples). */
export function counterChoice(db: CardDb, s: GameState, p: Pending, value: ValueFn): Action[] | null {
  const me = p.player;
  const pick = (iids: string[]): Action[] => [{ type: "choose", player: me, iids }];
  if (p.kind === "choosePermanents") {
    if (PROLIFERATE_KEYS.has(p.key)) return pick(bestOf(p.options, (i) => benefit(db, s, me, i, plusOne, value), p.min, p.max));
    if (DOUBLE_KEYS.has(p.key)) return pick(bestOf(p.options, (i) => benefit(db, s, me, i, doubled, value), p.min, p.max));
    const kind = ADD_KEYS[p.key];
    if (kind) return pick(bestOf(p.options, (i) => benefit(db, s, me, i, (c) => ({ ...c, [kind]: (c[kind] ?? 0) + 1 }), value) + creatureBonus(db, s, i), p.min, p.max));
    if (p.key === "voChamberTarget") {
      const k = p.data.mode === "creature" ? "+1/+1" : "charge";
      return pick(bestOf(p.options, (i) => benefit(db, s, me, i, (c) => ({ ...c, [k]: (c[k] ?? 0) + 1 }), value), p.min, p.max));
    }
    // Ripples of Potential : rien ne passe hors phase (ça protège, mais retire aussi nos permanents du jeu pour un tour).
    if (p.key === "voRipplesPhase") return pick([]);
    return null;
  }
  if (p.kind === "chooseMode") {
    if (p.key === "voChamberMode" && p.data.two) {
      // Le meilleur marqueur des deux modes.
      const best = (iids: string[], k: string) => Math.max(0, ...iids.map((i) => benefit(db, s, me, i, (c) => ({ ...c, [k]: (c[k] ?? 0) + 1 }), value)));
      const creature = best(p.data.creatures as string[], "+1/+1");
      const other = best(p.data.others as string[], "charge");
      return [{ type: "choose", player: me, mode: creature >= other ? 0 : 1 }];
    }
    if (p.key === "removeCounterKind") {
      // Power Conduit : retirer le marqueur qui coûte le moins (jamais la charge de Darksteel Reactor s'il y a mieux).
      const iid = p.data.iid as string;
      const kinds = p.data.kinds as string[];
      let best = 0;
      let bestLoss = Infinity;
      kinds.forEach((k, m) => {
        const loss = -benefit(db, s, me, iid, (c) => minusOne(c, k), value);
        if (loss < bestLoss) {
          best = m;
          bestLoss = loss;
        }
      });
      return [{ type: "choose", player: me, mode: best }];
    }
  }
  return null;
}

/** Zimone : les marqueurs +1/+1 vont d'abord sur Fathom Mage (pioche) et sur les créatures qui en profitent le plus. */
function creatureBonus(db: CardDb, s: GameState, iid: string): number {
  const inst = s.cards[iid];
  if (!inst || !safe(() => isCreature(cardData(db, inst)), false)) return 0;
  if (inst.name === "Fathom Mage") return 1.5;
  if (inst.name === TOAD || inst.name === "Walking Ballista") return 0.8;
  return 0;
}

/**
 * Power Conduit (coût : retirer un marqueur d'un de ses permanents) : les permanents dont retirer un marqueur
 * coûte le moins, du moins cher au plus cher (au plus `n`).
 */
export function counterSources(db: CardDb, s: GameState, me: number, value: ValueFn, n = 2): string[] {
  const cost = (inst: CardInstance) => {
    const kinds = Object.keys(inst.counters).filter((k) => inst.counters[k] > 0);
    return Math.min(...kinds.map((k) => -benefit(db, s, me, inst.iid, (c) => minusOne(c, k), value)));
  };
  return battlefieldOf(s, me)
    .filter((i) => Object.values(i.counters).some((v) => v > 0))
    .map((i) => ({ iid: i.iid, c: cost(i) }))
    .sort((a, b) => a.c - b.c)
    .slice(0, n)
    .map((x) => x.iid);
}

// ───────────────────────── Ordre des coups : ajouter avant de doubler ─────────────────────────

function tryActions(db: CardDb, s: GameState, actions: Action[]): GameState | null {
  try {
    let t = s;
    for (const a of actions) t = applyAction(db, t, a);
    return t;
  } catch {
    return null;
  }
}

const quietMain = (s: GameState, me: number) =>
  isActive(s, me) && (s.step === "main1" || s.step === "main2") && !s.stack.length && !s.pending && !s.queue.length && s.priority === me && s.winner === null;

/**
 * Darksteel Reactor et Vorel dégagé : les marqueurs de charge gratuits (Power Conduit, Coretapper) se mettent
 * AVANT que Vorel double (9 + 1 = 10, doublé = 20 : victoire ; doublé d'abord = 18 + 1 = 19).
 * La simulation le voit seulement si elle a le temps de regarder le coup d'après : on ne s'y fie pas.
 */
export function vorelPriority(db: CardDb, s: GameState, me: number, value: ValueFn): Action[] | null {
  if (!quietMain(s, me)) return null;
  const vorel = battlefieldOf(s, me).find((i) => live(i) && i.name === VOREL && !i.tapped);
  const reactor = battlefieldOf(s, me).find((i) => live(i) && i.name === REACTOR && (i.counters.charge ?? 0) > 0 && (i.counters.charge ?? 0) < 20);
  if (!vorel || !reactor) return null;
  const target = [{ kind: "card" as const, iid: reactor.iid }];
  for (const inst of battlefieldOf(s, me)) {
    if (!live(inst) || inst.tapped || (inst.name !== "Power Conduit" && inst.name !== "Coretapper")) continue;
    const list = safe(() => abilityList(db, s, inst), []);
    // Power Conduit : première capacité (marqueur de charge sur un artefact) ; Coretapper : {T}, pas le sacrifice.
    const index = list.findIndex(({ ab }) => !!ab.cost?.tap && /charge/.test(ab.label));
    if (index < 0) continue;
    const sources = inst.name === "Power Conduit" ? counterSources(db, s, me, value, 5).filter((i) => i !== reactor.iid).slice(0, 1) : [];
    if (inst.name === "Power Conduit" && !sources.length) continue;
    const actions: Action[] = [{ type: "activate", player: me, iid: inst.iid, ability: index, x: 0, targets: target, costChoices: sources }];
    if (tryActions(db, s, actions)) return actions;
  }
  return null;
}

// ───────────────────────── Terrains de stockage (Rushwood Grove, Saprazzan Cove) ─────────────────────────

/** Capacités d'un terrain de stockage : celle qui pose un marqueur, celle qui donne du mana (index dans abilityList). */
function storageAbilities(db: CardDb, s: GameState, inst: CardInstance): { put: number; mana: number } | null {
  const list = safe(() => abilityList(db, s, inst), []);
  const put = list.findIndex(({ ab }) => !ab.isMana && /marqueur de stockage$/.test(ab.label));
  const mana = list.findIndex(({ ab }) => !!ab.isMana && /marqueurs de stockage/.test(ab.label));
  return put >= 0 && mana >= 0 ? { put, mana } : null;
}

/**
 * Terrains de stockage restés dégagés à l'étape de fin du joueur qui précède l'IA : on les engage pour un marqueur
 * (ils se dégagent au début de son tour, rien n'est perdu). Avant, l'IA n'en posait jamais.
 */
export function storageTaps(db: CardDb, s: GameState, me: number): Action[] {
  if (s.step !== "end" || s.stack.length || s.pending || s.queue.length || s.priority !== me || s.winner !== null) return [];
  const out: Action[] = [];
  for (const inst of battlefieldOf(s, me)) {
    if (!live(inst) || inst.tapped) continue;
    const ab = storageAbilities(db, s, inst);
    if (!ab) continue;
    const act: Action = { type: "activate", player: me, iid: inst.iid, ability: ab.put, x: 0, targets: [] };
    if (tryActions(db, s, [act])) return [act];
  }
  return out;
}

/**
 * Mana des terrains de stockage, pour payer un sort : retirer 1, 2… marqueurs (le moins possible d'abord).
 * Le paiement automatique ne les connaît pas (le nombre de marqueurs se choisit) : comme pour Urza, on prépare
 * des états avec du mana en plus dans la réserve. `start` est l'état de départ et `pre` ce qui y mène.
 */
export function storageBoosts(db: CardDb, start: GameState, pre: Action[], me: number): { pre: Action[]; state: GameState }[] {
  const out: { pre: Action[]; state: GameState }[] = [];
  let t = start;
  let done = pre;
  for (const inst of battlefieldOf(start, me)) {
    const n = inst.counters.storage ?? 0;
    if (!live(inst) || inst.tapped || n <= 0) continue;
    const ab = storageAbilities(db, start, inst);
    if (!ab) continue;
    let last: { pre: Action[]; state: GameState } | null = null;
    for (let k = 1; k <= n; k++) {
      const steps: Action[] = [
        { type: "activate", player: me, iid: inst.iid, ability: ab.mana, x: 0, targets: [] },
        { type: "choose", player: me, mode: k },
      ];
      const next = tryActions(db, t, steps);
      if (!next) break;
      last = { pre: [...done, ...steps], state: next };
      out.push(last);
    }
    if (last) {
      t = last.state;
      done = last.pre;
    }
  }
  return out;
}
