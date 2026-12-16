import { useEffect, useState } from "react";
import type { Deck } from "../../../shared/deckValidation.ts";
import type { DeckInput, GameState } from "../../../engine/types.ts";
import type { NetSession } from "../../net/session.ts";

const toInput = (d: Deck): DeckInput => ({ name: d.name, commanders: d.commanders, cards: d.cards });
const rand = (decks: Deck[]) => decks[Math.floor(Math.random() * decks.length)];

/**
 * Fin de partie : choisir un autre deck pour la partie suivante, sans recréer la partie
 * (joueurs, connexions et réglages restent). Local : tous les sièges ; hôte : le sien et les IA ;
 * invité : le sien (envoyé à l'hôte).
 */
export function EndDecks({ state, net, decks, deckNames, aiSeats, onReplay }: {
  state: GameState;
  net?: NetSession;
  decks?: Deck[];
  deckNames?: string[];
  aiSeats?: number[];
  onReplay?(decks?: (DeckInput | undefined)[]): void;
}) {
  const playable = (decks ?? []).filter((d) => d.commanders.length > 0);
  const [, tick] = useState(0);
  const [picked, setPicked] = useState<(Deck | undefined)[]>([]);
  useEffect(() => (net ? net.lobby.on(() => tick((n) => n + 1)) : undefined), [net]);

  // Decks actuels : nom connu de l'hôte (réseau) ou fourni (local).
  const hostNames = net?.role === "host" ? net.seatDecks().map((d) => d.name) : undefined;
  const nameOf = (i: number) => picked[i]?.name ?? hostNames?.[i] ?? deckNames?.[i] ?? "";
  const canPick = (i: number) => playable.length > 0 && (!net ? true : net.role === "host" ? i === 0 || aiSeats?.includes(i) : i === net.seat);
  const choose = (i: number, d: Deck | undefined) => {
    setPicked((p) => Object.assign([...p], { [i]: d }));
    if (d && net?.role === "host") net.setSeatDeck(i, toInput(d));
    if (d && net?.role === "guest") net.sendDeck(toInput(d));
  };
  const any = state.players.some((_, i) => canPick(i));

  return (
    <>
      {any && (
        <span className="end-decks">
          {state.players.map((p, i) =>
            canPick(i) ? (
              <label key={i} title={`Deck de ${p.name} pour la prochaine partie`}>
                {p.name} :{" "}
                <select value={playable.find((d) => d.name === nameOf(i))?.id ?? ""} onChange={(e) => choose(i, playable.find((d) => d.id === e.target.value))}>
                  {!playable.some((d) => d.name === nameOf(i)) && <option value="">{nameOf(i) || "—"}</option>}
                  {playable.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <button type="button" title="Deck au hasard" onClick={() => choose(i, rand(playable))}>
                  🎲
                </button>
              </label>
            ) : net?.role === "host" ? (
              <span key={i} className="muted">
                {p.name} : {nameOf(i)}
              </span>
            ) : null,
          )}
        </span>
      )}
      {onReplay && (
        <button className="primary" onClick={() => onReplay(state.players.map((_, i) => (picked[i] ? toInput(picked[i]!) : undefined)))}>
          🔄 Rejouer{picked.some(Boolean) ? " (decks choisis)" : " (mêmes decks)"}
        </button>
      )}
    </>
  );
}
