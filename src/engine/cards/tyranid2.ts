// Deck « Tyranid Swarm » (ManaBox de Stéphane, ajout du 2026-12-23), partie 2 : Acolyte Hybrid, Atalan Jackal, Biophagus,
// Deathleaper, Gargoyle Flock, Genestealer Locus et Patriarch, Ghyrson Starn, Lictor, Magus Lucea Kane, Malanthrope, Nexos.
// Règles ajoutées au moteur pour ces cartes :
// - Player.creaturesEntered (ops.ts) : créatures arrivées sous son contrôle ce tour-ci, même reparties (Lictor, Gargoyle Flock) ;
// - Player.growMana (lands.ts, stack.ts) : le mana de Biophagus dépensé pour une créature lui donne un marqueur +1/+1 de plus ;
// - StaticAbility.manaXOnly + mana « xCost » (lands.ts, costs.ts) : mana de Nexos, seulement pour les coûts avec {X} ;
// - GameState.xCopyWatch (events.ts) : copie du prochain sort ou de la prochaine capacité avec {X} (Magus Lucea Kane).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility } from "../cardScripts.ts";
import { cardData, isCreature, isLand } from "../characteristics.ts";
import { searchLibrary, pump } from "../effects.ts";
import { applyEtbRules, copySpell, offerNewTargets } from "../game.ts";
import { addCounters, createToken, dealDamage, drawCards, destroy, log, moveCard, playerName, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, make, self, targetCard, targetOptions } from "./lib/index.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const GARGOYLE = tokenDef("Tyranid Gargoyle", "Token Creature — Tyranid Gargoyle", 1, 1, ["U"], ["Flying"]);
const WARRIOR = tokenDef("Tyranid Warrior", "Token Creature — Tyranid Warrior", 3, 3, ["G"], ["Trample"]);

const isBasicLand = (c: { typeLine: string }) => /^Basic\b.*Land/.test(c.typeLine);
const enteredThisTurn = (state: GameState, player: number) => state.players[player].creaturesEntered?.turn === state.turn && (state.players[player].creaturesEntered?.n ?? 0) > 0;

// ───────────────────────── Acolyte Hybrid ─────────────────────────

defineCard("Acolyte Hybrid", {
  complete: true,
  triggered: [
    {
      label: "Heavy Rock Cutter : en attaquant, détruit jusqu'à un artefact ciblé ; son contrôleur pioche une carte",
      event: "attacks",
      condition: self,
      anyTargets: { spec: { kind: "artifact", label: "Cible : un artefact" }, prompt: "Acolyte Hybrid : quel artefact détruire ? (jusqu'à un)", max: 1 },
      resolve: viaChoice("tyrHybrid", ({ source }) => ({ src: source?.iid })),
    },
  ],
});
defineChoice("tyrHybrid", (db, state, _player, answer) => {
  const iid = answer.iids?.[0];
  const inst = iid ? alive(state, iid) : null;
  if (!inst) return;
  const owner = inst.controller;
  destroy(state, db, inst.iid);
  // « Si un artefact est détruit de cette façon » : indestructible ou régénéré, rien ne se passe.
  if (state.cards[inst.iid]?.zone !== "battlefield") drawCards(state, owner, 1);
});

// ───────────────────────── Atalan Jackal ─────────────────────────

defineCard("Atalan Jackal", {
  complete: true,
  triggered: [
    {
      label: "Skilled Outrider : blessures de combat à un joueur, tu peux chercher un terrain de base (arrive engagé)",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, isBasicLand, { to: "battlefield", tapped: true, prompt: "Atalan Jackal : cherche un terrain de base (facultatif), il arrive engagé." }),
    },
  ],
});

// ───────────────────────── Biophagus (mana : stack.ts, lands.ts) ─────────────────────────

defineCard("Biophagus", { complete: true });

// ───────────────────────── Deathleaper, Terror Weapon ─────────────────────────

defineCard("Deathleaper, Terror Weapon", {
  complete: true,
  statics: [
    {
      label: "Flesh Hooks : tes créatures arrivées ce tour-ci ont la double initiative",
      appliesTo: (db, state, me, o) => o.zone === "battlefield" && o.controller === me.controller && o.enteredTurn === state.turn && isCreature(cardData(db, o)),
      keywords: ["Double strike"],
    },
  ],
});

// ───────────────────────── Gargoyle Flock ─────────────────────────

defineCard("Gargoyle Flock", {
  complete: true,
  triggered: [
    {
      label: "Skyswarm : au début de ton entretien final, si une créature est arrivée sous ton contrôle ce tour-ci, crée un Gargouille Tyranide 1/1 volant",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && enteredThisTurn(state, me.controller),
      resolve: ({ state, controller }) => {
        if (enteredThisTurn(state, controller)) make(state, controller, GARGOYLE);
      },
    },
  ],
});

// ───────────────────────── Genestealer Locus ─────────────────────────

defineCard("Genestealer Locus", {
  complete: true,
  triggered: [
    {
      label: "Neurotraumal Rod : une créature t'attaque, elle a -1/-0 jusqu'à la fin du tour",
      event: "attacks",
      condition: (_db, _s, me, e) => e.defender === me.controller && !e.target,
      resolve: ({ state, event }) => {
        if (event.iid) pump(state, event.iid, -1, 0);
      },
    },
    {
      label: "Neurotraumal Rod : une créature attaque un de tes adversaires, elle a +0/+1 jusqu'à la fin du tour",
      event: "attacks",
      condition: (_db, state, me, e) => e.defender !== undefined && !e.target && isOpponent(state, me.controller, e.defender),
      resolve: ({ state, event }) => {
        if (event.iid) pump(state, event.iid, 0, 1);
      },
    },
  ],
});

// ───────────────────────── Genestealer Patriarch ─────────────────────────

function copyAsTyranid(db: CardDb, state: GameState, controller: number, model: CardInstance) {
  const card: Card = structuredClone(cardData(db, { ...model, animated: undefined }));
  if (!/\bTyranid\b/.test(card.typeLine)) card.typeLine = card.typeLine.includes("—") ? `${card.typeLine} Tyranid` : `${card.typeLine} — Tyranid`;
  const def: Card = { ...card, layout: card.layout === "token" ? "token" : "copy" };
  const ids = createToken(state, controller, def, 1);
  for (const iid of ids) applyEtbRules(db, state, iid, 0);
  log(state, `${playerName(state, controller)} crée un jeton copie de ${model.name} (Tyranide en plus).`);
}

defineCard("Genestealer Patriarch", {
  complete: true,
  triggered: [
    {
      label: "Genestealer's Kiss : en attaquant, un marqueur d'infection sur une créature contrôlée par le joueur attaqué",
      event: "attacks",
      condition: self,
      targets: [
        {
          kind: "creature",
          label: "Cible : une créature du joueur attaqué",
          where: (state, _db, iid, src) => {
            const atk = state.combat?.attacks.find((a) => a.attacker === src);
            return !!atk && state.cards[iid]?.controller === atk.defender;
          },
        },
      ],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "infection", 1);
      },
    },
    {
      label: "Children of the Cult : une créature avec un marqueur d'infection meurt, crée un jeton copie (Tyranide en plus)",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, _me, e) => !!e.snapshot && (e.snapshot.counters.infection ?? 0) > 0 && isCreature(cardData(db, e.snapshot)),
      resolve: ({ db, state, controller, event }) => {
        if (event.snapshot) copyAsTyranid(db, state, controller, event.snapshot);
      },
    },
  ],
});

// ───────────────────────── Ghyrson Starn, Kelermorph ─────────────────────────

defineCard("Ghyrson Starn, Kelermorph", {
  complete: true,
  triggered: [
    {
      label: "Three Autostubs : une autre source que tu contrôles inflige exactement 1 blessure à un permanent ou un joueur, Ghyrson lui inflige 2 blessures",
      event: "damage",
      condition: (_db, _s, me, e) => e.controller === me.controller && e.iid !== me.iid && e.amount === 1,
      resolve: ({ db, state, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        if (event.target) {
          if (alive(state, event.target)) dealDamage(state, db, me, { kind: "card", iid: event.target }, 2);
        } else if (event.player !== undefined) dealDamage(state, db, me, { kind: "player", player: event.player }, 2);
      },
    },
  ],
});

// ───────────────────────── Lictor ─────────────────────────

defineCard("Lictor", {
  complete: true,
  triggered: [
    {
      label: "Pheromone Trail : en arrivant, si une créature est arrivée sous le contrôle d'un adversaire ce tour-ci, crée un Guerrier Tyranide 3/3 avec le piétinement",
      event: "etb",
      condition: (_db, state, me, e) => e.iid === me.iid && state.players.some((_p, i) => isOpponent(state, me.controller, i) && enteredThisTurn(state, i)),
      resolve: ({ state, controller }) => {
        if (state.players.some((_p, i) => isOpponent(state, controller, i) && enteredThisTurn(state, i))) make(state, controller, WARRIOR);
      },
    },
  ],
});

// ───────────────────────── Magus Lucea Kane ─────────────────────────

defineCard("Magus Lucea Kane", {
  complete: true,
  triggered: [
    {
      label: "Spiritual Leader : au début du combat, un marqueur +1/+1 sur une créature ciblée",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});
defineKeywordAbility("magusCopy", {
  label: "Psychic Stimulus : copie du sort ou de la capacité avec {X}",
  event: "cast",
  condition: () => false,
  resolve: ({ db, state, controller, event }) => {
    const item = event.kind === "cast" ? state.stack.find((s) => s.iid === event.iid && !s.ability) : state.stack.find((s) => s.id === event.item);
    if (!item) return;
    const copy = copySpell(state, item, controller);
    offerNewTargets(db, state, controller, [copy.id]);
  },
});

// ───────────────────────── Malanthrope ─────────────────────────

defineCard("Malanthrope", {
  complete: true,
  triggered: [
    {
      label: "Scavenge the Dead : en arrivant, exile le cimetière d'un joueur ciblé, un marqueur +1/+1 par carte de créature exilée",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ db, state, targets, source }) => {
        const t = targets[0];
        if (!t || t.kind !== "player") return;
        const gy = [...state.players[t.player].graveyard];
        let n = 0;
        for (const iid of gy) {
          const inst = state.cards[iid];
          if (inst && isCreature(cardData(db, inst))) n++;
          moveCard(state, iid, "exile");
        }
        log(state, `Malanthrope exile le cimetière de ${playerName(state, t.player)} (${gy.length} carte(s), ${n} créature(s)).`);
        if (n > 0 && alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", n);
      },
    },
  ],
});

// ───────────────────────── Nexos ─────────────────────────

defineCard("Nexos", {
  complete: true,
  statics: [
    {
      label: "Strategic Coordinator : tes terrains de base ont « {T} : Ajoute {C}{C}. À dépenser seulement pour des coûts qui contiennent {X} »",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isLand(cardData(db, o)) && cardData(db, o).typeLine.includes("Basic"),
      manaXOnly: 2,
    },
  ],
});
