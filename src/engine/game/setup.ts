// Moteur : création de la partie et des cartes (exemplaires, ordre des étapes).
import { type CardDb, lookupCard } from "../../shared/cards.ts";
import { type Format, STARTING_LIFE } from "../../shared/deckValidation.ts";
import { emptyPool } from "../mana.ts";
import { random, shuffle, drawCards, log, playerName } from "../ops.ts";
import { TWO_HEADED_LIFE, teamName } from "../teams.ts";
import type { ManaColor, Step, CardInstance, PlayerSetup, GameState } from "../types.ts";

export const MANA_NAMES: Record<ManaColor, string> = { W: "blanc", U: "bleu", B: "noir", R: "rouge", G: "vert", C: "incolore" };

export class RuleError extends Error {}

export const STEP_ORDER: Step[] = [
  "untap",
  "upkeep",
  "draw",
  "main1",
  "beginCombat",
  "declareAttackers",
  "declareBlockers",
  "firstStrikeDamage",
  "combatDamage",
  "endCombat",
  "main2",
  "end",
  "cleanup",
];

// ───────────────────────── Création ─────────────────────────

export function newInstance(iid: string, name: string, owner: number, zone: CardInstance["zone"], commander: boolean): CardInstance {
  return {
    iid,
    name,
    owner,
    controller: owner,
    zone,
    tapped: false,
    sick: false,
    damage: 0,
    deathtouched: false,
    counters: {},
    boost: [0, 0],
    isCommander: commander,
    isToken: false,
    grants: [],
    activations: {},
  };
}

export function createGame(db: CardDb, setups: PlayerSetup[], format: Format, seed = Date.now()): GameState {
  if (setups.length < 2 || setups.length > 4) throw new RuleError("Une partie se joue de 2 à 4 joueurs.");
  // Troll à deux têtes : deux équipes de deux (champ `team` de chaque siège).
  const twoHeaded = setups.some((x) => x.team !== undefined);
  const teams = [0, 1].map((t) => setups.flatMap((x, id) => (x.team === t ? [id] : [])));
  if (twoHeaded && (setups.length !== 4 || teams.some((t) => t.length !== 2))) throw new RuleError("Le Troll à deux têtes se joue à 4 : deux équipes de deux joueurs.");
  const state: GameState = {
    format,
    seed,
    rng: seed >>> 0,
    players: [],
    cards: {},
    battlefield: [],
    stack: [],
    turn: 0,
    activePlayer: 0,
    step: "mulligan",
    priority: 0,
    passes: 0,
    combat: null,
    pending: null,
    log: [],
    winner: null,
    nextId: 1,
    triggers: [],
    queue: [],
    events: [],
    phased: [],
  };

  setups.forEach((setup, id) => {
    state.players.push({
      id,
      name: setup.name,
      life: twoHeaded ? TWO_HEADED_LIFE : STARTING_LIFE[format],
      startLife: twoHeaded ? TWO_HEADED_LIFE : STARTING_LIFE[format],
      poison: 0,
      library: [],
      hand: [],
      graveyard: [],
      exile: [],
      command: [],
      manaPool: emptyPool(),
      lost: false,
      commanderDamage: {},
      commanderCasts: {},
      mulligans: 0,
      kept: false,
      drewFromEmpty: false,
      landsPlayed: 0,
      extraLands: 0,
      spellsCast: 0,
      restricted: [],
    });
    const add = (name: string, commander: boolean) => {
      const card = lookupCard(db, name);
      if (!card) throw new RuleError(`Carte inconnue : ${name}`);
      const iid = `c${state.nextId++}`;
      state.cards[iid] = newInstance(iid, card.name, id, commander ? "command" : "library", commander);
      (commander ? state.players[id].command : state.players[id].library).push(iid);
    };
    for (const c of setup.deck.commanders) add(c, true);
    for (const e of setup.deck.cards) for (let i = 0; i < e.count; i++) add(e.name, false);
  });

  const ai = setups.flatMap((setup, id) => (setup.ai ? [id] : []));
  if (ai.length) state.ai = ai;
  if (twoHeaded) state.teams = teams;
  // Troll à deux têtes : on tire l'équipe qui commence ; son premier joueur est le joueur actif « principal ».
  state.activePlayer = twoHeaded ? teams[random(state) < 0.5 ? 0 : 1][0] : Math.floor(random(state) * state.players.length);
  for (const p of state.players) {
    shuffle(state, p.library);
    drawCards(state, p.id, 7);
  }
  state.events = [];
  if (twoHeaded) log(state, `Troll à deux têtes : ${teamName(state, teams[0][0])} contre ${teamName(state, teams[1][0])} (${TWO_HEADED_LIFE} points de vie par équipe).`);
  log(state, `${twoHeaded ? teamName(state, state.activePlayer) : playerName(state, state.activePlayer)} commence${twoHeaded ? "nt" : ""}.`);
  state.pending = { kind: "mulligan", player: state.activePlayer };
  state.priority = state.activePlayer;
  return state;
}
