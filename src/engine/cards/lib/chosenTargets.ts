// Bibliothèque commune : sorts dont le nombre de cibles varie (X cibles, « jusqu'à N cibles », « n'importe quel nombre »).
// Les cibles se choisissent au lancement, avant de payer (règle 601.2c) : ward, hexproof et protection s'appliquent,
// et l'adversaire peut répondre en retirant une cible. Le sort est ensuite relancé avec `state.castPlan`.
import type { CardDb } from "../../../shared/cards.ts";
import { defineChoice, type CastCtx } from "../../cardScripts.ts";
import { RuleError } from "../../game/setup.ts";
import { castSpell } from "../../game/stack.ts";
import { isValidTarget, type TargetSpec } from "../../targets.ts";
import type { CardInstance, GameState, StackItem, Target } from "../../types.ts";
import { choose, targetOptions } from "./base.ts";

export interface ChosenTargetsDef {
  /** Clé unique du choix (une par carte). */
  key: string;
  name: string;
  spec: TargetSpec;
  /** Nombre minimal et maximal de cibles, selon X. */
  count(x: number): { min: number; max: number };
  /** Phrase du choix, ex. « X créatures à exiler ». */
  label(x: number): string;
  /** Contrainte sur l'ensemble des cibles (force totale 10 ou moins) : sinon le choix est reposé. */
  valid?(db: CardDb, state: GameState, iids: string[]): boolean;
}

/** Les champs `anyTargets` et `askTargets` d'un sort (ou d'un mode de lancement) à cibles en nombre variable. */
export function chosenTargets(def: ChosenTargetsDef) {
  const ask = (db: CardDb, state: GameState, player: number, iid: string, x: number, ctx: Record<string, unknown>, again = false): boolean => {
    const { min, max } = def.count(x);
    if (max <= 0) return false;
    const options = targetOptions(db, state, def.spec, player, iid);
    if (options.length < min) throw new RuleError(`${def.name} : il faut ${min} cible(s) légale(s), il n'y en a que ${options.length}.`);
    if (!options.length) return false;
    choose(state, player, `${again ? "Choix refusé, recommence. " : ""}${def.name} : choisis ${def.label(x)} (ciblées).`, options, min, Math.min(max, options.length), def.key, { ...ctx, iid, x });
    return true;
  };
  defineChoice(def.key, (db, state, player, answer, data) => {
    const iid = data.iid as string;
    if (!["hand", "command", "graveyard", "exile"].includes(state.cards[iid]?.zone ?? "")) return;
    if (def.valid && !def.valid(db, state, answer.iids ?? [])) {
      ask(db, state, player, iid, data.x as number, data, true);
      return;
    }
    const targets: Target[] = (answer.iids ?? []).filter((i) => state.cards[i]).map((i) => ({ kind: "card", iid: i }));
    state.castPlan = { iid, targets, data: {} };
    try {
      castSpell(db, state, player, iid, data.x as number, [], data.mode as string | undefined, (data.costChoices as string[]) ?? [], (data.phyLife as number) ?? 0);
    } finally {
      delete state.castPlan;
    }
  });
  return {
    anyTargets: def.spec,
    askTargets: (db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, ctx?: CastCtx): boolean =>
      ask(db, state, player, inst.iid, x, { mode: ctx?.mode, costChoices: ctx?.costChoices ?? [], phyLife: ctx?.phyLife ?? 0 }),
  };
}

/** Cibles d'un sort à cibles variables qui sont encore légales à la résolution. */
export function legalTargets(db: CardDb, state: GameState, controller: number, item: StackItem, spec: TargetSpec): string[] {
  return item.targets.filter((t) => t.kind === "card" && isValidTarget(state, db, spec, t, controller, item.iid)).map((t) => (t as { iid: string }).iid);
}

export interface PerPlayerTargetsDef {
  key: string;
  name: string;
  spec: TargetSpec;
  /** Joueurs concernés, dans l'ordre des choix (« chaque adversaire », « chaque joueur »). */
  players(state: GameState, controller: number): number[];
  /** « Jusqu'à une cible » : le joueur peut n'en choisir aucune. */
  optional: boolean;
  /** Ce que vise la phrase, ex. « une créature ». */
  label: string;
}

/** « Pour chaque joueur/adversaire, choisissez une (jusqu'à une) cible qu'il contrôle » : une question par joueur, avant de payer. */
export function perPlayerTargets(def: PerPlayerTargetsDef) {
  const next = (db: CardDb, state: GameState, player: number, iid: string, x: number, players: number[], picks: string[], ctx: Record<string, unknown>): boolean => {
    while (players.length) {
      const [p, ...rest] = players;
      const options = targetOptions(db, state, def.spec, player, iid).filter((i) => state.cards[i].controller === p);
      if (options.length) {
        choose(state, player, `${def.name} : choisis ${def.optional ? "jusqu'à " : ""}${def.label} de ${state.players[p].name} (ciblé).`, options, def.optional ? 0 : 1, 1, def.key, { ...ctx, iid, x, players: rest, picks });
        return true;
      }
      players = rest;
    }
    return false;
  };
  defineChoice(def.key, (db, state, player, answer, data) => {
    const iid = data.iid as string;
    if (!["hand", "command", "graveyard", "exile"].includes(state.cards[iid]?.zone ?? "")) return;
    const picks = [...(data.picks as string[]), ...(answer.iids ?? [])];
    if (next(db, state, player, iid, data.x as number, data.players as number[], picks, data)) return;
    state.castPlan = { iid, targets: picks.map((i) => ({ kind: "card", iid: i }) as Target), data: {} };
    try {
      castSpell(db, state, player, iid, data.x as number, [], data.mode as string | undefined, (data.costChoices as string[]) ?? [], (data.phyLife as number) ?? 0);
    } finally {
      delete state.castPlan;
    }
  });
  return {
    anyTargets: def.spec,
    askTargets: (db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, ctx?: CastCtx): boolean =>
      next(db, state, player, inst.iid, x, def.players(state, player), [], { mode: ctx?.mode, costChoices: ctx?.costChoices ?? [], phyLife: ctx?.phyLife ?? 0 }),
  };
}

/** Joueurs en vie dans l'ordre du tour, en commençant par `from`. */
export function playersFrom(state: GameState, from: number): number[] {
  const order = state.players.filter((p) => !p.lost).map((p) => p.id);
  const i = Math.max(0, order.indexOf(from));
  return [...order.slice(i), ...order.slice(0, i)];
}
