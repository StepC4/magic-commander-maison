// Ward (protection) : ce que coûte le fait de cibler un permanent, pour le moteur (déclenchement) et l'IA (choix des cibles).
import type { CardDb } from "../shared/cards.ts";
import { abilitiesLost, cardData, grantsFor } from "./characteristics.ts";
import type { CardInstance, GameState } from "./types.ts";

export interface WardCost {
  /** Ward {N} : mana générique à payer. */
  mana: number;
  /** Ward—Payez N points de vie. */
  life: number;
  /** Ward—Défaussez une carte. */
  discard: boolean;
  /** Ward—Sacrifiez un artefact ou une créature légendaire. */
  sacrifice: boolean;
}

/** Coûts de ward d'un permanent (texte de la carte et capacités données par d'autres permanents). */
export function wardCost(db: CardDb, state: GameState, t: CardInstance): WardCost {
  const text = cardData(db, t).oracleText;
  const own = /(?:^|, )[Ww]ard \{(\d+)\}/m.exec(text);
  const ownLife = /^Ward—Pay (\d+) life\./m.exec(text);
  const lost = abilitiesLost(db, state, t);
  const grants = grantsFor(db, state, t);
  return {
    mana: Math.max(lost || !own ? 0 : parseInt(own[1], 10), ...grants.map((g) => g.st.ward ?? 0)),
    life: Math.max(lost || !ownLife ? 0 : parseInt(ownLife[1], 10), ...grants.map((g) => g.st.wardLife ?? 0)),
    discard: !lost && /^Ward—Discard a card\./m.test(text),
    sacrifice: !lost && /^Ward—Sacrifice a legendary artifact or legendary creature\./m.test(text),
  };
}

export function hasWard(w: WardCost): boolean {
  return w.mana > 0 || w.life > 0 || w.discard || w.sacrifice;
}
