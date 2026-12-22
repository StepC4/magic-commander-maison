// Reprendre une partie interrompue : l'état revient du disque (JSON) et les invités retrouvent leur place.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { HostSession } from "../src/renderer/net/session.ts";
import { APP_VERSION, type ToGuest } from "../src/renderer/net/protocol.ts";
import type { HostTransport, TransportEvent } from "../src/renderer/net/transport.ts";
import { isSavedGame, describeSaved, type SavedGame } from "../src/shared/savedGame.ts";
import type { DeckInput } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const deck = (commander: string): DeckInput => ({ name: commander, commanders: [commander], cards: [{ name: "Forest", count: 40 }, { name: "Llanowar Elves", count: 2 }] });

function fakeTransport() {
  let listener: ((e: TransportEvent) => void) | null = null;
  const sent: { id: number | null; msg: ToGuest }[] = [];
  const transport: HostTransport = {
    start: async (port) => ({ port, addresses: [] }),
    send: (id, data) => sent.push({ id, msg: JSON.parse(data) }),
    drop: () => {},
    stop: () => {},
    onEvent: (cb) => ((listener = cb), () => (listener = null)),
  };
  const join = (id: number, name: string, version = APP_VERSION) => listener!({ t: "message", id, data: JSON.stringify({ t: "join", name, deck: deck("x"), version }) });
  return { transport, sent, join };
}

describe("reprise d'une partie interrompue", () => {
  const setups = [
    { name: "Stéphane", deck: deck("Bristly Bill, Spine Sower") },
    { name: "Paul", deck: deck("The Ur-Dragon") },
    { name: "Stef Shin Han", deck: deck("The Ur-Dragon"), ai: true },
  ];

  const played = () => {
    let s = createGame(cards, setups, "multi", 7);
    for (let k = 0; k < 6 && s.pending?.kind === "mulligan"; k++) s = applyAction(cards, s, { type: "keep", player: whoMustAct(s)! });
    return s;
  };

  it("l'état enregistré en JSON se relit et la partie continue", () => {
    const s = played();
    const save: SavedGame = { v: 1, savedAt: new Date().toISOString(), appVersion: APP_VERSION, net: true, format: "multi", setups, state: s };
    const back = JSON.parse(JSON.stringify(save));
    expect(isSavedGame(back)).toBe(true);
    expect(describeSaved(back)).toContain("Paul");
    expect(back.state).toEqual(JSON.parse(JSON.stringify(s)));
    const who = whoMustAct(back.state)!;
    const next = applyAction(cards, back.state, { type: "pass", player: who });
    expect(next).toBeTruthy();
  });

  it("un enregistrement abîmé ou d'un autre format est ignoré", () => {
    expect(isSavedGame(null)).toBe(false);
    expect(isSavedGame({ v: 2 })).toBe(false);
    expect(isSavedGame({ v: 1, state: { players: [1, 2] }, setups: [1] })).toBe(false);
  });

  it("l'hôte rouvre la partie : les invités reviennent avec leur nom et reçoivent l'état", async () => {
    const s = played();
    const net = fakeTransport();
    const host = new HostSession("Stéphane", setups[0].deck, net.transport);
    await host.open();
    host.resume(setups, s);
    expect(host.started).toBe(true);
    expect(host.players().map((p) => [p.name, p.connected])).toEqual([["Stéphane", true], ["Paul", false], ["Stef Shin Han", true]]);
    // Un inconnu est refusé, Paul retrouve sa place (siège 1) et reçoit l'état de la partie.
    net.join(1, "Intrus");
    expect(net.sent.some((m) => m.id === 1 && m.msg.t === "refused")).toBe(true);
    net.join(2, "paul");
    const got = net.sent.find((m) => m.id === 2 && m.msg.t === "state")?.msg as Extract<ToGuest, { t: "state" }>;
    expect(got.seat).toBe(1);
    expect(got.state.turn).toBe(s.turn);
    expect(host.players()[1].connected).toBe(true);
  });
});
