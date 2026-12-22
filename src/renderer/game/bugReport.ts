import type { GameState } from "../../engine/types.ts";

/** Rapport de bug : table complète + journal, à joindre dans le projet. Rien n'est envoyé automatiquement. */
export function buildBugReport(state: GameState, opts: { version: string; note: string; net?: "host" | "guest"; previous?: GameState[] }) {
  return {
    kind: "magic-commander-maison-bug",
    version: opts.version,
    date: new Date().toISOString(),
    note: opts.note,
    network: opts.net ?? null,
    platform: typeof navigator === "undefined" ? "" : navigator.userAgent,
    summary: {
      turn: state.turn,
      step: state.step,
      activePlayer: state.activePlayer,
      priority: state.priority,
      winner: state.winner,
      pending: state.pending?.kind ?? null,
      players: state.players.map((p) => ({ name: p.name, life: p.life, lost: !!p.lost })),
    },
    log: state.log,
    state,
    // Les 3 états précédents (pour rejouer juste avant le problème), sans leur journal déjà inclus.
    previousStates: (opts.previous ?? []).slice(-3).map((s) => ({ ...s, log: [] })),
  };
}

export function bugReportFileName(date = new Date()) {
  return `bug-magic-${date.toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`;
}

export function downloadReport(report: unknown, name: string) {
  const blob = new Blob([JSON.stringify(report)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
