// Mode spectateur : il rejoint en cours de partie, ne voit aucune main, et ne peut pas jouer.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { createGame } from "../src/engine/game.ts";
import { cardData } from "../src/engine/characteristics.ts";
import { starterDecks } from "../src/shared/starterDecks.ts";
import { HostSession } from "../src/renderer/net/session.ts";
import { redactForSpectator } from "../src/renderer/net/spectator.ts";
import { APP_VERSION } from "../src/renderer/net/protocol.ts";
import type { HostTransport, TransportEvent } from "../src/renderer/net/transport.ts";

const cards = db as unknown as CardDb;
const decks = starterDecks(cards).slice(0, 3);
const inputs = decks.map((d) => ({ name: d.name, commanders: d.commanders, cards: d.cards }));

function fake() {
  const sent: { id: number | null; data: string }[] = [];
  let cb: (e: TransportEvent) => void = () => {};
  const transport: HostTransport = {
    start: async (port) => ({ port, addresses: [] }),
    send: (id, data) => void sent.push({ id, data }),
    drop: () => {},
    stop: () => {},
    onEvent: (c) => ((cb = c), () => {}),
  };
  return { sent, transport, emit: (e: TransportEvent) => cb(e) };
}

describe("mode spectateur", () => {
  const game = createGame(cards, inputs.map((deck, i) => ({ name: `J${i}`, deck })), "multi", 3);

  it("masque mains et bibliothèques, sans casser l'affichage", () => {
    const view = redactForSpectator(game);
    for (const p of view.players) {
      expect(p.hand.length).toBe(game.players[p.id].hand.length);
      for (const iid of [...p.hand, ...p.library]) {
        expect(view.cards[iid].name).toBe("");
        expect(() => cardData(cards, view.cards[iid])).not.toThrow();
      }
    }
    expect(JSON.stringify(view)).not.toContain(game.cards[game.players[0].hand[0]].name);
    // L'état d'origine n'est pas modifié.
    expect(game.cards[game.players[0].hand[0]].name).not.toBe("");
  });

  it("l'hôte accepte un spectateur sans deck, même en cours de partie, et lui envoie l'état masqué", () => {
    const f = fake();
    const host = new HostSession("Hôte", inputs[0], f.transport);
    host.open();
    host.addAi(inputs[1]);
    host.start();
    host.publish(game);
    f.emit({ t: "message", id: 9, data: JSON.stringify({ t: "join", name: "Ami", version: APP_VERSION, spectator: true }) });
    const msg = f.sent.filter((m) => m.id === 9).map((m) => JSON.parse(m.data)).find((m) => m.t === "state");
    expect(msg.spectator).toBe(true);
    expect(host.spectatorNames()).toEqual(["Ami"]);
    expect(host.players()).toHaveLength(2); // pas de place prise
    expect(JSON.stringify(msg)).not.toContain(game.cards[game.players[1].hand[0]].name);
    // Chaque nouvel état lui est renvoyé.
    f.sent.length = 0;
    host.publish(game);
    expect(f.sent.some((m) => m.id === 9)).toBe(true);
    // Ses actions sont ignorées.
    let played = false;
    host.setActionHandler(() => ((played = true), null));
    f.emit({ t: "message", id: 9, data: JSON.stringify({ t: "actions", actions: [{ type: "pass", player: 0 }] }) });
    expect(played).toBe(false);
    f.emit({ t: "closed", id: 9 });
    expect(host.spectatorNames()).toEqual([]);
  });
});
