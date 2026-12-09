// Détection des boucles (Kiki-Jiki + Pestermite…) et répétition d'une séquence d'actions.
//
// Principe : pendant une même étape, on note les actions d'un joueur et, à chaque fois que la partie
// est « au calme » (pile vide, aucun choix en attente) avec la priorité pour ce joueur, on prend une
// photo de la table. Si une photo plus récente est identique à une plus ancienne pour tout ce qui
// existait déjà (mêmes zones, mêmes cartes engagées, mêmes contrôleurs, rien de perdu : marqueurs,
// mana, points de vie) et que quelque chose a été gagné (jetons, cartes piochées, marqueurs, mana,
// vie gagnée ou retirée aux adversaires…), la séquence entre les deux est une boucle : on propose de la répéter.
//
// Pour répéter, le moteur rejoue exactement les mêmes actions ; les objets créés pendant la boucle
// (jetons, sorts sur la pile) reçoivent de nouveaux identifiants à chaque tour de boucle : on décale
// les identifiants cités par les actions du nombre d'objets créés depuis.
import type { Action, GameState, ManaColor, Step } from "./types.ts";

const COLORS: ManaColor[] = ["W", "U", "B", "R", "G", "C"];

export interface LoopCheckpoint {
  /** Nombre d'actions notées au moment de la photo. */
  at: number;
  /** Prochain identifiant libre : tout objet d'identifiant supérieur ou égal est apparu depuis. */
  nextId: number;
  /** Zone, engagement et contrôleur de chaque carte hors bibliothèque. */
  cards: Record<string, string>;
  counters: Record<string, Record<string, number>>;
  pool: Record<ManaColor, number>;
  life: number[];
  poison: number[];
}

export interface LoopWatch {
  player: number;
  turn: number;
  step: Step;
  actions: Action[];
  checkpoints: LoopCheckpoint[];
}

export interface LoopOffer {
  player: number;
  actions: Action[];
  /** Prochain identifiant libre au début de la boucle enregistrée. */
  startId: number;
  /** Cartes utilisées par la boucle, pour l'affichage. */
  label: string;
}

const MAX_ACTIONS = 400;
// Assez de photos pour une boucle en plusieurs étapes (Basalt Monolith ×4 puis Walking Ballista : 11 photos).
const MAX_CHECKPOINTS = 16;
export const MAX_LOOP_REPEAT = 500;

/** Actions qui peuvent faire partie d'une boucle. */
const LOOPABLE = new Set<Action["type"]>(["pass", "tapForMana", "cast", "activate", "choose", "manualCounter", "manualTap", "manualToken", "manualCopy", "manualMana", "manualLife"]);

export function isQuiet(s: GameState): boolean {
  return !s.stack.length && !s.pending && !s.queue.length && !s.triggers.length && !s.events.length && s.winner === null;
}

export function checkpoint(s: GameState, at: number, player: number): LoopCheckpoint {
  const cards: Record<string, string> = {};
  const counters: Record<string, Record<string, number>> = {};
  for (const inst of Object.values(s.cards)) {
    if (inst.zone === "library") continue;
    cards[inst.iid] = `${inst.zone}|${inst.tapped ? 1 : 0}|${inst.controller}`;
    const c = Object.entries(inst.counters).filter(([, n]) => n > 0);
    if (c.length) counters[inst.iid] = Object.fromEntries(c);
  }
  return {
    at,
    nextId: s.nextId,
    cards,
    counters,
    pool: { ...s.players[player].manaPool },
    life: s.players.map((p) => p.life),
    poison: s.players.map((p) => p.poison),
  };
}

/** `now` revient-il à la situation `old`, en ayant gagné quelque chose ? */
export function loopsBack(old: LoopCheckpoint, now: LoopCheckpoint, s: GameState, player: number): boolean {
  let progress = false;
  for (const [iid, key] of Object.entries(old.cards)) if (now.cards[iid] !== key) return false;
  // Nouvel objet (jeton…) ou carte sortie d'une bibliothèque (pioche avec Jhoira, meule…) : c'est un gain.
  if (Object.keys(now.cards).some((iid) => !(iid in old.cards))) progress = true;
  for (const [iid, before] of Object.entries(old.counters)) {
    for (const [kind, n] of Object.entries(before)) {
      const after = now.counters[iid]?.[kind] ?? 0;
      if (after < n) return false;
      if (after > n) progress = true;
    }
  }
  for (const [iid, after] of Object.entries(now.counters)) for (const [kind, n] of Object.entries(after)) if (n > (old.counters[iid]?.[kind] ?? 0)) progress = true;
  for (const c of COLORS) {
    if (now.pool[c] < old.pool[c]) return false;
    if (now.pool[c] > old.pool[c]) progress = true;
  }
  if (now.life[player] < old.life[player]) return false;
  if (now.life.some((l, i) => l !== old.life[i]) || now.poison.some((p, i) => p !== old.poison[i])) progress = true;
  return progress;
}

/** Capacité de loyauté ou « une fois par tour » déjà utilisée ce tour : elle ne peut pas être répétée. */
function limitedPerTurn(s: GameState, iid: string, ability: number, oncePerTurn: (iid: string, ability: number) => boolean): boolean {
  const act = s.cards[iid]?.activations;
  if (!act) return false;
  if (Object.keys(act).some((k) => k.startsWith("loyalty"))) return true;
  return !!act[`a${ability}`] && oncePerTurn(iid, ability);
}

/** Après une action ordinaire : met à jour l'enregistrement et propose une boucle si on en a bouclé une. */
export function trackLoop(prev: GameState, next: GameState, action: Action, describe: (iid: string) => string | undefined, oncePerTurn: (iid: string, ability: number) => boolean = () => false) {
  next.loopOffer = undefined;
  let w = next.loopWatch;
  if (w && (next.turn !== w.turn || next.step !== w.step || prev.turn !== w.turn || prev.step !== w.step)) w = undefined;
  if (!LOOPABLE.has(action.type)) w = undefined;
  else if (action.type !== "pass" && action.player !== w?.player) {
    // Un nouveau joueur agit : on commence un nouvel enregistrement s'il part d'une situation calme.
    w =
      isQuiet(prev) && prev.priority === action.player && prev.turn === next.turn && prev.step === next.step
        ? { player: action.player, turn: next.turn, step: next.step, actions: [], checkpoints: [checkpoint(prev, 0, action.player)] }
        : undefined;
  }
  if (!w) {
    next.loopWatch = undefined;
    return;
  }
  w.actions.push(action);
  if (w.actions.length > MAX_ACTIONS) {
    next.loopWatch = undefined;
    return;
  }
  if (isQuiet(next) && next.priority === w.player) {
    const cp = checkpoint(next, w.actions.length, w.player);
    for (let i = w.checkpoints.length - 1; i >= 0; i--) {
      const old = w.checkpoints[i];
      const seq = w.actions.slice(old.at);
      if (!seq.some((a) => a.type === "cast" || a.type === "activate")) continue;
      if (seq.some((a) => a.type === "activate" && limitedPerTurn(next, a.iid, a.ability, oncePerTurn))) continue;
      if (!loopsBack(old, cp, next, w.player)) continue;
      const names = [...new Set(seq.flatMap((a) => (a.type === "cast" || a.type === "activate" ? [describe(a.iid)] : [])).filter((n): n is string => !!n))];
      next.loopOffer = { player: w.player, actions: seq, startId: old.nextId, label: names.join(", ") };
      break;
    }
    w.checkpoints.push(cp);
    if (w.checkpoints.length > MAX_CHECKPOINTS) {
      const drop = w.checkpoints.length - MAX_CHECKPOINTS;
      const cut = w.checkpoints[drop].at;
      w.checkpoints = w.checkpoints.slice(drop).map((c) => ({ ...c, at: c.at - cut }));
      w.actions = w.actions.slice(cut);
    }
  }
  next.loopWatch = w;
}

/** Décale les identifiants des objets créés pendant la boucle enregistrée. */
export function shiftIds(action: Action, startId: number, offset: number): Action {
  if (!offset) return action;
  const fix = (iid: string) => {
    const m = /^([a-z])(\d+)$/.exec(iid);
    if (!m || parseInt(m[2], 10) < startId) return iid;
    return `${m[1]}${parseInt(m[2], 10) + offset}`;
  };
  const a = structuredClone(action) as Action & { iid?: string; iids?: string[]; costChoices?: string[]; targets?: { kind: string; iid?: string }[] };
  if (typeof a.iid === "string") a.iid = fix(a.iid);
  if (a.iids) a.iids = a.iids.map(fix);
  if (a.costChoices) a.costChoices = a.costChoices.map(fix);
  if (a.targets) a.targets = a.targets.map((t) => (t.kind === "card" && t.iid ? { ...t, iid: fix(t.iid) } : t));
  return a;
}
