// Options générales : look (nouveau / classique) et animations.
import { useState } from "react";
import { BACKS, MATS, playTurnChime, setCardBack, setMat, setTurnSound, useComfort, type BackId, type MatId } from "./comfort.ts";
import { AI_PACE_LABELS, setAiPace, setAnimations, setLook, useLook, type AiPace } from "./look.ts";

export function OptionsDialog({ onClose }: { onClose(): void }) {
  const { look, animations, aiPace } = useLook();
  const { sound, mat, back } = useComfort();
  const [tab, setTab] = useState<"look" | "jeu" | "confort">("look");
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal options-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Options</h2>
        <div className="options-tabs" role="tablist">
          {([["look", "Apparence"], ["jeu", "Jeu"], ["confort", "Confort"]] as const).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "primary" : ""} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
        {tab === "look" && (<>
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
        </>)}
        {tab === "jeu" && (<>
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
        </>)}
        {tab === "confort" && (<>
        <fieldset className="options-choice">
          <legend>Confort</legend>
          <label className="check">
            <input type="checkbox" checked={sound} onChange={(e) => setTurnSound(e.target.checked)} />
            Son quand c'est à toi de jouer
            <button type="button" onClick={(e) => (e.preventDefault(), playTurnChime(true))}>
              Écouter
            </button>
          </label>
          <label className="options-pace">
            Tapis de la table :
            <select value={mat} onChange={(e) => setMat(e.target.value as MatId)}>
              {(Object.keys(MATS) as MatId[]).map((k) => (
                <option key={k} value={k}>
                  {MATS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="options-pace">
            Dos des cartes (mains cachées) :
            <select value={back} onChange={(e) => setCardBack(e.target.value as BackId)}>
              {(Object.keys(BACKS) as BackId[]).map((k) => (
                <option key={k} value={k}>
                  {BACKS[k]}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        </>)}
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
