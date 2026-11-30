import { useMemo, useState } from "react";
import { db } from "./db.ts";
import { lookupCard, mainType, TYPE_LABELS, type Card, type CardType } from "../shared/cards.ts";
import { commanderIdentity, deckSize, FORMAT_LABELS, validateDeck, canBeCommander, type Deck, type Format } from "../shared/deckValidation.ts";
import { deckToText } from "../shared/deckParser.ts";
import { CardSearch } from "./CardSearch.tsx";
import { ColorPips, Mana } from "./Mana.tsx";

interface Props {
  deck: Deck;
  onChange(deck: Deck): void;
  onDelete(): void;
  onDuplicate(): void;
}

const TYPE_ORDER: CardType[] = ["Creature", "Planeswalker", "Instant", "Sorcery", "Artifact", "Enchantment", "Battle", "Land"];

export function DeckEditor({ deck, onChange, onDelete, onDuplicate }: Props) {
  const [preview, setPreview] = useState<Card | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const problems = useMemo(() => validateDeck(db, deck), [deck]);
  const errors = problems.filter((p) => p.level === "error");
  const warnings = problems.filter((p) => p.level === "warning");
  const size = deckSize(deck);
  const identity = [...commanderIdentity(db, deck.commanders)];
  const flagged = new Set(problems.map((p) => p.card).filter(Boolean));

  const groups = useMemo(() => {
    const g = new Map<CardType, { card: Card | undefined; name: string; count: number }[]>();
    for (const e of deck.cards) {
      const card = lookupCard(db, e.name);
      const type = card ? mainType(card) : "Artifact";
      if (!g.has(type)) g.set(type, []);
      g.get(type)!.push({ card, name: e.name, count: e.count });
    }
    for (const list of g.values()) list.sort((a, b) => (a.card?.cmc ?? 0) - (b.card?.cmc ?? 0) || a.name.localeCompare(b.name));
    return g;
  }, [deck.cards]);

  const curve = useMemo(() => {
    const c = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const e of deck.cards) {
      const card = lookupCard(db, e.name);
      if (!card || mainType(card) === "Land") continue;
      c[Math.min(7, Math.floor(card.cmc))] += e.count;
    }
    return c;
  }, [deck.cards]);
  const curveMax = Math.max(1, ...curve);

  const addCard = (card: Card) => {
    const existing = deck.cards.find((e) => e.name === card.name);
    const cards = existing
      ? deck.cards.map((e) => (e.name === card.name ? { ...e, count: e.count + 1 } : e))
      : [...deck.cards, { name: card.name, count: 1 }];
    onChange({ ...deck, cards });
  };

  const changeCount = (name: string, delta: number) => {
    const cards = deck.cards
      .map((e) => (e.name === name ? { ...e, count: e.count + delta } : e))
      .filter((e) => e.count > 0);
    onChange({ ...deck, cards });
  };

  const setCommander = (card: Card) => {
    // L'ancien commandant retourne dans le deck, le nouveau en sort.
    const cards = deck.cards
      .map((e) => (e.name === card.name ? { ...e, count: e.count - 1 } : e))
      .filter((e) => e.count > 0);
    for (const old of deck.commanders) cards.push({ name: old, count: 1 });
    onChange({ ...deck, commanders: [card.name], cards, name: deck.name === "Nouveau deck" ? card.name : deck.name });
  };

  const addPartner = (card: Card) => {
    const cards = deck.cards
      .map((e) => (e.name === card.name ? { ...e, count: e.count - 1 } : e))
      .filter((e) => e.count > 0);
    onChange({ ...deck, commanders: [...deck.commanders.slice(0, 1), card.name], cards });
  };

  const removeCommander = (name: string) =>
    onChange({ ...deck, commanders: deck.commanders.filter((c) => c !== name), cards: [...deck.cards, { name, count: 1 }] });

  const exportText = async () => {
    const text = deckToText(deck.commanders.map((name) => ({ name, count: 1 })), deck.cards);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* presse-papiers indisponible */
    }
  };

  return (
    <div className="editor">
      <div className="editor-header">
        <div className="commanders">
          {deck.commanders.map((name) => {
            const card = lookupCard(db, name);
            return (
              <div key={name} className="commander" onMouseEnter={() => card && setPreview(card)}>
                {card?.image ? <img src={card.image} alt={name} /> : <div className="card-missing">{name}</div>}
                <button className="small" onClick={() => removeCommander(name)} title="Remettre dans le deck">
                  Retirer
                </button>
              </div>
            );
          })}
          {deck.commanders.length === 0 && <div className="commander placeholder">Choisis un commandant dans la recherche (bouton ★)</div>}
        </div>
        <div className="deck-info">
          <input className="deck-title" value={deck.name} onChange={(e) => onChange({ ...deck, name: e.target.value })} />
          <div className="row">
            <select value={deck.format} onChange={(e) => onChange({ ...deck, format: e.target.value as Format })}>
              {Object.entries(FORMAT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <span className={`count ${size === 100 ? "ok" : "bad"}`}>{size} / 100 cartes</span>
            <span className="identity">
              Identité : <ColorPips colors={identity} />
            </span>
          </div>
          <div className="curve" title="Courbe de mana (hors terrains)">
            {curve.map((n, i) => (
              <div key={i} className="bar-wrap">
                <div className="bar" style={{ height: `${(n / curveMax) * 100}%` }}>
                  {n > 0 && <span>{n}</span>}
                </div>
                <div className="bar-label">{i === 7 ? "7+" : i}</div>
              </div>
            ))}
          </div>
          <div className={`status ${errors.length ? "bad" : "ok"}`}>
            {errors.length === 0 ? "✓ Deck valide" : `✗ ${errors.length} problème${errors.length > 1 ? "s" : ""}`}
            {warnings.length > 0 && <span className="warn"> · {warnings.length} carte(s) bannie(s) dans ce format</span>}
          </div>
          {problems.length > 0 && (
            <ul className="problems">
              {problems.map((p, i) => (
                <li key={i} className={p.level}>
                  {p.message}
                </li>
              ))}
            </ul>
          )}
          <div className="row actions">
            <button onClick={exportText}>{copied ? "Copié !" : "Copier la liste"}</button>
            <button onClick={onDuplicate}>Dupliquer</button>
            {confirmDelete ? (
              <>
                <button className="danger" onClick={onDelete}>
                  Confirmer la suppression
                </button>
                <button onClick={() => setConfirmDelete(false)}>Annuler</button>
              </>
            ) : (
              <button className="danger" onClick={() => setConfirmDelete(true)}>
                Supprimer
              </button>
            )}
          </div>
        </div>
        <div className="preview">{preview?.image ? <img src={preview.image} alt={preview.name} /> : <div className="preview-empty">Survole une carte pour l'agrandir</div>}</div>
      </div>

      <div className="editor-body">
        <CardSearch
          identity={deck.commanders.length ? identity : null}
          inDeck={new Set([...deck.cards.map((e) => e.name), ...deck.commanders])}
          onAdd={addCard}
          onSetCommander={(c) => (deck.commanders.length === 1 && canBeCommander(c) && c.keywords.some((k) => /partner|friends forever/i.test(k)) ? addPartner(c) : setCommander(c))}
          onHover={setPreview}
        />
        <div className="deck-contents">
          {TYPE_ORDER.filter((t) => groups.has(t)).map((type) => {
            const list = groups.get(type)!;
            const n = list.reduce((s, e) => s + e.count, 0);
            return (
              <div key={type} className="type-group">
                <h3>
                  {TYPE_LABELS[type]} <span>{n}</span>
                </h3>
                <ul>
                  {list.map(({ card, name, count }) => (
                    <li key={name} className={flagged.has(card?.name ?? name) ? "flagged" : ""} onMouseEnter={() => card && setPreview(card)}>
                      <span className="qty">{count}</span>
                      <span className="card-name">{card?.name ?? name}</span>
                      {card && <Mana cost={card.manaCost} />}
                      <span className="qty-buttons">
                        <button className="small" onClick={() => changeCount(name, -1)} title="Retirer une copie">
                          −
                        </button>
                        <button className="small" onClick={() => changeCount(name, 1)} title="Ajouter une copie">
                          +
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {deck.cards.length === 0 && <div className="empty">Le deck est vide. Clique sur une carte à gauche pour l'ajouter.</div>}
        </div>
      </div>
    </div>
  );
}
