// Aide des raccourcis clavier de la table : touche ? pour l'ouvrir, Échap ou clic pour la fermer.
import { useEffect, useState } from "react";

const KEYS: [string, string][] = [
  ["Espace", "Valider le bouton doré (passer, confirmer…)"],
  ["Échap", "Annuler / fermer la fenêtre ou le menu ouvert"],
  ["M", "Engager tous mes permanents à mana"],
  ["Ctrl + Z", "Revenir en arrière"],
  ["?", "Afficher / masquer cette aide"],
];

export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
      if (e.key === "?") setOpen((o) => !o);
      else if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <button className="shortcut-help-btn" title="Raccourcis clavier (?)" onClick={() => setOpen(true)}>
        ?
      </button>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Raccourcis clavier</h2>
            <table className="shortcut-table">
              <tbody>
                {KEYS.map(([k, d]) => (
                  <tr key={k}>
                    <td>
                      <kbd>{k}</kbd>
                    </td>
                    <td>{d}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="primary" onClick={() => setOpen(false)}>
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
