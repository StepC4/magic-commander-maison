// Cartes du deck « Kenrith, the Returned King » de Stéphane (ajout du 2026-12-04).
// Règles générales ajoutées au moteur pour ces cartes :
// - game.ts : Mana Flare / Heartbeat of Spring (mana de plus pour chaque terrain engagé), Rites of Flourishing (terrain
//   supplémentaire pour chaque joueur), Folio of Fancies (pas de taille maximale de main), Blazing Archon (ne peut pas
//   être attaqué), Ghostly Prison / Sphere of Safety (coût des attaques), sorts lancés par nom (Approach of the Second Sun) ;
// - ops.ts : victoire imposée par une carte (winGame), Laboratory Maniac ;
// - extra.ts : réduction des coûts d'activation de Biomancer's Familiar et de Zirda ;
// - effects.ts : adaptation partagée (Biomancer's Familiar).
import { hasPriority } from "../teams.ts";
import type { Card, CardDb } from "../../shared/cards.ts";
import { STARTING_LIFE } from "../../shared/deckValidation.ts";
import { defineCard, defineChoice } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isLand, isPlaneswalker } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askLandManaBonus, askYesNo, autoPay, planManaPayment } from "../game.ts";
import { addCounters, canBeSacrificed, createToken, dealDamage, drawCards, gainLife, lifeLostThisTurn, livingPlayers, log, moveCard, nextPlayer, opponents, playerName, tokenDef, winGame } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, targetCard, thriving } from "./brago.ts";
import { choose, createTreasures } from "./urdragon.ts";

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


// ═════════════════════ Liste complète (2026-12-04, matin) : 32 cartes de plus ═════════════════════

/** Joueurs encore en jeu, dans l'ordre du tour en commençant par `first`. */
function turnOrderFrom(state: GameState, first: number): number[] {
  const out: number[] = [];
  let p = state.players[first]?.lost ? nextPlayer(state, first) : first;
  for (let k = 0; k < state.players.length && !out.includes(p); k++) {
    out.push(p);
    p = nextPlayer(state, p);
  }
  return out;
}

/** Met une carte sur le champ de bataille sous le contrôle de `controller` et applique ses règles d'arrivée. */
function putOntoBattlefield(db: CardDb, state: GameState, iid: string, controller: number, tapped = false) {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  inst.controller = controller;
  applyEtbRules(db, state, iid, 0, tapped);
}

/** Choisir un adversaire (« Choose an opponent »). */
function askOpponent(state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown> = {}) {
  const opps = opponents(state, player);
  if (!opps.length) return;
  ask(state, { kind: "chooseMode", player, prompt, modes: opps.map((o) => playerName(state, o)), key, data: { ...data, opps } });
}
const chosenOpponent = (data: Record<string, unknown>, mode: number | undefined) => (data.opps as number[])[mode ?? 0];

// ───────── Effets « mana en plus » et « pioche en plus » déjà gérés par le moteur ─────────

defineCard("Dictate of Karametra", { complete: true }); // flash : mot-clé ; mana en plus : game.ts
defineCard("Zhur-Taa Ancient", { complete: true }); // mana en plus : game.ts
defineCard("Propaganda", { complete: true }); // coût des attaques : game.ts
defineCard("Heartstone", { complete: true }); // réduction des coûts d'activation : extra.ts
defineCard("Tidal Barracuda", { complete: true }); // flash pour tous et sorts interdits aux adversaires : game.ts (canCastNow)
defineCard("Kami of the Crescent Moon", { complete: true, triggered: [extraDraw("Kami of the Crescent Moon")] });

defineCard("Nekusar, the Mindrazer", {
  complete: true,
  triggered: [
    extraDraw("Nekusar, the Mindrazer"),
    {
      label: "Un adversaire pioche une carte : Nekusar lui inflige 1 blessure",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && opponents(state, me.controller).includes(e.player),
      resolve: ({ db, state, source, event }) => {
        if (event.player === undefined || state.players[event.player]?.lost || !source) return;
        dealDamage(state, db, source, { kind: "player", player: event.player }, 1);
      },
    },
  ],
});

defineCard("Well of Ideas", {
  complete: true,
  triggered: [
    {
      label: "Arrive : pioche deux cartes",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, controller }) => drawCards(state, controller, 2),
    },
    {
      label: "Étape de pioche : les autres joueurs piochent une carte de plus, toi deux",
      event: "drawStep",
      condition: () => true,
      resolve: ({ state, controller, event }) => {
        if (event.player === undefined || state.players[event.player]?.lost) return;
        const n = event.player === controller ? 2 : 1;
        drawCards(state, event.player, n);
        log(state, `Well of Ideas : ${playerName(state, event.player)} pioche ${n} carte${n > 1 ? "s" : ""} de plus.`);
      },
    },
  ],
});

defineCard("Ghirapur Orrery", {
  complete: true, // terrain supplémentaire : game.ts
  triggered: [
    {
      label: "Entretien de chaque joueur : s'il n'a pas de carte en main, il pioche trois cartes",
      event: "upkeep",
      condition: (_db, state, _me, e) => e.player !== undefined && state.players[e.player]?.hand.length === 0,
      resolve: ({ state, event }) => {
        const p = event.player === undefined ? undefined : state.players[event.player];
        if (!p || p.lost || p.hand.length) return;
        drawCards(state, p.id, 3);
        log(state, `Ghirapur Orrery : ${p.name} pioche trois cartes.`);
      },
    },
  ],
});

// ───────── Artefacts et terrains ─────────

defineCard("Temple Bell", {
  complete: true,
  activated: [{ label: "{T} : chaque joueur pioche une carte", cost: { tap: true }, resolve: ({ state }) => livingPlayers(state).forEach((p) => drawCards(state, p.id, 1)) }],
});

defineCard("Mikokoro, Center of the Sea", {
  complete: true, // {T} : {C} géré par le moteur
  activated: [{ label: "{2}, {T} : chaque joueur pioche une carte", cost: { mana: "{2}", tap: true }, resolve: ({ state }) => livingPlayers(state).forEach((p) => drawCards(state, p.id, 1)) }],
});

defineCard("Commander's Sphere", {
  complete: true, // mana de l'identité du commandant : moteur
  activated: [{ label: "Sacrifier : pioche une carte", cost: { sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Victory Chimes", {
  complete: true, // se dégage pendant l'étape de dégagement des autres joueurs : game.ts
  activated: [
    {
      label: "{T} : un joueur de ton choix ajoute {C}",
      cost: { tap: true },
      isMana: true,
      resolve: ({ state, controller }) => {
        const players = turnOrderFrom(state, controller);
        ask(state, { kind: "chooseMode", player: controller, prompt: "Victory Chimes : quel joueur ajoute {C} ?", modes: players.map((p) => playerName(state, p)), key: "victoryChimes", data: { players } });
      },
    },
  ],
});
defineChoice("victoryChimes", (_db, state, _player, answer, data) => {
  const who = (data.players as number[])[answer.mode ?? 0];
  if (state.players[who]?.lost) return;
  state.players[who].manaPool.C++;
  log(state, `Victory Chimes : ${playerName(state, who)} ajoute {C}.`);
});

// ───────── Créatures ─────────

const SOLDIER = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
const SPIRIT_FLYER = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, ["W"], ["Flying"]);

defineCard("Akroan Horse", {
  complete: true, // défenseur : mot-clé
  triggered: [
    {
      label: "Arrive : un adversaire en prend le contrôle",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, controller, source }) => askOpponent(state, controller, "Akroan Horse : quel adversaire en prend le contrôle ?", "akroanHorse", { iid: source?.iid }),
    },
    {
      label: "Ton entretien : chaque adversaire crée un Soldat 1/1 blanc",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) createToken(state, o, SOLDIER, 1);
        log(state, "Akroan Horse : chaque adversaire crée un Soldat 1/1 blanc.");
      },
    },
  ],
});
defineChoice("akroanHorse", (_db, state, _player, answer, data) => {
  const me = alive(state, data.iid as string);
  const to = chosenOpponent(data, answer.mode);
  if (!me || state.players[to]?.lost || me.controller === to) return;
  me.controller = to;
  me.sick = true;
  log(state, `${playerName(state, to)} prend le contrôle d'Akroan Horse.`);
});

defineCard("Braids, Conjurer Adept", {
  complete: true,
  triggered: [
    {
      label: "Entretien de chaque joueur : il peut mettre un artefact, une créature ou un terrain de sa main sur le champ de bataille",
      event: "upkeep",
      condition: () => true,
      resolve: ({ db, state, event }) => {
        const who = event.player;
        if (who === undefined || state.players[who]?.lost) return;
        const options = state.players[who].hand.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isArtifact(c) || isCreature(c) || isLand(c);
        });
        choose(state, who, "Braids, Conjurer Adept : mettre un artefact, une créature ou un terrain de ta main sur le champ de bataille ? (aucun = non)", options, 0, 1, "braidsPut");
      },
    },
  ],
});
defineChoice("braidsPut", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !state.players[player].hand.includes(iid)) return;
  putOntoBattlefield(db, state, iid, player);
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille (Braids).`);
});

defineCard("Dakra Mystic", {
  complete: true,
  activated: [
    {
      label: "{U}, {T} : chaque joueur révèle le dessus de sa bibliothèque ; au cimetière, sinon chacun pioche",
      cost: { mana: "{U}", tap: true },
      resolve: ({ state, controller }) => {
        const tops = livingPlayers(state).flatMap((p) => (p.library[0] ? [p.library[0]] : []));
        log(state, `Dakra Mystic : cartes révélées : ${tops.map((i) => `${state.cards[i].name} (${playerName(state, state.cards[i].owner)})`).join(", ") || "aucune"}.`);
        askYesNo(state, controller, `Dakra Mystic : mettre les cartes révélées (${tops.map((i) => state.cards[i].name).join(", ") || "aucune"}) dans les cimetières ? Sinon, chaque joueur pioche une carte.`, "dakraMystic", { tops });
      },
    },
  ],
});
defineChoice("dakraMystic", (_db, state, _player, answer, data) => {
  if (answer.yes) {
    for (const iid of data.tops as string[]) if (state.cards[iid]?.zone === "library") moveCard(state, iid, "graveyard");
    log(state, "Dakra Mystic : les cartes révélées vont au cimetière.");
    return;
  }
  for (const p of livingPlayers(state)) drawCards(state, p.id, 1);
  log(state, "Dakra Mystic : chaque joueur pioche une carte.");
});

defineCard("Edric, Spymaster of Trest", {
  complete: true,
  triggered: [
    {
      label: "Une créature inflige des blessures de combat à un de tes adversaires : son contrôleur peut piocher",
      event: "damage",
      condition: (db, state, me, e) => !!e.combat && e.player !== undefined && opponents(state, me.controller).includes(e.player) && !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, event }) => {
        const who = event.controller;
        if (who === undefined || state.players[who]?.lost) return;
        askYesNo(state, who, "Edric, Spymaster of Trest : piocher une carte ?", "edricDraw", {});
      },
    },
  ],
});
defineChoice("edricDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

defineCard("Kynaios and Tiro of Meletis", {
  complete: true,
  triggered: [
    {
      label: "Ton étape de fin : pioche ; chacun peut poser un terrain, les adversaires qui ne le font pas piochent",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 1);
        kynaiosNext(db, state, controller, turnOrderFrom(state, controller), 0, []);
      },
    },
  ],
});
function kynaiosNext(db: CardDb, state: GameState, owner: number, order: number[], idx: number, put: number[]) {
  for (let i = idx; i < order.length; i++) {
    const who = order[i];
    const lands = state.players[who].lost ? [] : state.players[who].hand.filter((c) => isLand(cardData(db, state.cards[c])));
    if (lands.length) {
      choose(state, who, "Kynaios and Tiro : mettre un terrain de ta main sur le champ de bataille ? (aucun = non" + (who === owner ? ")" : " : tu pioches une carte)"), lands, 0, 1, "kynaiosLand", { owner, order, idx: i, put });
      return;
    }
  }
  for (const o of opponents(state, owner)) if (!put.includes(o)) drawCards(state, o, 1);
}
defineChoice("kynaiosLand", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  const put = [...(data.put as number[])];
  if (iid && state.players[player].hand.includes(iid)) {
    putOntoBattlefield(db, state, iid, player);
    put.push(player);
    log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille (Kynaios and Tiro).`);
  }
  kynaiosNext(db, state, data.owner as number, data.order as number[], (data.idx as number) + 1, put);
});

// Ludevic : partenaire (deux commandants) ne joue que dans la zone de commandement ; dans les 99, sans effet.
defineCard("Ludevic, Necro-Alchemist", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin de chaque joueur : il peut piocher si un autre joueur que toi a perdu des PV ce tour-ci",
      event: "endStep",
      condition: (_db, state, me) => state.players.some((p) => p.id !== me.controller && lifeLostThisTurn(state, p.id) > 0),
      resolve: ({ state, controller, event }) => {
        const who = event.player;
        if (who === undefined || state.players[who]?.lost) return;
        if (!state.players.some((p) => p.id !== controller && lifeLostThisTurn(state, p.id) > 0)) return;
        askYesNo(state, who, "Ludevic, Necro-Alchemist : piocher une carte ?", "ludevicDraw", {});
      },
    },
  ],
});
defineChoice("ludevicDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

defineCard("Noble Benefactor", {
  complete: true,
  triggered: [
    {
      label: "Meurt : chaque joueur peut chercher une carte et la mettre dans sa main",
      event: "dies",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      fromGraveyard: true,
      resolve: ({ db, state, controller }) => {
        for (const p of turnOrderFrom(state, controller)) searchLibrary(db, state, p, () => true, { to: "hand", prompt: "Noble Benefactor : chercher une carte (facultatif) ?" });
      },
    },
  ],
});

defineCard("Veteran Explorer", {
  complete: true,
  triggered: [
    {
      label: "Meurt : chaque joueur peut chercher jusqu'à deux terrains de base et les mettre sur le champ de bataille",
      event: "dies",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      fromGraveyard: true,
      resolve: ({ db, state, controller }) => {
        for (const p of turnOrderFrom(state, controller))
          searchLibrary(db, state, p, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", max: 2, prompt: "Veteran Explorer : jusqu'à deux terrains de base (facultatif)." });
      },
    },
  ],
});

defineCard("Orzhov Advokist", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : chaque joueur peut mettre deux marqueurs +1/+1 sur une de ses créatures ; s'il le fait, ses créatures ne peuvent pas t'attaquer",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => advokistNext(db, state, controller, turnOrderFrom(state, controller), 0),
    },
  ],
});
function advokistNext(db: CardDb, state: GameState, owner: number, order: number[], idx: number) {
  for (let i = idx; i < order.length; i++) {
    const who = order[i];
    const mine = state.players[who].lost ? [] : battlefieldOf(state, who).filter((c) => isCreature(cardData(db, c)));
    if (!mine.length) continue;
    const warn = who === owner ? "" : ` Si tu le fais, tes créatures ne pourront pas attaquer ${playerName(state, owner)} ni ses planeswalkers jusqu'à son prochain tour.`;
    choose(state, who, `Orzhov Advokist : mettre deux marqueurs +1/+1 sur une de tes créatures ? (aucune = non)${warn}`, mine.map((c) => c.iid), 0, 1, "advokistCounters", { owner, order, idx: i });
    return;
  }
}
defineChoice("advokistCounters", (db, state, player, answer, data) => {
  const owner = data.owner as number;
  const c = alive(state, answer.iids?.[0]);
  if (c && c.controller === player) {
    addCounters(state, c.iid, "+1/+1", 2);
    log(state, `${playerName(state, player)} met deux marqueurs +1/+1 sur ${c.name} (Orzhov Advokist).`);
    if (player !== owner) {
      (state.attackBans ??= []).push({ attacker: player, defender: owner });
      log(state, `Les créatures de ${playerName(state, player)} ne peuvent pas attaquer ${playerName(state, owner)} jusqu'à son prochain tour.`);
    }
  }
  advokistNext(db, state, owner, data.order as number[], (data.idx as number) + 1);
});

defineCard("Selvala, Explorer Returned", {
  complete: true,
  activated: [
    {
      label: "Parlementer — {T} : chacun révèle le dessus de sa bibliothèque ; {G} et 1 PV par carte non-terrain ; puis chacun pioche",
      cost: { tap: true },
      isMana: true,
      // « Activate only as an instant » : seulement quand on a la priorité.
      restriction: (_db, state, inst) => (hasPriority(state, inst.controller) ? null : "Seulement quand tu as la priorité (comme un éphémère)."),
      resolve: ({ db, state, controller }) => {
        const tops = livingPlayers(state).flatMap((p) => (p.library[0] ? [p.library[0]] : []));
        const nonland = tops.filter((i) => !isLand(cardData(db, state.cards[i]))).length;
        log(state, `Selvala : cartes révélées : ${tops.map((i) => state.cards[i].name).join(", ") || "aucune"}.`);
        state.players[controller].manaPool.G += nonland;
        if (nonland) gainLife(state, controller, nonland);
        for (const p of livingPlayers(state)) drawCards(state, p.id, 1);
        log(state, `${playerName(state, controller)} ajoute ${nonland} {G} et gagne ${nonland} PV ; chaque joueur pioche une carte.`);
      },
    },
  ],
});

// ───────── Enchantements ─────────

defineCard("Awakening", {
  complete: true,
  triggered: [
    {
      label: "Début de chaque entretien : dégage toutes les créatures et tous les terrains",
      event: "upkeep",
      condition: () => true,
      resolve: ({ db, state }) => {
        for (const iid of state.battlefield) {
          const c = state.cards[iid];
          if (!c?.tapped) continue;
          const card = cardData(db, c);
          if (!isCreature(card) && !isLand(card)) continue;
          c.tapped = false;
          state.events.push({ kind: "untapped", iid, player: c.controller });
        }
        log(state, "Awakening : toutes les créatures et tous les terrains se dégagent.");
      },
    },
  ],
});

// ───────── Éphémères et rituels ─────────

defineCard("Benevolent Offering", {
  complete: true,
  spell: {
    targets: [],
    summary: "Toi et un adversaire créez trois Esprits 1/1 volants ; toi et un adversaire gagnez 2 PV par créature",
    resolve: ({ state, controller }) => askOpponent(state, controller, "Benevolent Offering : avec quel adversaire créer trois Esprits 1/1 volants ?", "benevolentSpirits"),
  },
});
defineChoice("benevolentSpirits", (_db, state, player, answer, data) => {
  const o = chosenOpponent(data, answer.mode);
  createToken(state, player, SPIRIT_FLYER, 3);
  if (!state.players[o]?.lost) createToken(state, o, SPIRIT_FLYER, 3);
  log(state, `${playerName(state, player)} et ${playerName(state, o)} créent chacun trois Esprits 1/1 volants.`);
  askOpponent(state, player, "Benevolent Offering : avec quel adversaire gagner 2 PV par créature ?", "benevolentLife");
});
defineChoice("benevolentLife", (db, state, player, answer, data) => {
  const o = chosenOpponent(data, answer.mode);
  const count = (p: number) => battlefieldOf(state, p).filter((c) => isCreature(cardData(db, c))).length;
  const mine = count(player);
  const theirs = count(o);
  gainLife(state, player, 2 * mine);
  if (!state.players[o]?.lost) gainLife(state, o, 2 * theirs);
  log(state, `${playerName(state, player)} gagne ${2 * mine} PV, ${playerName(state, o)} gagne ${2 * theirs} PV (Benevolent Offering).`);
});

defineCard("Intellectual Offering", {
  complete: true,
  spell: {
    targets: [],
    summary: "Toi et un adversaire piochez trois cartes ; toi et un adversaire dégagez vos permanents non-terrain",
    resolve: ({ state, controller }) => askOpponent(state, controller, "Intellectual Offering : avec quel adversaire piocher trois cartes ?", "intellectualDraw"),
  },
});
defineChoice("intellectualDraw", (_db, state, player, answer, data) => {
  const o = chosenOpponent(data, answer.mode);
  drawCards(state, player, 3);
  if (!state.players[o]?.lost) drawCards(state, o, 3);
  log(state, `${playerName(state, player)} et ${playerName(state, o)} piochent chacun trois cartes.`);
  askOpponent(state, player, "Intellectual Offering : avec quel adversaire dégager les permanents non-terrain ?", "intellectualUntap");
});
defineChoice("intellectualUntap", (db, state, player, answer, data) => {
  const o = chosenOpponent(data, answer.mode);
  for (const p of [player, o]) {
    for (const c of battlefieldOf(state, p)) {
      if (!c.tapped || isLand(cardData(db, c))) continue;
      c.tapped = false;
      state.events.push({ kind: "untapped", iid: c.iid, player: p });
    }
  }
  log(state, `Les permanents non-terrain de ${playerName(state, player)} et de ${playerName(state, o)} se dégagent.`);
});

/** Join forces : chaque joueur, en commençant par toi, peut payer autant de mana qu'il veut. */
function joinForces(db: CardDb, state: GameState, owner: number, key: string, name: string) {
  joinNext(db, state, { owner, key, name, order: turnOrderFrom(state, owner), idx: 0, total: 0 });
}
function maxPayable(db: CardDb, state: GameState, player: number): number {
  let n = 0;
  while (n < 40 && planManaPayment(db, state, player, `{${n + 1}}`, 0)) n++;
  return n;
}
function joinNext(db: CardDb, state: GameState, d: { owner: number; key: string; name: string; order: number[]; idx: number; total: number }) {
  for (let i = d.idx; i < d.order.length; i++) {
    const who = d.order[i];
    if (state.players[who].lost) continue;
    const max = maxPayable(db, state, who);
    if (max <= 0) continue;
    ask(state, {
      kind: "chooseMode",
      player: who,
      prompt: `${d.name} (forces unies) : combien de mana payer ? (total actuel : ${d.total})`,
      modes: Array.from({ length: max + 1 }, (_, k) => String(k)),
      key: "joinForcesPay",
      data: { ...d, idx: i },
    });
    return;
  }
  JOIN_EFFECTS[d.key](db, state, d.owner, d.total);
}
defineChoice("joinForcesPay", (db, state, player, answer, data) => {
  const d = data as { owner: number; key: string; name: string; order: number[]; idx: number; total: number };
  let n = answer.mode ?? 0;
  if (n > 0 && !autoPay(db, state, player, `{${n}}`)) n = 0;
  if (n > 0) log(state, `${playerName(state, player)} paie ${n} mana (${d.name}).`);
  joinNext(db, state, { ...d, idx: d.idx + 1, total: d.total + n });
});
const JOIN_EFFECTS: Record<string, (db: CardDb, state: GameState, owner: number, x: number) => void> = {
  mindsAglow: (_db, state, owner, x) => {
    for (const p of turnOrderFrom(state, owner)) drawCards(state, p, x);
    log(state, `Minds Aglow : chaque joueur pioche ${x} carte${x > 1 ? "s" : ""}.`);
  },
  collectiveVoyage: (db, state, owner, x) => {
    if (x <= 0) {
      log(state, "Collective Voyage : personne n'a payé de mana.");
      return;
    }
    for (const p of turnOrderFrom(state, owner))
      searchLibrary(db, state, p, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, max: x, prompt: `Collective Voyage : jusqu'à ${x} terrain(s) de base (engagés).` });
  },
};

defineCard("Minds Aglow", {
  complete: true,
  spell: { targets: [], summary: "Forces unies : chaque joueur pioche X cartes (X = mana payé par tous)", resolve: ({ db, state, controller }) => joinForces(db, state, controller, "mindsAglow", "Minds Aglow") },
});
defineCard("Collective Voyage", {
  complete: true,
  spell: { targets: [], summary: "Forces unies : chaque joueur cherche jusqu'à X terrains de base (X = mana payé par tous)", resolve: ({ db, state, controller }) => joinForces(db, state, controller, "collectiveVoyage", "Collective Voyage") },
});

defineCard("Tempt with Discovery", {
  complete: true,
  spell: {
    targets: [],
    summary: "Offre tentante : cherche un terrain ; chaque adversaire qui en cherche un aussi t'en fait chercher un de plus",
    resolve: ({ db, state, controller }) => {
      searchLibrary(db, state, controller, isLand, { to: "battlefield", prompt: "Tempt with Discovery : cherche un terrain (sur le champ de bataille)." });
      for (const o of opponents(state, controller))
        askYesNo(state, o, `Tempt with Discovery : chercher un terrain et le mettre sur le champ de bataille ? (${playerName(state, controller)} en cherchera un de plus)`, "temptDiscovery", { owner: controller });
    },
  },
});
defineChoice("temptDiscovery", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const owner = data.owner as number;
  searchLibrary(db, state, player, isLand, { to: "battlefield", prompt: "Tempt with Discovery : cherche un terrain (sur le champ de bataille)." });
  if (!state.players[owner]?.lost) searchLibrary(db, state, owner, isLand, { to: "battlefield", prompt: "Tempt with Discovery : cherche un autre terrain (sur le champ de bataille)." });
});

defineCard("Pir's Whim", {
  complete: true,
  spell: {
    targets: [],
    summary: "Pour chaque joueur, ami ou ennemi : les amis cherchent un terrain (engagé), les ennemis sacrifient un artefact ou un enchantement",
    resolve: ({ db, state, controller }) => pirsNext(db, state, controller, turnOrderFrom(state, controller), 0, []),
  },
});
function pirsNext(db: CardDb, state: GameState, owner: number, order: number[], idx: number, foes: number[]) {
  if (idx < order.length) {
    const who = order[idx];
    ask(state, { kind: "chooseMode", player: owner, prompt: `Pir's Whim : ${playerName(state, who)} est-il ami ou ennemi ?`, modes: ["Ami (cherche un terrain)", "Ennemi (sacrifie un artefact ou un enchantement)"], key: "pirsWhim", data: { owner, order, idx, foes } });
    return;
  }
  for (const who of order) {
    if (state.players[who].lost) continue;
    if (!foes.includes(who)) searchLibrary(db, state, who, isLand, { to: "battlefield", tapped: true, prompt: "Pir's Whim : cherche un terrain (engagé)." });
    else {
      const opts = battlefieldOf(state, who).filter((c) => canBeSacrificed(c) && (isArtifact(cardData(db, c)) || isEnchantment(cardData(db, c)))).map((c) => c.iid);
      if (opts.length) choose(state, who, "Pir's Whim : sacrifie un artefact ou un enchantement.", opts, 1, 1, "pirsSacrifice");
      else log(state, `${playerName(state, who)} n'a ni artefact ni enchantement à sacrifier.`);
    }
  }
}
defineChoice("pirsWhim", (db, state, _player, answer, data) => {
  const order = data.order as number[];
  const idx = data.idx as number;
  const foes = [...(data.foes as number[])];
  if ((answer.mode ?? 0) === 1) foes.push(order[idx]);
  pirsNext(db, state, data.owner as number, order, idx + 1, foes);
});
defineChoice("pirsSacrifice", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    log(state, `${playerName(state, player)} sacrifie ${state.cards[iid].name}.`);
    moveCard(state, iid, "graveyard");
  }
});

defineCard("Thrilling Encore", {
  complete: true,
  spell: {
    targets: [],
    summary: "Toutes les cartes de créature mises dans un cimetière depuis le champ de bataille ce tour-ci arrivent sous ton contrôle",
    resolve: ({ db, state, controller }) => {
      const back = state.players.flatMap((p) => p.graveyard).filter((i) => state.cards[i]?.diedTurn === state.turn && isCreature(cardData(db, state.cards[i])));
      for (const iid of back) putOntoBattlefield(db, state, iid, controller);
      log(state, `Thrilling Encore : ${back.map((i) => state.cards[i].name).join(", ") || "aucune créature"} arrive${back.length > 1 ? "nt" : ""} sous le contrôle de ${playerName(state, controller)}.`);
    },
  },
});

/** Merciless Eviction : le mode est choisi au lancement. */
const EVICTION: { key: string; label: string; test: (c: Card) => boolean }[] = [
  { key: "artifacts", label: "Exiler tous les artefacts", test: isArtifact },
  { key: "creatures", label: "Exiler toutes les créatures", test: isCreature },
  { key: "enchantments", label: "Exiler tous les enchantements", test: isEnchantment },
  { key: "planeswalkers", label: "Exiler tous les planeswalkers", test: isPlaneswalker },
];
function evict(db: CardDb, state: GameState, mode: (typeof EVICTION)[number]) {
  const gone = state.battlefield.filter((i) => state.cards[i] && mode.test(cardData(db, state.cards[i])));
  const names = gone.map((i) => state.cards[i].name);
  for (const iid of gone) moveCard(state, iid, "exile");
  log(state, `Merciless Eviction : ${mode.label.toLowerCase()} (${names.join(", ") || "aucun"}).`);
}
defineCard("Merciless Eviction", {
  complete: true,
  spell: {
    targets: [],
    summary: "Choisis un mode au lancement : exiler tous les artefacts, toutes les créatures, tous les enchantements ou tous les planeswalkers",
    alt: EVICTION.map((m) => ({ key: m.key, label: m.label, cost: "{4}{W}{B}", targets: [], resolve: ({ db, state }) => evict(db, state, m) })),
    // Lancement sans mode (copie, sort lancé gratuitement) : le mode est choisi à la résolution.
    resolve: ({ state, controller }) =>
      ask(state, { kind: "chooseMode", player: controller, prompt: "Merciless Eviction : quel mode ?", modes: EVICTION.map((m) => m.label), key: "mercilessEviction", data: {} }),
  },
});
defineChoice("mercilessEviction", (db, state, _player, answer) => evict(db, state, EVICTION[answer.mode ?? 0]));
