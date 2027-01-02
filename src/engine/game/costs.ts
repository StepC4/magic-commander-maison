// Moteur : coûts des sorts (taxe du commandant, réductions, coûts alternatifs) et paiement du mana.
import type { CardDb, Card } from "../../shared/cards.ts";
import { scriptFor, type AltCost } from "../cardScripts.ts";
import { subtypes, hasCreatureType, censorInPlay, isPhyrexianCard, abilitiesLost, cardData, battlefieldOf, isArtifact, isInstant, isSorcery, isLand, isPermanentCard, grantsFor, isCreature, isLegendary, isPlaneswalker, hasFlash } from "../characteristics.ts";
import { parseCost, type ParsedCost, payCost } from "../mana.ts";
import { log, lifeLocked, payLife } from "../ops.ts";
import { hasPriority, isOpponent, activeTeam } from "../teams.ts";
import type { GameState, CardInstance, ManaColor, RestrictedMana } from "../types.ts";
import { RuleError } from "./setup.ts";
import { isSorcerySpeed, manaQualifies, tapForMana } from "./lands.ts";
import { planManaPayment } from "./queries.ts";

// ───────────────────────── Sorts et pile ─────────────────────────

/** Muldrotha : type sous lequel cette carte de permanent peut être jouée depuis le cimetière ce tour-ci, ou null. */
export function muldrothaType(db: CardDb, state: GameState, player: number, inst: CardInstance): string | null {
  if (inst.zone !== "graveyard" || inst.owner !== player || state.activePlayer !== player) return null;
  if (!battlefieldOf(state, player).some((i) => i.name === "Muldrotha, the Gravetide" && !abilitiesLost(db, state, i))) return null;
  const used = state.players[player].muldrotha;
  const types = cardData(db, inst).typeLine.split("—")[0];
  return ["Land", "Creature", "Artifact", "Enchantment", "Planeswalker", "Battle"].find((t) => types.includes(t) && !(used?.turn === state.turn && used.types.includes(t))) ?? null;
}

export function useMuldrotha(db: CardDb, state: GameState, player: number, inst: CardInstance) {
  const type = muldrothaType(db, state, player, inst);
  if (!type) return;
  const p = state.players[player];
  p.muldrotha = { turn: state.turn, types: [...(p.muldrotha?.turn === state.turn ? p.muldrotha.types : []), type] };
}

/** Serra Paragon : la Paragon (pas encore utilisée ce tour) qui permet de jouer cette carte depuis le cimetière, ou null. */
export function paragonFor(db: CardDb, state: GameState, player: number, inst: CardInstance): CardInstance | null {
  if (inst.zone !== "graveyard" || inst.owner !== player || state.activePlayer !== player) return null;
  const card = cardData(db, inst);
  if (!isLand(card) && (!isPermanentCard(card) || card.cmc > 3)) return null;
  return battlefieldOf(state, player).find((i) => i.name === "Serra Paragon" && !i.activations.paragon && !abilitiesLost(db, state, i)) ?? null;
}

export function useParagon(db: CardDb, state: GameState, player: number, inst: CardInstance) {
  const p = paragonFor(db, state, player, inst);
  if (p) p.activations.paragon = 1;
}

/** Brisela : les adversaires ne lancent pas de sorts de valeur de mana 3 ou moins. */
export function brisealaLocks(state: GameState, player: number): boolean {
  return state.battlefield.some((i) => {
    const c = state.cards[i];
    return !!c && !c.suppressed && c.copied?.name === "Brisela, Voice of Nightmares" && isOpponent(state, c.controller, player);
  });
}

export function commanderTax(state: GameState, inst: CardInstance): number {
  return inst.zone === "command" ? 2 * (state.players[inst.owner].commanderCasts[inst.iid] ?? 0) : 0;
}

/** Réductions de coût (Etherium Sculptor, Animar…) pour ce sort. */
export function costReduction(db: CardDb, state: GameState, player: number, spell: CardInstance): number {
  let n = 0;
  for (const src of state.battlefield.map((i) => state.cards[i])) {
    if (!src || abilitiesLost(db, state, src)) continue;
    for (const r of scriptFor(db, cardData(db, src)).costReductions) {
      if (src.controller === player || r.global) n += r.amount(db, state, src, spell);
    }
  }
  // Éminence : le commandant agit aussi depuis la zone de commandement.
  for (const iid of state.players[player].command) {
    const src = state.cards[iid];
    if (!src || src.iid === spell.iid) continue;
    for (const r of scriptFor(db, cardData(db, src)).costReductions) if (r.eminence) n += r.amount(db, state, src, spell);
  }
  // Saheeli, the Gifted : le prochain sort de ce tour a l'affinité pour les artefacts.
  if (state.players[player].affinityTurn === state.turn) n += battlefieldOf(state, player).filter((i) => isArtifact(cardData(db, i))).length;
  const self = scriptFor(db, cardData(db, spell)).selfReduction;
  if (self) n += self(db, state, player, spell);
  // Academy Loremaster : les sorts de ce joueur coûtent plus cher ce tour-ci.
  const tax = state.players[player].spellTax;
  if (tax && tax.turn === state.turn) n -= tax.n;
  return n;
}

/** Mana coloré retiré du coût (Morophon). */
export function coloredReduction(db: CardDb, state: GameState, player: number, spell: CardInstance): ManaColor[] {
  const out: ManaColor[] = [];
  for (const src of battlefieldOf(state, player)) {
    for (const r of scriptFor(db, cardData(db, src)).costReductions) if (r.colored) out.push(...r.colored(db, state, src, spell));
  }
  const own = scriptFor(db, cardData(db, spell)).selfColored;
  if (own) out.push(...own(db, state, player, spell));
  return out;
}

/** Mode de lancement d'une carte : ceux de son script, plus « présage » (carte présagée en exil). */
export function findAlt(db: CardDb, card: Card, mode: string | undefined): AltCost | undefined {
  if (!mode) return undefined;
  if (mode === "foretell") return foretellAlt(db, card);
  if (mode === "aluren") return alurenAlt(db, card);
  if (mode === "omnipresence") return omnipresenceAlt(db, card);
  if (mode === "rooftop") return rooftopAlt(db, card);
  if (mode === "emblemFree") return emblemFreeAlt(db, card);
  if (mode === "hulkFree") return hulkFreeAlt(db, card);
  if (mode === "defiler") return defilerAlt(db, card);
  if (mode === "citadel") return citadelAlt(db, card);
  if (mode === "haakon") return haakonAlt(db, card);
  if (mode === "ashlingEvoke") return ashlingEvoke(db, card);
  if ((mode === "yardcast" || mode.startsWith("yardcast:")) && (isInstant(card) || isSorcery(card))) return yardcastAlts(db, card).find((a) => a.key === mode);
  if (mode === "breach" || mode.startsWith("breach:")) return breachModes(db, card, isInstant(card)).find((a) => a.key === mode);
  if (mode === "forageFood" || mode === "forageGrave") return forageAlts(db, card).find((a) => a.key === mode);
  return scriptFor(db, card).spell?.alt?.find((a) => a.key === mode);
}

/**
 * Defiler of Vigor : coût supplémentaire facultatif des sorts de permanent verts (payer 2 PV),
 * qui coûtent alors {G} de moins. Proposé comme un mode de lancement à part.
 */
function defilerAlt(db: CardDb, card: Card): AltCost {
  const base = card.manaCost.split(" // ")[0];
  return { key: "defiler", label: "Defiler of Vigor : payer 2 PV pour {G} de moins", cost: base.replace("{G}", ""), life: 2, targets: scriptFor(db, card).spell?.targets ?? [] };
}

function defilerAlts(db: CardDb, state: GameState, player: number, inst: CardInstance): AltCost[] {
  const card = cardData(db, inst);
  if (isLand(card) || !isPermanentCard(card) || !card.colors.includes("G") || !card.manaCost.split(" // ")[0].includes("{G}")) return [];
  const defiler = battlefieldOf(state, player).some((i) => cardData(db, i).name === "Defiler of Vigor" && !abilitiesLost(db, state, i));
  return defiler ? [defilerAlt(db, card)] : [];
}

function ashlingEvoke(db: CardDb, card: Card): AltCost {
  return { key: "ashlingEvoke", label: "Évocation {4} (Ashling)", cost: "{4}", targets: scriptFor(db, card).spell?.targets ?? [] };
}

/** Aluren : lancer une créature de valeur de mana 3 ou moins sans payer son coût de mana, comme si elle avait le flash. */
function alurenAlt(db: CardDb, card: Card): AltCost {
  return { key: "aluren", label: "Aluren : sans payer son coût de mana", cost: "", targets: scriptFor(db, card).spell?.targets ?? [], instant: true };
}

/** Omnipresence : sans payer son coût de mana (à la vitesse normale du sort). */
function omnipresenceAlt(db: CardDb, card: Card): AltCost {
  return { key: "omnipresence", label: "Omnipresence : sans payer son coût de mana", cost: "", targets: scriptFor(db, card).spell?.targets ?? [], instant: isInstant(card) || card.keywords.includes("Flash") };
}

/** Rooftop Storm : payer {0} au lieu du coût de mana d'un sort de créature Zombie. */
function rooftopAlt(db: CardDb, card: Card): AltCost {
  return { key: "rooftop", label: "Rooftop Storm : payer {0}", cost: "", targets: scriptFor(db, card).spell?.targets ?? [] };
}

/** Emblème de Tamiyo, Field Researcher : lancer un sort de sa main sans payer son coût de mana. */
function emblemFreeAlt(db: CardDb, card: Card): AltCost {
  return { key: "emblemFree", label: "Emblème de Tamiyo : sans payer son coût de mana", cost: "", targets: scriptFor(db, card).spell?.targets ?? [], instant: isInstant(card) };
}

/** World War Hulk : le prochain sort de créature rouge ou verte du tour se lance sans payer son coût de mana. */
function hulkFreeAlt(db: CardDb, card: Card): AltCost {
  return { key: "hulkFree", label: "World War Hulk : sans payer son coût de mana", cost: "", targets: scriptFor(db, card).spell?.targets ?? [], instant: false };
}

/** Coût de présage : celui écrit sur la carte, sinon son coût de mana réduit de {2} (Ethereal Valkyrie). */
export function foretellAlt(db: CardDb, card: Card): AltCost {
  const own = /Foretell (\{[^ ]+\})/.exec(card.oracleText)?.[1];
  let cost = own;
  if (!cost) {
    const base = card.manaCost.split(" // ")[0];
    const parsed = parseCost(base);
    const generic = Math.max(0, parsed.generic - 2);
    cost = (generic ? `{${generic}}` : "") + base.replace(/\{\d+\}/g, "");
  }
  return { key: "foretell", label: `Présage ${cost}`, cost, targets: scriptFor(db, card).spell?.targets ?? [], instant: false };
}

/** Coût de lancement d'un sort, selon le mode choisi (surcharge…). */
export function spellManaCost(db: CardDb, inst: CardInstance, mode?: string): string {
  if (inst.zone === "exile" && (inst.playable?.free || inst.playable?.byLife) && !mode) return ""; // complot : sans payer son coût
  if (inst.zone === "exile" && inst.playable?.cost && !mode) return inst.playable.cost;
  const card = cardData(db, inst);
  const alt = findAlt(db, card, mode);
  if (!alt && scriptFor(db, card).spell?.baseCost) return scriptFor(db, card).spell!.baseCost!;
  return alt ? alt.cost : card.manaCost.split(" // ")[0]; // carte scindée : la première moitié
}

/** Ajustement du mana générique (taxe de commandant, X, réductions). Peut être négatif. */
export function genericAdjustment(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, mode?: string): number {
  return asAdventure(db, inst, mode, () => genericAdjustmentOf(db, state, player, inst, x, mode));
}

/**
 * Calcule `fn` avec la carte vue comme son aventure si `mode` est son aventure : les réductions voient
 * un éphémère ou un rituel (Witherbloom donne l'affinité à Fungus Frolic, Lasting Fayth, Reactor Raid).
 */
export function asAdventure<T>(db: CardDb, inst: CardInstance, mode: string | undefined, fn: () => T): T {
  if (!mode || inst.adventureCasting || !findAlt(db, cardData(db, inst), mode)?.adventure) return fn();
  inst.adventureCasting = true;
  try {
    return fn();
  } finally {
    delete inst.adventureCasting;
  }
}

function genericAdjustmentOf(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, mode?: string): number {
  const cost = parseCost(spellManaCost(db, inst, mode));
  const adjust = commanderTax(state, inst) + cost.x * x - costReduction(db, state, player, inst);
  if (!trinisphere(db, state)) return adjust;
  // Trinisphere : un sort qui coûterait moins de trois manas coûte trois manas (après les autres modifications).
  const colored = { ...cost.colored };
  for (const c of coloredReduction(db, state, player, inst)) if ((colored[c] ?? 0) > 0) colored[c]!--;
  const fixed = Object.values(colored).reduce((a, b) => a + (b ?? 0), 0) + cost.hybrid.length + cost.phyrexian.length + cost.snow;
  const generic = Math.max(0, cost.generic + adjust);
  if (generic + fixed >= 3) return adjust;
  return generic + (3 - generic - fixed) - cost.generic;
}

/** Trinisphere dégagé sur le champ de bataille (avec ses capacités). */
export function trinisphere(db: CardDb, state: GameState): boolean {
  return state.battlefield.some((i) => {
    const t = state.cards[i];
    return !!t && !t.tapped && cardData(db, t).name === "Trinisphere" && !abilitiesLost(db, state, t);
  });
}

/** La carte est-elle sur le dessus de la bibliothèque, et peut-on la lancer de là (Realmwalker) ? */
export function castableFromTop(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (inst.zone !== "library" || inst.owner !== player || state.players[player].library[0] !== inst.iid) return false;
  return grantsFor(db, state, inst).some((g) => g.st.castFromTop && g.grantor.controller === player);
}

/** Peut-on regarder le dessus de sa bibliothèque à tout moment (Realmwalker) ? */
export function canSeeTop(db: CardDb, state: GameState, player: number): boolean {
  return battlefieldOf(state, player).some((i) => /You may look at the top card of your library any time|Play with the top card of your library revealed/.test(cardData(db, i).oracleText));
}

/** La carte (en exil…) peut-elle être jouée par ce joueur grâce à un effet ? */
export function playableBy(state: GameState, player: number, inst: CardInstance, db?: CardDb): boolean {
  // Squee, the Immortal : « Vous pouvez lancer cette carte depuis votre cimetière ou depuis l'exil. »
  if (inst.name === "Squee, the Immortal" && inst.owner === player && (inst.zone === "graveyard" || inst.zone === "exile")) return true;
  // Gravecrawler : « Vous pouvez lancer cette carte depuis votre cimetière tant que vous contrôlez un Zombie. »
  if (inst.name === "Gravecrawler" && inst.owner === player && inst.zone === "graveyard" && db && battlefieldOf(state, player).some((i) => hasCreatureType(db, state, i, "Zombie"))) return true;
  const pl = inst.playable;
  if (!pl || pl.player !== player) return false;
  if (pl.fromTurn !== undefined && state.turn < pl.fromTurn) return false;
  if (pl.until !== undefined && state.turn > pl.until) return false;
  if (pl.tokenAttack && state.players[player].tokenAttackTurn !== state.turn) return false;
  if (pl.via !== undefined && (state.cards[pl.via]?.zone !== "battlefield" || state.cards[pl.via].controller !== player || state.cards[pl.via].suppressed)) return false;
  if (pl.byLife !== undefined && (state.activePlayer !== player || state.cards[pl.byLife]?.zone !== "battlefield" || state.cards[pl.byLife].controller !== player)) return false;
  return true;
}

/** Bolas's Citadel : la carte du dessus de la bibliothèque se lance en payant des PV égaux à sa valeur de mana. */
export function citadelTop(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (inst.zone !== "library" || inst.owner !== player || state.players[player].library[0] !== inst.iid) return false;
  return battlefieldOf(state, player).some((i) => cardData(db, i).name === "Bolas's Citadel" && !abilitiesLost(db, state, i));
}

function citadelAlt(db: CardDb, card: Card): AltCost {
  return { key: "citadel", label: `Bolas's Citadel : payer ${card.cmc} PV au lieu de son coût de mana`, cost: "", life: card.cmc, targets: scriptFor(db, card).spell?.targets ?? [] };
}

function haakonAlt(db: CardDb, card: Card): AltCost {
  const cost = card.manaCost.split(" // ")[0];
  return { key: "haakon", label: `Depuis le cimetière ${cost} (Haakon)`, cost, targets: scriptFor(db, card).spell?.targets ?? [], fromGraveyard: true, retrace: true, instant: isInstant(card) || card.keywords.includes("Flash") };
}

/** Haakon, Stromgald Scourge : ce sort se lance-t-il depuis le cimetière grâce à lui ? */
function haakonAllows(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (cardData(db, inst).name === "Haakon, Stromgald Scourge") return true;
  return hasCreatureType(db, state, inst, "Knight") && battlefieldOf(state, player).some((i) => cardData(db, i).name === "Haakon, Stromgald Scourge" && !abilitiesLost(db, state, i));
}

/** Modes de lancement possibles pour cette carte (sans compter le mode normal). */
export function altModes(db: CardDb, state: GameState, player: number, inst: CardInstance): AltCost[] {
  // Carte présagée : seulement pour son coût de présage, à partir du tour suivant.
  if (inst.zone === "exile" && inst.foretoldTurn !== undefined) return inst.owner === player && state.turn > inst.foretoldTurn && !isLand(cardData(db, inst)) ? [foretellAlt(db, cardData(db, inst))] : [];
  if (inst.zone === "library" && citadelTop(db, state, player, inst) && !isLand(cardData(db, inst))) return [...defilerAlts(db, state, player, inst), citadelAlt(db, cardData(db, inst))];
  if (inst.zone === "exile" || inst.zone === "library") return defilerAlts(db, state, player, inst); // depuis l'exil : la créature seulement
  // Suite (aftermath) : la seconde moitié se lance seulement depuis le cimetière de son propriétaire.
  const fromYard = inst.zone === "graveyard";
  const card = cardData(db, inst);
  const own = (scriptFor(db, card).spell?.alt ?? []).filter(
    (a) => !!a.fromGraveyard === fromYard && (!fromYard || inst.owner === player) && (!a.available || a.available(db, state, player, inst)),
  );
  if (fromYard && graveyardCastAlt(db, state, player, inst)) own.push(...yardcastAlts(db, card));
  if (fromYard) own.push(...breachAlts(db, state, player, inst));
  // Haakon se lance depuis son cimetière ; tant qu'il est en jeu, les sorts de Chevalier aussi.
  if (fromYard && inst.owner === player && !isLand(card) && card.manaCost && haakonAllows(db, state, player, inst)) {
    own.push(haakonAlt(db, card));
  }
  // Six : pendant ton tour, les cartes de permanent non-terrain de ton cimetière ont le rappel.
  if (fromYard && inst.owner === player && state.activePlayer === player && !isLand(card) && isPermanentCard(card) && card.manaCost && battlefieldOf(state, player).some((i) => cardData(db, i).name === "Six" && !abilitiesLost(db, state, i)))
    own.push({ key: "retraceSix", label: `Rappel ${card.manaCost.split(" // ")[0]}, défausser un terrain (Six)`, cost: card.manaCost.split(" // ")[0], targets: scriptFor(db, card).spell?.targets ?? [], fromGraveyard: true, retrace: true, additional: { label: "une carte de terrain", zone: "hand", discard: true, filter: (d, _s, i) => isLand(cardData(d, i)) } });
  // Osteomancer Adept : jusqu'à la fin du tour, les sorts de créature du cimetière se lancent en fourrageant en plus.
  if (fromYard && inst.owner === player && isCreature(card) && card.manaCost && state.players[player].forageTurn === state.turn) own.push(...forageAlts(db, card));
  const aluren = !fromYard && isCreature(card) && card.cmc <= 3 && state.battlefield.some((i) => state.cards[i]?.name === "Aluren" && !abilitiesLost(db, state, state.cards[i]));
  // Omnipresence : les sorts de la main dont la valeur de mana ne dépasse pas le nombre de ses créatures se lancent sans payer leur coût de mana.
  const omni = inst.zone === "hand" && !isLand(card) && battlefieldOf(state, player).some((i) => cardData(db, i).name === "Omnipresence" && !abilitiesLost(db, state, i)) && card.cmc <= battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).length;
  const tamiyo = inst.zone === "hand" && !isLand(card) && !!state.players[player].emblems?.includes("tamiyoFree");
  const hulk = inst.zone === "hand" && isCreature(card) && state.players[player].hulkFree?.turn === state.turn && (card.colors.includes("R" as never) || card.colors.includes("G" as never));
  // Ashling, the Limitless : les sorts de permanent Élémental lancés de la main ont l'évocation {4}.
  const ashling = inst.zone === "hand" && !isLand(card) && isPermanentCard(card) && hasCreatureType(db, state, inst, "Elemental") && battlefieldOf(state, player).some((i) => cardData(db, i).name === "Ashling, the Limitless" && !abilitiesLost(db, state, i));
  // Hunting Velociraptor : les sorts de Dinosaure ont la rôde {2}{R}.
  const hit = state.players[player].combatTypes;
  const prowl =
    (inst.zone === "hand" || inst.zone === "command") && !isLand(card) && hit?.turn === state.turn &&
    hasCreatureType(db, state, inst, "Dinosaur") &&
    (hit.types.includes("*") || card.keywords.includes("Changeling") || (card.typeLine.split("—")[1]?.trim().split(" ") ?? []).some((t) => hit.types.includes(t))) &&
    battlefieldOf(state, player).some((i) => cardData(db, i).name === "Hunting Velociraptor" && !abilitiesLost(db, state, i));
  if (prowl) own.push({ key: "prowlDino", label: "Rôde {2}{R} (Hunting Velociraptor)", cost: "{2}{R}", targets: scriptFor(db, card).spell?.targets ?? [] });
  const rooftop = !fromYard && isCreature(card) && hasCreatureType(db, state, inst, "Zombie") && battlefieldOf(state, player).some((i) => cardData(db, i).name === "Rooftop Storm" && !abilitiesLost(db, state, i));
  return [...(rooftop ? [rooftopAlt(db, card)] : []), ...(ashling ? [ashlingEvoke(db, card)] : []), ...own, ...(aluren ? [alurenAlt(db, card)] : []), ...(omni ? [omnipresenceAlt(db, card)] : []), ...(tamiyo ? [emblemFreeAlt(db, card)] : []), ...(hulk ? [hulkFreeAlt(db, card)] : []), ...defilerAlts(db, state, player, inst)];
}

/** Fourrager (exiler trois cartes de son cimetière, ou sacrifier une Nourriture) en plus du coût de mana. */
function forageAlts(db: CardDb, card: Card): AltCost[] {
  const cost = card.manaCost.split(" // ")[0];
  const base = { cost, targets: scriptFor(db, card).spell?.targets ?? [], fromGraveyard: true };
  return [
    { ...base, key: "forageFood", label: `${cost} en fourrageant (sacrifier une Nourriture)`, retrace: true, additional: { label: "une Nourriture", zone: "battlefield", filter: (d, _s, i) => subtypes(cardData(d, i)).includes("Food") } },
    { ...base, key: "forageGrave", label: `${cost} en fourrageant (exiler trois autres cartes de ton cimetière)`, escape: 3 },
  ];
}

/** Underworld Breach : chaque carte non-terrain de son cimetière a l'évasion (son coût de mana, exiler trois autres cartes). */
function breachAlts(db: CardDb, state: GameState, player: number, inst: CardInstance): AltCost[] {
  const card = cardData(db, inst);
  const cost = card.manaCost.split(" // ")[0];
  if (inst.zone !== "graveyard" || inst.owner !== player || isLand(card) || !cost) return [];
  if (state.players[player].graveyard.filter((i) => i !== inst.iid).length < 3) return [];
  // Jurassic Park : chaque carte de Dinosaure de son cimetière a l'évasion.
  const park = hasCreatureType(db, state, inst, "Dinosaur") && battlefieldOf(state, player).some((i) => cardData(db, i).name === "Jurassic Park" && !abilitiesLost(db, state, i));
  if (!park && !battlefieldOf(state, player).some((i) => cardData(db, i).name === "Underworld Breach" && !abilitiesLost(db, state, i))) return [];
  return breachModes(db, card, isInstant(card) || hasFlash(db, state, inst));
}

function breachModes(db: CardDb, card: Card, instant: boolean): AltCost[] {
  const cost = card.manaCost.split(" // ")[0];
  const spell = scriptFor(db, card).spell;
  const base: AltCost = { key: "breach", label: `Évasion ${cost}, exiler trois autres cartes de ton cimetière`, cost, targets: spell?.targets ?? [], fromGraveyard: true, escape: 3, instant };
  const modes = (spell?.alt ?? [])
    .filter((a) => !a.fromGraveyard && !a.adventure && !a.life && a.cost === cost)
    .map((a): AltCost => ({ ...base, key: `breach:${a.key}`, label: `${a.label} — évasion (exiler trois autres cartes)`, targets: a.targets, additional: a.additional, resolve: a.resolve }));
  return [base, ...modes];
}

/**
 * Lancer un éphémère ou un rituel depuis un cimetière pour son coût de mana, puis l'exiler :
 * flashback donné par Past in Flames / Will of the Jeskai, emblème de Jaya Ballard (son cimetière),
 * The Great Work, chapitre III (n'importe quel cimetière).
 */
export function graveyardCastAlt(db: CardDb, state: GameState, player: number, inst: CardInstance): AltCost | null {
  if (inst.zone !== "graveyard") return null;
  const card = cardData(db, inst);
  if (!isInstant(card) && !isSorcery(card)) return null;
  const p = state.players[player];
  const own = inst.owner === player && ((p.flashbackGrant?.turn === state.turn && p.flashbackGrant.iids.includes(inst.iid)) || !!p.emblems?.includes("jaya"));
  if (!own && p.anyGraveyardTurn !== state.turn) return null;
  return yardcastAlts(db, card)[0];
}

/**
 * Modes « lancé depuis un cimetière pour son coût de mana, puis exilé » (voir graveyardCastAlt) :
 * le mode normal, plus chaque autre mode d'un sort modal qui coûte son coût de mana (Abrade, Untimely Malfunction…).
 */
function yardcastAlts(db: CardDb, card: Card): AltCost[] {
  const spell = scriptFor(db, card).spell;
  const cost = card.manaCost.split(" // ")[0];
  const base: AltCost = {
    key: "yardcast",
    label: `Depuis le cimetière pour ${cost || "{0}"} (puis exilé)`,
    cost,
    targets: spell?.targets ?? [],
    fromGraveyard: true,
    instant: isInstant(card),
    resolve: (ctx) => (spell ? spell.resolve(ctx) : log(ctx.state, `Note : l'effet de ${card.name} n'est pas encore programmé : appliquez-le avec les outils manuels.`)),
  };
  const modes = (spell?.alt ?? [])
    .filter((a) => !a.fromGraveyard && !a.adventure && !a.life && a.cost === cost)
    .map((a): AltCost => ({ ...base, key: `yardcast:${a.key}`, label: `${a.label} — depuis le cimetière (puis exilé)`, targets: a.targets, additional: a.additional, available: a.available, resolve: a.resolve ?? base.resolve }));
  return [base, ...modes];
}

/** Un sort avec la fraction de seconde est sur la pile. */
export function splitSecond(db: CardDb, state: GameState): boolean {
  return state.stack.some((s) => !s.ability && !!s.iid && !!state.cards[s.iid] && cardData(db, state.cards[s.iid]).keywords.includes("Split second"));
}

export function canCastNow(db: CardDb, state: GameState, player: number, inst: CardInstance, mode?: string): boolean {
  // Lancée pendant la résolution d'une capacité (Conduit of Worlds) : ni priorité ni moment à respecter (608.2g).
  const during = state.resolutionCast?.iid === inst.iid && state.resolutionCast.player === player && state.resolutionCast.turn === state.turn && (state.pending?.kind === "castNow" || !state.pending);
  if (!during && (state.pending || !hasPriority(state, player))) return false;
  // Irencrag Feat : plus qu'un seul sort ce tour-ci.
  const limit = state.players[player].castLimit;
  if (limit?.turn === state.turn && state.players[player].spellsCast >= limit.n) return false;
  if (limit?.turn === state.turn && limit.only && limit.only !== inst.iid) return false;
  // Phyrexian Censor : chaque joueur ne peut lancer qu'un sort non-Phyrexian par tour.
  if (state.players[player].nonPhyrexianCast === state.turn && censorInPlay(state) && !isPhyrexianCard(cardData(db, inst))) return false;
  // Weathered Runestone : personne ne lance de sorts depuis un cimetière ni une bibliothèque.
  if ((inst.zone === "graveyard" || inst.zone === "library") && state.battlefield.some((i) => state.cards[i]?.name === "Weathered Runestone" && !state.cards[i].suppressed)) return false;
  const fromTop = castableFromTop(db, state, player, inst) || (mode === "citadel" && citadelTop(db, state, player, inst));
  const yardcast = !!mode && (mode === "yardcast" || mode.startsWith("yardcast:")) && !!graveyardCastAlt(db, state, player, inst);
  const aftermath = inst.zone === "graveyard" && !!mode && (inst.owner === player || yardcast) && altModes(db, state, player, inst).some((a) => a.key === mode);
  const foretold = inst.zone === "exile" && inst.foretoldTurn !== undefined;
  if (foretold && mode !== "foretell") return false;
  const fromExile = ((inst.zone === "exile" || inst.zone === "graveyard") && playableBy(state, player, inst, db)) || (!mode && (!!muldrothaType(db, state, player, inst) || !!paragonFor(db, state, player, inst))) || aftermath || (foretold && altModes(db, state, player, inst).length > 0);
  if (!during && !fromExile && (!(inst.zone === "hand" || (inst.zone === "command" && inst.isCommander) || fromTop) || inst.owner !== player)) return false;
  const card = cardData(db, inst);
  // Haakon ne se lance que depuis un cimetière.
  if (card.name === "Haakon, Stromgald Scourge" && inst.zone !== "graveyard") return false;
  // Terrain avec une aventure (Zanarkand // Lasting Fayth) : seule l'aventure se lance.
  if (isLand(card) && !(mode && findAlt(db, card, mode)?.adventure)) return false;
  if (state.players[player].noncreatureLock !== undefined && !isCreature(card)) return false;
  // Deafening Silence : un seul sort non-créature par joueur et par tour.
  const spent = state.players[player].noncreatureCast;
  if (!isCreature(card) && spent?.turn === state.turn && spent.n >= 1 && state.battlefield.some((i) => state.cards[i]?.name === "Deafening Silence" && !state.cards[i].suppressed)) return false;
  // Fraction de seconde (Stonewood Invocation) : personne ne lance de sort tant que ce sort est sur la pile.
  if (splitSecond(db, state)) return false;
  // Sans coût de mana (Mox Tantalite, Lotus Bloom) : ne se lance pas normalement (suspension, ou sans payer son coût).
  if (!mode && !fromExile && !card.manaCost) return false;
  // Rituel légendaire : seulement si l'on contrôle une créature ou un planeswalker légendaire.
  if (isLegendary(card) && isSorcery(card) && !battlefieldOf(state, player).some((i) => isLegendary(cardData(db, i)) && (isCreature(cardData(db, i)) || isPlaneswalker(cardData(db, i))))) return false;
  if (barracudaLocked(db, state, player)) return false;
  if (inst.zone !== "hand" && state.turn < (state.players[player].handOnly ?? 0)) return false;
  if (card.cmc <= 3 && !/\{X\}/.test(card.manaCost) && brisealaLocks(state, player)) return false;
  // « Ne lancez ce sort que pendant… » (Illusionist's Gambit).
  const castable = scriptFor(db, card).spell?.castable;
  if (castable && !castable(db, state, player)) return false;
  // Teferi, Time Raveler : les adversaires ne lancent de sorts qu'à la vitesse d'un rituel.
  const raveled = !isSorcerySpeed(state, player) && state.battlefield.some((i) => state.cards[i]?.name === "Teferi, Time Raveler" && !state.cards[i].suppressed && isOpponent(state, state.cards[i].controller, player));
  if (raveled) return false;
  if (during) return true;
  if (fromExile && inst.playable?.sorcery) return isSorcerySpeed(state, player);
  if (mode) {
    const alt = altModes(db, state, player, inst).find((a) => a.key === mode);
    if (!alt) return false;
    const instant = typeof alt.instant === "function" ? alt.instant(db, state, player) : alt.instant;
    if (instant) return true;
  }
  // Final-Word Phantom : flash pendant l'étape de fin de chaque adversaire.
  if (state.step === "end" && isOpponent(state, player, state.activePlayer) && battlefieldOf(state, player).some((i) => cardData(db, i).name === "Final-Word Phantom" && !abilitiesLost(db, state, i))) return true;
  if (aftermath) return isSorcerySpeed(state, player);
  if (isSorcery(card) && state.players[player].sorceryFlash) return true; // Teferi, Time Raveler (+1)
  if (isSorcery(card) && state.players[player].quickenTurn === state.turn) return true; // Quicken
  // Progenitor's Icon : le prochain sort du type choisi.
  const typed = state.players[player].flashType;
  if (typed?.turn === state.turn && typed.types.some((t) => hasCreatureType(db, state, inst, t))) return true;
  return isInstant(card) || hasFlash(db, state, inst) || state.players[player].flashTurn === state.turn || isSorcerySpeed(state, player) || anyPlayerFlash(db, state);
}

const barracudaFlash = /^Any player may cast spells as though they had flash\.$/m;
// Tidal Barracuda, et Myrel (« During your turn, your opponents can't cast spells or activate abilities… »).
const barracudaLock = /^(Your opponents can't cast spells during your turn\.|During your turn, your opponents can't cast spells or activate abilities of artifacts, creatures, or enchantments\.)$/m;
/** Tidal Barracuda : tout joueur peut lancer ses sorts comme s'ils avaient le flash. */
function anyPlayerFlash(db: CardDb, state: GameState): boolean {
  return state.battlefield.some((i) => state.cards[i] && barracudaFlash.test(cardData(db, state.cards[i]).oracleText) && !abilitiesLost(db, state, state.cards[i]));
}
/** Tidal Barracuda : les adversaires de son contrôleur ne peuvent pas lancer de sorts pendant son tour. */
export function barracudaLocked(db: CardDb, state: GameState, player: number): boolean {
  if (!isOpponent(state, player, state.activePlayer)) return false;
  return activeTeam(state).flatMap((id) => battlefieldOf(state, id)).some((i) => barracudaLock.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i));
}

/** Applique les réductions (générique négatif, mana coloré retiré) à un coût. */
export function reducedCost(manaCost: string, adjust: number, colored: ManaColor[] = []): { cost: ParsedCost; adjust: number } {
  const cost = parseCost(manaCost);
  // Une réduction s'applique d'abord au générique du coût.
  if (adjust < 0) {
    cost.generic = Math.max(0, cost.generic + adjust);
    adjust = 0;
  }
  for (const c of colored) if ((cost.colored[c] ?? 0) > 0) cost.colored[c]!--;
  return { cost, adjust };
}

export interface PayOpts {
  /** Le sort payé (pour le mana réservé). */
  spell?: CardInstance;
  /** Le permanent dont on paie une capacité activée (mana de Castle Garenbrig). */
  abilitySource?: CardInstance;
  /** La capacité payée a {X} dans son coût (mana de Nexos). */
  abilityX?: boolean;
  colored?: ManaColor[];
  /** Nombre de symboles phyrexians payés en 2 PV (choix du joueur) au lieu de mana. */
  phyLife?: number;
}

/** Retire n symboles phyrexians du coût (payés en PV) ; renvoie le nombre réellement retiré. */
export function takePhyLife(cost: ParsedCost, n = 0): number {
  const k = Math.max(0, Math.min(n, cost.phyrexian.length));
  cost.phyrexian.splice(0, k);
  return k;
}

/** Vizier of the Menagerie : le mana de n'importe quel type paie les sorts de créature. */
export function anyTypeForCreatures(db: CardDb, state: GameState, player: number, cost: ParsedCost, spell?: CardInstance) {
  // Chromatic Orrery : on dépense le mana comme de n'importe quelle couleur (sorts et capacités).
  const orrery = battlefieldOf(state, player).some((i) => i.name === "Chromatic Orrery" && !abilitiesLost(db, state, i));
  if (!spell && !orrery) return;
  if (spell?.playable?.colorlessAsAny) {
    // Chaque symbole coloré peut aussi être payé avec {C}.
    for (const [c, n] of Object.entries(cost.colored) as [ManaColor, number][]) if (c !== "C") for (let k = 0; k < n; k++) cost.hybrid.push([c, "C"]);
    cost.colored = cost.colored.C ? { C: cost.colored.C } : {};
    cost.hybrid = cost.hybrid.map((o) => (o.includes("C") ? o : [...o, "C"]));
  }
  // Hostage Taker : du mana de n'importe quel type paie la carte exilée.
  const hostage = orrery || !!spell?.playable?.anyMana;
  if (!hostage && spell) {
    // Oath of Nissa : le mana de n'importe quel type paie les sorts de planeswalker.
    const nissa = isPlaneswalker(cardData(db, spell)) && battlefieldOf(state, player).some((i) => i.name === "Oath of Nissa" && !abilitiesLost(db, state, i));
    if (!nissa) {
      if (!isCreature(cardData(db, spell))) return;
      if (!battlefieldOf(state, player).some((i) => i.name === "Vizier of the Menagerie" && !abilitiesLost(db, state, i))) return;
    }
  }
  cost.generic += Object.values(cost.colored).reduce((a, b) => a + (b ?? 0), 0) + cost.hybrid.length;
  cost.colored = {};
  cost.hybrid = [];
}

export function payMana(db: CardDb, state: GameState, player: number, manaCost: string, adjustIn: number, what: string, opts: PayOpts = {}) {
  const p = state.players[player];
  const { cost, adjust } = reducedCost(manaCost, adjustIn, opts.colored);
  anyTypeForCreatures(db, state, player, cost, opts.spell);
  const forced = takePhyLife(cost, opts.phyLife);
  if (forced && (p.life <= 2 * forced || lifeLocked(state, player))) throw new RuleError(`Tu ne peux pas payer ${2 * forced} PV.`);
  // Le mana réservé utilisable pour ce sort s'ajoute à la réserve ; il est dépensé en premier.
  const usable = p.restricted.filter((r) => manaQualifies(db, r.only, opts.spell, opts.abilitySource, opts.abilityX));
  const pool = { ...p.manaPool };
  // Jegantha : ce mana ne paie pas le générique, on n'en ajoute pas plus qu'il n'y a de symboles de sa couleur.
  const pips: Partial<Record<ManaColor, number>> = {};
  for (const [c, n] of Object.entries(cost.colored) as [ManaColor, number][]) pips[c] = (pips[c] ?? 0) + n;
  for (const c of [...cost.phyrexian, ...cost.hybrid.flat()]) if (/^[WUBRG]$/.test(c)) pips[c as ManaColor] = (pips[c as ManaColor] ?? 0) + 1;
  const held: RestrictedMana[] = [];
  for (const [k, r] of [...usable.entries()]) {
    if (r.only !== "nogeneric") continue;
    const n = Math.min(r.n, pips[r.color] ?? 0);
    pips[r.color] = (pips[r.color] ?? 0) - n;
    if (r.n > n) held.push({ ...r, n: r.n - n });
    usable[k] = { ...r, n };
  }
  for (const r of usable) pool[r.color] += r.n;
  const payment = payCost(pool, cost, adjust, p.life - 2 * forced, p.snowPool);
  if (!payment) throw new RuleError(`Pas assez de mana pour ${what}.${cost.snow ? " Il faut du mana venu d'une source neige pour {S}." : ""} Engage tes terrains d'abord.`);
  if (payment.lifePaid && lifeLocked(state, player)) throw new RuleError("Ton total de points de vie ne peut pas changer.");
  const rest: RestrictedMana[] = [...p.restricted.filter((r) => !manaQualifies(db, r.only, opts.spell, opts.abilitySource, opts.abilityX)), ...held];
  for (const c of Object.keys(pool) as ManaColor[]) {
    const left = payment.pool[c];
    const free = Math.min(left, p.manaPool[c]);
    p.manaPool[c] = free;
    let extra = left - free;
    for (const r of usable.filter((r) => r.color === c)) {
      const keep = Math.min(extra, r.n);
      if (keep > 0) rest.push({ ...r, n: keep });
      extra -= keep;
    }
  }
  p.restricted = rest;
  // Mana neige restant : on retire ce qui a payé les {S}, sans dépasser la réserve.
  if (p.snowPool)
    for (const c of Object.keys(p.snowPool) as ManaColor[]) p.snowPool[c] = Math.max(0, Math.min((p.snowPool[c] ?? 0) - (payment.snowUsed[c] ?? 0), p.manaPool[c]));
  payLife(state, p.id, payment.lifePaid + 2 * forced);
  return payment.lifePaid + 2 * forced;
}

/** Engage automatiquement les sources nécessaires puis paie (pour « à moins que … paie {2} »). */
export function autoPay(db: CardDb, state: GameState, player: number, manaCost: string): boolean {
  const plan = planManaPayment(db, state, player, manaCost, 0);
  if (!plan) return false;
  try {
    for (const t of plan) tapForMana(db, state, player, t.iid, t.color);
    payMana(db, state, player, manaCost, 0, "ce coût");
    return true;
  } catch {
    return false;
  }
}

/** Coût supplémentaire à choisir pour lancer ce sort dans ce mode (Deadly Dispute, évocation de Fury). */
export function additionalCost(db: CardDb, inst: CardInstance, mode?: string) {
  const spell = scriptFor(db, cardData(db, inst)).spell;
  return mode ? findAlt(db, cardData(db, inst), mode)?.additional : spell?.additional;
}
