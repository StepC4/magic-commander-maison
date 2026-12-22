// Places IA dans une partie en réseau : l'ordinateur de l'hôte joue ces sièges.
import { AI_NAMES, pickAiName } from "../src/shared/aiNames.ts";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { HostSession } from "../src/renderer/net/session.ts";
import { APP_VERSION, type ToGuest } from "../src/renderer/net/protocol.ts";
import type { HostTransport, TransportEvent } from "../src/renderer/net/transport.ts";
import type { Action, DeckInput } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const deck = (commander: string): DeckInput => ({ name: commander, commanders: [commander], cards: [{ name: "Forest", count: 40 }, { name: "Llanowar Elves", count: 2 }] });

/** Transport factice : on simule les messages des invités et on lit ce que l'hôte leur envoie. */
function fakeTransport() {
  let listener: ((e: TransportEvent) => void) | null = null;
  const sent: { id: number | null; msg: ToGuest }[] = [];
  const dropped: number[] = [];
  const transport: HostTransport = {
    start: async (port) => ({ port, addresses: [] }),
    send: (id, data) => sent.push({ id, msg: JSON.parse(data) }),
    drop: (id) => dropped.push(id),
    stop: () => {},
    onEvent: (cb) => {
      listener = cb;
      return () => (listener = null);
    },
  };
  const join = (id: number, name: string) => listener!({ t: "message", id, data: JSON.stringify({ t: "join", name, deck: deck("Bristly Bill, Spine Sower"), version: APP_VERSION }) });
  const say = (id: number, msg: unknown) => listener!({ t: "message", id, data: JSON.stringify(msg) });
  const leave = (id: number) => listener!({ t: "closed", id });
  return { transport, sent, dropped, join, say, leave };
}

describe("noms des ordinateurs", () => {
  it("premier nom libre, puis « Ordinateur N » quand les quatre sont pris", () => {
    expect(pickAiName(["Stéphane"], () => 0)).toBe("Stef Shin Han");
    expect(pickAiName(["stef shin han", "Paul"], () => 0)).toBe("YajiroJ-B");
    expect(pickAiName([...AI_NAMES])).toBe("Ordinateur 1");
    // Au hasard par défaut, sans jamais prendre un nom déjà utilisé.
    for (let i = 0; i < 20; i++) expect(AI_NAMES.slice(0, 3)).not.toContain(pickAiName(AI_NAMES.slice(0, 3)));
  });
});

describe("places IA en réseau", () => {
  it("l'hôte ajoute une IA : elle apparaît dans le salon et joue dans la partie", async () => {
    const net = fakeTransport();
    const host = new HostSession("Stéphane", deck("Bristly Bill, Spine Sower"), net.transport);
    await host.open();
    expect(host.addAi(deck("The Ur-Dragon"), "Stef Shin Han")).toBeNull();
    expect(host.addAi(deck("The Ur-Dragon"), "stef shin han")).toMatch(/déjà pris/);
    net.join(1, "Paul");
    const players = host.players();
    expect(players.map((p) => p.name)).toEqual(["Stéphane", "Stef Shin Han", "Paul"]);
    expect(players[1]).toMatchObject({ ai: true, connected: true, deckName: "The Ur-Dragon" });
    // L'invité voit l'IA dans son salon.
    const lobby = net.sent.filter((m) => m.id === 1 && m.msg.t === "lobby").pop()!.msg as Extract<ToGuest, { t: "lobby" }>;
    expect(lobby.players[1].ai).toBe(true);

    const setups = host.start();
    expect(setups.map((s) => !!s.ai)).toEqual([false, true, false]);
    const state = createGame(cards, setups, "multi", 3);
    expect(state.ai).toEqual([1]);
  });

  it("un invité ne peut ni jouer pour l'IA ni prendre sa place", async () => {
    const net = fakeTransport();
    const host = new HostSession("Stéphane", deck("Bristly Bill, Spine Sower"), net.transport);
    await host.open();
    host.addAi(deck("The Ur-Dragon"));
    net.join(1, "Paul");
    const played: number[] = [];
    host.setActionHandler((seat) => {
      played.push(seat);
      return null;
    });
    host.start();
    // Paul (siège 2) essaie de passer pour l'IA (joueur 1).
    net.say(1, { t: "actions", actions: [{ type: "pass", player: 1 }] });
    expect(played).toEqual([]);
    expect(net.sent.some((m) => m.id === 1 && m.msg.t === "error")).toBe(true);
    // Un nouvel arrivant qui prend le nom de l'ordinateur ne récupère pas sa place.
    net.join(2, "Stef Shin Han");
    expect(net.sent.some((m) => m.id === 2 && m.msg.t === "refused")).toBe(true);
  });

  it("on peut retirer une IA du salon, et pas plus de 4 joueurs", async () => {
    const net = fakeTransport();
    const host = new HostSession("Stéphane", deck("Bristly Bill, Spine Sower"), net.transport);
    await host.open();
    host.addAi(deck("The Ur-Dragon"));
    host.addAi(deck("The Ur-Dragon"));
    host.addAi(deck("The Ur-Dragon"));
    const names = host.players().map((p) => p.name);
    expect(names[0]).toBe("Stéphane");
    expect(new Set(names).size).toBe(4);
    expect(names.slice(1).every((n) => AI_NAMES.includes(n))).toBe(true);
    expect(host.addAi(deck("The Ur-Dragon"))).toContain("complète");
    host.kick(2);
    expect(host.players().map((p) => p.name)).toEqual(["Stéphane", names[1], names[3]]);
    expect(host.addAi(deck("The Ur-Dragon"))).toBeNull();
    const after = host.players().map((p) => p.name);
    expect(after.slice(0, 3)).toEqual(["Stéphane", names[1], names[3]]);
    expect(new Set(after).size).toBe(4);
    expect(AI_NAMES.includes(after[3])).toBe(true);
  });

  it("dans la partie, l'IA de l'hôte décide pour son siège et les invités voient qui est une IA", async () => {
    const net = fakeTransport();
    const host = new HostSession("Stéphane", deck("Bristly Bill, Spine Sower"), net.transport);
    await host.open();
    host.addAi(deck("The Ur-Dragon"));
    net.join(1, "Paul");
    let s = createGame(cards, host.start(), "multi", 5);
    // Les humains gardent leur main ; l'IA décide elle-même (mulligan, cartes à mettre dessous…).
    for (let k = 0; k < 20 && (s.pending?.kind === "mulligan" || s.pending?.kind === "bottom"); k++) {
      const who = whoMustAct(s)!;
      const actions: Action[] = who === 1 ? aiDecide(cards, s, 1, { budgetMs: 100 }) : [{ type: "keep", player: who }];
      expect(actions.length).toBeGreaterThan(0);
      for (const a of actions) s = applyAction(cards, s, a);
      host.publish(s);
    }
    expect(s.players.every((p) => p.kept)).toBe(true);
    // L'état envoyé aux invités indique quels sièges sont des IA.
    const last = net.sent.filter((m) => m.msg.t === "state").pop()?.msg as Extract<ToGuest, { t: "state" }> | undefined;
    expect(last?.state.ai).toEqual([1]);
  });
});

describe("changer de deck entre deux parties", () => {
  it("un invité envoie un autre deck : l'hôte le garde pour la partie suivante", async () => {
    const net = fakeTransport();
    const host = new HostSession("Stéphane", deck("Bristly Bill, Spine Sower"), net.transport);
    await host.open();
    net.join(1, "Paul");
    host.start();
    net.say(1, { t: "deck", deck: deck("The Ur-Dragon") });
    expect(host.seatDecks().map((d) => d.name)).toEqual(["Bristly Bill, Spine Sower", "The Ur-Dragon"]);
    host.setSeatDeck(0, deck("Animar, Soul of Elements"));
    expect(host.players().map((p) => p.deckName)).toEqual(["Animar, Soul of Elements", "The Ur-Dragon"]);
    // Message invalide ignoré.
    net.say(1, { t: "deck", deck: null });
    expect(host.seatDecks()[1].name).toBe("The Ur-Dragon");
  });
});

describe("salon de fin de partie", () => {
  it("un changement de deck après le lancement est renvoyé aux invités", async () => {
    const net = fakeTransport();
    const host = new HostSession("Stéphane", deck("Bristly Bill, Spine Sower"), net.transport);
    await host.open();
    net.join(7, "Paul");
    host.start();
    net.sent.length = 0;
    net.say(7, { t: "deck", deck: deck("Animar, Soul of Elements") });
    const lobby = net.sent.find((m) => m.id === 7 && m.msg.t === "lobby")?.msg;
    expect(lobby && lobby.t === "lobby" && lobby.players[1].deckName).toBe("Animar, Soul of Elements");
  });
});

describe("chat en jeu", () => {
  it("un message d'invité est relayé à tous avec son nom ; celui de l'hôte aussi", async () => {
    const net = fakeTransport();
    const host = new HostSession("Stéphane", deck("Bristly Bill, Spine Sower"), net.transport);
    await host.open();
    net.join(1, "Paul");
    net.join(2, "Léa");
    const seen: string[] = [];
    host.chat.on((m) => seen.push(`${m.name}:${m.text}`));
    net.sent.length = 0;
    net.say(1, { t: "chat", text: "  Attends, je réponds  " });
    host.sendChat("OK");
    net.say(9, { t: "chat", text: "inconnu" });
    net.say(1, { t: "chat", text: "   " });
    expect(seen).toEqual(["Paul:Attends, je réponds", "Stéphane:OK"]);
    const toLea = net.sent.filter((s) => s.id === 2 && s.msg.t === "chat").map((s) => s.msg);
    expect(toLea).toEqual([
      { t: "chat", seat: 1, name: "Paul", text: "Attends, je réponds" },
      { t: "chat", seat: 0, name: "Stéphane", text: "OK" },
    ]);
    expect(host.chatLog).toHaveLength(2);
  });
});
