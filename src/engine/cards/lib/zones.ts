// Bibliothèque commune : changements de zone (clignoter, exil jusqu'à la fin du tour, présage, réanimation, vol de contrôle).
import type { CardDb } from "../../../shared/cards.ts";
import { defineChoice, type ActivatedAbility } from "../../cardScripts.ts";
import { applyEtbRules } from "../../game.ts";
import { addCounters, log, moveCard, playerName } from "../../ops.ts";
import { isActive } from "../../teams.ts";
import type { CardInstance, GameState } from "../../types.ts";
import { alive, delay } from "./base.ts";

/** Exile des permanents puis les renvoie sur le champ de bataille (sous le contrôle de leur propriétaire, ou de `under`). */
export function flicker(db: CardDb, state: GameState, iids: string[], under?: number): string[] {
  const back: string[] = [];
  for (const iid of iids) {
    const inst = state.cards[iid];
    if (!inst || inst.zone !== "battlefield") continue;
    inst.flickering = true;
    moveCard(state, iid, "exile");
    const after = state.cards[iid];
    if (!after) continue; // un jeton exilé disparaît
    delete after.flickering;
    if (after.zone !== "exile") continue;
    moveCard(state, iid, "battlefield");
    if (under !== undefined) after.controller = under;
    applyEtbRules(db, state, iid, 0);
    back.push(iid);
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i]?.name ?? "un jeton").join(", ")} : exilé(s) puis renvoyé(s) sur le champ de bataille.`);
  return back;
}

/** Exile des permanents jusqu'au début de la prochaine étape de fin. */
export function exileUntilEnd(state: GameState, player: number, iids: string[], data: Record<string, unknown> = {}) {
  const back: string[] = [];
  for (const iid of iids) {
    const inst = state.cards[iid];
    if (!inst || inst.zone !== "battlefield") continue;
    inst.flickering = true;
    moveCard(state, iid, "exile");
    const after = state.cards[iid];
    if (!after) continue;
    delete after.flickering;
    if (after.zone === "exile") back.push(iid);
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i]?.name ?? "un jeton").join(", ")} : exilé(s) jusqu'à la prochaine étape de fin.`);
  if (back.length) delay(state, "returnFromExile", player, { ...data, iids: back });
}

defineChoice("returnFromExile", (db, state, player, _a, data) => {
  const iids = ((data.iids as string[]) ?? []).filter((i) => state.cards[i]?.zone === "exile");
  for (const iid of iids) {
    moveCard(state, iid, "battlefield");
    if (data.under === "you") state.cards[iid].controller = player;
    applyEtbRules(db, state, iid, 0);
  }
  if (iids.length) log(state, `${iids.map((i) => state.cards[i].name).join(", ")} revien(nen)t sur le champ de bataille.`);
  // Phelia : si la carte revient sous ton contrôle, un marqueur +1/+1 sur Phelia.
  const phelia = alive(state, data.phelia as string | undefined);
  if (phelia && iids.some((i) => state.cards[i].controller === phelia.controller)) addCounters(state, phelia.iid, "+1/+1", 1);
});

/** Bouclier « présage » : {2}, exiler cette carte de sa main face cachée pendant son tour. */
export const foretell: ActivatedAbility = {
  label: "Présager ({2} : exiler face cachée, à lancer plus tard pour son coût de présage)",
  zone: "hand",
  cost: { mana: "{2}" },
  immediate: true,
  restriction: (_db, state, inst) => (isActive(state, inst.owner) ? null : "On présage seulement pendant son tour."),
  resolve: ({ state, source }) => {
    if (!source || source.zone !== "hand") return;
    foretellCard(state, source.iid);
  },
};

export function foretellCard(state: GameState, iid: string) {
  moveCard(state, iid, "exile");
  const c = state.cards[iid];
  c.foretoldTurn = state.turn;
  log(state, `${playerName(state, c.owner)} présage une carte (exilée face cachée).`);
}

/** Mène l'événement d'arrivée de la carte au bon contrôleur (la carte arrive d'abord chez son propriétaire). */
export function fixEtbController(state: GameState, iid: string, player: number) {
  for (const e of state.events) if (e.kind === "etb" && e.iid === iid) e.player = player;
}

/**
 * Met une carte de n'importe quel cimetière sur le champ de bataille sous le contrôle de `player`.
 * Renvoie la carte, ou null si elle n'est plus au cimetière.
 */
export function reanimate(db: CardDb, state: GameState, iid: string | null | undefined, player: number, opts: { tapped?: boolean } = {}): CardInstance | null {
  if (!iid || state.cards[iid]?.zone !== "graveyard") return null;
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return null;
  inst.controller = player;
  fixEtbController(state, iid, player);
  applyEtbRules(db, state, iid, 0, opts.tapped);
  if (opts.tapped) inst.tapped = true;
  log(state, `${inst.name} arrive sur le champ de bataille sous le contrôle de ${playerName(state, player)}.`);
  return inst;
}

/** Prend le contrôle d'un permanent tant qu'une source reste en jeu (voir CardInstance.controlSource). */
export function takeControl(state: GameState, inst: CardInstance, player: number, sourceIid: string, opts: { aura?: boolean; whileControlled?: boolean } = {}) {
  if (inst.controller !== player) {
    inst.controller = player;
    inst.sick = true;
    log(state, `${playerName(state, player)} prend le contrôle de ${inst.name}.`);
  }
  inst.controlSource = { iid: sourceIid, player, ...opts };
}
