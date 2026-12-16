// « Nouveau look » (refonte graphique, décembre 2026) : réglage réversible.
// Classique = l'ancien rendu, inchangé. Le nouveau look ajoute la classe `look-new` sur <html>
// (styles dans look-new.css, tous préfixés par .look-new) et quelques écrans en plus (accueil, fiche du deck).
// Pour revenir en arrière : Options → « Look classique », ou supprimer look-new.css et ce qui teste `isNewLook`.
import { useEffect, useState } from "react";

export type Look = "nouveau" | "classique";

const LOOK_KEY = "mcm-look";
const ANIM_KEY = "mcm-animations";
const EVENT = "mcm-look-change";

function read(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* stockage indisponible */
  }
  applyLook();
  window.dispatchEvent(new Event(EVENT));
}

export const getLook = (): Look => (read(LOOK_KEY, "nouveau") === "classique" ? "classique" : "nouveau");
export const setLook = (look: Look) => write(LOOK_KEY, look);
/** Animations de la table (nouveau look seulement) : courtes, désactivables. */
export const animationsOn = (): boolean => getLook() === "nouveau" && read(ANIM_KEY, "1") === "1";
export const setAnimations = (on: boolean) => write(ANIM_KEY, on ? "1" : "0");

/** Rythme de l'IA : pause avant chaque vraie action de l'ordinateur (jamais quand il passe simplement,
 *  donc les grosses piles de déclenchements vont toujours aussi vite). Look classique : 0,45 s comme avant. */
export type AiPace = "rapide" | "posee" | "lente";
const PACE_KEY = "mcm-ai-pace";
export const AI_PACE_MS: Record<AiPace, number> = { rapide: 450, posee: 900, lente: 1500 };
export const AI_PACE_LABELS: Record<AiPace, string> = { rapide: "Rapide (0,45 s, comme avant)", posee: "Posée (0,9 s)", lente: "Lente (1,5 s)" };
export const getAiPace = (): AiPace => {
  const v = read(PACE_KEY, "posee");
  return v === "rapide" || v === "lente" ? v : "posee";
};
export const setAiPace = (pace: AiPace) => write(PACE_KEY, pace);
export const aiPauseMs = (): number => (getLook() === "nouveau" ? AI_PACE_MS[getAiPace()] : AI_PACE_MS.rapide);

/** Pose les classes sur <html> : look-new, et no-anim si les animations sont coupées. */
export function applyLook() {
  const root = document.documentElement;
  root.classList.toggle("look-new", getLook() === "nouveau");
  root.classList.toggle("no-anim", !animationsOn());
}

/** Réglages du look, mis à jour dès qu'on les change (Options). */
export function useLook() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return { look: getLook(), isNewLook: getLook() === "nouveau", animations: animationsOn(), aiPace: getAiPace() };
}
