// Copie profonde de l'état de la partie.
//
// L'état ne contient que des données simples (objets, tableaux, textes, nombres) : cette copie est plusieurs fois
// plus rapide que structuredClone, et c'était le premier coût de chaque coup simulé par l'IA.
// Un objet partagé à deux endroits est copié deux fois, comme quand l'état passe par le réseau.

export function clonePlain<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    const out = value.slice();
    for (let i = 0; i < out.length; i++) {
      const x = out[i];
      if (typeof x === "object" && x !== null) out[i] = clonePlain(x);
    }
    return out as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);
  const out = { ...value } as Record<string, unknown>;
  for (const k in out) {
    const x = out[k];
    if (typeof x === "object" && x !== null) out[k] = clonePlain(x);
  }
  return out as T;
}
