// Deck Wonderland (mono-rouge chaos), groupe A : cartes qui exilent le dessus de la bibliothèque et lancent gratuitement
// (Plargg and Nassari, Triple Triad, Wanda's Vision, Creative Technique, Improvisation Capstone).
// Moteur : Paradigme = CardInstance.paradigm (types.ts), effacé hors de l'exil (ops.ts), déclenché à la phase principale (events.ts).
import { defineCard, defineChoice, defineKeywordAbility } from "../cardScripts.ts";
import { cardData, isLand } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { askYesNo, castWithoutPaying, copySpell, offerNewTargets } from "../game.ts";
import { log, moveCard, playerName, shuffle } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import type { GameState } from "../types.ts";
import { castCardCopy } from "./lib/actions.ts";
import { choose } from "./lib/base.ts";

const isNonland = (db: CardDb, state: GameState, iid: string) => !isLand(cardData(db, state.cards[iid]));
const foesOf = (state: GameState, player: number) => state.players.filter((q) => !q.lost && isOpponent(state, player, q.id)).map((q) => q.id);

/** Exile les cartes du dessus jusqu'à une carte non-terrain (qui est renvoyée) ; les terrains exilés sont dans `lands`. */
function exileUntilNonland(db: CardDb, state: GameState, player: number, exileLands = true): { hit: string | null; lands: string[] } {
  const lib = state.players[player].library;
  const lands: string[] = [];
  let hit: string | null = null;
  for (let n = lib.length; n > 0; n--) {
    const iid = lib[0];
    if (isNonland(db, state, iid)) {
      moveCard(state, iid, "exile");
      hit = iid;
      break;
    }
    if (exileLands) moveCard(state, iid, "exile");
    else moveCard(state, iid, "library", "bottom");
    lands.push(iid);
  }
  return { hit, lands };
}

/**
 * « Tu peux lancer N sorts parmi ces cartes sans payer leur coût » : le joueur en choisit un à la fois (max = null : autant qu'il veut).
 * Les cartes non lancées restent exilées.
 */
function freeCastFrom(db: CardDb, state: GameState, player: number, iids: string[], max: number | null, why: string) {
  const options = iids.filter((i) => state.cards[i]?.zone === "exile" && isNonland(db, state, i));
  if (!options.length || max === 0) return;
  const left = max === null ? "autant que tu veux" : `${max} restant${max > 1 ? "s" : ""}`;
  choose(state, player, `${why} : quel sort lancer sans payer son coût (${left}) ? Aucun pour arrêter.`, options, 0, 1, "wFreeCast", { rest: options, max, why });
}
defineChoice("wFreeCast", (db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  if (!pick || state.cards[pick]?.zone !== "exile") return;
  const rest = (data.rest as string[]).filter((i) => i !== pick);
  const max = data.max as number | null;
  if (!castWithoutPaying(db, state, player, pick)) {
    log(state, `${state.cards[pick].name} ne peut pas être lancé.`);
    return freeCastFrom(db, state, player, rest, max, data.why as string);
  }
  freeCastFrom(db, state, player, rest, max === null ? null : max - 1, data.why as string);
});

// ───────────────────────── Plargg and Nassari ─────────────────────────

defineCard("Plargg and Nassari", {
  complete: true,
  triggered: [
    {
      label: "Entretien : chaque joueur exile jusqu'à une carte non-terrain ; un adversaire en écarte une ; tu peux lancer jusqu'à deux autres sorts gratuitement",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const exiled: string[] = [];
        const nonland: string[] = [];
        for (const p of state.players) {
          if (p.lost) continue;
          const { hit, lands } = exileUntilNonland(db, state, p.id);
          exiled.push(...lands, ...(hit ? [hit] : []));
          if (hit) nonland.push(hit);
          log(state, `Plargg and Nassari : ${p.name} exile ${[...lands, ...(hit ? [hit] : [])].map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        }
        const foes = foesOf(state, controller);
        if (nonland.length > 1 && foes.length === 1) {
          choose(state, foes[0], "Plargg and Nassari : choisis une carte non-terrain exilée ; elle ne pourra pas être lancée.", nonland, 1, 1, "wPlarggPick", { exiled, controller, nonland });
        } else if (nonland.length > 1 && foes.length > 1) {
          // Le contrôleur choisit quel adversaire écarte une carte.
          ask(state, { kind: "chooseMode", player: controller, prompt: "Plargg and Nassari : quel adversaire choisit la carte qui ne pourra pas être lancée ?", modes: foes.map((f) => state.players[f].name), key: "wPlarggFoe", data: { exiled, controller, nonland, foes } });
        } else freeCastFrom(db, state, controller, exiled, 2, "Plargg and Nassari");
      },
    },
  ],
});
defineChoice("wPlarggFoe", (_db, state, _p, answer, data) => {
  const foes = data.foes as number[];
  const foe = foes[answer.mode ?? 0] ?? foes[0];
  log(state, `Plargg and Nassari : ${playerName(state, data.controller as number)} choisit ${playerName(state, foe)}.`);
  choose(state, foe, "Plargg and Nassari : choisis une carte non-terrain exilée ; elle ne pourra pas être lancée.", data.nonland as string[], 1, 1, "wPlarggPick", { exiled: data.exiled, controller: data.controller });
});
defineChoice("wPlarggPick", (_db, state, _p, answer, data) => {
  const banned = answer.iids?.[0];
  if (banned) log(state, `Plargg and Nassari : un adversaire choisit ${state.cards[banned]?.name}.`);
  const controller = data.controller as number;
  freeCastFrom(_db, state, controller, (data.exiled as string[]).filter((i) => i !== banned), 2, "Plargg and Nassari");
});

// ───────────────────────── Triple Triad ─────────────────────────

defineCard("Triple Triad", {
  complete: true,
  triggered: [
    {
      label: "Entretien : chaque joueur exile le dessus de sa bibliothèque ; tu peux jouer ta carte et celles de valeur de mana moindre sans payer",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const exiled: string[] = [];
        for (const p of state.players) {
          if (p.lost || !p.library.length) continue;
          const iid = p.library[0];
          moveCard(state, iid, "exile");
          exiled.push(iid);
          log(state, `Triple Triad : ${p.name} exile ${state.cards[iid].name}.`);
        }
        const mine = exiled.find((i) => state.cards[i].owner === controller);
        if (!mine) return;
        const mv = cardData(db, state.cards[mine]).cmc;
        for (const iid of exiled) {
          if (iid !== mine && cardData(db, state.cards[iid]).cmc >= mv) continue;
          state.cards[iid].playable = { player: controller, until: state.turn, free: true };
        }
      },
    },
  ],
});

// ───────────────────────── Wanda's Vision ─────────────────────────

defineCard("Wanda's Vision", {
  complete: true,
  triggered: [
    {
      label: "Tu lances ton deuxième sort du tour : exile jusqu'à un non-terrain, tu peux le lancer gratuitement",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].spellsCast === 2,
      resolve: ({ db, state, controller }) => {
        const { hit, lands } = exileUntilNonland(db, state, controller);
        log(state, `Wanda's Vision : ${playerName(state, controller)} exile ${[...lands, ...(hit ? [hit] : [])].map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        if (hit) askYesNo(state, controller, `Wanda's Vision : lancer ${state.cards[hit].name} sans payer son coût ?`, "wWandaCast", { iid: hit });
      },
    },
  ],
});
defineChoice("wWandaCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.cards[iid]?.zone === "exile") castWithoutPaying(db, state, player, iid);
});

// ───────────────────────── Creative Technique ─────────────────────────

defineCard("Creative Technique", {
  complete: true,
  spell: {
    targets: [],
    summary: "Démonstration. Mélange ta bibliothèque, révèle des cartes jusqu'à un non-terrain, exile-le (le reste au-dessous, au hasard) ; tu peux le lancer sans payer son coût.",
    resolve: ({ db, state, controller }) => {
      shuffle(state, state.players[controller].library);
      // Les cartes révélées avant la bonne vont sous la bibliothèque (elles y sont déjà mélangées : ordre aléatoire).
      const { hit, lands } = exileUntilNonland(db, state, controller, false);
      log(state, `Creative Technique : ${playerName(state, controller)} révèle ${[...lands, ...(hit ? [hit] : [])].map((i) => state.cards[i].name).join(", ") || "rien"}.`);
      if (hit) askYesNo(state, controller, `Creative Technique : lancer ${state.cards[hit].name} sans payer son coût ?`, "wWandaCast", { iid: hit });
    },
  },
  triggered: [
    {
      label: "Démonstration : tu peux copier ce sort ; si tu le fais, un adversaire de ton choix le copie aussi",
      event: "cast",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, controller, event }) => {
        const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (original) askYesNo(state, controller, "Démonstration : copier Creative Technique ?", "wDemonstrate", { id: original.id });
      },
    },
  ],
});
defineChoice("wDemonstrate", (db, state, player, answer, data) => {
  const original = state.stack.find((s) => s.id === data.id);
  if (!answer.yes || !original) return;
  const copy = copySpell(state, original, player);
  offerNewTargets(db, state, player, [copy.id]);
  const foes = foesOf(state, player);
  if (foes.length === 1) return void demonstrateFoe(state, original.id, foes[0]);
  if (foes.length > 1) ask(state, { kind: "chooseMode", player, prompt: "Démonstration : quel adversaire copie aussi le sort ?", modes: foes.map((f) => playerName(state, f)), key: "wDemonstrateFoe", data: { id: original.id, foes } });
});
defineChoice("wDemonstrateFoe", (_db, state, _p, answer, data) => {
  const foe = (data.foes as number[])[answer.mode ?? 0];
  if (foe !== undefined) demonstrateFoe(state, data.id as string, foe);
});
function demonstrateFoe(state: GameState, id: string, foe: number) {
  const original = state.stack.find((s) => s.id === id);
  if (original) copySpell(state, original, foe);
}

// ───────────────────────── Improvisation Capstone ─────────────────────────

defineCard("Improvisation Capstone", {
  complete: true,
  spell: {
    targets: [],
    summary: "Exile des cartes du dessus jusqu'à une valeur de mana totale de 4 ou plus ; lance-en autant que tu veux sans payer. Paradigme.",
    resolve: ({ db, state, controller, source }) => {
      const lib = state.players[controller].library;
      const exiled: string[] = [];
      let total = 0;
      while (lib.length && total < 4) {
        const iid = lib[0];
        moveCard(state, iid, "exile");
        exiled.push(iid);
        total += cardData(db, state.cards[iid]).cmc;
      }
      log(state, `Improvisation Capstone : ${playerName(state, controller)} exile ${exiled.map((i) => state.cards[i].name).join(", ") || "rien"} (valeur de mana ${total}).`);
      // Paradigme : la première fois, la carte est exilée au lieu d'aller au cimetière ; une copie lancée ne l'est pas.
      if (source && !source.isToken && source.zone === "stack" && !state.cards[source.iid]?.paradigm) {
        source.exileInstead = true;
        source.paradigm = controller;
      }
      freeCastFrom(db, state, controller, exiled, null, "Improvisation Capstone");
    },
  },
});
defineKeywordAbility("wParadigm", {
  label: "Paradigme",
  event: "mainPhase",
  condition: () => false,
  resolve: ({ state, controller, source }) => {
    if (source && state.cards[source.iid]?.zone === "exile" && state.cards[source.iid].paradigm === controller)
      askYesNo(state, controller, `Paradigme : lancer une copie de ${source.name} sans payer son coût ?`, "wParadigmCast", { name: source.name });
  },
});
defineChoice("wParadigmCast", (db, state, player, answer, data) => {
  if (answer.yes) castCardCopy(db, state, player, data.name as string);
});
