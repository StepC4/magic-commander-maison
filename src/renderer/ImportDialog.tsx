import { useMemo, useState } from "react";
import { db } from "./db.ts";
import { parseDeckList } from "../shared/deckParser.ts";
import { deckFromParsed } from "../shared/deckImport.ts";
import { archidektId, archidektToText } from "../shared/archidekt.ts";
import { lookupCard } from "../shared/cards.ts";
import { FORMAT_LABELS, type Deck, type Format } from "../shared/deckValidation.ts";

interface Props {
  onClose(): void;
  onImport(deck: Deck): void;
}

export function ImportDialog({ onClose, onImport }: Props) {
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [format, setFormat] = useState<Format>("duel");

  const parsed = useMemo(() => parseDeckList(text), [text]);
  const unknown = useMemo(
    () => [...parsed.main, ...parsed.commanders].map((e) => e.name).filter((n) => !lookupCard(db, n)),
    [parsed],
  );
  const total = [...parsed.main, ...parsed.commanders].reduce((n, e) => n + e.count, 0);

  const loadFile = async (file: File) => {
    setText(await file.text());
    if (!name) setName(file.name.replace(/\.\w+$/, "").replace(/_/g, " "));
  };

  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const [loading, setLoading] = useState(false);

  const loadLink = async () => {
    const id = archidektId(link);
    const api = (window as unknown as { api?: { fetchArchidekt(id: string): Promise<unknown> } }).api;
    if (!id) return setLinkError("Lien Archidekt non reconnu (https://archidekt.com/decks/…).");
    if (!api) return setLinkError("L'import par lien marche seulement dans l'application installée.");
    setLoading(true);
    setLinkError("");
    try {
      const d = archidektToText(await api.fetchArchidekt(id));
      setText(d.text);
      if (!name && d.name) setName(d.name);
    } catch (e) {
      setLinkError(`Import impossible : ${e instanceof Error ? e.message : e}`);
    } finally {
      setLoading(false);
    }
  };

  const submit = () => {
    const fallback = parsed.commanders[0]?.name ?? "Deck importé";
    onImport(deckFromParsed(db, parsed, name.trim() || fallback, format));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Importer une liste</h2>
        <p className="hint">
          Colle une liste (Moxfield, Archidekt, mtgtop8…) ou choisis un fichier .txt / .mwDeck. Le commandant doit être après une ligne
          « Commander » ou « Sideboard ».
        </p>
        <div className="row">
          <input placeholder="Nom du deck (facultatif)" value={name} onChange={(e) => setName(e.target.value)} />
          <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
            {Object.entries(FORMAT_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <label className="file-button">
            Choisir un fichier…
            <input type="file" accept=".txt,.dec,.mwDeck,.dck" hidden onChange={(e) => e.target.files?.[0] && loadFile(e.target.files[0])} />
          </label>
        </div>
        <div className="row">
          <input
            placeholder="Ou colle un lien Archidekt (https://archidekt.com/decks/…)"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && link.trim() && loadLink()}
          />
          <button disabled={!link.trim() || loading} onClick={loadLink}>
            {loading ? "Chargement…" : "Charger le lien"}
          </button>
        </div>
        {linkError && <div className="bad">{linkError}</div>}
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={"1 Sol Ring\n1 Arcane Signet\n…\n\nCommander\n1 The First Sliver"} />
        <div className="import-summary">
          {total} cartes lues
          {parsed.commanders.length > 0 && ` · commandant : ${parsed.commanders.map((c) => c.name).join(", ")}`}
          {unknown.length > 0 && <div className="bad">Cartes pas encore gérées ({unknown.length}) : {unknown.join(", ")}</div>}
          {parsed.errors.length > 0 && <div className="warn">Lignes ignorées : {parsed.errors.join(" | ")}</div>}
        </div>
        <div className="row actions">
          <button className="primary" disabled={total === 0} onClick={submit}>
            Importer
          </button>
          <button onClick={onClose}>Annuler</button>
        </div>
      </div>
    </div>
  );
}
