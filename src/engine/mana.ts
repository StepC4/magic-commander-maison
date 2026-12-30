import type { Card } from "../shared/cards.ts";
import type { ManaColor, ManaPool } from "./types.ts";

export const MANA_COLORS: ManaColor[] = ["W", "U", "B", "R", "G", "C"];

export function emptyPool(): ManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

export function poolTotal(pool: ManaPool): number {
  return MANA_COLORS.reduce((n, c) => n + pool[c], 0);
}

export interface ParsedCost {
  generic: number;
  colored: Partial<Record<ManaColor, number>>;
  /** Hybrides : chaque entrée liste les façons de payer ("2" = deux génériques). */
  hybrid: string[][];
  /** Phyrexian : couleur, ou 2 points de vie. */
  phyrexian: ManaColor[];
  x: number;
  /** {S} : un mana venant d'une source neige. */
  snow: number;
}

export function parseCost(cost: string): ParsedCost {
  const out: ParsedCost = { generic: 0, colored: {}, hybrid: [], phyrexian: [], x: 0, snow: 0 };
  // Pour une carte double, seul le coût de la face avant compte.
  const front = cost.split(" // ")[0];
  for (const m of front.matchAll(/\{([^}]+)\}/g)) {
    const s = m[1];
    if (/^\d+$/.test(s)) out.generic += parseInt(s, 10);
    else if (s === "X") out.x++;
    else if (s === "S") out.snow++;
    else if (/^[WUBRGC]$/.test(s)) out.colored[s as ManaColor] = (out.colored[s as ManaColor] ?? 0) + 1;
    else if (/^[WUBRG]\/P$/.test(s)) out.phyrexian.push(s[0] as ManaColor);
    else if (s.includes("/")) out.hybrid.push(s.split("/").filter((p) => p !== "P"));
  }
  return out;
}

export interface PaymentResult {
  pool: ManaPool;
  lifePaid: number;
  /** Mana neige dépensé pour les {S}, par couleur. */
  snowUsed: Partial<Record<ManaColor, number>>;
}

/**
 * Paie un coût avec la réserve de mana. Renvoie la réserve restante,
 * ou null si le mana ne suffit pas. Les coûts phyrexians sont payés en mana
 * si possible, sinon avec 2 points de vie.
 */
export function payCost(pool: ManaPool, cost: ParsedCost, extraGeneric: number, life: number, snow: Partial<Record<ManaColor, number>> = {}): PaymentResult | null {
  const p = { ...pool };
  let lifePaid = 0;
  // {S} : payé d'abord, avec du mana venu d'une source neige.
  const snowUsed: Partial<Record<ManaColor, number>> = {};
  for (let i = 0; i < (cost.snow ?? 0); i++) {
    const c = (Object.keys(p) as ManaColor[]).find((k) => p[k] > 0 && Math.min(snow[k] ?? 0, pool[k]) - (snowUsed[k] ?? 0) > 0);
    if (!c) return null;
    p[c]--;
    snowUsed[c] = (snowUsed[c] ?? 0) + 1;
  }

  for (const [color, n] of Object.entries(cost.colored) as [ManaColor, number][]) {
    if (p[color] < n) return null;
    p[color] -= n;
  }
  for (const color of cost.phyrexian) {
    if (p[color] > 0) p[color]--;
    else if (life - lifePaid >= 2) lifePaid += 2;
    else return null;
  }
  let generic = cost.generic + extraGeneric;
  for (const options of cost.hybrid) {
    const color = options.find((o) => /^[WUBRGC]$/.test(o) && p[o as ManaColor] > 0) as ManaColor | undefined;
    if (color) p[color]--;
    else if (options.includes("2")) generic += 2;
    else return null;
  }
  // Le générique se paie d'abord avec l'incolore, puis avec la couleur la plus abondante.
  while (generic > 0) {
    if (p.C > 0) {
      p.C--;
    } else {
      const best = (["W", "U", "B", "R", "G"] as ManaColor[]).sort((a, b) => p[b] - p[a])[0];
      if (p[best] === 0) return null;
      p[best]--;
    }
    generic--;
  }
  return { pool: p, lifePaid, snowUsed };
}

export function manaValueLabel(cost: ParsedCost): number {
  return cost.generic + Object.values(cost.colored).reduce((a, b) => a + (b ?? 0), 0) + cost.hybrid.length + cost.phyrexian.length + (cost.snow ?? 0);
}

/**
 * Capacités de mana simples "{T}: Add …" lues dans le texte de la carte.
 * Renvoie la liste des couleurs que l'on peut produire avec une activation,
 * et combien de mana chaque activation produit.
 */
export interface ManaAbility {
  colors: ManaColor[];
  amount: number;
  /** Points de vie à payer (Mana Confluence). */
  life?: number;
  /** Mana réservé à certains sorts ("sliver", "type:<Type>"). */
  only?: string;
  /** La source est sacrifiée (Trésor). */
  sacrifice?: boolean;
  /** Ajoute exactement ces manas (karoo : {U}{R}), quelle que soit la couleur demandée parmi eux. */
  all?: ManaColor[];
  /** Blessures infligées à son contrôleur : terrains à douleur (1), Talismans (1), Ancient Tomb (2). */
  pain?: number;
  /** « X mana in any combination of colors » : le joueur peut répartir le mana entre plusieurs couleurs. */
  combo?: boolean;
  /** Saprazzan Skerry : retirer un marqueur d'épuisement (sacrifié quand il n'en reste plus). */
  depletion?: boolean;
}

const COLOR_WORD: Record<string, ManaColor[]> = {
  "one mana of any color": ["W", "U", "B", "R", "G"],
};

export function manaAbilities(card: Card): ManaAbility[] {
  const out: ManaAbility[] = [];
  const text = card.faces ? card.faces[0].oracleText : card.oracleText;
  // Joraga Treespeaker : ses capacités de mana dépendent de son niveau (lands.ts).
  if (card.name === "Joraga Treespeaker") return out;
  for (const line of text.split("\n")) {
    const m = /^\(?\{T\}: Add (.+?)\.\)?$/.exec(line.trim().replace(/ \([^()]*\)$/, "")); // texte de rappel en fin de ligne ignoré
    if (!m) continue;
    const what = m[1];
    // Ugin's Labyrinth : un ou deux {C} selon la carte exilée (lands.ts).
    if (/^\{C\}\. If a card is exiled with this land/.test(what)) continue;
    // Interdimensional Web Watch : mana réservé aux sorts lancés depuis l'exil (lands.ts).
    if (/only to cast spells from exile/.test(what)) continue;
    // Tablet of Discovery : {R}{R} réservés aux éphémères et aux rituels (lands.ts).
    if (/only to cast instant and sorcery spells/.test(what)) continue;
    // Giada : mana réservé aux sorts d'Ange (lands.ts).
    if (/only to cast an Angel spell/.test(what)) continue;
    if (/ for each |^an amount of /.test(what)) continue;
    // Glittering Stockpile : la capacité pose aussi un marqueur (programmée à la main).
    if (/Put a stash counter/.test(what)) continue;
    // Capacité sous condition (Verge…) : calculée par le moteur.
    if (/Activate only if/.test(what)) continue; // quantité variable : calculée par le moteur (Everflowing Chalice…)
    if (COLOR_WORD[what]) {
      out.push({ colors: COLOR_WORD[what], amount: 1 });
      continue;
    }
    // "{R} or {G}", "{W}, {U}, or {B}", "{C}{C}"
    const symbols = [...what.matchAll(/\{([WUBRGC])\}/g)].map((x) => x[1] as ManaColor);
    if (!symbols.length) continue;
    const hurt = /This (?:land|artifact|creature) deals (\d+) damage to you$/.exec(what);
    const pain = hurt ? { pain: Number(hurt[1]) } : {};
    if (/\bor\b/.test(what)) out.push({ colors: [...new Set(symbols)], amount: 1, ...pain });
    else if (new Set(symbols).size > 1) out.push({ colors: [...new Set(symbols)], amount: 1, all: symbols });
    else out.push({ colors: [symbols[0]], amount: symbols.length, ...pain });
  }
  return out;
}
