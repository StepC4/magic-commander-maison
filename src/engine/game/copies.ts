// Moteur : nouvelles cibles pour les copies de sorts et de capacités.
import { type CardDb, lookupCard } from "../../shared/cards.ts";
import { scriptFor, defineChoice } from "../cardScripts.ts";
import { playerName, describeTarget, log } from "../ops.ts";
import { targetedEvent } from "../events.ts";
import { possibleTargets } from "../targets.ts";
import type { TargetSpec } from "../targets.ts";
import type { GameState, StackItem, Target, Pending } from "../types.ts";
import { findAlt } from "./costs.ts";
import { stackItemSpecs } from "./stack.ts";

// ───────────────────────── Nouvelles cibles pour les copies ─────────────────────────

/** Indications pour l'IA sur l'effet des copies (ex. Grapeshot : 1 blessure chacune). */
export interface CopyHint {
  damage?: number;
}

/** Les cibles d'une copie : celles du sort ou de la capacité d'origine. */
function copySpecs(db: CardDb, state: GameState, item: StackItem): TargetSpec[] {
  if (item.ability || item.iid) return stackItemSpecs(db, state, item);
  const card = lookupCard(db, item.name);
  const alt = card ? findAlt(db, card, item.data?.castMode as string | undefined) : undefined;
  if (alt) return alt.targets;
  return card ? (scriptFor(db, card).spell?.targets ?? []) : [];
}

/** Nom d'une cible dans un menu : avec les points de vie d'un joueur, le contrôleur d'une carte. */
export function targetChoiceLabel(state: GameState, t: Target): string {
  if (t.kind === "player") return `${playerName(state, t.player)} (${state.players[t.player]?.life ?? 0} PV)`;
  if (t.kind === "ability") return state.stack.find((s) => s.id === t.id)?.label ?? "capacité";
  const inst = state.cards[t.iid];
  if (!inst) return "?";
  return `${inst.name} (${inst.zone === "stack" ? "sort de " : ""}${playerName(state, inst.controller)})`;
}

const sameTarget = (a: Target | undefined, b: Target | undefined) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

function copyOptions(db: CardDb, state: GameState, player: number, item: StackItem, idx: number): Target[] {
  const spec = copySpecs(db, state, item)[idx];
  if (!spec) return [];
  const current = item.targets[idx];
  return possibleTargets(state, db, spec, player, item.source).filter((t) => !sameTarget(t, current));
}

function retarget(state: GameState, item: StackItem, idx: number, t: Target) {
  item.targets[idx] = t;
  item.label = `${item.label.replace(/ → .*$/, "")} → ${item.targets.map((x) => describeTarget(state, x)).join(", ")}`;
  const ev = targetedEvent(item, t);
  if (ev) state.events.push(ev);
}

/**
 * « Vous pouvez choisir de nouvelles cibles pour les copies » (tempête, réplique, Narset's Reversal…).
 * Avec plusieurs copies d'un sort à une cible, une première question permet de tout régler d'un coup
 * (toutes gardent la cible, toutes sur une autre cible) ou de choisir copie par copie.
 */
export function offerNewTargets(db: CardDb, state: GameState, player: number, itemIds: string[], hint: CopyHint = {}) {
  const ids = itemIds.filter((id) => state.stack.some((s) => s.id === id));
  if (!ids.length) return;
  const first = state.stack.find((s) => s.id === ids[0])!;
  if (ids.length > 1 && copySpecs(db, state, first).length === 1) {
    const options = copyOptions(db, state, player, first, 0);
    if (!options.length) return;
    const current = first.targets[0];
    const keep = current ? [`Toutes gardent la cible : ${targetChoiceLabel(state, current)}`] : [];
    const p: Pending = {
      kind: "chooseMode",
      player,
      prompt: `${ids.length} copies de ${first.name} : quelles cibles ?`,
      modes: [...keep, "Choisir la cible de chaque copie", ...options.map((t) => `Toutes sur : ${targetChoiceLabel(state, t)}`)],
      key: "copyTargetsAll",
      data: { ids, options, keep: keep.length, hint },
    };
    if (state.pending) state.queue.push(p);
    else state.pending = p;
    return;
  }
  askCopyTarget(db, state, player, ids, 0, 0, hint);
}

/** Question suivante « copie par copie » (copie `pos`, cible `idx`), en sautant celles sans autre cible possible. */
function askCopyTarget(db: CardDb, state: GameState, player: number, ids: string[], pos: number, idx: number, hint: CopyHint) {
  for (; pos < ids.length; pos++, idx = 0) {
    const item = state.stack.find((s) => s.id === ids[pos]);
    if (!item) continue;
    const specs = copySpecs(db, state, item);
    for (; idx < specs.length; idx++) {
      const options = copyOptions(db, state, player, item, idx);
      if (!options.length) continue;
      const current = item.targets[idx];
      const keep = current ? [`Garder la cible : ${targetChoiceLabel(state, current)}`] : [];
      const rest = ids.length - pos - 1;
      const stop = rest > 0 && current ? [`Garder la cible pour celle-ci et les ${rest} suivante${rest > 1 ? "s" : ""}`] : [];
      const which = ids.length > 1 ? ` (copie ${pos + 1}/${ids.length})` : "";
      const what = specs.length > 1 ? ` — ${specs[idx].label.replace(/^Cible : /, "")}` : "";
      const p: Pending = {
        kind: "chooseMode",
        player,
        prompt: `${item.label}${which}${what} : choisir une nouvelle cible ?`,
        modes: [...keep, ...options.map((t) => targetChoiceLabel(state, t)), ...stop],
        key: "newTarget",
        data: { ids, pos, idx, options, keep: keep.length, stop: stop.length, hint },
      };
      if (state.pending) state.queue.push(p);
      else state.pending = p;
      return;
    }
  }
}

defineChoice("copyTargetsAll", (db, state, player, answer, data) => {
  const ids = data.ids as string[];
  const keep = data.keep as number;
  const mode = answer.mode ?? 0;
  if (mode < keep) {
    log(state, `Les copies gardent leur cible.`);
    return;
  }
  if (mode === keep) {
    askCopyTarget(db, state, player, ids, 0, 0, (data.hint ?? {}) as CopyHint);
    return;
  }
  const t = (data.options as Target[])[mode - keep - 1];
  if (!t) return;
  let name = "";
  for (const id of ids) {
    const item = state.stack.find((s) => s.id === id);
    if (!item) continue;
    retarget(state, item, 0, t);
    name = item.name;
  }
  log(state, `Nouvelle cible pour les copies de ${name} : ${describeTarget(state, t)}.`);
});

defineChoice("newTarget", (db, state, player, answer, data) => {
  const ids = (data.ids as string[] | undefined) ?? [data.item as string];
  const pos = (data.pos as number | undefined) ?? 0;
  const idx = (data.idx as number) ?? 0;
  const keep = data.keep as number;
  const options = data.options as Target[];
  const mode = answer.mode ?? 0;
  // « Garder la cible pour celle-ci et les suivantes » : on s'arrête là.
  if ((data.stop as number | undefined) && mode >= keep + options.length) return;
  const item = state.stack.find((s) => s.id === ids[pos]);
  const t = mode >= keep ? options[mode - keep] : undefined;
  if (item && t) {
    retarget(state, item, idx, t);
    log(state, `Nouvelle cible pour ${item.name} : ${describeTarget(state, t)}.`);
  }
  askCopyTarget(db, state, player, ids, pos, idx + 1, (data.hint ?? {}) as CopyHint);
});
