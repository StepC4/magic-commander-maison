// Import d'un deck depuis un lien Archidekt (API publique https://archidekt.com/api/decks/<id>/).

/** Extrait l'identifiant d'un lien « https://archidekt.com/decks/29155604/nom » (ou d'un simple numéro). */
export function archidektId(text: string): string | null {
  const t = text.trim();
  const m = /^(?:https?:\/\/)?(?:www\.)?archidekt\.com\/(?:decks|api\/decks)\/(\d+)/i.exec(t);
  if (m) return m[1];
  return null;
}

interface ArchidektCard {
  quantity?: number;
  categories?: string[];
  card?: { oracleCard?: { name?: string } };
}
interface ArchidektDeck {
  name?: string;
  categories?: { name: string; includedInDeck?: boolean }[];
  cards?: ArchidektCard[];
}

/**
 * Convertit la réponse de l'API en liste texte de l'app : une ligne par carte, les commandants
 * (catégorie « Commander », y compris partenaire / Arrière-plan) sous « Commander ».
 * Les cartes dont toutes les catégories sont hors deck (Maybeboard, Sideboard…) sont ignorées.
 */
export function archidektToText(json: unknown): { name: string; text: string } {
  const d = json as ArchidektDeck;
  if (!d || !Array.isArray(d.cards)) throw new Error("Réponse Archidekt inattendue");
  const excluded = new Set(
    (d.categories ?? []).filter((c) => c.includedInDeck === false).map((c) => c.name.toLowerCase()),
  );
  const isOut = (c: string) => excluded.has(c.toLowerCase()) || /^(maybeboard|sideboard)$/i.test(c);
  const main: string[] = [];
  const cmd: string[] = [];
  for (const e of d.cards) {
    const name = e.card?.oracleCard?.name;
    if (!name) continue;
    const cats = e.categories ?? [];
    // Une carte n'est écartée que si TOUTES ses catégories sont hors deck (une carte peut être à la fois dans « Ramp » et « Maybeboard »).
    if (cats.length > 0 && cats.every(isOut)) continue;
    const line = `${e.quantity ?? 1} ${name}`;
    (cats.some((c) => /^commander/i.test(c)) ? cmd : main).push(line);
  }
  const text = [...main, ...(cmd.length ? ["", "Commander", ...cmd] : [])].join("\n");
  return { name: d.name?.trim() || "", text };
}
