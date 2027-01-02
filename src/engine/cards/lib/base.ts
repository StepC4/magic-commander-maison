// Bibliothèque commune des scripts de cartes : aides de base.
// Cibles, permanents vivants, jetons (Trésor, Construct), choix différés, sorts écrits à la main.
// Toute nouvelle carte doit d'abord chercher ici (et dans les autres fichiers de lib/) avant de réécrire une aide.
import type { Card, CardDb } from "../../../shared/cards.ts";
import { choiceHandler, defineCard, type EffectCtx, type SpellScript } from "../../cardScripts.ts";
import { battlefieldOf, cardData, isCreature } from "../../characteristics.ts";
import { ask } from "../../effects.ts";
import { createToken, log, playerName, tokenDef } from "../../ops.ts";
import { possibleTargets, type TargetSpec } from "../../targets.ts";
import type { CardInstance, GameState, Target } from "../../types.ts";

export const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;

/**
 * Capacité déclenchée à modes (le mode est choisi en la mettant sur la pile) : sa résolution passe le mode choisi
 * au choix `key` déjà écrit pour la carte (même effet que s'il avait été choisi à la résolution).
 */
export const modeVia = (key: string, data?: (ctx: EffectCtx) => Record<string, unknown>) => (ctx: EffectCtx) => {
  const mode = ctx.item.data?.mode as number | undefined;
  if (mode === undefined || mode < 0) return;
  choiceHandler(key)?.(ctx.db, ctx.state, ctx.controller, { mode }, data?.(ctx) ?? {});
};

export function targetCard(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

/** « Si tu contrôles un commandant » : n'importe quel commandant en jeu sous ton contrôle (créature ou non, le tien ou volé). */
export function controlsCommander(state: GameState, player: number): boolean {
  return battlefieldOf(state, player).some((i) => i.isCommander);
}

export function alive(state: GameState, iid: string | null | undefined): CardInstance | null {
  const inst = iid ? state.cards[iid] : undefined;
  return inst && inst.zone === "battlefield" ? inst : null;
}

export const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));

export function make(state: GameState, player: number, def: Card, n = 1): string[] {
  if (n <= 0) return [];
  const ids = createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${n > 1 ? `${n} jetons` : "un jeton"} ${def.name}.`);
  return ids;
}

/** Cibles possibles d'une spec, en identifiants de cartes (pour les choix « jusqu'à N cibles »). */
export function targetOptions(db: CardDb, state: GameState, spec: TargetSpec, player: number, sourceIid?: string): string[] {
  return possibleTargets(state, db, spec, player, sourceIid).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
}

/** Bonus d'un équipement ou d'une aura à la créature qu'il équipe / enchante. */
export const onHost = (_db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => me.attachedTo === o.iid;

/** Paie N mana générique avec la réserve (puis le mana des terrains dégagés, automatiquement). */
export function payGeneric(db: CardDb, state: GameState, player: number, n: number): boolean {
  const pool = state.players[player].manaPool;
  const total = Object.values(pool).reduce((a, b) => a + b, 0);
  if (total < n) return false;
  let left = n;
  for (const c of ["C", "W", "U", "B", "R", "G"] as const) {
    const take = Math.min(left, pool[c]);
    pool[c] -= take;
    left -= take;
  }
  void db;
  return true;
}

export const TREASURE = tokenDef("Treasure", "Token Artifact — Treasure", null, null, [], [], "{T}, Sacrifice this artifact: Add one mana of any color.");

export function createTreasures(state: GameState, player: number, n: number, tapped = false) {
  if (n <= 0) return;
  const ids = createToken(state, player, TREASURE, n);
  if (tapped) for (const i of ids) state.cards[i].tapped = true;
  log(state, `${playerName(state, player)} crée ${n > 1 ? `${n} Trésors` : "un Trésor"}${tapped ? " engagé(s)" : ""}.`);
}

export function choose(state: GameState, player: number, prompt: string, options: string[], min: number, max: number, key: string, data: Record<string, unknown> = {}) {
  if (!options.length) return;
  ask(state, { kind: "choosePermanents", player, prompt, options, min: Math.min(min, options.length), max: Math.min(max, options.length), key, data });
}

export function delay(state: GameState, key: string, controller: number, data: Record<string, unknown>) {
  (state.delayed ??= []).push({ key, controller, data });
}

export const CONSTRUCT = tokenDef("Construct", "Token Artifact Creature — Construct", 0, 0, [], [], "This token gets +1/+1 for each artifact you control.");

/** Rituel ou éphémère écrit à la main : `spell("Nom", { targets, summary, resolve })`. */
export const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

/** Sort sans effet propre (l'effet est géré ailleurs, par le moteur ou une capacité). */
export function nothing(summary: string, targets: SpellScript["targets"] = []): SpellScript {
  return { targets, summary, resolve: () => undefined };
}
