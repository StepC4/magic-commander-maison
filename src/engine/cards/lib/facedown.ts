// Bibliothèque commune : créatures face cachée (métamorphose, manifestation, manifestation dread).
// Une créature face cachée est une 2/2 sans nom ni capacités (cardData la renvoie telle quelle, voir characteristics.ts).
// On peut la retourner face visible en payant son coût (action spéciale) : métamorphose = coût de métamorphose,
// carte de créature manifestée = son coût de mana.
import type { CardDb } from "../../../shared/cards.ts";
import { lookupCard } from "../../../shared/cards.ts";
import { defineChoice, defineEmblemAbility, scriptFor, type AltCost, type SpellScript } from "../../cardScripts.ts";
import { isCreature } from "../../characteristics.ts";
import { addCounters, log, moveCard, playerName } from "../../ops.ts";
import type { CardInstance, GameState } from "../../types.ts";
import { alive, choose } from "./base.ts";

/** Retourne une créature face visible. */
export function turnFaceUp(db: CardDb, state: GameState, inst: CardInstance | null | undefined) {
  if (!inst?.faceDown || inst.zone !== "battlefield") return;
  delete inst.faceDown;
  log(state, `${inst.name} est retournée face visible.`);
  const card = lookupCard(db, inst.name);
  if (card) scriptFor(db, card).turnedUp?.(db, state, inst);
}

defineEmblemAbility("faceUp", {
  appliesTo: (_db, _s, inst) => !!inst.faceDown?.cost,
  ability: {
    label: "Retourner face visible",
    cost: { mana: "{0}" },
    costFor: (_db, _s, inst) => ({ mana: inst.faceDown?.cost ?? "{0}" }),
    immediate: true,
    resolve: ({ db, state, source }) => turnFaceUp(db, state, source),
  },
});

/** Met une carte face cachée sur le champ de bataille (manifestation). Renvoie la carte, ou null. */
export function manifest(db: CardDb, state: GameState, player: number, iid: string): CardInstance | null {
  const before = state.cards[iid];
  if (!before) return null;
  const real = lookupCard(db, before.name);
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return null;
  inst.controller = player;
  // Une carte de créature manifestée peut être retournée pour son coût de mana.
  inst.faceDown = { cost: real && isCreature(real) && real.manaCost ? real.manaCost.split(" // ")[0] : undefined };
  log(state, `${playerName(state, player)} manifeste une carte face cachée (une créature 2/2).`);
  return inst;
}

/** Manifestation dread : regarde les deux cartes du dessus, en manifeste une et met l'autre au cimetière. */
export function manifestDread(state: GameState, player: number, then: { times?: number; counters?: number; made?: string[] } = {}): void {
  const top = state.players[player].library.slice(0, 2);
  if (!top.length) return afterDread(state, player, then);
  choose(state, player, "Manifestation dread : choisis la carte qui arrive face cachée (l'autre va au cimetière).", top, 1, 1, "manifestDread", { top, then });
}

function afterDread(state: GameState, player: number, then: { times?: number; counters?: number; made?: string[] }): void {
  const left = (then.times ?? 1) - 1;
  if (left > 0) return manifestDread(state, player, { ...then, times: left });
  if (then.counters) for (const iid of then.made ?? []) if (alive(state, iid)) addCounters(state, iid, "+1/+1", then.counters);
}

defineChoice("manifestDread", (db, state, player, answer, data) => {
  const top = data.top as string[];
  const then = data.then as { times?: number; counters?: number; made?: string[] };
  const pick = answer.iids?.[0] ?? top[0];
  const made = [...(then.made ?? [])];
  for (const iid of top) {
    if (state.cards[iid]?.zone !== "library") continue;
    if (iid === pick) {
      const inst = manifest(db, state, player, iid);
      if (inst) made.push(inst.iid);
    } else moveCard(state, iid, "graveyard");
  }
  afterDread(state, player, { ...then, made });
});

/** Métamorphose {cost} : se lance face cachée pour {3} ; se retourne en payant `cost`. */
export function morphSpell(cost: string, summary: string, resolve?: SpellScript["resolve"]): SpellScript {
  const alt: AltCost = { key: "morph", label: "Métamorphose : face cachée pour {3}", cost: "{3}", targets: [], available: (_db, _s, _p, inst) => inst.zone === "hand" };
  return {
    targets: [],
    summary,
    alt: [alt],
    resolve: (ctx) => {
      const inst = ctx.item.iid ? ctx.state.cards[ctx.item.iid] : undefined;
      if (inst?.zone === "battlefield" && inst.castMode === "morph") {
        inst.faceDown = { cost };
        log(ctx.state, `${playerName(ctx.state, ctx.controller)} fait arriver une créature face cachée (métamorphose).`);
        return;
      }
      resolve?.(ctx);
    },
  };
}
