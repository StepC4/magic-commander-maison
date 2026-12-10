import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "../db.ts";
import { lookupCard, type Card } from "../../shared/cards.ts";
import {
  activatedAbilities,
  additionalCost,
  landBack,
  landFaces,
  altModes,
  findAlt,
  applyAction,
  blockersFor,
  canAttack,
  canCastNow,
  canSeeTop,
  cannotActivate,
  castableFromTop,
  spellManaCost,
  commanderTax,
  manaSources,
  manaOptions,
  planAutoTap,
  planManaPayment,
  playableExile,
  playableLands,
  RuleError,
  whoMustAct,
  decider,
  planTapAll,
  hasAnyCounter,
} from "../../engine/game.ts";
import { cardData, isCreature, isLand, isPlaneswalker, power } from "../../engine/characteristics.ts";
import { costOf, scriptFor } from "../../engine/cardScripts.ts";
import { abilityOf } from "../../engine/events.ts";
import { isValidTarget, possibleTargets, type TargetSpec } from "../../engine/targets.ts";
import { parseCost } from "../../engine/mana.ts";
import { MAX_LOOP_REPEAT } from "../../engine/loop.ts";
import type { NetSession } from "../net/session.ts";
import { describeTarget, knownTokens, tokensForCard } from "../../engine/ops.ts";
import { STEP_LABELS, type Action, type Attack, type Block, type CardInstance, type GameState, type ManaColor, type ManualZone, type Target } from "../../engine/types.ts";
import { CardView } from "./CardView.tsx";
import { autoAction, passKey, passesUntilTurn } from "../../engine/autoPass.ts";
import { askAi } from "./aiClient.ts";
import { isActive, isOpponent, isTwoHeaded, sameTeam, teamName } from "../../engine/teams.ts";

interface Props {
  initial: GameState;
  /** Partie en réseau : chaque ordinateur ne montre que son joueur. */
  net?: NetSession;
  onQuit(): void;
}

/** Donjons : nom et nombre de salles. */
const DUNGEON_LABELS: Record<string, [string, number]> = { mine: ["Lost Mine of Phandelver", 7], tomb: ["Tomb of Annihilation", 5], madmage: ["Dungeon of the Mad Mage", 9] };

type Purpose = { what: "cast"; castMode?: string; costChoices?: string[] } | { what: "ability"; index: number; costChoices: string[] } | { what: "trigger" };

type Mode =
  | { kind: "idle" }
  | { kind: "x"; iid: string; value: number; purpose: Purpose }
  | { kind: "cost"; iid: string; index: number; n: number; zone: "battlefield" | "hand"; label: string; chosen: string[]; castMode?: string; forCast?: boolean; minPower?: number }
  | { kind: "target"; iid: string; x: number; specs: TargetSpec[]; chosen: Target[]; purpose: Purpose };

interface Menu {
  x: number;
  y: number;
  iid?: string;
  player?: number;
  /** Menu ouvert au clic gauche : centré, ne se ferme qu'avec ses boutons. */
  centered?: boolean;
}

/** Marqueurs proposés par l'outil manuel (en plus de ceux déjà posés sur la carte). */
const COMMON_COUNTERS = ["+1/+1", "-1/-1", "loyalty", "charge", "lore", "shield", "stun", "time"];
const COUNTER_LABEL: Record<string, string> = { loyalty: "loyauté", charge: "charge", lore: "histoire", shield: "bouclier", stun: "étourdissement", time: "temps" };

const COLOR_LABEL: Record<ManaColor, string> = { W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert", C: "Incolore" };
/** Pause avant de montrer un coup de l'ordinateur (sort, attaque, choix…), pour qu'on puisse le suivre. */
const AI_PAUSE_MS = 450;

export function GameBoard({ initial, net, onQuit }: Props) {
  const [history, setHistory] = useState<GameState[]>([initial]);
  const state = history[history.length - 1];
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [preview, setPreview] = useState<Card | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  /** Nombre d'activations d'affilée de la prochaine capacité (choisi dans le menu de la carte). */
  const [repeat, setRepeat] = useState(1);
  /** Répartition du mana entre les couleurs (Axebane Guardian). */
  const [mix, setMix] = useState<Partial<Record<ManaColor, number>>>({});
  /** Outils manuels : recherche de jeton, nombre de jetons, nom d'un autre marqueur. */
  const [tokenQuery, setTokenQuery] = useState("");
  const [tokenCount, setTokenCount] = useState(1);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [otherCounter, setOtherCounter] = useState("");
  /** Outils manuels : nombre de marqueurs ajoutés ou retirés à chaque clic, mana à ajouter. */
  const [counterQty, setCounterQty] = useState(1);
  const [manaQty, setManaQty] = useState(1);
  /** Boucle détectée : nombre de répétitions voulu, et boucle ignorée par le joueur. */
  const [loopTimes, setLoopTimes] = useState(10);
  const [loopDismissed, setLoopDismissed] = useState<string | null>(null);
  const [curtainFor, setCurtainFor] = useState<number | null>(null);
  const [useCurtain, setUseCurtain] = useState(true);
  const [autoPass, setAutoPass] = useState(true);
  const [autoMana, setAutoMana] = useState(true);
  /** Sièges joués par l'ordinateur. En réseau, c'est l'ordinateur de l'hôte qui les fait jouer. */
  const aiShown = initial.ai ?? [];
  const aiSeats = net?.role === "guest" ? [] : aiShown;
  const isAi = (p: number | null) => p !== null && aiShown.includes(p);
  /** L'ordinateur prend la décision de ce joueur : son siège, ou le siège qui contrôle son tour (Mindslaver, Cruel Entertainment). */
  const aiActs = (st: GameState, p: number | null) => p !== null && isAi(decider(st, p));
  const humans = initial.players.filter((p) => !aiShown.includes(p.id)).map((p) => p.id);
  const [seatView, setViewer] = useState<number>(() => {
    if (net) return net.seat;
    const first = whoMustAct(initial) ?? 0;
    return isAi(first) ? (humans[0] ?? first) : first;
  });
  // Mindslaver : pendant le tour contrôlé, on voit et on joue à la place du joueur visé.
  const viewer = net && state.mindslaver?.turn === state.turn && state.mindslaver.by === seatView ? state.mindslaver.target : seatView;
  const [notice, setNotice] = useState<string | null>(null);
  const guest = net?.role === "guest";
  const [attacks, setAttacks] = useState<Record<string, Attack>>({});
  // Cible d'attaque par défaut (clé « p:joueur » ou « pw:planeswalker »), appliquée aux nouveaux attaquants.
  const [defaultTarget, setDefaultTarget] = useState<string | null>(null);
  const [attackDetail, setAttackDetail] = useState(false);
  /** Nombre de créatures envoyées par clic sur une pile de jetons identiques. */
  const [stackBatch, setStackBatch] = useState(1);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [selectedBlocker, setSelectedBlocker] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [hoverStack, setHoverStack] = useState<string | null>(null);
  /** Carte survolée : ses vis-à-vis de combat (bloqueurs / attaquants) sont mis en évidence. */
  const [hoverCombat, setHoverCombat] = useState<string | null>(null);
  const [zoneView, setZoneView] = useState<{ player: number; zone: "graveyard" | "exile" | "library" } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const actor = whoMustAct(state);
  /** Le joueur affiché a demandé la main à sa prochaine priorité (bouton « Répondre à la prochaine occasion »). */
  const stopsNext = !!state.stopNext?.includes(seatView);

  // Changement de joueur : on affiche le rideau pour cacher la main.
  useEffect(() => {
    if (net || actor === null || actor === viewer) return;
    // L'IA joue sans prendre l'écran ; avec un seul humain, pas besoin de rideau.
    if (aiActs(state, actor)) return;
    if (useCurtain && humans.length > 1) setCurtainFor(actor);
    setViewer(actor);
    setMode({ kind: "idle" });
  }, [actor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setAttacks({});
    setDefaultTarget(null);
    setAttackDetail(false);
    setBlocks([]);
    setSelectedBlocker(null);
    setSelection([]);
  }, [state.pending]);

  // Outil de développement : permet aux tests visuels de préparer une situation de jeu.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __editGame?: (fn: (s: GameState) => void) => void }).__editGame = (fn) =>
      setHistory((h) => {
        const next = structuredClone(h[h.length - 1]);
        fn(next);
        return [...h, next];
      });
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight);
  }, [state.log.length]);

  // Dernier état connu, à jour même entre deux affichages (actions reçues du réseau).
  const latest = useRef(state);
  latest.current = state;
  const autoPassRef = useRef(autoPass);
  autoPassRef.current = autoPass;
  /** Passes déjà faites sur des capacités de la pile (passKey) : les capacités identiques suivantes passent d'elles-mêmes. */
  const passedRef = useRef(new Set<string>());

  /** Joue des actions sur l'état courant ; renvoie le message d'erreur éventuel. */
  const play = (actions: Action[]): string | null => {
    try {
      let s = latest.current;
      const passed = passedRef.current;
      if (passed.size > 2000) passed.clear();
      const remember = (a: Action) => {
        const key = a.type === "pass" ? passKey(s, a.player) : null;
        if (key) passed.add(key);
      };
      for (const a of actions) {
        remember(a);
        s = applyAction(db, s, a);
      }
      // Arrêts automatiques, « passer jusqu'à mon prochain tour » et capacités identiques à une capacité
      // sur laquelle le joueur vient de passer : on passe à la place des joueurs.
      let guard = 3000;
      const isAiSeat = (p: number) => aiActs(s, p);
      for (let a = autoAction(db, s, autoPassRef.current, isAiSeat, passed); a && guard-- > 0; a = autoAction(db, s, autoPassRef.current, isAiSeat, passed)) s = applyAction(db, s, a);
      latest.current = s;
      setHistory((h) => [...h.slice(-50), s]);
      return null;
    } catch (e) {
      return e instanceof RuleError ? e.message : String(e);
    }
  };

  const dispatch = (...actions: Action[]): boolean => {
    if (net && actions.some((a) => decider(latest.current, a.player) !== net.seat)) {
      setError("Ce joueur est contrôlé par un autre joueur ce tour-ci (Mindslaver).");
      return false;
    }
    if (net?.role === "guest") {
      // Invité : l'hôte applique les règles et renvoie la partie à jour.
      net.sendActions(actions);
      setError(null);
      return true;
    }
    const err = play(actions);
    setError(err);
    return err === null;
  };

  // IA locale : quand c'est à un siège de l'ordinateur d'agir, on lui demande son coup.
  /** Garde-fou : nombre d'actions de l'IA pendant le tour en cours. */
  const aiCount = useRef({ turn: -1, n: 0 });
  useEffect(() => {
    if (!aiSeats.length || state.winner !== null || actor === null || !aiActs(state, actor)) return;
    const asked = state;
    const player = actor;
    let cancelled = false;
    const askedAt = performance.now();
    const timer = setTimeout(async () => {
      const count = aiCount.current;
      if (count.turn !== asked.turn) aiCount.current = { turn: asked.turn, n: 0 };
      const tooMany = aiCount.current.n++ > 250;
      const { actions } = tooMany && !asked.pending ? { actions: [{ type: "pass", player } as Action] } : await askAi(asked, player, 1500);
      if (cancelled || latest.current !== asked) return;
      // Petite pause pour qu'on puisse suivre ce que fait l'ordinateur… sauf quand il passe simplement
      // (longues piles de déclenchements : rien à voir, on avance tout de suite).
      const wait = actions.length === 1 && actions[0].type === "pass" ? 0 : AI_PAUSE_MS - (performance.now() - askedAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (cancelled || latest.current !== asked) return;
      let err = actions.length ? play(actions) : "aucun coup trouvé";
      // L'IA s'est trompée : elle passe, pour ne jamais bloquer la partie.
      if (err && !asked.pending) err = play([{ type: "pass", player }]);
      if (err) setError(`${asked.players[player].name} (IA) : ${err}`);
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // Réseau, côté hôte : actions des invités, et envoi de chaque nouvel état.
  useEffect(() => {
    if (net?.role !== "host") return;
    net.setActionHandler((_seat, actions) => play(actions));
    net.actsFor = (seat, player) => decider(latest.current, player) === seat;
    const off = net.notice.on(setNotice);
    return () => {
      net.setActionHandler(null);
      off();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (net?.role === "host") net.publish(state);
  }, [state, net]);

  // Réseau, côté invité : on affiche ce que l'hôte envoie.
  useEffect(() => {
    if (net?.role !== "guest") return;
    if (net.lastState && net.lastState !== latest.current) setHistory([net.lastState]);
    const offs = [
      net.state.on((s) => {
        latest.current = s;
        setHistory([s]);
        setMode({ kind: "idle" });
        setMenu(null);
      }),
      net.error.on(setError),
      net.notice.on(setNotice),
      net.ended.on((reason) => setNotice(reason)),
    ];
    return () => offs.forEach((o) => o());
  }, [net]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);

  const undo = () => {
    if (guest) return;
    // On revient en arrière, sans doute pour répondre : on oublie les passes déjà faites.
    passedRef.current.clear();
    if (history.length > 1)
      setHistory((h) => {
        // Contre l'IA : on revient au dernier moment où c'était à un humain d'agir.
        let n = h.length - 1;
        while (n > 1 && aiActs(h[n - 1], whoMustAct(h[n - 1]))) n--;
        return h.slice(0, n);
      });
    setMode({ kind: "idle" });
    setMenu(null);
  };

  /** Heure du dernier appui sur Espace pris en compte. */
  const lastSpace = useRef(0);

  // Ctrl+Z : revenir en arrière.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
        return;
      }
      // M : engager tous ses permanents pour produire le maximum de mana.
      if (e.key.toLowerCase() === "m" && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const el = document.activeElement as HTMLElement | null;
        if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT")) return;
        e.preventDefault();
        tapAll();
        return;
      }
      // Espace : valide le bouton en surbrillance.
      // Ordre : rideau du changement de joueur, puis fenêtre ouverte, puis barre d'action.
      if (e.key === " " && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const el = document.activeElement as HTMLElement | null;
        if (el && (el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el.tagName === "INPUT" && !["number", "checkbox", "radio"].includes((el as HTMLInputElement).type)))) return;
        e.preventDefault(); // jamais de clic natif sur le bouton ou la case qui a le focus
        if (e.repeat) return;
        // Un seul appui à la fois : un double appui rapide ne doit pas passer deux étapes.
        const now = Date.now();
        if (now - lastSpace.current < 400) return;
        const visible = (b: HTMLElement) => b.offsetParent !== null || getComputedStyle(b).position === "fixed";
        const enabled = (sel: string) => [...document.querySelectorAll<HTMLButtonElement>(sel)].find((b) => !b.disabled && visible(b));
        let btn: HTMLButtonElement | undefined;
        if (document.querySelector(".curtain")) btn = enabled(".curtain button.primary");
        else if (document.querySelector(".modal-backdrop, .menu")) btn = enabled(".modal button.primary");
        else btn = enabled(".action-bar button.primary");
        if (!btn) return;
        lastSpace.current = now;
        if (el && el !== document.body) el.blur();
        btn.click();
      }
    };
    // La barre d'espace relâchée sur un bouton ne doit pas le cliquer une seconde fois.
    const onKeyUp = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (e.key === " " && el && (el.tagName === "BUTTON" || (el as HTMLInputElement).type === "checkbox")) e.preventDefault();
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  });

  /** Engage tous les permanents producteurs de mana du joueur (raccourci M). */
  function tapAll() {
    const plan = planTapAll(db, latest.current, viewer);
    if (!plan.length) {
      setError("Aucun permanent à engager pour du mana.");
      return;
    }
    dispatch(...plan.map((t): Action => ({ type: "tapForMana", player: viewer, iid: t.iid, color: t.color })));
  }

  const me = state.players[viewer];
  // Les autres joueurs ; en Troll à deux têtes, les deux adversaires d'abord (en haut), le coéquipier ensuite (à côté de moi).
  const opponents = state.players.filter((p) => p.id !== viewer).sort((a, b) => Number(sameTeam(state, a.id, viewer)) - Number(sameTeam(state, b.id, viewer)));
  /** Troll à deux têtes : le coéquipier a la priorité, et je peux jouer avec lui (sans passer à sa place). */
  const teamPriority = actor !== null && actor !== viewer && !state.pending && isTwoHeaded(state) && sameTeam(state, actor, viewer) && !aiActs(state, viewer);
  // Cibles d'attaque possibles : chaque adversaire en vie et chacun de ses planeswalkers.
  const attackChoices = (): Attack[] =>
    opponents
      .filter((o) => !o.lost && isOpponent(state, viewer, o.id))
      .flatMap((f) => [
        { attacker: "", defender: f.id },
        ...state.battlefield
          .map((i) => state.cards[i])
          .filter((c) => c && c.controller === f.id && isPlaneswalker(cardData(db, c)))
          .map((c) => ({ attacker: "", defender: f.id, planeswalker: c.iid })),
      ]);
  const attackKey = (a: Attack) => (a.planeswalker ? `pw:${a.planeswalker}` : `p:${a.defender}`);
  const defaultAttack = (): Attack => {
    const choices = attackChoices();
    return choices.find((c) => attackKey(c) === defaultTarget) ?? choices[0];
  };
  const attackLabel = (a: Attack) => (a.planeswalker ? `${state.cards[a.planeswalker]?.name ?? "planeswalker"} (${state.players[a.defender].name})` : state.players[a.defender].name);
  const lands = useMemo(() => new Set(playableLands(db, state, viewer)), [state, viewer]);
  const sources = useMemo(() => new Map(manaSources(db, state, viewer).map((s) => [s.iid, s.colors])), [state, viewer]);
  const pending = state.pending?.player === viewer ? state.pending : null;

  // ───── Lancer un sort ─────
  const tryCast = (iid: string, targets: Target[] = [], x = 0, castMode?: string, costChoices?: string[]) => {
    const plan = autoMana ? planAutoTap(db, state, viewer, iid, x, castMode) : [];
    const taps: Action[] = (plan ?? []).map((t) => ({ type: "tapForMana", player: viewer, iid: t.iid, color: t.color }));
    if (dispatch(...taps, { type: "cast", player: viewer, iid, x, targets, mode: castMode, costChoices })) setMode({ kind: "idle" });
  };

  const startCast = (inst: CardInstance, chosenX?: number, castMode?: string, costChoices?: string[]) => {
    const card = cardData(db, inst);
    // Coût supplémentaire (sacrifier, exiler une carte de la main) : on le choisit d'abord.
    const extra = additionalCost(db, inst, castMode);
    if (extra && !costChoices) {
      setMode({ kind: "cost", iid: inst.iid, index: -1, n: extra.count ?? 1, zone: extra.zone, label: `Choisis ${extra.label}`, chosen: [], castMode, forCast: true });
      return;
    }
    const lifeX = !castMode && !!scriptFor(db, card).spell?.lifeX;
    if ((lifeX || parseCost(spellManaCost(db, inst, castMode)).x > 0) && chosenX === undefined) {
      setMode({ kind: "x", iid: inst.iid, value: 1, purpose: { what: "cast", castMode, costChoices } });
      return;
    }
    const x = chosenX ?? 0;
    const spell = scriptFor(db, card).spell;
    const specs = castMode ? (findAlt(db, card, castMode)?.targets ?? []) : (spell?.targets ?? []);
    if (specs.length) {
      setMode({ kind: "target", iid: inst.iid, x, specs, chosen: [], purpose: { what: "cast", castMode, costChoices } });
      return;
    }
    tryCast(inst.iid, [], x, castMode, costChoices);
  };

  /** Ce carte peut-elle servir de coût supplémentaire pour le mode « cost » en cours ? */
  const costFits = (inst: CardInstance): boolean => {
    if (mode.kind !== "cost") return false;
    const src = state.cards[mode.iid];
    if (mode.forCast) {
      const extra = additionalCost(db, src, mode.castMode);
      return !!extra && inst.iid !== src.iid && extra.filter(db, state, inst, src);
    }
    const ab = activatedAbilities(db, state, src)[mode.index];
    const cost = costOf(db, state, ab, src);
    if (mode.zone === "hand") return inst.iid !== src.iid && (!cost.discardFilter || cost.discardFilter(db, state, inst));
    if (cost.tapCreatures) return inst.controller === viewer && !inst.tapped && !(cost.tap && inst.iid === src.iid) && cost.tapCreatures.filter(db, state, inst);
    if (cost.removeCounterFrom) return inst.controller === viewer && hasAnyCounter(inst);
    return inst.controller === viewer && !!cost.sacrifice?.filter(db, state, inst);
  };
  const confirmCost = () => {
    if (mode.kind !== "cost") return;
    if (mode.forCast) startCast(state.cards[mode.iid], undefined, mode.castMode, mode.chosen);
    else startActivate(state.cards[mode.iid], mode.index, { costChoices: mode.chosen });
  };

  // ───── Activer une capacité ─────
  const tryActivate = (iid: string, index: number, targets: Target[], x: number, costChoices: string[]) => {
    // Plusieurs activations d'affilée : chacune est une instance séparée sur la pile.
    // On simule chaque activation pour payer la suivante avec le mana qui reste, et on s'arrête dès qu'on ne peut plus.
    const n = Math.max(1, repeat);
    const actions: Action[] = [];
    let sim = state;
    for (let k = 0; k < n; k++) {
      const inst = sim.cards[iid];
      const ab = inst && activatedAbilities(db, sim, inst)[index];
      if (!ab || (k > 0 && (sim.pending || cannotActivate(db, sim, viewer, inst, index)))) break;
      const manaCost = costOf(db, sim, ab, inst).mana ?? "";
      const plan = manaCost && autoMana ? planManaPayment(db, sim, viewer, manaCost, parseCost(manaCost).x * x, { abilitySource: inst }) : [];
      if (k > 0 && plan === null) break;
      const taps: Action[] = (plan ?? []).map((t) => ({ type: "tapForMana", player: viewer, iid: t.iid, color: t.color }));
      const batch: Action[] = [...taps, { type: "activate", player: viewer, iid, ability: index, targets, x, costChoices }];
      if (k === 0 && n === 1) {
        actions.push(...batch);
        break;
      }
      try {
        for (const a of batch) sim = applyAction(db, sim, a);
      } catch {
        if (k === 0) actions.push(...batch); // la première activation affiche l'erreur normalement
        break;
      }
      actions.push(...batch);
    }
    setRepeat(1);
    if (dispatch(...actions)) setMode({ kind: "idle" });
  };

  const startActivate = (inst: CardInstance, index: number, step: { costChoices?: string[]; x?: number } = {}) => {
    const ab = activatedAbilities(db, state, inst)[index];
    const cost = costOf(db, state, ab, inst);
    const why = cannotActivate(db, state, viewer, inst, index);
    if (why) {
      setError(why);
      return;
    }
    const minPower = cost.tapCreatures?.minPower;
    // Selle : autant de créatures qu'on veut (jusqu'à toutes celles qui conviennent).
    const need = minPower !== undefined ? state.battlefield.filter((i) => state.cards[i].controller === viewer && !state.cards[i].tapped && !(cost.tap && i === inst.iid) && cost.tapCreatures!.filter(db, state, state.cards[i])).length : (cost.sacrifice?.n ?? cost.tapCreatures?.n ?? (cost.removeCounterFrom ? 1 : undefined) ?? cost.discard ?? 0);
    if (need > 0 && !step.costChoices) {
      setMode({
        kind: "cost",
        iid: inst.iid,
        index,
        n: need,
        zone: cost.sacrifice || cost.tapCreatures || cost.removeCounterFrom ? "battlefield" : "hand",
        label: cost.removeCounterFrom ? cost.removeCounterFrom.label : cost.sacrifice ? `Choisis ${cost.sacrifice.label} à sacrifier` : cost.tapCreatures ? `Choisis ${cost.tapCreatures.label} à engager` : `Choisis ${need} carte(s) à défausser`,
        chosen: [],
        minPower,
      });
      return;
    }
    const costChoices = step.costChoices ?? [];
    if (cost.mana && parseCost(cost.mana).x > 0 && step.x === undefined) {
      setMode({ kind: "x", iid: inst.iid, value: 1, purpose: { what: "ability", index, costChoices } });
      return;
    }
    const x = step.x ?? 0;
    if (ab.targets?.length) {
      setMode({ kind: "target", iid: inst.iid, x, specs: ab.targets, chosen: [], purpose: { what: "ability", index, costChoices } });
      return;
    }
    tryActivate(inst.iid, index, [], x, costChoices);
  };

  /** Carte exilée face cachée par un repaire (Spinerock Knoll) : seul le contrôleur du terrain peut la voir. */
  const hiddenAway = (iid: string) =>
    state.cards[iid]?.zone === "exile" && state.battlefield.some((b) => state.cards[b]?.name === "Spinerock Knoll" && state.cards[b].linked?.includes(iid) && state.cards[b].controller !== viewer);

  /** Ce que le joueur peut faire avec une carte : la lancer (modes compris), son mana, ses capacités. */
  const usesOf = (inst: CardInstance) => {
    const out: { label: string; run(): void }[] = [];
    if (lands.has(inst.iid)) {
      // Carte modale double face : une entrée par face jouable comme terrain (les deux pour les Pathways).
      const faces = cardData(db, inst).faces;
      for (const back of landFaces(db, inst)) {
        const label = landBack(db, inst) ? `Jouer ${faces?.[back ? 1 : 0]?.name ?? (back ? "la face arrière" : "la face avant")} (terrain${back ? ", face arrière" : ", face avant"})` : "Jouer ce terrain";
        out.push({ label, run: () => dispatch({ type: "playLand", player: viewer, iid: inst.iid, back }) });
      }
    }
    if (inst.zone !== "battlefield") {
      // Carte scindée (Dusk // Dawn…) : chaque moitié a son entrée, avec son nom et son coût.
      const full = cardData(db, inst);
      const split = full.layout === "split" && full.faces?.length === 2 ? full.faces : null;
      const half = split && inst.zone !== "graveyard" ? `${split[0].name}${split[0].manaCost ? ` ${split[0].manaCost}` : ""}` : "";
      if (canCastNow(db, state, viewer, inst)) out.push({ label: inst.playable?.free ? "Lancer sans payer son coût" : half ? `Lancer ${half}` : "Lancer", run: () => startCast(inst) });
      const alts = altModes(db, state, viewer, inst);
      for (const alt of alts) if (canCastNow(db, state, viewer, inst, alt.key)) out.push({ label: alt.label, run: () => startCast(inst, undefined, alt.key) });
      // Suite (aftermath) : en main, on montre quand même la seconde moitié pour expliquer pourquoi elle n'est pas lançable.
      if (split && inst.zone === "hand" && /Aftermath/i.test(split[1].oracleText) && !alts.length)
        out.push({ label: `${split[1].name} ${split[1].manaCost} — suite : seulement depuis le cimetière`, run: () => setError(`${split[1].name} est une suite (aftermath) : elle se lance seulement depuis le cimetière, après que ${split[0].name} y soit allée.`) });
    }
    if (inst.zone === "battlefield" && sources.has(inst.iid)) {
      for (const c of sources.get(inst.iid)!) {
        out.push({ label: `Mana ${COLOR_LABEL[c]}`, run: () => dispatch({ type: "tapForMana", player: viewer, iid: inst.iid, color: c }) });
      }
      const combo = manaOptions(db, state, inst).find((a) => a.combo);
      if (combo && combo.amount > 1) out.push({ label: `${combo.amount} mana en mélange de couleurs…`, run: () => (setMix({}), setMenu({ x: 0, y: 0, iid: `mix:${inst.iid}` })) });
    }
    activatedAbilities(db, state, inst).forEach((ab, i) => {
      if (cannotActivate(db, state, viewer, inst, i) === null) out.push({ label: ab.label, run: () => startActivate(inst, i) });
    });
    return out;
  };

  const chooseTarget = (t: Target) => {
    if (mode.kind !== "target") return;
    const spec = mode.specs[mode.chosen.length];
    const source = mode.purpose.what === "trigger" ? (state.pending?.kind === "triggerTargets" ? state.pending.item.source : undefined) : mode.iid;
    if (!isValidTarget(state, db, spec, t, viewer, source)) {
      setError(`Cible invalide : ${spec.label}`);
      return;
    }
    const chosen = [...mode.chosen, t];
    if (chosen.length < mode.specs.length) {
      setMode({ ...mode, chosen });
      return;
    }
    const pu = mode.purpose;
    if (pu.what === "cast") tryCast(mode.iid, chosen, mode.x, pu.castMode, pu.costChoices);
    else if (pu.what === "ability") tryActivate(mode.iid, pu.index, chosen, mode.x, pu.costChoices);
    else if (dispatch({ type: "choose", player: viewer, targets: chosen })) setMode({ kind: "idle" });
  };

  // Capacité déclenchée qui demande des cibles : on passe en mode ciblage.
  useEffect(() => {
    const p = state.pending;
    if (p?.kind === "spellTargets" && p.player === viewer) {
      const specs = scriptFor(db, cardData(db, state.cards[p.iid])).spell?.targets ?? [];
      setMode({ kind: "target", iid: p.iid, x: 0, specs, chosen: [], purpose: { what: "trigger" } });
      return;
    }
    if (p?.kind !== "triggerTargets" || p.player !== viewer) return;
    const ab = abilityOf(db, state, p.item);
    if (ab?.targets) setMode({ kind: "target", iid: p.item.source ?? "", x: 0, specs: ab.targets, chosen: [], purpose: { what: "trigger" } });
  }, [state, viewer]);

  const toggleSelect = (iid: string, max: number) =>
    setSelection((s) => (s.includes(iid) ? s.filter((i) => i !== iid) : s.length < max ? [...s, iid] : s));

  // ───── Clics sur les cartes ─────
  const clickHand = (inst: CardInstance) => {
    if (mode.kind === "cost" && mode.zone === "hand") {
      if (!costFits(inst)) return;
      setMode({ ...mode, chosen: mode.chosen.includes(inst.iid) ? mode.chosen.filter((i) => i !== inst.iid) : [...mode.chosen, inst.iid].slice(-mode.n) });
      return;
    }
    if (pending?.kind === "choosePermanents" && pending.options.includes(inst.iid)) {
      toggleSelect(inst.iid, pending.max);
      return;
    }
    if (pending?.kind === "bottom" || pending?.kind === "discard") {
      setSelection((s) => (s.includes(inst.iid) ? s.filter((i) => i !== inst.iid) : s.length < pending.count ? [...s, inst.iid] : s));
      return;
    }
    // Premier clic : la liste de ce qu'on peut faire avec la carte (sinon, les outils manuels).
    const uses = (actor === viewer || teamPriority) && !state.pending ? usesOf(inst) : [];
    if (uses.length) (setRepeat(1), setMenu({ x: 0, y: 0, iid: `use:${inst.iid}` }));
    else if (mode.kind === "idle") openManual(inst.iid);
  };

  const clickBattlefield = (inst: CardInstance) => {
    if (mode.kind === "target") {
      chooseTarget({ kind: "card", iid: inst.iid });
      return;
    }
    if (mode.kind === "cost" && mode.zone === "battlefield") {
      if (inst.controller !== viewer || !costFits(inst)) return;
      setMode({ ...mode, chosen: mode.chosen.includes(inst.iid) ? mode.chosen.filter((i) => i !== inst.iid) : [...mode.chosen, inst.iid].slice(-mode.n) });
      return;
    }
    if (pending?.kind === "choosePermanents" && pending.options.includes(inst.iid)) {
      toggleSelect(inst.iid, pending.max);
      return;
    }
    if (pending?.kind === "declareAttackers" && inst.controller === viewer) {
      if (!canAttack(db, state, inst)) return;
      setAttacks((a) => {
        const next = { ...a };
        if (inst.iid in next) delete next[inst.iid];
        else {
          const d = defaultAttack();
          next[inst.iid] = { attacker: inst.iid, defender: d.defender, ...(d.planeswalker ? { planeswalker: d.planeswalker } : {}) };
        }
        return next;
      });
      return;
    }
    if (pending?.kind === "declareBlockers") {
      if (inst.controller === viewer) {
        const already = blocks.find((b) => b.blocker === inst.iid);
        if (already) setBlocks((b) => b.filter((x) => x.blocker !== inst.iid));
        else setSelectedBlocker(selectedBlocker === inst.iid ? null : inst.iid);
        return;
      }
      // Troll à deux têtes : on peut bloquer les créatures qui attaquent son coéquipier.
      const attack = state.combat?.attacks.find((a) => a.attacker === inst.iid && sameTeam(state, a.defender, viewer));
      if (attack && selectedBlocker) {
        if (!blockersFor(db, state, viewer, inst.iid).includes(selectedBlocker)) {
          setError(`${state.cards[selectedBlocker].name} ne peut pas bloquer ${inst.name}.`);
          return;
        }
        setBlocks((b) => [...b.filter((x) => x.blocker !== selectedBlocker), { blocker: selectedBlocker, attacker: inst.iid }]);
        setSelectedBlocker(null);
      }
      return;
    }
    if (inst.controller === viewer && (actor === viewer || teamPriority) && !state.pending && usesOf(inst).length) {
      (setRepeat(1), setMenu({ x: 0, y: 0, iid: `use:${inst.iid}` }));
      return;
    }
    if (mode.kind === "idle") openManual(inst.iid);
  };

  /** Ouvre les outils manuels d'une carte (clic gauche sans effet à activer, ou bouton « Outils manuels »). */
  const openManual = (iid: string) => {
    setTokenQuery("");
    setTokenCount(1);
    setOtherCounter("");
    setMenu({ x: 0, y: 0, iid, centered: true });
  };

  /** Un sort de la pile peut-il être choisi comme cible (contresort) ? */
  const stackTargetable = (iid: string | undefined) =>
    !!iid && mode.kind === "target" && isValidTarget(state, db, mode.specs[mode.chosen.length], { kind: "card", iid }, viewer, mode.iid || undefined);

  /** Cibles de l'élément de la pile survolé : surlignées sur la table. */
  const hoveredTargets = state.stack.find((x) => x.id === hoverStack)?.targets ?? [];

  const allBlocks = [...(state.combat?.blocks ?? []), ...blocks];
  const combatLinked = new Set<string>();
  if (hoverCombat) {
    for (const b of allBlocks) {
      if (b.blocker === hoverCombat) combatLinked.add(b.attacker);
      if (b.attacker === hoverCombat) combatLinked.add(b.blocker);
    }
  }

  const highlightFor = (inst: CardInstance): "playable" | "selected" | "attacking" | "blocking" | "target" | "targeted" | null => {
    if (hoveredTargets.some((t) => t.kind === "card" && t.iid === inst.iid)) return "targeted";
    if (selection.includes(inst.iid)) return "selected";
    if (mode.kind === "cost" && mode.chosen.includes(inst.iid)) return "selected";
    if (pending?.kind === "choosePermanents" && pending.options.includes(inst.iid)) return "target";
    if (inst.iid in attacks) return "attacking";
    if (blocks.some((b) => b.blocker === inst.iid)) return "blocking";
    if (selectedBlocker === inst.iid) return "selected";
    if (state.combat?.attacks.some((a) => a.attacker === inst.iid)) return "attacking";
    if (state.combat?.blocks.some((b) => b.blocker === inst.iid)) return "blocking";
    if (mode.kind === "target") {
      const spec = mode.specs[mode.chosen.length];
      if (isValidTarget(state, db, spec, { kind: "card", iid: inst.iid }, viewer, mode.iid || undefined)) return "target";
    }
    if ((actor === viewer || teamPriority) && !state.pending) {
      if (inst.zone === "hand" && (lands.has(inst.iid) || (canCastNow(db, state, viewer, inst) && planAutoTap(db, state, viewer, inst.iid) !== null))) return "playable";
      if (inst.zone === "command" && canCastNow(db, state, viewer, inst) && planAutoTap(db, state, viewer, inst.iid) !== null) return "playable";
      if ((inst.zone === "exile" || inst.zone === "graveyard") && (lands.has(inst.iid) || canCastNow(db, state, viewer, inst))) return "playable";
      if ((inst.zone === "hand" || inst.zone === "graveyard") && altModes(db, state, viewer, inst).some((a) => canCastNow(db, state, viewer, inst, a.key))) return "playable";
      // Permanent avec une capacité activable maintenant (hors mana) : encadré en vert.
      if (inst.zone === "battlefield" && inst.controller === viewer && activatedAbilities(db, state, inst).some((ab, i) => !ab.isMana && cannotActivate(db, state, viewer, inst, i) === null)) return "playable";
    }
    if (pending?.kind === "declareAttackers" && canAttack(db, state, inst) && inst.controller === viewer) return "playable";
    return null;
  };

  const contextFor = (inst: CardInstance) => (e: React.MouseEvent) => setMenu({ x: e.clientX, y: e.clientY, iid: inst.iid });

  // ───── Rendu d'une zone de jeu ─────
  // Les cartes actives (créatures, artefacts…) sont devant, au plus près du centre de la table ;
  // les terrains derrière. Auras et équipements sont glissés sous le permanent qu'ils enchantent.
  const battlefield = (player: number, mine: boolean) => {
    const perms = state.battlefield.map((i) => state.cards[i]).filter((c) => c.controller === player);
    const attachedTo = (c: CardInstance) => (c.attachedTo && state.cards[c.attachedTo]?.zone === "battlefield" ? c.attachedTo : null);
    const loose = perms.filter((c) => !attachedTo(c));
    const landsRow = loose.filter((c) => isLand(cardData(db, c)));
    const creatures = loose.filter((c) => !isLand(cardData(db, c)) && isCreature(cardData(db, c)));
    const others = loose.filter((c) => !isLand(cardData(db, c)) && !isCreature(cardData(db, c)));
    const attachmentsOf = (host: string) =>
      state.battlefield.map((i) => state.cards[i]).filter((c) => c && attachedTo(c) === host);
    const cardFor = (inst: CardInstance, className?: string, stack?: CardInstance[]) => {
      const att = state.combat?.attacks.find((a) => a.attacker === inst.iid);
      const blk = state.combat?.blocks.find((b) => b.blocker === inst.iid);
      const badge =
        inst.iid in attacks && (state.players.length > 2 || attacks[inst.iid].planeswalker)
          ? `→ ${attackLabel(attacks[inst.iid])}`
          : att && (state.players.length > 2 || att.planeswalker)
            ? `→ ${attackLabel(att)}`
            : blk
              ? `bloque ${state.cards[blk.attacker]?.name}`
              : blocks.find((b) => b.blocker === inst.iid)
                ? `bloque ${state.cards[blocks.find((b) => b.blocker === inst.iid)!.attacker].name}`
                : undefined;
      return (
        <CardView
          key={inst.iid}
          state={state}
          inst={inst}
          className={`${className ?? ""} ${combatLinked.has(inst.iid) ? "combat-linked" : ""}`}
          highlight={highlightFor(inst)}
          onMouseLeave={() => setHoverCombat(null)}
          onClick={() => {
            // Pile de jetons identiques pendant la déclaration d'attaque : envoie le nombre choisi d'un coup.
            if (stack && stack.length > 1 && pending?.kind === "declareAttackers" && inst.controller === viewer && canAttack(db, state, inst)) {
              const d = defaultAttack();
              const n = Math.max(1, stackBatch);
              setAttacks((a) => {
                const next = { ...a };
                for (const g of stack.slice(0, n)) next[g.iid] = { attacker: g.iid, defender: d.defender, ...(d.planeswalker ? { planeswalker: d.planeswalker } : {}) };
                return next;
              });
              return;
            }
            clickBattlefield(inst);
          }}
          onContextMenu={contextFor(inst)}
          onHover={() => {
            setPreview(cardData(db, inst));
            setHoverCombat(inst.iid);
          }}
          badge={badge}
        />
      );
    };
    // Jetons identiques (même état, rien d'attaché, pas en combat) : empilés avec un compteur ×N.
    const groupKey = (inst: CardInstance): string | null => {
      if (!inst.isToken || attachmentsOf(inst.iid).length) return null;
      const h = highlightFor(inst);
      if (h && h !== "playable") return null;
      if (inst.iid in attacks || blocks.some((b) => b.blocker === inst.iid) || state.combat?.attacks.some((a) => a.attacker === inst.iid) || state.combat?.blocks.some((b) => b.blocker === inst.iid)) return null;
      return JSON.stringify([player, inst.name, inst.tapped, inst.sick, inst.damage, inst.counters, inst.boost, inst.grants, inst.chosenColor, inst.chosenType, inst.chosenName, h]);
    };
    const renderRow = (rawList: CardInstance[], cls: string) => {
      const groups = new Map<string, CardInstance[]>();
      const list: CardInstance[] = [];
      for (const inst of rawList) {
        const k = groupKey(inst);
        if (k === null) { list.push(inst); continue; }
        const g = groups.get(k);
        if (g) g.push(inst);
        else { groups.set(k, [inst]); list.push(inst); }
      }
      const toggle = (k: string) => setOpenGroups((prev) => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });
      return (
      <div key={cls} className={`bf-row ${cls}`}>
        {list.map((inst) => {
          const k = groupKey(inst);
          const grp = k !== null ? groups.get(k)! : null;
          if (grp && grp.length > 1) {
            const open = openGroups.has(k!);
            const chip = (
              <button className="group-chip" title={open ? "Réempiler ces jetons" : "Voir chaque jeton séparément"} onClick={(e) => (e.stopPropagation(), toggle(k!))}>
                {open ? "▴" : `×${grp.length}`}
              </button>
            );
            if (open)
              return (
                <div key={inst.iid} className="token-group open">
                  {chip}
                  {grp.map((g) => cardFor(g))}
                </div>
              );
            return (
              <div key={inst.iid} className="token-group" style={{ ["--n" as string]: Math.min(grp.length - 1, 3) }}>
                {chip}
                {cardFor(inst, undefined, grp)}
              </div>
            );
          }
          const under = attachmentsOf(inst.iid);
          if (!under.length) return cardFor(inst);
          return (
            <div key={inst.iid} className={`attach-stack ${mine ? "mine" : "theirs"} n${Math.min(under.length, 4)}`}>
              {under.map((a, i) => (
                <div key={a.iid} className="attached" style={{ ["--i" as string]: under.length - i }}>
                  {cardFor(a)}
                </div>
              ))}
              <div className="host">{cardFor(inst)}</div>
            </div>
          );
        })}
      </div>
      );
    };
    const front = renderRow([...creatures, ...others], "nonlands");
    const back = renderRow(landsRow, "lands");
    return <div className={`battlefield ${mine ? "mine" : "theirs"}`}>{mine ? [front, back] : [back, front]}</div>;
  };

  const playerPanel = (pid: number) => {
    const p = state.players[pid];
    const targetable = mode.kind === "target" && isValidTarget(state, db, mode.specs[mode.chosen.length], { kind: "player", player: pid }, viewer, mode.iid || undefined);
    const cmdDamage = Object.entries(p.commanderDamage).filter(([, d]) => d > 0);
    return (
      <div
        className={`player-panel ${targetable ? "hl-target clickable" : ""} ${hoveredTargets.some((t) => t.kind === "player" && t.player === pid) ? "hl-targeted" : ""} ${isActive(state, pid) ? "active" : ""} ${p.lost ? "lost" : ""}`}
        onClick={() => targetable && chooseTarget({ kind: "player", player: pid })}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, player: pid });
        }}
      >
        <div className="pname">
          {p.name} {isActive(state, pid) && <span className="turn-dot" title="Joueur actif">●</span>}
          {isTwoHeaded(state) && pid !== viewer && sameTeam(state, pid, viewer) && <span className="muted" title="Troll à deux têtes : ton coéquipier"> 🤝</span>}
          {p.lost && " (éliminé)"}
          {passesUntilTurn(state, pid) && <span title="Passe tout jusqu'à son prochain tour"> ⏭</span>}
        </div>
        <div className="life" title={isTwoHeaded(state) ? "Points de vie de l'équipe (partagés)" : undefined}>{p.life}</div>
        <div className="pstats">
          <span title="Main">✋ {p.hand.length}</span>
          <span title="Bibliothèque" className="link" onClick={(e) => (e.stopPropagation(), pid === viewer && setZoneView({ player: pid, zone: "library" }))}>
            📚 {p.library.length}
          </span>
          <span title="Cimetière" className="link" onClick={(e) => (e.stopPropagation(), setZoneView({ player: pid, zone: "graveyard" }))}>
            🪦 {p.graveyard.length}
          </span>
          <span title="Exil" className="link" onClick={(e) => (e.stopPropagation(), setZoneView({ player: pid, zone: "exile" }))}>
            ⛔ {p.exile.length}
          </span>
          {p.poison > 0 && <span title="Poison">☠ {p.poison}</span>}
          {state.monarch === pid && <span title="Monarque : pioche une carte de plus à la fin de son tour">👑</span>}
          {(p.energy ?? 0) > 0 && <span title="Énergie">⚡ {p.energy}</span>}
          {p.dungeonRoom !== undefined && p.dungeonRoom >= 0 && (
            <span title={`Donjon (${DUNGEON_LABELS[p.dungeon ?? "mine"]?.[0] ?? ""}) : salle atteinte`}>
              🏰 {p.dungeonRoom + 1}/{DUNGEON_LABELS[p.dungeon ?? "mine"]?.[1] ?? "?"}
            </span>
          )}
          {(p.dungeonsDone ?? 0) > 0 && <span title="Donjons terminés">🏁 {p.dungeonsDone}</span>}
          {state.phased.some((i) => state.cards[i]?.controller === pid) && (
            <span title="Permanents hors phase jusqu'au prochain tour du joueur">👻 {state.phased.filter((i) => state.cards[i]?.controller === pid).length}</span>
          )}
          {p.protectedUntilNextTurn && <span title="Protection contre tout jusqu'à son prochain tour">🛡</span>}
        </div>
        {cmdDamage.length > 0 && (
          <div className="cmd-damage">
            {cmdDamage.map(([iid, d]) => (
              <span key={iid} title="Blessures de commandant reçues">
                ⚔ {state.cards[iid]?.name.split(",")[0]} : {d}/21
              </span>
            ))}
          </div>
        )}
        <div className="pool">
          {(Object.entries(p.manaPool) as [ManaColor, number][])
            .filter(([, n]) => n > 0)
            .map(([c, n]) => (
              <span key={c} className={`pip pip-${c}`} title={COLOR_LABEL[c]}>
                {n}
              </span>
            ))}
          {pid === viewer && (
            <button className="tap-all" title="Engager tous tes permanents qui produisent du mana (raccourci : M)" onClick={(e) => (e.stopPropagation(), tapAll())}>
              ⚡ Tout le mana (M)
            </button>
          )}
        </div>
        <div className="command-zone">
          {p.command.map((iid) => {
            const inst = state.cards[iid];
            const tax = commanderTax(state, inst);
            return (
              <CardView
                state={state}
                key={iid}
                inst={inst}
                highlight={pid === viewer ? highlightFor(inst) : null}
                onClick={pid === viewer ? () => canCastNow(db, state, viewer, inst) && startCast(inst) : undefined}
                onHover={() => setPreview(cardData(db, inst))}
                onContextMenu={contextFor(inst)}
                badge={tax ? `taxe +${tax}` : "commandant"}
              />
            );
          })}
        </div>
      </div>
    );
  };

  // ───── Bandeau d'action ─────
  const actionBar = () => {
    if (state.winner !== null) {
      return (
        <div className="action-bar">
          <strong>{state.winner >= 0 ? (isTwoHeaded(state) ? `${teamName(state, state.winner)} gagnent la partie !` : `${state.players[state.winner].name} gagne la partie !`) : "Partie terminée."}</strong>
          <button className="primary" onClick={onQuit}>
            Retour
          </button>
        </div>
      );
    }
    if (teamPriority && mode.kind === "idle")
      return <div className="action-bar">{`${state.players[actor!].name} (ton coéquipier) a la priorité : tu peux jouer avec lui, ou attendre qu'il passe.`}</div>;
    if ((actor !== viewer && !teamPriority) || aiActs(state, actor))
      return <div className="action-bar">{aiActs(state, actor) ? `🤖 ${state.players[decider(state, actor!)].name} réfléchit…` : `En attente de ${state.players[actor!].name}…`}</div>;
    if (mode.kind === "x") {
      return (
        <div className="action-bar">
          <span>
            Valeur de X pour {state.cards[mode.iid].name}
            {mode.purpose.what === "cast" && !mode.purpose.castMode && scriptFor(db, cardData(db, state.cards[mode.iid])).spell?.lifeX ? " (points de vie à payer)" : ""} :
          </span>
          <input type="number" min={0} value={mode.value} style={{ width: 70 }} onChange={(e) => setMode({ ...mode, value: Math.max(0, parseInt(e.target.value, 10) || 0) })} />
          <button
            className="primary"
            onClick={() =>
              mode.purpose.what === "ability"
                ? startActivate(state.cards[mode.iid], mode.purpose.index, { costChoices: mode.purpose.costChoices, x: mode.value })
                : startCast(state.cards[mode.iid], mode.value, mode.purpose.what === "cast" ? mode.purpose.castMode : undefined, mode.purpose.what === "cast" ? mode.purpose.costChoices : undefined)
            }
          >
            Valider
          </button>
          <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>
        </div>
      );
    }
    if (mode.kind === "target") {
      return (
        <div className="action-bar">
          <span>
            {state.cards[mode.iid]?.name ?? "Capacité"} : {mode.specs[mode.chosen.length].label}
          </span>
          {mode.purpose.what !== "trigger" && <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>}
        </div>
      );
    }
    if (mode.kind === "cost") {
      return (
        <div className="action-bar">
          <span>
            {state.cards[mode.iid].name} : {mode.label} (
            {mode.minPower !== undefined ? `force ${mode.chosen.reduce((n, i) => n + power(db, state, state.cards[i]), 0)}/${mode.minPower}` : `${mode.chosen.length}/${mode.n}`})
          </span>
          <button
            className="primary"
            disabled={mode.minPower !== undefined ? mode.chosen.length === 0 || mode.chosen.reduce((n, i) => n + power(db, state, state.cards[i]), 0) < mode.minPower : mode.chosen.length !== mode.n}
            onClick={confirmCost}
          >
            Valider
          </button>
          <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>
        </div>
      );
    }
    if (pending?.kind === "search") {
      return (
        <div className="action-bar">
          <span>{pending.prompt}</span>
        </div>
      );
    }
    if (pending?.kind === "spellTargets") {
      return (
        <div className="action-bar">
          <span>{state.cards[pending.iid].name} : choisis la cible.</span>
        </div>
      );
    }
    if (pending?.kind === "triggerTargets") {
      return (
        <div className="action-bar">
          <span>{pending.item.label} : choisis la cible.</span>
        </div>
      );
    }
    if (pending?.kind === "yesNo") {
      return (
        <div className="action-bar">
          <span>{pending.prompt}</span>
          <button className="primary" onClick={() => dispatch({ type: "choose", player: viewer, yes: true })}>
            Oui
          </button>
          <button onClick={() => dispatch({ type: "choose", player: viewer, yes: false })}>Non</button>
        </div>
      );
    }
    if (pending?.kind === "chooseMode") {
      return (
        <div className="action-bar">
          <span>{pending.prompt}</span>
          {pending.modes.map((m, i) => (
            <button key={i} className={i === 0 ? "primary" : ""} onClick={() => dispatch({ type: "choose", player: viewer, mode: i })}>
              {m}
            </button>
          ))}
        </div>
      );
    }
    if (pending?.kind === "choosePermanents") {
      return (
        <div className="action-bar">
          <span>
            {pending.prompt} ({selection.length}/{pending.max})
          </span>
          <button
            className="primary"
            disabled={selection.length < pending.min || selection.length > pending.max}
            onClick={() => dispatch({ type: "choose", player: viewer, iids: selection })}
          >
            Valider
          </button>
        </div>
      );
    }
    if (pending?.kind === "mulligan") {
      return (
        <div className="action-bar">
          <span>
            {me.name}, gardes-tu cette main ? {me.mulligans > 0 && `(mulligans : ${me.mulligans}, le premier est gratuit)`}
          </span>
          <button className="primary" onClick={() => dispatch({ type: "keep", player: viewer })}>
            Garder
          </button>
          <button onClick={() => dispatch({ type: "mulligan", player: viewer })}>Mulligan</button>
        </div>
      );
    }
    if (pending?.kind === "bottom" || pending?.kind === "discard") {
      const verb = pending.kind === "bottom" ? "mettre sous la bibliothèque" : "défausser";
      return (
        <div className="action-bar">
          <span>
            Choisis {pending.count} carte(s) à {verb} ({selection.length}/{pending.count})
          </span>
          <button
            className="primary"
            disabled={selection.length !== pending.count}
            onClick={() => dispatch(pending.kind === "bottom" ? { type: "bottom", player: viewer, iids: selection } : { type: "discard", player: viewer, iids: selection })}
          >
            Valider
          </button>
        </div>
      );
    }
    if (pending?.kind === "declareAttackers") {
      const list = Object.values(attacks);
      const choices = attackChoices();
      const keyOf = attackKey;
      const def = defaultAttack();
      const mine = state.battlefield.map((i) => state.cards[i]).filter((c) => c && c.controller === viewer && canAttack(db, state, c));
      const applyTo = (c: Attack, iids: string[]) =>
        setAttacks((a) => {
          const next = { ...a };
          for (const iid of iids) next[iid] = { attacker: iid, defender: c.defender, ...(c.planeswalker ? { planeswalker: c.planeswalker } : {}) };
          return next;
        });
      return (
        <div className="action-bar">
          <span>Clique sur tes créatures pour les faire attaquer ({list.length}).</span>
          {choices.length > 1 && (
            <label>
              Cible par défaut :{" "}
              <select
                value={keyOf(def)}
                onChange={(e) => {
                  // Ne change que les créatures cliquées ensuite : celles déjà choisies gardent leur cible.
                  setDefaultTarget(e.target.value);
                }}
              >
                {choices.map((c) => (
                  <option key={keyOf(c)} value={keyOf(c)}>
                    {attackLabel(c)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label title="Un clic sur une pile de jetons identiques (×N) envoie ce nombre de jetons">
            Par clic sur une pile :{" "}
            <input type="number" min={1} value={stackBatch} style={{ width: 56 }} onChange={(e) => setStackBatch(Math.max(1, Math.floor(Number(e.target.value)) || 1))} />
          </label>
          <button onClick={() => applyTo(def, mine.map((c) => c.iid))} disabled={!mine.length}>
            Tout attaquer ({mine.length})
          </button>
          {list.length > 0 && <button onClick={() => setAttacks({})}>Tout retirer</button>}
          {choices.length > 1 && list.length > 0 && (
            <button onClick={() => setAttackDetail((v) => !v)}>{attackDetail ? "Masquer le détail" : "Cible par créature"}</button>
          )}
          {choices.length > 1 &&
            attackDetail &&
            list.map((att) => (
              <select
                key={att.attacker}
                value={keyOf(att)}
                onChange={(e) => {
                  const c = choices.find((x) => keyOf(x) === e.target.value)!;
                  applyTo(c, [att.attacker]);
                }}
              >
                {choices.map((c) => (
                  <option key={keyOf(c)} value={keyOf(c)}>
                    {state.cards[att.attacker].name} → {attackLabel(c)}
                  </option>
                ))}
              </select>
            ))}
          <button className="primary" onClick={() => dispatch({ type: "declareAttackers", player: viewer, attacks: list })}>
            {list.length ? "Attaquer" : "Pas d'attaque"}
          </button>
        </div>
      );
    }
    if (pending?.kind === "declareBlockers") {
      return (
        <div className="action-bar">
          <span>{selectedBlocker ? `Clique sur l'attaquant que ${state.cards[selectedBlocker].name} doit bloquer.` : "Clique sur une de tes créatures, puis sur l'attaquant à bloquer."}</span>
          <button className="primary" onClick={() => dispatch({ type: "declareBlockers", player: viewer, blocks })}>
            {blocks.length ? `Valider (${blocks.length} blocage${blocks.length > 1 ? "s" : ""})` : "Pas de blocage"}
          </button>
        </div>
      );
    }
    const top = state.stack[state.stack.length - 1];
    return (
      <div className="action-bar">
        <span>
          {!top ? `${STEP_LABELS[state.step]} : joue une carte ou passe.`
            : top.controller === viewer ? `Sur la pile : ${top.label} (à toi). Tu peux y répondre toi-même (le copier, jouer autre chose par-dessus) ou le laisser résoudre.`
            : `Sur la pile : ${top.label}. Réponds ou passe.`}
        </span>
        <button className="primary" onClick={() => dispatch({ type: "pass", player: viewer })}>
          {top ? "Laisser résoudre" : "Passer"}
        </button>
      </div>
    );
  };

  // ───── Boucle détectée : proposer de la répéter ─────
  const loopBar = () => {
    const offer = state.loopOffer;
    if (!offer || offer.player !== viewer || curtainFor !== null) return null;
    const key = `${state.turn}:${offer.startId}:${offer.actions.length}`;
    if (loopDismissed === key) return null;
    const run = () => dispatch({ type: "repeatLoop", player: viewer, times: loopTimes });
    return (
      <div className="loop-bar">
        <span>
          🔁 Boucle détectée{offer.label ? ` (${offer.label})` : ""} : tu es revenu à la même situation après {offer.actions.length} action{offer.actions.length > 1 ? "s" : ""}. La répéter
        </span>
        <input
          type="number"
          min={1}
          max={MAX_LOOP_REPEAT}
          value={loopTimes}
          style={{ width: 60 }}
          onChange={(e) => setLoopTimes(Math.max(1, Math.min(MAX_LOOP_REPEAT, parseInt(e.target.value, 10) || 1)))}
          onKeyDown={(e) => e.key === "Enter" && run()}
        />
        <span>fois</span>
        <button className="primary" onClick={run}>
          Répéter
        </button>
        <button onClick={() => setLoopDismissed(key)}>Ignorer</button>
      </div>
    );
  };

  // ───── Menus contextuels (outils manuels) ─────
  const menuContent = () => {
    if (!menu) return null;
    const close = () => setMenu(null);
    if (menu.iid?.startsWith("use:")) {
      const inst = state.cards[menu.iid.slice(4)];
      return (
        <div className="menu centered">
          <div className="menu-title">{inst.name} : que veux-tu faire ?</div>
          {inst.zone === "battlefield" && activatedAbilities(db, state, inst).some((ab, i) => !ab.isMana && cannotActivate(db, state, viewer, inst, i) === null) && (
            <div className="row repeat-row">
              <span>Activer</span>
              <button onClick={() => setRepeat(Math.max(1, repeat - 1))}>−</button>
              <input type="number" min={1} value={repeat} style={{ width: 50 }} onChange={(e) => setRepeat(Math.max(1, parseInt(e.target.value, 10) || 1))} />
              <button onClick={() => setRepeat(repeat + 1)}>+</button>
              <span>fois de suite</span>
            </div>
          )}
          {usesOf(inst).map((u, i) => (
            <button key={i} onClick={() => (close(), u.run())}>
              {u.label}
            </button>
          ))}
          <button onClick={() => (setRepeat(1), openManual(inst.iid))}>🛠 Outils manuels…</button>
          <button onClick={() => (setRepeat(1), close())}>Annuler</button>
        </div>
      );
    }
    if (menu.iid?.startsWith("mix:")) {
      const iid = menu.iid.slice(4);
      const combo = state.cards[iid] ? manaOptions(db, state, state.cards[iid]).find((a) => a.combo) : undefined;
      if (!combo) return null;
      const total = Object.values(mix).reduce((n, k) => n + (k ?? 0), 0);
      const bump = (c: ManaColor, d: number) => setMix((m) => ({ ...m, [c]: Math.max(0, (m[c] ?? 0) + d) }));
      return (
        <div className="menu centered">
          <div className="menu-title">
            {state.cards[iid].name} : répartis {combo.amount} mana ({total}/{combo.amount})
          </div>
          {combo.colors.map((c) => (
            <div key={c} className="row">
              <span className={`pip pip-${c}`} /> <span style={{ minWidth: 70 }}>{COLOR_LABEL[c]}</span>
              <button onClick={() => bump(c, -1)}>−</button>
              <span style={{ minWidth: 20, textAlign: "center" }}>{mix[c] ?? 0}</span>
              <button disabled={total >= combo.amount} onClick={() => bump(c, 1)}>+</button>
            </div>
          ))}
          <button className="primary" disabled={total !== combo.amount} onClick={() => (dispatch({ type: "tapForMana", player: viewer, iid, color: combo.colors[0], mix }), close())}>
            Engager
          </button>
          <button onClick={close}>Annuler</button>
        </div>
      );
    }
    if (menu.iid?.startsWith("mana:")) {
      const iid = menu.iid.slice(5);
      return (
        <div className="menu centered">
          <div className="menu-title">Quel mana produire avec {state.cards[iid].name} ?</div>
          {sources.get(iid)?.map((c) => (
            <button key={c} onClick={() => (dispatch({ type: "tapForMana", player: viewer, iid, color: c }), close())}>
              <span className={`pip pip-${c}`} /> {COLOR_LABEL[c]}
            </button>
          ))}
          <button onClick={close}>Annuler</button>
        </div>
      );
    }
    if (menu.player !== undefined) {
      const pid = menu.player;
      const life = (d: number) => dispatch({ type: "manualLife", player: viewer, target: pid, delta: d });
      return (
        <div className="menu" style={{ left: menu.x, top: menu.y }}>
          <div className="menu-title">{state.players[pid].name} (outil manuel)</div>
          <div className="row">
            <button onClick={() => life(-1)}>-1 PV</button>
            <button onClick={() => life(-5)}>-5 PV</button>
            <button onClick={() => life(1)}>+1 PV</button>
            <button onClick={() => life(5)}>+5 PV</button>
          </div>
          {pid === viewer && (
            <>
              <button onClick={() => (dispatch({ type: "manualDraw", player: viewer }), close())}>Piocher une carte</button>
              <button onClick={() => (dispatch({ type: "manualShuffle", player: viewer }), close())}>Mélanger la bibliothèque</button>
            </>
          )}
          <button onClick={() => (setManaQty(1), setMenu({ x: 0, y: 0, iid: `addmana:${pid}`, centered: true }))}>Ajouter du mana à la réserve de {state.players[pid].name}…</button>
          <button onClick={() => (setTokenQuery(""), setTokenCount(1), setMenu({ x: 0, y: 0, iid: `tokens:${pid}`, centered: true }))}>Créer un jeton pour {state.players[pid].name}…</button>
          <button onClick={() => dispatch({ type: "concede", player: pid }) && close()}>Abandonner pour {state.players[pid].name}</button>
          <button onClick={close}>Fermer</button>
        </div>
      );
    }
    if (menu.iid?.startsWith("addmana:")) {
      const pid = parseInt(menu.iid.slice(8), 10);
      const pool = state.players[pid].manaPool;
      return (
        <div className="menu centered manual-menu">
          <div className="menu-title">Ajouter du mana à la réserve de {state.players[pid].name}</div>
          <div className="row">
            <span>Quantité</span>
            <button onClick={() => setManaQty(Math.max(1, manaQty - 1))}>−</button>
            <input autoFocus type="number" min={1} value={manaQty} style={{ width: 60 }} onChange={(e) => setManaQty(Math.max(1, Math.min(999, parseInt(e.target.value, 10) || 1)))} />
            <button onClick={() => setManaQty(manaQty + 1)}>+</button>
          </div>
          {(Object.keys(COLOR_LABEL) as ManaColor[]).map((c) => (
            <button key={c} onClick={() => dispatch({ type: "manualMana", player: viewer, target: pid, color: c, amount: manaQty })}>
              <span className={`pip pip-${c}`} /> +{manaQty} {COLOR_LABEL[c]} <span className="muted">(réserve : {pool[c]})</span>
            </button>
          ))}
          <button onClick={close}>Fermer</button>
        </div>
      );
    }
    if (menu.iid?.startsWith("tokens:")) {
      const owner = parseInt(menu.iid.slice(7), 10);
      const q = tokenQuery.trim().toLowerCase();
      const list = knownTokens(state).filter((t) => !q || t.label.toLowerCase().includes(q));
      return (
        <div className="menu centered manual-menu">
          <div className="menu-title">Créer un jeton pour {state.players[owner].name}</div>
          <div className="row">
            <input autoFocus placeholder="Chercher (Treasure, Sliver, 1/1…)" value={tokenQuery} onChange={(e) => setTokenQuery(e.target.value)} style={{ flex: 1 }} />
            <span>×</span>
            <input type="number" min={1} max={20} value={tokenCount} style={{ width: 50 }} onChange={(e) => setTokenCount(Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)))} />
          </div>
          <div className="token-list">
            {list.map((t) => (
              <button key={t.key} onClick={() => (dispatch({ type: "manualToken", player: viewer, key: t.key, controller: owner, count: tokenCount }), close())}>
                {t.label}
              </button>
            ))}
            {!list.length && <span className="hint">Aucun jeton connu ne correspond.</span>}
          </div>
          <button onClick={close}>Fermer</button>
        </div>
      );
    }
    const inst = state.cards[menu.iid!];
    if (!inst) return null;
    const move = (to: ManualZone) => (dispatch({ type: "manualMove", player: viewer, iid: inst.iid, to }), close());
    const counter = (c: string, d: number) => dispatch({ type: "manualCounter", player: viewer, iid: inst.iid, counter: c, delta: d * counterQty });
    const onField = inst.zone === "battlefield";
    const card = cardData(db, inst);
    const counterKinds = [...new Set([...Object.keys(inst.counters).filter((k) => inst.counters[k] > 0), ...COMMON_COUNTERS.filter((c) => c !== "loyalty" || isPlaneswalker(card)).filter((c) => (c !== "+1/+1" && c !== "-1/-1") || isCreature(card))])];
    const related = tokensForCard(card, state);
    const others = state.players.filter((q) => !q.lost && q.id !== inst.controller);
    const style = menu.centered ? undefined : { left: menu.x, top: Math.min(menu.y, window.innerHeight - 520) };
    return (
      <div className={`menu manual-menu ${menu.centered ? "centered" : ""}`} style={style}>
        <div className="menu-title">{inst.name} (outils manuels)</div>
        {onField && <button onClick={() => (dispatch({ type: "manualTap", player: viewer, iid: inst.iid }), close())}>{inst.tapped ? "Dégager" : "Engager"}</button>}
        {onField && inst.damage > 0 && <button onClick={() => (dispatch({ type: "manualHeal", player: viewer, iid: inst.iid }), close())}>Retirer les blessures ({inst.damage})</button>}
        <details>
          <summary>Déplacer la carte</summary>
          {inst.zone !== "battlefield" && <button onClick={() => move("battlefield")}>Mettre sur le champ de bataille</button>}
          {inst.zone !== "hand" && <button onClick={() => move("hand")}>Renvoyer en main</button>}
          {inst.zone !== "graveyard" && <button onClick={() => move("graveyard")}>Mettre au cimetière</button>}
          {inst.zone !== "exile" && <button onClick={() => move("exile")}>Exiler</button>}
          <button onClick={() => move("library-top")}>Dessus de la bibliothèque</button>
          <button onClick={() => move("library-bottom")}>Dessous de la bibliothèque</button>
          {inst.isCommander && inst.zone !== "command" && <button onClick={() => move("command")}>Zone de commandement</button>}
        </details>
        {onField && (
          <div className="counter-grid">
            <div className="menu-sub">Marqueurs</div>
            <div className="row">
              <span style={{ minWidth: 110 }}>Par clic</span>
              {[1, 5, 10].map((n) => (
                <button key={n} className={counterQty === n ? "primary" : ""} onClick={() => setCounterQty(n)}>
                  {n}
                </button>
              ))}
              <input type="number" min={1} value={counterQty} style={{ width: 55 }} onChange={(e) => setCounterQty(Math.max(1, Math.min(999, parseInt(e.target.value, 10) || 1)))} />
            </div>
            {counterKinds.map((c) => (
              <div key={c} className="row">
                <span style={{ minWidth: 110 }}>{COUNTER_LABEL[c] ?? c}</span>
                <button onClick={() => counter(c, -1)} disabled={!(inst.counters[c] > 0)}>−{counterQty > 1 ? counterQty : ""}</button>
                <span style={{ minWidth: 20, textAlign: "center" }}>{inst.counters[c] ?? 0}</span>
                <button onClick={() => counter(c, 1)}>+{counterQty > 1 ? counterQty : ""}</button>
              </div>
            ))}
            <div className="row">
              <input placeholder="Autre marqueur (ex. poison, oil)" value={otherCounter} onChange={(e) => setOtherCounter(e.target.value)} style={{ width: 150 }} />
              <button disabled={!otherCounter.trim()} onClick={() => (counter(otherCounter.trim(), 1), setOtherCounter(""))}>Ajouter {counterQty > 1 ? `×${counterQty}` : ""}</button>
            </div>
          </div>
        )}
        <div className="menu-sub">Mana</div>
        <button onClick={() => (setManaQty(1), setMenu({ x: 0, y: 0, iid: `addmana:${viewer}`, centered: true }))}>Ajouter du mana à ma réserve…</button>
        <div className="menu-sub">Jetons</div>
        <button onClick={() => (dispatch({ type: "manualCopy", player: viewer, iid: inst.iid, controller: viewer }), close())}>Créer un jeton copie de {inst.name}</button>
        {related.map((t) => (
          <button key={t.key} onClick={() => (dispatch({ type: "manualToken", player: viewer, key: t.key, controller: viewer }), close())}>
            Créer un jeton {t.label}
          </button>
        ))}
        <button onClick={() => (setTokenQuery(""), setTokenCount(1), setMenu({ x: 0, y: 0, iid: `tokens:${viewer}`, centered: true }))}>Autre jeton…</button>
        {onField && others.length > 0 && (
          <>
            <div className="menu-sub">Contrôle</div>
            {others.map((q) => (
              <button key={q.id} onClick={() => (dispatch({ type: "manualControl", player: viewer, iid: inst.iid, to: q.id }), close())}>
                Donner le contrôle à {q.name}
              </button>
            ))}
          </>
        )}
        <button onClick={close}>Fermer</button>
      </div>
    );
  };

  const searchModal = () => {
    if (pending?.kind !== "search" || pending.player !== viewer || curtainFor !== null) return null;
    return (
      <div className="modal-backdrop">
        <div className="modal wide">
          <h2>{pending.prompt}</h2>
          <p className="hint">
            Clique sur {pending.max > 1 ? `jusqu'à ${pending.max} cartes` : "une carte"} ({selection.length}/{pending.max}).
          </p>
          <div className="zone-grid">
            {pending.options.map((iid) => (
              <CardView
                key={iid}
                state={state}
                inst={state.cards[iid]}
                highlight={selection.includes(iid) ? "selected" : null}
                onClick={() => toggleSelect(iid, pending.max)}
                onHover={() => setPreview(cardData(db, state.cards[iid]))}
              />
            ))}
          </div>
          <div className="row">
            <button className="primary" disabled={selection.length < pending.min} onClick={() => dispatch({ type: "choose", player: viewer, iids: selection })}>
              {selection.length ? "Prendre" : "Ne rien prendre"}
            </button>
          </div>
        </div>
      </div>
    );
  };

  /** Choix oui/non sur une carte qu'on ne voit pas sur la table (cascade, regard…) : on la montre en grand. */
  const shownCardModal = () => {
    if (pending?.kind !== "yesNo" || curtainFor !== null) return null;
    const iid = pending.data.iid as string | undefined;
    const inst = iid ? state.cards[iid] : undefined;
    if (!inst || inst.zone === "battlefield") return null;
    const card = cardData(db, inst);
    const rest = ((pending.data.rest as string[] | undefined) ?? []).filter((i) => state.cards[i]);
    return (
      <div className="modal-backdrop">
        <div className="modal shown-card">
          <h2>{pending.prompt}</h2>
          <div className="shown-row">
            {card.image ? <img className="big-card" src={card.image} alt={card.name} /> : <div className="card-back big-card">{card.name}</div>}
            {rest.length > 0 && (
              <div className="shown-rest">
                <p className="hint">Autres cartes exilées (elles iront sous la bibliothèque) :</p>
                <div className="zone-grid">
                  {rest.map((r) => (
                    <CardView key={r} state={state} inst={state.cards[r]} onHover={() => setPreview(cardData(db, state.cards[r]))} />
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="row">
            <button className="primary" onClick={() => dispatch({ type: "choose", player: viewer, yes: true })}>
              Oui
            </button>
            <button onClick={() => dispatch({ type: "choose", player: viewer, yes: false })}>Non</button>
          </div>
        </div>
      </div>
    );
  };

  /** Cible dans un cimetière : on montre les cartes possibles. */
  const graveTargetModal = () => {
    if (mode.kind !== "target" || curtainFor !== null) return null;
    const spec = mode.specs[mode.chosen.length];
    if (spec?.kind !== "graveyardCard" && spec?.kind !== "yourGraveyardCard" && spec?.kind !== "yourGraveyardOrExileCard") return null;
    const options = possibleTargets(state, db, spec, viewer, mode.iid || undefined).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
    return (
      <div className="modal-backdrop">
        <div className="modal wide">
          <h2>{spec.label}</h2>
          <div className="zone-grid">
            {options.map((iid) => (
              <CardView key={iid} state={state} inst={state.cards[iid]} highlight="target" onClick={() => chooseTarget({ kind: "card", iid })} onHover={() => setPreview(cardData(db, state.cards[iid]))} />
            ))}
          </div>
          {!options.length && <p className="hint">Aucune carte possible.</p>}
          {mode.purpose.what !== "trigger" && <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>}
        </div>
      </div>
    );
  };

  /** Choix de cartes qui ne sont pas sur la table (main adverse, bibliothèque, cimetières). */
  const chooseCardsModal = () => {
    if (pending?.kind !== "choosePermanents" || curtainFor !== null) return null;
    const offTable = pending.options.filter((i) => state.cards[i] && state.cards[i].zone !== "battlefield" && !(state.cards[i].zone === "hand" && state.cards[i].owner === viewer));
    if (!offTable.length) return null;
    return (
      <div className="modal-backdrop">
        <div className="modal wide">
          <h2>{pending.prompt}</h2>
          <p className="hint">
            {pending.min === 0 ? "Jusqu'à" : "Choisis"} {pending.max} carte(s) ({selection.length}/{pending.max}).
          </p>
          <div className="zone-grid">
            {pending.options.map((iid) => (
              <CardView
                key={iid}
                state={state}
                inst={state.cards[iid]}
                highlight={selection.includes(iid) ? "selected" : null}
                onClick={() => toggleSelect(iid, pending.max)}
                onHover={() => setPreview(cardData(db, state.cards[iid]))}
              />
            ))}
          </div>
          <div className="row">
            <button className="primary" disabled={selection.length < pending.min} onClick={() => dispatch({ type: "choose", player: viewer, iids: selection })}>
              Valider
            </button>
          </div>
        </div>
      </div>
    );
  };

  const zoneModal = () => {
    if (!zoneView) return null;
    const p = state.players[zoneView.player];
    const ids = p[zoneView.zone];
    const title = { graveyard: "Cimetière", exile: "Exil", library: "Bibliothèque (recherche manuelle)" }[zoneView.zone];
    return (
      <div className="modal-backdrop" onClick={() => setZoneView(null)}>
        <div className="modal wide" onClick={(e) => e.stopPropagation()}>
          <h2>
            {title} de {p.name} ({ids.length})
          </h2>
          {zoneView.zone === "library" && <p className="hint">Clic droit sur une carte pour la déplacer, puis pense à mélanger (clic droit sur ton nom).</p>}
          <div className="zone-grid">
            {ids.map((iid) => {
              const inst = state.cards[iid];
              // The Great Work : on peut aussi lancer depuis le cimetière des autres joueurs.
              const yours = zoneView.player === viewer || state.players[viewer]?.anyGraveyardTurn === state.turn;
              const uses = yours && zoneView.zone === "graveyard" && (actor === viewer || teamPriority) && !state.pending ? usesOf(inst) : [];
              return (
                <CardView
                  key={iid}
                  state={state}
                  inst={inst}
                  faceDown={hiddenAway(iid)}
                  highlight={uses.length ? "playable" : null}
                  onClick={() => {
                    setZoneView(null);
                    if (uses.length) (setRepeat(1), setMenu({ x: 0, y: 0, iid: `use:${iid}` }));
                    else openManual(iid);
                  }}
                  onHover={() => (hiddenAway(iid) ? undefined : setPreview(cardData(db, inst)))}
                  onContextMenu={contextFor(inst)}
                />
              );
            })}
          </div>
          <button onClick={() => setZoneView(null)}>Fermer</button>
        </div>
      </div>
    );
  };

  // Disposition : à 3 joueurs, deux adversaires côte à côte en haut ; à 4, une grille 2×2 (moi en bas à gauche).
  // En Troll à deux têtes : l'équipe adverse en haut, mon coéquipier à côté de moi en bas.
  const oppArea = (o: (typeof opponents)[number]) => (
    <div key={o.id} className={`opp-area ${o.lost ? "lost" : ""}`}>
      {playerPanel(o.id)}
      <div className="opp-right">
        <div className="opp-hand">
          {isTwoHeaded(state) && sameTeam(state, o.id, viewer)
            ? // Troll à deux têtes : les coéquipiers peuvent regarder la main l'un de l'autre (810.5).
              o.hand.map((iid) => (
                <img
                  key={iid}
                  className="mini-card"
                  src={cardData(db, state.cards[iid]).imageSmall ?? cardData(db, state.cards[iid]).image}
                  alt={state.cards[iid].name}
                  title={state.cards[iid].name}
                  onMouseEnter={() => setPreview(cardData(db, state.cards[iid]))}
                />
              ))
            : o.hand.map((iid) => <div key={iid} className="mini-back" />)}
        </div>
        {battlefield(o.id, false)}
      </div>
    </div>
  );
  const topOpponents = opponents.length === 3 ? opponents.slice(0, 2) : opponents;
  const bottomOpponent = opponents.length === 3 ? opponents[2] : null;

  return (
    <div
      className="board"
      onClick={(e) => {
        // Un clic dans un menu (ex. « Ajouter du mana… » qui ouvre un autre menu) ne doit pas le refermer.
        if ((e.target as HTMLElement).closest?.(".menu")) return;
        if (menu && !menu.centered && !menu.iid?.startsWith("mana:") && !menu.iid?.startsWith("use:") && !menu.iid?.startsWith("mix:")) setMenu(null);
      }}
    >
      <div className="board-main">
        <div className={`opponents ${opponents.length >= 2 ? "side-by-side" : ""}`}>{topOpponents.map(oppArea)}</div>
        <div className={`bottom-row ${bottomOpponent ? "with-opp" : ""}`}>
        <div className="my-area">
          {playerPanel(viewer)}
          <div className="my-right">
            {battlefield(viewer, true)}
            <div
              className="hand"
              onWheel={(e) => {
                // Molette de la souris : fait défiler la main horizontalement.
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
              }}
            >
              {canSeeTop(db, state, viewer) && me.library[0] && (
                <div className="top-of-library" title="Dessus de ta bibliothèque (Realmwalker)">
                  <CardView
                    state={state}
                    inst={state.cards[me.library[0]]}
                    size="normal"
                    badge="dessus"
                    highlight={castableFromTop(db, state, viewer, state.cards[me.library[0]]) && canCastNow(db, state, viewer, state.cards[me.library[0]]) ? "playable" : null}
                    onClick={() => clickHand(state.cards[me.library[0]])}
                    onHover={() => setPreview(cardData(db, state.cards[me.library[0]]))}
                  />
                </div>
              )}
              {playableExile(state, viewer).map((iid) => (
                <CardView
                  state={state}
                  key={iid}
                  inst={state.cards[iid]}
                  size="normal"
                  badge={state.cards[iid].foretoldTurn !== undefined ? "présage" : state.cards[iid].playable?.fromTurn !== undefined && state.turn < state.cards[iid].playable!.fromTurn! ? "complot" : state.cards[iid].zone === "graveyard" ? "cimetière" : "exil"}
                  highlight={highlightFor(state.cards[iid])}
                  onClick={() => clickHand(state.cards[iid])}
                  onHover={() => setPreview(cardData(db, state.cards[iid]))}
                />
              ))}
              {me.hand.map((iid) => (
                <CardView
                state={state}
                  key={iid}
                  inst={state.cards[iid]}
                  size="normal"
                  highlight={highlightFor(state.cards[iid])}
                  onClick={() => clickHand(state.cards[iid])}
                  onContextMenu={contextFor(state.cards[iid])}
                  onHover={() => setPreview(cardData(db, state.cards[iid]))}
                />
              ))}
            </div>
          </div>
        </div>
        {bottomOpponent && oppArea(bottomOpponent)}
        </div>
        {loopBar()}
        {actionBar()}
        {error && (
          <div className="error-toast" onClick={() => setError(null)}>
            {error}
          </div>
        )}
      </div>
      <aside className="board-side">
        <div className="turn-info">
          Tour {state.turn} · {isTwoHeaded(state) ? teamName(state, state.activePlayer) : state.players[state.activePlayer].name}
          <div className="steps">
            {(["upkeep", "draw", "main1", "beginCombat", "declareAttackers", "declareBlockers", "combatDamage", "endCombat", "main2", "end"] as const).map((s) => (
              <span key={s} className={state.step === s || (s === "combatDamage" && state.step === "firstStrikeDamage") ? "on" : ""}>
                {STEP_LABELS[s]}
              </span>
            ))}
          </div>
        </div>
        <div className="side-preview">{preview?.image ? <img src={preview.image} alt={preview.name} /> : null}</div>
        {state.stack.length > 0 && (
          <div className="stack">
            <h4>Pile</h4>
            {[...state.stack].reverse().map((s, i) => {
              const card = (s.iid && state.cards[s.iid] ? cardData(db, state.cards[s.iid]) : null) ?? lookupCard(db, s.name) ?? null;
              const img = card ? (i === 0 ? card.image : (card.imageSmall ?? card.image)) : undefined;
              return (
                <div
                  key={s.id}
                  className={`stack-item ${i === 0 ? "top" : ""} ${stackTargetable(s.iid) ? "hl-target" : ""}`}
                  onMouseEnter={() => {
                    setPreview(card);
                    setHoverStack(s.id);
                  }}
                  onMouseLeave={() => setHoverStack(null)}
                  onClick={() => stackTargetable(s.iid) && chooseTarget({ kind: "card", iid: s.iid! })}
                >
                  {img && <img src={img} alt={s.name} />}
                  <div>
                    {i === 0 && <div className="stack-next">Se résout en premier</div>}
                    {s.label} <span className="muted">({state.players[s.controller].name})</span>
                    {s.targets.length > 0 && <div className="stack-targets">🎯 {s.targets.map((t) => describeTarget(state, t)).join(", ")}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="log" ref={logRef}>
          {state.log.slice(-200).map((l, i) => (
            <div key={i} className={l.manual ? "manual" : l.text.startsWith("—") ? "turn" : ""}>
              {l.text}
            </div>
          ))}
        </div>
        <div className="side-actions">
          {!net && humans.length === 0 && state.players.length > 1 && (
            <label title="Choisis de quel ordinateur tu vois le plateau et la main ; tu peux changer à tout moment">
              👁 Point de vue :{" "}
              <select value={seatView} onChange={(e) => setViewer(Number(e.target.value))}>
                {state.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!guest && (
            <button
              onClick={undo}
              disabled={history.length <= 1}
              title={net ? "Annule la dernière action, pour tous les joueurs" : "Revenir à l'action précédente"}
            >
              ↶ Revenir en arrière (Ctrl+Z)
            </button>
          )}
          {state.winner === null && !isAi(seatView) && !state.players[seatView]?.lost && actor !== seatView && (
            <button
              className={stopsNext ? "primary" : undefined}
              onClick={() => dispatch({ type: "stopAtNext", player: seatView, on: !stopsNext })}
              title={
                stopsNext
                  ? "Annule : les arrêts automatiques reprennent"
                  : "Arrête le défilement automatique (déclenchements identiques, arrêts automatiques, passer jusqu'à mon tour) : tu gardes la main à ta prochaine priorité pour répondre."
              }
            >
              {stopsNext ? "✋ Tu auras la main à ta prochaine priorité" : "✋ Répondre à la prochaine occasion"}
            </button>
          )}
          {state.winner === null && !isAi(seatView) && !state.players[seatView]?.lost && (
            <button
              className={passesUntilTurn(state, seatView) ? "primary" : undefined}
              onClick={() => dispatch({ type: "passUntilMyTurn", player: seatView, on: !passesUntilTurn(state, seatView) })}
              title={
                passesUntilTurn(state, seatView)
                  ? "Annule : tu retrouves la priorité dès maintenant"
                  : "Passe toutes tes priorités jusqu'au début de ton prochain tour (tu n'attaques pas si c'est ton tour). Tu choisis encore tes bloqueurs si on t'attaque, et les choix obligatoires."
              }
            >
              {passesUntilTurn(state, seatView) ? "✋ Reprendre la main" : "⏭ Passer jusqu'à mon prochain tour"}
            </button>
          )}
          <label className="check" title="Décoché : engage toi-même tes terrains (clic) avant de lancer le sort">
            <input type="checkbox" checked={autoMana} onChange={(e) => setAutoMana(e.target.checked)} /> Paiement automatique du mana
          </label>
          {!guest && (
            <label className="check" title="Passe automatiquement quand un joueur n'a rien d'utile à faire">
              <input type="checkbox" checked={autoPass} onChange={(e) => setAutoPass(e.target.checked)} /> Arrêts automatiques
            </label>
          )}
          {!net && (
            <label className="check">
              <input type="checkbox" checked={useCurtain} onChange={(e) => setUseCurtain(e.target.checked)} /> Rideau entre joueurs
            </label>
          )}
          {net && <div className="muted small-text">{guest ? "Partie en réseau (invité)" : "Partie en réseau : tu héberges"}</div>}
          <button
            onClick={() => {
              if (net?.role === "host" && state.winner === null && !confirm("Quitter fermera la partie pour tous les joueurs. Continuer ?")) return;
              onQuit();
            }}
          >
            Quitter
          </button>
        </div>
      </aside>
      {menuContent()}
      {zoneModal()}
      {searchModal()}
      {chooseCardsModal()}
      {graveTargetModal()}
      {shownCardModal()}
      {notice && <div className="net-banner">{notice}</div>}
      {curtainFor !== null && (
        <div className="curtain">
          <div>
            <h2>Au tour de {state.players[curtainFor].name}</h2>
            <p>Passe l'ordinateur à {state.players[curtainFor].name}.</p>
            <button className="primary big" onClick={() => setCurtainFor(null)}>
              Je suis {state.players[curtainFor].name}, afficher ma main
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
