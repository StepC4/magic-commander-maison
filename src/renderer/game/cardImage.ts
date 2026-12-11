import type { CardDb } from "../../shared/cards.ts";
import { lookupCard } from "../../shared/cards.ts";
import { cardData } from "../../engine/characteristics.ts";
import type { CardInstance } from "../../engine/types.ts";

/** Une créature face cachée est une information cachée : seul son contrôleur voit la vraie carte. */
export function isSecret(inst: CardInstance, viewer: number | undefined): boolean {
  return !!inst.faceDown && inst.controller !== viewer;
}

/** Nom à afficher : « Créature face cachée » pour qui n'a pas le droit de le connaître. */
export function shownName(inst: CardInstance | undefined, viewer: number | undefined): string {
  if (!inst) return "";
  return isSecret(inst, viewer) ? "Créature face cachée" : inst.name;
}

/** Image à afficher pour une carte en jeu : sa vraie carte pour son contrôleur si elle est face cachée, rien (dos de carte) pour les autres. */
export function cardImage(db: CardDb, inst: CardInstance, size: "small" | "large" = "small", viewer?: number): string | undefined {
  if (isSecret(inst, viewer)) return undefined;
  const card = inst.faceDown ? lookupCard(db, inst.name) : (inst.token ?? cardData(db, inst));
  return size === "small" ? (card?.imageSmall ?? card?.image) : card?.image;
}
