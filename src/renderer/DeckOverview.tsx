// Fiche d'un deck (nouveau look) : commandant mis en avant, chiffres clés, « Jouer ce deck » / « Éditer la liste ».
import { useMemo } from "react";
import { db } from "./db.ts";
import { lookupCard, mainType } from "../shared/cards.ts";
import { commanderIdentity, deckSize, validateDeck, FORMAT_LABELS, type Deck } from "../shared/deckValidation.ts";
import { ColorPips } from "./Mana.tsx";

const ORDER = "WUBRG";
/** Noms usuels des combinaisons de couleurs. */
const COMBO_NAMES: Record<string, string> = {
  W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert",
  WU: "Azorius", UB: "Dimir", BR: "Rakdos", RG: "Gruul", WG: "Selesnya", WB: "Orzhov", UR: "Izzet", BG: "Golgari", WR: "Boros", UG: "Simic",
  WUG: "Bant", WUB: "Esper", UBR: "Grixis", BRG: "Jund", WRG: "Naya", WBG: "Abzan", WUR: "Jeskai", UBG: "Sultai", WBR: "Mardu", URG: "Temur",
  WUBR: "Sans vert", UBRG: "Sans blanc", WBRG: "Sans bleu", WURG: "Sans noir", WUBG: "Sans rouge", WUBRG: "Cinq couleurs",
};

export function colorName(colors: string[]): string {
  if (!colors.length) return "Incolore";
  const key = [...colors].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).join("");
  return COMBO_NAMES[key] ?? key;
}

interface Props {
  deck: Deck;
  onPlay(): void;
  onEdit(): void;
}

export function DeckOverview({ deck, onPlay, onEdit }: Props) {
  const identity = [...commanderIdentity(db, deck.commanders)];
  const stats = useMemo(() => {
    let lands = 0;
    let spells = 0;
    let cmc = 0;
    for (const e of deck.cards) {
      const c = lookupCard(db, e.name);
      if (!c) continue;
      if (mainType(c) === "Land") lands += e.count;
      else {
        spells += e.count;
        cmc += c.cmc * e.count;
      }
    }
    return { lands, avg: spells ? (cmc / spells).toFixed(2).replace(".", ",") : "—", errors: validateDeck(db, deck).filter((p) => p.level === "error").length };
  }, [deck]);
  const commanders = deck.commanders.map((n) => lookupCard(db, n));

  return (
    <div className="deck-overview">
      <div className="deck-hero-cards">
        {commanders.length === 0 && <div className="deck-hero placeholder">Pas encore de commandant</div>}
        {commanders.map((c, i) =>
          c?.image ? (
            <img key={c.name} className={`deck-hero ${i ? "partner" : ""}`} src={c.image} alt={c.name} draggable={false} />
          ) : (
            <div key={i} className="deck-hero placeholder">
              {deck.commanders[i]}
            </div>
          ),
        )}
      </div>
      <div className="deck-overview-info">
        <div className="eyebrow">DECK SÉLECTIONNÉ</div>
        <h1>{deck.name}</h1>
        <p className="deck-sub">
          <ColorPips colors={identity} /> {colorName(identity)} · {FORMAT_LABELS[deck.format]}
          {deck.commanders.length > 0 && ` · ${deck.commanders.join(" & ")}`}
        </p>
        <div className="facts">
          <div className="fact">
            <span>Cartes</span>
            <b className={deckSize(deck) === 100 ? "" : "bad"}>{deckSize(deck)}</b>
          </div>
          <div className="fact">
            <span>Terrains</span>
            <b>{stats.lands}</b>
          </div>
          <div className="fact">
            <span>Coût moyen</span>
            <b>{stats.avg}</b>
          </div>
          <div className="fact">
            <span>Construction</span>
            <b className={stats.errors ? "bad" : "ok"}>{stats.errors ? `${stats.errors} problème${stats.errors > 1 ? "s" : ""}` : "Valide"}</b>
          </div>
        </div>
        <div className="row">
          <button className="primary big" onClick={onPlay} disabled={!deck.commanders.length}>
            Jouer ce deck
          </button>
          <button className="big" onClick={onEdit}>
            Éditer la liste
          </button>
        </div>
      </div>
    </div>
  );
}
