// IA : progression vers la victoire et pièces de combos connues.
import type { CardDb } from "../../shared/cards.ts";
import { STARTING_LIFE } from "../../shared/deckValidation.ts";
import { battlefieldOf, cardData } from "../characteristics.ts";
import { SAI_COMBOS } from "../aiSai.ts";
import { SLIVER_COMBOS } from "../aiSliver.ts";
import { VOREL_COMBOS } from "../aiVorel.ts";
import type { GameState } from "../types.ts";
import { safe } from "./evaluate.ts";

/** Le joueur contrôle un permanent de ce nom (qui a ses capacités). */
export function controlsName(db: CardDb, s: GameState, id: number, name: string): boolean {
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
export const COMBO_PIECES = new Map<string, number[]>();
COMBOS.forEach((combo, k) => {
  for (const piece of combo) for (const name of piece) COMBO_PIECES.set(name, [...(COMBO_PIECES.get(name) ?? []), k]);
});

/** Cartes d'un joueur qu'il peut utiliser pour un combo : en jeu, en main, en zone de commandement, sur le dessus de sa bibliothèque. */
export function comboNames(s: GameState, id: number): Set<string> {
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
export function possibleCombos(s: GameState, id: number): Set<number> {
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
export function comboMissing(names: Set<string>, possible?: Set<number>): Map<number, number> {
  const out = new Map<number, number>();
  for (const name of names) for (const k of COMBO_PIECES.get(name) ?? []) {
    if (out.has(k) || (possible && !possible.has(k))) continue;
    out.set(k, COMBOS[k].filter((piece) => !piece.some((n) => names.has(n))).length);
  }
  return out;
}

/** Valeur des combos assemblés (ou presque) : garder ses pièces, aller chercher celle qui manque. */
export function comboValue(s: GameState, id: number): number {
  let best = 0;
  for (const missing of comboMissing(comboNames(s, id), possibleCombos(s, id)).values()) best = Math.max(best, missing === 0 ? 6 : missing === 1 ? 1.5 : 0);
  return best;
}

/** La carte fait partie d'un combo dont le joueur a une autre pièce. */
export function hasComboPartner(s: GameState, id: number, iid: string): boolean {
  const name = s.cards[iid]?.name ?? "";
  const ks = COMBO_PIECES.get(name);
  if (!ks) return false;
  const names = comboNames(s, id);
  names.delete(name);
  const possible = possibleCombos(s, id);
  return ks.some((k) => possible.has(k) && COMBOS[k].some((piece) => !piece.includes(name) && piece.some((n) => names.has(n))));
}

/** Une carte qui complète (ou fait avancer) un combo dont le joueur a déjà des pièces. */
export function comboPieceScore(s: GameState, id: number, name: string): number {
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
