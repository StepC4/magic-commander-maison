import { useMemo, useState } from "react";
import { allCards } from "./db.ts";
import { COLORS, COLOR_NAMES, mainType, nameKey, TYPE_LABELS, type Card, type CardType, type Color } from "../shared/cards.ts";
import { canBeCommander } from "../shared/deckValidation.ts";

interface Props {
  /** Identité couleur du commandant, ou null s'il n'y en a pas encore. */
  identity: Color[] | null;
  inDeck: Set<string>;
  onAdd(card: Card): void;
  onSetCommander(card: Card): void;
  onHover(card: Card): void;
}

const TYPES: (CardType | "")[] = ["", "Creature", "Planeswalker", "Instant", "Sorcery", "Artifact", "Enchantment", "Land"];

export function CardSearch({ identity, inDeck, onAdd, onSetCommander, onHover }: Props) {
  const [text, setText] = useState("");
  const [colors, setColors] = useState<Set<Color | "C">>(new Set());
  const [type, setType] = useState<CardType | "">("");
  const [maxCmc, setMaxCmc] = useState<number | "">("");
  const [onlyIdentity, setOnlyIdentity] = useState(true);
  const [onlyCommanders, setOnlyCommanders] = useState(false);
  const [hideInDeck, setHideInDeck] = useState(false);

  const toggleColor = (c: Color | "C") =>
    setColors((s) => {
      const n = new Set(s);
      if (n.has(c)) n.delete(c);
      else n.add(c);
      return n;
    });

  const results = useMemo(() => {
    const q = nameKey(text);
    return allCards.filter((card) => {
      if (q && !nameKey(card.name).includes(q) && !nameKey(card.oracleText).includes(q) && !nameKey(card.typeLine).includes(q)) return false;
      if (colors.size) {
        const cc = card.colors.length ? card.colors : (["C"] as const);
        if (!cc.some((c) => colors.has(c))) return false;
      }
      if (type && mainType(card) !== type) return false;
      if (maxCmc !== "" && card.cmc > maxCmc) return false;
      if (onlyCommanders && !canBeCommander(card)) return false;
      if (onlyIdentity && identity && !onlyCommanders && card.colorIdentity.some((c) => !identity.includes(c))) return false;
      if (hideInDeck && inDeck.has(card.name)) return false;
      return true;
    });
  }, [text, colors, type, maxCmc, onlyIdentity, onlyCommanders, hideInDeck, identity, inDeck]);

  return (
    <div className="search">
      <div className="filters">
        <input className="search-input" placeholder="Nom, type ou texte de la carte…" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row">
          {[...COLORS, "C" as const].map((c) => (
            <button key={c} className={`color-toggle pip pip-${c} ${colors.has(c) ? "on" : ""}`} title={c === "C" ? "Incolore" : COLOR_NAMES[c]} onClick={() => toggleColor(c)}>
              {c === "C" ? "◇" : ""}
            </button>
          ))}
          <select value={type} onChange={(e) => setType(e.target.value as CardType | "")}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t ? TYPE_LABELS[t] : "Tous les types"}
              </option>
            ))}
          </select>
          <select value={maxCmc} onChange={(e) => setMaxCmc(e.target.value === "" ? "" : Number(e.target.value))}>
            <option value="">Coût : tous</option>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                Coût ≤ {n}
              </option>
            ))}
          </select>
        </div>
        <div className="row checks">
          <label>
            <input type="checkbox" checked={onlyIdentity} onChange={(e) => setOnlyIdentity(e.target.checked)} /> Couleurs du commandant
          </label>
          <label>
            <input type="checkbox" checked={onlyCommanders} onChange={(e) => setOnlyCommanders(e.target.checked)} /> Commandants possibles
          </label>
          <label>
            <input type="checkbox" checked={hideInDeck} onChange={(e) => setHideInDeck(e.target.checked)} /> Masquer celles du deck
          </label>
        </div>
        <div className="result-count">
          {results.length} carte{results.length > 1 ? "s" : ""} · catalogue : {allCards.length} cartes gérées
        </div>
      </div>
      <div className="grid">
        {results.map((card) => (
          <div key={card.id} className={`grid-card ${inDeck.has(card.name) ? "in-deck" : ""}`} onMouseEnter={() => onHover(card)}>
            <img src={card.imageSmall ?? card.image} alt={card.name} loading="lazy" onClick={() => onAdd(card)} title="Cliquer pour ajouter au deck" />
            {canBeCommander(card) && (
              <button className="star" title="Choisir comme commandant" onClick={() => onSetCommander(card)}>
                ★
              </button>
            )}
            {inDeck.has(card.name) && <span className="badge">dans le deck</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
