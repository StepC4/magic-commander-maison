// Moteur : aides pour l'interface et l'IA (qui doit agir, coups jouables, plans de paiement).
import type { CardDb } from "../../shared/cards.ts";
import { battlefieldOf, isCreature, cardData, hasKeyword, canBlock } from "../characteristics.ts";
import { payCost } from "../mana.ts";
import { lifeLocked } from "../ops.ts";
import { hasPriority } from "../teams.ts";
import type { GameState, ManaColor } from "../types.ts";
import { landFaces } from "./actions.ts";
import { isSorcerySpeed, landLimit, landSourceOk, revoked, manaOptions, manaQualifies, monumentBonus } from "./lands.ts";
import { playableBy, muldrothaType, paragonFor, type PayOpts, reducedCost, anyTypeForCreatures, spellManaCost, genericAdjustment, coloredReduction, takePhyLife } from "./costs.ts";

// ───────────────────────── Aides pour l'interface ─────────────────────────

export function whoMustAct(state: GameState): number | null {
  if (state.winner !== null) return null;
  return state.pending ? state.pending.player : state.priority;
}

export function playableLands(db: CardDb, state: GameState, player: number): string[] {
  const p = state.players[player];
  if (state.pending || !hasPriority(state, player) || !isSorcerySpeed(state, player) || p.landsPlayed >= landLimit(db, state, player)) return [];
  const exiled = state.players.flatMap((q) => [...q.exile, ...q.graveyard]).filter((iid) => playableBy(state, player, state.cards[iid]) && !state.cards[iid].playable?.spellOnly);
  const extra = [...p.library.slice(0, 1), ...p.graveyard].filter((iid) => landSourceOk(db, state, player, state.cards[iid]));
  return [...p.hand, ...exiled, ...extra].filter((iid) => landFaces(db, state.cards[iid]).length > 0);
}

/** Cartes en exil que ce joueur peut jouer (aventure, Laelia, complot…). */
export function playableExile(state: GameState, player: number, db?: CardDb): string[] {
  return state.players
    .flatMap((q) => [...q.exile, ...q.graveyard])
    .filter((iid) => playableBy(state, player, state.cards[iid], db) || (!!db && (!!muldrothaType(db, state, player, state.cards[iid]) || !!paragonFor(db, state, player, state.cards[iid]))) || (state.cards[iid].foretoldTurn !== undefined && state.cards[iid].owner === player && state.cards[iid].zone === "exile"));
}

export function manaSources(db: CardDb, state: GameState, player: number): { iid: string; colors: ManaColor[] }[] {
  return battlefieldOf(state, player)
    .filter((inst) => !inst.tapped && !(isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")) && !revoked(db, state, inst))
    .map((inst) => ({ iid: inst.iid, colors: [...new Set(manaOptions(db, state, inst).flatMap((a) => a.colors))] }))
    .filter((s) => s.colors.length > 0);
}

export function blockersFor(db: CardDb, state: GameState, player: number, attacker: string): string[] {
  const att = state.cards[attacker];
  return battlefieldOf(state, player)
    .filter((inst) => canBlock(db, state, inst, att))
    .map((i) => i.iid);
}

/**
 * Choisit automatiquement les sources de mana à engager pour payer un coût.
 * Renvoie la liste des engagements, ou null si c'est impossible.
 */
export function planManaPayment(
  db: CardDb,
  state: GameState,
  player: number,
  manaCost: string,
  adjustIn: number,
  opts: PayOpts = {},
): { iid: string; color: ManaColor }[] | null {
  const { cost, adjust } = reducedCost(manaCost, adjustIn, opts.colored);
  anyTypeForCreatures(db, state, player, cost, opts.spell);
  const p = state.players[player];
  const forced = takePhyLife(cost, opts.phyLife);
  if (forced && p.life <= 2 * forced) return null;
  // Sources utilisables : mana réservé seulement s'il sert à ce sort ; celles qui se sacrifient (Trésor, Lotus Bloom) puis celles qui coûtent des PV en dernier.
  const sources = battlefieldOf(state, player)
    .filter((inst) => !inst.tapped && !(isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")) && !revoked(db, state, inst))
    .map((inst) => {
      const abilities = manaOptions(db, state, inst).filter((a) => (!a.only || manaQualifies(db, a.only, opts.spell, opts.abilitySource, opts.abilityX)) && !(a.life && lifeLocked(state, player)));
      return { iid: inst.iid, abilities, colors: [...new Set(abilities.flatMap((a) => a.colors))], life: abilities.every((a) => a.life || a.pain), sac: abilities.every((a) => a.sacrifice) };
    })
    .filter((s) => s.colors.length > 0);
  const plan: { iid: string; color: ManaColor }[] = [];
  const pool = { ...p.manaPool };
  for (const r of p.restricted) if (manaQualifies(db, r.only, opts.spell, opts.abilitySource, opts.abilityX)) pool[r.color] += r.n;
  const used = new Set<string>();
  const monuments = monumentBonus(db, state, player);
  // La source de la capacité ne se paie elle-même qu'en dernier recours (Mishra's Factory engagée ne pourrait plus attaquer).
  // À égalité, on garde les sources des couleurs que demandent les autres cartes de la main
  // (Animar payé avec Volcanic Island plutôt qu'avec Taiga quand des elfes à {G} attendent).
  const demand: Partial<Record<ManaColor, number>> = {};
  for (const iid of p.hand) {
    if (iid === opts.spell?.iid) continue;
    const c = state.cards[iid];
    const mc = c ? (() => { try { return cardData(db, c).manaCost ?? ""; } catch { return ""; } })() : "";
    for (const m of mc.matchAll(/\{([WUBRG])\}/g)) demand[m[1] as ManaColor] = (demand[m[1] as ManaColor] ?? 0) + 1;
  }
  const kept = (s: (typeof sources)[number]) => Math.min(0.9, 0.01 * s.colors.reduce((n, c) => n + (demand[c] ?? 0), 0));
  const rank = (s: (typeof sources)[number]) => s.colors.length + kept(s) + (s.life ? 10 : 0) + (s.sac ? 5 : 0) + (s.iid === opts.abilitySource?.iid ? 100 : 0);
  const take = (color: ManaColor): boolean => {
    const s = sources.filter((s) => !used.has(s.iid) && s.colors.includes(color)).sort((a, b) => rank(a) - rank(b))[0];
    if (!s) return false;
    used.add(s.iid);
    plan.push({ iid: s.iid, color });
    pool[color] += s.abilities.find((a) => a.colors.includes(color))?.amount ?? 1;
    if (color === "C" && !s.sac) pool.C += monuments;
    return true;
  };
  // Chemin augmentant : quand aucune source libre ne donne la couleur, on déplace une source déjà prévue vers une autre couleur
  // (Overgrown Tomb pris pour {G} alors que seule elle donne {B} : un autre terrain prend {G}).
  const amountOf = (s: (typeof sources)[number], color: ManaColor) => s.abilities.find((a) => a.colors.includes(color))?.amount ?? 1;
  const takeByReassign = (color: ManaColor): boolean => {
    const seen = new Set<string>();
    const place = (c: ManaColor): boolean => {
      for (const s of sources) {
        if (seen.has(s.iid) || !s.colors.includes(c)) continue;
        seen.add(s.iid);
        const cur = plan.find((e) => e.iid === s.iid);
        if (!cur) {
          plan.push({ iid: s.iid, color: c });
          used.add(s.iid);
          pool[c] += amountOf(s, c);
          return true;
        }
        const old = cur.color;
        if (old === c || amountOf(s, old) !== 1 || amountOf(s, c) !== 1) continue;
        if (place(old)) {
          cur.color = c;
          pool[c] += 1;
          pool[old] -= 1;
          return true;
        }
      }
      return false;
    };
    return place(color);
  };
  const need: Partial<Record<ManaColor, number>> = { ...cost.colored };
  for (const [color, n] of Object.entries(need) as [ManaColor, number][]) {
    while (pool[color] < n) if (!take(color) && !takeByReassign(color)) return null;
  }
  for (const c of cost.phyrexian) {
    need[c] = (need[c] ?? 0) + 1;
    if (pool[c] < need[c]!) take(c);
  }
  for (const options of cost.hybrid) {
    const colors = options.filter((o) => /^[WUBRGC]$/.test(o)) as ManaColor[];
    if (!colors.some((c) => pool[c] > (need[c] ?? 0)) && !colors.some((c) => take(c)) && !options.includes("2")) return null;
  }
  // {S} : il faut du mana venu de sources neige.
  const snow: Partial<Record<ManaColor, number>> = { ...(p.snowPool ?? {}) };
  const snowIn = () => (Object.keys(pool) as ManaColor[]).reduce((n, c) => n + Math.min(snow[c] ?? 0, pool[c]), 0);
  while (snowIn() < (cost.snow ?? 0)) {
    const s = sources.filter((s) => !used.has(s.iid) && cardData(db, state.cards[s.iid]).typeLine.includes("Snow")).sort((a, b) => rank(a) - rank(b))[0];
    if (!s) return null;
    const color = s.colors[0];
    const before = pool[color];
    take(color);
    snow[color] = (snow[color] ?? 0) + (pool[color] - before);
  }
  const enough = () => payCost(pool, cost, adjust, p.life - 2 * forced, snow) !== null;
  let guard = 0;
  while (!enough() && guard++ < 40) {
    const s = sources
      .filter((s) => !used.has(s.iid))
      .sort((a, b) => (b.colors.includes("C") ? 1 : 0) - (a.colors.includes("C") ? 1 : 0) || rank(a) - rank(b))[0];
    if (!s) return null;
    take(s.colors[0]);
  }
  return enough() ? plan : null;
}

export function planAutoTap(db: CardDb, state: GameState, player: number, iid: string, x = 0, mode?: string, phyLife = 0): { iid: string; color: ManaColor }[] | null {
  const inst = state.cards[iid];
  return planManaPayment(db, state, player, spellManaCost(db, inst, mode), genericAdjustment(db, state, player, inst, x, mode), {
    spell: inst,
    colored: coloredReduction(db, state, player, inst),
    phyLife,
  });
}

/**
 * « Tout engager » : engage chaque permanent qui produit du mana sans coût supplémentaire
 * (ni points de vie, ni sacrifice), en prenant la capacité qui donne le plus de mana.
 * Les couleurs sont réparties en donnant à chaque source la couleur la moins présente.
 */
export function planTapAll(db: CardDb, state: GameState, player: number): { iid: string; color: ManaColor }[] {
  const pool = { ...state.players[player].manaPool };
  const plan: { iid: string; color: ManaColor }[] = [];
  for (const inst of battlefieldOf(state, player)) {
    if (inst.tapped || revoked(db, state, inst)) continue;
    if (isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")) continue;
    const options = manaOptions(db, state, inst).filter((a) => !a.life && !a.sacrifice && a.colors.length > 0);
    if (!options.length) continue;
    const best = options.sort((a, b) => b.amount - a.amount || (a.only ? 1 : 0) - (b.only ? 1 : 0))[0];
    const color = [...best.colors].sort((a, b) => pool[a] - pool[b])[0];
    plan.push({ iid: inst.iid, color });
    if (best.all) for (const c of best.all) pool[c]++;
    else pool[color] += best.amount;
  }
  return plan;
}
