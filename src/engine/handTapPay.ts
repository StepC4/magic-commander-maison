// Convocation et improvisation, côté joueur : pendant le lancement d'un sort, un clic sur une créature
// (ou un artefact) dégagé l'engage directement pour payer, sans passer par le menu de la carte.
import type { CardDb } from "../shared/cards.ts";
import type { GameState, CardInstance } from "./types.ts";
import { activatedAbilities, cannotActivate } from "./game/abilities.ts";
import { costOf } from "./cardScripts.ts";
import { manaOptions } from "./game/lands.ts";
import { cardData, power } from "./characteristics.ts";

/** Index de la capacité « engager un permanent pour payer » (convocation, improvisation) d'une carte en main, ou -1. */
export function handTapAbility(db: CardDb, state: GameState, inst: CardInstance | undefined): number {
  if (!inst || inst.zone !== "hand") return -1;
  try {
    return activatedAbilities(db, state, inst).findIndex((ab) => ab.isMana && ab.zone === "hand" && !!costOf(db, state, ab, inst).tapCreatures);
  } catch {
    return -1;
  }
}

/** Ce permanent peut-il être engagé pour payer le sort `spell` (convocation / improvisation) ? */
export function canTapToPay(db: CardDb, state: GameState, player: number, spell: CardInstance | undefined, perm: CardInstance): boolean {
  const index = handTapAbility(db, state, spell);
  if (index < 0 || !spell || perm.zone !== "battlefield" || perm.controller !== player || perm.tapped) return false;
  if (cannotActivate(db, state, player, spell, index) !== null) return false;
  try {
    const cost = costOf(db, state, activatedAbilities(db, state, spell)[index], spell).tapCreatures;
    return !!cost && cost.filter(db, state, perm, spell);
  } catch {
    return false;
  }
}

/** Permanents que le joueur peut engager pour payer ce sort. */
export function tapToPayChoices(db: CardDb, state: GameState, player: number, spell: CardInstance | undefined): string[] {
  if (handTapAbility(db, state, spell) < 0) return [];
  return state.battlefield.filter((iid) => canTapToPay(db, state, player, spell, state.cards[iid]));
}

/** Mana déjà réservé à ce sort par la convocation / l'improvisation. */
export function reservedFor(state: GameState, player: number, iid: string): number {
  return state.players[player].restricted.filter((r) => r.only === `card:${iid}`).reduce((n, r) => n + r.n, 0);
}

/**
 * Les n permanents à engager d'un coup (« Engager N ») : d'abord ceux qui ne produisent pas de mana
 * (les sources servent déjà au paiement normal), puis les plus petits.
 */
export function pickToPay(db: CardDb, state: GameState, player: number, spell: CardInstance | undefined, n: number): string[] {
  const safe = <T>(f: () => T, d: T) => {
    try {
      return f();
    } catch {
      return d;
    }
  };
  const score = (iid: string) => {
    const inst = state.cards[iid];
    return (safe(() => manaOptions(db, state, inst).length > 0, false) ? 1000 : 0) + safe(() => power(db, state, inst), 0) * 10 + safe(() => cardData(db, inst).cmc ?? 0, 0);
  };
  return tapToPayChoices(db, state, player, spell)
    .sort((a, b) => score(a) - score(b))
    .slice(0, Math.max(0, n));
}

/** Mana qu'il reste à payer pour ce sort, une fois déduit le mana déjà réservé par la convocation. */
export function stillToPay(db: CardDb, state: GameState, player: number, spell: CardInstance | undefined, x = 0): number {
  if (!spell) return 0;
  let cmc = 0;
  try {
    cmc = cardData(db, spell).cmc ?? 0;
  } catch {
    /* carte inconnue */
  }
  return Math.max(0, cmc + x - reservedFor(state, player, spell.iid));
}
