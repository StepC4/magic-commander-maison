// Noms des joueurs tenus par l'ordinateur (choisis par Stéphane), dans l'ordre d'attribution.
export const AI_NAMES = ["Stef Shin Han", "YajiroJ-B", "Vegector", "Antortue Génial"];

/** Noms d'ordinateurs pas encore pris (sans tenir compte des majuscules). */
export function freeAiNames(taken: string[]): string[] {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  return AI_NAMES.filter((n) => !used.has(n.toLowerCase()));
}

/** Nom d'ordinateur libre tiré au hasard (sans tenir compte des majuscules) ; « Ordinateur N » si tous sont pris. */
export function pickAiName(taken: string[], random: () => number = Math.random): string {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  const frees = freeAiNames(taken);
  if (frees.length) return frees[Math.floor(random() * frees.length)];
  let n = 1;
  while (used.has(`ordinateur ${n}`)) n++;
  return `Ordinateur ${n}`;
}

export const isAiName = (name: string) => AI_NAMES.includes(name) || /^Ordinateur \d+$/.test(name);
