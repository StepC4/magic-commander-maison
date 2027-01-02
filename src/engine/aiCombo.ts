// Combos gagnants joués volontairement par l'IA.
//
// La simulation générale de l'IA (ai.ts) regarde un ou deux coups à l'avance : elle ne voit pas
// qu'en activant Kiki-Jiki sur Pestermite, puis encore, puis encore… elle gagne la partie.
// Ici, on reconnaît les combos connus quand leurs pièces sont réunies et on les joue jusqu'au bout,
// en s'appuyant sur la répétition des boucles du moteur (loop.ts) une fois le premier tour de boucle joué :
//  - Kiki-Jiki + Pestermite / Deceiver Exarch : des copies avec célérité, autant qu'il en faut pour tuer
//    tous les adversaires en un combat (ou avec Purphoros, sans même attaquer) ;
//  - Animar (3 marqueurs ou plus) + Ancestral Statue : la Statue gratuite se renvoie elle-même en boucle,
//    chaque lancement ajoute un marqueur à Animar ; puis Walking Ballista avec un X énorme (gratuite grâce
//    à Animar) retire ses marqueurs pour tuer chaque adversaire. Avec Purphoros, la boucle tue directement.
import { isActive, isOpponent } from "./teams.ts";
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isCreature, power } from "./characteristics.ts";
import { abilityList, applyAction, canAttack, planAutoTap, planManaPayment } from "./game.ts";
import { MAX_LOOP_REPEAT } from "./loop.ts";
import { sliverComboChoice, sliverComboPlan } from "./aiSliver.ts";
import type { Action, Attack, CardInstance, GameState, Pending } from "./types.ts";

const KIKI = "Kiki-Jiki, Mirror Breaker";
/** Créatures dont l'arrivée dégage un permanent : copiées par Kiki-Jiki, elles le dégagent. */
const UNTAPPERS = new Set(["Pestermite", "Deceiver Exarch"]);
const ANIMAR = "Animar, Soul of Elements";
const STATUE = "Ancestral Statue";
const BALLISTA = "Walking Ballista";
const PURPHOROS = "Purphoros, God of the Forge";
/** Pioche à chaque créature lancée : la boucle de la Statue pioche aussi. */
const DRAW_ON_CAST = new Set(["Beast Whisperer"]);
const ALUREN = "Aluren";
const PAINTER = "Painter's Servant";
/** Créatures qui renvoient une créature dans la main en arrivant (elles-mêmes, pour boucler avec Aluren). */
const BOUNCERS = ["Shrieking Drake", "Man-o'-War"];

const safe = <T>(f: () => T, fallback: T): T => {
  try {
    return f();
  } catch {
    return fallback;
  }
};

function tryActions(db: CardDb, s: GameState, actions: Action[]): GameState | null {
  try {
    let t = s;
    for (const a of actions) t = applyAction(db, t, a);
    return t;
  } catch {
    return null;
  }
}

const nameOf = (db: CardDb, inst: CardInstance | undefined) => (inst ? safe(() => cardData(db, inst).name, inst.name) : "");
const mine = (db: CardDb, s: GameState, me: number, name: string) => battlefieldOf(s, me).filter((i) => nameOf(db, i) === name);
const inHand = (s: GameState, me: number, name: string) => s.players[me].hand.find((i) => s.cards[i]?.name === name);
const foes = (s: GameState, me: number) => s.players.filter((q) => isOpponent(s, me, q.id) && !q.lost);
const totalLife = (s: GameState, me: number) => foes(s, me).reduce((n, q) => n + Math.max(0, q.life), 0);
const hasPurphoros = (db: CardDb, s: GameState, me: number) => mine(db, s, me, PURPHOROS).length > 0;
const quietMain = (s: GameState, me: number) =>
  isActive(s, me) && (s.step === "main1" || s.step === "main2") && !s.stack.length && !s.pending && s.winner === null;

// ───────────────────────── Kiki-Jiki ─────────────────────────

/** Copies de Kiki-Jiki déjà créées ce tour (jetons sacrifiés à la fin du tour, prêts à attaquer). */
function kikiCopies(db: CardDb, s: GameState, me: number): CardInstance[] {
  return battlefieldOf(s, me).filter((i) => i.isToken && i.sacrificeAtEnd && UNTAPPERS.has(nameOf(db, i)));
}

/** Nombre de copies qu'il faut pour tuer tous les adversaires en un combat (chaque bloqueur arrête une copie). */
function kikiNeeded(db: CardDb, s: GameState, me: number, model: CardInstance): number {
  if (hasPurphoros(db, s, me)) {
    // Chaque copie qui arrive inflige 2 blessures à chaque adversaire.
    return Math.ceil(Math.max(0, ...foes(s, me).map((q) => q.life)) / 2) + 1;
  }
  const pw = Math.max(1, safe(() => power(db, s, model), 1));
  let n = 0;
  for (const q of foes(s, me)) {
    const blockers = battlefieldOf(s, q.id).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false)).length;
    n += Math.ceil(Math.max(0, q.life) / pw) + blockers + 2;
  }
  return n;
}

function kikiPlan(db: CardDb, s: GameState, me: number): Action[] | null {
  // Avant le combat, pour que les copies attaquent (avec Purphoros, n'importe quand dans sa phase principale).
  if (!quietMain(s, me)) return null;
  if (s.step !== "main1" && !hasPurphoros(db, s, me)) return null;
  const kiki = mine(db, s, me, KIKI)[0];
  if (!kiki) return null;
  const models = battlefieldOf(s, me)
    .filter((i) => UNTAPPERS.has(nameOf(db, i)))
    .sort((a, b) => Number(a.isToken) - Number(b.isToken) || safe(() => power(db, s, b) - power(db, s, a), 0));
  if (!models.length) return null;
  const model = models[0];
  const have = kikiCopies(db, s, me).length;
  const need = kikiNeeded(db, s, me, model);
  // Assez de copies : on passe au combat (sans recréer des copies inutiles, qui ralentissent la partie).
  if (have >= need) return s.step === "main1" && !hasPurphoros(db, s, me) ? [{ type: "pass", player: me }] : null;
  // Le premier tour de boucle est joué : on répète autant qu'il faut.
  if (s.loopOffer?.player === me && s.loopOffer.label.includes(KIKI)) {
    // Pas d'essai préalable : répéter des dizaines de fois coûte cher, et la répétition s'arrête proprement si un tour échoue.
    return [{ type: "repeatLoop", player: me, times: Math.min(MAX_LOOP_REPEAT, need - have) }];
  }
  if (kiki.tapped) return null;
  const a: Action[] = [{ type: "activate", player: me, iid: kiki.iid, ability: 0, targets: [{ kind: "card", iid: model.iid }] }];
  return tryActions(db, s, a) ? a : null;
}

/** La copie arrive : son déclenchement dégage Kiki-Jiki. */
function kikiUntap(db: CardDb, s: GameState, p: Pending): Action[] | null {
  const me = p.player;
  // Deceiver Exarch : le mode « dégager un permanent que tu contrôles » se choisit d'abord (mise sur la pile).
  if (p.kind === "chooseMode" && p.key === "triggerMode") {
    const item = p.data.item as { source?: string } | undefined;
    const src = s.cards[item?.source ?? ""];
    if (!src || !UNTAPPERS.has(nameOf(db, src)) || !mine(db, s, me, KIKI).some((i) => i.tapped)) return null;
    const k = (p.data.combos as number[][]).findIndex((c) => c.length === 1 && c[0] === 0);
    return k < 0 ? null : [{ type: "choose", player: me, mode: k }];
  }
  if (p.kind !== "triggerTargets") return null;
  const src = s.cards[p.item.source ?? ""];
  if (!src || !UNTAPPERS.has(nameOf(db, src))) return null;
  const kiki = mine(db, s, me, KIKI).find((i) => i.tapped);
  if (!kiki) return null;
  const a: Action[] = [{ type: "choose", player: me, targets: [{ kind: "card", iid: kiki.iid }] }];
  return tryActions(db, s, a) ? a : null;
}

// ───────────────────────── Animar + Ancestral Statue (+ Walking Ballista) ─────────────────────────

function animarCounters(s: GameState, animar: CardInstance | undefined): number {
  return animar?.counters["+1/+1"] ?? 0;
}

/** Nombre de marqueurs à mettre sur Animar avant d'arrêter la boucle de la Statue. */
function loopTarget(db: CardDb, s: GameState, me: number, counters: number): number {
  const life = totalLife(s, me);
  let target: number;
  // Purphoros : chaque créature qui arrive inflige 2 blessures à chaque adversaire, la boucle tue directement.
  if (hasPurphoros(db, s, me)) target = counters + Math.ceil(Math.max(0, ...foes(s, me).map((q) => q.life)) / 2) + 1;
  // Walking Ballista en main (ou en jeu, la Statue la renverra) : X = total des points de vie adverses, pour 2X de mana générique.
  else if (inHand(s, me, BALLISTA) || mine(db, s, me, BALLISTA).length) target = 2 * life + 2;
  // Sans finisseur : un gros Animar (blessures de commandant) et toutes les créatures gratuites.
  else target = Math.max(counters, 30);
  // La boucle pioche (Beast Whisperer) : ne pas vider sa bibliothèque.
  const draws = battlefieldOf(s, me).filter((i) => DRAW_ON_CAST.has(nameOf(db, i))).length;
  if (draws) target = Math.min(target, counters + Math.floor((s.players[me].library.length - 3) / draws));
  return target;
}

/** Créature qui se renvoie elle-même dans la main et qu'on peut relancer gratuitement : la boucle d'Animar. */
function bouncerInHand(db: CardDb, s: GameState, me: number, counters: number, animar: boolean): { iid: string; name: string; mode?: string } | null {
  const statue = inHand(s, me, STATUE);
  // Ancestral Statue ({4}) : gratuite dès qu'Animar a 4 marqueurs (le lancement en ajoute un).
  if (statue && animar && counters >= 3) return { iid: statue, name: STATUE };
  // Aluren : Shrieking Drake et Man-o'-War se lancent sans payer leur coût.
  if (s.battlefield.some((i) => s.cards[i]?.name === ALUREN && !s.cards[i].suppressed)) {
    for (const name of BOUNCERS) {
      const iid = inHand(s, me, name);
      if (iid) return { iid, name, mode: "aluren" };
    }
  }
  return null;
}

/** Lancer une carte de sa main en payant automatiquement (X compris). */
function castFromHand(db: CardDb, s: GameState, me: number, iid: string, x = 0, mode?: string): Action[] | null {
  const taps = safe(() => planAutoTap(db, s, me, iid, x, mode), null);
  if (!taps) return null;
  const a: Action[] = [
    ...taps.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })),
    { type: "cast", player: me, iid, x, targets: [], ...(mode ? { mode } : {}) },
  ];
  return tryActions(db, s, a) ? a : null;
}

/** Plus grand X payable pour Walking Ballista (Animar réduit aussi le coût de X). */
function ballistaX(db: CardDb, s: GameState, me: number, iid: string, counters: number): number {
  const sources = battlefieldOf(s, me).filter((i) => !i.tapped).length + Object.values(s.players[me].manaPool).reduce((a, b) => a + b, 0);
  let x = Math.floor((counters + sources) / 2);
  // Recherche par dichotomie du plus grand X qu'on sait payer.
  let lo = 0;
  let hi = x;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (safe(() => planAutoTap(db, s, me, iid, mid), null)) lo = mid;
    else hi = mid - 1;
  }
  x = lo;
  return x;
}

/** Tirs de Walking Ballista : d'abord les adversaires qu'on peut achever, les plus faibles en premier. */
function ballistaShots(s: GameState, me: number, ballista: CardInstance): Action[] {
  let left = ballista.counters["+1/+1"] ?? 0;
  const out: Action[] = [];
  for (const q of [...foes(s, me)].sort((a, b) => a.life - b.life)) {
    const n = Math.max(0, q.life);
    if (n > left) continue;
    for (let k = 0; k < n; k++) out.push({ type: "activate", player: me, iid: ballista.iid, ability: 1, targets: [{ kind: "player", player: q.id }] });
    left -= n;
  }
  return out;
}

function bounceLoopPlan(db: CardDb, s: GameState, me: number): Action[] | null {
  if (!quietMain(s, me)) return null;
  // Walking Ballista en jeu avec assez de marqueurs : on tire sur les adversaires qu'elle peut tuer.
  for (const b of mine(db, s, me, BALLISTA)) {
    const shots = ballistaShots(s, me, b);
    // Seulement si cela tue quelqu'un (sinon les marqueurs servent mieux plus tard).
    if (shots.length && tryActions(db, s, shots)) return shots;
  }
  const animar = mine(db, s, me, ANIMAR)[0];
  // La boucle rapporte des marqueurs sur Animar, ou des blessures avec Purphoros.
  if (!animar && !hasPurphoros(db, s, me)) return null;
  const counters = animarCounters(s, animar);
  const target = loopTarget(db, s, me, counters);
  const life = totalLife(s, me);
  // Walking Ballista en main avec assez de marqueurs sur Animar : X = de quoi tuer tout le monde.
  const ballistaHand = inHand(s, me, BALLISTA);
  const bouncer = bouncerInHand(db, s, me, counters, !!animar);
  if (ballistaHand && animar) {
    const x = ballistaX(db, s, me, ballistaHand, counters);
    if (x >= life || (x >= 2 && !bouncer && x >= Math.min(...foes(s, me).map((q) => q.life)))) {
      const a = castFromHand(db, s, me, ballistaHand, Math.min(x, life));
      if (a) return a;
    }
  }
  // Boucle déjà amorcée : la répéter jusqu'au nombre de marqueurs (ou de blessures) voulu.
  const looping = s.loopOffer?.player === me && [STATUE, ...BOUNCERS].some((n) => s.loopOffer!.label.includes(n));
  if (looping && counters < target) {
    // Purphoros : on compte les répétitions à partir des points de vie restants (les marqueurs ne sont qu'un bonus).
    const times = hasPurphoros(db, s, me) ? Math.ceil(Math.max(0, ...foes(s, me).map((q) => q.life)) / 2) + 1 : target - counters;
    return [{ type: "repeatLoop", player: me, times: Math.min(MAX_LOOP_REPEAT, Math.max(1, times)) }];
  }
  if (!bouncer) return null;
  // Lancer la Statue (ou le Drake avec Aluren) pour amorcer la boucle.
  if (counters < target) return castFromHand(db, s, me, bouncer.iid, 0, bouncer.mode);
  // Assez de marqueurs mais Walking Ballista déjà en jeu, trop petite : la Statue la renvoie pour la relancer en grand.
  const small = mine(db, s, me, BALLISTA).find((b) => (b.counters["+1/+1"] ?? 0) < life);
  if (small && bouncer.name === STATUE && counters >= 2 * life) return castFromHand(db, s, me, bouncer.iid);
  return null;
}

/** Recherches de créature qui défaussent une créature : elles trouvent la pièce qui manque au combo d'Animar. */
const CREATURE_TUTORS = ["Survival of the Fittest", "Fauna Shaman"];
/** Créatures à ne jamais défausser pour une recherche : les pièces du combo. */
const KEEP = new Set([STATUE, BALLISTA, PURPHOROS, KIKI, ...UNTAPPERS, ANIMAR]);

/** Pièce qui manque au combo d'Animar (3 marqueurs ou plus) et qu'on peut aller chercher dans la bibliothèque. */
function animarWanted(db: CardDb, s: GameState, me: number): string | null {
  const animar = mine(db, s, me, ANIMAR)[0];
  if (!animar || animarCounters(s, animar) < 3) return null;
  const here = (name: string) => !!inHand(s, me, name) || mine(db, s, me, name).length > 0;
  let wanted: string | null = null;
  if (!here(STATUE)) wanted = STATUE;
  else if (!here(BALLISTA) && !hasPurphoros(db, s, me)) wanted = BALLISTA;
  return wanted && s.players[me].library.some((i) => s.cards[i]?.name === wanted) ? wanted : null;
}

/** Recherche pendant que le combo d'Animar se prépare : la pièce qui manque (et pas Painter's Servant, moins décisif). */
export function animarSearch(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "search" || p.max < 1 || p.min > 1) return null;
  const wanted = animarWanted(db, s, p.player);
  const pick = wanted && p.options.find((i) => s.cards[i]?.name === wanted);
  if (!pick) return null;
  const a: Action[] = [{ type: "choose", player: p.player, iids: [pick] }];
  return tryActions(db, s, a) ? a : null;
}

/**
 * Animar a ses marqueurs : on cherche d'abord la pièce qui manque (Ancestral Statue, puis Walking Ballista)
 * avec Survival of the Fittest ou Fauna Shaman, en défaussant une créature qui n'est pas une pièce du combo.
 * Sans cela, l'IA lançait d'abord ses autres créatures (Mulldrifter…) et n'avait plus que Walking Ballista à défausser.
 */
function animarTutorPlan(db: CardDb, s: GameState, me: number): Action[] | null {
  if (!quietMain(s, me) || !animarWanted(db, s, me)) return null;
  const q = s.players[me];
  const fodder = q.hand
    .filter((i) => !KEEP.has(s.cards[i]?.name ?? "") && safe(() => isCreature(cardData(db, s.cards[i])), false))
    .sort((a, b) => safe(() => cardData(db, s.cards[a]).cmc - cardData(db, s.cards[b]).cmc, 0));
  if (!fodder.length) return null;
  for (const name of CREATURE_TUTORS) {
    for (const inst of mine(db, s, me, name)) {
      const index = safe(() => abilityList(db, s, inst), []).findIndex(({ ab }) => !ab.isMana && /défausser une créature : chercher une créature/.test(ab.label));
      if (index < 0) continue;
      const taps = safe(() => planManaPayment(db, s, me, "{G}", 0, { abilitySource: inst }), null);
      if (!taps) continue;
      const a: Action[] = [
        ...taps.map((m): Action => ({ type: "tapForMana", player: me, iid: m.iid, color: m.color })),
        { type: "activate", player: me, iid: inst.iid, ability: index, targets: [], costChoices: [fodder[0]] },
      ];
      if (tryActions(db, s, a)) return a;
    }
  }
  return null;
}

/** Le renvoyeur arrive : il se renvoie lui-même (boucle), ou renvoie Walking Ballista pour la relancer avec un gros X. */
function loopBounce(db: CardDb, s: GameState, p: Pending): Action[] | null {
  const me = p.player;
  let source: string | undefined;
  if (p.kind === "choosePermanents" && (p.key === "bounceToHand" || p.key === "bounceOwn")) source = [STATUE, ...BOUNCERS].find((n) => p.prompt.startsWith(n));
  else if (p.kind === "triggerTargets") source = BOUNCERS.find((n) => nameOf(db, s.cards[p.item.source ?? ""]) === n);
  if (!source) return null;
  const animar = mine(db, s, me, ANIMAR)[0];
  const counters = animarCounters(s, animar);
  if (source === STATUE && (!animar || counters < 3)) return null;
  if (source !== STATUE && !s.battlefield.some((i) => s.cards[i]?.name === ALUREN)) return null;
  if (!animar && !hasPurphoros(db, s, me)) return null;
  const options = p.kind === "choosePermanents" ? p.options : null;
  const pick = (iid: string | undefined): Action[] | null => {
    if (!iid || (options && !options.includes(iid))) return null;
    const a: Action[] = options ? [{ type: "choose", player: me, iids: [iid] }] : [{ type: "choose", player: me, targets: [{ kind: "card", iid }] }];
    return tryActions(db, s, a) ? a : null;
  };
  const life = totalLife(s, me);
  const ballista = mine(db, s, me, BALLISTA).find((b) => (b.counters["+1/+1"] ?? 0) < life);
  if (ballista && animar && counters >= 2 * life) {
    const a = pick(ballista.iid);
    if (a) return a;
  }
  // Le renvoyeur qui vient d'arriver : le plus récent de ce nom.
  const selves = mine(db, s, me, source);
  return pick(selves[selves.length - 1]?.iid);
}

// ───────────────────────── Attaque de la victoire ─────────────────────────

/**
 * Répartition des attaquants qui tue tous les adversaires (ou, après un combo de Kiki-Jiki, le plus possible) :
 * chaque adversaire reçoit assez de puissance pour ses points de vie, plus un attaquant par bloqueur possible.
 */
export function comboAttacks(db: CardDb, s: GameState, me: number): Attack[] | null {
  const attackers = battlefieldOf(s, me).filter((i) => safe(() => canAttack(db, s, i), false));
  if (attackers.length < 2) return null;
  const copies = kikiCopies(db, s, me).length;
  const pw = (i: CardInstance) => Math.max(0, safe(() => power(db, s, i), 0));
  const pool = [...attackers].sort((a, b) => pw(b) - pw(a));
  const targets = [...foes(s, me)].map((q) => ({
    q,
    blockers: battlefieldOf(s, q.id).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false)).length,
  }));
  // Les adversaires les plus faciles à tuer d'abord.
  targets.sort((a, b) => a.q.life + a.blockers * 2 - (b.q.life + b.blockers * 2));
  const attacks: Attack[] = [];
  let killed = 0;
  for (const { q, blockers } of targets) {
    // Les bloqueurs arrêtent les plus gros attaquants : sans eux, le reste doit suffire.
    const group: CardInstance[] = [];
    const through = () => group.slice(blockers).reduce((n, g) => n + pw(g), 0);
    while (pool.length && through() < q.life) group.push(pool.shift()!);
    if (through() < q.life) {
      pool.unshift(...group);
      break;
    }
    killed++;
    for (const g of group) attacks.push({ attacker: g.iid, defender: q.id });
  }
  const all = killed === targets.length;
  if (!all && !(copies >= 3 && killed > 0)) return null;
  // Le reste attaque aussi (les copies sont sacrifiées à la fin du tour de toute façon) : sur le dernier adversaire visé.
  const rest = targets[Math.min(killed, targets.length - 1)].q.id;
  if (!all) for (const a of pool) if (a.isToken && a.sacrificeAtEnd) attacks.push({ attacker: a.iid, defender: rest });
  const decl: Action[] = [{ type: "declareAttackers", player: me, attacks }];
  return tryActions(db, s, decl) ? attacks : null;
}

// ───────────────────────── Painter's Servant + Animar ─────────────────────────

/**
 * Painter's Servant sur blanc (ou noir) : toutes les cartes deviennent blanches, et Animar (protection contre le blanc
 * et le noir) ne peut plus être bloqué ni ciblé par les sorts et capacités adverses. Un gros Animar tue alors un joueur
 * par tour (21 blessures de commandant).
 */
function painterColor(db: CardDb, s: GameState, p: Pending): Action[] | null {
  if (p.kind !== "chooseMode" || p.key !== "sprawlColor") return null;
  const src = s.cards[(p.data.iid as string | undefined) ?? ""];
  if (!src || src.name !== PAINTER) return null;
  const me = p.player;
  const animarOwned = mine(db, s, me, ANIMAR).length > 0 || stillHas(s, me, ANIMAR);
  if (!animarOwned) return null;
  const mode = p.modes.indexOf("Blanc");
  if (mode < 0) return null;
  const a: Action[] = [{ type: "choose", player: me, mode }];
  return tryActions(db, s, a) ? a : null;
}

// ───────────────────────── Pièces gardées pour le combo ─────────────────────────

/** Le joueur a-t-il encore une carte de ce nom à jouer (main, bibliothèque, champ de bataille, zone de commandement) ? */
function stillHas(s: GameState, me: number, name: string): boolean {
  return Object.values(s.cards).some((c) => c.owner === me && c.name === name && c.zone !== "graveyard" && c.zone !== "exile");
}

/**
 * Ne pas lancer une pièce de combo pour sa petite valeur : Ancestral Statue tant qu'Animar n'a pas ses 3 marqueurs
 * (elle renverrait un autre permanent et resterait coincée en jeu), Walking Ballista avec un petit X alors qu'Animar
 * et la Statue peuvent lui donner un X énorme. Les coups du combo lui-même passent par comboPriority.
 */
export function comboHold(db: CardDb, s: GameState, me: number, iid: string): boolean {
  const name = s.cards[iid]?.name;
  // Shrieking Drake / Man-o'-War : gardés quand Aluren est en main (la boucle arrive au tour suivant).
  if (name && BOUNCERS.includes(name)) return !!inHand(s, me, ALUREN) && !s.battlefield.some((i) => s.cards[i]?.name === ALUREN);
  if (name !== STATUE && name !== BALLISTA) return false;
  const animarHere = mine(db, s, me, ANIMAR)[0];
  const animarOwned = !!animarHere || s.players[me].command.some((i) => s.cards[i]?.name === ANIMAR);
  if (!animarOwned) return false;
  // Statue : seulement pour la boucle, et pas au-delà du nombre de marqueurs voulu (sinon elle tournerait sans fin).
  if (name === STATUE) {
    const counters = animarCounters(s, animarHere);
    return counters < 3 || counters >= loopTarget(db, s, me, counters);
  }
  // Walking Ballista : gardée tant qu'une boucle peut nourrir Animar.
  return stillHas(s, me, STATUE) || (stillHas(s, me, ALUREN) && BOUNCERS.some((n) => stillHas(s, me, n)));
}

// ───────────────────────── Points d'entrée ─────────────────────────

/** Coup de combo à jouer quand l'IA a la priorité (ou null s'il n'y en a pas). */
export function comboPriority(db: CardDb, s: GameState, me: number): Action[] | null {
  return kikiPlan(db, s, me) ?? animarTutorPlan(db, s, me) ?? bounceLoopPlan(db, s, me) ?? safe(() => sliverComboPlan(db, s, me), null);
}

/** Choix en attente pendant un combo (cible du déclenchement, carte renvoyée…). */
export function comboChoice(db: CardDb, s: GameState, p: Pending): Action[] | null {
  return kikiUntap(db, s, p) ?? loopBounce(db, s, p) ?? painterColor(db, s, p) ?? safe(() => sliverComboChoice(db, s, p), null);
}

