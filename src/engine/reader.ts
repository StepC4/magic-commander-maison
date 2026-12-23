// Lecture automatique du texte Oracle des cartes simples.
//
// Le compilateur (compile.ts) reconnaît des lignes isolées (fetchlands, seigneurs, auras…). Le lecteur va plus loin :
// il comprend les phrases d'effet courantes (« Draw two cards. », « ~ deals 3 damage to any target. »,
// « Destroy target creature. », « Create a 1/1 white Soldier creature token. »…) et les place dans le bon cadre :
// éphémère ou rituel, capacité déclenchée (arrivée, mort, attaque, entretien, étape de fin) ou capacité activée.
//
// Règle d'or : TOUT OU RIEN. Le lecteur ne produit un script que s'il reconnaît chaque phrase de chaque ligne,
// sans approximation. Sinon la carte reste « non gérée » et doit être écrite à la main (dossier cards/).
// Il ne s'applique qu'aux cartes sans script écrit à la main que le compilateur seul ne gère pas entièrement :
// les cartes déjà gérées ne changent donc pas de comportement.
import type { Card, CardDb } from "../shared/cards.ts";
import type { ActivatedAbility, AbilityCost, CardScript, EventKind, TriggeredAbility } from "./cardScripts.ts";
import { grantUntilEndOfTurn, parseNumber, pump } from "./effects.ts";
import { counterItem } from "./game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, loseLife, mill, moveCard, opponents, playerName, tokenDef } from "./ops.ts";
import { battlefieldOf, cardData, isCreature } from "./characteristics.ts";
import { scry, surveil } from "./cards/lib/library.ts";
import { isValidTarget, type TargetKind, type TargetSpec } from "./targets.ts";
import type { CardInstance, GameState, Target } from "./types.ts";

// ───────────────────────── Vocabulaire ─────────────────────────

const NUM = "(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)";

/** Mots-clés que le moteur applique lui-même (characteristics.ts, combat, events.ts). */
const ENGINE_KEYWORDS = [
  "flying",
  "first strike",
  "double strike",
  "deathtouch",
  "defender",
  "haste",
  "hexproof",
  "indestructible",
  "lifelink",
  "menace",
  "reach",
  "shroud",
  "trample",
  "vigilance",
  "flash",
  "prowess",
  "infect",
  "intimidate",
  "shadow",
  "horsemanship",
  "changeling",
  "devoid",
];
/** Mots-clés qu'une créature peut gagner jusqu'à la fin du tour (pas flash, changelin… qui n'ont pas de sens ici). */
const GRANTABLE = ENGINE_KEYWORDS.filter((k) => !["flash", "changeling", "devoid", "defender"].includes(k));

const titleCase = (k: string) => k.charAt(0).toUpperCase() + k.slice(1);

/** « flying, haste, and trample » → ["Flying", "Haste", "Trample"], ou null si un mot n'est pas connu. */
function keywordList(text: string, allowed: string[]): string[] | null {
  const parts = text
    .toLowerCase()
    .split(/,\s*(?:and\s+)?|\s+and\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length || parts.some((p) => !allowed.includes(p))) return null;
  return parts.map(titleCase);
}

/** Cibles reconnues : texte anglais → sorte de cible du moteur, et libellé français. */
const TARGETS: [string, TargetKind, string][] = [
  ["any target", "any", "n'importe quelle cible"],
  ["target creature or planeswalker", "creatureOrPlaneswalker", "une créature ou un planeswalker"],
  ["target creature you control", "creatureYouControl", "une créature que tu contrôles"],
  ["target creature an opponent controls", "creatureOpponent", "une créature qu'un adversaire contrôle"],
  ["target creature you don't control", "creatureOpponent", "une créature que tu ne contrôles pas"],
  ["target nonblack creature", "nonblackCreature", "une créature non-noire"],
  ["target creature", "creature", "une créature"],
  ["target player or planeswalker", "playerOrPlaneswalker", "un joueur ou un planeswalker"],
  ["target player", "player", "un joueur"],
  ["target opponent", "opponent", "un adversaire"],
  ["target artifact or enchantment", "artifactOrEnchantment", "un artefact ou un enchantement"],
  ["target artifact", "artifact", "un artefact"],
  ["target enchantment", "enchantment", "un enchantement"],
  ["target nonland permanent an opponent controls", "nonlandPermanentOpponent", "un permanent non-terrain qu'un adversaire contrôle"],
  ["target nonland permanent you don't control", "nonlandPermanentOpponent", "un permanent non-terrain que tu ne contrôles pas"],
  ["target nonland permanent", "nonlandPermanent", "un permanent non-terrain"],
  ["target permanent you control", "permanentYouControl", "un permanent que tu contrôles"],
  ["target permanent", "permanent", "un permanent"],
  ["target land", "land", "un terrain"],
];
const TARGET_RE = TARGETS.map((t) => t[0]).join("|");

function targetSpec(phrase: string): TargetSpec | null {
  const t = TARGETS.find(([en]) => en === phrase.toLowerCase());
  return t ? { kind: t[1], label: `Cible : ${t[2]}` } : null;
}
const targetLabel = (spec: TargetSpec) => spec.label.replace(/^Cible : /, "");

/** Sujet « cette carte » : nom de la carte (remplacé par ~), « this creature », « it » dans une capacité. */
const SELF = "(?:~|this (?:creature|artifact|enchantment|land|planeswalker|Siege|Vehicle|Equipment)|it)";

// ───────────────────────── Effets ─────────────────────────

interface RunCtx {
  db: CardDb;
  state: GameState;
  controller: number;
  /** Source des blessures : le sort ou le permanent. */
  source: CardInstance | null;
  /** Cibles de cet effet (déjà vérifiées : undefined si la cible n'est plus valide). */
  targets: (Target | undefined)[];
}

interface Effect {
  targets: TargetSpec[];
  /** Résumé en français. */
  text: string;
  /** L'effet pose une question au joueur : il doit être le dernier de la ligne. */
  asks?: boolean;
  run(c: RunCtx): void;
}

const cardOf = (t: Target | undefined) => (t?.kind === "card" ? t.iid : null);

const COLORS: Record<string, Card["colors"][number]> = { white: "W", blue: "U", black: "B", red: "R", green: "G" };

/** Une phrase d'effet (terminée par un point), ou null si elle n'est pas reconnue avec certitude. */
function parseEffect(sentence: string): Effect | null {
  let m: RegExpExecArray | null;
  const s = sentence.charAt(0).toUpperCase() + sentence.slice(1);

  // Piocher
  if ((m = new RegExp(`^Draw ${NUM} cards?\\.$`, "i").exec(s))) {
    const n = parseNumber(m[1]);
    return { targets: [], text: `Pioche ${n} carte${n > 1 ? "s" : ""}`, run: ({ state, controller }) => void drawCards(state, controller, n) };
  }
  if ((m = new RegExp(`^Target player draws ${NUM} cards?\\.$`).exec(s))) {
    const n = parseNumber(m[1]);
    const spec = targetSpec("target player")!;
    return { targets: [spec], text: `Un joueur pioche ${n} carte${n > 1 ? "s" : ""}`, run: ({ state, targets }) => targets[0]?.kind === "player" && void drawCards(state, targets[0].player, n) };
  }
  // Points de vie
  if ((m = new RegExp(`^You gain ${NUM} life\\.$`).exec(s))) {
    const n = parseNumber(m[1]);
    return { targets: [], text: `Tu gagnes ${n} PV`, run: ({ state, controller }) => gainLife(state, controller, n) };
  }
  if ((m = new RegExp(`^Each opponent loses ${NUM} life\\.$`).exec(s))) {
    const n = parseNumber(m[1]);
    return { targets: [], text: `Chaque adversaire perd ${n} PV`, run: ({ state, controller }) => opponents(state, controller).forEach((o) => loseLife(state, o, n)) };
  }
  if ((m = new RegExp(`^(Target player|Target opponent) loses ${NUM} life\\.$`).exec(s))) {
    const spec = targetSpec(m[1])!;
    const n = parseNumber(m[2]);
    return { targets: [spec], text: `${titleCase(targetLabel(spec))} perd ${n} PV`, run: ({ state, targets }) => targets[0]?.kind === "player" && void loseLife(state, targets[0].player, n) };
  }
  if ((m = new RegExp(`^Each opponent loses ${NUM} life and you gain ${NUM} life\\.$`).exec(s))) {
    const [a, b] = [parseNumber(m[1]), parseNumber(m[2])];
    return {
      targets: [],
      text: `Chaque adversaire perd ${a} PV et tu gagnes ${b} PV`,
      run: ({ state, controller }) => {
        opponents(state, controller).forEach((o) => loseLife(state, o, a));
        gainLife(state, controller, b);
      },
    };
  }
  // Blessures
  if ((m = new RegExp(`^${SELF} deals ${NUM} damage to (${TARGET_RE})\\.$`, "i").exec(s))) {
    const n = parseNumber(m[1]);
    const spec = targetSpec(m[2]);
    if (!spec) return null;
    return { targets: [spec], text: `${n} blessure${n > 1 ? "s" : ""} à ${targetLabel(spec)}`, run: ({ db, state, source, targets }) => targets[0] && dealDamage(state, db, source, targets[0], n) };
  }
  if ((m = new RegExp(`^${SELF} deals ${NUM} damage to each opponent\\.$`, "i").exec(s))) {
    const n = parseNumber(m[1]);
    return {
      targets: [],
      text: `${n} blessure${n > 1 ? "s" : ""} à chaque adversaire`,
      run: ({ db, state, source, controller }) => opponents(state, controller).forEach((o) => dealDamage(state, db, source, { kind: "player", player: o }, n)),
    };
  }
  // Détruire, exiler, renvoyer en main
  if ((m = new RegExp(`^Destroy (${TARGET_RE})\\.$`, "i").exec(s))) {
    const spec = targetSpec(m[1]);
    if (!spec || spec.kind === "any" || spec.kind.startsWith("player") || spec.kind === "opponent") return null;
    return { targets: [spec], text: `Détruit ${targetLabel(spec)}`, run: ({ db, state, targets }) => cardOf(targets[0]) && void destroy(state, db, cardOf(targets[0])!) };
  }
  if ((m = new RegExp(`^Exile (${TARGET_RE})\\.$`, "i").exec(s))) {
    const spec = targetSpec(m[1]);
    if (!spec || spec.kind === "any" || spec.kind.startsWith("player") || spec.kind === "opponent") return null;
    return {
      targets: [spec],
      text: `Exile ${targetLabel(spec)}`,
      run: ({ state, targets }) => {
        const iid = cardOf(targets[0]);
        if (iid) {
          log(state, `${state.cards[iid].name} est exilé.`);
          moveCard(state, iid, "exile");
        }
      },
    };
  }
  if ((m = new RegExp(`^Return (${TARGET_RE}) to its owner's hand\\.$`, "i").exec(s))) {
    const spec = targetSpec(m[1]);
    if (!spec || spec.kind === "any" || spec.kind.startsWith("player") || spec.kind === "opponent") return null;
    return {
      targets: [spec],
      text: `Renvoie ${targetLabel(spec)} dans la main de son propriétaire`,
      run: ({ state, targets }) => {
        const iid = cardOf(targets[0]);
        if (iid) {
          log(state, `${state.cards[iid].name} retourne dans la main de son propriétaire.`);
          moveCard(state, iid, "hand");
        }
      },
    };
  }
  // Bonus jusqu'à la fin du tour
  const pumpRe = `gets? ([+-]\\d+)/([+-]\\d+)(?: and gains? (.+?))? until end of turn`;
  const kwRe = `gains? (.+?) until end of turn`;
  for (const [subject, self] of [
    [`(${TARGET_RE})`, false],
    [SELF, true],
  ] as const) {
    if ((m = new RegExp(`^${subject} ${pumpRe}\\.$`, "i").exec(s)) || (m = new RegExp(`^${subject} ${kwRe}\\.$`, "i").exec(s))) {
      const pumped = /gets? [+-]/.test(s);
      const rest = self ? m.slice(1) : m.slice(2);
      const spec = self ? null : targetSpec(m[1]);
      if (!self && (!spec || !["creature", "creatureYouControl", "creatureOpponent", "nonblackCreature"].includes(spec.kind))) return null;
      const [p, t] = pumped ? [parseInt(rest[0], 10), parseInt(rest[1], 10)] : [0, 0];
      const kwText = pumped ? rest[2] : rest[0];
      const kws = kwText ? keywordList(kwText, GRANTABLE) : [];
      if (!kws) return null;
      const what = self ? "Cette créature" : titleCase(targetLabel(spec!));
      const bits = [pumped ? `${p >= 0 ? "+" : ""}${p}/${t >= 0 ? "+" : ""}${t}` : "", kws.length ? kws.join(", ").toLowerCase() : ""].filter(Boolean).join(" et ");
      return {
        targets: spec ? [spec] : [],
        text: `${what} : ${bits} jusqu'à la fin du tour`,
        run: ({ state, source, targets }) => {
          const iid = self ? (source?.zone === "battlefield" ? source.iid : null) : cardOf(targets[0]);
          if (!iid) return;
          if (pumped) pump(state, iid, p, t);
          if (kws.length) grantUntilEndOfTurn(state, iid, ...kws);
        },
      };
    }
  }
  // Marqueurs, engager, dégager
  if ((m = new RegExp(`^Put ${NUM} \\+1/\\+1 counters? on (${TARGET_RE}|${SELF})\\.$`, "i").exec(s))) {
    const n = parseNumber(m[1]);
    const self = !new RegExp(`^(${TARGET_RE})$`, "i").test(m[2]);
    const spec = self ? null : targetSpec(m[2]);
    if (!self && (!spec || !["creature", "creatureYouControl", "creatureOpponent"].includes(spec.kind))) return null;
    return {
      targets: spec ? [spec] : [],
      text: `${n} marqueur${n > 1 ? "s" : ""} +1/+1 sur ${self ? "cette créature" : targetLabel(spec!)}`,
      run: ({ state, source, targets }) => {
        const iid = self ? (source?.zone === "battlefield" ? source.iid : null) : cardOf(targets[0]);
        if (iid) addCounters(state, iid, "+1/+1", n);
      },
    };
  }
  if ((m = new RegExp(`^(Tap|Untap) (${TARGET_RE})\\.$`, "i").exec(s))) {
    const spec = targetSpec(m[2]);
    if (!spec || spec.kind === "any" || spec.kind.startsWith("player") || spec.kind === "opponent") return null;
    const tap = m[1].toLowerCase() === "tap";
    return {
      targets: [spec],
      text: `${tap ? "Engage" : "Dégage"} ${targetLabel(spec)}`,
      run: ({ state, targets }) => {
        const iid = cardOf(targets[0]);
        if (iid) state.cards[iid].tapped = tap;
      },
    };
  }
  // Meule
  if ((m = new RegExp(`^Mill ${NUM} cards?\\.$`).exec(s))) {
    const n = parseNumber(m[1]);
    return { targets: [], text: `Meule ${n}`, run: ({ state, controller }) => void mill(state, controller, n) };
  }
  if ((m = new RegExp(`^(Target player|Target opponent) mills ${NUM} cards?\\.$`).exec(s))) {
    const spec = targetSpec(m[1])!;
    const n = parseNumber(m[2]);
    return { targets: [spec], text: `${titleCase(targetLabel(spec))} meule ${n}`, run: ({ state, targets }) => targets[0]?.kind === "player" && void mill(state, targets[0].player, n) };
  }
  // Regard, surveillance (le joueur choisit : l'effet doit être le dernier de la ligne)
  if ((m = new RegExp(`^Scry ${NUM}(?:, then draw (a card|${NUM} cards))?\\.$`).exec(s))) {
    const n = parseNumber(m[1]);
    const draw = m[2] ? (m[2] === "a card" ? 1 : parseNumber(m[3])) : 0;
    return { targets: [], asks: true, text: `Regard ${n}${draw ? `, puis pioche ${draw} carte${draw > 1 ? "s" : ""}` : ""}`, run: ({ state, controller }) => scry(state, controller, n, draw ? { draw } : {}) };
  }
  if ((m = new RegExp(`^Surveil ${NUM}\\.$`).exec(s))) {
    const n = parseNumber(m[1]);
    return { targets: [], asks: true, text: `Surveillance ${n}`, run: ({ state, controller }) => surveil(state, controller, n) };
  }
  // « Creatures you control get +1/+1 [and gain trample] until end of turn. »
  if ((m = /^Creatures you control (?:get ([+-]\d+)\/([+-]\d+)(?: and gain (.+?))?|gain (.+?)) until end of turn\.$/.exec(s))) {
    const [p, tg] = m[1] ? [parseInt(m[1], 10), parseInt(m[2], 10)] : [0, 0];
    const kws = m[3] || m[4] ? keywordList(m[3] ?? m[4], GRANTABLE) : [];
    if (!kws) return null;
    const bits = [m[1] ? `${m[1]}/${m[2]}` : "", kws.join(", ").toLowerCase()].filter(Boolean).join(" et ");
    return {
      targets: [],
      text: `Tes créatures : ${bits} jusqu'à la fin du tour`,
      run: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)))) {
          if (m![1]) pump(state, c.iid, p, tg);
          if (kws.length) grantUntilEndOfTurn(state, c.iid, ...kws);
        }
      },
    };
  }
  // Contrecarrer
  if ((m = /^Counter target (spell|creature spell)\.$/.exec(s))) {
    const spec: TargetSpec = m[1] === "spell" ? { kind: "spell", label: "Cible : un sort" } : { kind: "creatureSpell", label: "Cible : un sort de créature" };
    return {
      targets: [spec],
      text: `Contrecarre ${m[1] === "spell" ? "un sort" : "un sort de créature"}`,
      run: ({ db, state, targets }) => {
        const iid = cardOf(targets[0]);
        const item = state.stack.find((x) => x.iid === iid && !x.ability);
        if (item) counterItem(db, state, item);
      },
    };
  }
  // Jetons de créature : « Create two 1/1 white Soldier creature tokens with flying. »
  if ((m = new RegExp(`^Create ${NUM} (\\d+)/(\\d+) ((?:(?:white|blue|black|red|green)(?:,? and |, )?)+|colorless) ((?:[A-Z][a-z]+ )+)(artifact )?creature tokens?(?: with (.+?))?\\.$`).exec(s))) {
    const n = parseNumber(m[1]);
    const [pw, tg] = [parseInt(m[2], 10), parseInt(m[3], 10)];
    const colors = m[4] === "colorless" ? [] : m[4].split(/,? and |, /).map((c) => COLORS[c]);
    const types = m[5].trim();
    const kws = m[7] ? keywordList(m[7], ENGINE_KEYWORDS) : [];
    if (!kws || colors.some((c) => !c)) return null;
    // Avec « artifact », l'ordre officiel est « 1/1 colorless Thopter artifact creature token ».
    const def = tokenDef(types, `Token ${m[6] ? "Artifact " : ""}Creature — ${types}`, pw, tg, colors, kws, kws.join(", "));
    return {
      targets: [],
      text: `Crée ${n} jeton${n > 1 ? "s" : ""} ${types} ${pw}/${tg}${kws.length ? ` (${kws.join(", ").toLowerCase()})` : ""}`,
      run: ({ state, controller }) => {
        createToken(state, controller, def, n);
        log(state, `${playerName(state, controller)} crée ${n > 1 ? `${n} jetons` : "un jeton"} ${types} ${pw}/${tg}.`);
      },
    };
  }
  return null;
}

/** Une suite de phrases d'effet (« Destroy target creature. Draw a card. »), ou null. */
function parseEffects(text: string, itIsSelf: boolean): Effect | null {
  // « Scry 1. Draw a card. » (Opt) : la pioche vient après le regard, comme « Scry 1, then draw a card. »
  text = text.replace(/\b(Scry \w+)\. Draw (a card|\w+ cards)\./g, "$1, then draw $2.");
  const sentences = text.match(/[^.]+\./g);
  if (!sentences || sentences.join("").replace(/\s+/g, "") !== text.replace(/\s+/g, "")) return null;
  const effects: Effect[] = [];
  for (const [i, raw] of sentences.entries()) {
    // « it » désigne la carte elle-même seulement en tête d'une capacité (« When this creature dies, it deals… ») ;
    // ailleurs il renvoie à une cible précédente (« Untap target creature. It gets… ») : à écrire à la main.
    if (/^it\b/i.test(raw.trim()) && (!itIsSelf || i > 0)) return null;
    const e = parseEffect(raw.trim());
    if (!e) return null;
    effects.push(e);
  }
  // Un effet qui pose une question doit venir en dernier (sinon la suite se résoudrait avant la réponse).
  if (effects.slice(0, -1).some((e) => e.asks)) return null;
  return {
    targets: effects.flatMap((e) => e.targets),
    text: effects.map((e) => e.text).join(". "),
    asks: effects.some((e) => e.asks),
    run(c) {
      let i = 0;
      for (const e of effects) {
        e.run({ ...c, targets: c.targets.slice(i, i + e.targets.length) });
        i += e.targets.length;
      }
    },
  };
}

/** Exécute un effet en vérifiant ses cibles : une cible devenue illégale est ignorée ; si toutes le sont, rien ne se passe. */
function runChecked(effect: Effect, db: CardDb, state: GameState, controller: number, source: CardInstance | null, sourceIid: string | undefined, targets: Target[], label: string) {
  const checked = effect.targets.map((spec, i) => (targets[i] && isValidTarget(state, db, spec, targets[i], controller, sourceIid) ? targets[i] : undefined));
  if (effect.targets.length && checked.every((t) => !t)) {
    log(state, `${label} : plus aucune cible valide, sans effet.`);
    return;
  }
  effect.run({ db, state, controller, source, targets: checked });
}

// ───────────────────────── Lignes ─────────────────────────

const TRIGGERS: [RegExp, EventKind, string, Partial<TriggeredAbility>][] = [
  [new RegExp(`^When ${SELF} enters, (.+)$`, "i"), "etb", "Arrivée", {}],
  [new RegExp(`^When ${SELF} dies, (.+)$`, "i"), "dies", "Meurt", { fromGraveyard: true }],
  [new RegExp(`^Whenever ${SELF} attacks, (.+)$`, "i"), "attacks", "Attaque", {}],
  [/^At the beginning of your upkeep, (.+)$/, "upkeep", "Entretien", {}],
  [/^At the beginning of your end step, (.+)$/, "endStep", "Étape de fin", {}],
];

function triggerLine(line: string): TriggeredAbility | null {
  for (const [re, event, label, extra] of TRIGGERS) {
    const m = re.exec(line);
    if (!m) continue;
    const effect = parseEffects(m[1], true);
    if (!effect) return null;
    const own = event === "upkeep" || event === "endStep";
    return {
      label: `${label} : ${effect.text}`,
      event,
      condition: own ? (_db, _s, me, e) => e.player === me.controller : (_db, _s, me, e) => e.iid === me.iid,
      targets: effect.targets.length ? effect.targets : undefined,
      ...extra,
      resolve: ({ db, state, controller, source, targets }) => runChecked(effect, db, state, controller, source ?? null, source?.iid, targets, label),
    };
  }
  return null;
}

/** Coût d'une capacité activée : « {2}{R}, {T}, Sacrifice this creature, Pay 2 life ». */
function parseCost(text: string): AbilityCost | null {
  const cost: AbilityCost = {};
  let mana = "";
  for (const part of text.split(/,\s*/)) {
    if (/^(\{(?:[WUBRGC]|\d+|[WUBRG]\/[WUBRGP])\})+$/.test(part)) mana += part;
    else if (part === "{T}") cost.tap = true;
    else if (new RegExp(`^Sacrifice ${SELF}$`, "i").test(part)) cost.sacrificeSelf = true;
    else if (/^Pay (\d+) life$/.test(part)) cost.life = parseInt(/\d+/.exec(part)![0], 10);
    else return null;
  }
  if (mana) cost.mana = mana;
  return cost;
}

function activatedLine(line: string): ActivatedAbility | null {
  // Capacités de loyauté : « +1: … », « −2: … ».
  let m = /^([+−-]\d+|0): (.+)$/.exec(line);
  let cost: AbilityCost | null;
  let body: string;
  let sorcery = false;
  if (m) {
    cost = { loyalty: parseInt(m[1].replace("−", "-"), 10) };
    body = m[2];
    sorcery = true;
  } else {
    m = /^([^:"]+): (.+)$/.exec(line);
    if (!m) return null;
    cost = parseCost(m[1]);
    body = m[2];
  }
  if (!cost || /\bAdd \{/.test(body)) return null;
  let oncePerTurn = false;
  if (/ Activate only as a sorcery\.$/.test(body)) {
    sorcery = true;
    body = body.replace(/ Activate only as a sorcery\.$/, "");
  } else if (/ Activate only once each turn\.$/.test(body)) {
    oncePerTurn = true;
    body = body.replace(/ Activate only once each turn\.$/, "");
  }
  const effect = parseEffects(body, true);
  if (!effect) return null;
  const costText = m[1];
  return {
    label: `${costText} : ${effect.text}`,
    cost,
    targets: effect.targets.length ? effect.targets : undefined,
    sorcery: sorcery || undefined,
    oncePerTurn: oncePerTurn || undefined,
    resolve: ({ db, state, controller, source, targets }) => runChecked(effect, db, state, controller, source ?? null, source?.iid, targets, costText),
  };
}

/** Ligne de mots-clés seuls, tous appliqués par le moteur (« Flying, haste », « Prowess »). */
function keywordLine(line: string): boolean {
  return keywordList(line, ENGINE_KEYWORDS) !== null || ENGINE_LINES.test(line);
}

/** Lignes que le moteur lit lui-même dans le texte de la carte (characteristics.ts, combat.ts). */
const ENGINE_LINES = /^This creature (?:can't block|can't be blocked|attacks each combat if able)\.$/;

function textLines(card: Card): string[] {
  return card.oracleText
    .replaceAll(card.name, "~")
    .split("\n")
    .map((l) => l.replace(/\s*\([^)]*\)/g, "").trim())
    .filter(Boolean);
}

/**
 * Lit une carte entière. `compileLine` est le compilateur ligne à ligne (pour les lignes qu'il connaît déjà :
 * seigneurs, auras, équipements, mana…). Renvoie null si une seule ligne n'est pas reconnue avec certitude.
 */
export function readCard(card: Card, compileLine: (line: string) => Partial<CardScript> | null): Partial<CardScript> | null {
  if (card.faces || card.layout !== "normal") return null;
  const lines = textLines(card);
  if (!lines.length) return null;
  const isSpell = /\b(Instant|Sorcery)\b/.test(card.typeLine);
  const out: Partial<CardScript> & { activated: ActivatedAbility[]; triggered: TriggeredAbility[] } = { activated: [], triggered: [], statics: [], costReductions: [], etb: {}, complete: true };

  if (isSpell) {
    // Un éphémère ou un rituel : toutes les lignes forment l'effet du sort (« Flash »… n'a pas de sens ici).
    const effect = parseEffects(lines.join(" "), false);
    if (!effect) return null;
    out.spell = {
      targets: effect.targets,
      summary: effect.text + ".",
      resolve: ({ db, state, controller, item, source }) => {
        const self = item.iid ? (state.cards[item.iid] ?? null) : (source ?? null);
        runChecked(effect, db, state, controller, self, item.iid, item.targets, card.name);
      },
    };
    return out;
  }

  for (const line of lines) {
    if (keywordLine(line)) continue;
    const trig = triggerLine(line);
    if (trig) {
      out.triggered.push(trig);
      continue;
    }
    const act = activatedLine(line);
    if (act) {
      out.activated.push(act);
      continue;
    }
    const compiled = compileLine(line);
    if (!compiled) return null;
    out.activated.push(...(compiled.activated ?? []));
    out.triggered.push(...(compiled.triggered ?? []));
    out.statics!.push(...(compiled.statics ?? []));
    out.costReductions!.push(...(compiled.costReductions ?? []));
    Object.assign(out.etb!, compiled.etb ?? {});
    if (compiled.spell) out.spell = compiled.spell;
  }
  return out;
}

