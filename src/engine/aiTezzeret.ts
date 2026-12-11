// IA : Tezzeret the Seeker se joue surtout comme un tuteur.
// Son −X va chercher l'artefact clé (pièce de combo) ou le plus utile dans la situation ; le +1 (dégager deux artefacts)
// n'est qu'un pis-aller, quand rien d'intéressant n'est à portée. Et, sauf pièce de combo à aller chercher tout de suite,
// il s'active après le reste du tour (sorts, autres capacités) : avant, l'IA faisait +1 dès le début de la phase principale 1,
// car le marqueur de loyauté gagné « gratuitement » valait plus, pour la note de la position, qu'un petit artefact.
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isArtifact } from "./characteristics.ts";
import { abilityList } from "./game.ts";
import { costOf } from "./cardScripts.ts";
import type { Action, CardInstance, GameState, Pending } from "./types.ts";
import { arcumWant } from "./aiSai.ts";

export const TEZZERET = "Tezzeret the Seeker";

/**
 * Planeswalker tuteur, reconnu à son texte : « −X: Search your library for a(n) <type> card with mana value X or less,
 * put it onto the battlefield » (Tezzeret the Seeker). Renvoie le type cherché, ou null.
 */
const tutorCache = new Map<string, string | null>();
export function tutorType(db: CardDb, inst: CardInstance): string | null {
  let hit = tutorCache.get(inst.name);
  if (hit === undefined) {
    const text = safe(() => cardData(db, inst).oracleText, "");
    const m = /^[−-]X: Search your library for an? (\w+) card with mana value X or less, put it onto the battlefield/im.exec(text);
    hit = m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : null;
    tutorCache.set(inst.name, hit);
  }
  return hit;
}

/** Index de ses capacités : le +N (le premier coût de loyauté positif) et le −X. */
function tutorAbilities(db: CardDb, s: GameState, inst: CardInstance): { plus: number; minus: number } {
  const list = safe(() => abilityList(db, s, inst), []);
  return {
    plus: list.findIndex(({ ab }) => (safe(() => costOf(db, s, ab, inst)?.loyalty, undefined) ?? 0) > 0),
    minus: list.findIndex(({ ab }) => /^[−-]X/.test(ab.label)),
  };
}

/** Fonctions de ai.ts (passées en paramètre pour éviter une importation circulaire). */
export interface TezzeretHelpers {
  evaluate: (db: CardDb, s: GameState, me: number) => number;
  comboPieceScore: (s: GameState, id: number, name: string) => number;
  permanentValue: (db: CardDb, s: GameState, inst: CardInstance) => number;
  /** Blessures attendues des adversaires au prochain tour (Ensnaring Bridge, bloqueurs… les réduisent). */
  danger: (db: CardDb, s: GameState, me: number) => number;
}

/** Un marqueur de loyauté ne vaut, pour ce choix, que ceci (la note de la position le compte 1,2) : c'est du potentiel de tuteur. */
const LOYALTY_WORTH = 0.5;
/** Gain minimal d'un artefact pour qu'il vaille la peine d'aller le chercher (sinon +1 pour viser plus gros plus tard). */
const MIN_TUTOR_GAIN = 1;
/** Une pièce qui complète un combo : on va la chercher tout de suite. */
const COMBO_NOW = 10;

const safe = <T>(f: () => T, d: T): T => {
  try {
    return f();
  } catch {
    return d;
  }
};

/** Position après la mise en jeu de `iid` depuis la bibliothèque (et la loyauté de Tezzeret ramenée à `loyalty`). */
function withArtifact(s: GameState, me: number, iid: string, tez?: CardInstance, loyalty?: number): GameState {
  const cards = { ...s.cards, [iid]: { ...s.cards[iid], zone: "battlefield" as const, controller: me, tapped: false, sick: true, counters: {} } };
  let battlefield = [...s.battlefield, iid];
  let graveyard = s.players[me].graveyard;
  if (tez && loyalty !== undefined) {
    if (loyalty <= 0) {
      cards[tez.iid] = { ...tez, zone: "graveyard" as const, counters: {} };
      battlefield = battlefield.filter((i) => i !== tez.iid);
      graveyard = [...graveyard, tez.iid];
    } else cards[tez.iid] = { ...tez, counters: { ...tez.counters, loyalty } };
  }
  const players = s.players.map((p) => (p.id === me ? { ...p, library: p.library.filter((i) => i !== iid), graveyard } : p));
  return { ...s, cards, battlefield, players };
}

/** Note de la position, blessures attendues comprises (comme pour juger une attaque). */
function judge(db: CardDb, s: GameState, me: number, h: TezzeretHelpers): number {
  const v = h.evaluate(db, s, me);
  const danger = safe(() => h.danger(db, s, me), 0);
  const life = s.players[me].life;
  return v - (danger >= life ? 40 + (danger - life) : 0.35 * danger);
}

/**
 * Ce que rapporte l'artefact `iid` mis en jeu : la note de la position (blessures évitées comprises : Ensnaring Bridge
 * face à une grosse attaque), plus la pièce de combo qu'il apporte, plus le choix scripté du deck Sai (Grindstone avec
 * Painter's Servant, Bridge en urgence…).
 */
function artifactGain(db: CardDb, s: GameState, me: number, iid: string, h: TezzeretHelpers, base = judge(db, s, me, h)): number {
  const name = s.cards[iid]?.name ?? "";
  const wanted = safe(() => arcumWant(db, s, me), null) === name ? 2 : 0;
  return safe(() => judge(db, withArtifact(s, me, iid), me, h) - base, 0) + h.comboPieceScore(s, me, name) + wanted;
}

export interface TutorPlan {
  x: number;
  iid: string;
  /** Pièce de combo : on y va sans attendre. */
  combo: boolean;
  score: number;
}

/**
 * Meilleur −X : pour chaque artefact de la bibliothèque à portée (valeur de mana ≤ loyauté), ce qu'il rapporte,
 * moins la loyauté retirée (peu comptée : c'est à ça qu'elle sert) ; Tezzeret qui meurt coûte sa valeur.
 */
export function tezzeretTutor(db: CardDb, s: GameState, me: number, tez: CardInstance, h: TezzeretHelpers): TutorPlan | null {
  const loyalty = tez.counters.loyalty ?? 0;
  const type = tutorType(db, tez) ?? "Artifact";
  const base = judge(db, s, me, h);
  const seen = new Set<string>();
  const options: { iid: string; cmc: number; pre: number }[] = [];
  for (const iid of s.players[me].library) {
    const inst = s.cards[iid];
    const card = inst && safe(() => cardData(db, inst), undefined);
    if (!card || !card.typeLine.includes(type) || card.cmc > loyalty || seen.has(inst.name)) continue;
    seen.add(inst.name);
    options.push({ iid, cmc: card.cmc, pre: h.comboPieceScore(s, me, inst.name) + 0.5 * card.cmc });
  }
  // Les plus prometteurs d'abord (pièces de combo, gros artefacts), sans en évaluer des dizaines.
  options.sort((a, b) => b.pre - a.pre);
  let best: TutorPlan | null = null;
  for (const o of options.slice(0, 14)) {
    const combo = h.comboPieceScore(s, me, s.cards[o.iid].name);
    const gain = artifactGain(db, s, me, o.iid, h, base);
    // Tezzeret survit ou non : on compte sa perte (sa valeur sur le champ de bataille) s'il tombe à 0.
    const dies = o.cmc >= loyalty;
    const loss = dies ? safe(() => h.permanentValue(db, s, tez), 3) : LOYALTY_WORTH * o.cmc;
    const score = gain - loss;
    if (gain < MIN_TUTOR_GAIN && combo < COMBO_NOW) continue;
    if (!best || score > best.score) best = { x: o.cmc, iid: o.iid, combo: combo >= COMBO_NOW, score };
  }
  return best;
}

/** Ce que rapporte le +1 : un marqueur (peu compté) et deux artefacts engagés dégagés (du mana de plus ce tour-ci). */
function plusOneScore(db: CardDb, s: GameState, me: number): number {
  const tapped = battlefieldOf(s, me).filter((i) => i.tapped && safe(() => isArtifact(cardData(db, i)), false));
  return LOYALTY_WORTH + 0.4 * Math.min(2, tapped.length);
}

export interface TezzeretDecision {
  /** À jouer tout de suite (pièce de combo à aller chercher). */
  now?: Action[];
  /** Les candidats de Tezzeret (+1, −X) à retirer du choix normal : on les garde pour la fin. */
  held: (a: Action[]) => boolean;
  /** À jouer quand il n'y a plus rien d'autre à faire. */
  later?: Action[];
}

/**
 * Plan pour Tezzeret en phase principale, à partir des coups candidats (suites d'actions) :
 * capacité 0 = +1, capacité 1 = −X (le −5 reste jugé par la simulation, comme avant).
 */
export function tezzeretPlan(
  db: CardDb,
  s: GameState,
  me: number,
  candidates: Action[][],
  h: TezzeretHelpers,
): TezzeretDecision | null {
  const find = (iid: string, ability: number) =>
    candidates.find((acts) => {
      const last = acts[acts.length - 1];
      return last?.type === "activate" && last.iid === iid && last.ability === ability;
    }) ?? null;
  const tezzes = battlefieldOf(s, me)
    .filter((i) => !i.suppressed && tutorType(db, i))
    .map((i) => ({ inst: i, ...tutorAbilities(db, s, i) }))
    .filter((t) => (t.plus >= 0 && find(t.inst.iid, t.plus)) || (t.minus >= 0 && find(t.inst.iid, t.minus)));
  if (!tezzes.length) return null;
  const held = (acts: Action[]) => {
    const last = acts[acts.length - 1];
    return last?.type === "activate" && tezzes.some((t) => t.inst.iid === last.iid && (last.ability === t.plus || last.ability === t.minus));
  };
  const { inst: tez, plus: plusIdx, minus: minusIdx } = tezzes[0];
  const minus = minusIdx >= 0 ? find(tez.iid, minusIdx) : null;
  const tutor = minus ? tezzeretTutor(db, s, me, tez, h) : null;
  if (tutor?.combo) return { now: minus!, held };
  const plus = plusIdx >= 0 ? find(tez.iid, plusIdx) : null;
  let later: Action[] | undefined;
  if (tutor && (!plus || tutor.score > plusOneScore(db, s, me))) later = minus!;
  else if (plus) later = plus;
  return { held, later };
}

/** Choix de X du −X : celui du meilleur artefact à aller chercher (0 si rien ne vaut le coup). */
export function tezzeretX(db: CardDb, s: GameState, p: Extract<Pending, { kind: "chooseMode" }>, h: TezzeretHelpers): Action[] {
  const me = p.player;
  const tez = s.cards[p.data.iid as string];
  const plan = tez ? safe(() => tezzeretTutor(db, s, me, tez, h), null) : null;
  const x = Math.min(plan?.x ?? 0, p.modes.length - 1);
  return [{ type: "choose", player: me, mode: x }];
}

/**
 * Recherche d'un artefact à mettre sur le champ de bataille (Tezzeret −X, Whir of Invention…) :
 * celui qui rapporte le plus (pièce de combo d'abord, puis l'artefact utile dans la situation).
 */
export function artifactSearch(db: CardDb, s: GameState, p: Pending, h: TezzeretHelpers): Action[] | null {
  if (p.kind !== "search" || p.to !== "battlefield" || p.max < 1 || !/^Choisis un artefact de valeur de mana/.test(p.prompt)) return null;
  if (!p.options.length) return null;
  const me = p.player;
  const base = judge(db, s, me, h);
  const seen = new Map<string, number>();
  let best: string | null = null;
  let bestGain = -Infinity;
  for (const iid of p.options) {
    const name = s.cards[iid]?.name ?? "";
    if (seen.has(name)) continue;
    const g = artifactGain(db, s, me, iid, h, base);
    seen.set(name, g);
    if (g > bestGain) {
      bestGain = g;
      best = iid;
    }
  }
  return best ? [{ type: "choose", player: me, iids: [best] }] : null;
}
