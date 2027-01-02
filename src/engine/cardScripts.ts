// Description des capacités des cartes : sorts, capacités activées, déclenchées, effets continus.
// Deux sources : un « compilateur » qui reconnaît les textes de règles courants (fetchlands,
// équipements, seigneurs…), et des scripts écrits à la main (dossier cards/).
import type { Card, CardDb } from "../shared/cards.ts";
import type { CardInstance, GameState, ManaColor, StackItem, Target } from "./types.ts";
import type { TargetSpec } from "./targets.ts";

export interface EffectCtx {
  state: GameState;
  db: CardDb;
  item: StackItem;
  /** Permanent source (peut avoir quitté le champ de bataille). */
  source?: CardInstance;
  controller: number;
  targets: Target[];
  x: number;
}

export interface AbilityCost {
  tap?: boolean;
  mana?: string;
  life?: number;
  /** Payer {E} (Unstable Amulet). */
  energy?: number;
  sacrificeSelf?: boolean;
  /** Mettre ce permanent au-dessous de la bibliothèque de son propriétaire (Timestream Navigator). */
  bottomSelf?: boolean;
  /** Renvoyer ce permanent dans la main de son propriétaire (Shigeki, Jukai Visionary). */
  returnSelf?: boolean;
  /** Variation de loyauté (planeswalkers) : +1, -3… */
  loyalty?: number;
  removeCounters?: { kind: string; n: number };
  /** Mettre des marqueurs sur ce permanent (coût : Devoted Druid, un marqueur -1/-1). */
  putCounter?: { kind: string; n: number };
  /** Sacrifier d'autres permanents. */
  sacrifice?: { n: number; /** « Sacrifiez X… » : au moins n, autant qu'on veut (item.data.costChoices donne X). */ any?: boolean; label: string; filter(db: CardDb, state: GameState, inst: CardInstance, source?: CardInstance): boolean; /** Les permanents choisis reviennent en main au lieu d'être sacrifiés (ninjutsu). */ toHand?: boolean };
  /** Défausser des cartes. */
  discard?: number;
  /** Exiler la carte depuis le cimetière (capacités jouées depuis le cimetière). */
  exileSelf?: boolean;
  /** Défausser toute sa main (Tarrian's Journal). */
  discardHand?: boolean;
  /** Défausser cette carte (cyclage). */
  discardSelf?: boolean;
  /** Retirer un marqueur (de la sorte de son choix) d'un permanent que l'on contrôle (Power Conduit) : le permanent est choisi comme un sacrifice. */
  removeCounterFrom?: { label: string; /** Seulement des marqueurs de cette sorte (Ghave : +1/+1). */ kind?: string; /** Retirer n marqueurs répartis entre les permanents choisis (Tekuthal). */ n?: number; filter?(db: CardDb, state: GameState, inst: CardInstance): boolean };
  /** Exiler des cartes de son cimetière (les plus anciennes). */
  exileFromGraveyard?: number;
  /** Les cartes exilées du cimetière doivent remplir cette condition (« exilez une carte Sylvin »). */
  exileFromGraveyardFilter?(db: CardDb, state: GameState, inst: CardInstance): boolean;
  /** Engager des permanents dégagés que l'on contrôle : créatures (Supportive Parents, convocation) ou artefacts (Urza, improvisation). */
  tapCreatures?: {
    n: number;
    label: string;
    filter(db: CardDb, state: GameState, inst: CardInstance, source?: CardInstance): boolean;
    /** Selle (saddle) : autant de créatures qu'on veut, de force totale au moins minPower (n est alors ignoré). */
    minPower?: number;
    /** « Engagez X… » : au moins n, autant qu'on veut. */
    any?: boolean;
  };
  /** Les cartes défaussées doivent remplir cette condition (« défaussez une carte de créature »). */
  discardFilter?(db: CardDb, state: GameState, inst: CardInstance): boolean;
}

/** Coût supplémentaire choisi au lancement d'un sort (sacrifice, carte exilée de la main). */
export interface AdditionalCost {
  label: string;
  zone: "battlefield" | "hand";
  /** Cartes de la main défaussées (au cimetière) au lieu d'être exilées. */
  discard?: boolean;
  /** Permanent engagé au lieu d'être sacrifié (Sephara). */
  tap?: boolean;
  /** Permanent renvoyé en main au lieu d'être sacrifié (Gush). */
  toHand?: boolean;
  /** Permanent exilé au lieu d'être sacrifié (« apercevoir et exiler » : Champion of the Path). */
  exile?: boolean;
  /** Nombre de cartes à choisir (1 par défaut). */
  count?: number;
  /** Sacrifier (champ de bataille) ou exiler (main). */
  filter(db: CardDb, state: GameState, inst: CardInstance, spell: CardInstance): boolean;
}

/**
 * « Jusqu'à N cibles » / « un nombre quelconque de cibles » d'une capacité : choisies quand la capacité est mise sur la pile
 * (avant de payer pour une capacité activée). Les cibles choisies sont dans `item.targets` ; `resolve` garde celles qui sont encore valides.
 */
export interface AnyAbilityTargets {
  spec: TargetSpec;
  /** Critère qui dépend de l'événement qui a déclenché la capacité (Colfenor : endurance inférieure à celle de la créature morte) ; remplace `spec` pour une capacité déclenchée. */
  specFor?(item: StackItem): TargetSpec;
  prompt: string;
  /** Nombre minimal de cibles (0 par défaut : « jusqu'à »). */
  min?: number | ((state: GameState, controller: number, source?: string, x?: number) => number);
  /** Nombre maximal de cibles (toutes les cibles possibles par défaut) ; une fonction quand il dépend de la partie (« pour chaque adversaire »). */
  max?: number | ((state: GameState, controller: number, source?: string, x?: number) => number);
  /** « Distribute N counters among any number of targets » : N ; la répartition (au moins 1 par cible) se fait en mettant la capacité sur la pile et arrive dans `item.data.amounts`, dans l'ordre de `item.targets`. */
  distribute?(state: GameState, controller: number, source?: string, x?: number): number;
  /** Si elle est fausse, la capacité n'a pas de cible obligatoire possible et est retirée de la pile (« target creature you control » sans créature). */
  precondition?(db: CardDb, state: GameState, controller: number, source?: string): boolean;
  /** Vérifie l'ensemble choisi (une cible par adversaire, valeur de mana totale…) ; renvoie la raison du refus, ou null. */
  check?(db: CardDb, state: GameState, iids: string[], controller: number, source?: string): string | null;
}

export interface ActivatedAbility {
  label: string;
  cost: AbilityCost;
  targets?: TargetSpec[];
  /** Nombre variable de cibles (« jusqu'à deux cibles »), choisies avant de payer. */
  anyTargets?: AnyAbilityTargets;
  /** Seulement quand on pourrait lancer un rituel. */
  sorcery?: boolean;
  /** Capacité de loyauté activable aussi à la vitesse d'un éphémère (Teferi, Master of Time ; The Wandering Emperor). */
  loyaltyInstant?(db: CardDb, state: GameState, inst: CardInstance): boolean;
  /** Zone d'où la capacité s'active (champ de bataille par défaut). */
  zone?: "battlefield" | "graveyard" | "hand" | "exile" | "command";
  oncePerTurn?: boolean;
  /** Épuisement (exhaust) : une seule activation tant que la carte reste sur le champ de bataille. */
  exhaust?: boolean;
  /** Capacité de mana : se résout tout de suite, sans passer par la pile. */
  isMana?: boolean;
  /** Action spéciale (complot) : se résout tout de suite, sans passer par la pile. */
  immediate?: boolean;
  /** Coût qui dépend de la carte (encore {X}…) ; remplace `cost`. */
  costFor?(db: CardDb, state: GameState, inst: CardInstance): AbilityCost;
  /** « N'importe quel joueur peut activer cette capacité » (Xantcha). */
  anyPlayer?: boolean;
  /** Copie une capacité activée ou déclenchée sur la pile (Lithoform Engine) : on garde la main pour y répondre. */
  copiesAbility?: boolean;
  /** Condition d'activation : renvoie la raison du refus, ou null. */
  restriction?(db: CardDb, state: GameState, inst: CardInstance): string | null;
  /** Vérifie les choix de coût par rapport aux cibles (Kozilek, the Great Distortion : la carte défaussée a la valeur de mana du sort ciblé) ; renvoie la raison du refus, ou null. */
  checkCost?(db: CardDb, state: GameState, inst: CardInstance, targets: Target[], costMv: number[], choices?: string[]): string | null;
  /** Vérifie les cibles par rapport à X (Geth : valeur de mana égale à X) ; renvoie la raison du refus, ou null. */
  checkTargets?(db: CardDb, state: GameState, inst: CardInstance, targets: Target[], x: number): string | null;
  resolve(ctx: EffectCtx): void;
}

export function costOf(db: CardDb, state: GameState, ab: ActivatedAbility, inst: CardInstance): AbilityCost {
  const cost = ab.costFor ? ab.costFor(db, state, inst) : ab.cost;
  return costHook ? costHook(db, state, inst, cost, ab) : cost;
}

/** Modification des coûts d'activation par d'autres permanents (Training Grounds, Biomancer's Familiar, Zirda). */
let costHook: ((db: CardDb, state: GameState, inst: CardInstance, cost: AbilityCost, ab: ActivatedAbility) => AbilityCost) | null = null;
export function setActivationCostHook(hook: typeof costHook) {
  costHook = hook;
}

export type EventKind =
  /** Capacité réflexive (« quand tu le fais ») : la capacité de la même carte dont la clé est `from` se déclenche ; ses cibles se choisissent alors. */
  | "reflexive"
  | "etb"
  | "dies"
  | "leaves"
  | "attacks"
  | "cast"
  | "upkeep"
  | "endStep"
  | "landfall"
  | "tapped"
  | "combatDamagePlayer"
  | "draw"
  /** Une source inflige des blessures (iid = source, target = permanent blessé, player = joueur blessé). */
  | "damage"
  /** Un permanent devient la cible d'un sort ou d'une capacité (iid = cible, item = élément de la pile). */
  | "targeted"
  /** Un marqueur de savoir est ajouté sur une saga (amount = nombre de marqueurs). */
  | "lore"
  /** Les attaquants sont déclarés (iids = attaquants). */
  | "attackersDeclared"
  | "beginCombat"
  /** Une carte est exilée (from = zone d'origine, player = propriétaire). */
  | "exiled"
  /** Une carte est mise dans un cimetière (player = propriétaire). */
  | "toGraveyard"
  /** Un joueur fouille sa bibliothèque. */
  | "search"
  /** Une créature bloque (iid = bloqueur). */
  | "blocks"
  /** Une capacité activée (non de mana) est mise sur la pile (item = élément de la pile). */
  | "activated"
  /** Une carte quitte le cimetière de son propriétaire (iid, player = propriétaire, to = zone d'arrivée). */
  | "graveyardLeft"
  /** Un permanent se dégage (iid). */
  | "untapped"
  /** Étape de dégagement d'un joueur : amount = nombre de permanents qu'il a dégagés. */
  | "untapStep"
  /** Des marqueurs sont mis sur un permanent (iid, amount, from = type de marqueur). */
  | "counters"
  /** Une créature fusionne (mutation) : iid = créature résultante. */
  | "mutates"
  /** Une créature attaquante n'est pas bloquée (iid = attaquant), une fois les bloqueurs déclarés. */
  | "unblocked"
  /** Début de l'étape de pioche (player = joueur actif). */
  | "drawStep"
  /** Un joueur joue un terrain (iid = le terrain, player = le joueur). */
  | "landPlayed"
  /** Début de la première phase principale (player = joueur actif). */
  | "mainPhase"
  /** Début de la deuxième phase principale (player = joueur actif). */
  | "secondMain"
  /** L'Anneau tente un joueur (player). */
  | "ringTempts"
  /** Un joueur gagne un affrontement (player). */
  | "clashWon"
  /** Un sort d'éphémère ou de rituel est copié (player = contrôleur de la copie, item = la copie) : magie (magecraft). */
  | "spellCopied"
  /** Un joueur met des cartes de sa bibliothèque dans son cimetière (player, amount, iids). */
  | "milled"
  /** Un joueur perd des points de vie (player, amount). */
  | "lifeLost"
  /** Un permanent se dégage, par n'importe quel effet (iid, player = son contrôleur). */
  | "permanentUntapped"
  /** Un joueur crée un jeton (iid = le jeton, player = son contrôleur) : Mirkwood Bats. */
  | "tokenCreated"
  /** Un joueur sacrifie un permanent (iid, snapshot, player = son contrôleur) : Mirkwood Bats. */
  | "sacrificed"
  /** Salle (Room) : une porte vient d'être déverrouillée (iid = la Salle, amount = 0 pour la première porte, 1 pour la seconde, player = qui la déverrouille). */
  | "unlock"
  /** Un joueur crée un ou plusieurs jetons d'un coup (iids, player) : « un ou plusieurs jetons arrivent » (Mister Fantastic). */
  | "tokensCreated"
  /** Un permanent est engagé pour du mana (iid, player) : Forbidden Orchard. */
  | "manaTapped"
  /** Un joueur gagne des points de vie (player, amount) : South Wind Avatar. */
  | "lifeGained"
  /** Un marqueur de temps est retiré d'une carte suspendue en exil (iid). */
  | "timeRemoved"
  /** Un joueur prolifère (player). */
  | "proliferated"
  /** Une créature a exploré (iid, player = son contrôleur, amount = 1 si la carte révélée était un terrain). */
  | "explored";

export interface GameEvent {
  kind: EventKind;
  /** Carte concernée (créature qui meurt, sort lancé, terrain qui arrive…). */
  iid?: string;
  player?: number;
  /** Instantané de la carte au moment de l'événement (utile si elle a disparu). */
  snapshot?: CardInstance;
  amount?: number;
  defender?: number;
  /** Permanent blessé (événement damage). */
  target?: string;
  /** Contrôleur de la source (damage) ou de l'élément qui cible (targeted). */
  controller?: number;
  /** Identifiant de l'élément de la pile (targeted). */
  item?: string;
  iids?: string[];
  from?: string;
  /** Du mana de Trésor a servi à lancer ce sort. */
  treasure?: boolean;
  /** Du mana de Barracks of the Thousand a servi à lancer ce sort. */
  barracks?: boolean;
  /** Du mana de Tecutlan a servi à lancer ce sort (découverte). */
  discover?: boolean;
  /** Nombre de manas produits par des créatures et dépensés pour lancer ce sort (Inga and Esika). */
  creatureMana?: number;
  /** La capacité activée est une capacité de loyauté (événement activated). */
  loyalty?: boolean;
  /** Blessures de combat (événement damage). */
  combat?: boolean;
  /** Première carte piochée à l'étape de pioche (événement draw : Orcish Bowmasters). */
  firstInDrawStep?: boolean;
}

export interface TriggeredAbility {
  label: string;
  event: EventKind;
  /** La capacité se déclenche-t-elle pour cet événement ? */
  condition(db: CardDb, state: GameState, self: CardInstance, event: GameEvent): boolean;
  targets?: TargetSpec[];
  /** Nombre variable de cibles (« jusqu'à une cible », « n'importe quel nombre de cibles »), choisies en mettant la capacité sur la pile. */
  anyTargets?: AnyAbilityTargets;
  /** Capacité à modes (« choose one ») : le mode (et ses cibles) se choisit quand la capacité est mise sur la pile ; `resolve` lit `item.data.mode`. */
  modes?: {
    name: string;
    /** Cibles du mode ; une fonction pour des cibles qui dépendent de l'événement (« une créature que ce joueur contrôle »). */
    targets?: TargetSpec[] | ((item: StackItem) => TargetSpec[]);
    /** « Any number of target … » (Kairi) : autant de cibles que voulu, choisies en mettant la capacité sur la pile ; `check` refuse un ensemble (valeur de mana totale). */
    anyTargets?: { spec: TargetSpec; prompt: string; check?(db: CardDb, state: GameState, iids: string[]): string | null };
  }[];
  /**
   * Nombre de modes à choisir (par défaut exactement un) : « choose up to one » = 0 à 1, « choose two » = 2, « one or more » = 1 à n,
   * « any number » = 0 à n, « one or both » = 1 à 2. Les modes choisis sont dans `item.data.modes` (ordre imprimé),
   * leurs cibles mises bout à bout dans `targets` (voir `modeTargets`).
   */
  modeCount?: { min: number; max: number; /** Nombres de modes permis, s'ils ne se suivent pas (« you may choose two » : 0 ou 2). */ sizes?: number[] };
  /** Vérifie les cibles ensemble (Shadrix Silverquill : chaque mode cible un joueur différent). */
  checkTargets?(db: CardDb, state: GameState, targets: Target[]): string | null;
  /** « Up to one target » : les cibles sont facultatives (aucune, ou toutes). */
  upTo?: boolean;
  /** « Choose one that hasn't been chosen this turn » : les modes déjà choisis ce tour-ci pour cet objet ne sont plus proposés. */
  modeOncePerTurn?: boolean;
  /** Se déclenche aussi quand la carte elle-même vient de quitter le champ de bataille. */
  fromGraveyard?: boolean;
  resolve(ctx: EffectCtx & { event: GameEvent }): void;
}

export interface StaticAbility {
  label: string;
  appliesTo(db: CardDb, state: GameState, self: CardInstance, other: CardInstance): boolean;
  /** Bonus fixe, ou calculé (self = la source de l'effet, other = le permanent concerné). */
  power?: number | ((db: CardDb, state: GameState, self: CardInstance, other: CardInstance) => number);
  toughness?: number | ((db: CardDb, state: GameState, self: CardInstance, other: CardInstance) => number);
  keywords?: string[] | ((db: CardDb, state: GameState, self: CardInstance, other: CardInstance) => string[]);
  /** Capacités activées données aux permanents (ou cartes) concernés. */
  activated?: ActivatedAbility[];
  /** Capacités déclenchées données aux permanents concernés. */
  triggered?: TriggeredAbility[];
  /** Les permanents concernés ont « {T} : Ajoutez un mana de la couleur de votre choix ». */
  manaAny?: boolean;
  /** Les permanents concernés ont « {T} : ajoutez un mana de la couleur de votre choix, à dépenser seulement pour lancer un sort de créature » (Inga and Esika). */
  manaCreatureOnly?: boolean;
  /** Les permanents concernés ont « {T} : Ajoutez {G} » (Brightcap Badger : Champignons et Saprolings). */
  manaColor?: ManaColor;
  /** Les permanents concernés ont « {T} : Ajoutez {C}{C}. À dépenser seulement pour des coûts qui contiennent {X} » (Nexos). */
  manaXOnly?: number;
  /** Les cartes concernées peuvent être lancées comme si elles avaient le flash. */
  flash?: boolean;
  /** Les cartes concernées peuvent être lancées depuis le dessus de la bibliothèque. */
  castFromTop?: boolean;
  /** Les terrains concernés peuvent être joués depuis le dessus de la bibliothèque / le cimetière. */
  landFromTop?: boolean;
  landFromGraveyard?: boolean;
  /** Ward {N} donné aux permanents concernés. */
  ward?: number;
  /** « Ward—Payez N points de vie » donné aux permanents concernés. */
  wardLife?: number;
}

export interface CostReduction {
  label: string;
  amount(db: CardDb, state: GameState, self: CardInstance, spell: CardInstance): number;
  /** S'applique aussi aux sorts des adversaires (Urza's Incubator). */
  global?: boolean;
  /** Éminence : s'applique aussi depuis la zone de commandement. */
  eminence?: boolean;
  /** Réduction de mana coloré (Morophon) : couleurs retirées du coût. */
  colored?(db: CardDb, state: GameState, self: CardInstance, spell: CardInstance): ManaColor[];
}

/** Façon alternative de lancer un sort (surcharge, évocation…). */
export interface AltCost {
  /** Cibles choisies au lancement, en nombre variable (comme SpellScript.anyTargets). */
  anyTargets?: TargetSpec;
  askTargets?(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, ctx?: CastCtx): boolean;
  key: string;
  label: string;
  cost: string;
  targets: TargetSpec[];
  /** Vérifie les cibles ensemble (Quandrix Command : les cartes visées sont dans le cimetière du joueur visé). */
  checkTargets?(db: CardDb, state: GameState, targets: Target[], x: number): string | null;
  /** Effet propre à ce mode (aventure) ; sinon celui du sort. */
  resolve?(ctx: EffectCtx): void;
  /** Ce mode se lance à la vitesse d'un éphémère. */
  instant?: boolean | ((db: CardDb, state: GameState, player: number) => boolean);
  /** Évasion : nombre d'autres cartes de son cimetière à exiler (choisies au lancement). */
  escape?: number;
  /** Aventure : la carte part en exil et la créature pourra être lancée de là. */
  adventure?: boolean;
  /** Le mode est-il possible (main seulement, « descendu »…) ? */
  available?(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean;
  additional?: AdditionalCost;
  /** Points de vie payés en plus (ou à la place) du coût de mana (Snuff Out, Bolas's Citadel). */
  life?: number;
  /** Suite (aftermath) : ce mode se lance seulement depuis le cimetière, puis la carte est exilée. */
  fromGraveyard?: boolean;
  /** Rappel (retrace) : lancé depuis le cimetière en défaussant un terrain, la carte y retourne ensuite. */
  retrace?: boolean;
}

/** Sort à modes : l'interface propose une liste de modes à cocher ; chaque combinaison permise est un mode de lancement. */
export interface ModalInfo {
  modes: string[];
  min: number;
  max: number;
  repeat: boolean;
  /** Combinaisons de modes permises (indices triés) et le mode de lancement qui les lance (absent = lancement normal). */
  entries: { combo: number[]; key?: string }[];
}

/** Mode de lancement correspondant aux modes cochés (indices, dans n'importe quel ordre), ou null si la combinaison est interdite. */
export function modalCastKey(modal: ModalInfo, picked: number[]): { key?: string } | null {
  const sorted = [...picked].sort((a, b) => a - b).join();
  const e = modal.entries.find((en) => [...en.combo].sort((a, b) => a - b).join() === sorted);
  return e ? { key: e.key } : null;
}

/** Le sort à modes limité aux combinaisons permises maintenant (« les deux si tu contrôles un commandant »). */
export function availableModal(modal: ModalInfo, altKeys: string[]): ModalInfo {
  const entries = modal.entries.filter((e) => !e.key || altKeys.includes(e.key));
  const sizes = entries.map((e) => e.combo.length);
  return { ...modal, entries, min: Math.min(...sizes), max: Math.max(...sizes) };
}

/** Ce que `askTargets` doit conserver pour relancer le sort une fois les cibles choisies. */
export interface CastCtx {
  mode?: string;
  costChoices: string[];
  phyLife: number;
}

export interface SpellScript {
  targets: TargetSpec[];
  alt?: AltCost[];
  /** Sort à modes (voir ModalInfo). */
  modal?: ModalInfo;
  /** Coût supplémentaire obligatoire (Deadly Dispute). */
  additional?: AdditionalCost;
  /** « En coût supplémentaire, vous pouvez sacrifier autant de … que vous voulez » (Plumb the Forbidden) : item.data.sacrificed = leur nombre. */
  sacrificeAny?: { label: string; /** Engager des permanents dégagés au lieu de les sacrifier (Burn at the Stake). */ tap?: boolean; filter(db: CardDb, state: GameState, inst: CardInstance): boolean };
  /** Coût supplémentaire « payer X points de vie » : X est choisi au lancement (Toxic Deluge). */
  lifeX?: boolean;
  /**
   * « N cibles au choix » (Fire Covenant : n'importe quel nombre de créatures ciblées) : chaque cible doit respecter ce critère.
   * Les cibles se choisissent avant de payer : `askTargets` pose la question et renvoie true ; une fois les cibles connues,
   * la réponse relance `castSpell` avec `state.castPlan` (cibles + données copiées dans item.data). Sans question, le sort se lance sans cible.
   */
  anyTargets?: TargetSpec;
  askTargets?(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, ctx?: CastCtx): boolean;
  /** Coût supplémentaire « blight X » (Soul Immolation) : X est choisi au lancement, puis X marqueurs -1/-1 sont mis sur la créature choisie en coût supplémentaire (additional) ; X ne dépasse pas la plus grande endurance de tes créatures. */
  blightX?: boolean;
  /** Coût de mana du sort lancé normalement, s'il diffère du coût imprimé (sorts à options payantes : Spree). */
  baseCost?: string;
  /** Exil facultatif de cartes de la main au lancement : chacune réduit le coût (March of Swirling Mist). */
  exileHand?: { each: number; label: string; filter(db: CardDb, state: GameState, inst: CardInstance): boolean };
  /** Coût supplémentaire facultatif : retirer des marqueurs +1/+1 de créatures que l'on contrôle ; chacun réduit le coût générique de `each` (Hierophant Bio-Titan). */
  counterCost?: { each: number };
  /** Restriction de lancement (« ne lancez ce sort que pendant… »). */
  castable?(db: CardDb, state: GameState, player: number): boolean;
  /** Delve : chaque carte exilée de son cimetière paie {1} (le joueur choisit les cartes au lancement). */
  delve?: boolean;
  /** Vérifie les cibles par rapport à X (Blue Sun's Twilight) ; renvoie la raison du refus, ou null. */
  checkTargets?(db: CardDb, state: GameState, targets: Target[], x: number): string | null;
  /** Valeur maximale de X (Open the Way : le nombre de joueurs). */
  maxX?(state: GameState): number;
  /**
   * Remplacement de l'arrivée d'un sort de permanent (Mox Diamond) : renvoie true si le script s'en charge
   * (il appellera ensuite finishPermanentSpell).
   */
  enterInstead?(ctx: EffectCtx): boolean;
  summary: string;
  resolve(ctx: EffectCtx): void;
}

export interface EtbRules {
  tapped?: boolean;
  /** Shockland : payer 2 PV ou arriver engagé. */
  shock?: boolean;
  /** Arrive engagé sauf si cette condition est remplie. */
  untappedIf?: (db: CardDb, state: GameState, controller: number) => boolean;
  /** Marqueurs +1/+1 à l'arrivée. */
  counters?: (db: CardDb, state: GameState, inst: CardInstance, x: number) => number;
  /** « En arrivant, choisissez un type de créature. » */
  chooseType?: boolean;
  /** « En arrivant, choisissez un type de carte. » (Serra's Emissary) */
  chooseCardType?: boolean;
  /** Saga : nombre de chapitres. */
  saga?: number;
  /** « Cette créature arrive préparée » (Emeritus of Abundance). */
  prepared?: boolean;
  /** « En arrivant, vous pouvez révéler une carte de ce type de votre main, sinon il arrive engagé » (Foreboding Ruins). */
  reveal?: string[];
  /** « Vous pouvez évoquer (behold) un Jace » : en contrôler un ou en révéler un de sa main, sinon il arrive engagé (Theorist's Sanctum). */
  behold?: string;
  /** Marqueurs (autres que +1/+1) posés à l'arrivée (Saprazzan Skerry : deux marqueurs d'épuisement). */
  withCounters?: Record<string, number>;
}

/** Effet d'une aura sur la créature enchantée (stateBased.ts : syncHostEffects). */
export interface HostEffect {
  /** La créature enchantée devient un artefact Véhicule (Swift Reconfiguration). */
  vehicle?: boolean;
  /** La créature enchantée est provoquée (par le contrôleur de l'aura). */
  goad?: boolean;
  /** La créature enchantée devient ceci (type, force/endurance de base, couleurs, capacités). */
  animated?: NonNullable<CardInstance["animated"]>;
  /** La créature enchantée perd toutes ses autres capacités. */
  loseAbilities?: boolean;
  /** Le permanent enchanté est un terrain Forêt incolore (Song of the Dryads). */
  forestLand?: boolean;
}

export interface CardScript {
  spell?: SpellScript;
  activated: ActivatedAbility[];
  triggered: TriggeredAbility[];
  statics: StaticAbility[];
  costReductions: CostReduction[];
  etb: EtbRules;
  /** Réduction de son propre coût (affinité…). */
  selfReduction?: (db: CardDb, state: GameState, player: number, inst: CardInstance) => number;
  /** Mana coloré retiré de son propre coût (Even the Score : {U}{U}{U} de moins). */
  selfColored?: (db: CardDb, state: GameState, player: number, inst: CardInstance) => ManaColor[];
  /** « As this Equipment becomes attached to a creature » (Psychic Paper) : appelé chaque fois qu'il est attaché à un nouveau permanent, quelle que soit la façon. */
  attached?: (db: CardDb, state: GameState, inst: CardInstance, host: CardInstance) => void;
  /** La créature vient d'être retournée face visible (Hooded Hydra : cinq marqueurs). */
  turnedUp?: (db: CardDb, state: GameState, inst: CardInstance) => void;
  /** Effets d'une aura sur la créature enchantée, synchronisés à chaque vérification des états (provocation, devient une créature…). */
  hostEffect?: HostEffect;
  /** Le texte de la carte est-il entièrement géré ? (sinon l'interface le signale) */
  complete: boolean;
}

/** Scripts écrits à la main, ajoutés par les fichiers du dossier cards/. */
const HAND: Record<string, Partial<CardScript>> = {};

export function defineCard(name: string, script: Partial<CardScript>) {
  HAND[name] = script;
}

type Compiler = (card: Card) => Partial<CardScript>;
let compiler: Compiler = () => ({});

export function setCompiler(c: Compiler) {
  compiler = c;
}

const cache = new Map<string, CardScript>();

export function scriptFor(db: CardDb, card: Card): CardScript {
  void db;
  const key = card.name;
  const hit = cache.get(key);
  if (hit) return hit;
  const compiled = compiler(card);
  const hand = HAND[card.name] ?? {};
  const merged: CardScript = {
    spell: hand.spell ?? compiled.spell,
    activated: [...(compiled.activated ?? []), ...(hand.activated ?? [])],
    triggered: [...(compiled.triggered ?? []), ...(hand.triggered ?? [])],
    statics: [...(compiled.statics ?? []), ...(hand.statics ?? [])],
    costReductions: [...(compiled.costReductions ?? []), ...(hand.costReductions ?? [])],
    etb: { ...(compiled.etb ?? {}), ...(hand.etb ?? {}) },
    selfReduction: hand.selfReduction ?? compiled.selfReduction,
    selfColored: hand.selfColored ?? compiled.selfColored,
    turnedUp: hand.turnedUp ?? compiled.turnedUp,
    attached: hand.attached,
    hostEffect: hand.hostEffect ?? compiled.hostEffect,
    complete: hand.complete ?? compiled.complete ?? false,
  };
  // Un script écrit à la main remplace entièrement la partie correspondante s'il le demande.
  if (hand.activated && (hand as { replaceActivated?: boolean }).replaceActivated) merged.activated = hand.activated;
  cache.set(key, merged);
  return merged;
}

/** Réponses aux choix (oui/non, modes, permanents) demandés par les scripts. */
export type ChoiceHandler = (
  db: CardDb,
  state: GameState,
  player: number,
  answer: { yes?: boolean; mode?: number; iids?: string[] },
  data: Record<string, unknown>,
) => void;

const CHOICES: Record<string, ChoiceHandler> = {};

export function defineChoice(key: string, handler: ChoiceHandler) {
  // Deux cartes qui réutiliseraient la même clé s'écraseraient sans bruit (Scrap Trawler et Myr Retriever ne
  // rendaient plus rien en main à cause d'un « toHand » redéfini pour les permanents).
  if (CHOICES[key]) throw new Error(`Choix « ${key} » défini deux fois.`);
  CHOICES[key] = handler;
}

export function choiceHandler(key: string): ChoiceHandler | undefined {
  return CHOICES[key];
}

/** Capacités liées à un mot-clé (cascade…), désignées par "@nom" sur la pile. */
const KEYWORD_ABILITIES: Record<string, TriggeredAbility> = {};

export function defineKeywordAbility(name: string, ability: TriggeredAbility) {
  KEYWORD_ABILITIES[name] = ability;
}

export function keywordAbility(name: string): TriggeredAbility | undefined {
  return KEYWORD_ABILITIES[name];
}

/** Capacités déclenchées d'un emblème (« Whenever you cast a spell, draw a card ») : le moteur les met sur la pile pour chaque joueur qui a l'emblème. */
export interface EmblemTrigger {
  label: string;
  event: EventKind;
  condition(db: CardDb, state: GameState, player: number, event: GameEvent): boolean;
  targets?: TargetSpec[];
  resolve(ctx: EffectCtx & { event: GameEvent }): void;
}
const EMBLEM_TRIGGERS: Record<string, EmblemTrigger> = {};
export function defineEmblemTrigger(name: string, def: EmblemTrigger) {
  EMBLEM_TRIGGERS[name] = def;
  KEYWORD_ABILITIES[`emblem_${name}`] = { label: def.label, event: def.event, condition: () => false, targets: def.targets, resolve: def.resolve };
}
export function emblemTriggers(): [string, EmblemTrigger][] {
  return Object.entries(EMBLEM_TRIGGERS);
}

/** Effets continus d'un emblème sur les permanents de son propriétaire (Elspeth, Sun's Champion). */
export interface EmblemStatic {
  appliesTo(db: CardDb, state: GameState, player: number, other: CardInstance): boolean;
  power?: number;
  toughness?: number;
  keywords?: string[];
  /** Ward {N} donné (emblème de Teferi Akosa of Zhalfir). */
  ward?: number;
}
const EMBLEM_STATICS: Record<string, EmblemStatic> = {};
export function defineEmblemStatic(name: string, def: EmblemStatic) {
  EMBLEM_STATICS[name] = def;
}
export function emblemStatic(name: string): EmblemStatic | undefined {
  return EMBLEM_STATICS[name];
}

/** Capacités activées données par un emblème (Koth) aux permanents de son propriétaire, désignées par "@emblem:nom". */
const EMBLEM_ABILITIES: Record<string, { appliesTo(db: CardDb, state: GameState, inst: CardInstance): boolean; ability: ActivatedAbility }> = {};

export function defineEmblemAbility(name: string, def: { appliesTo(db: CardDb, state: GameState, inst: CardInstance): boolean; ability: ActivatedAbility }) {
  EMBLEM_ABILITIES[name] = def;
}

export function emblemAbility(name: string) {
  return EMBLEM_ABILITIES[name];
}

export function hasHandScript(name: string): boolean {
  return name in HAND;
}

export function clearScriptCache() {
  cache.clear();
}
