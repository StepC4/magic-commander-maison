// Salles (Room, Duskmourn) : deux portes, déverrouillées séparément.
// Règles : on lance une moitié ; la Salle entre avec cette seule porte déverrouillée. Plus tard, tant qu'on a la priorité
// avec la pile vide pendant sa phase principale, on peut payer le coût de mana de la porte verrouillée pour la déverrouiller :
// c'est une action spéciale (pas de pile, personne ne peut y répondre). « Quand vous déverrouillez cette porte » se déclenche
// à chaque déverrouillage, y compris celui de la porte lancée à l'entrée.
import type { ActivatedAbility, TriggeredAbility } from "../../cardScripts.ts";
import { emit } from "../../events.ts";
import { log, playerName } from "../../ops.ts";
import type { CardInstance } from "../../types.ts";
import { alive } from "./base.ts";

/** La porte (0 = moitié gauche, 1 = moitié droite) est-elle déverrouillée ? `castMode` « gallery » = seconde moitié lancée. */
export const doorOpen = (me: CardInstance, door: 0 | 1) => (me.doors ? me.doors[door] : door === 1 ? me.castMode === "gallery" : me.castMode !== "gallery");

/** Action spéciale : déverrouiller la porte `door` pour `cost`, à vitesse de rituel. */
export function unlockDoor(door: 0 | 1, cost: string, name: string): ActivatedAbility {
  return {
    label: `🔓 Déverrouiller ${name} (${cost})`,
    sorcery: true,
    immediate: true,
    cost: { mana: cost },
    restriction: (_db, _s, inst) => (doorOpen(inst, door) ? "Cette porte est déjà déverrouillée." : null),
    resolve: ({ state, source, controller }) => {
      const me = alive(state, source?.iid);
      if (!me || doorOpen(me, door)) return;
      const was = [doorOpen(me, 0), doorOpen(me, 1)] as [boolean, boolean];
      was[door] = true;
      me.doors = was;
      log(state, `${playerName(state, controller)} déverrouille ${name}.`);
      emit(state, { kind: "unlock", iid: me.iid, player: controller, amount: door });
    },
  };
}

/** À l'entrée de la Salle, la porte lancée est déverrouillée : événement « unlock » pour ses déclencheurs. */
export const roomEntersUnlocked: TriggeredAbility = {
  label: "Salle : la porte lancée est déverrouillée",
  event: "etb",
  condition: (_db, _s, me, e) => e.iid === me.iid,
  resolve: ({ state, source, controller }) => {
    const me = alive(state, source?.iid);
    if (me) emit(state, { kind: "unlock", iid: me.iid, player: controller, amount: me.castMode === "gallery" ? 1 : 0 });
  },
};

/** « Quand vous déverrouillez cette porte, … » */
export function whenUnlocked(door: 0 | 1, label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility {
  return {
    label,
    event: "unlock",
    condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === door,
    resolve,
  };
}
