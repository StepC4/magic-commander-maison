// Options générales : look (nouveau / classique) et animations.
import { setAnimations, setLook, useLook } from "./look.ts";

export function OptionsDialog({ onClose }: { onClose(): void }) {
  const { look, animations } = useLook();
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal options-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Options</h2>
        <fieldset className="options-choice">
          <legend>Apparence</legend>
          <label className={look === "nouveau" ? "on" : ""}>
            <input type="radio" name="look" checked={look === "nouveau"} onChange={() => setLook("nouveau")} />
            <b>Nouveau look</b>
            <span>Fond sombre et doré, écran d'accueil, table en zones.</span>
          </label>
          <label className={look === "classique" ? "on" : ""}>
            <input type="radio" name="look" checked={look === "classique"} onChange={() => setLook("classique")} />
            <b>Look classique</b>
            <span>L'ancien affichage, exactement comme avant.</span>
          </label>
        </fieldset>
        <label className={`check options-anim ${look === "classique" ? "disabled" : ""}`}>
          <input type="checkbox" checked={animations} disabled={look === "classique"} onChange={(e) => setAnimations(e.target.checked)} />
          Animations (cartes jouées, blessures, cartes qui meurent…). Elles sont courtes et ne ralentissent pas les piles de déclenchements.
        </label>
        <p className="hint">Le choix est gardé sur cet ordinateur. Il ne change rien pour les autres joueurs d'une partie en réseau.</p>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="primary" onClick={onClose}>
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
}
