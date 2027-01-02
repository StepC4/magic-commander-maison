// IA : choix particuliers (cibles des copies, répartition des blessures, choix propres à certaines cartes).
import { isOpponent, sameTeam } from "../teams.ts";
import type { CardDb, Card } from "../../shared/cards.ts";
import { cardData, isCreature, hasKeyword, toughness, isPlaneswalker, power, battlefieldOf, isLand } from "../characteristics.ts";
import { activatedAbilities, manaOptions } from "../game.ts";
import { counterChoice } from "../aiVorel.ts";
import { animarSearch } from "../aiCombo.ts";
import { colorChoice } from "../aiColor.ts";
import { tezzeretX, artifactSearch, type TezzeretHelpers } from "../aiTezzeret.ts";
import { zellixChoice } from "../aiZellix.ts";
import { landSearchChoice, shockChoice } from "../aiFetch.ts";
import { targetKey } from "../targets.ts";
import type { Target, GameState, Pending, Action } from "../types.ts";
import { safe, permanentValue, opponentWeights, evaluate, focus } from "./evaluate.ts";
import { isGroupHug } from "./groupHug.ts";
import { comboPieceScore, controlsName, hasComboPartner, COMBO_PIECES } from "./combos.ts";
import { isHandDiscard, LOOT_KEYS, handDiscardChoice, valueAnywhere, livingOpponents, sourceText, HARMFUL } from "./quick.ts";
import { crackBack } from "./combat.ts";

// ───────────────────────── Cibles des copies (tempête, réplique…) ─────────────────────────



/**
 * Répartition de `units` copies qui infligent chacune `d` blessures (Grapeshot…) :
 * d'abord achever les adversaires qu'on peut tuer, puis détruire les meilleurs permanents adverses
 * (le plus de valeur par copie dépensée), et le reste sur l'adversaire visé.
 * `assigned` : blessures déjà prévues par les sorts qui sont déjà sur la pile.
 */
export function damagePlan(db: CardDb, s: GameState, me: number, candidates: Target[], assigned: Map<string, number>, units: number, d: number): Target[] {
  const plan: Target[] = [];
  const got = new Map(assigned);
  const seen = new Set<string>();
  const cands = candidates.filter((t) => {
    const k = targetKey(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const need = (t: Target): number | null => {
    const already = got.get(targetKey(t)) ?? 0;
    if (t.kind === "player") {
      const q = s.players[t.player];
      if (!q || q.lost) return null;
      return Math.max(0, Math.ceil((q.life - already) / d));
    }
    if (t.kind === "ability") return null;
    const inst = s.cards[t.iid];
    if (!inst || inst.zone !== "battlefield") return null;
    const card = safe(() => cardData(db, inst), undefined as Card | undefined);
    if (!card) return null;
    let hp = Infinity;
    if (isCreature(card) && !safe(() => hasKeyword(db, s, inst, "Indestructible"), false)) hp = safe(() => toughness(db, s, inst), Infinity) - (inst.damage ?? 0);
    if (isPlaneswalker(card)) hp = Math.min(hp, inst.counters.loyalty ?? 0);
    if (!Number.isFinite(hp)) return null;
    return Math.max(0, Math.ceil((hp - already) / d));
  };
  const give = (t: Target, n: number) => {
    for (let i = 0; i < n; i++) plan.push(t);
    got.set(targetKey(t), (got.get(targetKey(t)) ?? 0) + n * d);
  };
  const left = () => units - plan.length;
  const foes = cands.filter((t) => t.kind === "player" && isOpponent(s, me, t.player));
  // 1. Les adversaires qu'on peut éliminer, du plus facile au plus difficile.
  for (const t of [...foes].sort((a, b) => (need(a) ?? 1e9) - (need(b) ?? 1e9))) {
    const n = need(t);
    if (n !== null && n > 0 && n <= left()) give(t, n);
  }
  // 2. Les permanents adverses qu'on peut détruire : le plus de valeur par copie.
  const perms = cands
    .filter((t) => t.kind === "card" && s.cards[t.iid] && isOpponent(s, me, s.cards[t.iid].controller))
    .map((t) => ({ t, n: need(t), v: t.kind === "card" ? permanentValue(db, s, s.cards[t.iid]) : 0 }))
    .filter((x): x is { t: Target; n: number; v: number } => x.n !== null && x.n > 0 && x.v > 0)
    .sort((a, b) => b.v / b.n - a.v / a.n);
  for (const x of perms) {
    const n = need(x.t);
    if (n !== null && n > 0 && n <= left()) give(x.t, n);
  }
  // 3. Le reste sur l'adversaire visé (menace, rancune, le plus faible).
  if (left() > 0) {
    const weights = opponentWeights(s, me, db);
    const alive = foes.filter((t) => t.kind === "player" && !s.players[t.player].lost && (need(t) ?? 0) > 0);
    const face = alive.sort((a, b) => {
      const pa = a.kind === "player" ? a.player : 0;
      const pb = b.kind === "player" ? b.player : 0;
      return (weights[pb] ?? 1) - (weights[pa] ?? 1) || s.players[pa].life - s.players[pb].life;
    })[0];
    if (face) give(face, left());
  }
  return plan;
}

/** Blessures déjà prévues par les sorts du même nom sur la pile (hors copies encore à décider). */
function plannedDamage(s: GameState, me: number, name: string, skip: Set<string>, d: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of s.stack) {
    if (it.controller !== me || it.name !== name || skip.has(it.id) || !it.targets[0]) continue;
    const k = targetKey(it.targets[0]);
    out.set(k, (out.get(k) ?? 0) + d);
  }
  return out;
}

/**
 * Choix dont la bonne réponse se voit mal à court terme (la simulation s'arrête trop tôt) :
 * porteur de l'Anneau (la plus forte créature), Jon Irenicus (donner la créature la moins utile, qui ira attaquer les autres),
 * Agitator Ant (deux marqueurs sur sa meilleure créature).
 */
export function scriptedChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  // Electro quitte le champ de bataille : tout le mana disponible part en blessures (sinon il serait perdu).
  if (p.kind === "chooseMode" && p.key === "electroPay") return [{ type: "choose", player: p.player, mode: p.modes.length - 1 }];
  // Tezzeret the Seeker −X : le X qui atteint le meilleur artefact de la bibliothèque (une pièce de combo d'abord), sans loyauté gâchée.
  if (p.kind === "chooseMode" && p.key === "tezzeretX") return tezzeretX(db, s, p, tezHelpers());
  // Artefact cherché et mis en jeu (Tezzeret, Whir of Invention…) : celui qui rapporte le plus dans la situation.
  const artifact = safe(() => artifactSearch(db, s, p, tezHelpers()), null);
  if (artifact) return artifact;
  // Recherche qui complète un combo (une seule pièce manque) : on prend cette pièce, sans simuler (le gain n'apparaît qu'au coup suivant).
  if (p.kind === "search" && p.max >= 1 && p.min <= 1) {
    // Animar prêt : la pièce qui fait gagner (Statue, puis Walking Ballista), avant Painter's Servant.
    const animar = safe(() => animarSearch(db, s, p), null);
    if (animar) return animar;
    const finisher = [...p.options].sort((a, b) => comboPieceScore(s, p.player, s.cards[b]?.name ?? "") - comboPieceScore(s, p.player, s.cards[a]?.name ?? ""))[0];
    if (finisher && comboPieceScore(s, p.player, s.cards[finisher]?.name ?? "") >= 10) return [{ type: "choose", player: p.player, iids: [finisher] }];
    // Fetchland, Farseek… : le terrain qui apporte les couleurs qui manquent.
    return safe(() => landSearchChoice(db, s, p), null);
  }
  // Shockland : 2 PV seulement si ce mana sert à lancer un sort ce tour.
  const shock = safe(() => shockChoice(db, s, p), null);
  if (shock) return shock;
  const hug = safe(() => hugChoice(db, s, p), null);
  if (hug) return hug;
  // Deck Zellix : Scion of Halaster, Demonic Consultation, Fact or Fiction, Ponder, Treachery, Illithid Harvester.
  const zellix = safe(() => zellixChoice(db, s, p), null);
  if (zellix) return zellix;
  const named = safe(() => revokerChoice(db, s, p), null);
  if (named) return named;
  // Couleur choisie pour de bon (Gauntlet of Power, Painter's Servant, Coldsteel Heart…) : celle qui profite au deck.
  const color = safe(() => colorChoice(db, s, p, true), null);
  if (color) return color;
  // Spellskite : détourner le sort adverse qui vise son meilleur permanent.
  const redirect = safe(() => redirectChoice(db, s, p), null);
  if (redirect) return redirect;
  // Marqueurs (deck Vorel) : proliférer, doubler, Zimone, Energy Chamber, marqueur retiré pour Power Conduit.
  const counters = safe(() => counterChoice(db, s, p, permanentValue), null);
  if (counters) return counters;
  if (p.kind !== "choosePermanents") return null;
  const me = p.player;
  const pick = (iids: string[]): Action[] => [{ type: "choose", player: me, iids }];
  // Pillage (Daretti +2…) et défausses imposées : la simulation ne voit que le nombre de cartes en main,
  // pas leur qualité ; on choisit donc directement les cartes à défausser.
  if (isHandDiscard(s, p) && (LOOT_KEYS.has(p.key) || p.min > 0)) return pick(handDiscardChoice(db, s, me, p.options, p.min, p.min > 0 ? p.min : p.max, LOOT_KEYS.has(p.key)));
  const strongest = (opts: string[]) => [...opts].sort((a, b) => safe(() => power(db, s, s.cards[b]) - power(db, s, s.cards[a]), 0) || valueAnywhere(db, s, b) - valueAnywhere(db, s, a));
  // Deck Pantlaza : combats, clignotements, dévorement et Sylvan Library.
  if (p.key === "pzFight" || p.key === "pzRavenous") {
    // Un adversaire qu'on peut tuer (le meilleur), sinon rien.
    const src = s.cards[(p.data?.src as string) ?? ""];
    const n = src ? safe(() => power(db, s, src), 0) : 0;
    const kill = strongest(p.options.filter((i) => !!s.cards[i] && isOpponent(s, me, s.cards[i].controller) && safe(() => toughness(db, s, s.cards[i]) - (s.cards[i].damage ?? 0) <= n, false)));
    const best = [...kill].sort((a, b) => valueAnywhere(db, s, b) - valueAnywhere(db, s, a))[0];
    return pick(best ? [best] : p.min > 0 ? p.options.slice(0, p.min) : []);
  }
  if (p.key === "pzFlicker") {
    const again = p.options.filter((i) => safe(() => /When .{0,40}enters/.test(cardData(db, s.cards[i]).oracleText), false) && !s.cards[i]?.isToken);
    const best = [...again].sort((a, b) => valueAnywhere(db, s, b) - valueAnywhere(db, s, a))[0];
    return pick(best ? [best] : []);
  }
  if (p.key === "devour") return pick(p.options.filter((i) => s.cards[i]?.isToken && safe(() => power(db, s, s.cards[i]) <= 2, false)));
  if (p.key === "pzSylvanPick") return pick([...p.options].sort((a, b) => valueAnywhere(db, s, a) - valueAnywhere(db, s, b)).slice(0, p.max));
  if (p.key === "pzSylvanPay") {
    const n = Math.max(0, Math.floor((s.players[me].life - 24) / 4));
    return pick([...p.options].sort((a, b) => valueAnywhere(db, s, b) - valueAnywhere(db, s, a)).slice(0, Math.min(n, p.max)));
  }
  if (p.key === "ringBearer" || p.key === "agitatorAnt") return p.options.length ? pick(strongest(p.options).slice(0, 1)) : null;
  if (p.key === "jonGive") {
    const ok = p.options.filter((i) => !s.cards[i]?.isCommander && s.cards[i]?.name !== "Jon Irenicus, Shattered One");
    const worst = [...ok].sort((a, b) => valueAnywhere(db, s, a) - valueAnywhere(db, s, b))[0];
    return pick(worst ? [worst] : []);
  }
  return null;
}

/** Fonctions passées à aiTezzeret.ts. */
export const tezHelpers = (): TezzeretHelpers => ({ evaluate, comboPieceScore, permanentValue, danger: crackBack });

/**
 * Choix des sorts group hug du deck Kenrith, que la simulation voit mal :
 * - forces unies (Minds Aglow, Collective Voyage) : le lanceur paie tout le mana qu'il peut (c'est lui qui en profite le plus),
 *   sans vider sa bibliothèque avec Minds Aglow (sauf avec Laboratory Maniac) ; dans les simulations, les autres ne paient rien ;
 * - Pir's Whim : tout le monde est « ami » (un terrain), sauf l'adversaire le plus menaçant s'il a un artefact ou un enchantement à perdre.
 */
function hugChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode") return null;
  const me = p.player;
  if (p.key === "joinForcesPay") {
    if (p.data.owner !== me) return null;
    let n = p.modes.length - 1;
    if (p.data.key === "mindsAglow" && !controlsName(db, s, me, "Laboratory Maniac")) n = Math.min(n, Math.max(0, s.players[me].library.length - 3));
    return [{ type: "choose", player: me, mode: n }];
  }
  if (p.key === "pirsWhim" && isGroupHug(s, me)) {
    const who = (p.data.order as number[])[p.data.idx as number];
    if (who === me) return [{ type: "choose", player: me, mode: 0 }];
    const weights = focus?.me === me ? focus.weights : opponentWeights(s, me, db);
    const opps = livingOpponents(s, me).map((q) => q.id);
    const top = [...opps].sort((a, b) => (weights[b] ?? 1) - (weights[a] ?? 1))[0];
    const hasTarget = battlefieldOf(s, who).some((c) => safe(() => /Artifact|Enchantment/.test(cardData(db, c).typeLine), false));
    const clearTop = (weights[top] ?? 1) >= 1.8;
    return [{ type: "choose", player: me, mode: who === top && clearTop && hasTarget ? 1 : 0 }];
  }
  return null;
}

/**
 * Spellskite (« changer la cible d'un sort ou d'une capacité vers Spellskite ») : le sort ou la capacité adverse
 * qui vise le permanent le plus précieux de l'IA (Animar, une pièce de combo…) ; « Aucune » si rien ne vaut le coup.
 * Sans ce choix, la simulation prenait toujours « Aucune » et l'IA n'activait jamais Spellskite.
 */
export function redirectChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || p.key !== "redirect") return null;
  const me = p.player;
  const to = s.cards[p.data.to as string];
  const items = (p.data.items as string[]) ?? [];
  let best = 0;
  let bestScore = 0;
  items.forEach((id, k) => {
    const item = s.stack.find((x) => x.id === id);
    if (!item || item.controller === me) return;
    const text = sourceText(db, s, item.ability ? item.source : item.iid) || item.label;
    if (!HARMFUL.test(text) && !/becomes? (a|an) [^.]*\d+\/\d+|loses all abilities/i.test(text)) return;
    let sc = 0;
    for (const t of item.targets) {
      if (t.kind !== "card") continue;
      const inst = s.cards[t.iid];
      if (!inst || inst.controller !== me || inst.zone !== "battlefield" || inst.iid === to?.iid) continue;
      sc = Math.max(sc, permanentValue(db, s, inst) + (inst.isCommander ? 4 : 0) + (hasComboPartner(s, me, inst.iid) ? 4 : 0));
    }
    if (to) sc -= 0.6 * permanentValue(db, s, to);
    if (sc > bestScore) {
      best = k + 1;
      bestScore = sc;
    }
  });
  return [{ type: "choose", player: me, mode: best }];
}

const NAMERS = new Set(["Pithing Needle", "Phyrexian Revoker", "Sorcerous Spyglass"]);

/**
 * Nom choisi par Pithing Needle, Phyrexian Revoker ou Sorcerous Spyglass : la carte adverse dont les capacités activées
 * menacent le plus (pièce de combo, planeswalker, commandant, capacités nombreuses), jamais une de ses propres cartes.
 * La simulation ne voit pas la différence (rien ne change tout de suite) : sans ce choix, l'IA prenait le premier nom de la liste.
 */
export function revokerChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || p.key !== "revokerName" || !p.modes.length) return null;
  const source = s.cards[p.data.iid as string];
  if (!source || !NAMERS.has(source.name)) return null;
  const me = p.player;
  const mana = source.name === "Phyrexian Revoker";
  const weights = focus?.me === me ? focus.weights : opponentWeights(s, me, db);
  const scores = new Map<string, number>(p.modes.map((n) => [n, 0]));
  for (const inst of Object.values(s.cards)) {
    if (inst.zone !== "battlefield" && inst.zone !== "command") continue;
    const card = safe(() => cardData(db, inst), null);
    if (!card || !scores.has(card.name)) continue;
    const abilities = safe(() => activatedAbilities(db, s, inst), []);
    const manaAbilities = mana && !isLand(card) ? safe(() => manaOptions(db, s, inst).length, 0) : 0;
    let v = abilities.filter((a) => !a.isMana).length * 3 + Math.min(2, manaAbilities) * 1.5;
    if (isPlaneswalker(card)) v += 5;
    if (!v) continue;
    const owner = inst.controller ?? inst.owner;
    if (COMBO_PIECES.has(card.name)) v += 4 + (hasComboPartner(s, owner, inst.iid) ? 6 : 0);
    if (inst.isCommander) v += 3;
    if (inst.zone === "command") v *= 0.4;
    const sign = sameTeam(s, owner, me) ? -1.5 : s.players[owner]?.lost ? 0 : (weights[owner] ?? 1);
    scores.set(card.name, (scores.get(card.name) ?? 0) + sign * v);
  }
  let best = 0;
  p.modes.forEach((n, k) => {
    if ((scores.get(n) ?? 0) > (scores.get(p.modes[best]) ?? 0)) best = k;
  });
  // Rien d'adverse à bloquer : un nom que personne n'a en jeu plutôt qu'une de ses propres cartes.
  if ((scores.get(p.modes[best]) ?? 0) < 0) best = Math.max(0, p.modes.findIndex((n) => (scores.get(n) ?? 0) === 0));
  return [{ type: "choose", player: me, mode: best }];
}

/** Choix des cibles des copies d'un sort de blessures (Grapeshot) : selon le plan de répartition. */
export function copyTargetChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || (p.key !== "copyTargetsAll" && p.key !== "newTarget")) return null;
  const d = (p.data.hint as { damage?: number } | undefined)?.damage;
  if (!d) return null;
  const me = p.player;
  const ids = p.data.ids as string[];
  const pos = p.key === "newTarget" ? ((p.data.pos as number) ?? 0) : 0;
  const options = p.data.options as Target[];
  const keep = p.data.keep as number;
  const item = s.stack.find((x) => x.id === ids[pos]);
  if (!item || (p.key === "newTarget" && ((p.data.idx as number) ?? 0) !== 0)) return null;
  const current = item.targets[0];
  const rest = ids.slice(pos);
  const assigned = plannedDamage(s, me, item.name, new Set(rest), d);
  const plan = damagePlan(db, s, me, current ? [current, ...options] : options, assigned, rest.length, d);
  const same = (a: Target | undefined, b: Target | undefined) => !!a && !!b && targetKey(a) === targetKey(b);
  const choose = (mode: number): Action[] => [{ type: "choose", player: me, mode }];
  if (p.key === "copyTargetsAll") {
    if (plan.length === rest.length && plan.every((t) => same(t, plan[0]))) {
      if (keep && same(plan[0], current)) return choose(0);
      const k = options.findIndex((t) => same(t, plan[0]));
      if (k >= 0) return choose(keep + 1 + k);
    }
    return choose(keep);
  }
  const want = plan[0];
  if (!want || same(want, current)) {
    // Toutes les copies restantes gardent la cible : on s'arrête là.
    if ((p.data.stop as number) && plan.every((t) => same(t, current))) return choose(keep + options.length);
    return choose(0);
  }
  const k = options.findIndex((t) => same(t, want));
  return choose(k >= 0 ? keep + k : 0);
}
