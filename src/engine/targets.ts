// Cibles des sorts et capacités.
import { isOpponent } from "./teams.ts";
import type { CardDb } from "../shared/cards.ts";
import { cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isLand, isPlaneswalker, isBattle, protectedFrom, protectedFromSource, emissaryProtects } from "./characteristics.ts";
import type { GameState, StackItem, Target } from "./types.ts";

export type TargetKind =
  | "any"
  | "creature"
  | "player"
  | "opponent"
  | "permanent"
  | "nonlandPermanent"
  | "creatureOrPlaneswalker"
  /** Une bataille. */
  | "battle"
  /** Une bataille ou un adversaire (Invasion of Regatha). */
  | "opponentOrBattle"
  | "nonblackCreature"
  | "creatureYouControl"
  | "artifact"
  | "artifactOrEnchantment"
  | "land"
  | "nonland"
  | "spell"
  | "creatureSpell"
  | "graveyardCard"
  | "creatureOpponent"
  | "nonlandPermanentOpponent"
  | "playerOrPlaneswalker"
  | "sliver"
  | "artifactCreaturePlaneswalker"
  | "nonbasicLandOpponent"
  | "humanOrArtifactOpponent"
  | "creatureOrPlaneswalkerOpponent"
  | "enchantment"
  | "artifactOrCreatureYouControl"
  | "artifactEnchantmentNonbasicOpponent"
  | "nonlandPermanentYouControl"
  | "permanentYouControl"
  /** Un adversaire ou un planeswalker. */
  | "opponentOrPlaneswalker"
  /** Carte de ton cimetière (préciser le type avec where). */
  | "yourGraveyardCard"
  /** Un sort ou un permanent non-terrain qu'un adversaire contrôle (Sink into Stupor). */
  | "spellOrNonlandPermanentOpponent"
  /** Un artefact ou une créature (Resculpt). */
  | "artifactOrCreature"
  /** Carte de ton cimetière, ou carte exilée que tu possèdes (préciser avec where) : Sorceress's Schemes. */
  | "yourGraveyardOrExileCard"
  /** Un artefact qu'un adversaire contrôle (Vandalblast). */
  | "artifactOpponent"
  /** Une carte d'artefact dans un cimetière ou un artefact sur le champ de bataille (Daretti, Ingenious Iconoclast). */
  | "artifactAnywhere"
  /** Une carte exilée (préciser avec where : exilée avec telle carte…). */
  | "exileCard"
  /** Une créature sur le champ de bataille ou une carte de créature dans un cimetière (Angel of Serenity). */
  | "creatureAnywhere"
  /** Un sort (n'importe lequel) ou un permanent (Venser, Shaper Savant). */
  | "spellOrPermanent"
  /** Un adversaire, une créature d'un adversaire ou un planeswalker d'un adversaire (Nicol Bolas, God-Pharaoh). */
  | "opponentOrOpponentPermanent"
  /** Une créature ou un joueur (Comet, Stellar Pup). */
  | "creatureOrPlayer"
  /** N'importe quel permanent qu'un adversaire contrôle. */
  | "permanentOpponent"
  /** Un sort ou une capacité (activée ou déclenchée) de la pile, filtré par `whereItem` (Redirect Lightning, Deflecting Swat…). */
  | "stackItem";

/** Identifiant stable d'une cible (joueur, carte ou capacité de la pile). */
export const targetKey = (t: Target) => (t.kind === "player" ? `p${t.player}` : t.kind === "card" ? t.iid : `a${t.id}`);
/** La cible qui désigne un élément de la pile : le sort (carte) ou la capacité / copie (par son identifiant). */
export const stackTarget = (item: StackItem): Target => (item.ability || !item.iid ? { kind: "ability", id: item.id } : { kind: "card", iid: item.iid });
/** Carte visée, s'il y en a une (sort ou permanent) ; absente pour un joueur ou une capacité. */
export const targetIid = (t: Target | undefined): string | undefined => (t?.kind === "card" ? t.iid : undefined);

export interface TargetSpec {
  kind: TargetKind;
  label: string;
  /** Pour `stackItem` : quels sorts et capacités de la pile conviennent. */
  whereItem?: (state: GameState, db: CardDb, item: StackItem, sourceIid?: string) => boolean;
  /** Condition supplémentaire (ex. valeur de mana ≤ 2). */
  where?: (state: GameState, db: CardDb, iid: string, sourceIid?: string) => boolean;
}

/** Une cible est-elle valide ? `sourceIid` sert aux protections et à l'hexproof. */
export function isValidTarget(state: GameState, db: CardDb, spec: TargetSpec, t: Target, caster: number, sourceIid?: string): boolean {
  if (spec.kind === "stackItem") {
    const item = t.kind === "ability" ? state.stack.find((s) => s.id === t.id && (s.ability || !s.iid)) : t.kind === "card" ? state.stack.find((s) => s.iid === t.iid && !s.ability) : undefined;
    return !!item && (!sourceIid || item.iid !== sourceIid) && (spec.whereItem?.(state, db, item, sourceIid) ?? true);
  }
  if (t.kind === "ability") return false;
  if (t.kind === "player") {
    const p = state.players[t.player];
    if (!p || p.lost) return false;
    if (p.protectedUntilNextTurn || p.ringProtection) return false; // protection contre tout
    if (state.battlefield.some((i) => state.cards[i]?.name === "Solitary Confinement" && state.cards[i].controller === t.player && !state.cards[i].suppressed)) return false; // linceul du joueur
    if (sourceIid && state.cards[sourceIid] && emissaryProtects(db, state, t.player, state.cards[sourceIid])) return false;
    if ((p.hexproofTurn === state.turn || state.livesTurn === state.turn) && isOpponent(state, caster, t.player)) return false; // The Needs of the Many, Everybody Lives!
    // Crystal Barricade : son contrôleur a la défense talismanique.
    if (isOpponent(state, caster, t.player) && state.battlefield.some((i) => state.cards[i]?.name === "Crystal Barricade" && state.cards[i].controller === t.player && !state.cards[i].suppressed)) return false;
    if (spec.kind === "opponent" || spec.kind === "opponentOrPlaneswalker" || spec.kind === "opponentOrOpponentPermanent" || spec.kind === "opponentOrBattle") return isOpponent(state, caster, t.player);
    return spec.kind === "any" || spec.kind === "player" || spec.kind === "playerOrPlaneswalker" || spec.kind === "creatureOrPlayer";
  }
  const inst = state.cards[t.iid];
  if (!inst) return false;
  if (sourceIid && state.cards[sourceIid] && emissaryProtects(db, state, inst, state.cards[sourceIid])) return false;
  if (spec.where && !spec.where(state, db, t.iid, sourceIid)) return false;
  const card = cardData(db, inst);

  if (spec.kind === "spell" || spec.kind === "creatureSpell") {
    if (inst.zone !== "stack") return false;
    return spec.kind === "spell" || isCreature(card);
  }
  if (spec.kind === "spellOrNonlandPermanentOpponent" && inst.zone === "stack") {
    const item = state.stack.find((s) => s.iid === t.iid && !s.ability);
    return !!item && isOpponent(state, caster, item.controller);
  }
  if (spec.kind === "spellOrPermanent" && inst.zone === "stack") return state.stack.some((s) => s.iid === t.iid && !s.ability);
  if (spec.kind === "graveyardCard") return inst.zone === "graveyard";
  if (spec.kind === "artifactAnywhere" && inst.zone === "graveyard") return isArtifact(card);
  if (spec.kind === "creatureAnywhere" && inst.zone === "graveyard") return isCreature(card);
  if (spec.kind === "exileCard") return inst.zone === "exile";
  if (spec.kind === "yourGraveyardCard") return inst.zone === "graveyard" && inst.owner === caster;
  if (spec.kind === "yourGraveyardOrExileCard") return (inst.zone === "graveyard" || inst.zone === "exile") && inst.owner === caster;

  if (inst.zone !== "battlefield") return false;
  if (isOpponent(state, caster, inst.controller) && (hasKeyword(db, state, inst, "Hexproof") || hasKeyword(db, state, inst, "Shroud"))) return false;
  if (inst.controller === caster && hasKeyword(db, state, inst, "Shroud")) return false;
  if (sourceIid && state.cards[sourceIid] && protectedFrom(db, inst, cardData(db, state.cards[sourceIid]).colors, state)) return false;
  if (sourceIid && state.cards[sourceIid] && hasKeyword(db, state, inst, "Protection from creatures") && isCreature(cardData(db, state.cards[sourceIid]))) return false;
  if (sourceIid && state.cards[sourceIid] && protectedFromSource(db, state, inst, state.cards[sourceIid])) return false;
  // Skrelv : défense talismanique contre une couleur.
  if (isOpponent(state, caster, inst.controller) && sourceIid && state.cards[sourceIid] && inst.grants.some((g) => g.startsWith("HexproofFrom:") && cardData(db, state.cards[sourceIid]).colors.includes(g.slice(13) as never))) return false;
  // Tam, Mindful First-Year : les autres créatures ont la défense talismanique contre chacune de leurs couleurs.
  if (isOpponent(state, caster, inst.controller) && sourceIid && state.cards[sourceIid] && isCreature(card) && inst.name !== "Tam, Mindful First-Year") {
    const tam = state.battlefield.some((i) => state.cards[i]?.name === "Tam, Mindful First-Year" && state.cards[i].controller === inst.controller && !state.cards[i].suppressed);
    const src = state.cards[sourceIid];
    const srcColors: string[] = src.grants.includes("AllColors") ? ["W", "U", "B", "R", "G"] : cardData(db, src).colors;
    const mine: string[] = inst.grants.includes("AllColors") ? ["W", "U", "B", "R", "G"] : card.colors;
    if (tam && srcColors.some((c) => mine.includes(c))) return false;
  }
  // Thrun : ne peut pas être ciblé par les sorts et capacités non-verts des adversaires.
  if (inst.name === "Thrun, Breaker of Silence" && !inst.suppressed && isOpponent(state, caster, inst.controller) && !(sourceIid && state.cards[sourceIid] && cardData(db, state.cards[sourceIid]).colors.includes("G"))) return false;

  switch (spec.kind) {
    case "any":
      // « N'importe quelle cible » : une créature, un joueur, un planeswalker ou une bataille (115.4).
      return isCreature(card) || isPlaneswalker(card) || isBattle(card);
    case "creatureOrPlaneswalker":
      return isCreature(card) || isPlaneswalker(card);
    case "battle":
    case "opponentOrBattle":
      return isBattle(card);
    case "creature":
    case "creatureOrPlayer":
      return isCreature(card);
    case "opponentOrOpponentPermanent":
      return isOpponent(state, caster, inst.controller) && (isCreature(card) || isPlaneswalker(card));
    case "permanentOpponent":
      return isOpponent(state, caster, inst.controller);
    case "creatureOpponent":
      return isCreature(card) && isOpponent(state, caster, inst.controller);
    case "nonlandPermanentOpponent":
    case "spellOrNonlandPermanentOpponent":
      return !isLand(card) && isOpponent(state, caster, inst.controller);
    case "artifactOrCreature":
      return isArtifact(card) || isCreature(card);
    case "playerOrPlaneswalker":
    case "opponentOrPlaneswalker":
      return isPlaneswalker(card);
    case "sliver":
      return isCreature(card) && hasCreatureType(db, state, inst, "Sliver");
    case "artifactCreaturePlaneswalker":
      return isArtifact(card) || isCreature(card) || isPlaneswalker(card);
    case "nonbasicLandOpponent":
      return isLand(card) && !card.typeLine.includes("Basic") && isOpponent(state, caster, inst.controller);
    case "humanOrArtifactOpponent":
      return isOpponent(state, caster, inst.controller) && (isArtifact(card) || (isCreature(card) && hasCreatureType(db, state, inst, "Human")));
    case "creatureOrPlaneswalkerOpponent":
      return isOpponent(state, caster, inst.controller) && (isCreature(card) || isPlaneswalker(card));
    case "enchantment":
      return isEnchantment(card);
    case "artifactOrCreatureYouControl":
      return inst.controller === caster && (isArtifact(card) || isCreature(card));
    case "artifactEnchantmentNonbasicOpponent":
      return isOpponent(state, caster, inst.controller) && (isArtifact(card) || isEnchantment(card) || (isLand(card) && !card.typeLine.includes("Basic")));
    case "creatureYouControl":
      return isCreature(card) && inst.controller === caster;
    case "nonlandPermanentYouControl":
      return !isLand(card) && inst.controller === caster;
    case "permanentYouControl":
      return inst.controller === caster;
    case "nonblackCreature":
      return isCreature(card) && !card.colors.includes("B");
    case "permanent":
    case "spellOrPermanent":
      return true;
    case "nonlandPermanent":
    case "nonland":
      return !isLand(card);
    case "artifact":
      return isArtifact(card);
    case "artifactAnywhere":
      return isArtifact(card);
    case "creatureAnywhere":
      return isCreature(card);
    case "artifactOpponent":
      return isArtifact(card) && isOpponent(state, caster, inst.controller);
    case "artifactOrEnchantment":
      return isArtifact(card) || isEnchantment(card);
    case "land":
      return isLand(card);
    default:
      return false;
  }
}

/** Liste toutes les cibles possibles (pour l'interface et les choix automatiques). */
export function possibleTargets(state: GameState, db: CardDb, spec: TargetSpec, caster: number, sourceIid?: string): Target[] {
  const out: Target[] = [];
  for (const p of state.players) {
    const t: Target = { kind: "player", player: p.id };
    if (isValidTarget(state, db, spec, t, caster, sourceIid)) out.push(t);
  }
  if (spec.kind === "stackItem") {
    for (const item of state.stack) {
      const t = stackTarget(item);
      if (isValidTarget(state, db, spec, t, caster, sourceIid)) out.push(t);
    }
    return out;
  }
  const spells = state.stack.map((s) => s.iid).filter((x): x is string => !!x);
  const pool =
    spec.kind === "spellOrNonlandPermanentOpponent" || spec.kind === "spellOrPermanent"
      ? [...spells, ...state.battlefield]
      : spec.kind === "spell" || spec.kind === "creatureSpell"
      ? spells
      : spec.kind === "artifactAnywhere" || spec.kind === "creatureAnywhere"
        ? [...state.battlefield, ...state.players.flatMap((p) => p.graveyard)]
      : spec.kind === "exileCard"
        ? state.players.flatMap((p) => p.exile)
      : spec.kind === "graveyardCard" || spec.kind === "yourGraveyardCard"
        ? state.players.flatMap((p) => p.graveyard)
        : spec.kind === "yourGraveyardOrExileCard"
        ? state.players.flatMap((p) => [...p.graveyard, ...p.exile])
        : state.battlefield;
  for (const iid of pool) {
    const t: Target = { kind: "card", iid };
    if (isValidTarget(state, db, spec, t, caster, sourceIid)) out.push(t);
  }
  return out;
}
