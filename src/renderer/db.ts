import raw from "../../data/cards.json";
import names from "../../data/names-localized.json";
import { registerLocalizedNames, type Card, type CardDb } from "../shared/cards.ts";

registerLocalizedNames(names as Record<string, string>);

export const db = raw as unknown as CardDb;
export const allCards: Card[] = Object.values(db).sort((a, b) => a.name.localeCompare(b.name));
