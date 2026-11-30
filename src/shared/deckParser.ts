// Lecture des listes de decks au format texte.
// Formats acceptés :
//   "1 Sol Ring"                        (Moxfield, Archidekt, MTGO…)
//   "1 [CMD] Animar, Soul of Elements"  (.mwDeck de mtgtop8)
//   "SB: 1 [CMD] Animar"                (réserve .mwDeck = commandant)
//   une ligne "Sideboard" ou "Commander" : les cartes qui suivent sont le commandant
//   "// commentaire" ignoré

export interface DeckEntry {
  count: number;
  name: string;
}

export interface ParsedDeck {
  name?: string;
  commanders: DeckEntry[];
  main: DeckEntry[];
  /** Lignes qu'on n'a pas su lire. */
  errors: string[];
}

const LINE_RE = /^(\d+)\s*x?\s+(?:\[[A-Za-z0-9]*\]\s*)?(.+?)\s*$/;

export function parseDeckList(text: string): ParsedDeck {
  const deck: ParsedDeck = { commanders: [], main: [], errors: [] };
  let section: "main" | "commander" = "main";

  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;

    if (line.startsWith("//")) {
      const m = /^\/\/\s*NAME\s*:\s*(.+)$/i.exec(line);
      if (m) deck.name = m[1].trim();
      continue;
    }
    if (/^(sideboard|commander|commandant)\s*:?$/i.test(line)) {
      section = "commander";
      continue;
    }
    if (/^(deck|main|mainboard)\s*:?$/i.test(line)) {
      section = "main";
      continue;
    }

    let target = section;
    if (/^SB:\s*/i.test(line)) {
      line = line.replace(/^SB:\s*/i, "");
      target = "commander";
    }

    const m = LINE_RE.exec(line);
    if (!m) {
      deck.errors.push(raw);
      continue;
    }
    const entry = { count: parseInt(m[1], 10), name: normalizeName(m[2]) };
    (target === "commander" ? deck.commanders : deck.main).push(entry);
  }
  return deck;
}

/** Nettoie un nom : apostrophes typographiques, suffixes "(SET) 123" de Moxfield. */
export function normalizeName(name: string): string {
  return name
    .replace(/[‘’]/g, "'")
    .replace(/\s+\([A-Z0-9]{2,6}\)\s*[\w-]*\s*$/, "")
    .replace(/\s+\*F\*$/, "")
    .trim();
}

export function deckToText(commanders: DeckEntry[], main: DeckEntry[]): string {
  const lines = main.map((e) => `${e.count} ${e.name}`);
  lines.push("", "Commander");
  for (const c of commanders) lines.push(`${c.count} ${c.name}`);
  return lines.join("\n") + "\n";
}
