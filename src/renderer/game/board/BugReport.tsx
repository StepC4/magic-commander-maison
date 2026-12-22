import { useState } from "react";
import type { GameState } from "../../../engine/types.ts";
import { APP_VERSION } from "../../net/protocol.ts";
import { buildBugReport, bugReportFileName, downloadReport } from "../bugReport.ts";

/** Bouton « Signaler un bug » : enregistre la table et le journal dans un fichier (rien n'est envoyé). */
export function BugReportButton({ state, history, net }: { state: GameState; history: GameState[]; net?: "host" | "guest" }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const save = () => {
    const name = bugReportFileName();
    downloadReport(buildBugReport(state, { version: APP_VERSION, note, net, previous: history.slice(0, -1) }), name);
    setSaved(name);
  };
  const close = () => (setOpen(false), setSaved(null), setNote(""));
  return (
    <>
      <button onClick={() => setOpen(true)} title="Enregistre la table et le journal dans un fichier à m'envoyer">🐞 Signaler un bug</button>
      {open && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>🐞 Signaler un bug</h3>
            <p className="muted">Le fichier contient l'état complet de la table (mains et bibliothèques comprises) et le journal. Il est enregistré sur ton ordinateur : rien n'est envoyé tout seul.</p>
            <textarea rows={4} style={{ width: "100%" }} placeholder="Qu'est-ce qui s'est passé ? (facultatif)" value={note} onChange={(e) => setNote(e.target.value)} disabled={!!saved} />
            {saved && <p>✅ Fichier enregistré : <b>{saved}</b> (dossier Téléchargements). Joins-le dans le projet.</p>}
            <div className="row">
              {!saved && <button className="primary" onClick={save}>Enregistrer le fichier</button>}
              <button onClick={close}>{saved ? "Fermer" : "Annuler"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
