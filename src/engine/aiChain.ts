// Ordre des sorts autour d'un commandant « moteur » qui se déclenche à chaque sort d'un type :
//  - Animar, Soul of Elements : chaque créature lancée lui donne un marqueur, et chaque marqueur rend les
//    créatures suivantes moins chères ;
//  - Sai, Master Thopterist : chaque artefact lancé crée un Thopter.
//
// La simulation générale ne voit pas assez loin pour ordonner une longue suite de sorts. Ici, un calcul
// simple (sans simulation) compte combien de sorts déclencheurs on peut encore lancer ce tour avec le mana
// qui reste, en lançant les moins chers d'abord. L'IA préfère les coups qui gardent cette suite la plus longue
// (Animar d'abord, puis les elfes à {G} avant Sakura-Tribe Elder…), et garde les petits sorts déclencheurs
// tant que le commandant n'est pas en jeu mais arrive bientôt (Ornithopter, Memnite attendent Sai).

import type { Card, CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isLand } from "./characteristics.ts";
import { commanderTax, manaOptions } from "./game.ts";
import { parseCost } from "./mana.ts";
import type { CardInstance, GameState } from "./types.ts";

const ANIMAR = "Animar, Soul of Elements";
const SAI = "Sai, Master Thopterist";
/** Valeur d'un sort déclencheur de plus lançable ce tour (un marqueur, un Thopter, plus le sort lui-même). */
export const CHAIN_VALUE = 0.8;
const MANA_ABILITY = /\{T\}[^.:]*: Add /;

const safe = <T>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

interface Engine {
  name: string;
  /** Le sort déclenche le commandant. */
  triggers: (c: Card) => boolean;
  /** Le commandant réduit le coût générique de ces sorts de ses marqueurs (Animar). */
  reduces: boolean;
}

const ENGINES: Engine[] = [
  { name: ANIMAR, triggers: (c) => isCreature(c), reduces: true },
  { name: SAI, triggers: (c) => isArtifact(c) && !isLand(c), reduces: false },
];

/** Coût d'un sort : mana coloré + générique (moins les marqueurs d'Animar). Les sorts à X sont ignorés. */
function spellCost(c: Card, counters: number): number | null {
  const p = parseCost(c.manaCost ?? "");
  if (p.x) return null;
  const colored = Object.values(p.colored).reduce((a, b) => a + (b ?? 0), 0) + p.hybrid.length + p.phyrexian.length + p.snow;
  return colored + Math.max(0, p.generic - counters);
}

/** Sources de mana du joueur : celles qu'il peut engager maintenant, et toutes (au tour suivant). */
function manaSources(db: CardDb, s: GameState, me: number): { now: number; all: number } {
  let now = Object.values(s.players[me].manaPool).reduce((a, b) => a + b, 0);
  let all = 0;
  for (const inst of battlefieldOf(s, me)) {
    const card = safe(() => cardData(db, inst), undefined);
    if (!card || !safe(() => manaOptions(db, s, inst).length > 0, false)) continue;
    all++;
    if (!inst.tapped && !(inst.sick && isCreature(card))) now++;
  }
  return { now, all };
}

function engineOf(db: CardDb, s: GameState, me: number): { engine: Engine; inst: CardInstance } | null {
  for (const inst of battlefieldOf(s, me)) {
    if (inst.suppressed) continue;
    const engine = ENGINES.find((e) => e.name === inst.name);
    if (engine) return { engine, inst };
  }
  return null;
}

/**
 * Nombre de sorts déclencheurs de la main qu'on peut encore lancer ce tour (les moins chers d'abord,
 * chaque créature lancée réduisant le coût des suivantes avec Animar). 0 sans commandant moteur en jeu.
 */
export function chainCount(db: CardDb, s: GameState, me: number): number {
  const found = engineOf(db, s, me);
  if (!found) return 0;
  const { engine, inst } = found;
  const cards = s.players[me].hand.map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined)).filter((c): c is Card => !!c && !isLand(c) && engine.triggers(c));
  if (!cards.length) return 0;
  let mana = manaSources(db, s, me).now;
  let counters = engine.reduces ? (inst.counters["+1/+1"] ?? 0) : 0;
  let n = 0;
  const left = [...cards];
  for (;;) {
    let best = -1;
    let bestCost = Infinity;
    left.forEach((c, k) => {
      const cost = spellCost(c, counters);
      if (cost !== null && cost < bestCost) {
        bestCost = cost;
        best = k;
      }
    });
    if (best < 0 || bestCost > mana) break;
    mana -= bestCost;
    // Une source de mana lancée (elfe, rocher) : un rocher sert tout de suite, un elfe au tour suivant.
    if (MANA_ABILITY.test(left[best].oracleText) && !isCreature(left[best])) mana++;
    left.splice(best, 1);
    n++;
    if (engine.reduces) counters++;
  }
  return n;
}

/**
 * Garder un petit sort déclencheur tant que le commandant moteur n'est pas en jeu : il ne peut pas être lancé
 * ce tour, mais il le sera au suivant, avec assez de mana pour ce sort aussi (Ornithopter attend Sai, l'elfe attend Animar).
 * Les sources de mana ne sont pas gardées : elles font venir le commandant plus vite.
 */
export function chainHold(db: CardDb, s: GameState, me: number, iid: string): boolean {
  const inst = s.cards[iid];
  if (!inst || inst.zone !== "hand") return false;
  const card = safe(() => cardData(db, inst), undefined as Card | undefined);
  if (!card || isLand(card) || MANA_ABILITY.test(card.oracleText)) return false;
  const p = s.players[me];
  for (const engine of ENGINES) {
    if (!engine.triggers(card)) continue;
    const cmd = p.command.map((i) => s.cards[i]).find((c) => c?.name === engine.name);
    if (!cmd || engineOf(db, s, me)) continue;
    const cmdCard = safe(() => cardData(db, cmd), undefined as Card | undefined);
    if (!cmdCard) continue;
    const need = cmdCard.cmc + commanderTax(s, cmd);
    const { now, all } = manaSources(db, s, me);
    if (now >= need) continue; // Le commandant peut venir ce tour : l'ordre est jugé par chainCount.
    // Terrains de la main : un posé ce tour (s'il ne l'est pas déjà), un autre au tour suivant.
    const lands = p.hand.filter((i) => safe(() => isLand(cardData(db, s.cards[i])), false)).length;
    const thisTurn = p.landsPlayed === 0 && lands > 0 ? 1 : 0;
    const cost = spellCost(card, 0);
    if (cost === null) continue;
    const nextLand = lands - thisTurn > 0 ? 1 : 0;
    if (all + thisTurn + nextLand >= need + cost) return true;
    // Un sort à 0 ou 1 mana (Ornithopter, Memnite, Hope of Ghirapur) rapporte peu seul : il attend le commandant tant que
    // celui-ci peut arriver d'ici quelques tours (Memnite gardé au tour 1 pour Sai au tour 3). Les sources de mana,
    // qui font venir le commandant plus tôt, ne sont jamais gardées (voir plus haut).
    if (cost <= 1 && all + lands + 2 >= need) return true;
  }
  return false;
}
