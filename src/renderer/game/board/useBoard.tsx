// Table de jeu : état de la partie à l'écran, gestionnaires des clics et effets (IA, réseau, raccourcis).
import { useState, useRef, useEffect, useMemo } from "react";
import { db } from "../../db.ts";
import type { Card } from "../../../shared/cards.ts";
import { autoManaForSpell, autoManaForCost } from "../../../engine/autoMana.ts";
import { decider, whoMustAct, applyAction, RuleError, planTapAll, playableLands, manaSources, planAutoTap, additionalCost, spellManaCost, findAlt, activatedAbilities, hasAnyCounter, cannotActivate, landFaces, landBack, canCastNow, altModes, manaOptions, canAttack, blockersFor, maxBlocks } from "../../../engine/game.ts";
import { isPlaneswalker, isBattle, cardData } from "../../../engine/characteristics.ts";
import { attackableBattles } from "../../../engine/battles.ts";
import { scriptFor, costOf } from "../../../engine/cardScripts.ts";
import { abilityOf } from "../../../engine/events.ts";
import { handTapAbility, canTapToPay, tapToPayChoices, pickToPay } from "../../../engine/handTapPay.ts";
import { isValidTarget } from "../../../engine/targets.ts";
import { parseCost } from "../../../engine/mana.ts";
import type { GameState, ManaColor, Attack, Block, Action, Target, CardInstance } from "../../../engine/types.ts";
import { passKey, autoAction } from "../../../engine/autoPass.ts";
import { askAi } from "../aiClient.ts";
import { aiPauseMs } from "../../look.ts";
import { playTurnChime } from "../../comfort.ts";
import { sameTeam, isTwoHeaded, isOpponent } from "../../../engine/teams.ts";
import { type Mode, type Menu, COLOR_LABEL, type Props } from "./types.ts";

const ORDER_KEY = "mcm-order-triggers";

/** État et gestionnaires de la table de jeu, partagés par les morceaux de son rendu. */
export function useBoard({ initial, net, onQuit, onProgress, onReplay, onRoom, decks, deckNames }: Props) {
  const [history, setHistory] = useState<GameState[]>([initial]);
  const state = history[history.length - 1];
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  /** Sort à modes en cours de lancement : modes cochés (indices, avec répétitions possibles). */
  const [modalPick, setModalPick] = useState<{ iid: string; selected: number[] } | null>(null);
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
    if (net) return net.role === "guest" && net.spectator ? 0 : net.seat;
    const first = whoMustAct(initial) ?? 0;
    return isAi(first) ? (humans[0] ?? first) : first;
  });
  // Mindslaver : pendant le tour contrôlé, on voit et on joue à la place du joueur visé.
  const viewer = net && state.mindslaver?.turn === state.turn && state.mindslaver.by === seatView ? state.mindslaver.target : seatView;
  const [notice, setNotice] = useState<string | null>(null);
  const guest = net?.role === "guest";
  /** Spectateur : il regarde la table sans jouer ni voir de main. */
  const spectator = net?.role === "guest" && net.spectator;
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
  const lastChime = useRef(0);

  const actor = whoMustAct(state);
  /** Le joueur affiché a demandé la main à sa prochaine priorité (bouton « Répondre à la prochaine occasion »). */
  const stopsNext = !!state.stopNext?.includes(seatView);

  // Son « c'est à toi » : quand on attend ma réponse (pas en partage d'écran à plusieurs humains), s'il dure un instant
  // (une priorité passée automatiquement tout de suite, par exemple dans une grosse pile, ne sonne pas).
  useEffect(() => {
    if (actor === null || actor !== viewer || aiActs(state, viewer) || (!net && humans.length > 1)) return;
    const t = setTimeout(() => {
      if (Date.now() - lastChime.current > 4000) {
        lastChime.current = Date.now();
        playTurnChime();
      }
    }, 450);
    return () => clearTimeout(t);
  }, [actor, viewer]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (spectator) {
      setError("Tu regardes la partie : tu ne peux pas jouer.");
      return false;
    }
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

  /** Option « Choisir l'ordre de mes déclenchements » (603.3b), retenue sur cet ordinateur pour les parties suivantes. */
  const setOrderTriggers = (on: boolean) => {
    try {
      localStorage.setItem(ORDER_KEY, on ? "1" : "0");
    } catch {
      /* stockage indisponible */
    }
    dispatch({ type: "orderTriggersOption", player: seatView, on });
  };
  // Début de partie : on remet l'option si le joueur l'avait cochée (son siège en réseau, le seul humain sinon).
  useEffect(() => {
    let saved = false;
    try {
      saved = localStorage.getItem(ORDER_KEY) === "1";
    } catch {
      /* stockage indisponible */
    }
    const seat = net ? net.seat : humans.length === 1 ? humans[0] : null;
    if (!saved || seat === null || spectator || seat < 0 || isAi(seat) || latest.current.orderTriggers?.includes(seat)) return;
    dispatch({ type: "orderTriggersOption", player: seat, on: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
      const { actions, error } = tooMany && !asked.pending ? { actions: [{ type: "pass", player } as Action], error: undefined } : await askAi(asked, player, 1500);
      if (cancelled || latest.current !== asked) return;
      // Petite pause pour qu'on puisse suivre ce que fait l'ordinateur… sauf quand il passe simplement
      // (longues piles de déclenchements : rien à voir, on avance tout de suite).
      const wait = actions.length === 1 && actions[0].type === "pass" ? 0 : aiPauseMs() - (performance.now() - askedAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (cancelled || latest.current !== asked) return;
      let err = actions.length ? play(actions) : `aucun coup trouvé${error ? ` (${error})` : ""}`;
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
  useEffect(() => {
    if (net?.role !== "guest") onProgress?.(state);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // Réseau, côté invité : on affiche ce que l'hôte envoie.
  useEffect(() => {
    if (net?.role !== "guest") return;
    if (net.lastState && net.lastState !== latest.current) setHistory([net.lastState]);
    const offs = [
      net.state.on((s) => {
        latest.current = s;
        setHistory([s]);
        // Convocation en cours : on garde le mode paiement tant que le sort est en main.
        setMode((m) => (m.kind === "tapPay" && s.cards[m.iid]?.zone === "hand" ? m : { kind: "idle" }));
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
      // Échap : ferme la fenêtre ou le menu ouvert (bouton « Annuler » / « Fermer »), sinon annule l'action en cours.
      if (e.key === "Escape" && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const el = document.activeElement as HTMLElement | null;
        if (el && el.tagName === "SELECT") return;
        const visible = (b: HTMLElement) => b.offsetParent !== null || getComputedStyle(b).position === "fixed";
        const scope = document.querySelector(".modal-backdrop, .menu") ? ".modal button, .menu button" : ".action-bar button";
        const btn = [...document.querySelectorAll<HTMLButtonElement>(scope)].find((b) => !b.disabled && visible(b) && /^(annuler|fermer)/i.test(b.textContent?.trim() ?? ""));
        if (btn) {
          e.preventDefault();
          btn.click();
        }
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
  // Cibles d'attaque possibles : chaque adversaire en vie, chacun de ses planeswalkers et les batailles qu'il protège.
  const attackChoices = (): Attack[] =>
    opponents
      .filter((o) => !o.lost && isOpponent(state, viewer, o.id))
      .flatMap((f) => [
        { attacker: "", defender: f.id },
        ...state.battlefield
          .map((i) => state.cards[i])
          .filter((c) => c && c.controller === f.id && isPlaneswalker(cardData(db, c)))
          .map((c) => ({ attacker: "", defender: f.id, planeswalker: c.iid })),
        // Batailles que protège cet adversaire (les miennes comprises : je peux attaquer mes propres Sièges).
        ...attackableBattles(db, state, viewer)
          .filter((c) => c.protector === f.id)
          .map((c) => ({ attacker: "", defender: f.id, planeswalker: c.iid })),
      ]);
  const attackKey = (a: Attack) => (a.planeswalker ? `pw:${a.planeswalker}` : `p:${a.defender}`);
  const defaultAttack = (): Attack => {
    const choices = attackChoices();
    return choices.find((c) => attackKey(c) === defaultTarget) ?? choices[0];
  };
  const attackLabel = (a: Attack) => {
    const t = a.planeswalker ? state.cards[a.planeswalker] : undefined;
    if (!t) return state.players[a.defender].name;
    const battle = t.zone === "battlefield" && isBattle(cardData(db, t));
    return battle ? `${t.name.split(" // ")[0]} (bataille, ${t.defeated ? "vaincue" : `défense ${t.counters.defense ?? 0}`}, protégée par ${state.players[a.defender].name})` : `${t.name} (${state.players[a.defender].name})`;
  };
  const lands = useMemo(() => new Set(playableLands(db, state, viewer)), [state, viewer]);
  const sources = useMemo(() => new Map(manaSources(db, state, viewer).map((s) => [s.iid, s.colors])), [state, viewer]);
  const pending = state.pending?.player === viewer ? state.pending : null;

  // ───── Lancer un sort ─────
  /** Symboles phyrexians que le joueur a choisi de payer en PV pour le sort en cours. */
  const phyRef = useRef<{ iid: string; n: number } | null>(null);
  useEffect(() => {
    if (mode.kind === "idle") phyRef.current = null;
  }, [mode.kind]);
  const choosePhy = (n: number) => {
    if (mode.kind !== "phy") return;
    phyRef.current = { iid: mode.iid, n };
    startCast(state.cards[mode.iid], undefined, mode.castMode);
  };
  const tryCast = (iid: string, targets: Target[] = [], x = 0, castMode?: string, costChoices?: string[], direct = false) => {
    const now = latest.current;
    const inst = now.cards[iid];
    // Convocation / improvisation : on laisse d'abord le joueur engager ses permanents d'un simple clic.
    const cost = inst ? spellManaCost(db, inst, castMode) : "";
    const free = !!inst?.playable?.free || ((!cost || cost === "{0}") && x === 0);
    if (!direct && !free && tapToPayChoices(db, now, viewer, inst).length) {
      setMode({ kind: "tapPay", iid, targets, x, castMode, costChoices, tapped: [], start: now });
      return;
    }
    // Paiement automatique : terrains et sources « {T} : ajouter », puis Signets et filtres s'il le faut.
    const phyLife = phyRef.current?.iid === iid ? phyRef.current.n : 0;
    const taps: Action[] = (autoMana ? autoManaForSpell(db, now, viewer, iid, x, castMode, phyLife) : null) ?? [];
    if (dispatch(...taps, { type: "cast", player: viewer, iid, x, targets, mode: castMode, costChoices, phyLife })) setMode({ kind: "idle" });
  };

  const startCast = (inst: CardInstance, chosenX?: number, castMode?: string, costChoices?: string[]) => {
    const card = cardData(db, inst);
    // Mana phyrexian : on propose toujours de payer des symboles en 2 PV, même avec assez de mana.
    const phy = parseCost(spellManaCost(db, inst, castMode)).phyrexian.length;
    const lifeNow = latest.current.players[viewer].life;
    if (phy > 0 && phyRef.current?.iid !== inst.iid && lifeNow > 2) {
      setMode({ kind: "phy", iid: inst.iid, n: Math.min(phy, Math.floor((lifeNow - 1) / 2)), castMode });
      return;
    }
    // Coût supplémentaire (sacrifier, exiler une carte de la main) : on le choisit d'abord.
    const extra = additionalCost(db, inst, castMode);
    if (extra && !costChoices) {
      setMode({ kind: "cost", iid: inst.iid, index: -1, n: extra.count ?? 1, zone: extra.zone, label: `Choisis ${extra.label}`, chosen: [], castMode, forCast: true });
      return;
    }
    const lifeX = !castMode && (!!scriptFor(db, card).spell?.lifeX || !!scriptFor(db, card).spell?.blightX);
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

  /** Convocation / improvisation : engage ce permanent pour payer le sort en cours ; tout est payé → on lance. */
  const payTap = (perms: string[]) => {
    if (mode.kind !== "tapPay" || !perms.length) return;
    const ability = handTapAbility(db, latest.current, latest.current.cards[mode.iid]);
    const taps: Action[] = perms.map((iid) => ({ type: "activate", player: viewer, iid: mode.iid, ability, targets: [], x: 0, costChoices: [iid] }));
    if (ability < 0 || !dispatch(...taps)) return;
    setMode({ ...mode, tapped: [...mode.tapped, ...perms] });
    // Invité : l'hôte renvoie la partie, le lancement se fait à son retour (effet plus bas).
    if (!guest) launchIfPaid(mode);
  };
  /** Tout est payé par la convocation (et le mana en réserve) : on lance tout de suite. */
  const launchIfPaid = (m: Extract<Mode, { kind: "tapPay" }>) => {
    const plan = planAutoTap(db, latest.current, viewer, m.iid, m.x, m.castMode, phyRef.current?.iid === m.iid ? phyRef.current.n : 0);
    if (plan && plan.length === 0) tryCast(m.iid, m.targets, m.x, m.castMode, m.costChoices, true);
  };
  /** « Engager N » : engage d'un coup les N permanents les plus adaptés. */
  const payTapMany = (n: number) => {
    if (mode.kind === "tapPay") payTap(pickToPay(db, latest.current, viewer, latest.current.cards[mode.iid], n));
  };
  const confirmPay = () => {
    if (mode.kind === "tapPay") tryCast(mode.iid, mode.targets, mode.x, mode.castMode, mode.costChoices, true);
  };
  /** Annule le lancement : les permanents déjà engagés se dégagent (retour à l'état d'avant). */
  const cancelPay = () => {
    if (mode.kind === "tapPay" && mode.tapped.length && !guest && history.includes(mode.start)) {
      const start = mode.start;
      setHistory((h) => (h.includes(start) ? h.slice(0, h.indexOf(start) + 1) : h));
      latest.current = start;
    }
    setMode({ kind: "idle" });
  };
  // Le sort a quitté la main (lancé, défaussé…) : fin du paiement.
  useEffect(() => {
    if (mode.kind === "tapPay" && state.cards[mode.iid]?.zone !== "hand") setMode({ kind: "idle" });
    else if (mode.kind === "tapPay" && guest && mode.tapped.length && mode.tapped.every((i) => state.cards[i]?.tapped)) launchIfPaid(mode);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (cost.tapCreatures) return inst.controller === viewer && !inst.tapped && !(cost.tap && inst.iid === src.iid) && cost.tapCreatures.filter(db, state, inst, src);
    if (cost.removeCounterFrom) return inst.controller === viewer && hasAnyCounter(inst, cost.removeCounterFrom.kind) && (cost.removeCounterFrom.n ? inst.iid !== src.iid : true) && (cost.removeCounterFrom.filter?.(db, state, inst) ?? true);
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
      const plan = manaCost && autoMana ? autoManaForCost(db, sim, viewer, manaCost, parseCost(manaCost).x * x, { abilitySource: inst }) : [];
      if (k > 0 && plan === null) break;
      const taps: Action[] = plan ?? [];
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
    // « Sacrifiez / engagez X… » : autant qu'on veut, au moins min.
    const anyMin = cost.sacrifice?.any ? cost.sacrifice.n : cost.tapCreatures?.any ? cost.tapCreatures.n : cost.removeCounterFrom?.n ? 1 : undefined;
    const anyOf = () => state.battlefield.filter((i) => state.cards[i].controller === viewer && (cost.sacrifice ? cost.sacrifice.filter(db, state, state.cards[i], inst) : !state.cards[i].tapped && !(cost.tap && i === inst.iid) && cost.tapCreatures!.filter(db, state, state.cards[i], inst))).length;
    const need = cost.removeCounterFrom?.n ? cost.removeCounterFrom.n : anyMin !== undefined ? anyOf() : minPower !== undefined ? state.battlefield.filter((i) => state.cards[i].controller === viewer && !state.cards[i].tapped && !(cost.tap && i === inst.iid) && cost.tapCreatures!.filter(db, state, state.cards[i], inst)).length : (cost.sacrifice?.n ?? cost.tapCreatures?.n ?? (cost.removeCounterFrom ? 1 : undefined) ?? cost.discard ?? 0);
    if (need > 0 && !step.costChoices) {
      setMode({
        kind: "cost",
        iid: inst.iid,
        index,
        n: need,
        zone: cost.sacrifice || cost.tapCreatures || cost.removeCounterFrom ? "battlefield" : "hand",
        label: cost.removeCounterFrom ? cost.removeCounterFrom.label : cost.sacrifice ? `Choisis ${cost.sacrifice.label}${cost.sacrifice.toHand ? "" : " à sacrifier"}` : cost.tapCreatures ? `Choisis ${cost.tapCreatures.label} à engager` : `Choisis ${need} carte(s) à défausser`,
        chosen: [],
        minPower,
        anyMin,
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
      const modal = scriptFor(db, cardData(db, inst)).spell?.modal;
      const modalKeys = new Set((modal?.entries ?? []).map((e) => e.key).filter(Boolean));
      const alts = altModes(db, state, viewer, inst);
      const castable = (key?: string) => canCastNow(db, state, viewer, inst, key);
      if (modal && modal.entries.some((e) => castable(e.key))) {
        // Sort à modes : une seule entrée, puis une liste de modes à cocher.
        out.push({ label: "Lancer (choisir les modes)…", run: () => setModalPick({ iid: inst.iid, selected: [] }) });
      } else if (canCastNow(db, state, viewer, inst)) out.push({ label: inst.playable?.free ? "Lancer sans payer son coût" : half ? `Lancer ${half}` : "Lancer", run: () => startCast(inst) });
      for (const alt of alts) if (!modalKeys.has(alt.key) && canCastNow(db, state, viewer, inst, alt.key)) out.push({ label: alt.label, run: () => startCast(inst, undefined, alt.key) });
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
    // Convocation / improvisation : pas d'entrée dans le menu, on engage les permanents au clic pendant le lancement.
    const handTap = handTapAbility(db, state, inst);
    activatedAbilities(db, state, inst).forEach((ab, i) => {
      if (i === handTap) return;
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
    if (mode.kind === "tapPay" && canTapToPay(db, state, viewer, state.cards[mode.iid], inst)) {
      payTap([inst.iid]);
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
        // Un bloqueur qui peut bloquer plusieurs créatures reste choisi tant qu'il lui reste des blocages.
        const max = maxBlocks(db, state, state.cards[selectedBlocker]);
        const mine = blocks.filter((x) => x.blocker === selectedBlocker && x.attacker !== inst.iid);
        const kept = max > 1 ? mine.slice(-(max - 1)) : [];
        setBlocks((b) => [...b.filter((x) => x.blocker !== selectedBlocker), ...kept, { blocker: selectedBlocker, attacker: inst.iid }]);
        if (kept.length + 1 >= max) setSelectedBlocker(null);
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
    if (mode.kind === "tapPay") {
      if (mode.tapped.includes(inst.iid)) return "selected";
      if (canTapToPay(db, state, viewer, state.cards[mode.iid], inst)) return "target";
    }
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
      if (inst.zone === "hand" && (lands.has(inst.iid) || (canCastNow(db, state, viewer, inst) && autoManaForSpell(db, state, viewer, inst.iid) !== null))) return "playable";
      // Convocation / improvisation : assez de permanents à engager en plus des sources de mana.
      if (inst.zone === "hand" && canCastNow(db, state, viewer, inst) && tapToPayChoices(db, state, viewer, inst).length + sources.size >= (cardData(db, inst).cmc ?? 0)) return "playable";
      // Ninjutsu : activable depuis la main ou la zone de commandement.
      if ((inst.zone === "hand" || inst.zone === "command") && activatedAbilities(db, state, inst).some((ab, i) => !!ab.cost.sacrifice?.toHand && cannotActivate(db, state, viewer, inst, i) === null)) return "playable";
      if (inst.zone === "command" && canCastNow(db, state, viewer, inst) && autoManaForSpell(db, state, viewer, inst.iid) !== null) return "playable";
      if ((inst.zone === "exile" || inst.zone === "graveyard") && (lands.has(inst.iid) || canCastNow(db, state, viewer, inst))) return "playable";
      if ((inst.zone === "hand" || inst.zone === "graveyard") && altModes(db, state, viewer, inst).some((a) => canCastNow(db, state, viewer, inst, a.key))) return "playable";
      // Permanent avec une capacité activable maintenant (hors mana) : encadré en vert.
      if (inst.zone === "battlefield" && inst.controller === viewer && activatedAbilities(db, state, inst).some((ab, i) => !ab.isMana && cannotActivate(db, state, viewer, inst, i) === null)) return "playable";
    }
    if (pending?.kind === "declareAttackers" && canAttack(db, state, inst) && inst.controller === viewer) return "playable";
    return null;
  };

  const contextFor = (inst: CardInstance) => (e: React.MouseEvent) => setMenu({ x: e.clientX, y: e.clientY, iid: inst.iid });
  return {
    initial, net, onQuit, onProgress, onReplay, onRoom, decks, deckNames, history, setHistory, state, error, setError, mode, setMode, modalPick, setModalPick, preview, setPreview, menu, setMenu, repeat, setRepeat,
    mix, setMix, tokenQuery, setTokenQuery, tokenCount, setTokenCount, openGroups, setOpenGroups, otherCounter, setOtherCounter, counterQty,
    setCounterQty, manaQty, setManaQty, loopTimes, setLoopTimes, loopDismissed, setLoopDismissed, curtainFor, setCurtainFor, useCurtain,
    setUseCurtain, autoPass, setAutoPass, autoMana, setAutoMana, setOrderTriggers, aiShown, aiSeats, isAi, aiActs, humans, seatView, setViewer, viewer, notice, spectator,
    setNotice, guest, attacks, setAttacks, defaultTarget, setDefaultTarget, attackDetail, setAttackDetail, stackBatch, setStackBatch, blocks,
    setBlocks, selectedBlocker, setSelectedBlocker, selection, setSelection, hoverStack, setHoverStack, hoverCombat, setHoverCombat, zoneView,
    setZoneView, logRef, actor, stopsNext, latest, autoPassRef, passedRef, play, dispatch, aiCount, undo, lastSpace, tapAll, me, opponents,
    teamPriority, attackChoices, attackKey, defaultAttack, attackLabel, lands, sources, pending, tryCast, startCast, choosePhy, costFits, confirmCost, confirmPay, cancelPay, payTapMany,
    tryActivate, startActivate, hiddenAway, usesOf, chooseTarget, toggleSelect, clickHand, clickBattlefield, openManual, stackTargetable,
    hoveredTargets, allBlocks, combatLinked, highlightFor, contextFor,
  };
}

export type Board = ReturnType<typeof useBoard>;
