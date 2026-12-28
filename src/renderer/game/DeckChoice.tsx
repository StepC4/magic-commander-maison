// Carte de choix de deck (commandant en grand dans le nouveau look) : écran de partie locale, salons réseau, salle de fin de partie.
import { useState, type ReactNode } from "react";
import { db } from "../db.ts";
import { commanderIdentity, validateDeck, type Deck } from "../../shared/deckValidation.ts";
import { COLORS, COLOR_NAMES, lookupCard, type Color } from "../../shared/cards.ts";
import { useLook } from "../look.ts";

export function randomDeckId(decks: Deck[]): string {
  return decks[Math.floor(Math.random() * decks.length)]?.id ?? "";
}

export function SetupCommander({ deck, onClick }: { deck?: Deck; onClick?(): void }) {
  const card = deck?.commanders[0] ? lookupCard(db, deck.commanders[0]) : undefined;
  const click = onClick ? { onClick, title: "Cliquer pour choisir un autre deck", role: "button", className: "setup-cmd clickable" } : { className: "setup-cmd" };
  return card?.image ? <img {...click} src={card.image} alt={card.name} draggable={false} /> : <div {...click} className={`${click.className} empty`} />;
}

/** Fenêtre « Choisir un deck » : grille de commandants à cliquer, avec recherche (nouveau look). */
export function DeckPicker({ decks, current, onPick, onClose }: { decks: Deck[]; current?: string; onPick(id: string): void; onClose(): void }) {
  const [q, setQ] = useState("");
  const f = q.trim().toLowerCase();
  const [colors, setColors] = useState<Set<Color | "C">>(new Set());
  const [exact, setExact] = useState(false);
  const toggle = (c: Color | "C") => setColors((s) => { const n = new Set(s); if (!n.delete(c)) n.add(c); return n; });
  const matchColors = (d: Deck) => {
    if (!colors.size) return true;
    const id = commanderIdentity(db, d.commanders);
    const have = new Set<Color | "C">(id.size ? id : ["C"]);
    return exact ? have.size === colors.size && [...have].every((c) => colors.has(c)) : [...colors].every((c) => have.has(c));
  };
  const shown = decks.filter((d) => (!f || [d.name, ...d.commanders].some((n) => n.toLowerCase().includes(f))) && matchColors(d));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal deck-picker" onClick={(e) => e.stopPropagation()}>
        <div className="deck-picker-head">
          <h2>Choisir un deck</h2>
          <input autoFocus type="search" placeholder="Rechercher un deck ou un commandant" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} />
          <button onClick={onClose}>Fermer</button>
        </div>
        <div className="deck-picker-colors">
          <span>Couleurs du commandant :</span>
          {[...COLORS, "C" as const].map((c) => (
            <button key={c} className={`color-toggle pip pip-${c} ${colors.has(c) ? "on" : ""}`} title={c === "C" ? "Incolore" : COLOR_NAMES[c]} onClick={() => toggle(c)}>
              {c === "C" ? "◇" : ""}
            </button>
          ))}
          <label title="Coché : exactement ces couleurs. Décoché : au moins ces couleurs.">
            <input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} /> Exactement
          </label>
          {colors.size > 0 && <button onClick={() => setColors(new Set())}>Effacer</button>}
        </div>
        <div className="deck-picker-grid">
          {shown.map((d) => {
            const card = d.commanders[0] ? lookupCard(db, d.commanders[0]) : undefined;
            return (
              <button key={d.id} className={`deck-pick ${d.id === current ? "on" : ""}`} onClick={() => (onPick(d.id), onClose())}>
                {card?.imageSmall ? <img src={card.imageSmall} alt="" draggable={false} /> : <div className="noart" />}
                <span>{d.name}</span>
              </button>
            );
          })}
          {!shown.length && <p className="hint">Aucun deck ne correspond.</p>}
        </div>
      </div>
    </div>
  );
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
  const nouveau = useLook().look === "nouveau";
  const [picking, setPicking] = useState(false);
  const problems = deck ? validateDeck(db, deck).filter((p) => p.level === "error") : [];
  return (
    <div className="setup-player">
      <SetupCommander deck={deck} onClick={nouveau && !disabled ? () => setPicking(true) : undefined} />
      {picking && <DeckPicker decks={decks} current={deckId} onClose={() => setPicking(false)} onPick={onChange} />}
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
