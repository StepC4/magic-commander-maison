// Cartes du deck « Niv-Mizzet, Parun » (bracket 3, Archidekt) : pioche, éphémères et rituels, « roues » et copies.
// Règles ajoutées au moteur pour ces cartes :
// - game/costs.ts : évasion donnée par Underworld Breach ; Chromatic Orrery (mana de n'importe quelle couleur) ;
//   « comme avec le flash » de Quicken et Progenitor's Icon (consommé au lancement, game/stack.ts) ;
// - events.ts : Galvanic Iteration (copier le prochain éphémère ou rituel), Season of the Bold (2 blessures à chaque sort),
//   Veyran (une capacité déclenchée de plus).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isInstant, isLand, isLegendary, isSorcery } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { castWithoutPaying, copySpell, counterItem, offerNewTargets } from "../game.ts";
import { addCounters, dealDamage, drawCards, log, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import { nextTurnNumberOf } from "../teams.ts";
import type { CardInstance, GameState, ManaColor, Target } from "../types.ts";
import {
  alive, choose, counterUnlessPays, createTreasures, delay, levelUp, make, modalSpell, onHost, self, spell, targetCard, targetSpellItem,
  classLevel, orderCards,
} from "./lib/index.ts";

// ───────────────────────── Aides ─────────────────────────

const instantOrSorceryCast: TriggeredAbility["condition"] = (db, state, me, e) => {
  const s = e.iid ? state.cards[e.iid] : undefined;
  if (e.player !== me.controller || !s || s.zone !== "stack") return false;
  const c = cardData(db, s);
  return isInstant(c) || isSorcery(c);
};
const youCast: TriggeredAbility["condition"] = (_db, _state, me, e) => e.player === me.controller && !!e.iid;
const youDraw: TriggeredAbility["condition"] = (_db, _state, me, e) => e.player === me.controller;

const ANY_TARGET: TargetSpec = { kind: "any", label: "Cible : n'importe laquelle" };
const ANY_SPELL: TargetSpec = { kind: "spell", label: "Cible : un sort" };
const NONCREATURE_SPELL: TargetSpec = { kind: "spell", label: "Cible : un sort non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) };
const INSTANT_SORCERY_SPELL: TargetSpec = {
  kind: "spell",
  label: "Cible : un sort d'éphémère ou de rituel",
  where: (state, db, iid) => isInstant(cardData(db, state.cards[iid])) || isSorcery(cardData(db, state.cards[iid])),
};

function counterTarget(db: CardDb, state: GameState, t: Target | undefined) {
  const item = targetSpellItem(state, t);
  if (item) counterItem(db, state, item);
}

/** Chaque joueur de la liste mélange sa main et son cimetière dans sa bibliothèque puis pioche sept cartes. */
function shuffleAndDraw(state: GameState, players: number[]) {
  for (const id of players) {
    const p = state.players[id];
    for (const iid of [...p.hand, ...p.graveyard]) moveCard(state, iid, "library", "bottom");
    shuffle(state, p.library);
    log(state, `${p.name} mélange sa main et son cimetière dans sa bibliothèque.`);
  }
  for (const id of players) drawCards(state, id, 7);
}
const living = (state: GameState) => state.players.filter((p) => !p.lost).map((p) => p.id);
/** Joueurs vivants dans l'ordre du tour, à partir de `from`. */
const inTurnOrder = (state: GameState, from: number) => state.players.map((_, k) => (from + k) % state.players.length).filter((i) => !state.players[i].lost);

/** Mettre les cartes de sa main au-dessous de sa bibliothèque dans l'ordre voulu, puis piocher autant. */
function handToBottomAndDraw(state: GameState, player: number) {
  const hand = [...state.players[player].hand];
  if (!hand.length) return;
  for (const iid of hand) moveCard(state, iid, "library", "bottom");
  log(state, `${playerName(state, player)} met sa main (${hand.length} carte(s)) au-dessous de sa bibliothèque, puis pioche autant.`);
  orderCards(state, player, hand, "bottom", { draw: hand.length });
}

/** Défausser des cartes choisies dans sa main. */
function discardChosen(state: GameState, player: number, n: number, who: string) {
  const hand = [...state.players[player].hand];
  const k = Math.min(n, hand.length);
  if (k) choose(state, player, `${who} : défausse ${k} carte(s).`, hand, k, k, "nivDiscard");
}
defineChoice("nivDiscard", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
    moveCard(state, iid, "graveyard");
  }
});

/** Complot : exiler la carte de sa main, pour la lancer sans payer lors d'un tour suivant, à la vitesse d'un rituel. */
export function plot(cost: string): ActivatedAbility {
  return {
    label: `Complot ${cost}`,
    zone: "hand",
    sorcery: true,
    immediate: true,
    cost: { mana: cost, exileSelf: true },
    resolve: ({ state, controller, source }) => {
      if (source?.zone !== "exile") return;
      source.playable = { player: controller, fromTurn: state.turn + 1, free: true, sorcery: true };
      log(state, `${source.name} est mis en complot : il pourra être lancé gratuitement à partir du prochain tour.`);
    },
  };
}

/** Flashback imprimé : lancé depuis le cimetière, puis exilé. */
function flashback(cost: string, s: SpellScript): SpellScript {
  return {
    ...s,
    alt: [{ key: "flashback", label: `Flashback ${cost} (depuis le cimetière)`, cost, targets: s.targets, fromGraveyard: true, resolve: s.resolve }],
  };
}

// ───────────────────────── Créatures ─────────────────────────

defineCard("Niv-Mizzet, Parun", {
  complete: true, // « ne peut pas être contrecarré » et le vol sont lus dans le texte
  triggered: [
    {
      label: "Tu pioches une carte : 1 blessure à n'importe quelle cible",
      event: "draw",
      condition: youDraw,
      targets: [ANY_TARGET],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
      },
    },
    {
      label: "Un joueur lance un éphémère ou un rituel : pioche une carte",
      event: "cast",
      condition: (db, state, _me, e) => {
        const s = e.iid ? state.cards[e.iid] : undefined;
        return !!s && s.zone === "stack" && (isInstant(cardData(db, s)) || isSorcery(cardData(db, s)));
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

const handCycle: TriggeredAbility = {
  label: "Tu lances un sort : ta main va au-dessous de ta bibliothèque, puis pioche autant",
  event: "cast",
  condition: youCast,
  resolve: ({ state, controller }) => handToBottomAndDraw(state, controller),
};
defineCard("Arjun, the Shifting Flame", { complete: true, triggered: [handCycle] });
defineCard("Mindmoil", { complete: true, triggered: [handCycle] });

const INSECT = tokenDef("Insect", "Token Creature — Insect", 1, 1, ["U", "R"], ["Flying", "Haste"]);
defineCard("The Locust God", {
  complete: true,
  triggered: [
    {
      label: "Tu pioches une carte : crée un Insecte 1/1 bleu et rouge avec le vol et la célérité",
      event: "draw",
      condition: youDraw,
      resolve: ({ state, controller }) => void make(state, controller, INSECT, 1),
    },
    {
      label: "Meurt : revient dans la main de son propriétaire au début de la prochaine étape de fin",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, controller, event }) => {
        if (event.iid) delay(state, "locustReturn", controller, { iid: event.iid });
      },
    },
  ],
  activated: [
    {
      label: "{2}{U}{R} : pioche une carte, puis défausse une carte",
      cost: { mana: "{2}{U}{R}" },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        discardChosen(state, controller, 1, "The Locust God");
      },
    },
  ],
});
defineChoice("locustReturn", (_db, state, _p, _a, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "hand");
  log(state, `${state.cards[iid].name} revient dans la main de son propriétaire.`);
});

defineCard("Jace's Archivist", {
  complete: true,
  activated: [
    {
      label: "{U}, {T} : chaque joueur défausse sa main, puis pioche autant que la plus grosse défausse",
      cost: { mana: "{U}", tap: true },
      resolve: ({ state }) => {
        let most = 0;
        for (const id of living(state)) {
          const hand = [...state.players[id].hand];
          most = Math.max(most, hand.length);
          for (const iid of hand) moveCard(state, iid, "graveyard");
          if (hand.length) log(state, `${playerName(state, id)} défausse ${hand.length} carte(s).`);
        }
        for (const id of living(state)) drawCards(state, id, most);
      },
    },
  ],
});

defineCard("Veyran, Voice of Duality", {
  complete: true, // la capacité déclenchée de plus est gérée par le moteur (events.ts)
  triggered: (["cast", "spellCopied"] as const).map((event): TriggeredAbility => ({
    label: "Magie : +1/+1 jusqu'à la fin du tour",
    event,
    condition: event === "cast" ? instantOrSorceryCast : (_db, _s, me, e) => e.player === me.controller,
    resolve: ({ state, source }) => {
      const c = source && alive(state, source.iid);
      if (!c) return;
      c.boost[0] += 1;
      c.boost[1] += 1;
    },
  })),
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const TARGET_PLAYER: TargetSpec = { kind: "player", label: "Cible : un joueur" };
spell("Archmage's Charm", modalSpell({
  cost: "{U}{U}{U}",
  instant: true,
  pick: 1,
  summary: "Contrecarre un sort ; ou un joueur pioche deux cartes ; ou prends le contrôle d'un permanent non-terrain de valeur de mana 1 ou moins.",
  modes: [
    { name: "Contrecarrer un sort", targets: [ANY_SPELL], run: ({ db, state }, t) => counterTarget(db, state, t[0]) },
    { name: "Un joueur pioche deux cartes", targets: [TARGET_PLAYER], run: ({ state }, t) => void (t[0]?.kind === "player" && drawCards(state, t[0].player, 2)) },
    {
      name: "Prendre le contrôle d'un permanent (valeur de mana 1 ou moins)",
      targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain de valeur de mana 1 ou moins", where: (state, db, iid) => cardData(db, state.cards[iid]).cmc <= 1 }],
      run: ({ state, controller }, t) => {
        const c = alive(state, targetCard(t[0]));
        if (!c || c.controller === controller) return;
        c.controller = controller;
        c.sick = true;
        delete c.controlSource;
        log(state, `${playerName(state, controller)} prend le contrôle de ${c.name}.`);
      },
    },
  ],
}));

spell("Izzet Charm", modalSpell({
  cost: "{U}{R}",
  instant: true,
  pick: 1,
  summary: "Contrecarre un sort non-créature à moins de payer {2} ; ou 2 blessures à une créature ; ou pioche deux cartes puis défausse deux cartes.",
  modes: [
    { name: "Contrecarrer un sort non-créature à moins de payer {2}", targets: [NONCREATURE_SPELL], run: ({ state }, t) => counterUnlessPays(state, targetSpellItem(state, t[0]), "{2}", "Izzet Charm") },
    {
      name: "2 blessures à une créature",
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      run: ({ db, state, item }, t) => void (t[0] && dealDamage(state, db, item.iid ? state.cards[item.iid] : null, t[0], 2)),
    },
    {
      name: "Piocher deux cartes, puis en défausser deux",
      targets: [],
      run: ({ state, controller }) => {
        drawCards(state, controller, 2);
        discardChosen(state, controller, 2, "Izzet Charm");
      },
    },
  ],
}));

spell("Spellgyre", modalSpell({
  cost: "{2}{U}{U}",
  instant: true,
  pick: 1,
  summary: "Contrecarre un sort ; ou surveille 2, puis pioche deux cartes.",
  modes: [
    { name: "Contrecarrer un sort", targets: [ANY_SPELL], run: ({ db, state }, t) => counterTarget(db, state, t[0]) },
    {
      name: "Surveiller 2, puis piocher deux cartes",
      targets: [],
      run: ({ state, controller }) => {
        const top = state.players[controller].library.slice(0, 2);
        if (!top.length) return void drawCards(state, controller, 2);
        choose(state, controller, "Spellgyre — surveillance 2 : choisis les cartes à mettre au cimetière.", top, 0, top.length, "spellgyre", { top });
      },
    },
  ],
}));
defineChoice("spellgyre", (_db, state, player, answer, data) => {
  const yard = answer.iids ?? [];
  for (const iid of yard) moveCard(state, iid, "graveyard");
  const rest = (data.top as string[]).filter((i) => !yard.includes(i));
  if (rest.length > 1) orderCards(state, player, rest, "top", { draw: 2 });
  else drawCards(state, player, 2);
});

spell("Twincast", {
  targets: [INSTANT_SORCERY_SPELL],
  summary: "Copie l'éphémère ou le rituel ciblé ; tu peux choisir de nouvelles cibles.",
  resolve: ({ db, state, controller, targets }) => {
    const original = targetSpellItem(state, targets[0]);
    if (!original) return;
    const copy = copySpell(state, original, controller);
    offerNewTargets(db, state, controller, [copy.id]);
  },
});

spell("Galvanic Iteration", flashback("{1}{U}{R}", {
  targets: [],
  summary: "Quand tu lances ton prochain éphémère ou rituel ce tour-ci, copie-le. Flashback {1}{U}{R}.",
  resolve: ({ state, controller }) => {
    const p = state.players[controller];
    p.copyNext = { turn: state.turn, n: (p.copyNext?.turn === state.turn ? p.copyNext.n : 0) + 1 };
    log(state, `${p.name} copiera son prochain éphémère ou rituel ce tour-ci.`);
  },
}));
defineKeywordAbility("galvanicCopy", {
  label: "Copier ce sort",
  event: "cast",
  condition: () => false,
  resolve: ({ db, state, controller, event }) => {
    const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
    if (!original) return;
    const copy = copySpell(state, original, controller);
    offerNewTargets(db, state, controller, [copy.id]);
  },
});

spell("Evacuation", {
  targets: [],
  summary: "Renvoie toutes les créatures dans la main de leur propriétaire.",
  resolve: ({ db, state }) => {
    const all = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
    for (const iid of all) moveCard(state, iid, "hand");
    log(state, `Evacuation : ${all.length} créature(s) retournent en main.`);
  },
});

spell("Echo of Eons", flashback("{2}{U}", {
  targets: [],
  summary: "Chaque joueur mélange sa main et son cimetière dans sa bibliothèque, puis pioche sept cartes. Flashback {2}{U}.",
  resolve: ({ state }) => shuffleAndDraw(state, living(state)),
}));

spell("Time Spiral", {
  targets: [],
  summary: "Exile Time Spiral. Chaque joueur mélange main et cimetière, pioche sept cartes ; tu dégages jusqu'à six terrains.",
  resolve: ({ db, state, controller, item }) => {
    if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
    shuffleAndDraw(state, living(state));
    const lands = battlefieldOf(state, controller).filter((i) => i.tapped && isLand(cardData(db, i))).map((i) => i.iid);
    if (lands.length) choose(state, controller, "Time Spiral : quels terrains dégager (jusqu'à six) ?", lands, 0, 6, "nivUntapLands");
  },
});
defineChoice("nivUntapLands", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) state.cards[iid].tapped = false;
});

spell(
  "Step Between Worlds",
  {
    targets: [],
    summary: "Chaque joueur peut mélanger sa main et son cimetière et piocher sept cartes. Exile Step Between Worlds. Complot {4}{U}{U}.",
    resolve: ({ state, controller, item }) => {
      if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
      askStep(state, inTurnOrder(state, controller), []);
    },
  },
  { activated: [plot("{4}{U}{U}")] },
);
/** Chaque joueur répond à son tour ; les mélanges se font une fois tous les choix faits. */
function askStep(state: GameState, todo: number[], yes: number[]) {
  if (!todo.length) return shuffleAndDraw(state, yes);
  ask(state, { kind: "yesNo", player: todo[0], prompt: "Step Between Worlds : mélanger ta main et ton cimetière dans ta bibliothèque, puis piocher sept cartes ?", key: "stepWorlds", data: { todo, yes } });
}
defineChoice("stepWorlds", (_db, state, player, answer, data) => {
  const todo = (data.todo as number[]).slice(1);
  const yes = [...(data.yes as number[]), ...(answer.yes ? [player] : [])];
  askStep(state, todo, yes);
});

spell(
  "Pyretic Charge",
  {
    targets: [],
    summary: "Défausse ta main, pioche quatre cartes ; tes créatures gagnent +1/+0 par carte défaussée. Complot {3}{R}.",
    resolve: ({ db, state, controller }) => {
      const hand = [...state.players[controller].hand];
      for (const iid of hand) moveCard(state, iid, "graveyard");
      if (hand.length) log(state, `${playerName(state, controller)} défausse ${hand.length} carte(s).`);
      drawCards(state, controller, 4);
      for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) c.boost[0] += hand.length;
    },
  },
  { activated: [plot("{3}{R}")] },
);

spell("Quicken", {
  targets: [],
  summary: "Ton prochain rituel ce tour-ci peut être lancé comme avec le flash. Pioche une carte.",
  resolve: ({ state, controller }) => {
    state.players[controller].quickenTurn = state.turn;
    drawCards(state, controller, 1);
  },
});

spell("Epic Experiment", {
  targets: [],
  summary: "Exile les X cartes du dessus ; lance gratuitement des éphémères et rituels de valeur de mana X ou moins parmi elles ; le reste va au cimetière.",
  resolve: ({ db, state, controller, x }) => {
    const top = state.players[controller].library.slice(0, x);
    for (const iid of top) moveCard(state, iid, "exile");
    log(state, `Epic Experiment : ${playerName(state, controller)} exile ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
    const ok = top.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return (isInstant(c) || isSorcery(c)) && c.cmc <= x;
    });
    if (ok.length) choose(state, controller, "Epic Experiment : quels sorts lancer sans payer leur coût ? (dans l'ordre de ton choix)", ok, 0, ok.length, "epicCast", { top });
    else for (const iid of top) moveCard(state, iid, "graveyard");
  },
});
defineChoice("epicCast", (db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  for (const iid of data.top as string[]) if (!chosen.includes(iid) && state.cards[iid]?.zone === "exile") moveCard(state, iid, "graveyard");
  for (const iid of chosen) if (state.cards[iid]?.zone === "exile" && !castWithoutPaying(db, state, player, iid)) moveCard(state, iid, "graveyard");
});

// Season of the Bold : jusqu'à cinq {P} de modes (1, 2 ou 3 {P}), répétables.
const boldWeights = [1, 2, 3];
const boldCombos: number[][] = [];
(function rec(start: number, acc: number[], total: number) {
  if (acc.length) boldCombos.push([...acc]);
  for (let i = start; i < boldWeights.length; i++) if (total + boldWeights[i] <= 5) rec(i, [...acc, i], total + boldWeights[i]);
})(0, [], 0);
boldCombos.sort((a, b) => b.reduce((n, i) => n + boldWeights[i], 0) - a.reduce((n, i) => n + boldWeights[i], 0) || b.length - a.length);
const bold = modalSpell({
  cost: "{3}{R}{R}",
  pick: "any",
  combos: boldCombos,
  summary: "Jusqu'à cinq {P} : Trésor engagé (1), exiler deux cartes jouables (2), blessures à chaque sort lancé (3).",
  modes: [
    { name: "{P} Trésor engagé", targets: [], run: ({ state, controller }) => createTreasures(state, controller, 1, true) },
    {
      name: "{P}{P} Exiler deux cartes, jouables jusqu'à la fin de ton prochain tour",
      targets: [],
      run: ({ state, controller }) => {
        const top = state.players[controller].library.slice(0, 2);
        for (const iid of top) {
          moveCard(state, iid, "exile");
          state.cards[iid].playable = { player: controller, until: nextTurnNumberOf(state, controller) };
        }
        log(state, `Season of the Bold : ${playerName(state, controller)} exile ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
      },
    },
    {
      name: "{P}{P}{P} 2 blessures à une créature à chaque sort, jusqu'à la fin de ton prochain tour",
      targets: [],
      run: ({ state, controller }) => {
        (state.players[controller].boldUntil ??= []).push(nextTurnNumberOf(state, controller));
        log(state, "Season of the Bold : chaque sort que tu lances infligera 2 blessures à une créature.");
      },
    },
  ],
});
bold.modal!.min = 1;
bold.modal!.max = 5;
bold.modal!.repeat = true;
spell("Season of the Bold", bold);
defineKeywordAbility("boldDamage", {
  label: "Season of the Bold : 2 blessures à une créature",
  event: "cast",
  condition: () => false,
  resolve: ({ db, state, controller }) => {
    const all = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
    // L'adversaire d'abord : c'est le choix le plus probable.
    all.sort((a, b) => Number(state.cards[a].controller === controller) - Number(state.cards[b].controller === controller));
    if (all.length) choose(state, controller, "Season of the Bold : 2 blessures à quelle créature (jusqu'à une) ?", all, 0, 1, "boldHit");
  },
});
defineChoice("boldHit", (db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && alive(state, iid)) dealDamage(state, db, null, { kind: "card", iid }, 2);
});

// ───────────────────────── Artefacts et enchantements ─────────────────────────

const legendaryHost = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => me.attachedTo === o.iid && isLegendary(cardData(db, o));

defineCard("Champion's Helm", {
  complete: true,
  statics: [{ label: "Créature légendaire équipée : défense contre les maléfices", appliesTo: legendaryHost, keywords: ["Hexproof"] }],
});
defineCard("Darksteel Plate", {
  complete: true, // le Plastron lui-même est indestructible (mot-clé de la carte)
  statics: [{ label: "La créature équipée est indestructible", appliesTo: onHost, keywords: ["Indestructible"] }],
});
defineCard("Mithril Coat", {
  complete: true, // flash et indestructible sont des mots-clés de la carte
  statics: [{ label: "La créature équipée est indestructible", appliesTo: onHost, keywords: ["Indestructible"] }],
  triggered: [
    {
      label: "Arrive : s'attache à une créature légendaire que tu contrôles",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature légendaire que tu contrôles", where: (state, db, iid) => isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (source?.zone !== "battlefield" || !t) return;
        source.attachedTo = t.iid;
        log(state, `${source.name} est attaché à ${t.name}.`);
      },
    },
  ],
});

const COLOR_NAMES: Record<ManaColor, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green", C: "colorless" };
const offIdentity = (db: CardDb, state: GameState, player: number) => {
  const identity = new Set(Object.values(state.cards).filter((c) => c.owner === player && c.isCommander).flatMap((c) => cardData(db, c).colorIdentity));
  return (["W", "U", "B", "R", "G"] as const).filter((c) => !identity.has(c));
};
defineCard("Commander's Plate", {
  complete: true,
  statics: [
    {
      label: "Protection contre les couleurs hors de l'identité du commandant",
      appliesTo: onHost,
      keywords: (db, state, me) => {
        const off = offIdentity(db, state, me.controller);
        return off.length ? [`Protection from ${off.map((c) => COLOR_NAMES[c]).join(" and from ")}`] : [];
      },
    },
  ],
  activated: [
    {
      label: "Équiper le commandant {3}",
      cost: { mana: "{3}" },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : ton commandant", where: (state, _db, iid) => !!state.cards[iid]?.isCommander }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (source?.zone !== "battlefield" || !t) return;
        source.attachedTo = t.iid;
        log(state, `${source.name} est attaché à ${t.name}.`);
      },
    },
  ],
});

defineCard("Decanter of Endless Water", { complete: true }); // mana et taille de main : lus dans le texte par le moteur

defineCard("Chromatic Orrery", {
  complete: true, // « tu peux dépenser le mana comme de n'importe quelle couleur » : game/costs.ts ; {C}{C}{C}{C}{C} : lu dans le texte
  activated: [
    {
      label: "{5}, {T} : pioche une carte par couleur parmi tes permanents",
      cost: { mana: "{5}", tap: true },
      resolve: ({ db, state, controller }) => {
        const colors = new Set(battlefieldOf(state, controller).flatMap((c) => cardData(db, c).colors));
        if (colors.size) drawCards(state, controller, colors.size);
      },
    },
  ],
});

const MANA_ORDER: ManaColor[] = ["U", "R", "W", "B", "G"];
const MANA_LABEL = ["Bleu", "Rouge", "Blanc", "Noir", "Vert"];
function relicMana(state: GameState, player: number, left: number) {
  if (left <= 0) return;
  ask(state, { kind: "chooseMode", player, prompt: `Coalition Relic : quelle couleur de mana ? (${left} restant(s))`, modes: MANA_LABEL, key: "relicMana", data: { left } });
}
defineChoice("relicMana", (_db, state, player, answer, data) => {
  state.players[player].manaPool[MANA_ORDER[answer.mode ?? 0]]++;
  relicMana(state, player, (data.left as number) - 1);
});
defineCard("Coalition Relic", {
  complete: true,
  activated: [
    {
      label: "{T} : pose un marqueur de charge",
      cost: { tap: true },
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "charge", 1);
      },
    },
  ],
  triggered: [
    {
      label: "Première phase principale : retire les marqueurs de charge, un mana par marqueur",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller && (me.counters.charge ?? 0) > 0,
      resolve: ({ state, controller, source }) => {
        const c = source && alive(state, source.iid);
        const n = c?.counters.charge ?? 0;
        if (!c || !n) return;
        delete c.counters.charge;
        relicMana(state, controller, n);
      },
    },
  ],
});

defineCard("Progenitor's Icon", {
  complete: true, // le mana de n'importe quelle couleur est lu dans le texte
  etb: { chooseType: true },
  activated: [
    {
      label: "{T} : le prochain sort du type choisi a le flash ce tour-ci",
      cost: { tap: true },
      resolve: ({ state, controller, source }) => {
        const type = source?.chosenType;
        if (!type) return;
        const p = state.players[controller];
        p.flashType = { turn: state.turn, types: [...(p.flashType?.turn === state.turn ? p.flashType.types : []), type] };
        log(state, `${p.name} : son prochain sort de ${type} peut être lancé comme avec le flash.`);
      },
    },
  ],
});

defineCard("Underworld Breach", {
  complete: true, // l'évasion donnée est gérée par le moteur (game/costs.ts)
  triggered: [
    {
      label: "Au début de l'étape de fin : sacrifie Underworld Breach",
      event: "endStep",
      condition: () => true,
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") moveCard(state, source.iid, "graveyard");
      },
    },
  ],
});

defineCard("Wizard Class", {
  complete: true, // « pas de taille maximale de main » est lu dans le texte
  activated: [
    levelUpThen(2, "{2}{U}", ({ state, controller }) => void drawCards(state, controller, 2)),
    levelUp(3, "{4}{U}"),
  ],
  triggered: [
    {
      label: "Niveau 3 — tu pioches une carte : un marqueur +1/+1 sur une créature que tu contrôles",
      event: "draw",
      condition: (_db, _s, me, e) => e.player === me.controller && classLevel(me) >= 3,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && alive(state, iid)) addCounters(state, iid, "+1/+1", 1);
      },
    },
  ],
});
/** Niveau de Classe avec un effet « quand cette Classe passe au niveau N ». */
function levelUpThen(level: number, cost: string, then: ActivatedAbility["resolve"]): ActivatedAbility {
  const base = levelUp(level, cost);
  return {
    ...base,
    resolve: (ctx) => {
      base.resolve(ctx);
      if (ctx.source?.zone === "battlefield") then(ctx);
    },
  };
}

