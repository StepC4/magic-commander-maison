// Bibliothèque commune : capacités (déclenchées ou activées) dont les cibles se choisissent en les mettant sur la pile (règle 601.2c / 603.3d),
// pas à la résolution : ward, hexproof et protection s'appliquent, et l'adversaire peut répondre en retirant une cible.
import { choiceHandler, type EffectCtx, type TriggeredAbility } from "../../cardScripts.ts";
import { emit, flushTriggers, hooks, pushTrigger } from "../../events.ts";
import { defineDistribution, distribute } from "./common.ts";
import { stackItemSpecs } from "../../game/stack.ts";
import { isValidTarget, type TargetSpec } from "../../targets.ts";
import { opponents } from "../../ops.ts";
import type { CardDb } from "../../../shared/cards.ts";
import type { GameState, StackItem, Target } from "../../types.ts";

/** Les cibles de la capacité qui sont encore valides à la résolution (« jusqu'à N cibles » : on garde celles qui restent). */
export function liveTargets(ctx: EffectCtx): Target[] {
  const specs = stackItemSpecs(ctx.db, ctx.state, ctx.item);
  return ctx.item.targets.filter((t, i) => specs[i] && isValidTarget(ctx.state, ctx.db, specs[i], t, ctx.item.controller, ctx.item.source));
}

/** Les cartes visées encore valides (sans les joueurs). */
export function liveIids(ctx: EffectCtx): string[] {
  return liveTargets(ctx).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
}

/**
 * Résolution d'une capacité dont l'effet est déjà écrit comme un choix (`defineChoice`) : les cibles choisies à la mise sur la pile
 * remplacent la réponse du joueur (`answer.iids`). `data` reprend les données que le choix recevait.
 */
export function viaChoice(key: string, data?: (ctx: EffectCtx) => Record<string, unknown>) {
  return (ctx: EffectCtx) => {
    choiceHandler(key)?.(ctx.db, ctx.state, ctx.controller, { iids: liveIids(ctx) }, data?.(ctx) ?? {});
  };
}

/** Cible qui n'est pas la source elle-même (« another target creature »). */
export const notSource = (spec: TargetSpec): TargetSpec => ({ ...spec, where: (s, d, iid, src) => iid !== src && (spec.where?.(s, d, iid, src) ?? true) });

/** Précise une spec : la condition `where` s'ajoute à celle qui existe. */
export const refine = (spec: TargetSpec, where: NonNullable<TargetSpec["where"]>): TargetSpec => ({ ...spec, where: (s, d, iid, src) => where(s, d, iid, src) && (spec.where?.(s, d, iid, src) ?? true) });

/** « Pour chaque adversaire, jusqu'à un … » : au plus une cible par adversaire, donc au plus autant de cibles que d'adversaires. */
export const perOpponent = {
  max: (state: GameState, controller: number) => opponents(state, controller).length,
  check: (_db: CardDb, state: GameState, iids: string[]): string | null => {
    const owners = iids.map((i) => state.cards[i]?.controller);
    return new Set(owners).size === owners.length ? null : "Une seule cible par adversaire.";
  },
};

/**
 * Capacité réflexive (« tu peux sacrifier une créature. Quand tu le fais, détruis la cible… », règle 603.12) : le coût est payé,
 * puis la capacité réflexive se déclenche et choisit ses cibles en se mettant sur la pile. `emitReflexive` la déclenche,
 * `reflexiveTrigger` la décrit sur la carte (même clé).
 */
export function emitReflexive(state: GameState, source: string | undefined, key: string, amount?: number) {
  const inst = source ? state.cards[source] : undefined;
  if (!inst) return;
  // La carte a quitté le champ de bataille (Overcharged Amalgam qui s'exploite elle-même) : la capacité réflexive la voit par son instantané.
  emit(state, { kind: "reflexive", iid: inst.iid, from: key, amount, ...(inst.zone !== "battlefield" ? { snapshot: { ...inst } } : {}) });
}
export const reflexiveTrigger = (key: string, label: string, rest: Omit<TriggeredAbility, "label" | "event" | "condition">): TriggeredAbility => ({
  label,
  event: "reflexive",
  fromGraveyard: true,
  condition: (_db, _s, me, e) => e.iid === me.iid && e.from === key,
  ...rest,
});

/** Répartition (« distribute N counters among … ») faite à la mise sur la pile : les parts arrivent dans `item.data.amounts`, dans l'ordre des cibles. */
defineDistribution("abilityAnyDist", (db, state, _player, _iids, amounts, extra) => {
  const item = extra.item as StackItem;
  pushTrigger(state, { ...item, data: { ...item.data, amounts } });
  flushTriggers(db, state);
});
hooks.distribute = (db, state, player, total, iids, label, item) => distribute(db, state, player, total, iids, label, "abilityAnyDist", { item });
/** La part de chaque cible d'une capacité qui répartit (dans l'ordre de `item.targets`), pour celles qui sont encore valides. */
export function shares(ctx: EffectCtx): [string, number][] {
  const amounts = (ctx.item.data?.amounts as number[] | undefined) ?? [];
  const live = new Set(liveIids(ctx));
  return ctx.item.targets.flatMap((t, i) => (t.kind === "card" && live.has(t.iid) ? [[t.iid, amounts[i] ?? 0] as [string, number]] : []));
}
