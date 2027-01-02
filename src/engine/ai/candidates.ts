// IA : coups candidats (sorts, capacités, mana disponible).
import { isActive, sameTeam, isOpponent } from "../teams.ts";
import type { CardDb, Card } from "../../shared/cards.ts";
import { toughness, battlefieldOf, isCreature, cardData, isLand, hasKeyword, power } from "../characteristics.ts";
import { planAutoTap, abilityList, cannotActivate, manaOptions, planManaPayment, altModes, playableExile, canAttack, canCastNow, spellManaCost, additionalCost, stackItemSpecs } from "../game.ts";
import { costOf, scriptFor, type AbilityCost } from "../cardScripts.ts";
import { parseCost } from "../mana.ts";
import { type TargetSpec, possibleTargets } from "../targets.ts";
import { saiForbidden } from "../aiSai.ts";
import { storageBoosts, counterSources } from "../aiVorel.ts";
import { comboHold } from "../aiCombo.ts";
import { chainHold } from "../aiChain.ts";
import type { Action, GameState, Target, ManaColor, CardInstance } from "../types.ts";
import { safe, permanentValue } from "./evaluate.ts";
import { hasComboPartner } from "./combos.ts";
import { valueAnywhere, biteSource, removalFactor, sourceText, HARMFUL, quickTargetScore, pendingCost } from "./quick.ts";
import { tryActions } from "./simulate.ts";

// ───────────────────────── Coups candidats ─────────────────────────

export interface Candidate {
  label: string;
  actions: Action[];
  /** Capacité activée : il faut un gain net pour la jouer. */
  ability?: boolean;
  /**
   * Capacité à garder pour le dernier moment : à vitesse d'éphémère, elle engage ou sacrifie une de nos créatures
   * (on perdrait un bloqueur) ou sacrifie son permanent (bibelot, Sakura-Tribe Elder). Le meilleur moment est la fin
   * du tour du joueur qui nous précède : la créature se dégage aussitôt, et la carte piochée arrive à notre entretien.
   */
  lastMoment?: boolean;
  /** La capacité engage la créature qui la porte ({T}) : elle ne pourrait plus attaquer ni bloquer. */
  tapsCreature?: boolean;
  /**
   * Capacité à vitesse d'éphémère payée seulement en mana (Bristly Bill qui double les marqueurs, The Ozolith, Adaptation…) :
   * pendant son propre tour, le mana sert d'abord aux cartes de la main ; elle se joue avec le mana qui reste,
   * au mieux à la fin du tour du joueur qui nous précède (les terrains se dégagent aussitôt).
   */
  deferrable?: boolean;
}

/** Choix des cartes à payer en coût supplémentaire : les moins précieuses. */
function cheapest(db: CardDb, s: GameState, iids: string[], n: number): string[] | null {
  if (iids.length < n) return null;
  // Jamais une pièce de combo dont on a le partenaire (défausse pour Survival of the Fittest…), sauf s'il le faut.
  const cost = (iid: string) => valueAnywhere(db, s, iid) + (hasComboPartner(s, s.cards[iid]?.controller ?? s.cards[iid]?.owner ?? 0, iid) ? 20 : 0);
  return [...iids].sort((a, b) => cost(a) - cost(b)).slice(0, n);
}

/** Effets qui font du tort au joueur ciblé (meule, défausse, perte de PV, sacrifice). */
const HURTS_PLAYER = /target player (mills|discards|loses|sacrifices)/i;

/** Cibles possibles d'un sort ou d'une capacité, élaguées aux plus intéressantes. */
export function targetOptions(db: CardDb, s: GameState, me: number, specs: TargetSpec[], sourceIid: string | undefined, limit = 10): Target[][] {
  if (!specs.length) return [[]];
  const text = sourceText(db, s, sourceIid);
  const harmful = HARMFUL.test(text);
  const perSpec = specs.map((spec) => {
    let all = safe(() => possibleTargets(s, db, spec, me, sourceIid), [] as Target[]);
    // Sinner's Judgment : le joueur enchanté perd la partie, jamais soi-même.
    if (sourceIid && s.cards[sourceIid]?.name.startsWith("Faithbound Judge")) all = all.filter((t) => t.kind !== "player" || isOpponent(s, me, t.player));
    // Troll à deux têtes : jamais son coéquipier pour « target player mills / discards… » s'il y a un adversaire à viser.
    if (HURTS_PLAYER.test(text) && all.some((t) => t.kind === "player" && isOpponent(s, me, t.player))) all = all.filter((t) => t.kind !== "player" || t.player === me || isOpponent(s, me, t.player));
    // On garde les meilleures dans les deux sens (nuisible / bénéfique) : la simulation tranchera.
    const reserve = pendingCost(db, s, sourceIid);
    const bite = biteSource(spec, text);
    const ranked = (dir: boolean) => all.map((t) => ({ t, v: bite && dir && t.kind === "card" ? safe(() => power(db, s, s.cards[t.iid]), 0) : quickTargetScore(db, s, me, t, dir, reserve) * (dir ? removalFactor(db, s, me, text, t) : 1) })).sort((x, y) => y.v - x.v).map((x) => x.t);
    const a = ranked(harmful).slice(0, 5);
    const b = ranked(!harmful).slice(0, 2);
    const seen = new Set<string>();
    return [...a, ...b].filter((t) => {
      const k = t.kind === "player" ? `p${t.player}` : t.iid;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  });
  if (perSpec.some((o) => !o.length)) return [];
  // Deux cibles : les meilleures paires d'abord. Sinon la limite s'arrêtait à la première créature, avec chaque cible adverse.
  if (perSpec.length === 2) {
    const id = (t: Target) => (t.kind === "player" ? `p${t.player}` : t.iid);
    const pairs = perSpec[0].flatMap((a, i) => perSpec[1].map((b, j) => ({ a, b, rank: i + j })));
    const distinct = pairs.filter((p) => id(p.a) !== id(p.b));
    return (distinct.length ? distinct : pairs).sort((x, y) => x.rank - y.rank).slice(0, limit).map((p) => [p.a, p.b]);
  }
  // Produit cartésien limité, sans cibler deux fois la même chose.
  let combos: Target[][] = [[]];
  for (const opts of perSpec) {
    const next: Target[][] = [];
    for (const c of combos) for (const t of opts) {
      const k = t.kind === "player" ? `p${t.player}` : t.iid;
      if (c.some((o) => (o.kind === "player" ? `p${o.player}` : o.iid) === k) && opts.length > 1) continue;
      next.push([...c, t]);
      if (next.length >= limit) break;
    }
    combos = next.slice(0, limit);
  }
  return combos;
}

/** Plus grande valeur de X qu'on peut payer. */
function maxX(db: CardDb, s: GameState, me: number, iid: string, mode?: string): number {
  const sources = battlefieldOf(s, me).filter((i) => !i.tapped).length + Object.values(s.players[me].manaPool).reduce((a, b) => a + b, 0) + s.players[me].restricted.reduce((a, r) => a + r.n, 0);
  for (let x = Math.min(sources, 20); x >= 1; x--) if (planAutoTap(db, s, me, iid, x, mode)) return x;
  return 0;
}

/**
 * Mana supplémentaire tiré des capacités de mana qui engagent d'autres permanents
 * (Urza : « engager un artefact dégagé : ajouter {U} »). Le moteur ne les compte pas dans
 * le paiement automatique : on prépare des états avec 1, 2, 3… mana de plus dans la réserve.
 * On engage d'abord les artefacts inutiles (ni mana, ni créature), puis les plus petites créatures.
 */
export interface ManaBoost {
  pre: Action[];
  state: GameState;
}

export function manaBoosts(db: CardDb, s: GameState, me: number, limit = 16): ManaBoost[] {
  const out: ManaBoost[] = [{ pre: [], state: s }];
  let t = s;
  let pre: Action[] = [];
  for (let k = 0; k < limit; k++) {
    let step: Action | null = null;
    for (const inst of battlefieldOf(t, me)) {
      const list = safe(() => abilityList(db, t, inst), []);
      for (let index = 0; index < list.length && !step; index++) {
        const ab = list[index].ab;
        if (!ab.isMana) continue;
        const cost = safe(() => costOf(db, t, ab, inst), undefined);
        if (!cost?.tapCreatures || cost.mana || cost.life || cost.sacrifice || cost.sacrificeSelf) continue;
        if (safe(() => cannotActivate(db, t, me, inst, index), "x") !== null) continue;
        const options = battlefieldOf(t, me)
          .filter((i) => !i.tapped && i.iid !== inst.iid && safe(() => cost.tapCreatures!.filter(db, t, i, inst), false))
          // Les artefacts qui produisent eux-mêmes du mana servent au paiement normal.
          .filter((i) => !safe(() => manaOptions(db, t, i).length > 0, false))
          .sort((a, b) => {
            const ca = safe(() => isCreature(cardData(db, a)), false) ? 1 : 0;
            const cb = safe(() => isCreature(cardData(db, b)), false) ? 1 : 0;
            return ca - cb || permanentValue(db, t, a) - permanentValue(db, t, b);
          });
        if (options.length < cost.tapCreatures.n) continue;
        step = { type: "activate", player: me, iid: inst.iid, ability: index, costChoices: options.slice(0, cost.tapCreatures.n).map((i) => i.iid) };
      }
      if (step) break;
    }
    if (!step) break;
    const next = tryActions(db, t, [step]);
    if (!next) break;
    t = next;
    pre = [...pre, step];
    out.push({ pre, state: t });
  }
  // Signets et terrains filtres (Izzet Signet, Cascade Bluffs…) : « {1}, {T} : ajouter deux manas ».
  const filters = safe(() => filterBoosts(db, t, pre, me), []);
  out.push(...filters);
  if (filters.length) ({ state: t, pre } = filters[filters.length - 1]);
  // Terrains de stockage (Rushwood Grove…) : retirer des marqueurs pour du mana, le moins possible d'abord.
  out.push(...safe(() => storageBoosts(db, t, pre, me), []));
  return out;
}

/** Couleurs demandées par les cartes en main (pour choisir quel mana un filtre produit). */
function handColorDemand(db: CardDb, s: GameState, me: number): Partial<Record<ManaColor, number>> {
  const demand: Partial<Record<ManaColor, number>> = {};
  for (const iid of [...s.players[me].hand, ...s.players[me].command]) {
    const mc = safe(() => cardData(db, s.cards[iid]).manaCost ?? "", "");
    for (const m of mc.matchAll(/\{([WUBRG])(?:\/[WUBRGP])?\}/g)) demand[m[1] as ManaColor] = (demand[m[1] as ManaColor] ?? 0) + 1;
  }
  return demand;
}

/**
 * Capacités de mana qui coûtent du mana en plus de {T} : Signets ({1}, {T} : ajouter {U}{R}) et terrains filtres
 * (Cascade Bluffs, Flooded Grove, Rugged Prairie : {U/R}, {T} : ajouter {U}{U}, {U}{R} ou {R}{R}).
 * Le paiement automatique ne sait engager que des sources « {T} : ajouter », donc ces cartes restaient inutilisées.
 * On prépare, à la suite, un état par activation possible : on paie le coût du filtre avec les autres sources,
 * puis on l'active. Chaque filtre donne un état par choix de couleurs ; on enchaîne avec celui qui sert le mieux la main.
 */
export function filterBoosts(db: CardDb, start: GameState, pre: Action[], me: number): ManaBoost[] {
  const out: ManaBoost[] = [];
  const demand = handColorDemand(db, start, me);
  let t = start;
  let done = pre;
  for (const inst of battlefieldOf(start, me)) {
    if (inst.tapped) continue;
    const list = safe(() => abilityList(db, t, inst), []);
    let best: { boost: ManaBoost; score: number } | null = null;
    for (let index = 0; index < list.length; index++) {
      const ab = list[index].ab;
      if (!ab.isMana) continue;
      const cost = safe(() => costOf(db, t, ab, inst), undefined);
      if (!cost?.tap || !cost.mana || cost.life || cost.sacrifice || cost.sacrificeSelf || cost.tapCreatures || cost.discard || cost.removeCounters || cost.putCounter || cost.exileSelf) continue;
      if (safe(() => cannotActivate(db, t, me, inst, index), "x") !== null) continue;
      const taps = safe(() => planManaPayment(db, t, me, cost.mana!, 0, { abilitySource: inst }), null);
      if (!taps || taps.some((m) => m.iid === inst.iid)) continue;
      const steps: Action[] = [
        ...taps.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })),
        { type: "activate", player: me, iid: inst.iid, ability: index, x: 0, targets: [] },
      ];
      const first = tryActions(db, t, steps);
      if (!first) continue;
      // Mana d'une couleur au choix (Arcum's Astrolabe, Prismatic Lens) : un état par couleur.
      const ask = first.pending;
      const choices: { extra: Action[]; state: GameState }[] =
        ask?.kind === "chooseMode" && ask.player === me && ask.key === "addManaColor"
          ? ask.modes.flatMap((_, mode) => {
              const extra: Action[] = [{ type: "choose", player: me, mode } as Action];
              const st = tryActions(db, first, extra);
              return st && !st.pending ? [{ extra, state: st }] : [];
            })
          : first.pending
            ? []
            : [{ extra: [], state: first }];
      for (const { extra, state: next } of choices) {
        const boost = { pre: [...done, ...steps, ...extra], state: next };
        out.push(boost);
        const before = t.players[me].manaPool;
        const after = next.players[me].manaPool;
        const score = (Object.keys(after) as ManaColor[]).reduce((n, c) => n + Math.max(0, after[c] - before[c]) * (demand[c] ?? 0), 0);
        if (!best || score > best.score) best = { boost, score };
      }
    }
    if (best) {
      t = best.boost.state;
      done = best.boost.pre;
    }
  }
  return out;
}

/**
 * Convocation et improvisation : capacités de mana d'une carte en main (« engager une créature / un artefact
 * pour payer {1} »), réservées à ce sort (Chief Engineer, Chord of Calling, Whir of Invention, Kappa Cannoneer…).
 * Pour chaque état de départ, on ajoute 1, 2, 3… permanents engagés. Les artefacts « gratuits » (ni créature,
 * ni source de mana, ni capacité {T}) passent avant les terrains ; les créatures seulement s'il en faut.
 */
export function handTapBoosts(db: CardDb, s: GameState, me: number, iid: string, base: ManaBoost[]): ManaBoost[] {
  const inst = s.cards[iid];
  if (!inst || inst.zone !== "hand") return base;
  const list = safe(() => abilityList(db, s, inst), []);
  const index = list.findIndex(({ ab }) => ab.isMana && ab.zone === "hand" && !!safe(() => costOf(db, s, ab, inst), undefined)?.tapCreatures);
  if (index < 0) return base;
  const card = safe(() => cardData(db, inst), undefined as Card | undefined);
  if (!card) return base;
  const cmc = Math.max(card.cmc ?? 0, safe(() => parseCost(card.manaCost ?? "").generic, 0));
  const hasX = safe(() => parseCost(card.manaCost ?? "").x > 0, false);
  const max = hasX ? 10 : cmc;
  if (max <= 0) return base;
  const tapAbility = (t: GameState, i: CardInstance) => safe(() => abilityList(db, t, i).some(({ ab }) => !ab.isMana && !!costOf(db, t, ab, i)?.tap), false);
  const free = (t: GameState, i: CardInstance) => !safe(() => isCreature(cardData(db, i)), false) && !tapAbility(t, i);
  const extend = (b: ManaBoost): ManaBoost[] => {
    const steps: ManaBoost[] = [];
    let t = b.state;
    let pre = b.pre;
    for (let k = 0; k < max; k++) {
      const ab = safe(() => abilityList(db, t, t.cards[iid]), [])[index]?.ab;
      const cost = ab && safe(() => costOf(db, t, ab, t.cards[iid]), undefined);
      if (!cost?.tapCreatures) break;
      const pick = battlefieldOf(t, me)
        .filter((i) => !i.tapped && safe(() => cost.tapCreatures!.filter(db, t, i), false))
        // Les sources de mana servent déjà au paiement normal.
        .filter((i) => !safe(() => manaOptions(db, t, i).length > 0, false))
        .sort((a, c) => (free(t, a) ? 0 : 1) - (free(t, c) ? 0 : 1) || (tapAbility(t, a) ? 1 : 0) - (tapAbility(t, c) ? 1 : 0) || permanentValue(db, t, a) - permanentValue(db, t, c))[0];
      if (!pick) break;
      const step: Action = { type: "activate", player: me, iid, ability: index, costChoices: [pick.iid] };
      const next = tryActions(db, t, [step]);
      if (!next) break;
      t = next;
      pre = [...pre, step];
      steps.push({ pre, state: t, free: free(b.state, pick) } as ManaBoost & { free: boolean });
    }
    // D'abord tous les permanents gratuits (on garde les terrains), puis le moins de créatures possible.
    const nFree = (steps as (ManaBoost & { free: boolean })[]).filter((x) => x.free).length;
    return nFree > 0 && !hasX ? [steps[nFree - 1], b, ...steps.slice(nFree)] : [b, ...steps];
  };
  const last = base.length > 1 ? [base[base.length - 1]] : [];
  return [...extend(base[0]), ...base.slice(1, -1), ...last.flatMap(extend)];
}

/** Paie avec le moins de mana supplémentaire possible : renvoie les actions de mana, ou null. */
function payWith(boosts: ManaBoost[], plan: (t: GameState) => Action[] | null): Action[] | null {
  for (const b of boosts) {
    const taps = safe(() => plan(b.state), null);
    if (taps) return [...b.pre, ...taps];
  }
  return null;
}

/** Nombre de fois où le joueur a lancé ce sort pendant le tour (d'après le journal). */
function castsThisTurn(s: GameState, me: number, name: string): number {
  const who = `${s.players[me].name} lance ${name}`;
  let n = 0;
  for (let i = s.log.length - 1; i >= 0 && s.log[i].turn === s.turn; i--) if (s.log[i].text.startsWith(who)) n++;
  return n;
}

export function castCandidates(db: CardDb, s: GameState, me: number, instantOnly: boolean, boosts: ManaBoost[] = [{ pre: [], state: s }]): Candidate[] {
  const p = s.players[me];
  const out: Candidate[] = [];
  const seenNames = new Set<string>();
  // Dessus de la bibliothèque : seulement s'il peut être lancé de là (Bolas's Citadel, Realmwalker…), vérifié par canCastNow.
  // Cimetières : flashback, Past in Flames, emblème de Jaya, The Great Work (les modes « depuis le cimetière »).
  const yards = s.players.flatMap((q) => q.graveyard).filter((iid) => s.cards[iid] && safe(() => altModes(db, s, me, s.cards[iid]).some((a) => a.fromGraveyard), false));
  for (const iid of [...new Set([...p.hand, ...p.command, ...playableExile(s, me, db), ...p.library.slice(0, 1), ...yards])]) {
    const inst = s.cards[iid];
    if (!inst) continue;
    const card = safe(() => cardData(db, inst), undefined as Card | undefined);
    if (!card || (isLand(card) && !card.faces)) continue;
    // Pièce de combo gardée pour le combo (Ancestral Statue avant qu'Animar ait ses marqueurs, Walking Ballista…).
    if (safe(() => comboHold(db, s, me, iid), false)) continue;
    // Petit sort qui attend son commandant moteur (Ornithopter avant Sai, un elfe avant Animar).
    if (safe(() => chainHold(db, s, me, iid), false)) continue;
    // Garde-fou : un même sort relancé sans fin dans le tour (boucle gratuite qui ne mène nulle part).
    if (castsThisTurn(s, me, inst.name) >= 12) continue;
    // Maximum Carnage force aussi nos propres créatures à attaquer ce tour-ci : on le garde pour après le combat.
    // Final Fortune : on perd à la fin du tour supplémentaire ; seulement pour achever le dernier adversaire.
    if (inst.name === "Final Fortune") {
      const foes = s.players.filter((q) => !q.lost && !sameTeam(s, q.id, me));
      const force = battlefieldOf(s, me).filter((c) => safe(() => isCreature(cardData(db, c)), false)).reduce((n, c) => n + safe(() => power(db, s, c), 0), 0);
      if (foes.length !== 1 || force < foes[0].life) continue;
    }
    if (inst.name === "Maximum Carnage" && isActive(s, me) && s.step === "main1" && battlefieldOf(s, me).some((c) => safe(() => canAttack(db, s, c), false))) continue;
    const modes: (string | undefined)[] = [undefined, ...safe(() => altModes(db, s, me, inst).map((a) => a.key), [] as string[])];
    for (const mode of modes) {
      if (!safe(() => canCastNow(db, s, me, inst, mode), false)) continue;
      if (instantOnly && !/Instant/.test(card.typeLine) && !safe(() => hasKeyword(db, s, inst, "Flash"), false) && !card.keywords.includes("Flash")) continue;
      // Deux exemplaires identiques : on n'en essaie qu'un.
      const key = `${inst.name}|${mode ?? ""}|${inst.zone}`;
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      const cost = safe(() => spellManaCost(db, inst, mode), "");
      const hasX = safe(() => parseCost(cost).x > 0, false);
      const spellBoosts = safe(() => handTapBoosts(db, s, me, iid, boosts), boosts);
      let x = hasX ? Math.max(...spellBoosts.map((b) => maxX(db, b.state, me, iid, mode))) : 0;
      // Stargaze fait perdre X PV et pioche 2X cartes : l'IA garde de la marge. Mind into Matter : pas plus que la bibliothèque.
      if (inst.name === "Stargaze") x = Math.min(x, p.life - 6, Math.floor(p.library.length / 2) - 2);
      if (inst.name === "Mind into Matter") x = Math.min(x, p.library.length - 3);
      if (hasX && x <= 0) continue;
      // Blight X (Soul Immolation) : X marqueurs -1/-1 sur sa créature la plus robuste, qui doit survivre.
      const blight = !mode && safe(() => !!scriptFor(db, card).spell?.blightX, false);
      let blightPick: string | undefined;
      if (blight) {
        const mine = battlefieldOf(s, me).filter((c) => safe(() => isCreature(cardData(db, c)), false));
        const best = mine.sort((u, v) => safe(() => toughness(db, s, v) - toughness(db, s, u), 0))[0];
        x = best ? Math.min(safe(() => toughness(db, s, best), 0) - 1, 6) : 0;
        if (x < 2) continue;
        blightPick = best.iid;
      }
      const taps = payWith(spellBoosts, (t) => planAutoTap(db, t, me, iid, x, mode)?.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })) ?? null);
      if (!taps) continue;
      let costChoices: string[] | undefined;
      const extra = safe(() => additionalCost(db, inst, mode), undefined);
      if (extra) {
        const pool = extra.zone === "hand" ? p.hand : battlefieldOf(s, me).map((i) => i.iid);
        const ok = pool.filter((c) => c !== iid && safe(() => extra.filter(db, s, s.cards[c], inst), false));
        const pick = blightPick && ok.includes(blightPick) ? [blightPick] : cheapest(db, s, ok, extra.count ?? 1);
        if (!pick) continue;
        costChoices = pick;
      }
      const script = safe(() => stackItemSpecs(db, { ...s, cards: { ...s.cards, [iid]: { ...inst, castMode: mode } } }, { id: "", iid, name: "", controller: me, targets: [], x, label: "" }), [] as TargetSpec[]);
      for (const targets of targetOptions(db, s, me, script, iid)) {
        out.push({
          label: `${inst.name}${mode ? ` (${mode})` : ""}`,
          actions: [...taps, { type: "cast", player: me, iid, x, targets, mode, costChoices }],
        });
      }
    }
  }
  return out;
}

/** Lancer une carte pendant la résolution d'une capacité (Conduit of Worlds) : les façons de la payer et de la cibler, la plus grosse valeur de X. */
export function castNowCandidates(db: CardDb, s: GameState, me: number, iid: string): Action[][] {
  const inst = s.cards[iid];
  if (!inst || !safe(() => canCastNow(db, s, me, inst), false)) return [];
  const cost = safe(() => spellManaCost(db, inst), "");
  const hasX = safe(() => parseCost(cost).x > 0, false);
  const x = hasX ? maxX(db, s, me, iid) : 0;
  if (hasX && x <= 0) return [];
  const taps = planAutoTap(db, s, me, iid, x)?.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color }));
  if (!taps) return [];
  const specs = safe(() => stackItemSpecs(db, s, { id: "", iid, name: "", controller: me, targets: [], x, label: "" }), [] as TargetSpec[]);
  return targetOptions(db, s, me, specs, iid).map((targets) => [...taps, { type: "cast", player: me, iid, x, targets }]);
}

/** Capacité d'un terrain qui le transforme lui-même en créature (Mishra's Factory, Inkmoth Nexus, Mutavault…). */
function landAnimation(db: CardDb, s: GameState, inst: CardInstance, label: string): boolean {
  if (inst.zone !== "battlefield" || !/devient (un|une) /.test(label) || /un terrain|une de tes|une autre|un permanent|une créature devient|copie/.test(label)) return false;
  return safe(() => isLand(cardData(db, inst)), false) && !safe(() => isCreature(cardData(db, inst)), false);
}

/**
 * Animer un terrain dégagé ne sert qu'à attaquer (phase principale 1 de son tour, terrain là depuis le début du tour)
 * ou à bloquer (quand on est attaqué). Sinon on paie du mana pour rien.
 */
function animationUseful(s: GameState, me: number, inst: CardInstance): boolean {
  // Engagé, il ne pourrait ni attaquer ni bloquer.
  if (inst.tapped) return false;
  if (isActive(s, me)) return s.step === "main1" && !inst.sick;
  return s.step === "declareAttackers" && !!s.combat?.attacks.some((a) => sameTeam(s, a.defender, me));
}

/** Capacité qui ne coûte rien : ni mana, ni engagement, ni sacrifice, ni défausse, ni marqueurs, ni points de vie. */
function freeAbility(c: AbilityCost | undefined): boolean {
  if (!c) return true;
  const mana = !!c.mana && !/^(\{0\})?$/.test(c.mana.trim());
  return !mana && !c.tap && !c.life && !c.sacrificeSelf && !c.loyalty && !c.removeCounters && !c.putCounter && !c.sacrifice && !c.discard && !c.exileSelf && !c.discardSelf && !c.discardHand && !c.removeCounterFrom && !c.exileFromGraveyard && !c.tapCreatures;
}

export function abilityCandidates(db: CardDb, s: GameState, me: number, instantOnly: boolean, boosts: ManaBoost[] = [{ pre: [], state: s }]): Candidate[] {
  const p = s.players[me];
  const out: Candidate[] = [];
  // Capacités que n'importe quel joueur peut activer (Xantcha) : aussi sur les permanents des autres.
  const shared = s.battlefield.map((i) => s.cards[i]).filter((c) => c && c.controller !== me && safe(() => abilityList(db, s, c).some(({ ab }) => ab.anyPlayer), false));
  const pool = [...battlefieldOf(s, me), ...shared, ...p.hand.map((i) => s.cards[i]), ...p.graveyard.map((i) => s.cards[i]), ...p.command.map((i) => s.cards[i])].filter(Boolean);
  for (const inst of pool) {
    const list = safe(() => abilityList(db, s, inst), []);
    list.forEach(({ ab }, index) => {
      if (ab.isMana) return;
      if (instantOnly && ab.sorcery) return;
      // Le moteur compte les activations du tour sous « a<index> ».
      const used = inst.activations[`a${index}`] ?? 0;
      // Équipement : une seule fois par tour par l'IA (sinon va-et-vient sans fin avec un équipement à {0}).
      const equip = ab.label.startsWith("Équiper");
      if (equip && used >= 1) return;
      // Garde-fou : une capacité gratuite (sans mana, sans engager, sans rien sacrifier) pas plus de 8 fois par tour.
      // Les capacités qui coûtent quelque chose ne sont pas limitées : les boucles de combo (Sliver Queen…) en ont besoin.
      if (used >= 8 && freeAbility(ab.cost)) return;
      // « Sacrifiez X » (Chatterfang + Pitiless Plunderer : boucle sans fin de Trésors) : douze fois par tour au plus.
      if (used >= 12 && typeof ab.cost !== "function" && ab.cost.sacrifice?.any) return;
      if (landAnimation(db, s, inst, ab.label) && !animationUseful(s, me, inst)) return;
      if (safe(() => cannotActivate(db, s, me, inst, index), "x") !== null) return;
      const cost = safe(() => costOf(db, s, ab, inst), undefined);
      if (!cost) return;
      // Pas de sacrifice de son commandant ni de soi-même sans raison : la simulation jugera.
      const hasX = !!cost.mana && safe(() => parseCost(cost.mana!).x > 0, false);
      let x = 0;
      let manaActions: Action[] = [];
      if (cost.mana) {
        const pay = (n: number) =>
          payWith(boosts, (t) => planManaPayment(db, t, me, cost.mana!, parseCost(cost.mana!).x * n, { abilitySource: inst })?.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })) ?? null);
        let found: Action[] | null = null;
        if (hasX) {
          for (x = Math.min(10, battlefieldOf(s, me).length + boosts.length); x >= 1 && !found; x--) found = pay(x);
          x++;
          if (!found || x < 1) return;
        } else found = pay(0);
        if (!found) return;
        // Un terrain qui s'anime en se payant lui-même finit engagé : il ne pourrait ni attaquer ni bloquer.
        if (landAnimation(db, s, inst, ab.label) && found.some((a) => a.type === "tapForMana" && a.iid === inst.iid)) return;
        manaActions = found;
      }
      let costChoices: string[] = [];
      const need = cost.sacrifice?.n ?? cost.tapCreatures?.n ?? cost.discard ?? 0;
      if (need > 0 || cost.sacrifice?.any || cost.tapCreatures?.any) {
        let options: string[];
        if (cost.sacrifice) options = battlefieldOf(s, me).filter((i) => safe(() => cost.sacrifice!.filter(db, s, i, inst), false)).map((i) => i.iid);
        else if (cost.tapCreatures) options = battlefieldOf(s, me).filter((i) => !i.tapped && !(cost.tap && i.iid === inst.iid) && safe(() => cost.tapCreatures!.filter(db, s, i, inst), false)).map((i) => i.iid);
        else options = p.hand.filter((i) => i !== inst.iid && (!cost.discardFilter || safe(() => cost.discardFilter!(db, s, s.cards[i]), false)));
        // Jan Jansen : on ne sacrifie pas un rocher de mana (Sol Ring…) pour deux petits jetons ; les Trésors, eux, servent à ça.
        if (cost.sacrifice && inst.name === "Jan Jansen, Chaos Crafter")
          options = options.filter((i) => !safe(() => manaOptions(db, s, s.cards[i]).length > 0 && !cardData(db, s.cards[i]).typeLine.includes("Treasure"), false));
        const minPower = cost.tapCreatures?.minPower;
        let pick: string[] | null = null;
        if (minPower !== undefined) {
          // Selle : les créatures les plus fortes d'abord, jusqu'à la force demandée.
          pick = [];
          let total = 0;
          for (const i of [...options].sort((a, b) => power(db, s, s.cards[b]) - power(db, s, s.cards[a]))) {
            if (total >= minPower) break;
            pick.push(i);
            total += power(db, s, s.cards[i]);
          }
          if (total < minPower) pick = null;
        } else if (cost.sacrifice?.any) {
          // « Sacrifiez X » (Chatterfang) : juste de quoi tuer la plus grosse créature adverse qu'on peut tuer.
          const kill = s.battlefield.map((i) => s.cards[i]).filter((c) => isOpponent(s, me, c.controller) && safe(() => isCreature(cardData(db, c)), false)).map((c) => safe(() => toughness(db, s, c) - c.damage, 0)).filter((t) => t > 0 && t <= options.length);
          pick = kill.length ? cheapest(db, s, options, Math.max(...kill)) : cost.sacrifice.n === 0 ? [] : null;
        } else if (cost.tapCreatures?.any) pick = options.length >= cost.tapCreatures.n ? options : null;
        else pick = cheapest(db, s, options, need);
        if (!pick) return;
        costChoices = pick;
      }
      // Power Conduit : retirer un marqueur d'un de ses permanents (ceux où il coûte le moins ; la simulation tranche).
      const spread = cost.removeCounterFrom?.n;
      const spreadSet: string[] = [];
      if (spread) {
        let got = 0;
        for (const i of safe(() => counterSources(db, s, me, permanentValue, 99), [] as string[])) {
          if (got >= spread) break;
          const c = s.cards[i];
          if (i === inst.iid || !(cost.removeCounterFrom!.filter?.(db, s, c) ?? true)) continue;
          spreadSet.push(i);
          got += Object.values(c.counters).reduce((k, v) => k + Math.max(0, v), 0);
        }
        if (got < spread) return;
      }
      const choiceSets = spread ? [spreadSet] : cost.removeCounterFrom ? safe(() => counterSources(db, s, me, permanentValue), [] as string[]).map((i) => [i]) : [costChoices];
      const taps = manaActions;
      const creature = (iid: string) => safe(() => isCreature(cardData(db, s.cards[iid])), false);
      const lastMoment =
        !ab.sorcery &&
        inst.zone === "battlefield" &&
        (!!cost.sacrificeSelf ||
          (!!cost.tap && inst.controller === me && creature(inst.iid)) ||
          ((!!cost.tapCreatures || !!cost.sacrifice) && costChoices.some(creature)));
      const deferrable =
        !ab.sorcery &&
        !equip &&
        inst.zone === "battlefield" &&
        inst.controller === me &&
        !!cost.mana &&
        !/^(\{0\})?$/.test(cost.mana.trim()) &&
        !(cost.tap && creature(inst.iid)) &&
        !cost.life && !cost.sacrificeSelf && !cost.loyalty && !cost.removeCounters && !cost.putCounter && !cost.sacrifice && !cost.discard &&
        !cost.exileSelf && !cost.discardSelf && !cost.discardHand && !cost.removeCounterFrom && !cost.exileFromGraveyard && !cost.tapCreatures;
      for (const targets of targetOptions(db, s, me, ab.targets ?? [], inst.iid, 6)) {
        // Rééquiper la créature qui porte déjà l'équipement ne sert à rien.
        if (equip && targets[0]?.kind === "card" && targets[0].iid === inst.attachedTo) continue;
        if (saiForbidden(s, me, { type: "activate", player: me, iid: inst.iid, ability: index, targets })) continue;
        for (const choices of choiceSets)
          out.push({
            label: `${inst.name} : ${ab.label}`,
            actions: [...taps, { type: "activate", player: me, iid: inst.iid, ability: index, x, targets, costChoices: choices }],
            ability: true,
            lastMoment: lastMoment || deferrable,
            deferrable,
            tapsCreature: !!cost.tap && inst.controller === me && creature(inst.iid),
          });
      }
    });
  }
  return out;
}
