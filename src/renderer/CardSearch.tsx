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

const keywordList = [...new Set(allCards.flatMap((c) => c.keywords))].sort((a, b) => a.localeCompare(b));

export function CardSearch({ identity, inDeck, onAdd, onSetCommander, onHover }: Props) {
  const [text, setText] = useState("");
  const [colors, setColors] = useState<Set<Color | "C">>(new Set());
  const [type, setType] = useState<CardType | "">("");
  const [minCmc, setMinCmc] = useState<number | "">("");
  const [maxCmc, setMaxCmc] = useState<number | "">("");
  const [colorMode, setColorMode] = useState<"any" | "all" | "exact">("any");
  const [keyword, setKeyword] = useState("");
  const [legendary, setLegendary] = useState(false);
  const [sort, setSort] = useState<"name" | "cmc" | "type">("name");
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

  const reset = () => {
    setText("");
    setColors(new Set());
    setColorMode("any");
    setType("");
    setMinCmc("");
    setMaxCmc("");
    setKeyword("");
    setLegendary(false);
    setHideInDeck(false);
    setOnlyCommanders(false);
  };

  const results = useMemo(() => {
    const q = nameKey(text);
    const list = allCards.filter((card) => {
      if (q && !nameKey(card.name).includes(q) && !nameKey(card.oracleText).includes(q) && !nameKey(card.typeLine).includes(q)) return false;
      if (colors.size) {
        const cc = card.colors.length ? card.colors : (["C"] as const);
        if (colorMode === "any" && !cc.some((c) => colors.has(c))) return false;
        if (colorMode === "all" && ![...colors].every((c) => cc.includes(c as never))) return false;
        if (colorMode === "exact" && (cc.length !== colors.size || !cc.every((c) => colors.has(c)))) return false;
      }
      if (keyword && !card.keywords.includes(keyword)) return false;
      if (legendary && !card.typeLine.split(" // ")[0].includes("Legendary")) return false;
      if (minCmc !== "" && card.cmc < minCmc) return false;
      if (type && mainType(card) !== type) return false;
      if (maxCmc !== "" && card.cmc > maxCmc) return false;
      if (onlyCommanders && !canBeCommander(card)) return false;
      if (onlyIdentity && identity && !onlyCommanders && card.colorIdentity.some((c) => !identity.includes(c))) return false;
      if (hideInDeck && inDeck.has(card.name)) return false;
      return true;
    });
    if (sort === "cmc") list.sort((a, b) => a.cmc - b.cmc || a.name.localeCompare(b.name));
    else if (sort === "type") list.sort((a, b) => TYPES.indexOf(mainType(a)) - TYPES.indexOf(mainType(b)) || a.cmc - b.cmc || a.name.localeCompare(b.name));
    return list;
  }, [text, colors, colorMode, keyword, legendary, minCmc, sort, type, maxCmc, onlyIdentity, onlyCommanders, hideInDeck, identity, inDeck]);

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
          <select value={minCmc} onChange={(e) => setMinCmc(e.target.value === "" ? "" : Number(e.target.value))} title="Coût de mana minimum">
            <option value="">Coût min : -</option>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                Coût ≥ {n}
              </option>
            ))}
          </select>
          <select value={maxCmc} onChange={(e) => setMaxCmc(e.target.value === "" ? "" : Number(e.target.value))} title="Coût de mana maximum">
            <option value="">Coût max : -</option>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                Coût ≤ {n}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <select value={colorMode} onChange={(e) => setColorMode(e.target.value as "any" | "all" | "exact")} title="Comment combiner les couleurs choisies">
            <option value="any">Couleurs : l'une d'elles</option>
            <option value="all">Couleurs : toutes</option>
            <option value="exact">Couleurs : exactement</option>
          </select>
          <select value={keyword} onChange={(e) => setKeyword(e.target.value)}>
            <option value="">Tous les mots-clés</option>
            {keywordList.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as "name" | "cmc" | "type")}>
            <option value="name">Tri : nom</option>
            <option value="cmc">Tri : coût</option>
            <option value="type">Tri : type</option>
          </select>
          <button onClick={reset}>Réinitialiser</button>
        </div>
        <div className="row checks">
          <label>
            <input type="checkbox" checked={onlyIdentity} onChange={(e) => setOnlyIdentity(e.target.checked)} /> Couleurs du commandant
          </label>
          <label>
            <input type="checkbox" checked={onlyCommanders} onChange={(e) => setOnlyCommanders(e.target.checked)} /> Commandants possibles
          </label>
          <label>
            <input type="checkbox" checked={legendary} onChange={(e) => setLegendary(e.target.checked)} /> Légendaires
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
