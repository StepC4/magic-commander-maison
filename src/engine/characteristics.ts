// Caractéristiques d'un exemplaire en jeu : force, endurance, types, mots-clés.
// Elles tiennent compte des effets continus des autres permanents (seigneurs, équipements…).
import { isActive, teamOf } from "./teams.ts";
import { lookupCard, type Card, type CardDb } from "../shared/cards.ts";
import { emblemStatic, scriptFor, type StaticAbility } from "./cardScripts.ts";
import type { CardInstance, GameState } from "./types.ts";

/** Painter's Servant : couleur ajoutée à toutes les cartes (mise à jour à chaque action). */
let painterColor: string | null = null;
export function setPainterColor(color: string | null) {
  painterColor = color;
}

/** Leyline of the Guildpact : joueurs dont les permanents non-terrains sont de toutes les couleurs (mise à jour à chaque action). */
let allColorsFor = new Set<number>();
/** Purphoros : dieux qui ne sont pas des créatures faute de dévotion suffisante (mise à jour à chaque action). */
let notCreature = new Set<string>();
export function setContinuousGlobals(allColors: Set<number>, gods: Set<string>) {
  allColorsFor = allColors;
  notCreature = gods;
}

/** Créature face cachée : 2/2 incolore, sans nom, sans type de créature et sans capacités. */
export const FACE_DOWN_CARD: Card = {
  id: "face-down",
  name: "Face-down creature",
  manaCost: "",
  cmc: 0,
  typeLine: "Creature",
  oracleText: "",
  colors: [],
  colorIdentity: [],
  power: "2",
  toughness: "2",
  keywords: [],
  layout: "normal",
  legal: { commander: true, duel: true },
};


/** Le nom d'un objet, pour les effets qui comparent des noms (Psychic Paper : le dernier nom choisi ; sinon le nom imprimé). */
export function nameOf(db: CardDb, inst: CardInstance): string {
  return inst.psychicName ?? cardData(db, inst).name;
}
export function cardData(db: CardDb, inst: CardInstance): Card {
  if (inst.faceDown) return FACE_DOWN_CARD;
  let card = inst.copied ?? inst.token ?? lookupCard(db, inst.name);
  if (!card) throw new Error(`Carte inconnue : ${inst.name}`);
  // Mutation : la carte du dessus donne ses caractéristiques, avec les mots-clés de toutes les cartes.
  if (inst.mutatedTop || inst.mutatedUnder?.length) {
    const top = inst.mutatedTop ? (lookupCard(db, inst.mutatedTop) ?? card) : card;
    const others = [card, ...(inst.mutatedNames ?? []).map((n) => lookupCard(db, n)).filter((c): c is Card => !!c)];
    card = { ...top, keywords: [...new Set([...top.keywords, ...others.flatMap((c) => c.keywords)])] };
  }
  // Artificial Evolution : un type de créature remplacé par un autre dans la ligne de types et le texte.
  if (inst.typeSwaps?.length) {
    let typeLine = card.typeLine;
    let oracleText = card.oracleText;
    for (const [from, to] of inst.typeSwaps) {
      const re = new RegExp(`\\b${from}(s?)\\b`, "g");
      typeLine = typeLine.replace(re, to);
      oracleText = oracleText.replace(re, `${to}$1`);
    }
    card = { ...card, typeLine, oracleText };
  }
  // Standardize, Trickery Charm : le permanent devient du type de créature choisi jusqu'à la fin du tour.
  const typeSet = inst.grants?.find((g) => g.startsWith("TypeSet:"));
  if (typeSet && isCreature(card)) card = { ...card, typeLine: `${card.typeLine.split(" — ")[0]} — ${typeSet.slice(8)}` };
  // Psychic Paper : la créature équipée a le type de créature choisi (le nom : règle des légendes, game/stateBased.ts).
  if (inst.psychicType && isCreature(card)) card = { ...card, typeLine: `${card.typeLine.split(" — ")[0]} — ${inst.psychicType}` };
  // Enduring Vitality revenue : un enchantement, pas une créature.
  if (inst.enchantmentOnly) card = { ...card, typeLine: card.typeLine.replace("Enchantment Creature — Elk ", "Enchantment — ").replace(" Creature", ""), power: undefined, toughness: undefined };
  // Ygra, Eater of All : les autres créatures sont des Nourritures artefacts. Ashaya, Soul of the Wild : les créatures non-jetons sont des terrains Forêt.
  if (inst.grants?.includes("YgraFood") && !/\bFood\b/.test(card.typeLine)) card = { ...card, typeLine: `${card.typeLine.includes("Artifact") ? "" : "Artifact "}${card.typeLine}${card.typeLine.includes("—") ? " Food" : " — Food"}` };
  if (inst.grants?.includes("AshayaForest") && !card.typeLine.includes("Land")) card = { ...card, typeLine: `Land ${card.typeLine}${card.typeLine.includes("Forest") ? "" : card.typeLine.includes("—") ? " Forest" : " — Forest"}` };
  // Liquimetal Torque : devient un artefact en plus de ses autres types.
  if (inst.grants?.includes("IsArtifact") && !card.typeLine.includes("Artifact")) card = { ...card, typeLine: `Artifact ${card.typeLine}` };
  // Reconfiguration : attachée à une créature, ce n'est plus une créature.
  if (inst.attachedTo && card.keywords.includes("Reconfigure")) card = { ...card, typeLine: card.typeLine.replace(" Creature", "").replace("Creature ", ""), power: undefined, toughness: undefined };
  // Scuttlemutt : la créature devient de la couleur choisie.
  const colorGrant = inst.grants?.find((g) => g.startsWith("Color:"));
  if (colorGrant) card = { ...card, colors: [colorGrant.slice(6) as never] };
  // Grave Betrayal : couleur gagnée en plus des autres.
  if (inst.extraColors?.length) card = { ...card, colors: [...new Set([...card.colors, ...(inst.extraColors as never[])])] };
  // Nim Deathmantle : la créature équipée est un Zombie noir.
  if (inst.nimZombie) card = { ...card, colors: [...new Set([...card.colors, "B" as never])], typeLine: card.typeLine.includes("—") ? `${card.typeLine} Zombie` : `${card.typeLine} — Zombie` };
  // Carte transformable retournée (convertir) : les caractéristiques de sa face arrière (même valeur de mana).
  // Siège vaincu lancé transformé (castMode « transformed ») : la face arrière dès l'exil, sur la pile et en jeu.
  const castBack = inst.castMode === "transformed" && (inst.zone === "exile" || inst.zone === "stack" || inst.zone === "battlefield");
  if ((inst.transformed || castBack) && card.faces?.[1]) {
    const back = card.faces[1];
    // Face arrière d'une bataille : une carte ordinaire (le lecteur automatique peut lire son texte).
    const layout = frontType(card).includes("Battle") ? "normal" : card.layout;
    card = { ...card, name: back.name, manaCost: "", typeLine: back.typeLine, oracleText: back.oracleText, power: back.power, toughness: back.toughness, loyalty: back.loyalty, faces: undefined, layout, image: back.image ?? card.image, imageSmall: back.image ? back.image.replace("/normal/", "/small/") : card.imageSmall };
  }
  // Carte double jouée par sa face arrière (terrain).
  if (inst.backFace && card.faces?.[1]) {
    const back = card.faces[1];
    // Face arrière qui n'est pas un terrain (Harnfel, Horn of Bounty) : son propre coût, sa valeur de mana et ses couleurs.
    const spellBack = !back.typeLine.includes("Land") && !!back.manaCost;
    const backColors = spellBack ? (["W", "U", "B", "R", "G"] as const).filter((c) => back.manaCost.includes(`{${c}}`)) : [];
    const backCmc = spellBack ? [...back.manaCost.matchAll(/\{([^}]+)\}/g)].reduce((n, m) => n + (/^\d+$/.test(m[1]) ? parseInt(m[1], 10) : m[1] === "X" ? 0 : 1), 0) : 0;
    card = { ...card, typeLine: back.typeLine, oracleText: back.oracleText, manaCost: spellBack ? back.manaCost : "", cmc: backCmc, colors: [...backColors] as never, power: back.power, toughness: back.toughness, keywords: [], faces: undefined, image: back.image ?? card.image, imageSmall: back.image ? back.image.replace("/normal/", "/small/") : card.imageSmall };
  }
  // Aventure lancée (sur la pile, ou pendant son lancement) : la carte n'a que les caractéristiques de l'aventure (715.3) :
  // Fungus Frolic est un éphémère, Lasting Fayth un rituel (et non un terrain).
  if ((inst.adventureCasting || (inst.zone === "stack" && inst.castMode === "adventure")) && card.layout === "adventure" && card.faces?.[1]) {
    const adv = card.faces[1];
    const advColors = (["W", "U", "B", "R", "G"] as const).filter((c) => adv.manaCost.includes(c));
    const advCmc = [...adv.manaCost.matchAll(/\{([^}]+)\}/g)].reduce((n, m) => n + (/^\d+$/.test(m[1]) ? parseInt(m[1], 10) : m[1] === "X" ? 0 : 1), 0);
    card = { ...card, typeLine: adv.typeLine, oracleText: adv.oracleText, manaCost: adv.manaCost, cmc: advCmc, colors: [...advColors] as never, power: undefined, toughness: undefined, keywords: [], faces: undefined };
  }
  // Grist : hors du champ de bataille, c'est aussi une créature Insecte 1/1.
  if (card.name === "Grist, the Hunger Tide" && inst.zone !== "battlefield" && inst.zone !== "stack") card = { ...card, typeLine: "Legendary Planeswalker Creature — Grist Insect", power: "1", toughness: "1" };
  if (inst.artifactOnly) card = { ...card, typeLine: card.typeLine.replace(/Creature — .*/, "").replace("Legendary ", "Legendary Artifact ").trim(), power: undefined, toughness: undefined };
  if (inst.impending && (inst.counters.time ?? 0) > 0) card = { ...card, typeLine: card.typeLine.replace(" Creature", ""), power: undefined, toughness: undefined };
  if (inst.bestowed && inst.attachedTo) card = { ...card, typeLine: "Enchantment — Aura", power: undefined, toughness: undefined };
  if (painterColor && !card.colors.includes(painterColor as never)) card = { ...card, colors: [...card.colors, painterColor as never] };
  if (inst.zone === "battlefield" && allColorsFor.has(inst.controller) && !card.typeLine.includes("Land")) card = { ...card, colors: ["W", "U", "B", "R", "G"] };
  if (notCreature.has(inst.iid) && !inst.animated) card = { ...card, typeLine: card.typeLine.replace(" Creature", ""), power: undefined, toughness: undefined };
  // Song of the Dryads : un terrain Forêt incolore, sans autre type ni capacité (les supertypes restent).
  if (inst.songForest && inst.zone === "battlefield") {
    const supers = card.typeLine.split(" // ")[0].split(" — ")[0].split(" ").filter((w) => ["Legendary", "Snow", "World"].includes(w));
    return { ...card, typeLine: [...supers, "Land — Forest"].join(" "), power: undefined, toughness: undefined, keywords: [], colors: [], faces: undefined, oracleText: "({T}: Add {G}.)" };
  }
  if (inst.typeOverride) {
    // Vraska, Betrayal's Sting : un Trésor, sans autre type ni capacité.
    card = { ...card, typeLine: inst.typeOverride, power: undefined, toughness: undefined, keywords: [], faces: undefined, oracleText: "{T}, Sacrifice this artifact: Add one mana of any color." };
    return card;
  }
  // Liege of the Tangle : un terrain avec un marqueur d'éveil est aussi une créature Élémental verte 8/8.
  if (inst.zone === "battlefield" && (inst.counters.awakening ?? 0) > 0 && card.typeLine.includes("Land") && !inst.animated)
    return { ...card, typeLine: `${card.typeLine.split(" // ")[0].split(" — ")[0]} Creature — Elemental`, power: "8", toughness: "8", colors: ["G"] };
  if (inst.vehicle && inst.zone === "battlefield") {
    const supers = card.typeLine.split(" // ")[0].split(" — ")[0].split(" ").filter((w) => ["Legendary", "Snow", "Basic", "World"].includes(w));
    card = { ...card, typeLine: [...supers, "Artifact — Vehicle"].join(" ") };
    if (!inst.animated) return { ...card, faces: undefined };
  }
  if (!inst.animated) return card;
  // Permanent devenu créature jusqu'à la fin du tour.
  const a = inst.animated;
  // Kenrith's Transformation : la créature perd ses autres types de carte (seuls les supertypes restent).
  const front = a.onlyCreature
    ? card.typeLine.split(" // ")[0].split(" — ")[0].split(" ").filter((w) => ["Legendary", "Snow", "Basic", "World"].includes(w)).concat("Creature").join(" ")
    : card.typeLine.split(" // ")[0].split(" — ")[0];
  const base = `${a.artifact && !front.includes("Artifact") ? "Artifact " : ""}${front}${front.includes("Creature") ? "" : " Creature"}`;
  return {
    ...card,
    typeLine: a.type ? `${base} — ${a.type}` : base,
    power: String(a.power),
    toughness: String(a.toughness),
    keywords: [...card.keywords, ...a.keywords],
    colors: a.colors ?? card.colors,
    faces: undefined,
  };
}

/** Magus of the Moon, Blood Moon : les terrains non-base sont des Montagnes (et perdent leurs capacités). */
export function isMoonLand(db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  if (!state || inst.zone !== "battlefield") return false;
  const card = inst.token ?? lookupCard(db, inst.name);
  if (!card || !card.typeLine.includes("Land") || card.typeLine.includes("Basic")) return false;
  return state.battlefield.some((i) => (state.cards[i]?.name === "Magus of the Moon" || state.cards[i]?.name === "Blood Moon") && !state.cards[i].suppressed);
}

/** Toxicrene : tous les terrains ont « {T} : ajoutez un mana de la couleur de votre choix » et perdent leurs autres capacités. */
export function isToxicLand(_db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  if (!state || inst.zone !== "battlefield" || !cardData(_db, inst).typeLine.includes("Land")) return false;
  return state.battlefield.some((i) => state.cards[i]?.name === "Toxicrene" && !state.cards[i].suppressed);
}

/** Le permanent a-t-il perdu ses capacités (Opportunistic Dragon, Magus of the Moon, Toxicrene) ? */
export function abilitiesLost(db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  // « Perd toutes ses capacités jusqu'à la fin du tour » (Primordial Plasm) : marque effacée au nettoyage avec les autres.
  return !!inst.suppressed || !!inst.songForest || inst.grants?.includes("NoAbilities") || isMoonLand(db, state, inst) || isToxicLand(db, state, inst) || slimed(db, state, inst);
}

/** Sludge Monster : les créatures non-Horreur avec un marqueur de vase perdent leurs capacités et sont 2/2 de base. */
export function slimed(db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  if (!state || !(inst.counters.slime > 0) || inst.zone !== "battlefield") return false;
  if (!state.battlefield.some((i) => state.cards[i]?.name === "Sludge Monster" && !state.cards[i].suppressed && !(state.cards[i].counters.slime > 0))) return false;
  const card = cardData(db, inst);
  return isType(card, "Creature") && !card.typeLine.includes("Horror");
}

export function frontType(card: Card): string {
  return card.typeLine.split(" // ")[0];
}

export function isType(card: Card, type: string): boolean {
  return frontType(card).includes(type);
}

export const isCreature = (c: Card) => isType(c, "Creature");
export const isLand = (c: Card) => isType(c, "Land");
export const isPlaneswalker = (c: Card) => isType(c, "Planeswalker");
export const isInstant = (c: Card) => isType(c, "Instant");
export const isSorcery = (c: Card) => isType(c, "Sorcery");
export const isArtifact = (c: Card) => isType(c, "Artifact");
export const isEnchantment = (c: Card) => isType(c, "Enchantment");
export const isBattle = (c: Card) => isType(c, "Battle");
/** Siège : bataille protégée par un adversaire, lancée transformée une fois vaincue. */
export const isSiege = (c: Card) => isBattle(c) && frontType(c).includes("Siege");
/** Défense imprimée d'une bataille (face avant). */
export function printedDefense(c: Card): number {
  return parseInt(c.defense ?? c.faces?.[0]?.defense ?? "0", 10) || 0;
}
export const isPermanentCard = (c: Card) => !isInstant(c) && !isSorcery(c);
export const isLegendary = (c: Card) => isType(c, "Legendary");

/** Sous-types (après le tiret) de la face avant. */
export function subtypes(card: Card): string[] {
  const t = frontType(card);
  const i = t.indexOf("—");
  return i < 0 ? [] : t.slice(i + 1).trim().split(/\s+/);
}

/** La carte a-t-elle ce type de créature (avec Changelin = tous les types) ? */
/** Type de terrain de base imposé à un permanent (Elsewhere Flask, Reef Shaman, Tide Shaper), sinon undefined. */
export function landTypeOverride(state: GameState, inst: CardInstance): string | undefined {
  const g = inst.grants.find((x) => x.startsWith("LandType:"));
  if (g) return g.slice(9);
  return inst.tideIsland && state.cards[inst.tideIsland]?.zone === "battlefield" ? "Island" : undefined;
}

export function hasCreatureType(db: CardDb, state: GameState | null, inst: CardInstance, type: string): boolean {
  const card = cardData(db, inst);
  // Amoeboid Changeling : la créature a gagné ou perdu tous les types de créature jusqu'à la fin du tour.
  const all = inst.grants.lastIndexOf("AllTypes");
  const none = inst.grants.lastIndexOf("NoTypes");
  if (none > all) return false;
  if (all > none) return true;
  if (card.keywords.includes("Changeling")) return true;
  if (subtypes(card).includes(type)) return true;
  // Leyline of Transformation : les créatures de son contrôleur (et ses cartes de créature ailleurs) ont le type choisi en plus.
  if (state && isCreature(card) && state.battlefield.some((i) => state.cards[i]?.name === "Leyline of Transformation" && state.cards[i].chosenType === type && state.cards[i].controller === (inst.zone === "battlefield" || inst.zone === "stack" ? inst.controller : inst.owner))) return true;
  // Maskwood Nexus : les créatures de son contrôleur (et ses cartes de créature hors du champ de bataille) ont tous les types.
  if (state && isCreature(card) && state.battlefield.some((i) => state.cards[i]?.name === "Maskwood Nexus" && state.cards[i].controller === (inst.zone === "battlefield" ? inst.controller : inst.owner))) return true;
  // Brotherhood Regalia : la créature équipée est un Assassin en plus de ses autres types.
  if (state && type === "Assassin" && inst.zone === "battlefield" && state.battlefield.some((i) => state.cards[i]?.name === "Brotherhood Regalia" && state.cards[i].attachedTo === inst.iid && !state.cards[i].suppressed)) return true;
  if (inst.grants.includes(`type:${type}`) || inst.extraTypes?.includes(type)) return true;
  if ((inst.name === "Metallic Mimic" || inst.name === "Roaming Throne" || inst.name === "Titan of Littjara") && inst.chosenType === type) return true;
  // Effets du type "tous les permanents sont des Slivers" ou Morophon : non gérés ici.
  void state;
  return false;
}

function num(s: string | undefined): number {
  if (!s) return 0;
  const n = parseInt(s, 10);
  return Number.isNaN(n) ? 0 : n;
}

interface Mods {
  power: number;
  toughness: number;
  keywords: string[];
}

/** Permanents en jeu qui ont des effets continus, avec leur liste d'effets. */
export type StaticSources = { inst: CardInstance; statics: StaticAbility[] }[];
let scope: { state: GameState; len: number; list: StaticSources } | null = null;
/**
 * Pendant `fn`, la liste des effets continus est mémorisée tant que le champ de bataille garde la même taille
 * (vérification des créatures mortes avec une armée de jetons : sinon le calcul est quadratique).
 */
export function withStaticScope<T>(state: GameState, fn: () => T): T {
  const prev = scope;
  scope = { state, len: -1, list: [] };
  try {
    return fn();
  } finally {
    scope = prev;
  }
}
/**
 * Pendant `fn`, qui ne fait que LIRE la partie (note d'une position, choix des blocages…), les bonus continus de chaque
 * permanent ne sont calculés qu'une fois : sans ça, chaque mot-clé demandé reparcourt tout le champ de bataille.
 */
let frozen: { state: GameState; mods: Map<CardInstance, Mods> } | null = null;
export function withFrozenState<T>(state: GameState, fn: () => T): T {
  if (frozen?.state === state) return fn();
  const prev = frozen;
  frozen = { state, mods: new Map() };
  try {
    return withStaticScope(state, fn);
  } finally {
    frozen = prev;
  }
}
export function staticSources(db: CardDb, state: GameState): StaticSources {
  if (scope && scope.state === state && scope.len === state.battlefield.length) return scope.list;
  const list: StaticSources = [];
  for (const sid of state.battlefield) {
    const inst = state.cards[sid];
    if (!inst) continue;
    const statics = scriptFor(db, cardData(db, inst)).statics;
    if (statics.length) list.push({ inst, statics });
  }
  if (scope && scope.state === state) {
    scope.len = state.battlefield.length;
    scope.list = list;
  }
  return list;
}

/** Effets continus des permanents en jeu qui concernent `inst` (où qu'elle soit). */
export function grantsFor(db: CardDb, state: GameState, inst: CardInstance, sources?: StaticSources): { grantor: CardInstance; si: number; st: StaticAbility }[] {
  const out: { grantor: CardInstance; si: number; st: StaticAbility }[] = [];
  // `sources` : liste déjà calculée (pour examiner beaucoup de permanents d'affilée sans la recalculer).
  for (const { inst: grantor, statics } of sources ?? staticSources(db, state)) {
    if (abilitiesLost(db, state, grantor)) continue;
    statics.forEach((st, si) => {
      try {
        if (st.appliesTo(db, state, grantor, inst)) out.push({ grantor, si, st });
      } catch {
        /* effet mal défini : ignoré */
      }
    });
  }
  return out;
}

/** Le terrain est-il une Forêt (Yavimaya, Cradle of Growth rend tous les terrains Forêts) ? */
export function isForest(db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  const card = cardData(db, inst);
  if (!card.typeLine.includes("Land")) return false;
  if (card.typeLine.includes("Forest")) return true;
  return !!state && state.battlefield.some((i) => state.cards[i]?.name === "Yavimaya, Cradle of Growth" && !isMoonLand(db, state, state.cards[i]));
}

/** Types de terrain de base ajoutés par des effets : Urborg (Marais), Prismatic Omen et Leyline of the Guildpact (tous). */
export function addedLandTypes(db: CardDb, state: GameState | null, inst: CardInstance): string[] {
  if (!state || inst.zone !== "battlefield" || !cardData(db, inst).typeLine.includes("Land")) return [];
  const live = (name: string, ctrl?: number) => state.battlefield.some((i) => state.cards[i]?.name === name && (ctrl === undefined || state.cards[i].controller === ctrl) && !abilitiesLost(db, state, state.cards[i]));
  if (live("Prismatic Omen", inst.controller) || live("Leyline of the Guildpact", inst.controller) || live("Dryad of the Ilysian Grove", inst.controller)) return ["Plains", "Island", "Swamp", "Mountain", "Forest"];
  // Eluge, the Shoreless Sea : un terrain avec un marqueur d'inondation est aussi une Île.
  const flooded = (inst.counters.flood ?? 0) > 0 ? ["Island"] : [];
  return live("Urborg, Tomb of Yawgmoth") ? ["Swamp", ...flooded] : flooded;
}

/** Le terrain a-t-il ce type de terrain, imprimé ou ajouté par un effet continu (Urborg, Prismatic Omen…) ? */
export function hasLandType(db: CardDb, state: GameState | null, inst: CardInstance, type: string): boolean {
  const card = cardData(db, inst);
  return card.typeLine.includes("Land") && (card.typeLine.includes(type) || addedLandTypes(db, state, inst).includes(type));
}

/** Le joueur contrôle-t-il un Marais (Urborg et Prismatic Omen compris) ? */
export function controlsSwamp(db: CardDb, state: GameState, player: number): boolean {
  return battlefieldOf(state, player).some((i) => cardData(db, i).typeLine.includes("Land") && (cardData(db, i).typeLine.includes("Swamp") || addedLandTypes(db, state, i).includes("Swamp")));
}

/** Créature « modifiée » : marqueurs, ou équipement / aura que son contrôleur contrôle. */
export function isModified(state: GameState, inst: CardInstance): boolean {
  if (Object.values(inst.counters).some((n) => n > 0)) return true;
  return state.battlefield.some((i) => state.cards[i]?.attachedTo === inst.iid && state.cards[i].controller === inst.controller);
}

/** La carte (pas forcément en jeu) est-elle un Sliver ? */
export function isSliverCard(card: Card): boolean {
  return subtypes(card).includes("Sliver") || card.keywords.includes("Changeling");
}

/** La carte a-t-elle ce type de créature (Changelin compris) ? */
export function cardHasType(card: Card, type: string): boolean {
  return subtypes(card).includes(type) || card.keywords.includes("Changeling");
}

/** Bonus apportés à `inst` par les effets continus des permanents en jeu. */
export function staticMods(db: CardDb, state: GameState | null, inst: CardInstance): Mods {
  if (!frozen || frozen.state !== state) return computeStaticMods(db, state, inst);
  let mods = frozen.mods.get(inst);
  if (!mods) {
    mods = computeStaticMods(db, state, inst);
    frozen.mods.set(inst, mods);
  }
  return mods;
}

function computeStaticMods(db: CardDb, state: GameState | null, inst: CardInstance): Mods {
  const mods: Mods = { power: 0, toughness: 0, keywords: [] };
  if (!state || inst.zone !== "battlefield") return mods;
  for (const { inst: source, statics } of staticSources(db, state)) {
    if (abilitiesLost(db, state, source)) continue;
    for (const st of statics) {
      if (!st.appliesTo(db, state, source, inst)) continue;
      mods.power += typeof st.power === "function" ? st.power(db, state, source, inst) : (st.power ?? 0);
      mods.toughness += typeof st.toughness === "function" ? st.toughness(db, state, source, inst) : (st.toughness ?? 0);
      if (st.keywords) mods.keywords.push(...(typeof st.keywords === "function" ? st.keywords(db, state, source, inst) : st.keywords));
    }
  }
  // Emblèmes à effet continu (Elspeth, Sun's Champion).
  const ctrl = state.players[inst.controller];
  for (const e of new Set(ctrl?.emblems ?? [])) {
    const st = emblemStatic(e);
    if (!st || !st.appliesTo(db, state, inst.controller, inst)) continue;
    mods.power += st.power ?? 0;
    mods.toughness += st.toughness ?? 0;
    if (st.keywords) mods.keywords.push(...st.keywords);
  }
  return mods;
}

export function basePower(card: Card): number {
  return num(card.faces ? card.faces[0].power : card.power);
}

export function power(db: CardDb, state: GameState | null, inst: CardInstance): number {
  const card = cardData(db, inst);
  const m = staticMods(db, state, inst);
  if (inst.landsPT && state && inst.zone === "battlefield") return battlefieldOf(state, inst.controller).filter((i) => isLand(cardData(db, i))).length + inst.boost[0] + (inst.counters["+1/+1"] ?? 0) - (inst.counters["-1/-1"] ?? 0) + m.power;
  return (inst.basePT?.[0] ?? inst.baseXY ?? (slimed(db, state, inst) ? 2 : basePower(card))) + (inst.counters["+1/+1"] ?? 0) - (inst.counters["-1/-1"] ?? 0) - 2 * (inst.counters["-2/-1"] ?? 0) + inst.boost[0] + (inst.lasting?.boost?.[0] ?? 0) + m.power;
}

/** Maha, Its Feathers Night : les créatures de ses adversaires ont une endurance de base de 1. */
function mahaBase(db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  if (!state || inst.zone !== "battlefield") return false;
  return state.battlefield.some((i) => {
    const m = state.cards[i];
    return !!m && m.controller !== inst.controller && !m.suppressed && m.name === "Maha, Its Feathers Night" && !abilitiesLost(db, state, m);
  });
}

/** Le porteur de l'Anneau de son contrôleur (il est légendaire). */
export function isRingBearer(state: GameState | null, inst: CardInstance): boolean {
  return !!state && inst.zone === "battlefield" && state.players[inst.controller]?.ringBearer === inst.iid;
}

export function toughness(db: CardDb, state: GameState | null, inst: CardInstance): number {
  const card = cardData(db, inst);
  const landsT = inst.landsPT && state && inst.zone === "battlefield" ? battlefieldOf(state, inst.controller).filter((i) => isLand(cardData(db, i))).length : undefined;
  const printed = landsT ?? inst.basePT?.[1] ?? inst.baseXY ?? inst.baseToughness ?? (slimed(db, state, inst) ? 2 : num(card.faces ? card.faces[0].toughness : card.toughness));
  const base = (isCreature(card) && mahaBase(db, state, inst) ? 1 : printed) - (inst.counters["-0/-1"] ?? 0);
  const m = staticMods(db, state, inst);
  return base + (inst.counters["+1/+1"] ?? 0) - (inst.counters["-1/-1"] ?? 0) - (inst.counters["-2/-1"] ?? 0) + inst.boost[1] + (inst.lasting?.boost?.[1] ?? 0) + m.toughness;
}

const COUNTER_KEYWORDS: Record<string, string> = {
  flying: "Flying",
  "first strike": "First strike",
  deathtouch: "Deathtouch",
  hexproof: "Hexproof",
  lifelink: "Lifelink",
  menace: "Menace",
  reach: "Reach",
  trample: "Trample",
  vigilance: "Vigilance",
  indestructible: "Indestructible",
};

export function keywords(db: CardDb, state: GameState | null, inst: CardInstance): string[] {
  const card = cardData(db, inst);
  const printed = inst.suppressed || slimed(db, state, inst) ? (inst.animated?.keywords ?? []) : card.keywords;
  // Etali, Primal Conqueror : l'indestructible listé par Scryfall appartient à la face arrière.
  // Dion : le vol listé par Scryfall appartient à Bahamut (face arrière).
  const own = card.name.startsWith("Etali, Primal Conqueror //") ? printed.filter((k) => k !== "Indestructible") : card.name.startsWith("Dion, Bahamut's Dominant //") ? printed.filter((k) => k !== "Flying") : printed;
  const all = [...own, ...inst.grants, ...(inst.lasting?.keywords ?? []), ...staticMods(db, state, inst).keywords];
  // Marqueurs de mot-clé (vol…).
  for (const [k, kw] of Object.entries(COUNTER_KEYWORDS)) if ((inst.counters[k] ?? 0) > 0) all.push(kw);
  // Shadowspear : les permanents adverses perdent la défense talismanique et l'indestructible.
  if (inst.grants.includes("NoProtection")) return all.filter((k) => k !== "Hexproof" && k !== "Indestructible");
  // Emblème de Nissa, Who Shakes the World : les terrains de son propriétaire sont indestructibles.
  if (inst.zone === "battlefield" && state?.players[inst.controller]?.emblems?.includes("nissa") && card.typeLine.includes("Land")) all.push("Indestructible");
  // Thrun : indestructible pendant le tour de son contrôleur.
  // Anger : depuis un cimetière, si son propriétaire contrôle une Montagne, ses créatures ont la célérité.
  if (state && inst.zone === "battlefield" && state.players[inst.controller]?.graveyard.some((i) => state.cards[i]?.name === "Anger") && battlefieldOf(state, inst.controller).some((o) => cardData(db, o).typeLine.includes("Mountain")) && isCreature(card)) all.push("Haste");
  if (inst.name === "Thrun, Breaker of Silence" && state && isActive(state, inst.controller) && !inst.suppressed) all.push("Indestructible");
  // Shay Cormac : plus de défense talismanique, d'indestructible, de protection, de linceul ni de ward.
  if (inst.grants.includes("Stripped")) return all.filter((k) => !/^(Hexproof|Indestructible|Shroud|Ward|Protection)/i.test(k));
  return all;
}

/** Phyrexian Censor est en jeu (avec ses capacités). */
export function censorInPlay(state: GameState): boolean {
  return state.battlefield.some((i) => state.cards[i]?.name === "Phyrexian Censor" && !state.cards[i].suppressed);
}

/** La carte est un Phyrexian (type ou Changelin). */
export function isPhyrexianCard(card: Card): boolean {
  return /—.*\bPhyrexian\b/.test(card.typeLine) || card.keywords.includes("Changeling");
}

export function hasKeyword(db: CardDb, state: GameState | null, inst: CardInstance, keyword: string): boolean {
  const k = keyword.toLowerCase();
  return keywords(db, state, inst).some((x) => x.toLowerCase() === k);
}

export function hasFlash(db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  if (hasKeyword(db, state, inst, "Flash")) return true;
  // Necromancy : « You may cast this spell as though it had flash. »
  if (/^You may cast this spell as though it had flash\./m.test(cardData(db, inst).oracleText)) return true;
  return !!state && grantsFor(db, state, inst).some((g) => g.st.flash);
}

/** Yawgmoth : « Protection from Humans ». */
export function protectedFromSource(db: CardDb, state: GameState, inst: CardInstance, source: CardInstance): boolean {
  if (inst.zone !== "battlefield" || inst.grants.includes("Stripped")) return false;
  // Emrakul, the World Anew : protection contre les sorts et contre les permanents lancés ce tour-ci.
  if (inst.name === "Emrakul, the World Anew" && !abilitiesLost(db, state, inst)) {
    if (source.zone === "battlefield") return !!source.wasCast && source.enteredTurn === state.turn;
    if (source.zone === "stack") return true;
    const c = cardData(db, source);
    return isInstant(c) || isSorcery(c) || /\bAura\b/.test(c.typeLine);
  }
  // Haytham Kenway et les Chevaliers à qui il la donne : protection contre les Assassins.
  if (((inst.name === "Haytham Kenway" && !abilitiesLost(db, state, inst)) || staticMods(db, state, inst).keywords.includes("Protection from Assassins")) && hasCreatureType(db, state, source, "Assassin")) return true;
  if (inst.name === "Yawgmoth, Thran Physician") return !abilitiesLost(db, state, inst) && hasCreatureType(db, state, source, "Human");
  // Feline Sovereign : les autres Chats de son contrôleur sont protégés contre les Chiens.
  if (state.battlefield.some((i) => i !== inst.iid && state.cards[i]?.name === "Feline Sovereign" && state.cards[i].controller === inst.controller && !state.cards[i].suppressed) && hasCreatureType(db, state, inst, "Cat") && hasCreatureType(db, state, source, "Dog")) return true;
  // Protection contre les Vampires : Katilda (hors face arrière) ou son aura.
  const katilda = inst.name.startsWith("Katilda, Dawnhart Martyr") && !inst.transformed && inst.castMode !== "transformed";
  const aura = state.battlefield.some((i) => state.cards[i]?.attachedTo === inst.iid && state.cards[i].name.startsWith("Katilda, Dawnhart Martyr"));
  return (katilda || aura) && hasCreatureType(db, state, source, "Vampire");
}

/** Protection contre une couleur ("Protection from white and from black"). */
export function protectedFrom(db: CardDb, inst: CardInstance, sourceColors: string[], state: GameState | null = null): boolean {
  if (inst.grants.includes("Stripped")) return false;
  const granted = [...(state ? staticMods(db, state, inst).keywords : []), ...inst.grants].filter((k) => k.startsWith("Protection from")).join(". ");
  const text = `${cardData(db, inst).oracleText}\n${granted}`;
  const names: Record<string, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green" };
  // Stonecoil Serpent : protection contre les sources multicolores.
  if (sourceColors.length > 1 && /[Pp]rotection from [^.\n]*\bmulticolored\b/.test(text)) return true;
  // Giver of Runes : protection contre les sources incolores.
  if (sourceColors.length === 0 && /[Pp]rotection from [^.\n]*\bcolorless\b/.test(text)) return true;
  return sourceColors.some((c) => new RegExp(`[Pp]rotection from [^.\\n]*\\b${names[c]}\\b`).test(text));
}

/** Rhonas : ne peut ni attaquer ni bloquer sans une autre créature de force 4 ou plus. */
export function rhonasHeld(db: CardDb, state: GameState | null, inst: CardInstance): boolean {
  if (state && !abilitiesLost(db, state, inst)) {
    // Wayward Swordtooth (bénéfice de la cité) et Topiary Stomper (sept terrains).
    const text = cardData(db, inst).oracleText;
    if (/can't attack or block unless you have the city's blessing/.test(text) && !state.players[inst.controller]?.citysBlessing) return true;
    if (/can't attack or block unless you control seven or more lands/.test(text) && battlefieldOf(state, inst.controller).filter((o) => isLand(cardData(db, o))).length < 7) return true;
  }
  if (!state || !/can't attack or block unless you control another creature with power 4 or greater/.test(cardData(db, inst).oracleText) || abilitiesLost(db, state, inst)) return false;
  return !battlefieldOf(state, inst.controller).some((o) => o.iid !== inst.iid && isCreature(cardData(db, o)) && power(db, state, o) >= 4);
}

/** Serra's Emissary : ce joueur (ou cette créature) est-il protégé contre la source par le type de carte choisi ? */
export function emissaryProtects(db: CardDb, state: GameState, who: number | CardInstance, source: CardInstance): boolean {
  let player: number;
  if (typeof who === "number") player = who;
  else {
    if (who.zone !== "battlefield" || !isCreature(cardData(db, who))) return false;
    player = who.controller;
  }
  return state.battlefield.some((i) => {
    const e = state.cards[i];
    return !!e && e.name === "Serra's Emissary" && e.controller === player && !e.suppressed && !!e.chosenCardType && isType(cardData(db, source), e.chosenCardType);
  });
}

export function canBlock(db: CardDb, state: GameState | null, blocker: CardInstance, attacker: CardInstance): boolean {
  if (blocker.tapped || blocker.stolenBy || blocker.grants.includes("CantBlock")) return false;
  // L'Anneau (niveau 1) : le porteur ne peut pas être bloqué par des créatures de force supérieure.
  if (state && isRingBearer(state, attacker) && (state.players[attacker.controller].ringLevel ?? 0) >= 1 && power(db, state, blocker) > power(db, state, attacker)) return false;
  if (rhonasHeld(db, state, blocker)) return false;
  // Champion of Lambholt : les créatures de force inférieure à la sienne ne bloquent pas celles de son contrôleur.
  if (state && state.battlefield.some((i) => {
    const c = state.cards[i];
    return c?.name === "Champion of Lambholt" && c.controller === attacker.controller && !c.suppressed && power(db, state, blocker) < power(db, state, c);
  })) return false;
  if (/can't be blocked by creatures with flying\./.test(cardData(db, attacker).oracleText) && !attacker.suppressed && hasKeyword(db, state, blocker, "Flying")) return false;
  if (!isCreature(cardData(db, blocker))) return false;
  // « Ce jeton ne peut pas bloquer » (Mite de Mirrex).
  if (/^(?:This (?:token|creature)|Skrelv|Francisco) can't block(?: and can't be blocked)?\.$/m.test(cardData(db, blocker).oracleText) && !blocker.suppressed) return false;
  // Traversée (Mountainwalk…) : imblocable si le défenseur contrôle un terrain du type voulu (810.7d : en Troll à deux têtes, toute l'équipe qui défend).
  if (state) for (const [walk, type] of [["Plainswalk", "Plains"], ["Islandwalk", "Island"], ["Swampwalk", "Swamp"], ["Mountainwalk", "Mountain"], ["Forestwalk", "Forest"]] as const) if (hasKeyword(db, state, attacker, walk) && teamOf(state, blocker.controller).some((p) => battlefieldOf(state, p).some((o) => isLandType(db, state, o, type)))) return false;
  // Traversée des terrains non-base (Trailblazer's Boots).
  if (state && hasKeyword(db, state, attacker, "Nonbasic landwalk") && teamOf(state, blocker.controller).some((p) => battlefieldOf(state, p).some((o) => { const c = cardData(db, o); return isLand(c) && !c.typeLine.includes("Basic"); }))) return false;
  // Brazen Borrower : ne peut bloquer que des créatures avec le vol.
  if (/can block only creatures with flying/.test(cardData(db, blocker).oracleText) && !blocker.suppressed && !hasKeyword(db, state, attacker, "Flying")) return false;
  // Ombre : une créature avec l'ombre ne peut bloquer que des créatures avec l'ombre.
  if (hasKeyword(db, state, blocker, "Shadow") && !hasKeyword(db, state, attacker, "Shadow")) return false;
  if (hasKeyword(db, state, attacker, "Flying") && !hasKeyword(db, state, blocker, "Flying") && !hasKeyword(db, state, blocker, "Reach")) return false;
  // Intimidation : seulement bloquée par des créatures artefacts et/ou qui partagent une couleur avec elle.
  if (hasKeyword(db, state, attacker, "Intimidate") && !isType(cardData(db, blocker), "Artifact") && !cardData(db, blocker).colors.some((c) => cardData(db, attacker).colors.includes(c))) return false;
  if (hasKeyword(db, state, attacker, "Shadow") && !hasKeyword(db, state, blocker, "Shadow")) return false;
  // Discrétion (skulk) : pas de bloqueur de force supérieure.
  if (state && hasKeyword(db, state, attacker, "Skulk") && power(db, state, blocker) > power(db, state, attacker)) return false;
  if (/can't be blocked\.?$/m.test(cardData(db, attacker).oracleText) && !/can't be blocked except/i.test(cardData(db, attacker).oracleText)) return false;
  if (protectedFrom(db, attacker, cardData(db, blocker).colors, state)) return false;
  if (state && hasKeyword(db, state, attacker, "Protection from creatures")) return false;
  if (state && protectedFromSource(db, state, attacker, blocker)) return false;
  if (state && emissaryProtects(db, state, attacker, blocker)) return false;
  // Skrelv : « ne peut pas être bloquée par des créatures de cette couleur ce tour-ci ».
  if (attacker.grants.some((g) => g.startsWith("NoBlockBy:") && (cardData(db, blocker).colors as string[]).includes(g.slice(10)))) return false;
  // Tetsuko Umezawa : les créatures de force ou d'endurance 1 ou moins ne peuvent pas être bloquées.
  if (state && controlsNamed(state, attacker.controller, "Tetsuko Umezawa, Fugitive") && (power(db, state, attacker) <= 1 || toughness(db, state, attacker) <= 1)) return false;
  if (hasKeyword(db, state, attacker, "Blockable only by Slivers") && !hasCreatureType(db, state, blocker, "Sliver")) return false;
  if (/can't be blocked by creatures with power 2 or less/.test(cardData(db, attacker).oracleText) && !attacker.suppressed && power(db, state, blocker) <= 2) return false;
  // Sundering Eruption : les créatures sans le vol ne peuvent pas bloquer ce tour-ci.
  if (state && state.noBlockGround === state.turn && !hasKeyword(db, state, blocker, "Flying")) return false;
  // Immortal Obligation : avec un marqueur de devoir, la créature ne peut pas bloquer les créatures de celui à qui elle doit obéir.
  if (blocker.dutyBy !== undefined && (blocker.counters.duty ?? 0) > 0 && attacker.controller === blocker.dutyBy) return false;
  // Peur : seulement bloquée par des créatures artefacts et/ou noires.
  if (hasKeyword(db, state, attacker, "Fear") && !isType(cardData(db, blocker), "Artifact") && !cardData(db, blocker).colors.includes("B" as never)) return false;
  // Delney, Streetwise Lookout : les créatures de son contrôleur de force 2 ou moins ne peuvent pas être bloquées par des créatures de force 3 ou plus.
  if (state && controlsNamed(state, attacker.controller, "Delney, Streetwise Lookout") && power(db, state, attacker) <= 2 && power(db, state, blocker) >= 3) return false;
  // Effets donnés (cartes Brago et animar-anthony) : « ne peut pas être bloquée », horsemanship, seulement par des légendes.
  if (hasKeyword(db, state, attacker, "Unblockable")) return false;
  if (hasKeyword(db, state, attacker, "Horsemanship") && !hasKeyword(db, state, blocker, "Horsemanship")) return false;
  if (hasKeyword(db, state, attacker, "Blockable only by legendary creatures") && !isLegendary(cardData(db, blocker))) return false;
  return true;
}

export function battlefieldOf(state: GameState, player: number): CardInstance[] {
  return state.battlefield.map((id) => state.cards[id]).filter((c) => c && c.controller === player);
}

// ───────────────────────── Murs (deck Arcades) ─────────────────────────

/** Le joueur contrôle-t-il ce permanent (avec ses capacités) ? */
export function controlsNamed(state: GameState, player: number, name: string): boolean {
  return state.battlefield.some((i) => {
    const c = state.cards[i];
    return c?.name === name && c.controller === player && !c.suppressed;
  });
}

/** La créature a-t-elle le mot-clé défenseur (texte imprimé ou effet temporaire) ? */
export function hasDefender(db: CardDb, inst: CardInstance): boolean {
  return cardData(db, inst).keywords.includes("Defender") || inst.grants.includes("Defender");
}

/** La créature inflige-t-elle ses blessures de combat égales à son endurance plutôt qu'à sa force ? */
export function assignsToughness(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.grants.includes("AssignsToughness")) return true;
  // Solid Footing : « tant que la créature enchantée a la vigilance ».
  if (hasKeyword(db, state, inst, "AssignsToughnessIfVigilant") && hasKeyword(db, state, inst, "Vigilance")) return true;
  // Doran, the Siege Tower : toutes les créatures, des deux côtés.
  if (state.battlefield.some((i) => state.cards[i]?.name === "Doran, the Siege Tower" && !state.cards[i].suppressed)) return true;
  const p = inst.controller;
  if (controlsNamed(state, p, "Assault Formation") || controlsNamed(state, p, "High Alert")) return true;
  if (controlsNamed(state, p, "Arcades, the Strategist") && hasDefender(db, inst)) return true;
  if (controlsNamed(state, p, "Ghalta the Immovable") && toughness(db, state, inst) > power(db, state, inst)) return true;
  return false;
}

/** Blessures de combat infligées par la créature. */
export function combatAmount(db: CardDb, state: GameState, inst: CardInstance): number {
  return assignsToughness(db, state, inst) ? toughness(db, state, inst) : power(db, state, inst);
}

/** La créature peut-elle attaquer comme si elle n'avait pas le défenseur ? */
export function ignoresDefender(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.grants.includes("CanAttackDefender")) return true;
  // Faithbound Judge : trois marqueurs de jugement ou plus.
  if (inst.name.startsWith("Faithbound Judge") && !inst.transformed && (inst.counters.judgment ?? 0) >= 3) return true;
  const p = inst.controller;
  return controlsNamed(state, p, "High Alert") || controlsNamed(state, p, "Ghalta the Immovable") || controlsNamed(state, p, "Arcades, the Strategist");
}

/** Le permanent a-t-il ce type de terrain (un type imposé remplace les types imprimés) ? */
export function isLandType(db: CardDb, state: GameState, inst: CardInstance, type: string): boolean {
  const forced = landTypeOverride(state, inst);
  return forced ? forced === type : cardData(db, inst).typeLine.includes(type);
}
