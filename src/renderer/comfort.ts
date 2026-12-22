// Confort : son « c'est ton tour » (désactivable), tapis de la table et dos des cartes.
// Réglages gardés dans localStorage ; le tapis et le dos passent par des attributs sur <html> (styles dans game.css).
import { useEffect, useState } from "react";

const SOUND_KEY = "mcm-turn-sound";
const MAT_KEY = "mcm-mat";
const BACK_KEY = "mcm-card-back";
const EVENT = "mcm-comfort-change";

export const MATS = { aucun: "Sombre (par défaut)", vert: "Feutre vert", bleu: "Bleu nuit", rouge: "Rouge bordeaux", violet: "Violet", bois: "Bois" } as const;
export const BACKS = { brun: "Brun (par défaut)", bleu: "Bleu", rouge: "Rouge", noir: "Noir et or", vert: "Vert" } as const;
export type MatId = keyof typeof MATS;
export type BackId = keyof typeof BACKS;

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
  applyComfort();
  window.dispatchEvent(new Event(EVENT));
}

export const turnSoundOn = (): boolean => read(SOUND_KEY, "1") === "1";
export const setTurnSound = (on: boolean) => write(SOUND_KEY, on ? "1" : "0");
export const getMat = (): MatId => {
  const v = read(MAT_KEY, "aucun");
  return v in MATS ? (v as MatId) : "aucun";
};
export const setMat = (m: MatId) => write(MAT_KEY, m);
export const getCardBack = (): BackId => {
  const v = read(BACK_KEY, "brun");
  return v in BACKS ? (v as BackId) : "brun";
};
export const setCardBack = (b: BackId) => write(BACK_KEY, b);

export function applyComfort() {
  const root = document.documentElement;
  root.dataset.mat = getMat();
  root.dataset.back = getCardBack();
}

export function useComfort() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return { sound: turnSoundOn(), mat: getMat(), back: getCardBack() };
}

let audio: AudioContext | null = null;
/** Petit carillon à deux notes (généré, aucun fichier). Sans effet si le son est coupé ou indisponible. */
export function playTurnChime(force = false) {
  if (!force && !turnSoundOn()) return;
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    audio ??= new Ctx();
    const ctx = audio;
    void ctx.resume?.();
    const t0 = ctx.currentTime;
    [659.25, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t = t0 + i * 0.16;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.55);
    });
  } catch {
    /* pas de son */
  }
}
