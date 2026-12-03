// Noms des joueurs tenus par l'ordinateur (choisis par Stéphane), dans l'ordre d'attribution.
export const AI_NAMES = ["Stef Shin Han", "YajiroJ-B", "Vegector", "Antortue Génial"];

/** Premier nom d'ordinateur libre (sans tenir compte des majuscules) ; « Ordinateur N » si tous sont pris. */
export function pickAiName(taken: string[]): string {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  const free = AI_NAMES.find((n) => !used.has(n.toLowerCase()));
  if (free) return free;
  let n = 1;
  while (used.has(`ordinateur ${n}`)) n++;
  return `Ordinateur ${n}`;
}

export const isAiName = (name: string) => AI_NAMES.includes(name) || /^Ordinateur \d+$/.test(name);
