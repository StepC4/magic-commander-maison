// IA : choix du deck Zellix (meule, vol de contrôle, réanimation) dont la bonne réponse ne se voit pas par simulation.
// Les choix de la forme « mettre au cimetière la moins bonne carte » (Scion of Halaster), « nommer une carte de sa bibliothèque »
// (Demonic Consultation), « séparer en deux piles de même valeur » (Fact or Fiction) y sont réglés à la main.
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isCreature, isLand, power, toughness } from "./characteristics.ts";
import { isOpponent } from "./teams.ts";
import type { Action, GameState, Pending } from "./types.ts";

const safe = <T>(f: () => T, d: T): T => {
  try {
    return f();
  } catch {
    return d;
  }
};

/** Valeur approximative d'une carte pour son propriétaire (garder la meilleure, se défausser de la moins bonne). */
function cardWorth(db: CardDb, s: GameState, iid: string, me: number): number {
  const inst = s.cards[iid];
  if (!inst) return 0;
  const card = safe(() => cardData(db, inst), null);
  if (!card) return 0;
  if (isLand(card)) {
    const lands = battlefieldOf(s, me).filter((i) => safe(() => isLand(cardData(db, i)), false)).length;
    return lands < 5 ? 5 : lands < 7 ? 2.5 : 1;
  }
  // Une créature au cimetière se réanimera : elle y perd moins qu'un sort.
  return 2 + card.cmc * 0.6 - (isCreature(card) ? 1.5 : 0);
}

/** Valeur approximative d'une créature en jeu. */
const creatureWorth = (db: CardDb, s: GameState, iid: string) => {
  const inst = s.cards[iid];
  return inst ? safe(() => Math.max(0, power(db, s, inst)) + Math.max(0, toughness(db, s, inst)) * 0.5, 2) : 0;
};

export function zellixChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  const me = p.player;
  // Scion of Halaster : la moins bonne des deux cartes du dessus va au cimetière.
  if (p.kind === "choosePermanents" && p.key === "scionDraw") {
    const worst = [...p.options].sort((a, b) => cardWorth(db, s, a, me) - cardWorth(db, s, b, me))[0];
    return worst ? [{ type: "choose", player: me, iids: [worst] }] : null;
  }
  // Demonic Consultation : nommer la meilleure carte non-terrain de sa bibliothèque (jamais une carte absente : il faudrait tout exiler).
  if (p.kind === "chooseMode" && p.key === "consultName") {
    const lib = s.players[me].library.map((i) => s.cards[i]).filter(Boolean);
    const oracle = lib.find((c) => c.name === "Thassa's Oracle");
    const best = oracle ?? [...lib].filter((c) => !safe(() => isLand(cardData(db, c)), true)).sort((a, b) => safe(() => cardData(db, b).cmc - cardData(db, a).cmc, 0))[0] ?? lib[0];
    const mode = best ? p.modes.indexOf(best.name) : 0;
    return [{ type: "choose", player: me, mode: Math.max(0, mode) }];
  }
  // Arcane Denial : piocher les deux cartes.
  if (p.kind === "chooseMode" && p.key === "arcaneDenialDraw") return [{ type: "choose", player: me, mode: p.modes.length - 1 }];
  // Fact or Fiction : l'adversaire sépare en deux piles de valeur proche (une par une, de la meilleure à la moins bonne).
  if (p.kind === "choosePermanents" && p.key === "fofSplit") {
    const caster = (p.data.caster as number) ?? me;
    const ranked = [...p.options].sort((a, b) => cardWorth(db, s, b, caster) - cardWorth(db, s, a, caster));
    // Meilleure carte seule d'un côté si elle vaut presque le reste : on équilibre au plus juste.
    const a: string[] = [];
    let sumA = 0;
    let sumB = 0;
    for (const iid of ranked) {
      const w = cardWorth(db, s, iid, caster);
      if (sumA <= sumB) {
        a.push(iid);
        sumA += w;
      } else sumB += w;
    }
    return [{ type: "choose", player: me, iids: a }];
  }
  // Fact or Fiction : on prend la pile qui vaut le plus.
  if (p.kind === "chooseMode" && p.key === "fofPick") {
    const worth = (piles: string[]) => piles.reduce((n, i) => n + cardWorth(db, s, i, me), 0);
    const [a, b] = [worth(p.data.a as string[]), worth(p.data.b as string[])];
    return [{ type: "choose", player: me, mode: b > a ? 1 : 0 }];
  }
  // Ponder : on mélange si les trois cartes du dessus sont surtout des terrains inutiles.
  if (p.kind === "yesNo" && p.key === "ponderShuffle") {
    const top = (p.data.top as string[]) ?? [];
    const lands = top.filter((i) => s.cards[i] && safe(() => isLand(cardData(db, s.cards[i])), false)).length;
    const inPlay = battlefieldOf(s, me).filter((i) => safe(() => isLand(cardData(db, i)), false)).length;
    return [{ type: "choose", player: me, yes: lands === 3 || (lands === 2 && inPlay >= 5) }];
  }
  // Treachery : on dégage le maximum de terrains.
  if (p.kind === "choosePermanents" && p.key === "treacheryUntap") return [{ type: "choose", player: me, iids: p.options.slice(0, p.max) }];
  // Illithid Harvester : retourner face cachée seulement les bonnes créatures adverses (une 2/2 vaut moins qu'elles).
  if (p.kind === "choosePermanents" && p.key === "ceremorphosis") {
    const iids = p.options.filter((i) => s.cards[i] && isOpponent(s, me, s.cards[i].controller) && creatureWorth(db, s, i) > 4);
    return [{ type: "choose", player: me, iids }];
  }
  // Plant Tadpoles : engager les créatures adverses les plus dangereuses (au besoin, les siennes les moins utiles pour compléter).
  if (p.kind === "choosePermanents" && p.key === "tadpolesTap") {
    const foes = p.options.filter((i) => s.cards[i] && isOpponent(s, me, s.cards[i].controller)).sort((a, b) => creatureWorth(db, s, b) - creatureWorth(db, s, a));
    const mine = p.options.filter((i) => !foes.includes(i)).sort((a, b) => creatureWorth(db, s, a) - creatureWorth(db, s, b));
    return [{ type: "choose", player: me, iids: [...foes, ...mine].slice(0, p.min) }];
  }
  return null;
}
