// Bibliothèque commune : combat (« fight »), répartition de marqueurs, contresort « à moins de payer », sorts à modes,
// arrivée en copie d'une créature (clones).
import type { Card, CardDb } from "../../../shared/cards.ts";
import { defineChoice, type AltCost, type EffectCtx, type SpellScript } from "../../cardScripts.ts";
import { cardData, isArtifact, isCreature, power } from "../../characteristics.ts";
import { ask } from "../../effects.ts";
import { dealDamage, log, playerName } from "../../ops.ts";
import type { TargetSpec } from "../../targets.ts";
import type { CardInstance, GameState, StackItem, Target } from "../../types.ts";
import { alive, choose, targetCard } from "./base.ts";

// ───────────────────────── Combat entre deux créatures ─────────────────────────

/** Chaque créature inflige des blessures égales à sa force à l'autre. */
export function fight(db: CardDb, state: GameState, a: string | null | undefined, b: string | null | undefined): boolean {
  const x = alive(state, a);
  const y = alive(state, b);
  if (!x || !y || x.iid === y.iid) return false;
  log(state, `${x.name} se bat contre ${y.name}.`);
  const px = power(db, state, x);
  const py = power(db, state, y);
  dealDamage(state, db, x, { kind: "card", iid: y.iid }, px);
  dealDamage(state, db, y, { kind: "card", iid: x.iid }, py);
  return true;
}

export const FIGHT_TARGETS: TargetSpec[] = [
  { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
  { kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" },
];

// ───────────────────────── Contresort « à moins de payer » ─────────────────────────

/** Le sort (pas une capacité) ciblé sur la pile. */
export function targetSpellItem(state: GameState, t: Target | undefined): StackItem | undefined {
  const iid = targetCard(t);
  return iid ? state.stack.find((s) => s.iid === iid && !s.ability) : undefined;
}

/** « Contrecarrez … à moins que son contrôleur paie {N} » (la réponse est traitée par le choix « payOrCounter » de urza.ts). */
export function counterUnlessPays(state: GameState, item: StackItem | undefined, cost: string, source: string) {
  if (!item) return;
  ask(state, { kind: "yesNo", player: item.controller, prompt: `${source} : payer ${cost} pour que ${item.name} ne soit pas contrecarré ?`, key: "payOrCounter", data: { item: item.id, cost } });
}

// ───────────────────────── Répartition d'un total entre des permanents ─────────────────────────

type Distribution = (db: CardDb, state: GameState, player: number, iids: string[], amounts: number[], data: Record<string, unknown>) => void;
const DISTRIBUTIONS: Record<string, Distribution> = {};

/** Déclare ce qui se passe une fois la répartition faite (appelé par `distribute`). */
export function defineDistribution(name: string, fn: Distribution) {
  DISTRIBUTIONS[name] = fn;
}

/** On demande la part de chaque permanent (au moins 1), le dernier reçoit le reste. */
export function distribute(db: CardDb, state: GameState, player: number, total: number, iids: string[], label: string, then: string, extra: Record<string, unknown> = {}, amounts: number[] = []) {
  const i = amounts.length;
  const left = total - amounts.reduce((n, k) => n + k, 0);
  if (!iids.length) return;
  if (i >= iids.length - 1) return DISTRIBUTIONS[then](db, state, player, iids, [...amounts, left], extra);
  const max = left - (iids.length - 1 - i);
  const modes = Array.from({ length: max }, (_, k) => String(k + 1));
  ask(state, { kind: "chooseMode", player, prompt: `${label} : combien pour ${state.cards[iids[i]]?.name ?? "?"} ? (il reste ${left})`, modes, key: "libDistribute", data: { total, iids, label, then, extra, amounts } });
}
defineChoice("libDistribute", (db, state, player, answer, data) => {
  const amounts = [...(data.amounts as number[]), (answer.mode ?? 0) + 1];
  distribute(db, state, player, data.total as number, data.iids as string[], data.label as string, data.then as string, data.extra as Record<string, unknown>, amounts);
});

// ───────────────────────── Sorts à modes ─────────────────────────

export interface Mode {
  name: string;
  targets: TargetSpec[];
  run(ctx: EffectCtx, targets: Target[]): void;
  /** Vérifie les cibles de ce mode ensemble (ex. cartes d'un cimetière qui dépend du joueur visé) : message d'erreur ou null. */
  check?(state: GameState, db: CardDb, targets: Target[]): string | null;
}

/** Toutes les façons de choisir `k` modes parmi `n` (avec répétitions si `repeat`). */
function modeCombos(n: number, k: number, repeat: boolean): number[][] {
  const out: number[][] = [];
  const rec = (start: number, acc: number[]) => {
    if (acc.length === k) return void out.push([...acc]);
    for (let i = start; i < n; i++) rec(repeat ? i : i + 1, [...acc, i]);
  };
  rec(0, []);
  return out;
}

/** Toutes les façons de choisir au moins un mode (« un ou plusieurs », « n'importe quel nombre »). */
function anyCombos(n: number): number[][] {
  const out: number[][] = [];
  for (let mask = 1; mask < 1 << n; mask++) out.push([...Array(n).keys()].filter((i) => mask & (1 << i)));
  return out;
}

/**
 * Sort à modes : une carte pour chaque façon de choisir les modes (la première est le sort par défaut, les autres sont
 * des modes de lancement). `cost` est le coût imprimé (les modes de lancement le paient comme la carte).
 */
export function modalSpell(opts: {
  cost: string;
  modes: Mode[];
  /** Nombre de modes à choisir ; ou "any" pour un ou plusieurs. */
  pick: number | "any";
  repeat?: boolean;
  instant?: boolean;
  summary: string;
  /** Combinaisons autorisées en plus (si fourni, remplace le calcul automatique). */
  combos?: number[][];
  /** Coût propre à certaines combinaisons (kicker) : renvoie null pour le coût imprimé. */
  costOf?: (combo: number[]) => string | null;
  extra?: Partial<SpellScript>;
}): SpellScript {
  const { modes } = opts;
  const combos = opts.combos ?? (opts.pick === "any" ? anyCombos(modes.length) : modeCombos(modes.length, opts.pick, !!opts.repeat));
  const specsOf = (combo: number[]) => combo.flatMap((m) => modes[m].targets);
  const run =
    (combo: number[]): SpellScript["resolve"] =>
    (ctx) => {
      let at = 0;
      for (const m of combo) {
        const n = modes[m].targets.length;
        modes[m].run(ctx, ctx.targets.slice(at, at + n));
        at += n;
      }
    };
  const checkOf = (combo: number[]): SpellScript["checkTargets"] | undefined =>
    combo.some((m) => modes[m].check)
      ? (db, state, targets) => {
          let at = 0;
          for (const m of combo) {
            const n = modes[m].targets.length;
            const problem = modes[m].check?.(state, db, targets.slice(at, at + n));
            if (problem) return problem;
            at += n;
          }
          return null;
        }
      : undefined;
  const describe = (combo: number[]) => combo.map((m) => modes[m].name).join(" + ");
  return {
    targets: specsOf(combos[0]),
    summary: opts.summary,
    resolve: run(combos[0]),
    ...(checkOf(combos[0]) ? { checkTargets: checkOf(combos[0]) } : {}),
    modal: {
      modes: modes.map((m) => m.name),
      // Bornes d'après les combinaisons : « les deux si… » permet plus que `pick`.
      min: Math.min(...combos.map((c) => c.length)),
      max: Math.max(...combos.map((c) => c.length)),
      repeat: !!opts.repeat,
      entries: combos.map((combo, k) => ({ combo, key: k === 0 ? undefined : `modes${k}` })),
    },
    ...(opts.costOf?.(combos[0]) ? { baseCost: opts.costOf(combos[0])! } : {}),
    alt: combos.slice(1).map((combo, k) => ({
      key: `modes${k + 1}`,
      label: `Modes : ${describe(combo)}`,
      cost: opts.costOf?.(combo) ?? opts.cost,
      targets: specsOf(combo),
      instant: opts.instant,
      resolve: run(combo),
      checkTargets: checkOf(combo),
    })) as AltCost[],
    ...(opts.extra ?? {}),
  };
}

// ───────────────────────── Arrivée en copie d'une créature (clone) ─────────────────────────

/**
 * « Vous pouvez faire arriver cette créature en tant que copie de n'importe quelle créature sur le champ de bataille » :
 * le joueur choisit le modèle (aucun = la carte reste ce qu'elle est). `modify` adapte la copie (type en plus, mot-clé…).
 * Renvoie le script du sort ; les capacités « quand cette créature arrive » de la copie se déclenchent.
 */
export function enterAsCopy(name: string, opts: { includeArtifacts?: boolean; filter(db: CardDb, state: GameState, model: CardInstance, me: CardInstance): boolean; prompt: string; modify?(card: Card, me: CardInstance): void; summary: string }): SpellScript {
  const key = `libClone:${name}`;
  defineChoice(key, (db, state, player, answer, data) => {
    const inst = state.cards[data.iid as string];
    if (!inst) return;
    delete inst.copyPending;
    const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
    if (!model || inst.zone !== "battlefield") return;
    const card = structuredClone(cardData(db, { ...model, animated: undefined }));
    opts.modify?.(card, inst);
    inst.copied = card;
    log(state, `${playerName(state, player)} : ${name} arrive en tant que copie de ${card.name}.`);
    // Les capacités « quand cette créature arrive » de la copie se déclenchent.
    state.events.push({ kind: "etb", iid: inst.iid, player: inst.controller, from: "stack" });
  });
  return {
    targets: [],
    summary: opts.summary,
    resolve: ({ db, state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone !== "battlefield") return;
      const options = state.battlefield.filter((i) => i !== inst.iid && (isCreature(cardData(db, state.cards[i])) || (!!opts.includeArtifacts && isArtifact(cardData(db, state.cards[i])))) && opts.filter(db, state, state.cards[i], inst));
      if (!options.length) return;
      inst.copyPending = true;
      choose(state, controller, opts.prompt, options, 0, 1, key, { iid: inst.iid });
    },
  };
}


// ───────────────────────── Phasage ─────────────────────────

/** Fait passer des permanents hors phase : ils reviennent au dégagement de leur contrôleur. */
export function phaseOut(state: GameState, player: number, iids: string[]) {
  const out = iids.filter((i) => state.battlefield.includes(i));
  if (!out.length) return;
  state.battlefield = state.battlefield.filter((i) => !out.includes(i));
  state.phased.push(...out);
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => !out.includes(a.attacker));
    state.combat.blocks = state.combat.blocks.filter((b) => !out.includes(b.blocker));
  }
  log(state, `${playerName(state, player)} : ${out.map((i) => state.cards[i].name).join(", ")} passe(nt) hors phase.`);
}
