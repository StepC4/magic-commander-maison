import { abilityOf } from "../events.ts";
import { slotsFeasible } from "../effects.ts";
// IA : choix rapides, sans simulation (mulligan, défausse, blocages simples…).
import { isOpponent, sameTeam } from "../teams.ts";
import type { CardDb, Card } from "../../shared/cards.ts";
import { withFrozenState, cardData, isLand, battlefieldOf, isCreature, power, combatAmount, hasKeyword, canBlock, toughness, isLegendary, isArtifact } from "../characteristics.ts";
import { lureBlocks, mirriAttacks } from "../game/combat.ts";
import { cantBeAttacked, attackTaxFor, attackBanned, canAttack, requiredDefenders, cantAttackOwner, capAttacks, vowed, stackItemSpecs, freeCastSpecs, autoAssignDamage, planManaPayment } from "../game.ts";
import { canBeSacrificed, lifeLocked } from "../ops.ts";
import { wardCost, hasWard } from "../ward.ts";
import { type TargetSpec, possibleTargets } from "../targets.ts";
import { sliverTypeChoice } from "../aiSliver.ts";
import { colorChoice } from "../aiColor.ts";
import { landSearchChoice } from "../aiFetch.ts";
import type { GameState, Target, Pending, Block, CardInstance, Attack, Action } from "../types.ts";
import { safe, permanentValue, cardValue, focus, opponentWeights } from "./evaluate.ts";
import { hasComboPartner, comboPieceScore } from "./combos.ts";
import { copyTargetChoice, scriptedChoice, revokerChoice, redirectChoice } from "./choices.ts";
import { castNowCandidates } from "./candidates.ts";

// ───────────────────────── Choix rapides (sans simulation) ─────────────────────────

export const HARMFUL = /destroy|exile|damage|deals? \d|-\d+\/-\d+|gets? -|return target [^.]*to (its|their) owner's hand|tap target|counter target|sacrifice|can't (attack|block)|loses? all abilities|gain control|\bmills?\b/i;

export function sourceText(db: CardDb, s: GameState, iid: string | undefined): string {
  if (!iid || !s.cards[iid]) return "";
  return safe(() => cardData(db, s.cards[iid]).oracleText, "");
}

export function livingOpponents(s: GameState, me: number) {
  return s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost);
}

/** Note rapide d'une cible : plus c'est haut, mieux c'est (selon que l'effet est nuisible ou bénéfique). */
/**
 * Ward : ce que coûte en plus le fait de cibler ce permanent adverse (0 sans ward),
 * ou null si on ne peut pas payer : le sort ou la capacité serait contrecarré pour rien.
 * `reserve` : mana encore à payer pour le sort lui-même (pas encore lancé), à garder de côté.
 */
export function wardTax(db: CardDb, s: GameState, me: number, inst: CardInstance, reserve = 0): number | null {
  if (inst.zone !== "battlefield" || !isOpponent(s, me, inst.controller)) return 0;
  const w = safe(() => wardCost(db, s, inst), null);
  if (!w || !hasWard(w)) return 0;
  const p = s.players[me];
  let tax = 0;
  if (w.mana) {
    if (!safe(() => planManaPayment(db, s, me, `{${w.mana + reserve}}`, 0), null)) return null;
    tax += 0.8 * w.mana;
  }
  if (w.life) {
    if (p.protectedUntilNextTurn || p.life <= w.life) return null;
    tax += 0.3 * w.life;
  }
  if (w.discard) {
    if (p.hand.length <= (reserve > 0 ? 1 : 0)) return null;
    tax += 2.5;
  }
  if (w.sacrificeTwo) {
    const fodder = battlefieldOf(s, me).filter((i) => canBeSacrificed(i)).map((i) => permanentValue(db, s, i)).sort((a, b) => a - b);
    if (fodder.length < 2) return null;
    tax += fodder[0] + fodder[1];
  }
  if (w.sacrificeFood) {
    const fodder = battlefieldOf(s, me).filter((i) => canBeSacrificed(i) && safe(() => /\bFood\b/.test(cardData(db, i).typeLine.split("—")[1] ?? ""), false)).map((i) => permanentValue(db, s, i));
    if (!fodder.length) return null;
    tax += Math.min(...fodder);
  }
  if (w.sacrificeThree) {
    const fodder = battlefieldOf(s, me).filter((i) => canBeSacrificed(i) && safe(() => !isLand(cardData(db, i)), false)).map((i) => permanentValue(db, s, i)).sort((a, b) => a - b);
    if (fodder.length < 3) return null;
    tax += fodder[0] + fodder[1] + fodder[2];
  }
  if (w.sacrifice) {
    const fodder = battlefieldOf(s, me).filter((i) => canBeSacrificed(i) && safe(() => { const c = cardData(db, i); return isLegendary(c) && (isArtifact(c) || isCreature(c)); }, false));
    if (!fodder.length) return null;
    tax += Math.min(...fodder.map((i) => permanentValue(db, s, i)));
  }
  return tax;
}

/** Mana encore à payer pour une source pas encore lancée (sort en main, commandant…) : 0 si elle est déjà en jeu ou sur la pile. */
export function pendingCost(db: CardDb, s: GameState, sourceIid: string | undefined): number {
  const src = sourceIid ? s.cards[sourceIid] : undefined;
  if (!src || src.zone === "battlefield" || src.zone === "stack") return 0;
  return safe(() => cardData(db, src).cmc, 0);
}

export function quickTargetScore(db: CardDb, s: GameState, me: number, t: Target, harmful: boolean, reserve = 0): number {
  if (t.kind === "player") {
    // Troll à deux têtes : le coéquipier est traité comme soi-même.
    const mine = sameTeam(s, t.player, me);
    if (harmful) return mine ? -50 : 20 - s.players[t.player].life * 0.2;
    return mine ? 20 : -50;
  }
  // Capacité sur la pile : comme un sort sur la pile (la contrecarrer, la copier…), on vise celles des autres.
  if (t.kind === "ability") {
    const item = s.stack.find((x) => x.id === t.id);
    return !item ? -100 : sameTeam(s, item.controller, me) ? -50 : 10;
  }
  const inst = s.cards[t.iid];
  if (!inst) return -100;
  const mine = sameTeam(s, inst.controller, me);
  const value = inst.zone === "battlefield" ? permanentValue(db, s, inst) : cardValue(db, s, inst);
  if (inst.zone === "stack") return mine ? -50 : 10 + value;
  if (inst.zone === "graveyard") return mine ? value : value * 0.5; // la plupart des effets ciblant un cimetière profitent au lanceur
  const base = harmful === mine ? -value : value;
  // Ward impossible à payer : il ne se passera rien (mieux que nuire à soi-même, moins bien qu'un vrai effet).
  const tax = wardTax(db, s, me, inst, reserve);
  return tax === null ? 0 : base - tax;
}

/**
 * Un sort de blessures ne tue pas une créature trop endurante, et ni lui ni une destruction ne tuent une indestructible :
 * la cible ne vaut alors presque rien, quelle que soit la valeur de la carte.
 */
export function removalFactor(db: CardDb, s: GameState, me: number, text: string, t: Target): number {
  if (t.kind !== "card") return 1;
  const inst = s.cards[t.iid];
  if (!inst || inst.zone !== "battlefield" || sameTeam(s, inst.controller, me)) return 1;
  if (/\b(exile|return|gain control|loses? all abilities|gets? -)/i.test(text)) return 1;
  const card = safe(() => cardData(db, inst), undefined as Card | undefined);
  if (!card || !isCreature(card)) return 1;
  const dmg = /deals (\d+) damage to (?:any target|target|up to one target)/i.exec(text);
  if (!dmg && !/destroy (up to one )?target/i.test(text)) return 1;
  if (safe(() => hasKeyword(db, s, inst, "Indestructible"), false)) return 0.1;
  if (dmg && !/destroy/i.test(text) && safe(() => toughness(db, s, inst), 0) - inst.damage > Number(dmg[1])) return 0.15;
  return 1;
}

/** « Target creature you control fights / deals damage equal to its power » : c'est sa plus forte créature qu'il faut choisir. */
export function biteSource(spec: TargetSpec, text: string): boolean {
  return /YouControl$/.test(spec.kind) && /\bfights?\b|damage equal to (its|their) power/i.test(text);
}

function quickTargets(db: CardDb, s: GameState, me: number, specs: TargetSpec[], sourceIid: string | undefined, harmful: boolean): Target[] | null {
  const out: Target[] = [];
  for (const spec of specs) {
    const options = safe(() => possibleTargets(s, db, spec, me, sourceIid), [] as Target[]).filter(
      (t) => !out.some((o) => o.kind === t.kind && (o.kind === "player" ? t.kind === "player" && o.player === t.player : t.kind === "card" && o.kind === "card" && o.iid === t.iid)),
    );
    const all = options.length ? options : safe(() => possibleTargets(s, db, spec, me, sourceIid), [] as Target[]);
    if (!all.length) return null;
    const reserve = pendingCost(db, s, sourceIid);
    const text = harmful ? sourceText(db, s, sourceIid) : "";
    const bite = harmful && biteSource(spec, text);
    const scored = all.map((t) => ({ t, v: bite && t.kind === "card" ? safe(() => power(db, s, s.cards[t.iid]), 0) : quickTargetScore(db, s, me, t, harmful, reserve) * (harmful ? removalFactor(db, s, me, text, t) : 1) })).sort((a, b) => b.v - a.v);
    out.push(scored[0].t);
  }
  return out;
}

export const MANA_ABILITY = /\{T\}[^.:]*: Add /;
const COLOR_SYMBOL: Record<string, RegExp> = { W: /\{W\}|Plains/, U: /\{U\}|Island/, B: /\{B\}|Swamp/, R: /\{R\}|Mountain/, G: /\{G\}|Forest/ };

/** Couleurs qu'un terrain (ou une source de mana) peut produire, d'après son texte et ses types. */
export function producedColors(card: Card): string[] {
  const text = `${card.typeLine}\n${card.oracleText}`;
  if (/any color|any one color|mana of any|any type/i.test(text)) return ["W", "U", "B", "R", "G"];
  return Object.keys(COLOR_SYMBOL).filter((c) => COLOR_SYMBOL[c].test(text));
}

/**
 * Garde la main ? On compte les sources de mana (terrains, et pour moitié les petits artefacts
 * ou créatures qui produisent du mana : Sol Ring, Signets, elfes…), on vérifie qu'un terrain
 * donne une couleur du commandant et qu'il y a quelque chose à jouer dans les premiers tours.
 * Le premier mulligan est gratuit : on est exigeant ; ensuite on se contente de moins ; après deux, on garde.
 */
export function keepHand(db: CardDb, s: GameState, me: number): boolean {
  const p = s.players[me];
  if (p.mulligans >= 2) return true;
  const hand = p.hand.map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined)).filter((c): c is Card => !!c);
  const lands = hand.filter((c) => isLand(c));
  const spells = hand.filter((c) => !isLand(c));
  const rocks = spells.filter((c) => c.cmc <= 2 && MANA_ABILITY.test(c.oracleText));
  const sources = lands.length + 0.5 * rocks.length + (rocks.some((c) => c.name === "Sol Ring") ? 0.5 : 0);
  // Couleurs du commandant : au moins un terrain doit en produire une.
  const identity = new Set(Object.values(s.cards).filter((c) => c.owner === me && c.isCommander).flatMap((c) => safe(() => cardData(db, c).colorIdentity, [] as string[])));
  const colorOk = !identity.size || lands.length === 0 || lands.some((c) => producedColors(c).some((col) => identity.has(col as never)));
  // Quelque chose à jouer tôt : un sort qu'on pourra lancer d'ici le tour 3 avec ces sources.
  const early = spells.filter((c) => c.cmc <= Math.max(2, Math.floor(sources) + 1)).length;
  const strict = p.mulligans === 0;
  if (lands.length > (strict ? 5 : 6)) return false;
  if (lands.length === 0) return false;
  if (sources < (strict ? 2 : 1.5)) return false;
  if (!colorOk && strict) return false;
  if (early === 0 && strict && spells.length > 0) return false;
  // Commandant bon marché (Animar, Sai, Bristly Bill…) : c'est le moteur du deck, on veut le lancer
  // dès le tour 2 ou 3. Au mulligan gratuit, on refait une main qui ne donne pas toutes ses couleurs.
  if (strict && !commanderColorsCovered(db, s, me, hand)) return false;
  return true;
}

/** Les terrains et sources de mana de la main donnent-ils toutes les couleurs d'un commandant de valeur 3 ou moins ? */
function commanderColorsCovered(db: CardDb, s: GameState, me: number, hand: Card[]): boolean {
  const commanders = s.players[me].command.map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined)).filter((c): c is Card => !!c && c.cmc <= 3);
  if (!commanders.length) return true;
  const colors = new Set<string>();
  for (const c of hand) if (isLand(c) || (c.cmc <= 2 && MANA_ABILITY.test(c.oracleText))) for (const col of producedColors(c)) colors.add(col);
  return commanders.some((c) => (c.manaCost.match(/[WUBRG]/g) ?? []).every((col) => colors.has(col)));
}

/** Choix « défausse N cartes puis pioche autant » où l'on peut s'arrêter à zéro (Daretti +2, Restless Vents…). */
export const LOOT_KEYS = new Set(["darettiLoot", "loot", "rummage"]);

/** Le joueur peut-il ramener un artefact de son cimetière (Daretti, Feldon, Scrap Mastery, emblème…) ? */
export function hasArtifactRecursion(s: GameState, me: number, db: CardDb): boolean {
  const q = s.players[me];
  const returns = (iid: string) => {
    const inst = s.cards[iid];
    return !!inst && !inst.suppressed && safe(() => returnsArtifacts(cardData(db, inst)), false);
  };
  return !!q.darettiEmblem || battlefieldOf(s, me).some((i) => returns(i.iid)) || q.command.some(returns) || q.hand.some(returns);
}

/**
 * La carte ramène des artefacts (de n'importe quel coût) du cimetière sur le champ de bataille, d'après son texte :
 * Daretti, Goblin Welder, Trash for Treasure, Scrap Mastery… (pas Goblin Engineer, limité aux petits artefacts).
 */
const recursionCache = new Map<string, boolean>();
export function returnsArtifacts(card: Card): boolean {
  let hit = recursionCache.get(card.name);
  if (hit === undefined) {
    const text = (card.oracleText ?? "").replace(/\([^)]*\)/g, "");
    hit =
      !/mana value \d+ or less/.test(text) &&
      (/returns? (target |the )?artifact card[^.]*to the battlefield/i.test(text) || /artifact cards? (from|in) (your|their|that player's) graveyards?[^.]*(onto|to) the battlefield/i.test(text) || /exiles all artifact cards from their graveyard[^.]*onto the battlefield/i.test(text));
    recursionCache.set(card.name, hit);
  }
  return hit;
}

/**
 * Envie de défausser une carte de sa main (positif : mieux vaut la défausser et piocher à la place ;
 * négatif : à garder). Les gros artefacts partent au cimetière quand on peut les ramener (Daretti −2,
 * Scrap Mastery…), les terrains en trop et les cartes injouables aussi ; les autres sorts (destructions
 * de masse, Ugin, Chandra…) et les pièces de combo restent en main.
 */
function discardDesire(db: CardDb, s: GameState, me: number, iid: string, hand: string[]): number {
  const card = safe(() => cardData(db, s.cards[iid]), undefined as Card | undefined);
  if (!card) return 0;
  const lands = battlefieldOf(s, me).filter((i) => safe(() => isLand(cardData(db, i)), false));
  const landCount = lands.length;
  if (isLand(card)) {
    // On garde toujours un terrain à poser (le premier de la main), sauf avec énormément de mana.
    const firstLand = hand.find((i) => safe(() => isLand(cardData(db, s.cards[i])), false));
    if (iid === firstLand && landCount < 8) return -3;
    return landCount >= 6 ? 3 : landCount >= 4 ? 1 : -3;
  }
  if (hasComboPartner(s, me, iid)) return -20;
  // Couleur introuvable avec ses terrains (et ceux de sa main) : la carte ne se lancera pas.
  const sources = [...lands.map((i) => safe(() => cardData(db, i), undefined as Card | undefined)), ...hand.map((i) => safe(() => cardData(db, s.cards[i]), undefined as Card | undefined))]
    .filter((c): c is Card => !!c && isLand(c));
  const colors = new Set(sources.flatMap(producedColors));
  const needed = [...new Set(card.manaCost.match(/[WUBRG]/g) ?? [])];
  if (sources.length && needed.some((c) => !colors.has(c))) return 4;
  if (/Artifact/.test(card.typeLine)) {
    // Gros artefact : défaussé, il revient gratuitement (Daretti −2, Scrap Mastery, Feldon…).
    if (hasArtifactRecursion(s, me, db) && card.cmc >= 5) return 4 + 0.3 * card.cmc;
    // Artefact qu'on ne lancera pas avant longtemps : on préfère une nouvelle carte.
    if (card.cmc > landCount + 3) return 1.5;
    if (hasArtifactRecursion(s, me, db) && card.cmc >= 4 && card.cmc > landCount + 1) return 0.5;
    return -1 - 0.2 * card.cmc;
  }
  // Les autres sorts (destructions de masse, planeswalkers, vol de cartes…) se gardent.
  return -3 - 0.3 * card.cmc;
}

/** Cartes de la main à défausser : les plus « défaussables » d'abord ; pour un pillage facultatif, seulement celles qu'on gagne à changer. */
export function handDiscardChoice(db: CardDb, s: GameState, me: number, options: string[], min: number, max: number, optional: boolean): string[] {
  const hand = s.players[me].hand;
  const desire = new Map(options.map((i) => [i, discardDesire(db, s, me, i, hand)]));
  const ranked = [...options].sort((a, b) => desire.get(b)! - desire.get(a)!);
  const wanted = optional ? ranked.filter((i) => desire.get(i)! > 0).length : max;
  return ranked.slice(0, Math.max(min, Math.min(max, wanted)));
}

/** Un choix parmi les cartes de sa propre main (défausse) ? */
export function isHandDiscard(s: GameState, p: Pending): boolean {
  if (p.kind !== "choosePermanents" || !p.options.length) return false;
  const hand = s.players[p.player].hand;
  return p.options.every((i) => hand.includes(i)) && /défauss|discard|loot|rummage|connive/i.test(`${p.key} ${p.prompt}`);
}

/** Cartes à mettre de côté (dessous de bibliothèque, défausse) : les moins utiles d'abord. */
function worstCards(db: CardDb, s: GameState, me: number, iids: string[], count: number): string[] {
  const lands = battlefieldOf(s, me).filter((i) => isLand(cardData(db, i))).length;
  const inHandLands = iids.filter((i) => isLand(cardData(db, s.cards[i]))).length;
  const score = (iid: string) => {
    const card = cardData(db, s.cards[iid]);
    if (isLand(card)) return lands + inHandLands >= 6 ? 0 : lands + inHandLands <= 3 ? 20 : 6;
    // On garde les pièces de combo dont on a déjà un partenaire, et les sorts qu'on pourra lancer bientôt.
    return 10 - Math.max(0, card.cmc - (lands + 1)) * 2 + (hasComboPartner(s, me, iid) ? 30 : 0);
  };
  return [...iids].sort((a, b) => score(a) - score(b)).slice(0, count);
}

export function quickBlocks(db: CardDb, s: GameState, me: number): Block[] {
  return withFrozenState(s, () => quickBlocksFrozen(db, s, me));
}

function quickBlocksFrozen(db: CardDb, s: GameState, me: number): Block[] {
  const combat = s.combat;
  if (!combat) return [];
  // Les attaques sur nos planeswalkers se bloquent aussi (bon blocage ou échange), sans compter dans les dégâts au joueur.
  // Sans ça, les simulations d'attaque croyaient qu'un planeswalker n'est jamais défendu, et l'IA y envoyait ses créatures se faire tuer.
  // Troll à deux têtes : on bloque aussi les créatures qui attaquent son coéquipier (la vie est partagée).
  const incoming = combat.attacks.filter((a) => sameTeam(s, a.defender, me));
  const blockers = battlefieldOf(s, me).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false));
  const used = new Set<string>();
  const blocks: Block[] = [];
  const life = s.players[me].life;
  // Blessures de combat : l'endurance pour les créatures d'Arcades, de Doran ou de High Alert.
  const pw = (i: CardInstance) => Math.max(0, safe(() => combatAmount(db, s, i), 0));
  const sorted = [...incoming].sort((a, b) => pw(s.cards[b.attacker]) - pw(s.cards[a.attacker]));
  for (const a of sorted) {
    const att = s.cards[a.attacker];
    if (!att || safe(() => hasKeyword(db, s, att, "Menace"), false)) continue;
    const options = blockers.filter((b) => !used.has(b.iid) && safe(() => canBlock(db, s, b, att), false));
    if (!options.length) continue;
    const outcome = (b: CardInstance) => fightOutcome(db, s, att, b);
    const good = options.filter((b) => outcome(b).blockerSurvives).sort((x, y) => Number(outcome(y).attackerDies) - Number(outcome(x).attackerDies) || permanentValue(db, s, x) - permanentValue(db, s, y))[0];
    let pick = good;
    if (!pick) {
      const trade = options.filter((b) => outcome(b).attackerDies && permanentValue(db, s, b) <= permanentValue(db, s, att)).sort((x, y) => permanentValue(db, s, x) - permanentValue(db, s, y))[0];
      pick = trade;
    }
    if (pick) {
      used.add(pick.iid);
      blocks.push({ blocker: pick.iid, attacker: a.attacker });
    }
  }
  // Un attaquant précieux que personne n'arrête seul : deux ou trois petites créatures libres le tuent ensemble.
  // Sert surtout à prévoir la réponse adverse : sans ça, l'IA envoyait son commandant 3/5 face à trois jetons 2/2.
  for (const a of sorted) {
    const att = s.cards[a.attacker];
    if (!att || blocks.some((b) => b.attacker === a.attacker)) continue;
    const has = (k: string) => safe(() => hasKeyword(db, s, att, k), false);
    if (has("Indestructible") || has("First strike") || has("Double strike") || has("Deathtouch")) continue;
    const left = safe(() => toughness(db, s, att), 1) - att.damage;
    const team: CardInstance[] = [];
    const able = blockers.filter((b) => !used.has(b.iid) && pw(b) > 0 && safe(() => canBlock(db, s, b, att), false)).sort((x, y) => pw(y) - pw(x) || permanentValue(db, s, x) - permanentValue(db, s, y));
    for (const b of able.slice(0, 3)) {
      team.push(b);
      if (team.length > 1 && team.reduce((n, x) => n + pw(x), 0) >= left) break;
    }
    if (team.length < 2 || team.reduce((n, x) => n + pw(x), 0) < left) continue;
    // Pertes au pire : l'attaquant tue d'abord les plus précieuses qu'il peut.
    let force = pw(att);
    let loss = 0;
    for (const b of [...team].sort((x, y) => permanentValue(db, s, y) - permanentValue(db, s, x))) {
      const tough = safe(() => toughness(db, s, b), 1) - b.damage;
      if (tough > force || safe(() => hasKeyword(db, s, b, "Indestructible"), false)) continue;
      force -= tough;
      loss += permanentValue(db, s, b);
    }
    if (loss >= permanentValue(db, s, att)) continue;
    for (const b of team) {
      used.add(b.iid);
      blocks.push({ blocker: b.iid, attacker: a.attacker });
    }
  }
  // Attaque mortelle (points de vie OU blessures de commandant, piétinement compris) : on ajoute les bloqueurs
  // qui réduisent le plus le danger, même au prix de créatures perdues. Avant, seuls les points de vie comptaient
  // et un bloqueur sur un piétineur passait pour inutile : l'IA laissait passer un commandant mortel.
  const kw = (i: CardInstance, k: string) => safe(() => hasKeyword(db, s, i, k), false);
  const excess = (bl: Block[]) => {
    let dmg = 0;
    let over = 0;
    for (const a of incoming) {
      const att = s.cards[a.attacker];
      if (!att) continue;
      const mine = bl.filter((x) => x.attacker === a.attacker).map((x) => s.cards[x.blocker]);
      let through = pw(att);
      if (mine.length) {
        if (!kw(att, "Trample")) through = 0;
        else {
          const absorb = mine.reduce((n, b) => n + (kw(att, "Deathtouch") ? 1 : Math.max(0, safe(() => toughness(db, s, b), 1) - b.damage)), 0);
          through = Math.max(0, through - absorb);
        }
      }
      if (kw(att, "Double strike")) through *= 2;
      if (a.planeswalker) continue;
      dmg += through;
      if (att.isCommander) {
        const already = s.players[a.defender]?.commanderDamage[att.iid] ?? 0;
        over += Math.max(0, already + through - 20);
      }
    }
    over += Math.max(0, dmg - life + 1);
    return { over, dmg };
  };
  let cur = excess(blocks);
  while (cur.over > 0) {
    let best: { block: Block; ex: { over: number; dmg: number }; value: number } | null = null;
    for (const b of blockers) {
      if (used.has(b.iid)) continue;
      for (const a of incoming) {
        const att = s.cards[a.attacker];
        if (!att || !safe(() => canBlock(db, s, b, att), false)) continue;
        // Menace : il faut au moins deux bloqueurs ; on ne l'ajoute que s'il y en a déjà un.
        if (kw(att, "Menace") && !blocks.some((x) => x.attacker === a.attacker)) continue;
        const block = { blocker: b.iid, attacker: a.attacker };
        const ex = excess([...blocks, block]);
        const value = permanentValue(db, s, b);
        if (!best || ex.over < best.ex.over || (ex.over === best.ex.over && (ex.dmg < best.ex.dmg || (ex.dmg === best.ex.dmg && value < best.value)))) best = { block, ex, value };
      }
    }
    if (!best || (best.ex.over >= cur.over && best.ex.dmg >= cur.dmg)) break;
    used.add(best.block.blocker);
    blocks.push(best.block);
    cur = best.ex;
  }
  return blocks;
}

/** Issue d'un duel entre un attaquant et un bloqueur (sans tours de magie). */
export function fightOutcome(db: CardDb, s: GameState, att: CardInstance, blk: CardInstance) {
  const ap = Math.max(0, safe(() => combatAmount(db, s, att), 0));
  const at = safe(() => toughness(db, s, att), 1) - att.damage;
  const bp = Math.max(0, safe(() => combatAmount(db, s, blk), 0));
  const bt = safe(() => toughness(db, s, blk), 1) - blk.damage;
  const kw = (i: CardInstance, k: string) => safe(() => hasKeyword(db, s, i, k), false);
  const indA = kw(att, "Indestructible");
  const indB = kw(blk, "Indestructible");
  const firstA = kw(att, "First strike") || kw(att, "Double strike");
  const firstB = kw(blk, "First strike") || kw(blk, "Double strike");
  const aKills = !indB && (ap >= bt || (ap > 0 && kw(att, "Deathtouch")));
  const bKills = !indA && (bp >= at || (bp > 0 && kw(blk, "Deathtouch")));
  if (firstA && !firstB && aKills) return { attackerDies: false, blockerSurvives: false };
  if (firstB && !firstA && bKills) return { attackerDies: true, blockerSurvives: true };
  return { attackerDies: bKills, blockerSurvives: !aKills };
}

/** Attaque rapide (pour les simulations) : les créatures qui ne risquent rien, vers l'adversaire le plus faible. */
export function quickAttacks(db: CardDb, s: GameState, me: number): Attack[] {
  return withFrozenState(s, () => quickAttacksFrozen(db, s, me));
}

function quickAttacksFrozen(db: CardDb, s: GameState, me: number): Attack[] {
  // Blazing Archon, Ghostly Prison, Sphere of Safety : l'attaque rapide évite les joueurs protégés.
  const foes = livingOpponents(s, me).filter((q) => !safe(() => cantBeAttacked(db, s, q.id), false) && safe(() => attackTaxFor(db, s, q.id), 0) === 0 && !attackBanned(s, me, q.id));
  if (!foes.length) return [];
  const weights = focus?.me === me ? focus.weights : opponentWeights(s, me, db);
  // Adversaires par ordre de préférence. Chaque créature attaque le premier qui ne peut pas la bloquer avec profit :
  // avant, toutes visaient le seul adversaire préféré, et celles qu'il pouvait bloquer restaient à la maison
  // même quand un autre adversaire n'avait aucun bloqueur.
  const order = [...foes].sort((a, b) => (weights[b.id] ?? 1) - (weights[a.id] ?? 1) || a.life - b.life);
  const blockersOf = new Map(order.map((q) => [q.id, battlefieldOf(s, q.id).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false))]));
  // Platinum Emperion : ses points de vie ne bougent pas, seul un commandant (blessures de commandant) y gagne quelque chose.
  const locked = new Set(order.filter((q) => safe(() => lifeLocked(s, q.id), false)).map((q) => q.id));
  const safeAgainst = (i: CardInstance, q: number) =>
    blockersOf.get(q)!.every((b) => !safe(() => canBlock(db, s, b, i), false) || !fightOutcome(db, s, i, b).attackerDies || !fightOutcome(db, s, i, b).blockerSurvives);
  return battlefieldOf(s, me)
    .filter((i) => safe(() => canAttack(db, s, i), false))
    .flatMap((i) => {
      const forced = forcedDefender(s, i, me);
      // Provoquée ou obligée d'attaquer : elle attaque de toute façon.
      if (forced !== undefined) return [{ attacker: i.iid, defender: forced }];
      const q = order.find((q) => !locked.has(q.id) && safeAgainst(i, q.id)) ?? (i.isCommander ? order.find((q) => safeAgainst(i, q.id)) : undefined);
      return q ? [{ attacker: i.iid, defender: q.id }] : [];
    });
}

export function forcedDefender(s: GameState, inst: CardInstance, me: number): number | undefined {
  if (inst.mustAttack !== undefined && !s.players[inst.mustAttack]?.lost) return inst.mustAttack;
  // Public Enemy : il faut attaquer le contrôleur de la créature enchantée.
  const db = aiDb;
  if (db) {
    const req = safe(() => requiredDefenders(db, s, inst), [] as number[]);
    if (req.length) return req.find((d) => d !== inst.goadedBy) ?? req[0];
  }
  // Xantcha : jamais contre son propriétaire.
  const barred = db && safe(() => cantAttackOwner(db, s, inst), false) ? inst.owner : undefined;
  // Adversaires qu'on peut vraiment attaquer : pas Blazing Archon, Orzhov Advokist, ni une attaque à payer (Ghostly Prison).
  const open = livingOpponents(s, me).filter(
    (q) =>
      q.id !== barred &&
      !inst.cantAttack?.includes(q.id) &&
      !vowed(inst, q.id) &&
      !attackBanned(s, me, q.id) &&
      (!db || (!safe(() => cantBeAttacked(db, s, q.id), false) && safe(() => attackTaxFor(db, s, q.id), 0) === 0)),
  );
  if (inst.goadedBy !== undefined) {
    // Provoquée (ou Maximum Carnage) : un autre joueur que celui qui l'a provoquée, sinon lui ; personne si aucun n'est attaquable.
    const other = open.find((q) => q.id !== inst.goadedBy) ?? open.find((q) => q.id === inst.goadedBy);
    return other?.id;
  }
  if (barred !== undefined) return open[0]?.id;
  return undefined;
}

/** Tour contrôlé en cours de décision : le joueur qui agit et celui qui juge les positions (son contrôleur). */
export let judging: { acting: number; judge: number } | null = null;
export function setJudging(v: { acting: number; judge: number } | null) {
  judging = v;
}

/** Base de cartes de la dernière décision (pour les petites aides qui n'en reçoivent pas). */
let aiDb: CardDb | null = null;
export function setAiDb(db: CardDb) {
  aiDb = db;
}

/** Réponse rapide à un choix en attente (utilisée dans les simulations et en dernier recours). */
export function quickChoice(db: CardDb, s: GameState, p: Pending): Action[] {
  aiDb = db;
  const me = p.player;
  const copies = copyTargetChoice(db, s, p);
  if (copies) return copies;
  const scripted = scriptedChoice(db, s, p);
  if (scripted) return scripted;
  switch (p.kind) {
    case "mulligan":
      return [{ type: keepHand(db, s, me) ? "keep" : "mulligan", player: me }];
    case "bottom":
      return [{ type: "bottom", player: me, iids: worstCards(db, s, me, s.players[me].hand, p.count) }];
    case "discard":
      return [{ type: "discard", player: me, iids: worstCards(db, s, me, s.players[me].hand, p.count) }];
    case "declareAttackers":
      return [{ type: "declareAttackers", player: me, attacks: mirriAttacks(db, s, capAttacks(s, quickAttacks(db, s, me))) }];
    case "declareBlockers":
      return [{ type: "declareBlockers", player: me, blocks: lureBlocks(db, s, me, quickBlocks(db, s, me)) }];
    case "assignDamage":
      return [{ type: "assignDamage", player: me, assign: autoAssignDamage(db, s, p.source, p.recipients, p.amount, p.trample, p.deathtouch) }];
    case "search": {
      const land = safe(() => landSearchChoice(db, s, p), null);
      if (land) return land;
      // Une pièce de combo qui manque passe avant tout le reste.
      const score = (iid: string) => cardValue(db, s, s.cards[iid]) + comboPieceScore(s, me, s.cards[iid]?.name ?? "");
      const ranked = [...p.options].sort((a, b) => score(b) - score(a));
      const n = p.to === "exile" ? p.min : p.max;
      if (p.slots) {
        const picked: string[] = [];
        for (const iid of ranked) if (picked.length < n && slotsFeasible(p.slots, [...picked, iid])) picked.push(iid);
        return [{ type: "choose", player: me, iids: picked }];
      }
      return [{ type: "choose", player: me, iids: ranked.slice(0, Math.max(p.min, Math.min(n, ranked.length))) }];
    }
    case "spellTargets": {
      const specs = safe(() => freeCastSpecs(db, s, p.iid, p.mode), [] as TargetSpec[]);
      const t = quickTargets(db, s, me, specs, p.iid, HARMFUL.test(sourceText(db, s, p.iid)));
      return [{ type: "choose", player: me, targets: t ?? [] }];
    }
    case "orderTriggers":
      // L'IA garde l'ordre proposé (elle ne demande jamais à ordonner ; siège humain repris par l'IA).
      return [{ type: "choose", player: me, order: p.items.map((t) => t.id) }];
    case "triggerTargets": {
      const specs = safe(() => stackItemSpecs(db, s, p.item), [] as TargetSpec[]);
      const text = sourceText(db, s, p.item.source) || p.item.label;
      const src = p.item.source ? s.cards[p.item.source] : undefined;
      // The Ozolith : des marqueurs -1/-1 se donnent à un adversaire, des +1/+1 à soi.
      const harmful = src?.name === "The Ozolith" ? counterBalance(src) < 0 : HARMFUL.test(text);
      const t = quickTargets(db, s, me, specs, p.item.source, harmful);
      // « Jusqu'à une cible » : aucune plutôt qu'une mauvaise (contrecarrer sa propre capacité).
      const upTo = safe(() => abilityOf(db, s, p.item)?.upTo, undefined);
      if (upTo && t?.some((x) => quickTargetScore(db, s, me, x, harmful, 0) <= 0)) return [{ type: "choose", player: me, targets: [] }];
      return [{ type: "choose", player: me, targets: t ?? [] }];
    }
    case "yesNo":
      // Brazen Bluff : laisser le sort exilé nous coûte plus que le sort gratuit de l'adversaire ne rapporte, sauf rare exception.
      if (p.key === "waDance") return [{ type: "choose", player: me, yes: ((p.data.total as number) ?? 0) <= 8 }];
      if (p.key === "kyBluff") return [{ type: "choose", player: me, yes: false }];
      // Athreos : payer 3 PV pour garder la créature au cimetière, seulement avec une marge confortable.
      if (p.key === "athreosPay") return [{ type: "choose", player: me, yes: s.players[me].life > 12 }];
      // Merciful Mandate : terminer le combat seulement pendant le tour d'un adversaire.
      if (p.key === "kyEndCombat") return [{ type: "choose", player: me, yes: s.activePlayer !== me }];
      if (p.key === "ozolithMove") return [{ type: "choose", player: me, yes: ozolithWantsMove(s, me, p.data) }];
      return [{ type: "choose", player: me, yes: true }];
    case "castNow":
      // Lancer la carte si on peut la payer (les essais de pendingCandidates comparent avec le refus).
      return castNowCandidates(db, s, me, p.iid)[0] ?? [{ type: "choose", player: me, yes: false }];
    case "chooseMode":
      return (
        safe(() => sliverTypeChoice(db, s, p), null) ??
        safe(() => revokerChoice(db, s, p), null) ??
        safe(() => colorChoice(db, s, p), null) ??
        safe(() => redirectChoice(db, s, p), null) ?? [{ type: "choose", player: me, mode: 0 }]
      );
    case "choosePermanents": {
      // Défausse depuis sa main : les cartes les moins utiles (gros artefacts à ramener, terrains en trop), jamais les meilleurs sorts.
      // Proliférer : ses permanents dont les marqueurs aident, ceux des adversaires dont les marqueurs gênent.
      if (p.key === "proliferate") return [{ type: "choose", player: me, iids: p.options.filter((i) => counterBalance(s.cards[i]) * (s.cards[i]?.controller === me || sameTeam(s, me, s.cards[i]?.controller ?? me) ? 1 : -1) > 0) }];
      if (isHandDiscard(s, p)) return [{ type: "choose", player: me, iids: handDiscardChoice(db, s, me, p.options, p.min, p.min > 0 ? p.min : p.max, LOOT_KEYS.has(p.key)) }];
      // Seuls ses propres permanents en jeu se sacrifient ; une carte de son cimetière à reprendre se choisit au mieux.
      const own = p.options.filter((i) => s.cards[i]?.controller === me && s.cards[i]?.zone === "battlefield");
      // Choisir ses propres permanents = en général les sacrifier : les moins précieux, le minimum.
      if (own.length >= p.options.length / 2) {
        const ranked = [...p.options].sort((a, b) => valueAnywhere(db, s, a) - valueAnywhere(db, s, b));
        return [{ type: "choose", player: me, iids: ranked.slice(0, p.min) }];
      }
      const ranked = [...p.options].sort((a, b) => valueAnywhere(db, s, b) - valueAnywhere(db, s, a));
      return [{ type: "choose", player: me, iids: ranked.slice(0, p.max) }];
    }
  }
}

/** Bilan des marqueurs d'un permanent : positif s'ils aident la créature qui les porte (+1/+1, vol...), négatif sinon (-1/-1, étourdissement). */
function counterBalance(inst: CardInstance | undefined): number {
  let n = 0;
  for (const [k, v] of Object.entries(inst?.counters ?? {})) {
    if (v <= 0) continue;
    if (k === "-1/-1" || /stun|étourdissement/i.test(k)) n -= v;
    else if (k === "+1/+1") n += v;
    else n += 0.5 * v;
  }
  return n;
}

/** The Ozolith : déplacer ses marqueurs seulement si ça aide (bons marqueurs sur sa créature, mauvais sur celle d'un adversaire). */
function ozolithWantsMove(s: GameState, me: number, data: Record<string, unknown>): boolean {
  const target = s.cards[data.to as string];
  if (!target || target.zone !== "battlefield") return false;
  const balance = counterBalance(s.cards[data.from as string]);
  const mine = sameTeam(s, target.controller, me);
  return balance > 0 ? mine : balance < 0 ? !mine : false;
}

export function valueAnywhere(db: CardDb, s: GameState, iid: string): number {
  const inst = s.cards[iid];
  if (!inst) return 0;
  return inst.zone === "battlefield" ? permanentValue(db, s, inst) : cardValue(db, s, inst);
}
