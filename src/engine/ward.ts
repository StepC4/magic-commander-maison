// Ward (protection) : ce que coûte le fait de cibler un permanent, pour le moteur (déclenchement) et l'IA (choix des cibles).
import type { CardDb } from "../shared/cards.ts";
import { abilitiesLost, cardData, grantsFor, hasCreatureType } from "./characteristics.ts";
import { emblemStatic } from "./cardScripts.ts";
import type { CardInstance, GameState, Target } from "./types.ts";

export interface WardCost {
  /** Ward {N} : mana générique à payer. */
  mana: number;
  /** Ward—Payez N points de vie. */
  life: number;
  /** Ward—Défaussez une carte. */
  discard: boolean;
  /** Ward—Sacrifiez un artefact ou une créature légendaire. */
  sacrifice: boolean;
  /** Ward—Sacrifiez trois permanents non-terrain (Valgavoth). */
  sacrificeThree?: boolean;
  /** Ward—Sacrifiez deux permanents (Ulamog, the Defiler). */
  sacrificeTwo?: boolean;
  /** Ward—Sacrifiez une Nourriture (Ygra, Eater of All). */
  sacrificeFood?: boolean;
}

/** Coûts de ward d'un permanent (texte de la carte et capacités données par d'autres permanents). */
export function wardCost(db: CardDb, state: GameState, t: CardInstance): WardCost {
  // Shay Cormac : le ward est perdu.
  if (t.grants.includes("Stripped")) return { mana: 0, life: 0, discard: false, sacrifice: false, sacrificeThree: false };
  const text = cardData(db, t).oracleText;
  const own = /(?:^|, )[Ww]ard \{(\d+)\}/m.exec(text);
  const ownLife = /^Ward—Pay (\d+) life\./m.exec(text);
  const lost = abilitiesLost(db, state, t);
  const grants = grantsFor(db, state, t);
  // Emblème qui donne le ward (Teferi Akosa of Zhalfir : « Knights you control … have ward {1} »).
  const emblemWard = (state.players[t.controller]?.emblems ?? []).map((e) => emblemStatic(e)).filter((e) => e?.ward && e.appliesTo(db, state, t.controller, t)).map((e) => e!.ward!);
  return {
    mana: Math.max(lost || !own ? 0 : parseInt(own[1], 10), t.faceDown?.ward ?? 0, ...grants.map((g) => g.st.ward ?? 0), ...emblemWard),
    life: Math.max(lost || !ownLife ? 0 : parseInt(ownLife[1], 10), ...grants.map((g) => g.st.wardLife ?? 0)),
    discard: !lost && /^Ward—Discard a card\./m.test(text),
    sacrifice: !lost && /^Ward—Sacrifice a legendary artifact or legendary creature\./m.test(text),
    sacrificeThree: !lost && /^Ward—Sacrifice three nonland permanents\./m.test(text),
    sacrificeTwo: !lost && /^Ward—Sacrifice two permanents\./m.test(text),
    sacrificeFood: !lost && /^Ward—Sacrifice a Food\./m.test(text),
  };
}

export function hasWard(w: WardCost): boolean {
  return w.mana > 0 || w.life > 0 || w.discard || w.sacrifice || !!w.sacrificeThree || !!w.sacrificeTwo || !!w.sacrificeFood;
}

/** Kopala, Warden of Waves : {2} de plus par Kopala adverse dont un Ondin est ciblé par ce sort ou cette capacité. */
export function kopalaTax(db: CardDb, state: GameState, player: number, targets: Target[]): number {
  let tax = 0;
  for (const i of state.battlefield) {
    const k = state.cards[i];
    if (!k || k.name !== "Kopala, Warden of Waves" || k.controller === player || abilitiesLost(db, state, k)) continue;
    if (targets.some((t) => t.kind === "card" && state.cards[t.iid]?.zone === "battlefield" && state.cards[t.iid].controller === k.controller && hasCreatureType(db, state, state.cards[t.iid], "Merfolk"))) tax += 2;
  }
  return tax;
}
