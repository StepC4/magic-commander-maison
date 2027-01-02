import { slotsFeasible } from "./effects.ts";
// Fetchlands (Wooded Foothills, Scalding Tarn, Prismatic Vista…) : quand les casser, et quel terrain aller chercher.
//
// La simulation générale ne voit pas l'intérêt de casser un fetchland : le terrain cherché vaut autant qu'un terrain
// dans l'évaluation, et la capacité coûte un point de vie. C'est pire avec Yavimaya, Cradle of Growth : le fetchland
// devient une Forêt et donne déjà {G}, donc l'IA le gardait et n'avait jamais le rouge ni le bleu d'Animar.
// Ici, la règle est simple, comme un vrai joueur : on casse ses fetchlands dès qu'on peut (en début de phase
// principale, ou à la fin du tour du joueur qui nous précède), et on va chercher le terrain qui apporte les
// couleurs qui manquent (celles du commandant et des sorts en main d'abord).

import type { Card, CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isLand } from "./characteristics.ts";
import { abilityList, cannotActivate, commanderTax as taxOf, manaOptions } from "./game.ts";
import { landFilter } from "./effects.ts";
import type { Action, CardInstance, GameState, Pending } from "./types.ts";

const FETCH = /\{T\}, (Pay 1 life, )?Sacrifice this land: Search your library for an? (.+?) card, put it onto the battlefield( tapped)?, then shuffle\./;
const WUBRG = ["W", "U", "B", "R", "G"] as const;

const safe = <T>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

const card = (db: CardDb, inst: CardInstance | undefined): Card | undefined => (inst ? safe(() => cardData(db, inst), undefined) : undefined);

/** Couleurs qu'un permanent (ou une carte de la bibliothèque) peut produire. */
function colorsOf(db: CardDb, s: GameState, inst: CardInstance): Set<string> {
  const out = new Set<string>();
  for (const m of safe(() => manaOptions(db, s, inst), [])) for (const c of m.colors) out.add(c);
  return out;
}

/** Couleurs que ses terrains et sources de mana en jeu produisent déjà (sans `except`, le fetchland qu'on casse). */
function colorsOnField(db: CardDb, s: GameState, me: number, except?: string): Set<string> {
  const out = new Set<string>();
  for (const inst of battlefieldOf(s, me)) if (inst.iid !== except) for (const c of colorsOf(db, s, inst)) out.add(c);
  return out;
}

/** Couleurs voulues, par importance : celles du commandant en zone de commandement et des sorts en main (2), puis l'identité du deck (1). */
function wantedColors(db: CardDb, s: GameState, me: number): Map<string, number> {
  const p = s.players[me];
  const out = new Map<string, number>();
  const add = (cost: string | undefined, w: number) => {
    for (const c of WUBRG) if (new RegExp(`\\{[^}]*${c}[^}]*\\}`).test(cost ?? "")) out.set(c, Math.max(out.get(c) ?? 0, w));
  };
  for (const i of [...p.command, ...p.hand]) {
    const c = card(db, s.cards[i]);
    if (c && !isLand(c)) add(c.manaCost, 2);
  }
  for (const inst of Object.values(s.cards)) {
    if (inst.owner !== me || !inst.isCommander) continue;
    for (const c of card(db, inst)?.colorIdentity ?? []) if (!out.has(c)) out.set(c, 1);
  }
  return out;
}

interface Fetch {
  inst: CardInstance;
  index: number;
  life: boolean;
  tapped: boolean;
  filter: (c: Card) => boolean;
}

function fetchesOf(db: CardDb, s: GameState, me: number): Fetch[] {
  const out: Fetch[] = [];
  for (const inst of battlefieldOf(s, me)) {
    if (inst.tapped) continue;
    const c = card(db, inst);
    if (!c || !isLand(c)) continue;
    const m = FETCH.exec(c.oracleText);
    if (!m) continue;
    const list = safe(() => abilityList(db, s, inst), []);
    const index = list.findIndex(({ ab }) => ab.cost?.sacrificeSelf && ab.cost?.tap);
    if (index < 0 || safe(() => cannotActivate(db, s, me, inst, index), "x") !== null) continue;
    out.push({ inst, index, life: !!m[1], tapped: !!m[3], filter: landFilter(m[2]) });
  }
  return out;
}

/**
 * Casser un fetchland maintenant ? En phase principale (pile vide), avant de lancer quoi que ce soit, ou au dernier moment
 * (fin du tour du joueur qui nous précède). Le fetchland doit trouver un terrain dans la bibliothèque. Un fetchland qui
 * donne déjà du mana (Yavimaya) et dont le terrain arrive engagé attend le dernier moment, pour ne pas perdre ce mana-là.
 */
export function fetchPlan(db: CardDb, s: GameState, me: number, opts: { main: boolean; lastMoment: boolean }): Action[] | null {
  if (!opts.main && !opts.lastMoment) return null;
  if (s.stack.length || s.pending) return null;
  const p = s.players[me];
  for (const f of fetchesOf(db, s, me)) {
    if (f.life && p.life <= 3) continue;
    if (!p.library.some((i) => safe(() => f.filter(cardData(db, s.cards[i])), false))) continue;
    if (opts.main && f.tapped && colorsOf(db, s, f.inst).size > 0) continue;
    return [{ type: "activate", player: me, iid: f.inst.iid, ability: f.index, x: 0, targets: [], costChoices: [] }];
  }
  return null;
}

/**
 * Terrain cherché et mis sur le champ de bataille (fetchland, Farseek…) : celui qui apporte le plus de couleurs qui manquent,
 * celles du commandant et des sorts en main d'abord ; à égalité, celui qui donne le plus de couleurs.
 */
export function landSearchChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "search" || p.to !== "battlefield" || p.max < 1 || !p.options.length) return null;
  const options = p.options.filter((i) => safe(() => isLand(cardData(db, s.cards[i])), false));
  if (options.length !== p.options.length) return null;
  const me = p.player;
  const have = colorsOnField(db, s, me);
  const wanted = wantedColors(db, s, me);
  const score = (iid: string) => {
    const cols = colorsOf(db, s, s.cards[iid]);
    let n = 0;
    for (const c of cols) n += have.has(c) ? 0.05 : 3 * (wanted.get(c) ?? 0) + 0.1;
    return n;
  };
  const ranked = [...options].sort((a, b) => score(b) - score(a));
  if (p.slots) {
    const picked: string[] = [];
    for (const iid of ranked) if (picked.length < p.max && slotsFeasible(p.slots, [...picked, iid])) picked.push(iid);
    return [{ type: "choose", player: me, iids: picked }];
  }
  return [{ type: "choose", player: me, iids: ranked.slice(0, Math.max(p.min, Math.min(p.max, ranked.length))) }];
}

/**
 * Shockland (Steam Vents, Stomping Ground…) : payer 2 PV pour qu'il arrive dégagé seulement pendant sa phase principale,
 * avec assez de points de vie, quand ce mana de plus permet de lancer un sort de la main ou son commandant ce tour.
 * Cherché au dernier moment (fin du tour d'avant), il arrive engagé : il se dégagera à notre tour.
 */
export function shockChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "yesNo" || p.key !== "shock") return null;
  const me = p.player;
  const pl = s.players[me];
  const iid = (p.data as { iid?: string } | undefined)?.iid;
  const main = s.activePlayer === me && (s.step === "main1" || s.step === "main2");
  if (!main || pl.life < 8) return [{ type: "choose", player: me, yes: false }];
  let sources = 1;
  for (const inst of battlefieldOf(s, me)) {
    if (inst.iid === iid || inst.tapped) continue;
    const c = card(db, inst);
    if (c && !(inst.sick && /Creature/.test(c.typeLine)) && safe(() => manaOptions(db, s, inst).length > 0, false)) sources++;
  }
  const others = new Set<string>();
  for (const inst of battlefieldOf(s, me)) if (inst.iid !== iid && !inst.tapped) for (const col of colorsOf(db, s, inst)) others.add(col);
  const pool = Object.values(pl.manaPool).reduce((a, b) => a + b, 0);
  const castable = [...pl.hand, ...pl.command].some((i) => {
    const inst = s.cards[i];
    const c = card(db, inst);
    if (!c || isLand(c)) return false;
    const cost = c.cmc + (pl.command.includes(i) ? taxOf(s, inst!) : 0);
    if (cost > sources + pool) return false;
    // Ce terrain est nécessaire : sans lui, pas assez de mana, ou une couleur du sort manque.
    if (cost > sources - 1 + pool) return true;
    return [...colorsOf(db, s, s.cards[iid!])].some((col) => !others.has(col) && new RegExp(`\\{[^}]*${col}[^}]*\\}`).test(c.manaCost ?? ""));
  });
  return [{ type: "choose", player: me, yes: castable }];
}
