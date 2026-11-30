import raw from "../../data/cards.json";
import type { Card, CardDb } from "../shared/cards.ts";

export const db = raw as unknown as CardDb;
export const allCards: Card[] = Object.values(db).sort((a, b) => a.name.localeCompare(b.name));
