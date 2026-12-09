// IA : choix d'une couleur (Gauntlet of Power, Painter's Servant, Utopia Sprawl, Coldsteel Heart, Throne of Eldraine,
// terrains « prospères », Ward Sliver) et couleur du mana d'une source « de n'importe quelle couleur ».
//
// La simulation ne voit pas la différence tout de suite (rien ne change avant le prochain paiement ou le prochain combat) :
// sans ce module, l'IA prenait le premier choix de la liste, Blanc, quel que soit son deck.
import { isActive, isOpponent } from "./teams.ts";
import type { CardDb, Card } from "../shared/cards.ts";
import { battlefieldOf, cardData, isCreature, isLand } from "./characteristics.ts";
import type { Action, CardInstance, GameState, Pending } from "./types.ts";

type Color = "W" | "U" | "B" | "R" | "G";
const COLORS: Color[] = ["W", "U", "B", "R", "G"];
const BY_NAME: Record<string, Color> = { Blanc: "W", Bleu: "U", Noir: "B", Rouge: "R", Vert: "G" };
const BASIC: Record<Color, string> = { W: "Plains", U: "Island", B: "Swamp", R: "Mountain", G: "Forest" };
const WORD: Record<Color, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green" };

/** Choix de couleur durables (la couleur reste attachée au permanent) : réglés sans simulation. */
const LASTING_KEYS = new Set(["gauntletColor", "sprawlColor", "throneColor", "heartColor", "thrivingColor"]);
/** Mana d'une couleur au choix : la couleur la plus utile sert de premier essai (la simulation compare les autres). */
const MANA_KEYS = new Set(["addColor", "manaColor", "addManaColor", "elColorMana", "cataractsMana"]);

const ANIMAR = "Animar, Soul of Elements";
const PAINTER = "Painter's Servant";

const safe = <T>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

const data = (db: CardDb, inst: CardInstance | undefined): Card | undefined => (inst ? safe(() => cardData(db, inst), undefined) : undefined);
const pips = (card: Card | undefined, c: Color) => (card?.manaCost.match(new RegExp(`\\{[^}]*${c}[^}]*\\}`, "g")) ?? []).length;

/** Besoin de chaque couleur pour le joueur : coûts de son commandant, de sa main, de son deck et de ses permanents. */
export function colorNeeds(db: CardDb, s: GameState, me: number): Record<Color, number> {
  const q = s.players[me];
  const need: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const add = (iid: string, w: number) => {
    const card = data(db, s.cards[iid]);
    if (!card || isLand(card)) return;
    for (const c of COLORS) need[c] += w * pips(card, c);
  };
  for (const iid of Object.keys(s.cards)) {
    const inst = s.cards[iid];
    if (inst.owner === me && inst.isCommander) {
      add(iid, 3);
      for (const c of data(db, inst)?.colorIdentity ?? []) need[c as Color] += 2;
    }
  }
  for (const iid of q.hand) add(iid, 1);
  for (const iid of q.library) add(iid, 0.15);
  return need;
}

/** Nombre de sources (terrains, permanents de mana) qui produisent déjà chaque couleur. */
function sources(db: CardDb, s: GameState, me: number): Record<Color, number> {
  const out: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const inst of battlefieldOf(s, me)) {
    const card = data(db, inst);
    if (!card) continue;
    const text = `${card.typeLine}\n${card.oracleText}`;
    if (!/Add|Plains|Island|Swamp|Mountain|Forest/.test(text)) continue;
    if (/any color|any one color/i.test(text)) for (const c of COLORS) out[c] += 0.5;
    for (const c of COLORS) if (new RegExp(`\\{${c}\\}|${BASIC[c]}`).test(text)) out[c] += 1;
  }
  return out;
}

const colorsOf = (db: CardDb, inst: CardInstance) => (data(db, inst)?.colors ?? []) as Color[];

/** Score de chaque couleur pour le choix en attente (le plus haut gagne). */
function colorScores(db: CardDb, s: GameState, p: Extract<Pending, { kind: "chooseMode" }>): Record<Color, number> | null {
  const me = p.player;
  const src = s.cards[(p.data?.iid as string | undefined) ?? ""];
  const need = colorNeeds(db, s, me);
  const have = sources(db, s, me);
  const score: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const mineAll = battlefieldOf(s, me);
  const foes = s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost).flatMap((q) => battlefieldOf(s, q.id));
  switch (p.key) {
    case "gauntletColor":
      // Créatures de la couleur : +1/+1 (chez tout le monde) ; terrains de base de la couleur : un mana de plus (chez tout le monde).
      for (const c of COLORS) {
        const basics = (list: CardInstance[]) => list.filter((i) => { const d = data(db, i); return !!d && isLand(d) && d.typeLine.includes("Basic") && d.typeLine.includes(BASIC[c]); }).length;
        const creatures = (list: CardInstance[]) => list.filter((i) => { const d = data(db, i); return !!d && isCreature(d) && colorsOf(db, i).includes(c); }).length;
        score[c] = 1.5 * basics(mineAll) + creatures(mineAll) - 0.5 * basics(foes) - 0.7 * creatures(foes) + 0.3 * need[c];
      }
      return score;
    case "sprawlColor":
      if (src?.name === PAINTER) return painterScores(db, s, me, need);
      if (src?.name === "Ward Sliver") {
        // Protection contre la couleur la plus présente chez les adversaires (sans gêner ses propres sorts).
        for (const c of COLORS) score[c] = foes.filter((i) => colorsOf(db, i).includes(c)).length - 0.1 * need[c];
        return score;
      }
      break;
    case "throneColor": {
      // Le mana ne paie que les sorts monocolores de la couleur.
      const q = s.players[me];
      for (const [list, w] of [[q.hand, 1], [q.library, 0.3], [q.command, 2]] as const)
        for (const iid of list) {
          const card = data(db, s.cards[iid]);
          if (card && !isLand(card) && card.colors.length === 1) score[card.colors[0] as Color] += w;
        }
      return score;
    }
  }
  // Mana : la couleur dont le deck a le plus besoin, surtout si peu de sources la produisent déjà.
  const lasting = LASTING_KEYS.has(p.key);
  for (const c of COLORS) score[c] = need[c] / (lasting ? 1 + have[c] : 1);
  return score;
}

/**
 * Painter's Servant : avec Animar (protection contre le blanc et le noir), blanc ou noir : Animar devient imblocable
 * et intouchable. Sinon la couleur du deck (les cartes adverses de cette couleur n'y gagnent rien),
 * en évitant de donner une protection aux permanents adverses contre nos propres sorts.
 */
function painterScores(db: CardDb, s: GameState, me: number, need: Record<Color, number>): Record<Color, number> {
  const score: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const animar = Object.values(s.cards).some((c) => c.owner === me && c.name === ANIMAR && c.zone !== "graveyard" && c.zone !== "exile");
  const protectedBy = (owner: (id: number) => boolean, c: Color) =>
    s.battlefield.filter((i) => { const x = s.cards[i]; return !!x && owner(x.controller) && new RegExp(`[Pp]rotection from[^.\\n]*${WORD[c]}`).test(data(db, x)?.oracleText ?? ""); }).length;
  for (const c of COLORS) {
    score[c] = 0.2 * need[c] + 3 * protectedBy((id) => id === me, c) - 3 * protectedBy((id) => id !== me, c);
    if (animar && (c === "W" || c === "B")) score[c] += 100;
  }
  // Animar : blanc d'abord, noir si un Gauntlet of Power à soi a déjà choisi le noir.
  if (animar) {
    const gauntletBlack = battlefieldOf(s, me).some((i) => i.name === "Gauntlet of Power" && i.chosenColor === "B");
    score[gauntletBlack ? "B" : "W"] += 1;
  }
  return score;
}

/** Couleur choisie par l'IA : `lastingOnly` pour ne traiter que les choix durables (sans simulation). */
export function colorChoice(db: CardDb, s: GameState, p: Pending, lastingOnly = false): Action[] | null {
  if (p.kind !== "chooseMode") return null;
  if (!LASTING_KEYS.has(p.key) && (lastingOnly || !MANA_KEYS.has(p.key))) return null;
  const modes = p.modes.map((m) => BY_NAME[m]);
  if (modes.filter(Boolean).length < 2) return null;
  const score = colorScores(db, s, p);
  if (!score) return null;
  let best = -1;
  modes.forEach((c, m) => {
    if (c && (best < 0 || score[c] > score[modes[best]!] + 1e-9)) best = m;
  });
  return best < 0 ? null : [{ type: "choose", player: p.player, mode: best }];
}
