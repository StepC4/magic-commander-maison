// Types du moteur de règles. L'état de partie est un simple objet JSON :
// on peut le copier, l'enregistrer ou l'envoyer sur le réseau.

import type { Format } from "../shared/deckValidation.ts";

export type ManaColor = "W" | "U" | "B" | "R" | "G" | "C";
export type ManaPool = Record<ManaColor, number>;

export type ZoneName = "library" | "hand" | "battlefield" | "graveyard" | "exile" | "command" | "stack";

export type Step =
  | "mulligan"
  | "untap"
  | "upkeep"
  | "draw"
  | "main1"
  | "beginCombat"
  | "declareAttackers"
  | "declareBlockers"
  | "firstStrikeDamage"
  | "combatDamage"
  | "endCombat"
  | "main2"
  | "end"
  | "cleanup"
  | "gameOver";

export const STEP_LABELS: Record<Step, string> = {
  mulligan: "Mulligan",
  untap: "Dégagement",
  upkeep: "Entretien",
  draw: "Pioche",
  main1: "Phase principale 1",
  beginCombat: "Début du combat",
  declareAttackers: "Attaquants",
  declareBlockers: "Bloqueurs",
  firstStrikeDamage: "Dégâts (initiative)",
  combatDamage: "Dégâts de combat",
  endCombat: "Fin du combat",
  main2: "Phase principale 2",
  end: "Fin du tour",
  cleanup: "Nettoyage",
  gameOver: "Partie terminée",
};

export interface CardInstance {
  /** Identifiant unique de cet exemplaire dans la partie. */
  iid: string;
  name: string;
  owner: number;
  controller: number;
  zone: ZoneName;
  tapped: boolean;
  /** Arrivée ce tour-ci : ne peut pas attaquer ni utiliser {T} (sauf célérité). */
  sick: boolean;
  damage: number;
  /** Blessée par une source avec contact mortel depuis le dernier nettoyage. */
  deathtouched: boolean;
  counters: Record<string, number>;
  /** Bonus de force/endurance jusqu'à la fin du tour. */
  boost: [number, number];
  isCommander: boolean;
  isToken: boolean;
}

export interface Player {
  id: number;
  name: string;
  life: number;
  poison: number;
  library: string[]; // index 0 = dessus de la bibliothèque
  hand: string[];
  graveyard: string[];
  exile: string[];
  command: string[];
  manaPool: ManaPool;
  lost: boolean;
  /** Blessures de commandant reçues, par commandant (iid). */
  commanderDamage: Record<string, number>;
  /** Nombre de fois où chaque commandant a été lancé depuis la zone de commandement. */
  commanderCasts: Record<string, number>;
  mulligans: number;
  kept: boolean;
  drewFromEmpty: boolean;
  landsPlayed: number;
}

export type Target = { kind: "player"; player: number } | { kind: "card"; iid: string };

export interface StackItem {
  id: string;
  /** Exemplaire du sort (absent pour une capacité). */
  iid?: string;
  /** Nom de la carte source. */
  name: string;
  controller: number;
  targets: Target[];
  x: number;
  /** Description pour le journal et l'écran. */
  label: string;
  /** Capacité déclenchée ou activée : nom de l'effet scripté. */
  ability?: string;
}

export interface Attack {
  attacker: string;
  defender: number;
}

export interface Block {
  blocker: string;
  attacker: string;
}

export interface Combat {
  attacks: Attack[];
  blocks: Block[];
  /** Défenseurs qui ont déjà déclaré leurs bloqueurs. */
  blockersDeclared: number[];
  attackersDeclared: boolean;
  /** Créatures ayant infligé des dégâts à l'étape d'initiative. */
  struckFirst: string[];
}

export type Pending =
  | { kind: "mulligan"; player: number }
  | { kind: "bottom"; player: number; count: number }
  | { kind: "declareAttackers"; player: number }
  | { kind: "declareBlockers"; player: number }
  | { kind: "discard"; player: number; count: number };

export interface GameState {
  format: Format;
  seed: number;
  rng: number;
  players: Player[];
  cards: Record<string, CardInstance>;
  battlefield: string[];
  stack: StackItem[];
  turn: number;
  activePlayer: number;
  step: Step;
  /** Joueur qui a la priorité. */
  priority: number;
  /** Nombre de passes consécutives. */
  passes: number;
  combat: Combat | null;
  pending: Pending | null;
  log: LogEntry[];
  winner: number | null;
  nextId: number;
}

export interface LogEntry {
  turn: number;
  text: string;
  manual?: boolean;
}

export type ManualZone = "hand" | "battlefield" | "graveyard" | "exile" | "library-top" | "library-bottom" | "command";

export type Action =
  | { type: "mulligan"; player: number }
  | { type: "keep"; player: number }
  | { type: "bottom"; player: number; iids: string[] }
  | { type: "pass"; player: number }
  | { type: "playLand"; player: number; iid: string }
  | { type: "tapForMana"; player: number; iid: string; color: ManaColor }
  | { type: "cast"; player: number; iid: string; x?: number; targets?: Target[] }
  | { type: "declareAttackers"; player: number; attacks: Attack[] }
  | { type: "declareBlockers"; player: number; blocks: Block[] }
  | { type: "discard"; player: number; iids: string[] }
  | { type: "concede"; player: number }
  // Outils manuels pour les cartes dont l'effet n'est pas encore programmé.
  | { type: "manualLife"; player: number; target: number; delta: number }
  | { type: "manualMove"; player: number; iid: string; to: ManualZone }
  | { type: "manualCounter"; player: number; iid: string; counter: string; delta: number }
  | { type: "manualTap"; player: number; iid: string }
  | { type: "manualDraw"; player: number }
  | { type: "manualShuffle"; player: number };

export interface DeckInput {
  name: string;
  commanders: string[];
  cards: { name: string; count: number }[];
}

export interface PlayerSetup {
  name: string;
  deck: DeckInput;
}
