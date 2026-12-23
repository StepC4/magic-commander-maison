// Données d'une carte, réduites à ce dont le logiciel a besoin.
// Générées par scripts/fetch-cards.mjs à partir de Scryfall.

export type Color = "W" | "U" | "B" | "R" | "G";

export interface CardFace {
  name: string;
  manaCost: string;
  typeLine: string;
  oracleText: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  /** Défense imprimée (batailles). */
  defense?: string;
  image?: string;
}

export interface Card {
  /** Identifiant Oracle Scryfall (le même pour toutes les éditions). */
  id: string;
  name: string;
  manaCost: string;
  cmc: number;
  typeLine: string;
  oracleText: string;
  colors: Color[];
  colorIdentity: Color[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  /** Défense imprimée (batailles) : autant de marqueurs défense à l'arrivée. */
  defense?: string;
  keywords: string[];
  /** Image "normal" (488x680) et petite image. */
  image?: string;
  imageSmall?: string;
  faces?: CardFace[];
  layout: string;
  legal: { commander: boolean; duel: boolean };
}

export type CardDb = Record<string, Card>;

export const COLORS: Color[] = ["W", "U", "B", "R", "G"];

export const COLOR_NAMES: Record<Color, string> = {
  W: "Blanc",
  U: "Bleu",
  B: "Noir",
  R: "Rouge",
  G: "Vert",
};

export const BASIC_LANDS = new Set([
  "Plains",
  "Island",
  "Swamp",
  "Mountain",
  "Forest",
  "Wastes",
  "Snow-Covered Plains",
  "Snow-Covered Island",
  "Snow-Covered Swamp",
  "Snow-Covered Mountain",
  "Snow-Covered Forest",
  "Snow-Covered Wastes",
]);

/** Clé de recherche insensible à la casse et aux accents. */
export function nameKey(name: string): string {
  let key = nameKeys.get(name);
  if (key === undefined) {
    key = name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .trim();
    // Le moteur demande les mêmes noms des millions de fois ; la limite évite de garder toutes les saisies de recherche.
    if (nameKeys.size > 50000) nameKeys.clear();
    nameKeys.set(name, key);
  }
  return key;
}
const nameKeys = new Map<string, string>();

/** Noms localisés (français, allemand…) vers le nom Oracle anglais, clés passées par nameKey. */
let localizedNames: Record<string, string> = {};

export function registerLocalizedNames(map: Record<string, string>): void {
  localizedNames = map;
}

/** Nom Oracle anglais d'un nom localisé (ou le nom lui-même s'il n'est pas localisé). */
export function oracleName(name: string): string {
  return localizedNames[nameKey(name.replace(/[‘’]/g, "'"))] ?? name;
}

export function lookupCard(db: CardDb, name: string): Card | undefined {
  const key = nameKey(name);
  if (db[key]) return db[key];
  const english = localizedNames[nameKey(name.replace(/[‘’]/g, "'"))];
  if (english) return lookupCard(db, english);
  // Cartes doubles : "Delver of Secrets" doit trouver "Delver of Secrets // Insectile Aberration"
  for (const card of Object.values(db)) {
    if (nameKey(card.name.split(" // ")[0]) === key) return card;
  }
  return undefined;
}

export type CardType =
  | "Creature"
  | "Planeswalker"
  | "Instant"
  | "Sorcery"
  | "Artifact"
  | "Enchantment"
  | "Battle"
  | "Land";

/** Type principal pour le classement dans la liste du deck. */
export function mainType(card: Card): CardType {
  const t = card.typeLine.split(" // ")[0];
  const order: CardType[] = [
    "Land",
    "Creature",
    "Planeswalker",
    "Battle",
    "Instant",
    "Sorcery",
    "Artifact",
    "Enchantment",
  ];
  for (const type of order) if (t.includes(type)) return type;
  return "Artifact";
}

export const TYPE_LABELS: Record<CardType, string> = {
  Creature: "Créatures",
  Planeswalker: "Planeswalkers",
  Instant: "Éphémères",
  Sorcery: "Rituels",
  Artifact: "Artefacts",
  Enchantment: "Enchantements",
  Battle: "Batailles",
  Land: "Terrains",
};
