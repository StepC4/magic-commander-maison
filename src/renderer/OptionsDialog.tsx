// Options générales : look (nouveau / classique) et animations.
import { AI_PACE_LABELS, setAiPace, setAnimations, setLook, useLook, type AiPace } from "./look.ts";

export function OptionsDialog({ onClose }: { onClose(): void }) {
  const { look, animations, aiPace } = useLook();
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
        <label className={`options-pace ${look === "classique" ? "disabled" : ""}`}>
          Rythme de l'ordinateur :
          <select value={aiPace} disabled={look === "classique"} onChange={(e) => setAiPace(e.target.value as AiPace)}>
            {(Object.keys(AI_PACE_LABELS) as AiPace[]).map((k) => (
              <option key={k} value={k}>
                {AI_PACE_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <p className="hint">
          Pause avant chaque coup de l'ordinateur, pour suivre ce qu'il fait. Quand il passe simplement (piles de déclenchements), il ne s'arrête jamais.
        </p>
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
