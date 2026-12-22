// Vue d'un spectateur : l'hôte retire de l'état tout ce qu'un joueur n'a pas le droit de voir chez les autres
// (mains, bibliothèques, créatures face cachée, cartes exilées face cachée). Les cartes cachées deviennent des
// cartes « face cachée » sans nom : le plateau les affiche comme des dos de carte.
import type { CardInstance, GameState } from "../../engine/types.ts";

function stub(inst: CardInstance): CardInstance {
  return {
    iid: inst.iid,
    name: "",
    owner: inst.owner,
    controller: inst.controller,
    zone: inst.zone,
    tapped: false,
    sick: false,
    damage: 0,
    deathtouched: false,
    counters: {},
    boost: [0, 0],
    isCommander: false,
    isToken: false,
    grants: [],
    activations: {},
    faceDown: {},
  };
}

export function redactForSpectator(state: GameState): GameState {
  const cards = { ...state.cards };
  const hide = (iid: string) => {
    if (cards[iid]) cards[iid] = stub(cards[iid]);
  };
  for (const p of state.players) {
    p.hand.forEach(hide);
    p.library.forEach(hide);
  }
  // Créatures face cachée (le contrôleur seul connaît la carte) et cartes exilées face cachée par un repaire.
  for (const iid of Object.keys(cards)) {
    const c = cards[iid];
    if (c.faceDown && c.zone === "battlefield") {
      const { token: _t, copied: _c, ...rest } = c;
      cards[iid] = { ...rest, name: "" };
    }
    if (c.name === "Spinerock Knoll") c.linked?.forEach(hide);
  }
  return { ...state, cards, seed: 0, rng: 0 };
}
