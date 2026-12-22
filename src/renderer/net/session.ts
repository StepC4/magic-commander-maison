// Sessions réseau : l'hôte garde la partie et applique les règles ; les invités envoient
// leurs actions et reçoivent l'état de la partie à chaque changement.
import { pickAiName } from "../../shared/aiNames.ts";
import type { Action, DeckInput, GameState } from "../../engine/types.ts";
import { redactForSpectator } from "./spectator.ts";
import { APP_VERSION, CHAT_MAX, DEFAULT_PORT, MAX_PLAYERS, MAX_SPECTATORS, type ChatMessage, type LobbyPlayer, type ToGuest, type ToHost } from "./protocol.ts";
import { hostTransport, type HostInfo, type HostTransport } from "./transport.ts";

class Emitter<T> {
  private ls = new Set<(v: T) => void>();
  on(cb: (v: T) => void) {
    this.ls.add(cb);
    return () => void this.ls.delete(cb);
  }
  emit(v: T) {
    this.ls.forEach((l) => l(v));
  }
}

interface Seat {
  name: string;
  deck: DeckInput;
  clientId: number | null; // null : l'hôte lui-même, une IA, ou un invité déconnecté
  /** Place jouée par l'ordinateur de l'hôte. */
  ai?: boolean;
}

/** Renvoie un message d'erreur, ou null si les actions ont été jouées. */
export type ActionHandler = (seat: number, actions: Action[]) => string | null;

export class HostSession {
  readonly role = "host";
  readonly seat = 0;
  info: HostInfo | null = null;
  seats: Seat[];
  started = false;
  readonly lobby = new Emitter<LobbyPlayer[]>();
  readonly notice = new Emitter<string>();
  /** Spectateurs connectés (clientId → nom) : ils reçoivent l'état sans les mains ni les bibliothèques. */
  private spectators = new Map<number, string>();
  readonly chat = new Emitter<ChatMessage>();
  chatLog: ChatMessage[] = [];
  private transport: HostTransport;
  private game: GameState | null = null;
  private handler: ActionHandler | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(name: string, deck: DeckInput, transport: HostTransport = hostTransport()) {
    this.seats = [{ name, deck, clientId: null }];
    this.transport = transport;
  }

  async open(port = DEFAULT_PORT) {
    this.unsubscribe = this.transport.onEvent((e) => (e.t === "message" ? this.receive(e.id, e.data) : this.disconnected(e.id)));
    this.info = await this.transport.start(port);
    return this.info;
  }

  players(): LobbyPlayer[] {
    return this.seats.map((s, i) => ({ name: s.name, deckName: s.deck.name, ...(s.deck.commanders[0] ? { commander: s.deck.commanders[0] } : {}), connected: i === 0 || !!s.ai || s.clientId !== null, ...(s.ai ? { ai: true } : {}) }));
  }

  spectatorNames(): string[] {
    return [...this.spectators.values()];
  }

  /** Ajoute une place jouée par l'ordinateur de l'hôte ; renvoie un message d'erreur ou null. */
  addAi(deck: DeckInput, chosenName?: string): string | null {
    if (this.started) return "La partie a déjà commencé.";
    if (this.seats.length >= MAX_PLAYERS) return "La partie est complète (4 joueurs au maximum).";
    const taken = this.seats.map((s) => s.name);
    const wanted = chosenName?.trim();
    if (wanted && taken.some((n) => n.trim().toLowerCase() === wanted.toLowerCase())) return "Ce nom est déjà pris par un autre joueur.";
    const name = wanted || pickAiName(taken);
    this.seats.push({ name, deck, clientId: null, ai: true });
    this.notice.emit(`${name} (${deck.name}) a rejoint la partie.`);
    this.sendLobby();
    return null;
  }

  /** Écrit dans le chat (l'hôte ou, avec `seat`, un invité) : tout le monde le reçoit. */
  sendChat(text: string, seat = 0) {
    const clean = String(text ?? "").trim().slice(0, CHAT_MAX);
    const s = this.seats[seat];
    if (!clean || !s) return;
    const msg: ChatMessage = { seat, name: s.name, text: clean };
    this.chatLog = [...this.chatLog.slice(-99), msg];
    this.chat.emit(msg);
    const json = JSON.stringify({ t: "chat", ...msg } satisfies ToGuest);
    this.seats.forEach((o) => o.clientId !== null && this.transport.send(o.clientId, json));
  }

  /** L'hôte change son propre deck ou son nom dans le salon. */
  updateHost(name: string, deck: DeckInput) {
    this.seats[0] = { ...this.seats[0], name, deck };
    this.sendLobby();
  }

  /** Change le deck d'une place (fin de partie : prochaine partie sans recréer le salon). */
  setSeatDeck(seat: number, deck: DeckInput) {
    if (!this.seats[seat]) return;
    this.seats[seat] = { ...this.seats[seat], deck };
    this.sendLobby();
  }

  /** Decks actuels de chaque place. */
  seatDecks(): DeckInput[] {
    return this.seats.map((s) => s.deck);
  }

  kick(seat: number) {
    const s = this.seats[seat];
    if (seat === 0 || !s || this.started) return;
    if (s.clientId !== null) {
      this.send(s.clientId, { t: "refused", message: "L'hôte t'a retiré de la partie." });
      this.transport.drop(s.clientId);
    }
    this.seats.splice(seat, 1);
    this.sendLobby();
  }

  /** Lance la partie : les places deviennent définitives. */
  start() {
    this.started = true;
    return this.seats.map((s) => ({ name: s.name, deck: s.deck, ...(s.ai ? { ai: true } : {}) }));
  }

  /** Reprise d'une partie interrompue : mêmes places, personne n'est encore là ; les invités reviennent avec leur nom. */
  resume(setups: { name: string; deck: DeckInput; ai?: boolean }[], state: GameState) {
    this.seats = setups.map((s, i) => ({ name: s.name, deck: s.deck, clientId: null, ...(s.ai && i > 0 ? { ai: true } : {}) }));
    this.started = true;
    this.game = state;
    this.lobby.emit(this.players());
  }

  /** Ce siège peut-il agir pour ce joueur (Mindslaver) ? */
  actsFor: ((seat: number, player: number) => boolean) | null = null;

  setActionHandler(h: ActionHandler | null) {
    this.handler = h;
  }

  /** Envoie le nouvel état de la partie à tous les invités connectés. */
  publish(state: GameState) {
    this.game = state;
    const json = JSON.stringify(state);
    this.seats.forEach((s, seat) => {
      if (s.clientId !== null) this.transport.send(s.clientId, `{"t":"state","seat":${seat},"state":${json}}`);
    });
    this.sendToSpectators(state);
  }

  private sendToSpectators(state: GameState, only?: number) {
    if (!this.spectators.size) return;
    const json = JSON.stringify({ t: "state", seat: 0, spectator: true, state: redactForSpectator(state) } satisfies ToGuest);
    for (const id of only === undefined ? this.spectators.keys() : [only]) this.transport.send(id, json);
  }

  close() {
    this.unsubscribe?.();
    this.transport.send(null, JSON.stringify({ t: "closed" } satisfies ToGuest));
    this.transport.stop();
  }

  private send(id: number, msg: ToGuest) {
    this.transport.send(id, JSON.stringify(msg));
  }

  private sendLobby() {
    const players = this.players();
    this.lobby.emit(players);
    this.seats.forEach((s, you) => s.clientId !== null && this.send(s.clientId, { t: "lobby", players, you }));
    for (const id of this.spectators.keys()) this.send(id, { t: "lobby", players, you: -1, spectator: true });
  }

  private seatOf(id: number) {
    const i = this.seats.findIndex((s) => s.clientId === id);
    return i < 0 ? null : i;
  }

  private refuse(id: number, message: string) {
    this.send(id, { t: "refused", message });
    setTimeout(() => this.transport.drop(id), 500);
  }

  private receive(id: number, data: string) {
    let msg: ToHost;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.t === "join") {
      const name = String(msg.name ?? "").trim().slice(0, 30) || "Invité";
      if (msg.version !== APP_VERSION)
        return this.refuse(id, `Versions différentes : l'hôte a la version ${APP_VERSION}, toi la ${msg.version}. Installez la même version.`);
      if (msg.spectator) {
        if (this.spectators.size >= MAX_SPECTATORS) return this.refuse(id, `Il y a déjà ${MAX_SPECTATORS} spectateurs.`);
        this.spectators.set(id, name);
        this.notice.emit(`👁 ${name} regarde la partie.`);
        if (this.started && this.game) this.sendToSpectators(this.game, id);
        else this.send(id, { t: "lobby", players: this.players(), you: -1, spectator: true });
        return;
      }
      if (!msg.deck || !Array.isArray(msg.deck.cards) || !Array.isArray(msg.deck.commanders)) return this.refuse(id, "Deck invalide.");
      if (this.started) {
        // Retour d'un joueur après une coupure : il retrouve sa place grâce à son nom.
        const seat = this.seats.findIndex((s, i) => i > 0 && !s.ai && s.clientId === null && s.name.toLowerCase() === name.toLowerCase());
        if (seat < 0) return this.refuse(id, "La partie a déjà commencé. Pour revenir après une coupure, reprends exactement le même nom.");
        this.seats[seat].clientId = id;
        this.notice.emit(`${this.seats[seat].name} est revenu dans la partie.`);
        this.lobby.emit(this.players());
        if (this.game) this.publish(this.game);
        return;
      }
      if (this.seats.length >= MAX_PLAYERS) return this.refuse(id, "La partie est complète (4 joueurs au maximum).");
      if (this.seats.some((s) => s.name.toLowerCase() === name.toLowerCase())) return this.refuse(id, `Le nom « ${name} » est déjà pris : choisis-en un autre.`);
      this.seats.push({ name, deck: msg.deck, clientId: id });
      this.notice.emit(`${name} a rejoint la partie.`);
      this.sendLobby();
    } else if (msg.t === "chat") {
      const seat = this.seatOf(id);
      if (seat !== null) this.sendChat(msg.text, seat);
    } else if (msg.t === "deck") {
      const seat = this.seatOf(id);
      if (seat === null || !msg.deck || !Array.isArray(msg.deck.cards) || !Array.isArray(msg.deck.commanders)) return;
      this.setSeatDeck(seat, msg.deck);
      this.notice.emit(`${this.seats[seat].name} jouera avec ${msg.deck.name} à la prochaine partie.`);
    } else if (msg.t === "actions") {
      const seat = this.seatOf(id);
      if (seat === null || !this.started || !Array.isArray(msg.actions)) return;
      if (msg.actions.some((a) => !(this.actsFor ? this.actsFor(seat, a.player) : a.player === seat))) return this.send(id, { t: "error", message: "Action refusée : ce n'est pas ton joueur." });
      const err = this.handler ? this.handler(seat, msg.actions) : "La partie n'est pas prête.";
      if (err) this.send(id, { t: "error", message: err });
    }
  }

  private disconnected(id: number) {
    const watcher = this.spectators.get(id);
    if (watcher !== undefined) {
      this.spectators.delete(id);
      this.notice.emit(`👁 ${watcher} ne regarde plus la partie.`);
      return;
    }
    const seat = this.seatOf(id);
    if (seat === null) return;
    const name = this.seats[seat].name;
    if (this.started) {
      this.seats[seat].clientId = null;
      this.notice.emit(`${name} s'est déconnecté. Il peut revenir avec « Rejoindre une partie » et le même nom.`);
      this.lobby.emit(this.players());
    } else {
      this.seats.splice(seat, 1);
      this.notice.emit(`${name} a quitté le salon.`);
      this.sendLobby();
    }
  }
}

export class GuestSession {
  readonly role = "guest";
  seat = -1;
  /** Spectateur : regarde sans jouer, sans voir les mains. */
  spectator = false;
  readonly lobby = new Emitter<LobbyPlayer[]>();
  readonly state = new Emitter<GameState>();
  readonly error = new Emitter<string>();
  readonly notice = new Emitter<string>();
  readonly chat = new Emitter<ChatMessage>();
  chatLog: ChatMessage[] = [];
  /** La connexion s'est arrêtée (avec la raison à afficher). */
  readonly ended = new Emitter<string>();
  lastState: GameState | null = null;
  lastLobby: LobbyPlayer[] | null = null;
  private ws: WebSocket | null = null;
  private endReason: string | null = null;

  connect(address: string, name: string, deck: DeckInput | null, spectator = false) {
    this.spectator = spectator;
    const addr = address.trim().replace(/^wss?:\/\//, "").replace(/\/.*$/, "");
    const url = `ws://${/:\d+$/.test(addr) && !addr.startsWith("[") ? addr : `${addr}:${DEFAULT_PORT}`}`;
    let opened = false;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify({ t: "join", name, version: APP_VERSION, ...(spectator ? { spectator: true } : { deck: deck ?? undefined }) } satisfies ToHost));
    };
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data) as ToGuest;
      if (msg.t === "lobby") {
        this.seat = msg.you;
        this.lastLobby = msg.players;
        this.lobby.emit(msg.players);
      } else if (msg.t === "state") {
        if (!this.spectator) this.seat = msg.seat;
        this.lastState = msg.state;
        this.state.emit(msg.state);
      } else if (msg.t === "error") this.error.emit(msg.message);
      else if (msg.t === "notice") this.notice.emit(msg.message);
      else if (msg.t === "chat") {
        const c: ChatMessage = { seat: msg.seat, name: msg.name, text: msg.text };
        this.chatLog = [...this.chatLog.slice(-99), c];
        this.chat.emit(c);
      }
      else if (msg.t === "refused") this.endReason = msg.message;
      else if (msg.t === "closed") this.endReason = "L'hôte a fermé la partie.";
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ended.emit(
        this.endReason ??
          (opened
            ? "La connexion avec l'hôte a été coupée. Reconnecte-toi avec le même nom pour reprendre ta place."
            : `Impossible de joindre ${url.slice(5)}. Vérifie l'adresse, que l'hôte a bien ouvert la partie et que son pare-feu autorise l'application.`),
      );
    };
  }

  sendActions(actions: Action[]) {
    if (this.spectator) this.error.emit("Tu regardes la partie : tu ne peux pas jouer.");
    else if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "actions", actions } satisfies ToHost));
    else this.error.emit("Pas de connexion avec l'hôte.");
  }

  sendChat(text: string) {
    const clean = text.trim().slice(0, CHAT_MAX);
    if (clean && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "chat", text: clean } satisfies ToHost));
  }

  /** Choisit son deck pour la partie suivante (l'hôte le prend en compte au « Rejouer »). */
  sendDeck(deck: DeckInput) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "deck", deck } satisfies ToHost));
    else this.error.emit("Pas de connexion avec l'hôte.");
  }

  close() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }
}

export type NetSession = HostSession | GuestSession;
