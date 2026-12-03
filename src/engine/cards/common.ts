// Choix génériques utilisés par plusieurs cartes.
import { defineChoice } from "../cardScripts.ts";
import { log, payLife, playerName } from "../ops.ts";

// Shockland : payer 2 PV ou arriver engagé.
defineChoice("shock", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  if (answer.yes) {
    payLife(state, player, 2);
    log(state, `${playerName(state, player)} paie 2 PV : ${inst.name} arrive dégagé.`);
  } else {
    inst.tapped = true;
    log(state, `${inst.name} arrive engagé.`);
  }
});
