// Intelligence artificielle locale : joue un siège à la place d'un humain.
//
// Principe : pour chaque décision, l'IA dresse la liste des coups possibles,
// les essaie « en coulisses » sur une copie de la partie (le moteur refuse les coups illégaux),
// laisse la situation se dénouer (résolution de la pile, fin du combat…) avec des choix rapides,
// puis note la position obtenue. Elle joue le coup qui donne la meilleure note.
// Rien ne sort de l'ordinateur : tout est calculé ici.

// Le code est réparti dans src/engine/ai/ ; ce fichier rassemble ses exports pour le reste du programme.
export { type AiOptions, setAiClock } from "./ai/settings.ts";
export { permanentValue, ultimateThreat, cardValue, redStorageTaps, threatOf, opponentWeights, evaluate } from "./ai/evaluate.ts";
export { isGroupHug } from "./ai/groupHug.ts";
export { winProgress, COMBOS } from "./ai/combos.ts";
export { keepHand, fightOutcome, quickChoice } from "./ai/quick.ts";
export { tryActions, rollout } from "./ai/simulate.ts";
export { type ManaBoost, manaBoosts, filterBoosts, handTapBoosts } from "./ai/candidates.ts";
export { aiDecide } from "./ai/priority.ts";
export { damagePlan, redirectChoice, revokerChoice } from "./ai/choices.ts";
