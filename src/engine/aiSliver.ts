// IA : le deck de Slivers (Morophon, the Boundless / The First Sliver).
//
// - Choix du type de créature : un Sliver, pas « Shapeshifter » (le commandant Morophon a un changelling
//   comme type, ce qui le faisait gagner le décompte). Le type choisi est celui qu'on contrôle et possède le plus.
// - Combo de drain : Sliver Queen ({2} : jeton Sliver) + de quoi payer ce coût avec le jeton lui-même
//   (Basal Sliver : le jeton se sacrifie pour {B}{B} ; ou Mana Echoes : chaque jeton rapporte au moins 3 mana)
//   + Lavabelly Sliver (chaque Sliver qui arrive inflige 1 blessure à la cible de son choix) = une blessure par tour
//   de boucle, que le moteur (loop.ts) répète ensuite autant de fois que l'adversaire a de points de vie.
import { isActive, isOpponent } from "./teams.ts";
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature } from "./characteristics.ts";
import { abilityList, applyAction, planManaPayment } from "./game.ts";
import { MAX_LOOP_REPEAT } from "./loop.ts";
import type { Action, CardInstance, GameState, Pending } from "./types.ts";

export const SLIVER_QUEEN = "Sliver Queen";
export const BASAL = "Basal Sliver";
export const LAVABELLY = "Lavabelly Sliver";
export const ECHOES = "Mana Echoes";

/** Combos de Slivers (même format que COMBOS dans ai.ts) : l'IA garde ces pièces et va chercher celle qui manque. */
export const SLIVER_COMBOS: string[][][] = [[[SLIVER_QUEEN], [BASAL, ECHOES], [LAVABELLY]]];

const safe = <T>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

function tryActions(db: CardDb, s: GameState, actions: Action[]): GameState | null {
  try {
    let t = s;
    for (const a of actions) t = applyAction(db, t, a);
    return t;
  } catch {
    return null;
  }
}

const mine = (s: GameState, me: number, name: string) => battlefieldOf(s, me).find((i) => i.name === name && !i.suppressed && !i.isToken);
const foes = (s: GameState, me: number) => s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost);
const quietMain = (s: GameState, me: number) =>
  isActive(s, me) && (s.step === "main1" || s.step === "main2") && !s.stack.length && !s.pending && !s.queue.length && s.priority === me && s.winner === null;
const poolTotal = (s: GameState, me: number) => Object.values(s.players[me].manaPool).reduce((a, b) => a + b, 0);

// ───────────────────────── Type de créature ─────────────────────────

const TYPE_KEYS = new Set(["chooseType", "kindredDominance", "patriarch", "noFear", "kindredDraw", "palisade", "kindredSummons"]);

/** Valeur d'un type de créature pour le joueur : ses permanents d'abord, puis sa main, puis le reste de ses cartes. */
export function typeScore(db: CardDb, s: GameState, me: number, type: string): number {
  let v = 0;
  for (const inst of Object.values(s.cards)) {
    if (inst.owner !== me && inst.controller !== me) continue;
    if (inst.zone === "graveyard" || inst.zone === "exile") continue;
    const card = safe(() => cardData(db, inst), null);
    if (!card || !(isCreature(card) || card.typeLine.includes("Kindred"))) continue;
    if (!safe(() => hasCreatureType(db, s, inst, type), false)) continue;
    v += inst.zone === "battlefield" ? 3 : inst.zone === "hand" ? 2 : 1;
  }
  return v;
}

/** Choix d'un type de créature : le meilleur selon typeScore (les adversaires ne comptent pas). */
export function sliverTypeChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || !TYPE_KEYS.has(p.key)) return null;
  let best = 0;
  let bestScore = -1;
  p.modes.forEach((t, i) => {
    const sc = typeScore(db, s, p.player, t);
    if (sc > bestScore) {
      best = i;
      bestScore = sc;
    }
  });
  return [{ type: "choose", player: p.player, mode: best }];
}

// ───────────────────────── Boucle Sliver Queen ─────────────────────────

function abilityIdx(db: CardDb, s: GameState, inst: CardInstance, label: RegExp): number {
  return safe(() => abilityList(db, s, inst).findIndex(({ ab }) => label.test(ab.label)), -1);
}

/** Les pièces du combo sont en jeu, avec la manière de payer le jeton. */
function pieces(s: GameState, me: number) {
  const queen = mine(s, me, SLIVER_QUEEN);
  const lava = mine(s, me, LAVABELLY);
  const basal = mine(s, me, BASAL);
  const echoes = mine(s, me, ECHOES);
  if (!queen || !lava || !(basal || echoes)) return null;
  return { queen, lava, basal, echoes };
}

/** Jeton Sliver qui vient d'arriver et qu'on peut sacrifier pour {B}{B} (Basal Sliver). */
function sacToken(db: CardDb, s: GameState, me: number): { iid: string; idx: number } | null {
  for (const i of battlefieldOf(s, me)) {
    if (!i.isToken || i.name !== "Sliver") continue;
    const idx = abilityIdx(db, s, i, /Se sacrifier : ajouter/);
    if (idx >= 0) return { iid: i.iid, idx };
  }
  return null;
}

function victim(s: GameState, me: number) {
  return [...foes(s, me)].sort((a, b) => a.life - b.life)[0];
}

/** Un tour de boucle : payer {2}, créer le jeton (Lavabelly vise l'adversaire le plus faible), le sacrifier pour {B}{B}. */
export function sliverComboPlan(db: CardDb, s: GameState, me: number): Action[] | null {
  const pc = pieces(s, me);
  if (!pc || !foes(s, me).length) return null;
  const top = s.stack[s.stack.length - 1];
  // Notre capacité (ou le déclenchement de Lavabelly) est sur la pile : on la laisse se résoudre.
  if (top && top.controller === me && s.priority === me && !s.pending) return [{ type: "pass", player: me }];
  if (!quietMain(s, me)) return null;

  // Boucle reconnue : répéter autant de fois que l'adversaire a de points de vie.
  const offer = s.loopOffer;
  if (offer?.player === me && offer.label.includes(SLIVER_QUEEN)) {
    const v = victim(s, me);
    return [{ type: "repeatLoop", player: me, times: Math.min(MAX_LOOP_REPEAT, Math.max(1, v.life)) }];
  }
  // Un jeton vient d'arriver : le sacrifier pour {B}{B} (Basal Sliver) avant de recommencer.
  if (pc.basal) {
    const tok = sacToken(db, s, me);
    if (tok && poolTotal(s, me) < 2) {
      const a: Action[] = [{ type: "activate", player: me, iid: tok.iid, ability: tok.idx }];
      if (tryActions(db, s, a)) return a;
    }
  }
  const idx = abilityIdx(db, s, pc.queen, /jeton Sliver/);
  if (idx < 0) return null;
  const pool = poolTotal(s, me);
  let taps: Action[] = [];
  if (pool < 2) {
    const plan = safe(() => planManaPayment(db, s, me, "{2}", 0), null);
    if (!plan) return null;
    taps = plan.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color }));
  }
  const a: Action[] = [...taps, { type: "activate", player: me, iid: pc.queen.iid, ability: idx }];
  return tryActions(db, s, a) ? a : null;
}

/** Choix pendant la boucle : cible de Lavabelly Sliver (l'adversaire le plus faible) et Mana Echoes (toujours oui). */
export function sliverComboChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  const me = p.player;
  if (!pieces(s, me)) return null;
  if (p.kind === "yesNo" && p.key === "manaEchoes") return [{ type: "choose", player: me, yes: true }];
  if (p.kind !== "triggerTargets") return null;
  const src = s.cards[p.item.source ?? ""];
  if (!src || !safe(() => hasCreatureType(db, s, src, "Sliver"), false) || !/1 blessure/.test(p.item.label)) return null;
  const v = victim(s, me);
  if (!v) return null;
  const a: Action[] = [{ type: "choose", player: me, targets: [{ kind: "player", player: v.id }] }];
  return tryActions(db, s, a) ? a : null;
}
