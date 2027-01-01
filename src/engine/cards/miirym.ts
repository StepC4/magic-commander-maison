// Cartes du deck « Miirym, Sentinel Wyrm » (bracket 3, Archidekt) : Dragons, copies, mana gardé.
// Règles ajoutées au moteur pour ces cartes :
// - game/turns.ts : mana gardé jusqu'à la fin du tour (Player.keptMana, RestrictedMana.keepTurn : Klauth, Savage Ventmaw) ;
// - game/lands.ts : Tarnished Citadel (3 blessures), Maelstrom of the Spirit Dragon (mana « dragonOmen »), mana « spell » ;
// - ops.ts : Twinflame Tyrant (blessures doublées, modifyDamage), carte défaussée ce tour (Mayhem : CardInstance.discardedTurn) ;
// - game/stack.ts : Domri (sorts de créature non contrecarrables ce tour-ci) ;
// - game/stateBased.ts : règle des légendes (Sakashima of a Thousand Faces, noms imposés de Sakashima the Impostor et de Chameleon).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, power, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, log, moveCard, opponents, playerName, random, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { copyTokens } from "./lib/actions.ts";
import { alive, choose, createTreasures, make, self, targetCard } from "./lib/base.ts";
import { enterAsCopy, fight, FIGHT_TARGETS } from "./lib/common.ts";
import { fixEtbController } from "./lib/zones.ts";

// ───────────────────────── Aides ─────────────────────────

const DRAGON_6 = tokenDef("Dragon", "Token Creature — Dragon", 6, 6, ["R"], ["Flying"]);
const DRAGON_DEVOUR = tokenDef("Dragon", "Token Creature — Dragon", 1, 1, ["R", "G"], ["Flying"], "Flying\nDevour 2 (As this enters, you may sacrifice any number of creatures. It enters with twice that many +1/+1 counters on it.)");

const isDragon = (db: CardDb, state: GameState, i: CardInstance) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Dragon");
const yourDragons = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isDragon(db, state, i));
const addType = (card: Card, type: string) => {
  const [main, sub] = card.typeLine.split(" — ");
  if (sub?.split(" ").includes(type)) return;
  card.typeLine = sub ? `${main} — ${sub} ${type}` : `${main} — ${type}`;
};
const grantAbilitiesOf = (inst: CardInstance, name: string) => {
  if (!(inst.mutatedNames ?? []).includes(name)) inst.mutatedNames = [...(inst.mutatedNames ?? []), name];
};

/** Un permanent de ce contrôleur (autre que la source si `other`) arrive et c'est un Dragon. */
const dragonEnters =
  (other: boolean, nontoken = false): TriggeredAbility["condition"] =>
  (db, state, me, e) => {
    const c = e.iid ? state.cards[e.iid] : undefined;
    return !!c && c.zone === "battlefield" && c.controller === me.controller && (!other || c.iid !== me.iid) && !(nontoken && c.isToken) && isDragon(db, state, c);
  };

/** Un permanent de ce contrôleur arrive : créature dont la force est au moins N. */
const bigEnters = (n: number, other: boolean): TriggeredAbility["condition"] => (db, state, me, e) => {
  const c = e.iid ? state.cards[e.iid] : undefined;
  return !!c && c.zone === "battlefield" && c.controller === me.controller && (!other || c.iid !== me.iid) && isCreature(cardData(db, c)) && power(db, state, c) >= n;
};

/** « Vous pouvez piocher une carte. » */
const mayDraw = (state: GameState, player: number, why: string) => askYesNo(state, player, `${why} : piocher une carte ?`, "miirMayDraw", {});
defineChoice("miirMayDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

/** Met une carte (bibliothèque, cimetière…) sur le champ de bataille sous le contrôle de `player`. */
function putOnBattlefield(db: CardDb, state: GameState, iid: string, player: number): CardInstance | null {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return null;
  inst.controller = player;
  fixEtbController(state, iid, player);
  applyEtbRules(db, state, iid, 0);
  log(state, `${inst.name} arrive sur le champ de bataille sous le contrôle de ${playerName(state, player)}.`);
  return inst;
}

// ───────────────────────── Mana gardé jusqu'à la fin du tour ─────────────────────────

const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["blanc", "bleu", "noir", "rouge", "vert"];

/** Ajoute du mana qui ne se perd pas avant la fin du tour (restreint aux sorts si `spellsOnly`). */
function addKeptMana(state: GameState, player: number, color: ManaColor, n: number, spellsOnly: boolean) {
  if (n <= 0) return;
  const p = state.players[player];
  if (spellsOnly) {
    const entry = p.restricted.find((r) => r.color === color && r.only === "spell" && r.keepTurn === state.turn);
    if (entry) entry.n += n;
    else p.restricted.push({ color, n, only: "spell", keepTurn: state.turn });
  } else {
    p.manaPool[color] += n;
    if (p.keptMana?.turn !== state.turn) p.keptMana = { turn: state.turn, mana: {} };
    p.keptMana.mana[color] = (p.keptMana.mana[color] ?? 0) + n;
  }
}

/** « Ajoutez X mana, répartis comme vous voulez entre les couleurs » : on demande la part de chaque couleur (le vert reçoit le reste). */
function askSplit(state: GameState, player: number, left: number, idx: number, spellsOnly: boolean, source: string) {
  if (left <= 0) return;
  if (idx >= COLORS.length - 1) {
    addKeptMana(state, player, COLORS[COLORS.length - 1], left, spellsOnly);
    log(state, `${playerName(state, player)} : ${source} ajoute ${left} mana ${COLOR_NAMES[COLORS.length - 1]}.`);
    return;
  }
  const modes = Array.from({ length: left + 1 }, (_, k) => String(k));
  ask(state, { kind: "chooseMode", player, prompt: `${source} : combien de mana ${COLOR_NAMES[idx]} (il reste ${left}) ?`, modes, key: "miirSplit", data: { left, idx, spellsOnly, source } });
}
defineChoice("miirSplit", (_db, state, player, answer, data) => {
  const n = Math.min(answer.mode ?? 0, data.left as number);
  const idx = data.idx as number;
  if (n > 0) {
    addKeptMana(state, player, COLORS[idx], n, data.spellsOnly as boolean);
    log(state, `${playerName(state, player)} : ${data.source as string} ajoute ${n} mana ${COLOR_NAMES[idx]}.`);
  }
  askSplit(state, player, (data.left as number) - n, idx + 1, data.spellsOnly as boolean, data.source as string);
});

// ───────────────────────── Dragons ─────────────────────────

defineCard("Miirym, Sentinel Wyrm", {
  complete: true, // vol et égide : compilateur
  triggered: [
    {
      label: "Un autre Dragon non-jeton arrive : un jeton copie non légendaire",
      event: "etb",
      condition: dragonEnters(true, true),
      resolve: ({ db, state, controller, event }) => {
        const dragon = alive(state, event.iid);
        if (dragon) copyTokens(db, state, controller, dragon, 1, true);
      },
    },
  ],
});

defineCard("Utvara Hellkite", {
  complete: true,
  triggered: [
    {
      label: "Un Dragon attaque : un Dragon 6/6 rouge volant",
      event: "attacks",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.controller === me.controller && isDragon(db, state, c);
      },
      resolve: ({ state, controller }) => void make(state, controller, DRAGON_6),
    },
  ],
});

defineCard("Ganax, Astral Hunter", {
  complete: true, // « Choisissez un Contexte » : ignoré (un seul commandant ici)
  triggered: [
    {
      label: "Ganax ou un autre Dragon arrive : un Trésor",
      event: "etb",
      condition: dragonEnters(false),
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
});

defineCard("Wrathful Red Dragon", {
  complete: true,
  triggered: [
    {
      label: "Un Dragon que tu contrôles subit des blessures : autant à une cible qui n'est pas un Dragon",
      event: "damage",
      condition: (db, state, me, e) => {
        const c = e.target ? state.cards[e.target] : undefined;
        return !!c && c.zone === "battlefield" && c.controller === me.controller && isDragon(db, state, c) && (e.amount ?? 0) > 0;
      },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible qui n'est pas un Dragon", where: (state, db, iid) => !isDragon(db, state, state.cards[iid]) }],
      resolve: ({ db, state, source, targets, event }) => {
        const t = targets[0];
        if (!t || !event.amount) return;
        if (t.kind === "card" && !alive(state, t.iid)) return;
        dealDamage(state, db, source ?? null, t, event.amount);
      },
    },
  ],
});

defineCard("Savage Ventmaw", {
  complete: true,
  triggered: [
    {
      label: "Attaque : ajoute {R}{R}{R}{G}{G}{G} (gardé jusqu'à la fin du tour)",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => {
        addKeptMana(state, controller, "R", 3, false);
        addKeptMana(state, controller, "G", 3, false);
        log(state, `Savage Ventmaw : ${playerName(state, controller)} ajoute {R}{R}{R}{G}{G}{G} (gardé jusqu'à la fin du tour).`);
      },
    },
  ],
});

defineCard("Klauth, Unrivaled Ancient", {
  complete: true,
  triggered: [
    {
      label: "Attaque : ajoute X mana (X = force totale des attaquants), seulement pour lancer des sorts, gardé jusqu'à la fin du tour",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const x = (state.combat?.attacks ?? []).reduce((n, a) => {
          const c = alive(state, a.attacker);
          return n + (c ? Math.max(0, power(db, state, c)) : 0);
        }, 0);
        askSplit(state, controller, x, 0, true, "Klauth");
      },
    },
  ],
});

defineCard("Dragon Broodmother", {
  complete: true, // le dévorement est géré par ops.ts (texte « Devour 2 » du jeton)
  triggered: [
    {
      label: "Au début de chaque entretien : un Dragon 1/1 rouge et vert volant avec dévorement 2",
      event: "upkeep",
      condition: () => true,
      resolve: ({ state, controller }) => void make(state, controller, DRAGON_DEVOUR),
    },
  ],
});

defineCard("Ancient Silver Dragon", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : lancer un d20 et piocher autant de cartes (plus de limite de main)",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller }) => {
        const roll = Math.floor(random(state) * 20) + 1;
        log(state, `${playerName(state, controller)} lance un d20 : ${roll}.`);
        drawCards(state, controller, roll);
        state.players[controller].noMaxHand = true;
      },
    },
  ],
});

defineCard("Twinflame Tyrant", { complete: true }); // blessures doublées : ops.ts (modifyDamage)

defineCard("Astral Dragon", {
  complete: true,
  triggered: [
    {
      label: "Arrive : deux jetons copies d'un permanent non-créature ciblé, des Dragons 3/3 volants en plus",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un permanent non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || isCreature(cardData(db, t))) return;
        const card = structuredClone(cardData(db, { ...t, animated: undefined }));
        card.typeLine = card.typeLine.includes("—") ? card.typeLine.replace(/^([^—]*?)\s*—/, (_m, a: string) => `${a.includes("Creature") ? a : `${a.trim()} Creature`} —`) : `${card.typeLine} Creature`;
        addType(card, "Dragon");
        card.power = "3";
        card.toughness = "3";
        if (!card.keywords.includes("Flying")) card.keywords = [...card.keywords, "Flying"];
        const def: Card = { ...card, layout: card.layout === "token" ? "token" : "copy" };
        const ids = createToken(state, controller, def, 2);
        for (const iid of ids) applyEtbRules(db, state, iid, 0);
        log(state, `${playerName(state, controller)} crée 2 jetons copies de ${t.name} (Dragons 3/3 volants).`);
      },
    },
  ],
});

defineCard("Parapet Thrasher", {
  complete: true,
  triggered: [
    {
      label: "Des Dragons blessent un adversaire en combat : un mode pas encore choisi ce tour-ci",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || c.controller !== me.controller || !isDragon(db, state, c) || e.player === undefined || !isOpponent(state, me.controller, e.player)) return false;
        // « Un ou plusieurs » : un seul déclenchement par dégât simultané.
        const k = `thrasherHit:${state.turn}:${state.step}:${e.player}`;
        if (me.activations[k]) return false;
        me.activations[k] = 1;
        return true;
      },
      resolve: ({ state, controller, source, event }) => {
        if (!source) return;
        const all = ["Détruire un artefact de cet adversaire", "4 blessures à chaque autre adversaire", "Exiler le dessus de ta bibliothèque : tu peux le jouer ce tour-ci"];
        const free = all.map((_, k) => k).filter((k) => source.activations[`thrasherMode${k}:${state.turn}`] !== 1);
        if (!free.length) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Parapet Thrasher : quel mode (pas déjà choisi ce tour-ci) ?", modes: free.map((k) => all[k]), key: "miirThrasher", data: { iid: source.iid, free, victim: event.player } });
      },
    },
  ],
});
defineChoice("miirThrasher", (db, state, player, answer, data) => {
  const src = state.cards[data.iid as string];
  const mode = (data.free as number[])[answer.mode ?? 0];
  if (!src || mode === undefined) return;
  src.activations[`thrasherMode${mode}:${state.turn}`] = 1;
  if (mode === 0) {
    const arts = state.battlefield.filter((i) => state.cards[i].controller === data.victim && cardData(db, state.cards[i]).typeLine.split("—")[0].includes("Artifact"));
    if (arts.length) choose(state, player, "Parapet Thrasher : détruire quel artefact de cet adversaire ?", arts, 1, 1, "miirThrasherDestroy");
  } else if (mode === 1) {
    for (const o of opponents(state, player)) if (o !== data.victim) dealDamage(state, db, src, { kind: "player", player: o }, 4);
  } else {
    const top = state.players[player].library[0];
    if (top) {
      moveCard(state, top, "exile");
      state.cards[top].playable = { player, until: state.turn };
      log(state, `${playerName(state, player)} exile ${state.cards[top].name} : jouable ce tour-ci.`);
    }
  }
});
defineChoice("miirThrasherDestroy", (db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && alive(state, iid)) destroy(state, db, iid);
});

defineCard("Ureni of the Unwritten", {
  complete: true, // vol et piétinement : compilateur
  triggered: [
    { label: "Arrive : regarde les huit cartes du dessus, un Dragon sur le champ de bataille", event: "etb", condition: self, resolve: ({ db, state, controller }) => ureniLook(db, state, controller) },
    { label: "Attaque : regarde les huit cartes du dessus, un Dragon sur le champ de bataille", event: "attacks", condition: self, resolve: ({ db, state, controller }) => ureniLook(db, state, controller) },
  ],
});
function ureniLook(db: CardDb, state: GameState, player: number) {
  const top = state.players[player].library.slice(0, 8);
  const dragons = top.filter((i) => {
    const c = cardData(db, state.cards[i]);
    return isCreature(c) && /\bDragon\b/.test(c.typeLine.split("—")[1] ?? "");
  });
  log(state, `${playerName(state, player)} regarde les ${top.length} cartes du dessus de sa bibliothèque.`);
  if (!dragons.length) return ureniBottom(state, player, top);
  choose(state, player, "Ureni : un Dragon à mettre sur le champ de bataille (ou aucun) ?", dragons, 0, 1, "miirUreni", { top });
}
defineChoice("miirUreni", (db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  const top = data.top as string[];
  if (pick && top.includes(pick) && state.players[player].library.includes(pick)) putOnBattlefield(db, state, pick, player);
  ureniBottom(state, player, top);
});
/** Le reste va sous la bibliothèque dans un ordre aléatoire. */
function ureniBottom(state: GameState, player: number, top: string[]) {
  const lib = state.players[player].library;
  const rest = top.filter((i) => lib.includes(i));
  shuffle(state, rest);
  for (const i of rest) lib.splice(lib.indexOf(i), 1);
  lib.push(...rest);
}

// ───────────────────────── Clones ─────────────────────────

defineCard("Sakashima of a Thousand Faces", {
  complete: true, // partenaire : ignoré ; règle des légendes : game/stateBased.ts
  spell: enterAsCopy("Sakashima of a Thousand Faces", {
    filter: (_db, _s, model, me) => model.controller === me.controller,
    prompt: "Sakashima of a Thousand Faces : quelle créature que tu contrôles copier ? (elle garde « la règle des légendes ne s'applique pas à tes permanents »)",
    modify: (_card, me) => grantAbilitiesOf(me, "Sakashima of a Thousand Faces"),
    summary: "Peut arriver en tant que copie d'une autre créature que tu contrôles ; la règle des légendes ne s'applique pas à tes permanents.",
  }),
});

defineCard("Sakashima the Impostor", {
  complete: true,
  spell: enterAsCopy("Sakashima the Impostor", {
    filter: () => true,
    prompt: "Sakashima the Impostor : quelle créature copier ? (nom imposé, légendaire, avec « {2}{U}{U} : retour en main »)",
    modify: (card, me) => {
      if (!card.typeLine.includes("Legendary")) card.typeLine = `Legendary ${card.typeLine}`;
      grantAbilitiesOf(me, "Sakashima the Impostor");
    },
    summary: "Peut arriver en tant que copie de n'importe quelle créature, légendaire, avec « {2}{U}{U} : renvoie-la en main au début de la prochaine étape de fin ».",
  }),
  activated: [
    {
      label: "{2}{U}{U} : renvoie Sakashima the Impostor dans la main de son propriétaire au début de la prochaine étape de fin",
      cost: { mana: "{2}{U}{U}" },
      restriction: (_db, _s, inst) => (inst.mutatedNames?.includes("Sakashima the Impostor") ? null : "Seulement quand Sakashima est arrivé en copie."),
      resolve: ({ state, controller, source }) => {
        if (source) (state.delayed ??= []).push({ key: "miirSakashimaBack", controller, data: { iid: source.iid } });
      },
    },
  ],
});
defineChoice("miirSakashimaBack", (_db, state, _p, _a, data) => {
  const inst = alive(state, data.iid as string);
  if (inst) moveCard(state, inst.iid, "hand");
});

defineCard("Chameleon, Master of Disguise", {
  complete: true,
  spell: {
    ...enterAsCopy("Chameleon, Master of Disguise", {
      filter: (_db, _s, model, me) => model.controller === me.controller,
      prompt: "Chameleon, Master of Disguise : quelle créature que tu contrôles copier ? (son nom reste Chameleon)",
      modify: (_card, me) => grantAbilitiesOf(me, "Chameleon, Master of Disguise"),
      summary: "Peut arriver en tant que copie d'une créature que tu contrôles. Mayhem {2}{U}.",
    }),
    alt: [
      {
        key: "mayhem",
        label: "Mayhem {2}{U} : depuis le cimetière, si tu l'as défaussée ce tour-ci",
        cost: "{2}{U}",
        targets: [],
        fromGraveyard: true,
        available: (_db, state, player, inst) => inst.zone === "graveyard" && inst.owner === player && inst.discardedTurn === state.turn,
      },
    ],
  },
});

// ───────────────────────── Autres créatures ─────────────────────────

defineCard("Garruk's Packleader", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature de force 3 ou plus arrive : tu peux piocher",
      event: "etb",
      condition: bigEnters(3, true),
      resolve: ({ state, controller }) => mayDraw(state, controller, "Garruk's Packleader"),
    },
  ],
});

defineCard("Temur Ascendancy", {
  complete: true,
  statics: [{ label: "Tes créatures ont la célérité", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)), keywords: ["Haste"] }],
  triggered: [
    {
      label: "Une créature de force 4 ou plus arrive : tu peux piocher",
      event: "etb",
      condition: bigEnters(4, false),
      resolve: ({ state, controller }) => mayDraw(state, controller, "Temur Ascendancy"),
    },
  ],
});

defineCard("Pollywog Prodigy", {
  complete: true,
  triggered: [
    {
      label: "Évolution : une créature plus grosse arrive, un marqueur +1/+1",
      event: "etb",
      condition: (db, state, me, e) => evolves(db, state, me, e.iid),
      resolve: ({ db, state, source, event }) => {
        if (source && source.zone === "battlefield" && evolves(db, state, source, event.iid)) addCounters(state, source.iid, "+1/+1", 1);
      },
    },
    {
      label: "Un adversaire lance un sort non-créature de valeur de mana inférieure à la force : pioche",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || e.player === undefined || !isOpponent(state, me.controller, e.player)) return false;
        const card = cardData(db, c);
        return !isCreature(card) && card.cmc < power(db, state, me);
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});
const evolves = (db: CardDb, state: GameState, me: CardInstance, iid: string | undefined) => {
  const o = alive(state, iid);
  return !!o && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && (power(db, state, o) > power(db, state, me) || toughness(db, state, o) > toughness(db, state, me));
};

defineCard("Goreclaw, Terror of Qal Sisma", {
  complete: true,
  costReductions: [
    {
      label: "Tes sorts de créature de force 4 ou plus coûtent {2} de moins",
      amount: (db, _s, _me, spell) => {
        const c = cardData(db, spell);
        return isCreature(c) && parseInt(c.power ?? "", 10) >= 4 ? 2 : 0;
      },
    },
  ],
  triggered: [
    {
      label: "Attaque : tes créatures de force 4 ou plus reçoivent +1/+1 et le piétinement jusqu'à la fin du tour",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4)) {
          pump(state, c.iid, 1, 1);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
      },
    },
  ],
});

// ───────────────────────── Planeswalker ─────────────────────────

defineCard("Domri, Anarch of Bolas", {
  complete: true,
  statics: [{ label: "Tes créatures reçoivent +1/+0", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)), power: 1 }],
  activated: [
    {
      label: "+1 : ajoute {R} ou {G} ; tes sorts de créature ne peuvent pas être contrecarrés ce tour-ci",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        state.players[controller].creatureUncounterableTurn = state.turn;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Domri : quel mana ajouter ?", modes: ["{R}", "{G}"], key: "miirDomriMana", data: {} });
      },
    },
    {
      label: "−2 : une créature que tu contrôles se bat contre une créature que tu ne contrôles pas",
      cost: { loyalty: -2 },
      targets: FIGHT_TARGETS,
      resolve: ({ db, state, targets }) => void fight(db, state, targetCard(targets[0]), targetCard(targets[1])),
    },
  ],
});
defineChoice("miirDomriMana", (_db, state, player, answer) => {
  const color: ManaColor = answer.mode === 1 ? "G" : "R";
  state.players[player].manaPool[color]++;
  log(state, `Domri : ${playerName(state, player)} ajoute {${color}}.`);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Tarnished Citadel", { complete: true }); // mana de toute couleur, 3 blessures : game/lands.ts

defineCard("Maelstrom of the Spirit Dragon", {
  complete: true, // mana « Dragon ou Aurore » : game/lands.ts
  activated: [
    {
      label: "{4}, {T}, sacrifie ce terrain : cherche une carte de Dragon, révèle-la, mets-la dans ta main",
      cost: { mana: "{4}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => /\bDragon\b/.test(c.typeLine.split("—")[1] ?? ""), { to: "hand", reveal: true, prompt: "Maelstrom of the Spirit Dragon : une carte de Dragon" }),
    },
  ],
});
