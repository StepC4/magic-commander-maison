// Deck « Tyranid Swarm » (partie 3) : Old One Eye, Screamer-Killer, The Red Terror, Toxicrene, Trygon Prime,
// Tyranid Harridan, Winged Hive Tyrant, Bone Sabres, Goliath Truck, Icon of Ancestry, Harrow, Starstorm.
// Règles ajoutées au moteur pour ces cartes : Toxicrene (characteristics.ts : isToxicLand, lands.ts : manaOptions),
// capacité depuis le cimetière au début de la première phase principale (events.ts : Old One Eye).
// Déjà reconnus automatiquement : Équiper (Bone Sabres), cyclage (Starstorm), « les autres créatures ont le piétinement » (Old One Eye).
import { defineCard, defineChoice } from "../cardScripts.ts";
import { cardData, hasCreatureType, isCreature, isLand } from "../characteristics.ts";
import { grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { askYesNo } from "../game.ts";
import { addCounters, dealDamage, log, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, make, self, spell, targetCard, targetOptions } from "./lib/base.ts";
import { crew } from "./lib/keywords.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const TYRANID = tokenDef("Tyranid", "Token Creature — Tyranid", 5, 5, ["G"]);
const GARGOYLE = tokenDef("Tyranid Gargoyle", "Token Creature — Tyranid Gargoyle", 1, 1, ["U"], ["Flying"]);

const mine = (me: CardInstance, o: CardInstance | undefined) => !!o && o.controller === me.controller && o.zone === "battlefield";
const isAttacking = (state: GameState, iid: string) => !!state.combat?.attacks.some((a) => a.attacker === iid);
const hasAnyCounter = (c: CardInstance) => Object.values(c.counters).some((n) => n > 0);

// ───────────────────────── Old One Eye ─────────────────────────

defineCard("Old One Eye", {
  complete: true,
  triggered: [
    {
      label: "Arrive : crée un jeton Tyranide 5/5 vert",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => void make(state, controller, TYRANID),
    },
    {
      label: "Fast Healing — début de ta première phase principale : tu peux défausser deux cartes pour la remettre en main",
      event: "mainPhase",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => me.zone === "graveyard" && e.player === me.owner,
      resolve: ({ state, source, controller }) => {
        if (source?.zone !== "graveyard" || state.players[controller].hand.length < 2) return;
        askYesNo(state, controller, "Old One Eye : défausser deux cartes pour la remettre dans ta main ?", "tyr3OneEyeYes", { iid: source.iid });
      },
    },
  ],
});
defineChoice("tyr3OneEyeYes", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  const hand = state.players[player].hand;
  if (state.cards[data.iid as string]?.zone !== "graveyard" || hand.length < 2) return;
  choose(state, player, "Old One Eye : défausse deux cartes.", [...hand], 2, 2, "tyr3OneEyeDiscard", data);
});
defineChoice("tyr3OneEyeDiscard", (_db, state, player, answer, data) => {
  const picked = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  const card = state.cards[data.iid as string];
  if (picked.length !== 2 || card?.zone !== "graveyard") return;
  for (const iid of picked) {
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
  }
  moveCard(state, card.iid, "hand");
  log(state, `${playerName(state, player)} remet ${card.name} dans sa main.`);
});

// ───────────────────────── Screamer-Killer ─────────────────────────

defineCard("Screamer-Killer", {
  complete: true,
  triggered: [
    {
      label: "Bio-Plasmic Scream — tu lances un sort de créature de valeur de mana 5 ou plus : 5 blessures à n'importe quelle cible",
      event: "cast",
      condition: (db, state, me, e) => {
        const spellCard = e.iid ? state.cards[e.iid] : undefined;
        if (e.player !== me.controller || !spellCard) return false;
        const c = cardData(db, spellCard);
        return isCreature(c) && c.cmc >= 5;
      },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible (5 blessures)" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 5);
      },
    },
  ],
});

// ───────────────────────── The Red Terror ─────────────────────────

defineCard("The Red Terror", {
  complete: true,
  triggered: [
    {
      label: "Advanced Species — une source rouge que tu contrôles blesse des permanents ou des joueurs : un marqueur +1/+1",
      event: "damage",
      // Un seul déclenchement pour toutes les blessures infligées en même temps.
      condition: (db, state, me, e) => {
        const src = e.iid ? state.cards[e.iid] : undefined;
        return e.controller === me.controller && !!src && cardData(db, src).colors.includes("R") && !state.triggers.some((t) => t.source === me.iid);
      },
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
});

// ───────────────────────── Toxicrene ─────────────────────────

defineCard("Toxicrene", { complete: true }); // Tous les terrains ont « {T} : mana de n'importe quelle couleur » et perdent le reste : moteur (isToxicLand).

// ───────────────────────── Trygon Prime ─────────────────────────

defineCard("Trygon Prime", {
  complete: true,
  triggered: [
    {
      label: "Subterranean Assault — attaque : un marqueur +1/+1 sur elle et sur jusqu'à une autre créature attaquante ciblée, qui ne peut pas être bloquée",
      event: "attacks",
      condition: self,
      anyTargets: { spec: { kind: "creature", label: "Cible : une autre créature attaquante", where: (s, _d, iid, src) => iid !== src && isAttacking(s, iid) }, prompt: "Trygon Prime : sur quelle autre créature attaquante mettre un marqueur +1/+1 (elle ne peut pas être bloquée) ? (jusqu'à une)", max: 1 },
      resolve: (ctx) => {
        if (!ctx.source || ctx.source.zone !== "battlefield") return;
        addCounters(ctx.state, ctx.source.iid, "+1/+1", 1);
        viaChoice("tyr3Trygon")(ctx);
      },
    },
  ],
});
defineChoice("tyr3Trygon", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  addCounters(state, t.iid, "+1/+1", 1);
  grantUntilEndOfTurn(state, t.iid, "Unblockable");
  log(state, `${t.name} ne peut pas être bloquée ce tour.`);
});

// ───────────────────────── Tyranid Harridan ─────────────────────────

defineCard("Tyranid Harridan", {
  complete: true,
  triggered: [
    {
      label: "Shrieking Gargoyles — elle ou un autre Tyranide que tu contrôles blesse un joueur au combat : crée un jeton Gargouille Tyranide 1/1 bleu volant",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const src = e.iid ? state.cards[e.iid] : undefined;
        return !!src && src.controller === me.controller && (src.iid === me.iid || hasCreatureType(db, state, src, "Tyranid"));
      },
      resolve: ({ state, controller }) => void make(state, controller, GARGOYLE),
    },
  ],
});

// ───────────────────────── Winged Hive Tyrant ─────────────────────────

defineCard("Winged Hive Tyrant", {
  complete: true,
  statics: [
    {
      label: "The Will of the Hive Mind — tes autres créatures avec des marqueurs ont le vol et la célérité",
      keywords: ["Flying", "Haste"],
      appliesTo: (db, _s, me, o) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)) && hasAnyCounter(o),
    },
  ],
});

// ───────────────────────── Bone Sabres ─────────────────────────

defineCard("Bone Sabres", {
  complete: true,
  triggered: [
    {
      label: "La créature équipée attaque : quatre marqueurs +1/+1 sur elle",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ state, source }) => {
        const host = alive(state, source?.attachedTo);
        if (host) addCounters(state, host.iid, "+1/+1", 4);
      },
    },
  ],
});

// ───────────────────────── Goliath Truck ─────────────────────────

defineCard("Goliath Truck", {
  complete: true,
  activated: [crew(2, { power: 4, toughness: 4, type: "Vehicle", keywords: [], artifact: true })],
  triggered: [
    {
      label: "Stowage — ce véhicule attaque : deux marqueurs +1/+1 sur une autre créature attaquante ciblée",
      event: "attacks",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une autre créature attaquante", where: (s, _d, iid, src) => iid !== src && isAttacking(s, iid) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && isAttacking(state, t.iid)) addCounters(state, t.iid, "+1/+1", 2);
      },
    },
  ],
});

// ───────────────────────── Icon of Ancestry ─────────────────────────

defineCard("Icon of Ancestry", {
  complete: true,
  etb: { chooseType: true },
  statics: [
    {
      label: "Tes créatures du type choisi ont +1/+1",
      power: 1,
      toughness: 1,
      appliesTo: (db, state, me, o) => mine(me, o) && isCreature(cardData(db, o)) && !!me.chosenType && hasCreatureType(db, state, o, me.chosenType),
    },
  ],
  activated: [
    {
      label: "{3}, {T} : regarde les trois cartes du dessus de ta bibliothèque ; tu peux révéler une carte de créature du type choisi et la mettre dans ta main, le reste au-dessous dans un ordre aléatoire",
      cost: { mana: "{3}", tap: true },
      resolve: ({ db, state, controller, source }) => {
        const top = state.players[controller].library.slice(0, 3);
        const type = source?.chosenType;
        const hits = top.filter((i) => !!type && isCreature(cardData(db, state.cards[i])) && hasCreatureType(db, state, state.cards[i], type));
        if (hits.length) choose(state, controller, `Icon of Ancestry : révéler une carte de créature ${type} et la mettre dans ta main ? (jusqu'à une)`, hits, 0, 1, "tyr3IconPick", { top });
        else bottomRandom(state, controller, top);
      },
    },
  ],
});
/** Met ces cartes au-dessous de la bibliothèque dans un ordre aléatoire. */
function bottomRandom(state: GameState, player: number, iids: string[]) {
  const rest = iids.filter((i) => state.cards[i]?.zone === "library");
  shuffle(state, rest);
  for (const iid of rest) moveCard(state, iid, "library", "bottom");
  if (rest.length) log(state, `${playerName(state, player)} met ${rest.length} carte(s) au-dessous de sa bibliothèque dans un ordre aléatoire.`);
}
defineChoice("tyr3IconPick", (_db, state, player, answer, data) => {
  const picked = answer.iids?.[0];
  if (picked && state.cards[picked]?.zone === "library") {
    log(state, `${playerName(state, player)} révèle ${state.cards[picked].name} et la met dans sa main.`);
    moveCard(state, picked, "hand");
  }
  bottomRandom(state, player, (data.top as string[]).filter((i) => i !== picked));
});

// ───────────────────────── Harrow ─────────────────────────

spell("Harrow", {
  targets: [],
  additional: { label: "un terrain à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isLand(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier un terrain. Cherche jusqu'à deux terrains de base et les met sur le champ de bataille.",
  resolve: ({ db, state, controller }) =>
    searchLibrary(db, state, controller, (c) => c.typeLine.startsWith("Basic") && c.typeLine.includes("Land"), { to: "battlefield", max: 2, prompt: "Harrow : choisis jusqu'à deux terrains de base." }),
});

// ───────────────────────── Starstorm ─────────────────────────

spell("Starstorm", {
  targets: [],
  summary: "X blessures à chaque créature. Cyclage {3}.",
  resolve: ({ db, state, item, x }) => {
    const src = item.iid ? state.cards[item.iid] : null;
    for (const iid of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) dealDamage(state, db, src, { kind: "card", iid }, x);
  },
});
