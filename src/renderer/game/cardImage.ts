import type { CardDb } from "../../shared/cards.ts";
import { lookupCard } from "../../shared/cards.ts";
import { cardData } from "../../engine/characteristics.ts";
import type { CardInstance } from "../../engine/types.ts";

/** Image à afficher pour une carte en jeu. Une créature face cachée (manifestation…) montre la vraie carte, assombrie par la vue. */
export function cardImage(db: CardDb, inst: CardInstance, size: "small" | "large" = "small"): string | undefined {
  const card = inst.faceDown ? lookupCard(db, inst.name) : (inst.token ?? cardData(db, inst));
  return size === "small" ? (card?.imageSmall ?? card?.image) : card?.image;
}
