// IA : simulation « en coulisses » d'une suite d'actions.
import type { CardDb } from "../../shared/cards.ts";
import { battlefieldOf } from "../characteristics.ts";
import { applyAction, whoMustAct, canAttack } from "../game.ts";
import type { GameState, Action, Pending } from "../types.ts";
import { ROLLOUT_STEPS } from "./settings.ts";
import { safe } from "./evaluate.ts";
import { quickChoice, livingOpponents, forcedDefender } from "./quick.ts";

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
export function simCopy(s: GameState): GameState {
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
export function fallbackTries(db: CardDb, s: GameState, p: Pending): Action[][] {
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
  if (p.kind === "yesNo" || p.kind === "castNow") tries.push([{ type: "choose", player: me, yes: false }]);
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
export function settledAt(depth: number) {
  return (s: GameState) => !s.pending && s.stack.length <= depth && !s.triggers.length;
}

/** Point d'arrêt : on a quitté l'étape (ou la phase de combat) en cours, pile vide. */
export function pastStep(start: GameState) {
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
