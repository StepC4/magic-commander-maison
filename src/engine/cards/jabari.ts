// Cartes du deck « Sidar Jabari of Zhalfir » (Chevaliers, bracket 3, Archidekt).
// Règles ajoutées au moteur : éminence de Sidar (events.ts), Haakon depuis le cimetière (game/costs.ts),
// protection contre les Assassins et capacités retirées par Shay Cormac (characteristics.ts, ward.ts),
// bouclier de Suppressor Skyguard (types.ts, ops.ts), Knight of Dusk's Shadow (ops.ts), Primal Odin (types.ts, ops.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand, power } from "../characteristics.ts";
import { grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules } from "../game.ts";
import { addCounters, destroy, drawCards, gainLife, lifeLostThisTurn, log, loseLife, moveCard, opponents, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { possibleTargets, type TargetSpec } from "../targets.ts";
import { alive, choose, make, self, spell, targetCard } from "./lib/base.ts";
import { reanimate } from "./lib/zones.ts";

const KNIGHT = tokenDef("Knight", "Token Creature — Knight", 2, 2, ["W"]);
const KNIGHT_V = tokenDef("Knight", "Token Creature — Knight", 2, 2, ["W"], ["Vigilance"], "Vigilance");
const BLOOD = tokenDef("Blood", "Token Artifact — Blood", null, null, [], [], "{1}, {T}, Discard a card, Sacrifice this token: Draw a card.");

const isKnight = (db: CardDb, state: GameState, i: CardInstance | undefined) => !!i && hasCreatureType(db, state, i, "Knight");
const isBody = (db: CardDb, i: CardInstance | undefined) => !!i && isCreature(cardData(db, i));
const myCreatures = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((o) => isBody(db, o));
const myKnights = (db: CardDb, state: GameState, p: number) => myCreatures(db, state, p).filter((o) => isKnight(db, state, o));
const knightOf = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.zone === "battlefield" && o.controller === me.controller && isBody(db, o) && isKnight(db, state, o);
const otherKnight = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.iid !== me.iid && knightOf(db, state, me, o);
const yourEndStep = (_db: CardDb, _s: GameState, me: CardInstance, e: { player?: number }) => e.player === me.controller;
const etbSelf = (label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility => ({ label, event: "etb", condition: self, targets, resolve });

/** « Jusqu'à une cible » : les permanents légalement ciblables (défense talismanique, protection…). */
function legal(db: CardDb, state: GameState, kind: TargetSpec["kind"], player: number, source: string): string[] {
  return possibleTargets(state, db, { kind, label: "" }, player, source).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
}
/** Le permanent choisi devient la cible (Shay Cormac y réagit). */
function targeted(state: GameState, iid: string, controller: number) {
  state.events.push({ kind: "targeted", iid, controller, item: "" });
}

// ───────────────────────── Commandant ─────────────────────────

/** Piocher une carte, puis en défausser une. */
function loot(state: GameState, player: number) {
  drawCards(state, player, 1);
  const hand = [...state.players[player].hand];
  if (hand.length) choose(state, player, "Sidar Jabari : défausse une carte", hand, 1, 1, "jabDiscard");
}
defineChoice("jabDiscard", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
  moveCard(state, iid, "graveyard");
});

// Éminence depuis la zone de commandement (déclenchée par events.ts).
defineKeywordAbility("jabEminence", {
  label: "Éminence : pioche une carte, puis défausse une carte",
  event: "attackersDeclared",
  condition: () => false,
  resolve: ({ state, controller }) => loot(state, controller),
});

defineCard("Sidar Jabari of Zhalfir", {
  complete: true,
  triggered: [
    {
      label: "Éminence : tu attaques avec des Chevaliers, pioche puis défausse",
      event: "attackersDeclared",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iids?.some((i) => isKnight(db, state, state.cards[i])),
      resolve: ({ state, controller }) => loot(state, controller),
    },
    {
      label: "Blessures de combat à un joueur : renvoie une carte de créature Chevalier de ton cimetière",
      event: "combatDamagePlayer",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature Chevalier de ton cimetière", where: (state, db, iid) => isBody(db, state.cards[iid]) && isKnight(db, state, state.cards[iid]) }],
      resolve: ({ db, state, controller, targets }) => void reanimate(db, state, targetCard(targets[0]), controller),
    },
  ],
});

// ───────────────────────── Seigneurs et bonus continus ─────────────────────────

defineCard("Marshal of Zhalfir", {
  complete: true,
  statics: [{ label: "Les autres Chevaliers que tu contrôles ont +1/+1", power: 1, toughness: 1, appliesTo: otherKnight }],
  activated: [
    {
      label: "{W}{U}, {T} : engager une autre créature",
      cost: { mana: "{W}{U}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_state, _db, iid, source) => iid !== source }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.tapped = true;
      },
    },
  ],
});

defineCard("Haytham Kenway", {
  complete: true,
  statics: [{ label: "Les autres Chevaliers ont +2/+2 et la protection contre les Assassins", power: 2, toughness: 2, keywords: ["Protection from Assassins"], appliesTo: otherKnight }],
  triggered: [etbSelf("Pour chaque adversaire, exile jusqu'à une de ses créatures tant que Haytham reste en jeu", ({ db, state, controller, source }) => haytham(db, state, controller, source?.iid ?? "", opponents(state, controller)))],
});

function haytham(db: CardDb, state: GameState, player: number, me: string, foes: number[]): void {
  if (state.cards[me]?.zone !== "battlefield") return;
  const [foe, ...rest] = foes;
  if (foe === undefined) return;
  const options = legal(db, state, "creature", player, me).filter((i) => state.cards[i].controller === foe);
  if (!options.length) return haytham(db, state, player, me, rest);
  choose(state, player, `Haytham Kenway : exiler jusqu'à une créature de ${playerName(state, foe)}`, options, 0, 1, "jabHaytham", { me, foes: rest });
}
function exileWhile(state: GameState, iid: string | undefined, me: string) {
  if (!iid || state.cards[me]?.zone !== "battlefield" || state.cards[iid]?.zone !== "battlefield") return;
  moveCard(state, iid, "exile");
  const ex = state.cards[iid] as CardInstance | undefined;
  if (ex && (ex.zone as string) === "exile") ex.exiledBy = me;
}
defineChoice("jabHaytham", (db, state, player, answer, data) => {
  if (answer.iids?.[0]) targeted(state, answer.iids[0], player);
  exileWhile(state, answer.iids?.[0], data.me as string);
  haytham(db, state, player, data.me as string, data.foes as number[]);
});

defineCard("Werefox Bodyguard", {
  complete: true,
  triggered: [
    etbSelf("Exile jusqu'à une autre créature non-Renard tant que ce permanent reste en jeu", ({ db, state, controller, source }) => {
      if (!source || state.cards[source.iid]?.zone !== "battlefield") return;
      // Créatures adverses seulement proposées en premier ; n'importe quelle créature non-Renard est légale.
      const options = legal(db, state, "creature", controller, source.iid).map((i) => state.cards[i]).filter((c) => c.iid !== source.iid && !hasCreatureType(db, state, c, "Fox"));
      options.sort((a, b) => Number(a.controller === controller) - Number(b.controller === controller) || power(db, state, b) - power(db, state, a));
      if (options.length) choose(state, controller, "Werefox Bodyguard : exiler jusqu'à une autre créature non-Renard", options.map((c) => c.iid), 0, 1, "jabWerefox", { me: source.iid });
    }),
  ],
  activated: [{ label: "{1}{W}, sacrifier : gagner 2 points de vie", cost: { mana: "{1}{W}", sacrificeSelf: true }, resolve: ({ state, controller }) => gainLife(state, controller, 2) }],
});
defineChoice("jabWerefox", (_db, state, player, answer, data) => {
  if (answer.iids?.[0]) targeted(state, answer.iids[0], player);
  exileWhile(state, answer.iids?.[0], data.me as string);
});

defineCard("Herald of Hoofbeats", {
  complete: true,
  statics: [{ label: "Les autres Chevaliers que tu contrôles ont l'équitation", keywords: ["Horsemanship"], appliesTo: otherKnight }],
});

defineCard("Etchings of the Chosen", {
  complete: true,
  etb: { chooseType: true },
  statics: [{ label: "Les créatures du type choisi ont +1/+1", power: 1, toughness: 1, appliesTo: (db, state, me, o) => !!me.chosenType && o.zone === "battlefield" && o.controller === me.controller && isBody(db, o) && hasCreatureType(db, state, o, me.chosenType) }],
  activated: [
    {
      label: "{1}, sacrifier une créature du type choisi : indestructible",
      cost: { mana: "{1}", sacrifice: { n: 1, label: "une créature du type choisi", filter: (db, state, o, source) => !!source?.chosenType && isBody(db, o) && hasCreatureType(db, state, o, source.chosenType) } },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Indestructible");
      },
    },
  ],
});

defineCard("Wintermoor Commander", {
  complete: true,
  statics: [{ label: "Endurance égale au nombre de Chevaliers que tu contrôles", appliesTo: (_db, _s, me, o) => o.iid === me.iid, toughness: (db, state, me) => battlefieldOf(state, me.controller).filter((o) => isKnight(db, state, o)).length }],
  triggered: [
    {
      label: "Attaque : un autre Chevalier ciblé acquiert l'indestructible",
      event: "attacks",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : un autre Chevalier que tu contrôles", where: (state, db, iid, source) => iid !== source && isKnight(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Indestructible");
      },
    },
  ],
});

defineCard("Silverwing Squadron", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre de créatures que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => myCreatures(db, state, me.controller).length,
      toughness: (db, state, me) => myCreatures(db, state, me.controller).length,
    },
  ],
  triggered: [
    {
      label: "Attaque : autant de Chevaliers 2/2 avec la vigilance que tu as d'adversaires",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => void make(state, controller, KNIGHT_V, opponents(state, controller).length),
    },
  ],
});

const partnerOf = (state: GameState, me: CardInstance) => {
  const p = alive(state, me.pairedWith);
  return p && p.pairedWith === me.iid && p.controller === me.controller ? p : null;
};
defineCard("Silverblade Paladin", {
  complete: true,
  statics: [
    {
      label: "Apparié : les deux créatures ont la double initiative",
      keywords: ["Double strike"],
      appliesTo: (_db, state, me, o) => {
        const p = partnerOf(state, me);
        return !!p && (o.iid === me.iid || o.iid === p.iid);
      },
    },
  ],
  triggered: [
    {
      label: "Appariement",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !partnerOf(state, me) && (e.iid === me.iid || (!!o && o.controller === me.controller && isBody(db, o) && !partnerOf(state, o)));
      },
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me || partnerOf(state, me)) return;
        const opts = myCreatures(db, state, controller)
          .filter((c) => c.iid !== me.iid && !partnerOf(state, c) && (event.iid === me.iid || c.iid === event.iid))
          .map((c) => c.iid);
        // Choix « soulbond » : défini par anthony.ts (Deadeye Navigator).
        if (opts.length) choose(state, controller, "Appariement : apparier Silverblade Paladin avec quelle créature ? (aucune = ne pas apparier)", opts, 0, 1, "soulbond", { iid: me.iid });
      },
    },
  ],
});

defineCard("Knight of Dusk's Shadow", {
  complete: true,
  activated: [{ label: "{1}{B} : +1/+1", cost: { mana: "{1}{B}" }, resolve: ({ state, source }) => void (alive(state, source?.iid) && pump(state, source!.iid, 1, 1)) }],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Ayara's Oathsworn", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : marqueur +1/+1 ; à quatre, cherche une carte",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me || (me.counters["+1/+1"] ?? 0) >= 4) return;
        addCounters(state, me.iid, "+1/+1", 1);
        if (me.counters["+1/+1"] === 4) searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Ayara's Oathsworn : cherche une carte" });
      },
    },
  ],
});

defineCard("Bartolomé del Presidio", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une autre créature ou un artefact : marqueur +1/+1",
      cost: { sacrifice: { n: 1, label: "une autre créature ou un artefact", filter: (db, _s, o, source) => o.iid !== source?.iid && (isBody(db, o) || isArtifact(cardData(db, o))) } },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Corpse Knight", {
  complete: true,
  triggered: [
    {
      label: "Une autre de tes créatures arrive : chaque adversaire perd 1 point de vie",
      event: "etb",
      condition: (db, state, me, e) => e.iid !== me.iid && !!e.iid && state.cards[e.iid]?.controller === me.controller && isBody(db, state.cards[e.iid]),
      resolve: ({ state, controller }) => opponents(state, controller).forEach((p) => loseLife(state, p, 1)),
    },
  ],
});

defineCard("Exsanguinator Cavalry", {
  complete: true,
  triggered: [
    {
      label: "Un Chevalier blesse un joueur : marqueur +1/+1 sur lui et un jeton Sang",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isKnight(db, state, state.cards[e.iid]),
      resolve: ({ state, controller, event }) => {
        const k = alive(state, event.iid);
        if (k) addCounters(state, k.iid, "+1/+1", 1);
        make(state, controller, BLOOD);
      },
    },
  ],
});

defineCard("Haakon, Stromgald Scourge", {
  complete: true,
  triggered: [{ label: "Haakon meurt : tu perds 2 points de vie", event: "dies", fromGraveyard: true, condition: self, resolve: ({ state, controller }) => loseLife(state, controller, 2) }],
});

defineCard("Knight of the Ebon Legion", {
  complete: true,
  activated: [
    {
      label: "{2}{B} : +3/+3 et le contact mortel",
      cost: { mana: "{2}{B}" },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        pump(state, me.iid, 3, 3);
        grantUntilEndOfTurn(state, me.iid, "Deathtouch");
      },
    },
  ],
  triggered: [
    {
      label: "Ton étape de fin : marqueur +1/+1 si un joueur a perdu 4 points de vie ou plus",
      event: "endStep",
      condition: (db, state, me, e) => yourEndStep(db, state, me, e) && state.players.some((p) => lifeLostThisTurn(state, p.id) >= 4),
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me && state.players.some((p) => lifeLostThisTurn(state, p.id) >= 4)) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Knight of the White Orchid", {
  complete: true,
  triggered: [
    {
      label: "Si un adversaire a plus de terrains, cherche une Plaine et mets-la en jeu",
      event: "etb",
      condition: (db, state, me, e) => e.iid === me.iid && fewerLands(db, state, me.controller),
      resolve: ({ db, state, controller }) => {
        if (fewerLands(db, state, controller)) searchLibrary(db, state, controller, (c) => isLand(c) && /\bPlains\b/.test(c.typeLine), { to: "battlefield", prompt: "Knight of the White Orchid : cherche une Plaine" });
      },
    },
  ],
});
function fewerLands(db: CardDb, state: GameState, player: number) {
  const lands = (p: number) => battlefieldOf(state, p).filter((o) => isLand(cardData(db, o))).length;
  return opponents(state, player).some((p) => lands(p) > lands(player));
}

defineCard("Moonshaker Cavalry", {
  complete: true,
  triggered: [
    etbSelf("Tes créatures ont le vol et +X/+X (X = leur nombre)", ({ db, state, controller }) => {
      const team = myCreatures(db, state, controller);
      for (const c of team) {
        pump(state, c.iid, team.length, team.length);
        grantUntilEndOfTurn(state, c.iid, "Flying");
      }
    }),
  ],
});

defineCard("Shay Cormac", {
  complete: true,
  activated: [
    {
      label: "{1} : les permanents adverses perdent défense talismanique, indestructible, protection, linceul et ward",
      cost: { mana: "{1}" },
      restriction: (_db, state, me) => {
        const foes = opponents(state, me.controller);
        return state.battlefield.some((i) => foes.includes(state.cards[i].controller) && !state.cards[i].grants.includes("Stripped")) ? null : "Les permanents adverses ont déjà perdu ces capacités.";
      },
      resolve: ({ state, controller }) => {
        const foes = opponents(state, controller);
        for (const i of state.battlefield) if (foes.includes(state.cards[i].controller)) grantUntilEndOfTurn(state, i, "Stripped");
      },
    },
  ],
  triggered: [
    {
      label: "Une créature adverse devient la cible : marqueur prime",
      event: "targeted",
      condition: (db, state, me, e) => {
        const t = e.iid ? state.cards[e.iid] : undefined;
        return e.controller === me.controller && !!t && t.zone === "battlefield" && isBody(db, t) && opponents(state, me.controller).includes(t.controller);
      },
      resolve: ({ state, event }) => {
        const t = alive(state, event.iid);
        if (t) addCounters(state, t.iid, "bounty", 1);
      },
    },
    {
      label: "Une créature avec un marqueur prime meurt : deux marqueurs +1/+1 sur Shay Cormac",
      event: "dies",
      condition: (db, _state, _me, e) => !!e.snapshot && (e.snapshot.counters.bounty ?? 0) > 0 && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 2);
      },
    },
  ],
});

// ───────────────────────── Syr Vondam ─────────────────────────

/** « Une autre créature que tu contrôles meurt ou est mise en exil. » */
function vondamFeeds(label: string, event: "dies" | "leaves"): TriggeredAbility {
  return {
    label,
    event,
    condition: (db, _state, me, e) => !!e.snapshot && e.iid !== me.iid && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)) && (event === "dies" || e.from === "exile"),
    resolve: ({ state, controller, source }) => {
      const me = alive(state, source?.iid);
      if (me) addCounters(state, me.iid, "+1/+1", 1);
      gainLife(state, controller, 1);
    },
  };
}
/** « Quand Syr Vondam meurt ou est mis en exil alors que sa force est supérieure ou égale à 4. » */
function vondamFalls(event: "dies" | "leaves"): TriggeredAbility {
  return {
    label: "Syr Vondam meurt ou est exilé avec une force d'au moins 4 : détruis jusqu'à un permanent non-terrain",
    event,
    fromGraveyard: true,
    condition: (db, state, me, e) => e.iid === me.iid && !!e.snapshot && (event === "dies" || e.from === "exile") && power(db, state, e.snapshot) >= 4,
    resolve: ({ db, state, controller, source }) => {
      // Les permanents adverses d'abord ; « jusqu'à un » : on peut n'en choisir aucun.
      const options = legal(db, state, "nonlandPermanent", controller, source?.iid ?? "").sort((x, y) => Number(state.cards[x].controller === controller) - Number(state.cards[y].controller === controller));
      if (options.length) choose(state, controller, "Syr Vondam : détruire jusqu'à un permanent non-terrain", options, 0, 1, "jabVondam");
    },
  };
}
defineChoice("jabVondam", (db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  targeted(state, t.iid, player);
  destroy(state, db, t.iid);
});
defineCard("Syr Vondam, Sunstar Exemplar", {
  complete: true,
  triggered: [
    vondamFeeds("Une autre de tes créatures meurt : marqueur +1/+1 et 1 point de vie", "dies"),
    vondamFeeds("Une autre de tes créatures est exilée : marqueur +1/+1 et 1 point de vie", "leaves"),
    vondamFalls("dies"),
    vondamFalls("leaves"),
  ],
});

const vondamRally: TriggeredAbility["resolve"] = ({ db, state, controller, source }) => {
  for (const c of myCreatures(db, state, controller))
    if (c.iid !== source?.iid) {
      pump(state, c.iid, 1, 0);
      grantUntilEndOfTurn(state, c.iid, "Deathtouch");
    }
};
defineCard("Syr Vondam, the Lucent", {
  complete: true,
  triggered: [etbSelf("Arrive : tes autres créatures ont +1/+0 et le contact mortel", vondamRally), { label: "Attaque : tes autres créatures ont +1/+0 et le contact mortel", event: "attacks", condition: self, resolve: vondamRally }],
});

defineCard("Suppressor Skyguard", {
  complete: true,
  triggered: [
    {
      label: "Un joueur t'attaque en épargnant un autre adversaire : préviens les blessures de combat qui te visent",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => {
        const attacks = state.combat?.attacks ?? [];
        return e.player !== undefined && e.player !== me.controller && attacks.some((a) => a.defender === me.controller && !a.planeswalker && e.iids?.includes(a.attacker))
          && opponents(state, e.player).some((o) => o !== me.controller && !attacks.some((a) => a.defender === o && !a.planeswalker));
      },
      resolve: ({ state, controller }) => {
        if (state.combat) state.combat.shielded = [...(state.combat.shielded ?? []), controller];
      },
    },
  ],
});

defineCard("The Council of Four", {
  complete: true,
  triggered: [
    {
      label: "Un joueur pioche sa deuxième carte pendant son tour : pioche une carte",
      event: "draw",
      condition: (_db, state, _me, e) => e.player === state.activePlayer && e.amount === 2,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
    {
      label: "Un joueur lance son deuxième sort pendant son tour : Chevalier 2/2",
      event: "cast",
      condition: (_db, state, _me, e) => e.player === state.activePlayer && state.players[e.player].spellsCast === 2,
      resolve: ({ state, controller }) => void make(state, controller, KNIGHT),
    },
  ],
});

defineCard("Vodalian Wave-Knight", {
  complete: true,
  triggered: [
    {
      label: "Tu pioches : marqueur +1/+1 sur chaque autre Ondin ou Chevalier",
      event: "draw",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        for (const c of myCreatures(db, state, controller)) if (c.iid !== source?.iid && (isKnight(db, state, c) || hasCreatureType(db, state, c, "Merfolk"))) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

// ───────────────────────── Terrain et enchantements ─────────────────────────

defineCard("Secret Tunnel", {
  complete: true,
  activated: [
    {
      label: "{4}, {T} : deux créatures partageant un type ne peuvent pas être bloquées",
      cost: { mana: "{4}", tap: true },
      targets: [
        { kind: "creatureYouControl", label: "Cible : première créature" },
        { kind: "creatureYouControl", label: "Cible : seconde créature (même type)" },
      ],
      checkTargets: (db, state, _me, targets) => {
        const [a, b] = targets.map((t) => state.cards[targetCard(t) ?? ""]);
        if (!a || !b || a.iid === b.iid) return "Il faut deux créatures différentes.";
        return shareType(db, state, a, b) ? null : "Les deux créatures doivent partager un type de créature.";
      },
      resolve: ({ state, targets }) => {
        for (const t of targets) {
          const c = alive(state, targetCard(t));
          if (c) grantUntilEndOfTurn(state, c.iid, "Unblockable");
        }
      },
    },
  ],
});
function shareType(db: CardDb, state: GameState, a: CardInstance, b: CardInstance) {
  const types = (c: CardInstance) => [...(cardData(db, c).typeLine.split("—")[1]?.trim().split(/\s+/) ?? []), ...(c.extraTypes ?? []), ...(c.chosenType ? [c.chosenType] : [])];
  return [...types(a), ...types(b)].some((t) => hasCreatureType(db, state, a, t) && hasCreatureType(db, state, b, t));
}

defineCard("Knights' Charge", {
  complete: true,
  triggered: [
    {
      label: "Un Chevalier attaque : chaque adversaire perd 1 point de vie, tu en gagnes 1",
      event: "attacks",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isKnight(db, state, state.cards[e.iid]),
      resolve: ({ state, controller }) => {
        opponents(state, controller).forEach((p) => loseLife(state, p, 1));
        gainLife(state, controller, 1);
      },
    },
  ],
  activated: [
    {
      label: "{6}{W}{B}, sacrifier : renvoie toutes les cartes de créature Chevalier de ton cimetière",
      cost: { mana: "{6}{W}{B}", sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const iid of [...state.players[controller].graveyard]) {
          const c = state.cards[iid];
          if (c && isBody(db, c) && isKnight(db, state, c)) reanimate(db, state, iid, controller);
        }
      },
    },
  ],
});

// ───────────────────────── Aventures ─────────────────────────

const lifelinkFavor = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((o) => isKnight(db, state, o)).length;
spell(
  "Smitten Swordmaster // Curry Favor",
  {
    targets: [],
    summary: "Créature avec le lien de vie ; aventure : vidange égale au nombre de Chevaliers.",
    alt: [
      {
        key: "adventure",
        adventure: true,
        label: "Curry Favor {B}",
        cost: "{B}",
        targets: [],
        resolve: ({ db, state, controller }) => {
          const x = lifelinkFavor(db, state, controller);
          gainLife(state, controller, x);
          opponents(state, controller).forEach((p) => loseLife(state, p, x));
        },
      },
    ],
    resolve: () => {},
  },
  { complete: true },
);

spell(
  "Virtue of Loyalty // Ardenvale Fealty",
  {
    targets: [],
    summary: "Enchantement ; aventure : un Chevalier 2/2 avec la vigilance.",
    alt: [{ key: "adventure", adventure: true, label: "Ardenvale Fealty {1}{W}", cost: "{1}{W}", instant: true, targets: [], resolve: ({ state, controller }) => void make(state, controller, KNIGHT_V) }],
    resolve: () => {},
  },
  {
    complete: true,
    triggered: [
      {
        label: "Ton étape de fin : marqueur +1/+1 sur chacune de tes créatures, puis dégage-les",
        event: "endStep",
        condition: yourEndStep,
        resolve: ({ db, state, controller }) => {
          for (const c of myCreatures(db, state, controller)) {
            addCounters(state, c.iid, "+1/+1", 1);
            c.tapped = false;
          }
        },
      },
    ],
  },
);

// ───────────────────────── Sagas ─────────────────────────

const chapter = (n: number, label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility => ({
  label,
  event: "lore",
  condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === n,
  targets,
  resolve,
});

defineCard("Summon: Knights of Round", {
  complete: true,
  etb: { saga: 5 },
  triggered: [
    ...[1, 2, 3, 4].map((n) => chapter(n, `Chapitre ${["I", "II", "III", "IV"][n - 1]} : trois jetons Chevalier 2/2`, ({ state, controller }) => void make(state, controller, KNIGHT, 3))),
    chapter(5, "Chapitre V : tes autres créatures ont +2/+2 et reçoivent un marqueur indestructible", ({ db, state, controller, source }) => {
      for (const c of myCreatures(db, state, controller))
        if (c.iid !== source?.iid) {
          pump(state, c.iid, 2, 2);
          addCounters(state, c.iid, "indestructible", 1);
        }
    }),
  ],
});

defineCard("Summon: Primal Odin", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    chapter(
      1,
      "Chapitre I — Gungnir : détruis une créature qu'un adversaire contrôle",
      ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
      },
      [{ kind: "creatureOpponent", label: "Cible : une créature adverse" }],
    ),
    chapter(2, "Chapitre II — Zantetsuken : ses blessures de combat font perdre la partie", ({ state, source }) => {
      const me = alive(state, source?.iid);
      if (me) me.zantetsuken = true;
    }),
    chapter(3, "Chapitre III — Hall of Sorrow : pioche deux cartes, chaque joueur perd 2 points de vie", ({ state, controller }) => {
      drawCards(state, controller, 2);
      for (const p of state.players) if (!p.lost) loseLife(state, p.id, 2);
    }),
    {
      label: "Zantetsuken : ce joueur perd la partie",
      event: "combatDamagePlayer",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.zantetsuken,
      resolve: ({ state, event }) => {
        if (event.player !== undefined) state.players[event.player].lostReason = "Summon: Primal Odin (Zantetsuken)";
      },
    },
  ],
});

// Dion : face avant (créature) et face arrière (saga).
const dionFront = "Dion, Bahamut's Dominant // Bahamut, Warden of Light";
defineCard(dionFront, {
  complete: true,
  statics: [{ label: "Pendant ton tour, Dion et tes autres Chevaliers ont le vol", keywords: ["Flying"], appliesTo: (db, state, me, o) => state.activePlayer === me.controller && (o.iid === me.iid || knightOf(db, state, me, o)) }],
  triggered: [etbSelf("Arrive : un jeton Chevalier 2/2", ({ state, controller }) => void make(state, controller, KNIGHT))],
  activated: [
    {
      label: "{4}{W}{W}, {T} : exiler Dion puis le renvoyer transformé (Bahamut)",
      cost: { mana: "{4}{W}{W}", tap: true },
      sorcery: true,
      resolve: ({ db, state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "exile");
        const back = state.cards[me.iid];
        if (back?.zone !== "exile") return;
        back.transformed = true;
        moveCard(state, me.iid, "battlefield");
        back.transformed = true;
        applyEtbRules(db, state, me.iid, 0);
      },
    },
  ],
});

const wingsOfLight: TriggeredAbility["resolve"] = ({ db, state, controller, source }) => {
  for (const c of myCreatures(db, state, controller))
    if (c.iid !== source?.iid) {
      addCounters(state, c.iid, "+1/+1", 1);
      grantUntilEndOfTurn(state, c.iid, "Flying");
    }
};
defineCard("Bahamut, Warden of Light", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    chapter(1, "Chapitre I — Ailes de lumière : marqueur +1/+1 et vol pour tes autres créatures", wingsOfLight),
    chapter(2, "Chapitre II — Ailes de lumière : marqueur +1/+1 et vol pour tes autres créatures", wingsOfLight),
    chapter(
      3,
      "Chapitre III — Gigaflare : détruis un permanent, puis Bahamut revient face avant",
      ({ db, state, targets, source }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
        const me = alive(state, source?.iid);
        if (!me) return;
        moveCard(state, me.iid, "exile");
        const front = state.cards[me.iid];
        if (front?.zone !== "exile") return;
        delete front.transformed;
        moveCard(state, me.iid, "battlefield");
      },
      [{ kind: "permanent", label: "Cible : un permanent à détruire" }],
    ),
  ],
});

