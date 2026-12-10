import { setAiClock } from "../../src/engine/ai.ts";

// Budget de réflexion de l'IA mesuré en temps processeur pendant les tests :
// les fichiers de test tournent en parallèle et se volent le processeur, ce qui
// faisait échouer au hasard les tests à petit budget (20-30 ms).
setAiClock(() => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
});
