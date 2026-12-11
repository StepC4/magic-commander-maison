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
/** Marqueurs +1/+1 multipliés (Hardened Scales, Branching Evolution, Doubling Season…). */
const COUNTER_BOOST = 1.5;
/** Marqueurs +1/+1 posés à répétition (à chaque combat, à chaque terrain…). */
const COUNTER_ENGINE = 0.8;
/** Terrain supplémentaire par tour (Exploration, Azusa) : mana et atterrissages. */
const EXTRA_LAND = 1.0;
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
    // Mot de capacité (« Landfall — Whenever… ») : seule la règle compte.
    .map((l) => l.replace(/^[a-z' ]+ — (?=(whenever|at the beginning|when)\b)/, ""))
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
    let mana = manaAmount(ls);
    // Mana en plus quand un terrain est engagé (Utopia Sprawl, Wild Growth, Nissa) ou à chaque terrain posé (Lotus Cobra).
    for (const l of ls) {
      const extra = /tapped for mana, (its controller|you) adds? (an additional|additional) (.+)$|whenever you tap an? [a-z]+ for mana, add an additional (.+)$/.exec(l);
      if (extra) mana = Math.max(mana, /\btwo\b/.test(extra[3] ?? extra[4] ?? "") ? 2 : Math.max(1, ((extra[3] ?? extra[4] ?? "").match(/\{[wubrgc]\}/g) ?? []).length));
      if (/^whenever a land you control enters, add /.test(l)) mana = Math.max(mana, 1);
    }
    v += MANA_VALUE * Math.min(mana, 3);
    // Les déclenchements d'un équipement ou d'une aura dépendent de la créature qui le porte (et de ses attaques) : pas comptés.
    const repeated = ls.filter((l) => /^(whenever|at the beginning)/.test(l) && !/\b(equipped|enchanted) creature\b/.test(l));
    let draw = 0;
    let tokens = false;
    let drain = false;
    for (const l of repeated) {
      if (/\bdraws? (a|an additional|two|three|\w+|that many) cards?\b|\bdraw cards? equal/.test(l)) {
        // « that player draws », « each player draws » : les adversaires en profitent aussi (Howling Mine).
        draw = Math.max(draw, /\bdraws\b/.test(l) && !/\byou (may )?draw\b/.test(l) ? SHARED_DRAW : DRAW_ENGINE);
      }
      if (/\bcreates? .*tokens?\b/.test(l)) tokens = true;
      if (/each opponent loses|deals? \d+ damage to each opponent|target (opponent|player) loses \d+ life|deals? \d+ damage to any target/.test(l)) drain = true;
    }
    v += draw + (tokens ? TOKEN_ENGINE : 0) + (drain ? DRAIN_ENGINE : 0);
    // Marqueurs +1/+1 multipliés pour toutes ses créatures (remplacement « that many plus one », « twice that many »).
    if (ls.some((l) => /(counters? would be put on|if you would put one or more counters on) [^.]*(you control|your)[^.]*(that many plus|twice that many)/.test(l))) v += COUNTER_BOOST;
    // Marqueurs +1/+1 posés à chaque tour ou à chaque terrain.
    // Seulement sur d'autres créatures (une créature qui ne grandit qu'elle-même compte déjà par sa force).
    else {
      const self = card.name.split(/[ ,]/)[0].toLowerCase();
      const onSelf = (l: string) => new RegExp(`counters? on (this \\w+|${self.replace(/[^a-z0-9]/g, ".")}\\b)`).test(l);
      if (repeated.some((l) => /\bput (a|an|one|two|three|x|\w+) \+1\/\+1 counters?\b|\bdouble the number of \+1\/\+1 counters\b/.test(l) && !onSelf(l))) v += COUNTER_ENGINE;
    }
    if (ls.some((l) => /you may play (an|one|two) additional lands?/.test(l))) v += EXTRA_LAND;
    if (ls.some((l) => /spells? you cast (that [^.]*)?costs? \{\d+\} less|costs? \{\d+\} less to cast/.test(l) && !/this spell costs/.test(l))) v += COST_REDUCER;
  }
  v = Math.min(v, CAP);
  cache.set(card.name, v);
  return v;
}
