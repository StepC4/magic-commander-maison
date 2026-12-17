// Paiement automatique du joueur humain : comme l'IA, il sait aussi activer les Signets, Arcum's Astrolabe,
// Prismatic Lens et les terrains filtres (« {1}, {T} : ajouter … »), que planManaPayment n'engage pas seul.
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf } from "./characteristics.ts";
import { costOf } from "./cardScripts.ts";
import { abilityList, planAutoTap, planManaPayment } from "./game.ts";
import type { PayOpts } from "./game/costs.ts";
import { filterBoosts, type ManaBoost } from "./ai/candidates.ts";
import { safe } from "./ai/evaluate.ts";
import type { Action, GameState, ManaColor } from "./types.ts";

type Taps = { iid: string; color: ManaColor }[] | null;

/** Un permanent dégagé du joueur a-t-il une capacité de mana qui coûte du mana en plus de {T} ? */
function hasFilterSource(db: CardDb, s: GameState, player: number): boolean {
  return battlefieldOf(s, player).some(
    (inst) =>
      !inst.tapped &&
      safe(
        () =>
          abilityList(db, s, inst).some(({ ab }) => {
            if (!ab.isMana) return false;
            const c = costOf(db, s, ab, inst);
            return !!c.tap && !!c.mana;
          }),
        false,
      ),
  );
}

// Les états « filtres activés » ne dépendent que de l'état et du joueur : calculés une fois par état.
const cache = new WeakMap<GameState, Map<number, ManaBoost[]>>();
function filterStates(db: CardDb, s: GameState, player: number): ManaBoost[] {
  let byPlayer = cache.get(s);
  if (!byPlayer) cache.set(s, (byPlayer = new Map()));
  let out = byPlayer.get(player);
  if (!out) {
    out = hasFilterSource(db, s, player) ? safe(() => filterBoosts(db, s, [], player), []) : [];
    byPlayer.set(player, out);
  }
  return out;
}

const tapActions = (player: number, taps: NonNullable<Taps>): Action[] => taps.map((t) => ({ type: "tapForMana", player, iid: t.iid, color: t.color }));

/** Actions de mana pour payer : d'abord les sources « {T} : ajouter », sinon en activant aussi les filtres. */
function withFilters(db: CardDb, s: GameState, player: number, plan: (t: GameState) => Taps): Action[] | null {
  const direct = plan(s);
  if (direct) return tapActions(player, direct);
  for (const b of filterStates(db, s, player)) {
    const taps = safe(() => plan(b.state), null as Taps);
    if (taps) return [...b.pre, ...tapActions(player, taps)];
  }
  return null;
}

/** Actions de mana à jouer avant de lancer ce sort, ou null si on ne peut pas le payer. */
export function autoManaForSpell(db: CardDb, s: GameState, player: number, iid: string, x = 0, mode?: string, phyLife = 0): Action[] | null {
  return withFilters(db, s, player, (t) => planAutoTap(db, t, player, iid, x, mode, phyLife));
}

/** Actions de mana pour payer un coût de capacité, ou null si on ne peut pas le payer. */
export function autoManaForCost(db: CardDb, s: GameState, player: number, manaCost: string, adjust: number, opts: PayOpts = {}): Action[] | null {
  return withFilters(db, s, player, (t) => planManaPayment(db, t, player, manaCost, adjust, opts.abilitySource ? { ...opts, abilitySource: t.cards[opts.abilitySource.iid] ?? opts.abilitySource } : opts));
}
