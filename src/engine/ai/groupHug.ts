// IA : decks « group hug » (Kenrith…).
import type { GameState, Attack } from "../types.ts";

// ───────────────────────── Group hug (deck Kenrith) ─────────────────────────

/** Commandants des decks « group hug » : donner à tout le monde, un peu plus à soi, et gagner autrement qu'en attaquant. */
const GROUP_HUG_COMMANDERS = new Set(["Kenrith, the Returned King", "Kynaios and Tiro of Meletis", "Phelddagrif", "Zedruu the Greathearted"]);
const hugCache = new Map<string, boolean>();

/** Le joueur joue un deck group hug (son commandant est dans la liste ci-dessus). */
export function isGroupHug(s: GameState, id: number): boolean {
  const q = s.players[id];
  if (!q) return false;
  const key = `${s.seed}|${id}|${q.name}`;
  const hit = hugCache.get(key);
  if (hit !== undefined) return hit;
  let yes = false;
  for (const inst of Object.values(s.cards)) if (inst.owner === id && inst.isCommander && GROUP_HUG_COMMANDERS.has(inst.name)) yes = true;
  if (hugCache.size > 200) hugCache.clear();
  hugCache.set(key, yes);
  return yes;
}

/**
 * Coût d'une attaque pour un joueur group hug : chaque joueur attaqué devient un ennemi (rancune des IA,
 * vengeance des humains) qui ne lui laissera pas le temps d'assembler sa victoire alternative.
 * Une attaque ne vaut donc la peine que si elle élimine un joueur ou rapporte beaucoup.
 */
const HUG_ATTACK_COST = 3;
export function hugAttackPenalty(s: GameState, end: GameState, attacks: Attack[]): number {
  let cost = 0;
  for (const d of new Set(attacks.map((a) => a.defender))) {
    if (end.players[d]?.lost) continue;
    const onlyWalkers = attacks.filter((a) => a.defender === d).every((a) => a.planeswalker);
    cost += onlyWalkers ? 1 : HUG_ATTACK_COST;
  }
  return cost;
}
