// Cartes du deck « Kenrith, the Returned King » de Stéphane (ajout du 2026-12-04).
// Règles générales ajoutées au moteur pour ces cartes :
// - game.ts : Mana Flare / Heartbeat of Spring (mana de plus pour chaque terrain engagé), Rites of Flourishing (terrain
//   supplémentaire pour chaque joueur), Folio of Fancies (pas de taille maximale de main), Blazing Archon (ne peut pas
//   être attaqué), Ghostly Prison / Sphere of Safety (coût des attaques), sorts lancés par nom (Approach of the Second Sun) ;
// - ops.ts : victoire imposée par une carte (winGame), Laboratory Maniac ;
// - extra.ts : réduction des coûts d'activation de Biomancer's Familiar et de Zirda ;
// - effects.ts : adaptation partagée (Biomancer's Familiar).
import type { CardDb } from "../../shared/cards.ts";
import { STARTING_LIFE } from "../../shared/deckValidation.ts";
import { defineCard, defineChoice } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn } from "../effects.ts";
import { applyEtbRules, askLandManaBonus, askYesNo, autoPay } from "../game.ts";
import { addCounters, createToken, drawCards, gainLife, livingPlayers, log, moveCard, opponents, playerName, winGame } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, targetCard, thriving } from "./brago.ts";
import { createTreasures } from "./urdragon.ts";

const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

/** Couleurs parmi les permanents qu'un joueur contrôle. */
function colorsAmong(db: CardDb, state: GameState, player: number): ManaColor[] {
  const set = new Set<string>();
  for (const i of battlefieldOf(state, player)) for (const c of cardData(db, i).colors) set.add(c);
  return WUBRG.filter((c) => set.has(c));
}

/** Prendre le contrôle d'un permanent jusqu'à la fin du tour. */
function gainControlUntilEnd(state: GameState, inst: CardInstance, player: number) {
  if (inst.controller === player) return;
  if (inst.eotControl === undefined) inst.eotControl = inst.controller;
  inst.controller = player;
  inst.sick = true;
}

/** Le permanent source est-il encore en jeu, avec ses capacités ? */
const onField = (state: GameState, iid: string | undefined) => {
  const me = alive(state, iid);
  return me && !me.suppressed ? me : null;
};

// ───────────────────────── Commandant ─────────────────────────

defineCard("Kenrith, the Returned King", {
  complete: true,
  activated: [
    {
      label: "{R} : toutes les créatures gagnent le piétinement et la célérité jusqu'à la fin du tour",
      cost: { mana: "{R}" },
      resolve: ({ db, state }) => {
        for (const iid of state.battlefield) if (state.cards[iid] && isCreature(cardData(db, state.cards[iid]))) grantUntilEndOfTurn(state, iid, "Trample", "Haste");
        log(state, "Toutes les créatures gagnent le piétinement et la célérité jusqu'à la fin du tour.");
      },
    },
    {
      label: "{1}{G} : un marqueur +1/+1 sur une créature ciblée",
      cost: { mana: "{1}{G}" },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
    {
      label: "{2}{W} : un joueur ciblé gagne 5 PV",
      cost: { mana: "{2}{W}" },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") gainLife(state, t.player, 5);
      },
    },
    {
      label: "{3}{U} : un joueur ciblé pioche une carte",
      cost: { mana: "{3}{U}" },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") drawCards(state, t.player, 1);
      },
    },
    {
      label: "{4}{B} : une carte de créature ciblée d'un cimetière arrive sur le champ de bataille sous le contrôle de son propriétaire",
      cost: { mana: "{4}{B}" },
      targets: [{ kind: "graveyardCard", label: "Cible : une carte de créature dans un cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "battlefield");
        const inst = state.cards[iid];
        if (inst?.zone !== "battlefield") return;
        inst.controller = inst.owner;
        applyEtbRules(db, state, iid, 0);
        log(state, `${inst.name} arrive sur le champ de bataille sous le contrôle de ${playerName(state, inst.owner)}.`);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Faeburrow Elder", {
  complete: true, // vigilance : mot-clé géré par le moteur
  statics: [
    {
      label: "+1/+1 pour chaque couleur parmi les permanents que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => colorsAmong(db, state, me.controller).length,
      toughness: (db, state, me) => colorsAmong(db, state, me.controller).length,
    },
  ],
  activated: [
    {
      label: "{T} : un mana de chaque couleur parmi tes permanents",
      cost: { tap: true },
      isMana: true,
      resolve: ({ db, state, controller }) => {
        const colors = colorsAmong(db, state, controller);
        for (const c of colors) state.players[controller].manaPool[c]++;
        log(state, `${playerName(state, controller)} ajoute ${colors.map((c) => `{${c}}`).join("") || "rien"} (Faeburrow Elder).`);
      },
    },
  ],
});

defineCard("Biomancer's Familiar", {
  complete: true, // réduction des capacités activées de tes créatures : extra.ts
  activated: [
    {
      label: "{T} : la prochaine adaptation de la créature ciblée ce tour se fait comme si elle n'avait pas de marqueur +1/+1",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.adaptFresh = state.turn;
        log(state, `${t.name} : sa prochaine adaptation de ce tour ignorera ses marqueurs +1/+1.`);
      },
    },
  ],
});

// Blazing Archon : vol (mot-clé) ; « les créatures ne peuvent pas t'attaquer » : géré par le moteur (game.ts).
defineCard("Blazing Archon", { complete: true });

// Laboratory Maniac : remplacement de la pioche dans une bibliothèque vide (ops.ts).
defineCard("Laboratory Maniac", { complete: true });

// Zirda : la réduction des coûts d'activation est dans extra.ts. Compagnon : ne s'applique que si la carte
// est choisie comme compagnon hors du deck ; dans les 99, cette capacité ne fait rien.
defineCard("Zirda, the Dawnwaker", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : une créature ciblée ne peut pas bloquer ce tour-ci",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "CantBlock");
        log(state, `${t.name} ne peut pas bloquer ce tour-ci.`);
      },
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

thriving("Thriving Bluff", "R");
thriving("Thriving Grove", "G");

defineCard("Cascading Cataracts", {
  complete: true, // indestructible et {T} : {C} : gérés par le moteur
  activated: [
    {
      label: "{5}, {T} : cinq manas répartis comme tu veux entre les couleurs",
      cost: { mana: "{5}", tap: true },
      isMana: true,
      resolve: ({ state, controller }) => askCataracts(state, controller, 5, []),
    },
  ],
});
function askCataracts(state: GameState, player: number, left: number, got: ManaColor[]) {
  ask(state, { kind: "chooseMode", player, prompt: `Cascading Cataracts : couleur du mana ${6 - left} sur 5 ?`, modes: COLOR_NAMES, key: "cataractsMana", data: { left, got } });
}
defineChoice("cataractsMana", (db, state, player, answer, data) => {
  const c = WUBRG[answer.mode ?? 0];
  state.players[player].manaPool[c]++;
  const got = [...(data.got as ManaColor[]), c];
  const left = (data.left as number) - 1;
  if (left > 0) return askCataracts(state, player, left, got);
  log(state, `${playerName(state, player)} ajoute ${got.map((x) => `{${x}}`).join("")} (Cascading Cataracts).`);
  // Mana Flare, Heartbeat of Spring : un mana de plus d'un des types produits.
  askLandManaBonus(db, state, player, WUBRG.filter((x) => got.includes(x)));
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Howling Mine", {
  complete: true,
  triggered: [
    {
      label: "Étape de pioche de chaque joueur : s'il est dégagé, ce joueur pioche une carte de plus",
      event: "drawStep",
      condition: (_db, _s, me) => !me.tapped,
      resolve: ({ state, source, event }) => {
        const me = onField(state, source?.iid);
        if (!me || me.tapped || event.player === undefined) return;
        drawCards(state, event.player, 1);
        log(state, `Howling Mine : ${playerName(state, event.player)} pioche une carte de plus.`);
      },
    },
  ],
});

defineCard("Horn of Greed", {
  complete: true,
  triggered: [
    {
      label: "Un joueur joue un terrain : il pioche une carte",
      event: "landPlayed",
      condition: () => true,
      resolve: ({ state, event }) => {
        if (event.player === undefined || state.players[event.player]?.lost) return;
        drawCards(state, event.player, 1);
        log(state, `Horn of Greed : ${playerName(state, event.player)} pioche une carte.`);
      },
    },
  ],
});

defineCard("Folio of Fancies", {
  complete: true, // « Players have no maximum hand size » : game.ts (nettoyage)
  activated: [
    {
      label: "{X}{X}, {T} : chaque joueur pioche X cartes",
      cost: { mana: "{X}{X}", tap: true },
      resolve: ({ state, x }) => {
        for (const p of livingPlayers(state)) drawCards(state, p.id, x);
        log(state, `Folio of Fancies : chaque joueur pioche ${x} carte${x > 1 ? "s" : ""}.`);
      },
    },
    {
      label: "{2}{U}, {T} : chaque adversaire meule autant de cartes qu'il en a en main",
      cost: { mana: "{2}{U}", tap: true },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) {
          const p = state.players[o];
          const n = Math.min(p.hand.length, p.library.length);
          for (const iid of p.library.slice(0, n)) moveCard(state, iid, "graveyard");
          log(state, `${p.name} meule ${n} carte${n > 1 ? "s" : ""} (Folio of Fancies).`);
        }
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

/** « At the beginning of each player's draw step, that player draws an additional card. » */
const extraDraw = (name: string) => ({
  label: "Étape de pioche de chaque joueur : ce joueur pioche une carte de plus",
  event: "drawStep" as const,
  condition: () => true,
  resolve: ({ state, event }: { state: GameState; event: { player?: number } }) => {
    if (event.player === undefined || state.players[event.player]?.lost) return;
    drawCards(state, event.player, 1);
    log(state, `${name} : ${playerName(state, event.player)} pioche une carte de plus.`);
  },
});

defineCard("Dictate of Kruphix", { complete: true, triggered: [extraDraw("Dictate of Kruphix")] }); // flash : mot-clé
defineCard("Rites of Flourishing", { complete: true, triggered: [extraDraw("Rites of Flourishing")] }); // terrain supplémentaire : game.ts

// Mana Flare, Heartbeat of Spring : capacités déclenchées de mana, gérées par le moteur (game.ts, tapForMana).
defineCard("Mana Flare", { complete: true });
defineCard("Heartbeat of Spring", { complete: true });

// Ghostly Prison, Sphere of Safety : coût des attaques payé à la déclaration (game.ts).
defineCard("Ghostly Prison", { complete: true });
defineCard("Sphere of Safety", { complete: true });

defineCard("Smothering Tithe", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire pioche : il peut payer {2}, sinon tu crées un Trésor",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && opponents(state, me.controller).includes(e.player),
      resolve: ({ state, controller, event }) => {
        const who = event.player;
        if (who === undefined || state.players[who]?.lost) return;
        askYesNo(state, who, `Smothering Tithe : payer {2} ? Sinon, ${playerName(state, controller)} crée un Trésor.`, "smotheringTithe", { owner: controller });
      },
    },
  ],
});
defineChoice("smotheringTithe", (db, state, player, answer, data) => {
  const owner = data.owner as number;
  if (answer.yes && autoPay(db, state, player, "{2}")) {
    log(state, `${playerName(state, player)} paie {2} (Smothering Tithe).`);
    return;
  }
  if (answer.yes) log(state, `${playerName(state, player)} ne peut pas payer {2}.`);
  if (!state.players[owner]?.lost) createTreasures(state, owner, 1);
});

defineCard("Revel in Riches", {
  complete: true,
  triggered: [
    {
      label: "Une créature d'un adversaire meurt : crée un Trésor",
      event: "dies",
      condition: (db, state, me, e) => !!e.snapshot && isCreature(cardData(db, e.snapshot)) && opponents(state, me.controller).includes(e.snapshot.controller),
      fromGraveyard: false,
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
    {
      label: "Entretien : avec dix Trésors ou plus, tu gagnes la partie",
      event: "upkeep",
      condition: (db, state, me, e) => e.player === me.controller && treasures(db, state, me.controller) >= 10,
      resolve: ({ db, state, controller }) => {
        if (treasures(db, state, controller) >= 10) winGame(state, controller, "Revel in Riches");
      },
    },
  ],
});
function treasures(db: CardDb, state: GameState, player: number): number {
  return battlefieldOf(state, player).filter((i) => cardData(db, i).typeLine.includes("Treasure")).length;
}

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Tribal", "Land", "Planeswalker", "Sorcery"];
/** Happily Ever After : les trois conditions de victoire. */
function everAfter(db: CardDb, state: GameState, player: number): boolean {
  if (colorsAmong(db, state, player).length < 5) return false;
  const types = new Set<string>();
  const p = state.players[player];
  for (const c of [...battlefieldOf(state, player), ...p.graveyard.map((i) => state.cards[i]).filter(Boolean)]) {
    const front = cardData(db, c).typeLine.split(" — ")[0];
    for (const t of CARD_TYPES) if (front.includes(t)) types.add(t === "Tribal" ? "Kindred" : t);
  }
  return types.size >= 6 && p.life >= STARTING_LIFE[state.format];
}

defineCard("Happily Ever After", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chaque joueur gagne 5 PV et pioche une carte",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state }) => {
        for (const p of livingPlayers(state)) gainLife(state, p.id, 5);
        for (const p of livingPlayers(state)) drawCards(state, p.id, 1);
        log(state, "Happily Ever After : chaque joueur gagne 5 PV et pioche une carte.");
      },
    },
    {
      label: "Entretien : cinq couleurs, six types de carte et PV au moins égaux au départ : tu gagnes la partie",
      event: "upkeep",
      condition: (db, state, me, e) => e.player === me.controller && everAfter(db, state, me.controller),
      resolve: ({ db, state, controller }) => {
        if (everAfter(db, state, controller)) winGame(state, controller, "Happily Ever After");
      },
    },
  ],
});

// ───────────────────────── Rituels ─────────────────────────

defineCard("Approach of the Second Sun", {
  complete: true,
  spell: {
    targets: [],
    summary: "Si lancé depuis la main après un autre Approach : tu gagnes. Sinon : 7e carte de ta bibliothèque et tu gagnes 7 PV",
    resolve: ({ state, controller, item }) => {
      const casts = state.players[controller].castNames?.["Approach of the Second Sun"] ?? 0;
      if (item.data?.fromHand && casts >= 2) {
        winGame(state, controller, "Approach of the Second Sun");
        return;
      }
      const iid = item.iid;
      const inst = iid ? state.cards[iid] : undefined;
      if (inst?.zone === "stack") {
        moveCard(state, inst.iid, "library", "top");
        const lib = state.players[inst.owner].library;
        if (lib[0] === inst.iid) {
          lib.shift();
          lib.splice(Math.min(6, lib.length), 0, inst.iid);
        }
        log(state, `Approach of the Second Sun est mis en 7e position dans la bibliothèque de ${playerName(state, inst.owner)}.`);
      }
      gainLife(state, controller, 7);
    },
  },
});

defineCard("Fractured Identity", {
  complete: true,
  spell: {
    targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
    summary: "Exile un permanent non-terrain ; chaque autre joueur crée un jeton copie",
    resolve: ({ db, state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!t) return;
      const card = structuredClone(cardData(db, { ...t, animated: undefined }));
      const owner = t.controller;
      moveCard(state, t.iid, "exile");
      log(state, `${t.name} est exilé.`);
      for (const p of livingPlayers(state)) {
        if (p.id === owner) continue;
        const [tok] = createToken(state, p.id, card, 1);
        if (tok) applyEtbRules(db, state, tok, 0);
        log(state, `${p.name} crée un jeton copie de ${card.name}.`);
      }
    },
  },
});

defineCard("Insurrection", {
  complete: true,
  spell: {
    targets: [],
    summary: "Dégage toutes les créatures, tu en prends le contrôle et elles gagnent la célérité jusqu'à la fin du tour",
    resolve: ({ db, state, controller }) => {
      for (const iid of [...state.battlefield]) {
        const c = state.cards[iid];
        if (!c || !isCreature(cardData(db, c))) continue;
        if (c.tapped) {
          c.tapped = false;
          state.events.push({ kind: "untapped", iid, player: c.controller });
        }
        gainControlUntilEnd(state, c, controller);
        grantUntilEndOfTurn(state, iid, "Haste");
      }
      log(state, `${playerName(state, controller)} dégage toutes les créatures et en prend le contrôle jusqu'à la fin du tour ; elles gagnent la célérité.`);
    },
  },
});

