// IA : valeur durable d'un permanent, lue dans son texte.
//
// La simulation ne regarde que quelques coups devant elle : un Sol Ring, une Rhystic Study ou un Blood Artist
// rapportent surtout aux tours suivants, qu'elle ne voit pas. Cette note les estime à partir du texte de la carte,
// sans réglage carte par carte : toute nouvelle carte qui produit du mana, fait piocher, crée des jetons,
// draine les adversaires ou réduit les coûts est comptée de la même façon.
import type { Card } from "../../shared/cards.ts";

/** Par mana produit chaque tour par un permanent qui n'est pas un terrain (rocher, elfe). */
const MANA_VALUE = 0.9;
/** Pioche répétée (déclenchement à chaque tour ou à chaque sort). */
const DRAW_ENGINE = 1.5;
/** Pioche répétée qui profite aussi aux adversaires (Howling Mine). */
const SHARED_DRAW = 0.4;
/** Jetons créés à répétition. */
const TOKEN_ENGINE = 1.0;
/** Points de vie retirés aux adversaires à répétition (Blood Artist, Impact Tremors). */
const DRAIN_ENGINE = 1.0;
/** Réduction du coût des sorts. */
const COST_REDUCER = 1.0;
/** Au plus : la valeur durable ne doit pas dépasser celle d'une bonne créature. */
const CAP = 3.5;

const cache = new Map<string, number>();

/** Texte sans le rappel entre parenthèses, en minuscules, ligne par ligne. */
function lines(card: Card): string[] {
  const text = card.faces?.length ? card.faces[0].oracleText : card.oracleText;
  return (text ?? "")
    .replace(/\([^)]*\)/g, "")
    .toLowerCase()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Mana produit par une capacité « {T}: Add … » (sans sacrifice) : le plus grand montant des capacités de la carte. */
function manaAmount(ls: string[]): number {
  let best = 0;
  for (const l of ls) {
    const m = /^([^:"]*\{t\}[^:"]*): add (.+)$/.exec(l);
    if (!m || /sacrifice/.test(m[1])) continue;
    const add = m[2];
    let n = (add.split(/ or |\.|,/)[0].match(/\{[wubrgc]\}/g) ?? []).length;
    const words = /\b(one|two|three|four|five) mana\b/.exec(add);
    if (words) n = Math.max(n, ["one", "two", "three", "four", "five"].indexOf(words[1]) + 1);
    // « Add {G} for each … » (Gaea's Cradle, Elvish Archdruid…) : au moins deux en pratique.
    if (/for each|equal to/.test(add)) n = Math.max(n, 2);
    // Mana à payer pour l'activer (Signets : {1}, {T} → deux mana, un de gagné).
    const paid = Number(/\{(\d+)\}/.exec(m[1])?.[1] ?? 0);
    best = Math.max(best, n - paid);
  }
  return best;
}

/** Valeur durable d'une carte en jeu (hors terrains), d'après son texte. Mémorisée par nom. */
export function ongoingValue(card: Card): number {
  const hit = cache.get(card.name);
  if (hit !== undefined) return hit;
  let v = 0;
  if (!/\bLand\b/.test(card.typeLine)) {
    const ls = lines(card);
    v += MANA_VALUE * Math.min(manaAmount(ls), 3);
    // Les déclenchements d'un équipement ou d'une aura dépendent de la créature qui le porte (et de ses attaques) : pas comptés.
    const repeated = ls.filter((l) => /^(whenever|at the beginning)/.test(l) && !/\b(equipped|enchanted) creature\b/.test(l));
    let draw = 0;
    let tokens = false;
    let drain = false;
    for (const l of repeated) {
      if (/\bdraws? (a|an additional|two|three|\w+) cards?\b|\bdraw cards? equal/.test(l)) {
        // « that player draws », « each player draws » : les adversaires en profitent aussi (Howling Mine).
        draw = Math.max(draw, /\bdraws\b/.test(l) && !/\byou (may )?draw\b/.test(l) ? SHARED_DRAW : DRAW_ENGINE);
      }
      if (/\bcreates? .*tokens?\b/.test(l)) tokens = true;
      if (/each opponent loses|deals? \d+ damage to each opponent|target (opponent|player) loses \d+ life|deals? \d+ damage to any target/.test(l)) drain = true;
    }
    v += draw + (tokens ? TOKEN_ENGINE : 0) + (drain ? DRAIN_ENGINE : 0);
    if (ls.some((l) => /spells? you cast (that [^.]*)?costs? \{\d+\} less|costs? \{\d+\} less to cast/.test(l) && !/this spell costs/.test(l))) v += COST_REDUCER;
  }
  v = Math.min(v, CAP);
  cache.set(card.name, v);
  return v;
}
