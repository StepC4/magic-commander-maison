// Carte de choix de deck (commandant en grand dans le nouveau look) : écran de partie locale, salons réseau, salle de fin de partie.
import type { ReactNode } from "react";
import { db } from "../db.ts";
import { validateDeck, type Deck } from "../../shared/deckValidation.ts";
import { lookupCard } from "../../shared/cards.ts";

export function randomDeckId(decks: Deck[]): string {
  return decks[Math.floor(Math.random() * decks.length)]?.id ?? "";
}

export function SetupCommander({ deck }: { deck?: Deck }) {
  const card = deck?.commanders[0] ? lookupCard(db, deck.commanders[0]) : undefined;
  return card?.image ? <img className="setup-cmd" src={card.image} alt={card.name} draggable={false} /> : <div className="setup-cmd empty" />;
}

/** Options d'une liste de decks : « Mes decks » d'abord, puis les préconstruits (sans groupes s'il n'y en a qu'un). */
export function DeckOptions({ decks }: { decks: Deck[] }) {
  const pre = decks.filter((d) => d.id.startsWith("starter-"));
  const mine = decks.filter((d) => !d.id.startsWith("starter-"));
  const opt = (d: Deck) => (
    <option key={d.id} value={d.id}>
      {d.name}
    </option>
  );
  if (!pre.length || !mine.length) return <>{decks.map(opt)}</>;
  return (
    <>
      <optgroup label="Mes decks">{mine.map(opt)}</optgroup>
      <optgroup label="Préconstruits">{pre.map(opt)}</optgroup>
    </>
  );
}

/** Une carte « joueur » : commandant du deck choisi, champs en plus (nom…) puis liste des decks + 🎲. */
export function DeckChoice({ decks, deckId, onChange, disabled, children, after }: {
  decks: Deck[];
  deckId: string;
  onChange(id: string): void;
  disabled?: boolean;
  /** Champs placés avant le choix du deck (nom du joueur…). */
  children?: ReactNode;
  /** Éléments placés après (bouton d'ajout…). */
  after?: ReactNode;
}) {
  const deck = decks.find((d) => d.id === deckId);
  const problems = deck ? validateDeck(db, deck).filter((p) => p.level === "error") : [];
  return (
    <div className="setup-player">
      <SetupCommander deck={deck} />
      {children}
      <div className="row">
        <select value={deckId} onChange={(e) => onChange(e.target.value)} disabled={disabled} title="Deck">
          <DeckOptions decks={decks} />
        </select>
        <button type="button" title="Deck au hasard" disabled={disabled} onClick={() => onChange(randomDeckId(decks) || deckId)}>
          🎲
        </button>
      </div>
      {problems.length > 0 && <div className="warn">Attention : ce deck a {problems.length} problème(s) de construction.</div>}
      {after}
    </div>
  );
}

/** Petite carte du commandant, dans les listes de joueurs. */
export function PlayerCommander({ name }: { name?: string }) {
  const card = name ? lookupCard(db, name) : undefined;
  return card?.image ? <img className="player-cmd" src={card.image} alt={card.name} title={card.name} draggable={false} /> : null;
}
