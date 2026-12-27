// Plein écran : Electron (cache barre de titre et barre des tâches) ; dans un navigateur, l'API HTML en secours.
import { useEffect, useState } from "react";

interface FsApi {
  get(): Promise<boolean>;
  toggle(): Promise<boolean>;
  onChange(cb: (on: boolean) => void): () => void;
}
const api = () => (window as unknown as { api?: { fullscreen?: FsApi } }).api?.fullscreen;

export function toggleFullscreen() {
  const a = api();
  if (a) void a.toggle();
  else if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.();
}

export function useFullscreen(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const a = api();
    if (a) {
      void a.get().then(setOn);
      return a.onChange(setOn);
    }
    const h = () => setOn(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", h);
    return () => document.removeEventListener("fullscreenchange", h);
  }, []);
  return on;
}
