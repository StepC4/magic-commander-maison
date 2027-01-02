import type { LoopOffer, LoopWatch } from "./loop.ts";
// Types du moteur de règles. L'état de partie est un simple objet JSON :
// on peut le copier, l'enregistrer ou l'envoyer sur le réseau.

import type { Format } from "../shared/deckValidation.ts";
import type { Card } from "../shared/cards.ts";
import type { GameEvent } from "./cardScripts.ts";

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
  /** Numéro du tour où cette carte a été défaussée (Mayhem). */
  discardedTurn?: number;
  /** Rang de cette défausse parmi celles de son propriétaire ce tour-ci (1 = la première : Rielle, the Everwise). */
  discardOrdinal?: number;
  /** Grafted Exoskeleton : dernier permanent auquel il était attaché. */
  graftedOn?: string;
  /** Emblème de Tyvar Kell : ce sort d'Elfe a la célérité jusqu'à la fin de ce tour. */
  tyvarHaste?: number;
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
  /** Force et endurance de base fixées jusqu'à la fin du tour (Mirror Entity). */
  baseXY?: number;
  /** Druid Class (niveau 3) : force et endurance égales au nombre de terrains de son contrôleur. */
  landsPT?: boolean;
  /** Endurance de base fixée durablement (Tree of Perdition). */
  baseToughness?: number;
  /** Artificial Evolution : types de créature remplacés dans le texte et la ligne de types (ancien → nouveau). */
  typeSwaps?: [string, string][];
  /** Vraska, Betrayal's Sting : le permanent devient un artefact Trésor (il perd ses autres types et capacités). */
  typeOverride?: string;
  /** Song of the Dryads : ce permanent est un terrain Forêt incolore (synchronisé par syncHostEffects). */
  songForest?: boolean;
  /** Swift Reconfiguration : le permanent est un artefact Véhicule (créature seulement s'il est piloté). */
  vehicle?: boolean;
  isCommander: boolean;
  isToken: boolean;
  /** Pour un jeton : ses caractéristiques (il n'existe pas dans la base de cartes). */
  token?: Card;
  /** Équipement ou aura : le permanent auquel il est attaché. */
  attachedTo?: string;
  /** Talion : nombre choisi à l'arrivée. */
  chosenNumber?: number;
  /** Sower of Discord : les deux joueurs choisis à l'arrivée. */
  chosenPlayers?: number[];
  /** Force et endurance de base fixées jusqu'à la fin du tour (Flatline). */
  basePT?: [number, number];
  /** Rebond : joueur qui pourra relancer la carte à son prochain entretien (Ojer Pakpatiq). */
  rebound?: number;
  /** Paradigme (Improvisation Capstone) : joueur qui peut lancer une copie de cette carte exilée à chacune de ses premières phases principales. */
  paradigm?: number;
  /** Adarkar Valkyrie, Together Forever : si elle meurt ce tour-ci, la carte revient (champ de bataille ou main). */
  deathReturn?: { turn: number; to: "battlefield" | "hand"; controller: number };
  /** Serra Paragon : sort ou terrain joué depuis le cimetière grâce à elle (sur la pile), puis capacité gagnée par le permanent. */
  paragonCast?: boolean;
  paragon?: boolean;
  /** Serra's Emissary : type de carte choisi à l'arrivée. */
  chosenCardType?: string;
  /** Écho : joueur dont le coût d'écho a déjà été traité pour ce permanent. */
  echoPaid?: number;
  /** Mots-clés gagnés jusqu'à la fin du tour. */
  grants: string[];
  /** Nombre de fois qu'une capacité a été activée ce tour (par clé). */
  activations: Record<string, number>;
  /** Le sort a été lancé pour son coût d'évocation, etc. */
  castMode?: string;
  /** Type de créature choisi en arrivant (Cavern of Souls, Herald's Horn…). */
  chosenType?: string;
  /** Défaussée avec la folie : en exil, en attente d'être lancée. */
  madness?: boolean;
  /** Thief of Existence : a gagné « quand il quitte le champ de bataille, un adversaire pioche ». */
  thiefGift?: boolean;
  /** Cartes chiffrées sur cette créature (Whispering Madness). */
  encoded?: string[];
  /** Boucliers de régénération jusqu'à la fin du tour. */
  regen?: number;
  /** Exilée « jusqu'à ce que » ce permanent quitte le champ de bataille. */
  exiledBy?: string;
  /** Hors phase tant que ce permanent reste en jeu (Out of Time). */
  phasedBy?: string;
  /** Affaire résolue (Case of the Locked Hothouse). */
  solved?: boolean;
  /** Tour où Carpet of Flowers a déjà ajouté du mana. */
  carpetTurn?: number;
  /** Capacité d'épuisement (exhaust) déjà activée. */
  exhausted?: boolean;
  /** Devenu une Île tant que ce permanent reste sur le champ de bataille (Tide Shaper). */
  tideIsland?: string;
  /** Sacrifiée au début de la prochaine étape de fin (encore…). */
  sacrificeAtEnd?: boolean;
  /** Doit attaquer ce joueur ce tour-ci si elle le peut. */
  mustAttack?: number;
  /** Carte en exil (ou ailleurs) qu'un joueur peut jouer : aventure, Laelia, Expensive Taste, complot… */
  playable?: Playable;
  /** Créatures qui ont convoqué ce sort (Lethal Scheme). */
  convoked?: { turn: number; iids: string[] };
  /** Épuisée : ne se dégagera pas lors de la prochaine étape de dégagement. */
  exerted?: boolean;
  /** Exilée au lieu de mourir ce tour-ci (Anger of the Gods). */
  exileIfDies?: boolean;
  /** Devenue une créature jusqu'à la fin du tour (terrain animé, Firdoch Core). */
  /** Tour où la carte est arrivée depuis la main par ninjutsu (Thousand-Faced Shadow). */
  ninjaTurn?: number;
  animated?: { power: number; toughness: number; type: string; keywords: string[]; colors?: Card["colors"]; lasting?: boolean; artifact?: boolean; untilTurnOf?: number; onlyCreature?: boolean };
  /** Contrôlée tant que ce permanent reste en jeu (Opportunistic Dragon). */
  stolenBy?: string;
  /** A perdu toutes ses capacités. */
  suppressed?: boolean;
  /** Exhumée : exilée si elle quitte le champ de bataille. */
  unearthed?: boolean;
  monstrous?: boolean;
  /** Provoquée par ce joueur (jusqu'à son prochain tour). */
  goadedBy?: number;
  /** Promise of Loyalty : joueurs que la créature ne peut pas attaquer tant qu'elle a un marqueur serment. */
  vowTo?: number[];
  /** Kodama of the East Tree : mise sur le champ de bataille par sa capacité. */
  viaKodama?: boolean;
  /** Ne peut pas attaquer ces joueurs ce combat-ci (Chaos Dragon). */
  cantAttack?: number[];
  /** Mots-clés gardés jusqu'au prochain tour d'un joueur (salle du trône). */
  lasting?: { until: number; keywords: string[]; boost?: [number, number] };
  /** Summon: Primal Odin, chapitre II : blesser un joueur au combat lui fait perdre la partie. */
  zantetsuken?: boolean;
  /** Valeur de X payée pour lancer ce permanent. */
  castX?: number;
  /** Tour où le permanent est arrivé sur le champ de bataille. */
  enteredTurn?: number;
  /** Salle (Room) : portes déverrouillées [première moitié, seconde moitié] ; absent = selon la moitié lancée. */
  doors?: [boolean, boolean];
  /** The Mind Stone : « harnaché » (capacité ∞ active). */
  harnessed?: boolean;
  /** Contrôle pris jusqu'à la fin du tour : joueur qui reprend le permanent au nettoyage (Swooping Pteranodon). */
  borrowedFrom?: number;
  /** Cartes liées à ce permanent (exilées par Keen-Eyed Curator, Agatha's Soul Cauldron…). */
  linked?: string[];
  /** Terrain « earthbend » : revient sur le champ de bataille s'il meurt ou est exilé. */
  earthbent?: boolean;
  /** Couleur choisie en arrivant (Utopia Sprawl, Painter's Servant). */
  chosenColor?: ManaColor;
  /** Copie d'un autre permanent (Phyrexian Metamorph) : ses caractéristiques. */
  copied?: Card;
  /** Face cachée (métamorphose, manifestation) : une créature 2/2 sans nom. `cost` = coût pour la retourner face visible (absent = impossible). */
  faceDown?: { cost?: string; /** Dissimulation (cloak) : ward {2}. */ ward?: number };
  /** En attente du choix de ce qu'elle copie (ne meurt pas encore comme 0/0). */
  copyPending?: boolean;
  /** Carte double jouée par sa face arrière (terrain). */
  backFace?: boolean;
  /** Carte en train d'être lancée comme son aventure (calcul du coût) : elle a déjà les caractéristiques de l'aventure. */
  adventureCasting?: boolean;
  /** Dernier tour où la créature a attaqué. */
  attackedTurn?: number;
  /** A perdu ses capacités tant que ce permanent reste en jeu (The Wondrous Wasp, Tishana's Tidebinder). */
  suppressedBy?: string;
  /** Permanent dont dépend `animated` (Kenrith's Transformation) : l'effet prend fin quand il part. */
  animatedBy?: string;
  /** Devenu créature par un effet continu (Living Plane, Starfield of Nyx) : retiré dès que l'effet cesse (game/stateBased.ts). */
  worldAnimated?: boolean;
  /** Nom de carte choisi en arrivant (Phyrexian Revoker). */
  chosenName?: string;
  /** Psychic Paper : nom et type de créature choisis (portés par l'équipement), recopiés sur la créature équipée (psychicName, psychicType : game/stateBased.ts). */
  psychic?: { name: string; type: string };
  /** Permanent auquel on l'a vu attaché pour la dernière fois (« As this Equipment becomes attached » : CardScript.attached, game/stateBased.ts). */
  attachSeen?: string;
  psychicName?: string;
  psychicType?: string;
  /** Mana dépensé pour lancer ce sort, par couleur (Vibrance). */
  manaSpent?: Partial<Record<ManaColor, number>>;
  /** Du mana d'Opal Palace a servi à lancer ce commandant : il arrive avec des marqueurs +1/+1 en plus. */
  palaceSpent?: boolean;
  /** Ne se dégagera pas lors de la prochaine étape de dégagement de son contrôleur (Frostwalk Bastion). */
  frozen?: boolean;
  /** Contrôlée tant que ce permanent reste engagé (Vedalken Shackles). */
  heldBy?: string;
  /** En train d'être exilé pour revenir aussitôt (un commandant reste en exil au lieu d'aller dans la zone de commandement). */
  flickering?: boolean;
  /** Niveau d'une Classe (1 à l'arrivée). */
  classLevel?: number;
  /** Exilée par Palace Jailer : revient quand un adversaire de ce joueur devient le monarque. */
  jailedBy?: number;
  /** Carte présagée (exilée face cachée) : tour où elle l'a été. */
  foretoldTurn?: number;
  /** Suspendue (exilée avec des marqueurs de temps) par ce joueur. */
  suspendedBy?: number;
  /** Créature appariée (Soulbond). */
  pairedWith?: string;
  /** Cartes fusionnées sous cette créature (mutation), de haut en bas sans la carte du dessus. */
  mutatedUnder?: string[];
  /** Carte du dessus d'une créature fusionnée (mutation), si ce n'est pas la carte d'origine. */
  mutatedTop?: string;
  /** Carte fusionnée sous cette créature (mutation) : elle attend en exil, cachée. */
  mergedInto?: string;
  /** Noms des cartes fusionnées sous cette créature (et de la carte d'origine si une autre est dessus). */
  mutatedNames?: string[];
  /** Revenu comme enchantement non-créature (Enduring Vitality). */
  enchantmentOnly?: boolean;
  /** Blessures à prévenir ce tour-ci (Cautery Sliver). */
  prevent?: number;
  /** Arrivée sur le champ de bataille en résolvant un sort lancé (The One Ring : « si vous l'avez lancé »). */
  wasCast?: boolean;
  /** Aura « Enchant player » (Curse of Opulence, Grievous Wound) : le joueur enchanté. */
  enchantedPlayer?: number;
  /** Provoquée pour le reste de la partie (Jon Irenicus) : la provocation ne prend pas fin. */
  goadForever?: boolean;
  /** « Cette créature ne peut pas être sacrifiée » (Jon Irenicus). */
  noSacrifice?: boolean;
  /** Contrôle pris jusqu'à la fin du tour : le contrôleur à qui elle revient au nettoyage. */
  eotControl?: number;
  /** Carte transformable retournée sur sa face arrière (convertir : Blitzwing). */
  transformed?: boolean;
  /** Bataille : joueur qui la protège (lui seul la défend, il ne peut pas l'attaquer). */
  protector?: number;
  /** Siège vaincu (dernier marqueur défense retiré) : sa capacité « exilez-le, puis lancez-le transformé » est en route. */
  defeated?: boolean;
  /** Lancé pour son coût d'imminence (pas une créature tant qu'il a des marqueurs « temps »). */
  impending?: boolean;
  /** Lancé avec l'octroi : une aura tant qu'il est attaché. */
  bestowed?: boolean;
  /** Revenu comme artefact (Tom, Bert et William) : ce n'est plus une créature. */
  artifactOnly?: boolean;
  /** Préparé : la copie du sort de préparation peut être lancée. */
  prepared?: boolean;
  /** Valakut Exploration qui a exilé cette carte. */
  valakutBy?: string;
  /** Zone d'où ce sort a été lancé (Apex of Power, Increasing Vengeance). */
  castFrom?: ZoneName;
  /** Biomancer's Familiar : tour pendant lequel sa prochaine adaptation ignore ses marqueurs +1/+1. */
  adaptFresh?: number;
  /** Tour où la carte a été mise dans un cimetière depuis le champ de bataille (Thrilling Encore). */
  diedTurn?: number;
  /** Types de créature gagnés durablement (Master Biomancer : Mutant). */
  extraTypes?: string[];
  /** Couleurs gagnées durablement (Grave Betrayal : noire en plus). */
  extraColors?: string[];
  /** Nim Deathmantle : la créature équipée est un Zombie noir (retiré dès qu'elle n'est plus équipée). */
  nimZombie?: boolean;
  /** Effets d'une aura synchronisés sur cette créature (provocation, devient une créature, perd ses capacités). */
  auraGoad?: boolean;
  /** Immortal Obligation : joueur à qui la créature (avec un marqueur de devoir) doit obéir. */
  dutyBy?: number;
  auraBan?: number[];
  auraAnimated?: boolean;
  auraSuppressed?: boolean;
  /**
   * Contrôle pris « tant que » une source reste en jeu : Mind Flayer, Sower of Temptation, Dragonlord Silumgar (source = créature)
   * ou Control Magic, Treachery (source = aura attachée à ce permanent).
   * `whileControlled` : l'effet prend fin quand le preneur ne contrôle plus la source (Mind Flayer, Silumgar) ;
   * sinon il suffit que la source reste en jeu (Sower of Temptation).
   */
  controlSource?: { iid: string; player: number; aura?: boolean; whileControlled?: boolean };
  /** Sacrifié au début de la prochaine étape de nettoyage (Necromancy lancée hors du rythme d'un rituel). */
  sacrificeAtCleanup?: boolean;
  /** Lancé à un moment où l'on n'aurait pas pu lancer un rituel (Necromancy). */
  offTiming?: boolean;
  /** Merchant Raiders : ne se dégage pas tant que ce joueur contrôle la source. */
  heldTapped?: { source: string; player: number };
  /** Kitesail Larcenist : devenu un Trésor tant que `by` reste sur le champ de bataille (`previous` : la copie d'avant). */
  treasured?: { by: string; previous?: import("../shared/cards.ts").Card };
  /** Sort lancé par Torrential Gearhulk : exilé à la place d'aller au cimetière. */
  exileInstead?: boolean;
}

export interface Playable {
  player: number;
  /** Valgavoth : jouable pendant son tour tant qu'il est en jeu ; un sort se paie en points de vie (sa valeur de mana). */
  byLife?: string;
  /** Jouable seulement pendant un tour où son contrôleur a attaqué avec un jeton (Neyali, Suns' Vanguard). */
  tokenAttack?: boolean;
  /** Dernier tour où la carte est jouable (sans limite si absent). */
  until?: number;
  /** Jouable seulement à partir de ce tour (complot). */
  fromTurn?: number;
  /** Lancée sans payer son coût de mana. */
  free?: boolean;
  /** Seulement à la vitesse d'un rituel. */
  sorcery?: boolean;
  /** Aventure : seulement la créature. */
  creatureOnly?: boolean;
  /** Seulement des sorts (pas de terrain) : Apex of Power, Vance's Blasting Cannons. */
  spellOnly?: boolean;
  /** Coût de mana à payer à la place du coût imprimé (soulevé : {2}). */
  cost?: string;
  /** Du mana de n'importe quel type peut payer ce sort (Hostage Taker). */
  anyMana?: boolean;
  /** Le mana incolore se dépense comme du mana de n'importe quelle couleur (Abstruse Appropriation). */
  colorlessAsAny?: boolean;
  /** The Tomb of Aclazotz : la créature arrive avec un marqueur de finalité et c'est un Vampire en plus. */
  tomb?: boolean;
  /** Intrepid Paleontologist : la créature arrive avec un marqueur de finalité ; jouable tant que la source (`via`) reste sur le champ de bataille. */
  finality?: boolean;
  via?: string;
}

/** Mana qui ne peut servir qu'à certains sorts (Sliver Hive, Cavern of Souls). */
export interface RestrictedMana {
  color: ManaColor;
  n: number;
  /** "sliver" ou "type:<Type>" (sort de créature de ce type). */
  only: string;
  /** Klauth : ce mana n'est pas perdu tant que ce tour (numéro) dure. */
  keepTurn?: number;
}

export interface Player {
  /** Zenith Chronicler : sorts multicolores lancés ce tour-ci. */
  multicolorCast?: { turn: number; n: number };
  /** Overmaster, Mistrise Village : le prochain sort (any) ou éphémère/rituel lancé ce tour ne peut pas être contrecarré. */
  nextUncounterable?: { turn: number; any: boolean };
  /** Pirates qui ont infligé des blessures de combat à ce joueur ce tour-ci (Admiral Beckett Brass). */
  pirateHits?: { turn: number; iids: string[] };
  /** Great Train Heist : adversaires visés (un Trésor à chaque blessure de combat d'une créature de ce joueur). */
  heist?: { turn: number; targets: number[] };
  /** Flare of Fortitude : le total de points de vie ne peut pas changer ce tour-ci. */
  lifeLockTurn?: number;
  /** Avacyn : blessures des sources de ces couleurs prévenues ce tour-ci. */
  preventColors?: { turn: number; colors: string[] };
  /** Mana de la réserve venu de sources neige, par couleur (pour payer {S}). */
  snowPool?: Partial<Record<ManaColor, number>>;
  /** Tour où un permanent de ce joueur a quitté le champ de bataille (révolte). */
  leftTurn?: number;
  /** Summoner's Pact : coûts à payer à la prochaine entretien. */
  pacts?: number;
  /** Raison d'une défaite imposée par une carte (Summoner's Pact). */
  lostReason?: string;
  /** Ne peut pas lancer de sorts non-créature jusqu'au prochain tour de ce joueur (Hope of Ghirapur). */
  noncreatureLock?: number;
  /** Saving Grace : ce tour-ci, les blessures à ce joueur et à ses permanents vont à cette créature. */
  grace?: { turn: number; iid: string };
  /** Avatar's Wrath : ne peut lancer de sorts que depuis sa main avant ce tour. */
  handOnly?: number;
  id: number;
  name: string;
  life: number;
  /** Points de vie au début de la partie (Shadow of Mortality). */
  startLife?: number;
  poison: number;
  /** Marqueurs de radiation (Struggle for Project Purity). */
  rad?: number;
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
  /** Terrains supplémentaires autorisés ce tour. */
  extraLands: number;
  /** Muldrotha : types de permanents déjà joués depuis le cimetière ce tour-ci. */
  muldrotha?: { turn: number; types: string[] };
  /** Blessures hors combat infligées par ses sources rouges ce tour-ci (Temple of Power). */
  redNoncombat?: { turn: number; n: number };
  /** Sorts lancés ce tour. */
  spellsCast: number;
  /** Valeur de mana totale des sorts lancés ce tour (Call Forth the Tempest). */
  castMv?: { turn: number; total: number };
  /** Tour du dernier sort non-Phyrexian lancé (Phyrexian Censor). */
  nonPhyrexianCast?: number;
  /** Osteomancer Adept : tour pendant lequel les créatures du cimetière peuvent être lancées en fourrageant. */
  forageTurn?: number;
  /** Marqueurs d'expérience (Otharri). */
  experience?: number;
  /** Tour où un de ses Gredins a infligé des blessures de combat à un joueur (rôde). */
  rogueHit?: number;
  /** Mana réservé à certains sorts. */
  restricted: RestrictedMana[];
  /** Mana de Path of Ancestry en réserve (regard 1 si dépensé pour une créature du type du commandant). */
  ancestry?: number;
  /** Teferi's Protection : protection contre tout jusqu'à son prochain tour. */
  protectedUntilNextTurn?: boolean;
  /** Emblèmes (ex. "chandra"). */
  emblems?: string[];
  /** Points de vie gagnés ce tour-ci (Haliya, Ocelot Pride). */
  lifeGained?: { turn: number; n: number };
  /** Dernier tour où ce joueur a créé un jeton (Idol of Oblivion). */
  tokenTurn?: number;
  /** Dernier tour où un artefact est arrivé sous son contrôle (Sentinel Sarah Lyons). */
  artifactTurn?: number;
  /** Tour jusqu'à la fin duquel ce joueur a la défense talismanique (The Needs of the Many). */
  hexproofTurn?: number;
  /** Tour pendant lequel toutes les blessures à ce joueur sont prévenues (The Needs of the Many). */
  preventTurn?: number;
  /** Tour où Basri Ket (−2) a été utilisé : les créatures non-jetons qui attaquent créent des Soldats. */
  soldierTurn?: number;
  /** Bénédiction de la cité (Ascend) : permanente. */
  blessing?: boolean;
  /** Sorts non-créature lancés ce tour-ci (Esper Sentinel). */
  noncreatureCast?: { turn: number; n: number };
  /** Sorts lancés depuis l'exil ce tour-ci (Wild-Magic Sorcerer). */
  exileCast?: { turn: number; n: number };
  /** Yidris, Maelstrom Wielder : tour où les sorts lancés depuis la main de ce joueur gagnent la cascade (events.ts). */
  cascadeTurn?: number;
  /** Dernier tour où Spider-Verse a copié un sort pour ce joueur (une fois par tour). */
  spiderTurn?: number;
  /** Sorts de créature lancés ce tour (Shadow in the Warp : le premier coûte {2} de moins). */
  creatureCast?: { turn: number; n: number };
  /** Sorts de créature Humain lancés ce tour (Torgal, A Fine Hound). */
  humanCast?: { turn: number; n: number };
  /** Salle actuelle dans l'Undercity (initiative). */
  undercity?: number;
  /** Dernier tour où ce joueur est « descendu » (carte de permanent mise dans son cimetière). */
  descended?: number;
  /** Mana de Trésor encore dans la réserve. */
  treasureMana?: number;
  /** Mana de Biophagus encore dans la réserve : une créature payée avec arrive avec un marqueur +1/+1 de plus. */
  growMana?: number;
  /** Mana de Barracks of the Thousand encore dans la réserve. */
  barracksMana?: number;
  /** Mana de Tecutlan restant dans la réserve. */
  tecutlanMana?: number;
  /** Mana d'Opal Palace encore dans la réserve : dépensé pour lancer le commandant, il arrive avec des marqueurs en plus. */
  palaceMana?: number;
  /** Abundance : la pioche en cours reste une vraie pioche (le joueur a refusé de la remplacer). */
  abundanceSkip?: boolean;
  /** Sea Gate Restoration : plus de taille maximale de main. */
  noMaxHand?: boolean;
  /** Archway of Innovation : tour où le prochain sort a l'improvisation (consommé au lancement). */
  improviseTurn?: number;
  /** Alchemist's Refuge : tour pendant lequel ce joueur peut lancer ses sorts comme s'ils avaient le flash. */
  flashTurn?: number;
  /** Quicken : tour pendant lequel le prochain rituel a le flash (consommé au lancement). */
  quickenTurn?: number;
  /** Progenitor's Icon : types dont le prochain sort a le flash ce tour-ci. */
  flashType?: { turn: number; types: string[] };
  /** Galvanic Iteration : nombre de copies du prochain éphémère ou rituel ce tour-ci. */
  copyNext?: { turn: number; n: number };
  /** Season of the Bold : dernier tour pendant lequel chaque sort lancé inflige 2 blessures (une entrée par exemplaire). */
  boldUntil?: number[];
  /** Joueurs attaqués pendant son dernier tour (Weathered Sentinels). */
  attackedLastTurn?: number[];
  /** Arena of Glory : la prochaine créature lancée ce tour gagne la célérité. */
  hasteMana?: boolean;
  /** Urabrask : tour pendant lequel la prochaine pioche est remplacée par un exil jouable. */
  urabraskDraw?: number;
  /** Marqueurs d'énergie. */
  energy?: number;
  /** Saheeli : le prochain sort lancé ce tour-ci a l'affinité pour les artefacts. */
  affinityTurn?: number;
  /** World War Hulk, chapitre I : le prochain sort de créature rouge ou verte de ce tour peut être lancé sans payer son coût de mana. */
  hulkFree?: { turn: number };
  /** Emblème de Daretti : les artefacts mis au cimetière reviennent à l'étape de fin. */
  darettiEmblem?: boolean;
  /** Le joueur a le bénéfice de la cité (Ascension : dix permanents ou plus ; pour le reste de la partie). */
  citysBlessing?: boolean;
  /** Dernier tour où ce joueur a activé une capacité de loyauté (The Chain Veil). */
  loyaltyTurn?: number;
  /** Manas produits par des créatures et encore dans la réserve (Inga and Esika). */
  creatureMana?: number;
  /** Teferi, Time Raveler : ses rituels se lancent comme avec le flash jusqu'à son prochain tour. */
  sorceryFlash?: boolean;
  /** Passe sa prochaine phase de combat (Stonehorn Dignitary). */
  skipCombat?: number;
  /** Salle actuelle dans un donjon (s'aventurer dans le donjon). */
  dungeonRoom?: number;
  /** Donjon en cours : "mine", "tomb" ou "madmage". */
  dungeon?: string;
  /** Donjons terminés. */
  dungeonsDone?: number;
  /** Identifiants des cartes piochées ce tour (Sylvan Library). */
  drawnIids?: string[];
  /** Types de créature qui ont blessé un joueur en combat ce tour-ci (rôde : Hunting Velociraptor). */
  combatTypes?: { turn: number; types: string[] };
  /** Cartes piochées ce tour (Faerie Mastermind). */
  drawnThisTurn?: number;
  /** Cartes de ce joueur mises dans son cimetière (de n'importe où) pendant ce tour (Fraying Sanity). */
  gyThisTurn?: { turn: number; n: number };
  /** Cosmic Intervention : tour pendant lequel ses permanents vont en exil au lieu du cimetière. */
  cosmicTurn?: number;
  /** Blessures à prévenir ce tour-ci (Cautery Sliver). */
  prevent?: number;
  /** Hall of Echoes : tour pendant lequel la règle des légendes ne s'applique pas à ses permanents. */
  noLegendRuleTurn?: number;
  /** Hullbreacher : tour où ce joueur a fait la première pioche de son étape de pioche. */
  drawStepTurn?: number;
  /** The One Ring : protection contre tout jusqu'à son prochain tour (sans bloquer son total de points de vie). */
  ringProtection?: boolean;
  /** Pact of Negation… : coûts à payer à la prochaine étape d'entretien (sinon le joueur perd). */
  pactCosts?: { name: string; cost: string }[];
  /** Points de vie perdus ce tour-ci (Blitzwing, Davros). */
  lifeLost?: { turn: number; n: number };
  /** L'Anneau : nombre de fois où l'Anneau a tenté ce joueur (niveau de ses capacités, 4 au plus). */
  ringLevel?: number;
  /** Le porteur de l'Anneau de ce joueur. */
  ringBearer?: string;
  /** Academy Loremaster : les sorts de ce joueur coûtent plus cher ce tour-ci. */
  spellTax?: { turn: number; n: number };
  /** Mana rouge de maîtrise du feu (firebending) : il reste dans la réserve jusqu'à la fin du combat. */
  combatMana?: number;
  /** Mana rouge de Birgi, God of Storytelling : il reste dans la réserve jusqu'à la fin du tour indiqué. */
  keptRed?: { turn: number; n: number };
  /** Klauth, Savage Ventmaw : mana (non restreint) qui reste dans la réserve jusqu'à la fin du tour. */
  keptMana?: { turn: number; mana: Partial<Record<ManaColor, number>> };
  /** Domri, Anarch of Bolas : les sorts de créature lancés ce tour-ci ne peuvent pas être contrecarrés. */
  creatureUncounterableTurn?: number;
  /** La prochaine pioche ne propose pas le dragage (The Necrobloom). */
  dredgeSkip?: boolean;
  /** Blessures reçues ce tour-ci (Spinerock Knoll). */
  damageTaken?: { turn: number; n: number };
  /** Sorts d'éphémère et de rituel lancés ce tour-ci (Urabrask). */
  instantSorceryCast?: { turn: number; n: number };
  /** Créatures mortes ce tour-ci sous le contrôle de ce joueur (Season of Loss). */
  creaturesDied?: { turn: number; n: number };
  /** Nombre de cartes défaussées par ce joueur ce tour-ci. */
  discardsThisTurn?: { turn: number; n: number };
  /** Inkshield : tour où les blessures de combat à ce joueur sont prévenues (un Encrier par blessure). */
  inkshield?: number;
  /** Cartes quittées leur cimetière ce tour-ci (Gau, Relic Retriever, Hardened Academic, Spirit of Resilience). */
  graveyardLeft?: { turn: number; n: number };
  /** Nombre de créatures qui ont attaqué lors de la dernière déclaration d'attaquants (Minas Tirith). */
  attackCount?: { turn: number; n: number };
  /** Dernier tour où ce joueur a attaqué avec un jeton (Neyali, Suns' Vanguard). */
  tokenAttackTurn?: number;
  /** Terrains arrivés sous son contrôle ce tour-ci (Smuggler's Share). */
  landsEntered?: { turn: number; n: number };
  /** Créatures arrivées sous son contrôle ce tour-ci, même si elles sont déjà reparties (Lictor, Gargoyle Flock). */
  creaturesEntered?: { turn: number; n: number };
  /** Vitesse (démarrez vos moteurs !) : 0 ou absente = pas de vitesse, 4 = vitesse maximale. */
  speed?: number;
  /** Dernier tour où la vitesse a augmenté. */
  speedTurn?: number;
  /** Gobelins arrivés sous son contrôle ce tour-ci (Hobgoblin Bandit Lord). */
  goblinsEntered?: { turn: number; n: number };
  /** Sorts lancés ce tour-ci dont le coût de mana contient {X} (Zimone, Infinite Analyst). */
  xSpellCast?: { turn: number; n: number };
  /** Irencrag Feat : ce joueur ne peut plus lancer de sort ce tour-ci une fois `n` sorts lancés. */
  castLimit?: { turn: number; n: number; /** Conduit of Worlds : la seule carte qu'on peut encore lancer (celle choisie). */ only?: string };
  /** Past in Flames, Will of the Jeskai : éphémères et rituels de son cimetière qui ont le flashback ce tour-ci. */
  flashbackGrant?: { turn: number; iids: string[] };
  /** The Great Work (chapitre III) : tour où il peut lancer les éphémères et rituels de n'importe quel cimetière. */
  anyGraveyardTurn?: number;
  /** Sorts lancés pendant la partie, par nom (Approach of the Second Sun). */
  castNames?: Record<string, number>;
}

/** Une cible : joueur, carte (permanent ou sort) ou capacité de la pile. */
export type Target = { kind: "player"; player: number } | { kind: "card"; iid: string } | { kind: "ability"; id: string };
/** Ce qui peut subir des blessures : un joueur ou une carte. */
export type DamageTarget = Exclude<Target, { kind: "ability" }>;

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
  /** Capacité déclenchée ou activée : clé de l'effet (ex. "Mulldrifter#t0"). */
  ability?: string;
  /** Permanent source d'une capacité. */
  source?: string;
  /** Données libres liées à l'événement déclencheur. */
  data?: Record<string, unknown>;
  /** Copie d'un sort (réplique, Reflections of Littjara) : pas de carte réelle. */
  copy?: boolean;
  /** Déclenchement en attente dont le joueur a déjà choisi l'ordre (603.3b). */
  ordered?: boolean;
}

export interface Attack {
  attacker: string;
  /** Joueur attaqué (ou contrôleur du planeswalker attaqué, ou protecteur de la bataille attaquée : c'est lui qui bloque). */
  defender: number;
  /** Planeswalker ou bataille attaqué, le cas échéant. */
  planeswalker?: string;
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
  /** Troll à deux têtes : joueurs actifs qui ont déjà déclaré leurs attaquants (chacun déclare les siens). */
  declaredBy?: number[];
  /** Mirri, Weatherlight Duelist : ces joueurs ne bloquent qu'avec une créature ce combat. */
  oneBlocker?: number[];
  /** Créatures ayant infligé des dégâts à l'étape d'initiative. */
  struckFirst: string[];
  /** Joueurs dont les blessures de combat sont prévenues pendant ce combat (Suppressor Skyguard). */
  shielded?: number[];
  /** Répartition des blessures choisie par le joueur pour une créature qui en blesse plusieurs (iid de la créature blessée ou "defender" → blessures), par iid de la source. */
  assigned?: Record<string, Record<string, number>>;
}

export type Pending =
  | { kind: "mulligan"; player: number }
  | { kind: "bottom"; player: number; count: number }
  | { kind: "declareAttackers"; player: number }
  | { kind: "declareBlockers"; player: number }
  | { kind: "discard"; player: number; count: number }
  /** Chercher des cartes (bibliothèque ou autre liste) et les déplacer. */
  | {
      kind: "search";
      player: number;
      prompt: string;
      options: string[];
      min: number;
      max: number;
      to: "hand" | "battlefield" | "graveyard" | "library-top" | "exile";
      tapped?: boolean;
      /** Marqueurs posés sur la carte mise en jeu (étourdissement…). */
      counters?: Record<string, number>;
      shuffle: boolean;
      reveal?: boolean;
      /** Recherche « une carte A et une carte B » : cartes admises par emplacement, une carte choisie par emplacement (Krosan Verge). */
      slots?: string[][];
      /** Choix à exécuter ensuite (Dance of the Tumbleweeds : le jeton compte le terrain trouvé). */
      then?: { key: string; data: Record<string, unknown> };
    }
  /** Choisir les cibles d'un sort lancé sans payer son coût (cascade…). */
  | { kind: "spellTargets"; player: number; iid: string; /** Mode de lancement choisi (sort à modes, lancement alternatif). */ mode?: string }
  /**
   * Lancer une carte pendant la résolution d'une capacité, en payant son coût (Conduit of Worlds) : réponse `cast` pour cette carte
   * (les capacités de mana restent permises : `tapForMana`), ou `choose` avec `yes: false` pour ne pas la lancer.
   */
  | { kind: "castNow"; player: number; iid: string; prompt: string }
  /** Choisir les cibles d'une capacité déclenchée avant de la mettre sur la pile. */
  | { kind: "triggerTargets"; player: number; item: StackItem }
  /** Ordonner ses propres déclenchements simultanés (603.3b) : réponse `choose` avec `order` = ids, le premier résout en premier. */
  | { kind: "orderTriggers"; player: number; items: StackItem[] }
  /** Choix oui/non (ex. payer 2 PV pour un shockland). */
  | { kind: "yesNo"; player: number; prompt: string; key: string; data: Record<string, unknown> }
  /** Choisir un mode parmi plusieurs. */
  | { kind: "chooseMode"; player: number; prompt: string; modes: string[]; key: string; data: Record<string, unknown> }
  /** Choisir des permanents à sacrifier (ou autres cartes) pour payer un coût ou un effet. */
  | { kind: "choosePermanents"; player: number; prompt: string; options: string[]; min: number; max: number; key: string; data: Record<string, unknown> }
  /**
   * Répartir les blessures de combat d'une créature entre plusieurs créatures (règles de Foundations : répartition libre) :
   * un attaquant bloqué par plusieurs créatures, ou un bloqueur qui bloque plusieurs attaquants (`blocking`).
   */
  | { kind: "assignDamage"; player: number; source: string; amount: number; recipients: string[]; blocking: boolean; trample: boolean; deathtouch: boolean; firstStrike: boolean };

export interface GameState {
  format: Format;
  /** « Choose one that hasn't been chosen this turn » (Monument to Endurance, Breeches) : modes déjà choisis, par objet et par capacité. */
  turnModes?: Record<string, { turn: number; modes: number[] }>;
  /**
   * Carte qu'on lance pendant la résolution d'une capacité (Conduit of Worlds) : elle se lance sans tenir compte du moment ni de sa zone.
   * `key` : choix appelé une fois le sort lancé (yes: true) ou refusé (yes: false).
   */
  resolutionCast?: { iid: string; player: number; turn: number; key?: string; data?: Record<string, unknown> };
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
  /** Sièges joués par l'ordinateur (IA locale). */
  ai?: number[];
  /** Rancune des IA : grudges[victime][coupable] = blessures reçues + permanents perdus à cause de ce joueur. */
  grudges?: Record<number, Record<number, number>>;
  /** Enregistrement des actions de l'étape en cours, pour détecter une boucle. */
  loopWatch?: LoopWatch;
  /** Boucle détectée que le joueur peut répéter. */
  loopOffer?: LoopOffer;
  /** Joueurs qui passent tout jusqu'au début de leur prochain tour (ils répondent encore aux choix obligatoires). */
  passUntilTurn?: number[];
  /** Joueurs qui veulent la main à leur prochaine priorité : ni arrêt automatique ni passe automatique d'ici là. */
  stopNext?: number[];
  /** Joueurs qui choisissent eux-mêmes l'ordre de leurs déclenchements simultanés (603.3b). */
  orderTriggers?: number[];
  /** Capacités déclenchées en attente d'être mises sur la pile. */
  triggers: StackItem[];
  /** Suite des choix en attente après un "pending" (file de continuations). */
  queue: Pending[];
  /** Événements pas encore traités (changements de zone, attaques…). */
  events: GameEvent[];
  /** Permanents « hors phase » (Teferi's Protection). */
  phased: string[];
  /** Fog : tour pendant lequel toutes les blessures de combat sont prévenues. */
  combatFog?: number;
  /** Everybody Lives! : ce tour-ci, personne ne perd de PV ni ne perd ou gagne la partie. */
  livesTurn?: number;
  /** Un coût est en train d'être payé (Library of Leng ne concerne que les défausses causées par un effet). */
  payingCost?: boolean;
  /** Equal Treatment : tour où toute blessure d'au moins 1 devient 2. */
  equalTreatment?: number;
  /** Joueur qui a l'initiative. */
  initiative?: number;
  /** Joueurs qui piochent une carte au début du prochain entretien (Mishra's Bauble, Urza's Bauble). */
  upkeepDraws?: number[];
  /** Effets retardés « au début de la prochaine étape de fin ». */
  delayed?: { key: string; controller: number; data: Record<string, unknown> }[];
  /** Effets retardés « au début du prochain entretien » (Arcane Denial). */
  upkeepDelayed?: { key: string; controller: number; data: Record<string, unknown> }[];
  /** Duskmantle Guildmage : jusqu'à la fin du tour, chaque carte mise dans le cimetière d'un adversaire de `controller` lui fait perdre 1 PV. */
  guildmageWatch?: { controller: number; turn: number; source: string }[];
  /** Permanents engagés lors de la dernière vérification (Mesmeric Orb : détecter les dégagements). */
  tappedMemo?: string[];
  /** Créatures non-jetons mortes ce tour-ci. */
  diedThisTurn?: number;
  /** Delve : sort dont le joueur vient de choisir les cartes à exiler (évite de le demander deux fois). */
  delveAsked?: string;
  /** Sort à cibles variables (Fire Covenant) : cibles et répartition choisies avant de payer, puis le lancement reprend avec elles. */
  castPlan?: { iid: string; targets: Target[]; data: Record<string, unknown> };
  /** Marqueurs retirés au lancement (Hierophant Bio-Titan) : sort dont les choix sont faits, marqueurs retirés par créature. */
  counterCostAsked?: { iid: string; picks: Record<string, number> };
  /** Arachnogenesis : jusqu'à la fin de ce tour, les blessures de combat des créatures qui ne sont pas des Araignées sont prévenues. */
  fogNonSpider?: number;
  /** Galadhrim Ambush : tour pendant lequel les créatures non-Elfes n'infligent pas de blessures de combat. */
  fogNonElf?: number;
  /** Phases de combat supplémentaires à jouer après la phase de combat en cours (Fear of Missing Out). */
  extraCombat?: number;
  /** Mystic Reflection : les prochaines créatures arrivant ce tour-ci sont des copies. */
  reflection?: { turn: number; card: import("../shared/cards.ts").Card; used?: boolean };
  /** Theoretical Duplication : joueurs qui copient les créatures adverses arrivant ce tour-ci. */
  dupWatch?: { turn: number; controller: number }[];
  /** Magus Lucea Kane : le prochain sort avec {X} ou la prochaine capacité avec {X} de ce joueur est copié, ce tour-ci. */
  xCopyWatch?: { turn: number; controller: number; source: string }[];
  /** Sundering Eruption : tour pendant lequel les créatures sans le vol ne peuvent pas bloquer. */
  noBlockGround?: number;
  /** Joueur qui est le monarque. */
  monarch?: number;
  /** Tours supplémentaires à jouer (joueurs, dans l'ordre). */
  extraTurns?: number[];
  /** All-Out Assault : phases de combat (suivies d'une phase principale) à insérer après la phase principale en cours. */
  extraAfterMain?: number;
  /** All-Out Assault lancé en phase principale 1 : le combat normal reste à venir après la phase principale supplémentaire. */
  regularCombatPending?: boolean;
  /** All-Out Assault : joueurs dont les créatures se dégagent à leur prochaine attaque ce tour-ci. */
  assaultUntap?: number[];
  /** Brutal Hordechief : ce joueur choisit les blocages adverses pendant ce tour. */
  blockDictator?: { player: number; turn: number };
  /** Effets « jusqu'à votre prochain tour » du deck Superfriends (Tamiyo) : prennent fin au début du tour de `until`. */
  sfEffects?: { kind: string; until: number; owner: number; iids?: string[] }[];
  /** Jace, Multiverse Architect : joueurs qui n'ont pas payé {2} ce tour-ci (leurs créatures ne peuvent pas attaquer les Jace de `owner`). */
  jaceBans?: { turn: number; attacker: number; owner: number }[];
  /** Mindslaver : `by` contrôle `target` pendant le prochain tour de `target` (turn = ce tour, une fois commencé). */
  mindslaver?: { by: number; target: number; turn?: number };
  /** Mana Drain : mana incolore ajouté au début de la prochaine phase principale de ce joueur. */
  mainPhaseMana?: { player: number; n: number }[];
  /** High Tide : tour où il s'applique et nombre d'exemplaires résolus (chaque Île engagée donne {U} de plus par exemplaire). */
  highTide?: { turn: number; n: number };
  /** Dernier tour où une créature (jeton compris) est morte (Barad-dûr). */
  creatureDiedTurn?: number;
  /** Maximum Carnage (chapitre I) : jusqu'au prochain tour de ces joueurs, chaque créature attaque un autre joueur qu'eux si elle le peut. */
  carnage?: number[];
  /** Cruel Entertainment : contrôles de tour en attente (comme Mindslaver), appliqués au prochain tour du joueur visé. */
  turnControls?: { by: number; target: number }[];
  /** Orzhov Advokist : les créatures de `attacker` ne peuvent pas attaquer `defender` (ni ses planeswalkers) jusqu'à son prochain tour. */
  attackBans?: { attacker: number; defender: number }[];
  /** Troll à deux têtes : les équipes (sièges). Points de vie et poison partagés, tours d'équipe. */
  teams?: number[][];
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
  | { type: "playLand"; player: number; iid: string; /** Carte modale double face : jouer la face arrière. */ back?: boolean }
  | { type: "tapForMana"; player: number; iid: string; color: ManaColor; mix?: Partial<Record<ManaColor, number>> }
  | { type: "cast"; player: number; iid: string; x?: number; targets?: Target[]; mode?: string; costChoices?: string[]; phyLife?: number }
  | { type: "activate"; player: number; iid: string; ability: number; x?: number; targets?: Target[]; costChoices?: string[]; color?: ManaColor; /** Les cibles d'un nombre variable de cibles sont déjà choisies (`targets`). */ targetsChosen?: boolean }
  /** Abandonne le lancement d'un sort en train de choisir ses cibles (rien n'est encore payé). */
  | { type: "cancelCast"; player: number }
  | { type: "choose"; player: number; iids?: string[]; yes?: boolean; mode?: number; targets?: Target[]; /** Ordre de résolution des déclenchements (ids). */ order?: string[] }
  | { type: "declareAttackers"; player: number; attacks: Attack[] }
  | { type: "declareBlockers"; player: number; blocks: Block[] }
  /** Répartition des blessures d'un attaquant bloqué par plusieurs créatures : iid du bloqueur (ou "defender" avec le piétinement) → blessures. */
  | { type: "assignDamage"; player: number; assign: Record<string, number> }
  | { type: "discard"; player: number; iids: string[] }
  | { type: "concede"; player: number }
  // Outils manuels pour les cartes dont l'effet n'est pas encore programmé.
  | { type: "manualLife"; player: number; target: number; delta: number }
  | { type: "manualMove"; player: number; iid: string; to: ManualZone }
  | { type: "manualCounter"; player: number; iid: string; counter: string; delta: number }
  | { type: "manualTap"; player: number; iid: string }
  | { type: "manualDraw"; player: number }
  | { type: "manualShuffle"; player: number }
  /** Outil manuel : créer un jeton connu (clé de knownTokens) sous le contrôle de `controller`. */
  | { type: "manualToken"; player: number; key: string; controller: number; count?: number }
  /** Outil manuel : créer un jeton copie d'une carte. */
  | { type: "manualCopy"; player: number; iid: string; controller: number; count?: number }
  /** Outil manuel : donner le contrôle d'un permanent à un joueur. */
  | { type: "manualControl"; player: number; iid: string; to: number }
  /** Outil manuel : retirer les blessures d'un permanent. */
  | { type: "manualHeal"; player: number; iid: string }
  /** Outil manuel : ajouter du mana à la réserve de `target`. */
  | { type: "manualMana"; player: number; target: number; color: ManaColor; amount: number }
  /** Répéter `times` fois la boucle que le moteur vient de détecter (voir loop.ts). */
  | { type: "repeatLoop"; player: number; times: number }
  /** Passer toutes les priorités jusqu'au début de son prochain tour (`on: false` pour annuler). */
  | { type: "passUntilMyTurn"; player: number; on: boolean }
  | { type: "stopAtNext"; player: number; on: boolean }
  /** Option : choisir soi-même l'ordre de ses déclenchements simultanés (`on: false` = ordre automatique). */
  | { type: "orderTriggersOption"; player: number; on: boolean };

export interface DeckInput {
  name: string;
  commanders: string[];
  cards: { name: string; count: number }[];
}

export interface PlayerSetup {
  name: string;
  deck: DeckInput;
  /** Joueur tenu par l'ordinateur (IA locale). */
  ai?: boolean;
  /** Troll à deux têtes : équipe du joueur (0 ou 1). */
  team?: number;
}
