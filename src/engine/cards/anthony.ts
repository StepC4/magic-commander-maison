// Cartes du deck animar-anthony : créatures Simic/Gruul, mutation, appariement, émergence,
// cadeau, Rôles, conniver… Les règles générales (mana de Vizier, Rhonas, horsemanship,
// fusion des créatures mutées) sont dans le moteur.
import { lookupCard, type Card, type CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type AltCost, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand, isLegendary, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, counterItem } from "../game.ts";
import { emit } from "../events.ts";
import { addCounters, dealDamage, drawCards, log, moveCard, opponents, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor, Target } from "../types.ts";
import { warpSpell } from "./animar.ts";
import { alive, classLevel, creaturesOf, flicker, levelUp, make, onHost, self, targetCard, targetOptions } from "./brago.ts";
import { choose } from "./urdragon.ts";

const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const yourOtherCreatureEnters: TriggeredAbility["condition"] = (db, state, me, e) => {
  const c = alive(state, e.iid);
  return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c));
};
const yourCreatureEnters: TriggeredAbility["condition"] = (db, state, me, e) => {
  const c = alive(state, e.iid);
  return !!c && c.controller === me.controller && isCreature(cardData(db, c));
};

function pingOpponents(db: CardDb, state: GameState, source: CardInstance | undefined, controller: number, n = 1) {
  for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, n);
}

const yourCast = (pred: (c: Card) => boolean): TriggeredAbility["condition"] => (db, state, me, e) =>
  e.player === me.controller && !!e.iid && !!state.cards[e.iid] && pred(cardData(db, state.cards[e.iid]));

const bounceToHand = (state: GameState, iid: string | null | undefined) => {
  const t = alive(state, iid);
  if (!t) return;
  moveCard(state, t.iid, "hand");
  log(state, `${t.name} retourne dans la main de ${playerName(state, t.owner)}.`);
};

/** Conniver : piocher, défausser, marqueur +1/+1 si la carte défaussée n'est pas un terrain. */
export function connive(state: GameState, player: number, iid: string) {
  drawCards(state, player, 1);
  choose(state, player, "Conniver : quelle carte défausser ?", [...state.players[player].hand], 1, 1, "connive", { iid });
}
defineChoice("connive", (db, state, player, answer, data) => {
  const d = answer.iids?.[0];
  if (!d || state.cards[d]?.zone !== "hand") return;
  const land = isLand(cardData(db, state.cards[d]));
  moveCard(state, d, "graveyard");
  log(state, `${playerName(state, player)} défausse ${state.cards[d].name}.`);
  if (!land && alive(state, data.iid as string)) addCounters(state, data.iid as string, "+1/+1", 1);
});

// ───────────────────────── Mutation ─────────────────────────

function mutateAlt(cost: string): AltCost {
  return {
    key: "mutate",
    label: `Mutation ${cost}`,
    cost,
    targets: [
      {
        kind: "creatureYouControl",
        label: "Cible : une créature non-Humain que tu possèdes",
        where: (s, db, iid, src) => s.cards[iid].owner === (src ? s.cards[src]?.owner : s.cards[iid].owner) && !hasCreatureType(db, s, s.cards[iid], "Human"),
      },
    ],
    available: (_db, _s, _p, inst) => inst.zone === "hand",
    resolve: ({ state, controller, item }) => {
      const iid = item.iid;
      const host = alive(state, targetCard(item.targets[0]));
      if (!iid || !host) return;
      const name = state.cards[iid].name;
      moveCard(state, iid, "exile");
      const merged = state.cards[iid];
      merged.mergedInto = host.iid;
      host.mutatedUnder = [...(host.mutatedUnder ?? []), iid];
      host.mutatedNames = [...(host.mutatedNames ?? []), name];
      log(state, `${name} fusionne avec ${host.name}.`);
      ask(state, { kind: "chooseMode", player: controller, prompt: `Mutation : mettre ${name} dessus (il donne son nom et sa force/endurance) ou dessous ?`, modes: ["Dessus", "Dessous"], key: "mutateSide", data: { host: host.iid, name } });
    },
  };
}
defineChoice("mutateSide", (_db, state, _p, answer, data) => {
  const host = alive(state, data.host as string);
  if (!host) return;
  if (answer.mode === 0) {
    const name = data.name as string;
    const previousTop = host.mutatedTop ?? host.name;
    host.mutatedTop = name;
    host.mutatedNames = [...(host.mutatedNames ?? []).filter((n) => n !== name), previousTop].filter((n, i, a) => a.indexOf(n) === i);
    log(state, `${name} est sur le dessus de la créature fusionnée.`);
  }
  emit(state, { kind: "mutates", iid: host.iid, player: host.controller });
});

defineCard("Sea-Dasher Octopus", {
  complete: true,
  spell: { targets: [], summary: "Mutation {1}{U}, flash.", alt: [mutateAlt("{1}{U}")], resolve: () => undefined },
  triggered: [{ label: "Blessures de combat à un joueur : pioche une carte", event: "combatDamagePlayer", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Glowstone Recluse", {
  complete: true,
  spell: { targets: [], summary: "Mutation {3}{G}.", alt: [mutateAlt("{3}{G}")], resolve: () => undefined },
  triggered: [
    {
      label: "Fusionne : deux marqueurs +1/+1",
      event: "mutates",
      condition: self,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 2);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Forgotten Ancient", {
  complete: true,
  triggered: [
    {
      label: "Un joueur lance un sort : marqueur +1/+1",
      event: "cast",
      condition: () => true,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
    {
      label: "Entretien : déplacer des marqueurs +1/+1 sur d'autres créatures",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && (me.counters["+1/+1"] ?? 0) > 0,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const opts = targetOptions(db, state, { kind: "creature", label: "" }, controller, me.iid).filter((i) => i !== me.iid);
        choose(state, controller, "Forgotten Ancient : sur quelles créatures déplacer des marqueurs +1/+1 ? (aucune = garder ; tu choisiras ensuite combien pour chacune)", opts, 0, me.counters["+1/+1"] ?? 0, "ancientMove", { iid: me.iid });
      },
    },
  ],
});
defineChoice("ancientMove", (_db, state, _p, answer, data) => {
  const iids = (answer.iids ?? []).filter((i) => alive(state, i));
  ancientAsk(state, data.iid as string, iids, 0);
});
// Pour chaque créature choisie, le joueur dit combien de marqueurs lui déplacer (0 à ce qu'il reste).
function ancientAsk(state: GameState, src: string, iids: string[], i: number) {
  const me = alive(state, src);
  if (!me || i >= iids.length) return;
  const left = me.counters["+1/+1"] ?? 0;
  if (left <= 0) return;
  const modes = Array.from({ length: left + 1 }, (_, k) => String(k));
  ask(state, { kind: "chooseMode", player: me.controller, prompt: `Forgotten Ancient : combien de marqueurs +1/+1 déplacer sur ${state.cards[iids[i]]?.name ?? "?"} ? (il reste ${left})`, modes, key: "ancientAmount", data: { iid: src, iids, i } });
}
defineChoice("ancientAmount", (_db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  const iids = data.iids as string[];
  const i = data.i as number;
  if (!me) return;
  const n = Math.min(answer.mode ?? 0, me.counters["+1/+1"] ?? 0);
  if (n > 0 && alive(state, iids[i])) {
    me.counters["+1/+1"] -= n;
    addCounters(state, iids[i], "+1/+1", n);
  }
  ancientAsk(state, me.iid, iids, i + 1);
});

defineCard("Beast Whisperer", {
  complete: true,
  triggered: [{ label: "Tu lances un sort de créature : pioche une carte", event: "cast", condition: yourCast(isCreature), resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Craterhoof Behemoth", {
  complete: true,
  triggered: [
    {
      label: "Tes créatures gagnent le piétinement et +X/+X",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const mine = creaturesOf(db, state, controller);
        for (const c of mine) {
          pump(state, c.iid, mine.length, mine.length);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
        log(state, `Les créatures de ${playerName(state, controller)} gagnent +${mine.length}/+${mine.length} et le piétinement.`);
      },
    },
  ],
});

defineCard("Ilysian Caryatid", { complete: true }); // mana : dans le moteur
defineCard("Kami of Whispered Hopes", { complete: true }); // mana et marqueurs : dans le moteur
defineCard("Somberwald Sage", { complete: true }); // mana : dans le moteur
defineCard("Seedborn Muse", { complete: true }); // dans le moteur

defineCard("Lotus Cobra", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : ajouter un mana de la couleur de ton choix",
      event: "landfall",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Lotus Cobra : quelle couleur de mana ?", modes: COLOR_NAMES, key: "addManaColor", data: { n: 1 } }),
    },
  ],
});
defineChoice("addManaColor", (_db, state, player, answer, data) => {
  const c = COLORS[answer.mode ?? 0];
  state.players[player].manaPool[c] += (data.n as number) ?? 1;
  log(state, `${playerName(state, player)} ajoute {${c}}.`);
});

const emergeAlts: AltCost[] = [1, 2, 3, 4, 5, 6].map((mv) => ({
  key: `emerge${mv}`,
  label: `Émergence (sacrifier une créature de valeur ${mv === 6 ? "6 ou plus" : mv})`,
  cost: `${mv < 6 ? `{${6 - mv}}` : ""}{G}{G}{G}`,
  targets: [],
  available: (db, state, player, inst) => inst.zone === "hand" && creaturesOf(db, state, player).some((c) => (mv === 6 ? cardData(db, c).cmc >= 6 : cardData(db, c).cmc === mv)),
  additional: { label: `une créature de valeur ${mv === 6 ? "6 ou plus" : mv} à sacrifier`, zone: "battlefield", filter: (db, _s, c) => isCreature(cardData(db, c)) && (mv === 6 ? cardData(db, c).cmc >= 6 : cardData(db, c).cmc === mv) },
}));
defineCard("Decimator of the Provinces", {
  complete: true,
  spell: { targets: [], summary: "Émergence {6}{G}{G}{G} (réduite de la valeur de la créature sacrifiée).", alt: emergeAlts, resolve: () => undefined },
  triggered: [
    {
      label: "Quand tu le lances : tes créatures gagnent +2/+2 et le piétinement",
      event: "cast",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      fromGraveyard: true,
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) {
          pump(state, c.iid, 2, 2);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
        log(state, `Les créatures de ${playerName(state, controller)} gagnent +2/+2 et le piétinement.`);
      },
    },
  ],
});

defineCard("Draining Whelk", {
  complete: true,
  triggered: [
    {
      label: "Contrecarrer un sort ; X marqueurs +1/+1 (X = sa valeur de mana)",
      event: "etb",
      condition: self,
      targets: [{ kind: "spell", label: "Cible : un sort" }],
      resolve: ({ db, state, targets, source }) => {
        const iid = targetCard(targets[0]);
        const item = state.stack.find((s) => s.iid === iid && !s.ability);
        if (!item || !iid) return;
        const mv = cardData(db, state.cards[iid]).cmc;
        counterItem(db, state, item);
        if (alive(state, source?.iid) && mv > 0) addCounters(state, source!.iid, "+1/+1", mv);
      },
    },
  ],
});

defineCard("Shrieking Drake", {
  complete: true,
  triggered: [
    {
      label: "Renvoyer une de tes créatures dans la main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => choose(state, controller, "Shrieking Drake : quelle créature renvoyer dans la main ?", creaturesOf(db, state, controller).map((i) => i.iid), 1, 1, "bounceOwn"),
    },
  ],
});

defineCard("Peregrine Drake", {
  complete: true,
  triggered: [
    {
      label: "Dégager jusqu'à cinq terrains",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const tapped = state.battlefield.map((i) => state.cards[i]).filter((c) => c && c.tapped && isLand(cardData(db, c)));
        const opts = [...tapped.filter((c) => c.controller === controller), ...tapped.filter((c) => c.controller !== controller)].map((c) => c.iid);
        choose(state, controller, "Peregrine Drake : quels terrains dégager ? (jusqu'à cinq)", opts, 0, 5, "untapLands");
      },
    },
  ],
});
defineChoice("untapLands", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) state.cards[iid].tapped = false;
  if (answer.iids?.length) log(state, `${answer.iids.length} terrain(s) dégagé(s).`);
});

defineCard("Ledger Shredder", {
  complete: true,
  triggered: [
    {
      label: "Un joueur lance son deuxième sort du tour : conniver",
      event: "cast",
      condition: (_db, state, _me, e) => e.player !== undefined && state.players[e.player].spellsCast === 2,
      resolve: ({ state, controller, source }) => {
        if (alive(state, source?.iid)) connive(state, controller, source!.iid);
      },
    },
  ],
});

defineCard("Fierce Empath", {
  complete: true,
  triggered: [
    {
      label: "Chercher une créature de valeur 6 ou plus",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc >= 6, { to: "hand", reveal: true, prompt: "Fierce Empath : choisis une créature de valeur de mana 6 ou plus (ou aucune)." }),
    },
  ],
});

defineCard("Faerie Mastermind", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire pioche sa deuxième carte du tour : pioche une carte",
      event: "draw",
      condition: (_db, _s, me, e) => e.player !== undefined && e.player !== me.controller && e.amount === 2,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "{3}{U} : chaque joueur pioche une carte",
      cost: { mana: "{3}{U}" },
      resolve: ({ state }) => {
        for (const p of state.players) if (!p.lost) drawCards(state, p.id, 1);
      },
    },
  ],
});

defineCard("Zookeeper Mechan", {
  complete: true,
  activated: [
    {
      label: "{6}{R} : une de tes créatures gagne +4/+0",
      cost: { mana: "{6}{R}" },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) pump(state, t, 4, 0);
      },
    },
  ],
});

defineCard("Ghalta, Primal Hunger", {
  complete: true,
  selfReduction: (db, state, player) => creaturesOf(db, state, player).reduce((n, c) => n + Math.max(0, power(db, state, c)), 0),
});

defineCard("Poison Dart Frog", {
  complete: true,
  activated: [{ label: "{2} : contact mortel jusqu'à la fin du tour", cost: { mana: "{2}" }, resolve: ({ state, source }) => source && grantUntilEndOfTurn(state, source.iid, "Deathtouch") }],
});

defineCard("Herald of Secret Streams", {
  complete: true,
  statics: [
    {
      label: "Tes créatures avec un marqueur +1/+1 ne peuvent pas être bloquées",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && (o.counters["+1/+1"] ?? 0) > 0,
      keywords: ["Unblockable"],
    },
  ],
});

defineCard("Hullbreaker Horror", {
  complete: true, // « ne peut pas être contrecarré » : dans le moteur
  triggered: [
    {
      label: "Tu lances un sort : renvoyer jusqu'à un sort adverse ou un permanent non-terrain",
      event: "cast",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Hullbreaker Horror : choisis jusqu'à un mode", modes: ["Rien", "Renvoyer un sort que tu ne contrôles pas", "Renvoyer un permanent non-terrain"], key: "hullbreakerMode", data: {} }),
    },
  ],
});
defineChoice("hullbreakerMode", (db, state, player, answer) => {
  if (answer.mode === 1) {
    const spells = state.stack.filter((s) => s.iid && !s.ability && s.controller !== player).map((s) => s.iid!);
    choose(state, player, "Hullbreaker Horror : quel sort renvoyer dans la main de son propriétaire ?", spells, 1, 1, "hullbreakerSpell");
  } else if (answer.mode === 2) {
    choose(state, player, "Hullbreaker Horror : quel permanent non-terrain renvoyer dans la main ?", targetOptions(db, state, { kind: "nonlandPermanent", label: "" }, player), 1, 1, "bounceAny");
  }
});
defineChoice("hullbreakerSpell", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "stack") return;
  moveCard(state, iid, "hand");
  log(state, `${state.cards[iid].name} retourne dans la main de ${playerName(state, state.cards[iid].owner)}.`);
});
defineChoice("bounceAny", (_db, state, _p, answer) => bounceToHand(state, answer.iids?.[0]));

defineCard("Agate Instigator", {
  complete: true,
  spell: { targets: [], summary: "Progéniture {1}{R} : une copie 1/1 en jeton.", alt: [{ key: "offspring", label: "Avec progéniture (+{1}{R})", cost: "{2}{R}{R}", targets: [] }], resolve: () => undefined },
  triggered: [
    {
      label: "Progéniture : créer une copie 1/1",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "offspring",
      resolve: ({ db, state, controller, source }) => offspring(db, state, controller, source),
    },
    { label: "Une autre de tes créatures arrive : 1 blessure à chaque adversaire", event: "etb", condition: yourOtherCreatureEnters, resolve: ({ db, state, controller, source }) => pingOpponents(db, state, source, controller) },
  ],
});
function offspring(db: CardDb, state: GameState, controller: number, source: CardInstance | undefined) {
  const card = source ? lookupCard(db, source.name) : undefined;
  if (!card) return;
  const [tok] = make(state, controller, { ...card, power: "1", toughness: "1" });
  if (tok) applyEtbRules(db, state, tok, 0);
}

defineCard("Sunset Strikemaster", {
  complete: true,
  activated: [
    {
      label: "{2}{R}, {T}, sacrifier : 6 blessures à une créature volante",
      cost: { mana: "{2}{R}", tap: true, sacrificeSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature avec le vol", where: (s, db, iid) => cardData(db, s.cards[iid]).keywords.includes("Flying") || s.cards[iid].grants.includes("Flying") }],
      resolve: ({ db, state, source, targets }) => {
        const t = targetCard(targets[0]);
        if (t) dealDamage(state, db, source ?? null, { kind: "card", iid: t }, 6);
      },
    },
  ],
});

defineCard("Lilysplash Mentor", {
  complete: true,
  activated: [
    {
      label: "{1}{G}{U} : exiler puis renvoyer une autre de tes créatures avec un marqueur +1/+1",
      cost: { mana: "{1}{G}{U}" },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (!t) return;
        const [back] = flicker(db, state, [t]);
        if (back) addCounters(state, back, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Momir Vig, Simic Visionary", {
  complete: true,
  triggered: [
    {
      label: "Sort de créature verte : chercher une créature et la mettre sur le dessus",
      event: "cast",
      condition: yourCast((c) => isCreature(c) && c.colors.includes("G" as never)),
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isCreature, { to: "library-top", reveal: true, prompt: "Momir Vig : choisis une créature à mettre sur le dessus (ou aucune)." }),
    },
    {
      label: "Sort de créature bleue : révéler le dessus ; une créature va dans ta main",
      event: "cast",
      condition: yourCast((c) => isCreature(c) && c.colors.includes("U" as never)),
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const c = cardData(db, state.cards[top]);
        log(state, `Momir Vig révèle ${c.name}.`);
        if (isCreature(c)) moveCard(state, top, "hand");
      },
    },
  ],
});

// Soulbond : Deadeye Navigator.
const navigatorFlicker: ActivatedAbility = {
  label: "{1}{U} : exiler cette créature puis la renvoyer sous ton contrôle",
  cost: { mana: "{1}{U}" },
  resolve: ({ db, state, controller, source }) => {
    if (source) flicker(db, state, [source.iid], controller);
  },
};
const partnerOf = (state: GameState, me: CardInstance) => {
  const p = alive(state, me.pairedWith);
  return p && p.pairedWith === me.iid && p.controller === me.controller ? p : null;
};
defineCard("Deadeye Navigator", {
  complete: true,
  triggered: [
    {
      label: "Appariement",
      event: "etb",
      condition: (db, state, me, e) => !partnerOf(state, me) && (e.iid === me.iid || (yourOtherCreatureEnters(db, state, me, e) && !partnerOf(state, state.cards[e.iid!]))),
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me || partnerOf(state, me)) return;
        const opts = event.iid === me.iid ? creaturesOf(db, state, controller).filter((c) => c.iid !== me.iid && !partnerOf(state, c)).map((c) => c.iid) : [event.iid!];
        choose(state, controller, "Appariement : apparier Deadeye Navigator avec quelle créature ? (aucune = ne pas apparier)", opts, 0, 1, "soulbond", { iid: me.iid });
      },
    },
  ],
  statics: [
    {
      label: "Apparié : les deux créatures ont « {1}{U} : exiler puis renvoyer »",
      appliesTo: (_db, state, me, o) => {
        const p = partnerOf(state, me);
        return !!p && (o.iid === me.iid || o.iid === p.iid);
      },
      activated: [navigatorFlicker],
    },
  ],
});
defineChoice("soulbond", (_db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  const other = alive(state, answer.iids?.[0]);
  if (!me || !other) return;
  me.pairedWith = other.iid;
  other.pairedWith = me.iid;
  log(state, `${me.name} est apparié avec ${other.name}.`);
});

defineCard("Ouroboroid", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : X marqueurs +1/+1 sur chacune de tes créatures (X = sa force)",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const x = power(db, state, me);
        if (x <= 0) return;
        for (const c of creaturesOf(db, state, controller)) addCounters(state, c.iid, "+1/+1", x);
        log(state, `Ouroboroid : ${x} marqueur(s) +1/+1 sur chaque créature de ${playerName(state, controller)}.`);
      },
    },
  ],
});

defineCard("Weftstalker Ardent", {
  complete: true,
  spell: warpSpell("{R}", "Créature 2/3 ; distorsion {R}."),
  triggered: [
    {
      label: "Une autre de tes créatures ou un de tes artefacts arrive : 1 blessure à chaque adversaire",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.iid !== me.iid && c.controller === me.controller && (isCreature(cardData(db, c)) || isArtifact(cardData(db, c)));
      },
      resolve: ({ db, state, controller, source }) => pingOpponents(db, state, source, controller),
    },
  ],
});

defineCard("Thieving Skydiver", {
  complete: true,
  spell: { targets: [], summary: "Kicker {X} : prendre le contrôle d'un artefact de valeur X ou moins.", alt: [{ key: "kicked", label: "Avec kicker {X}", cost: "{X}{1}{U}", targets: [] }], resolve: () => undefined },
  triggered: [
    {
      label: "Kické : prendre le contrôle d'un artefact de valeur X ou moins",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "kicked" && (me.castX ?? 0) > 0,
      resolve: ({ db, state, controller, source }) => {
        const x = source?.castX ?? 0;
        const opts = targetOptions(db, state, { kind: "artifact", label: "", where: (s, d, iid) => cardData(d, s.cards[iid]).cmc <= x }, controller, source?.iid);
        choose(state, controller, `Thieving Skydiver : prendre le contrôle de quel artefact (valeur ${x} ou moins) ?`, opts, 1, 1, "skydiverSteal", { iid: source?.iid });
      },
    },
  ],
});
defineChoice("skydiverSteal", (db, state, player, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  t.controller = player;
  delete t.attachedTo;
  log(state, `${playerName(state, player)} prend le contrôle de ${t.name}.`);
  const diver = alive(state, data.iid as string);
  if (diver && cardData(db, t).typeLine.includes("Equipment")) {
    t.attachedTo = diver.iid;
    log(state, `${t.name} est attaché à ${diver.name}.`);
  }
});

defineCard("Rhonas the Indomitable", {
  complete: true, // restriction d'attaque et de blocage : dans le moteur
  activated: [
    {
      label: "{2}{G} : une autre créature gagne +2/+0 et le piétinement",
      cost: { mana: "{2}{G}" },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (!t) return;
        pump(state, t, 2, 0);
        grantUntilEndOfTurn(state, t, "Trample");
      },
    },
  ],
});

defineCard("Rikku, Resourceful Guardian", {
  complete: true,
  triggered: [
    {
      label: "Des marqueurs sont mis sur une de tes créatures : elle ne peut pas être bloquée ce tour",
      event: "counters",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && isCreature(cardData(db, c)) && !c.grants.includes("Unblockable");
      },
      resolve: ({ state, event }) => {
        if (alive(state, event.iid)) grantUntilEndOfTurn(state, event.iid!, "Unblockable");
      },
    },
  ],
  activated: [
    {
      label: "Vol — {1}, {T} : déplacer un marqueur d'une créature adverse sur une des tiennes",
      cost: { mana: "{1}", tap: true },
      sorcery: true,
      targets: [
        { kind: "creatureOpponent", label: "Cible : une créature d'un adversaire (avec un marqueur)" },
        { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
      ],
      resolve: ({ state, targets }) => {
        const from = alive(state, targetCard(targets[0]));
        const to = alive(state, targetCard(targets[1]));
        if (!from || !to) return;
        const kind = (from.counters["+1/+1"] ?? 0) > 0 ? "+1/+1" : Object.keys(from.counters).find((k) => from.counters[k] > 0);
        if (!kind) return;
        from.counters[kind]--;
        addCounters(state, to.iid, kind, 1);
        log(state, `Un marqueur ${kind} passe de ${from.name} à ${to.name}.`);
      },
    },
  ],
});

defineCard("Sun Quan, Lord of Wu", {
  complete: true,
  statics: [{ label: "Tes créatures ont la horsemanship", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)), keywords: ["Horsemanship"] }],
});

defineCard("Tishana, Voice of Thunder", {
  complete: true, // pas de taille maximale de main : dans le moteur
  statics: [
    {
      label: "Force et endurance égales au nombre de cartes en main",
      appliesTo: (_db, _s, me, o) => me.iid === o.iid,
      power: (_db, state, me) => state.players[me.controller].hand.length,
      toughness: (_db, state, me) => state.players[me.controller].hand.length,
    },
  ],
  triggered: [{ label: "Pioche une carte par créature que tu contrôles", event: "etb", condition: self, resolve: ({ db, state, controller }) => drawCards(state, controller, creaturesOf(db, state, controller).length) }],
});

defineCard("Toski, Bearer of Secrets", {
  complete: true, // incontrecarrable, indestructible, attaque à chaque combat : dans le moteur
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur : pioche une carte",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Scuttlemutt", {
  complete: true,
  activated: [
    {
      label: "{T} : une créature devient de la couleur de ton choix",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (t) ask(state, { kind: "chooseMode", player: controller, prompt: "Scuttlemutt : quelle couleur ?", modes: COLOR_NAMES, key: "scuttleColor", data: { iid: t } });
      },
    },
  ],
});
defineChoice("scuttleColor", (_db, state, _p, answer, data) => {
  const t = alive(state, data.iid as string);
  if (!t) return;
  t.grants = t.grants.filter((g) => !g.startsWith("Color:"));
  grantUntilEndOfTurn(state, t.iid, `Color:${COLORS[answer.mode ?? 0]}`);
  log(state, `${t.name} devient ${COLOR_NAMES[answer.mode ?? 0].toLowerCase()} jusqu'à la fin du tour.`);
});

defineCard("Eternal Witness", {
  complete: true,
  triggered: [
    {
      label: "Reprendre une carte de ton cimetière",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de ton cimetière" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") {
          moveCard(state, iid, "hand");
          log(state, `${state.cards[iid].name} retourne en main.`);
        }
      },
    },
  ],
});

defineCard("Enduring Vitality", {
  complete: true,
  statics: [{ label: "Tes créatures ont « {T} : ajouter un mana de n'importe quelle couleur »", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)), manaAny: true }],
  triggered: [
    {
      label: "Meurt : revient comme enchantement (pas une créature)",
      event: "dies",
      condition: (_db, _s, me, e) => e.iid === me.iid && !e.snapshot?.enchantmentOnly,
      fromGraveyard: true,
      resolve: ({ db, state, event }) => {
        const iid = event.iid;
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "battlefield");
        const inst = state.cards[iid];
        inst.controller = inst.owner;
        inst.enchantmentOnly = true;
        applyEtbRules(db, state, iid, 0);
        log(state, `${inst.name} revient sur le champ de bataille : c'est un enchantement, plus une créature.`);
      },
    },
  ],
});

defineCard("Vizier of the Menagerie", {
  complete: true, // dessus visible et mana de tout type : dans le moteur
  statics: [
    {
      label: "Lancer des créatures depuis le dessus de la bibliothèque",
      appliesTo: (db, state, me, o) => o.zone === "library" && o.owner === me.controller && state.players[me.controller].library[0] === o.iid && isCreature(cardData(db, o)),
      castFromTop: true,
    },
  ],
});

defineCard("Vorel of the Hull Clade", {
  complete: true,
  activated: [
    {
      label: "{G}{U}, {T} : doubler les marqueurs d'un artefact, d'une créature ou d'un terrain",
      cost: { mana: "{G}{U}", tap: true },
      targets: [{ kind: "permanent", label: "Cible : un artefact, une créature ou un terrain", where: (s, db, iid) => ((c) => isArtifact(c) || isCreature(c) || isLand(c))(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        for (const [k, n] of Object.entries({ ...t.counters })) if (n > 0) addCounters(state, t.iid, k, n);
        log(state, `Les marqueurs de ${t.name} sont doublés.`);
      },
    },
  ],
});

defineCard("Witty Roastmaster", {
  complete: true,
  triggered: [{ label: "Alliance : 1 blessure à chaque adversaire", event: "etb", condition: yourOtherCreatureEnters, resolve: ({ db, state, controller, source }) => pingOpponents(db, state, source, controller) }],
});

// ───────────────────────── Éphémères ─────────────────────────

function counterTarget(db: CardDb, state: GameState, targets: Target[]) {
  const iid = targetCard(targets[0]);
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  if (item) counterItem(db, state, item);
}

defineCard("Long River's Pull", {
  complete: true,
  spell: {
    targets: [{ kind: "creatureSpell", label: "Cible : un sort de créature" }],
    summary: "Contrecarre un sort de créature (avec cadeau : n'importe quel sort, et un adversaire pioche une carte).",
    alt: [
      {
        key: "gift",
        label: "Avec cadeau (un adversaire pioche ; n'importe quel sort)",
        cost: "{U}{U}",
        instant: true,
        targets: [{ kind: "spell", label: "Cible : un sort" }],
        resolve: ({ state, controller, targets }) => {
          const opps = opponents(state, controller);
          ask(state, { kind: "chooseMode", player: controller, prompt: "Cadeau : quel adversaire pioche une carte ?", modes: opps.map((o) => state.players[o].name), key: "giftCounter", data: { opps, target: targetCard(targets[0]) } });
        },
      },
    ],
    resolve: ({ db, state, targets }) => counterTarget(db, state, targets),
  },
});
defineChoice("giftCounter", (db, state, _p, answer, data) => {
  const who = (data.opps as number[])[answer.mode ?? 0];
  if (who !== undefined) drawCards(state, who, 1);
  counterTarget(db, state, [{ kind: "card", iid: data.target as string }]);
});

const ROYAL_ROLE = tokenDef("Royal Role", "Token Enchantment — Aura Role", null, null, [], [], "(Rôle royal : la créature enchantée a +1/+1 et ward {1}.)");
defineCard("Royal Role", {
  complete: true,
  statics: [{ label: "La créature enchantée a +1/+1 et ward {1}", appliesTo: onHost, power: 1, toughness: 1, ward: 1 }],
});
defineCard("Royal Treatment", {
  complete: true,
  spell: {
    targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
    summary: "Défense talismanique jusqu'à la fin du tour et un jeton Rôle royal (+1/+1, ward {1}).",
    resolve: ({ db, state, controller, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!t) return;
      grantUntilEndOfTurn(state, t.iid, "Hexproof");
      // Un seul Rôle par créature et par contrôleur.
      for (const iid of [...state.battlefield]) {
        const r = state.cards[iid];
        if (r?.attachedTo === t.iid && r.controller === controller && cardData(db, r).typeLine.includes("Role")) moveCard(state, iid, "graveyard");
      }
      const [role] = make(state, controller, ROYAL_ROLE);
      if (role) state.cards[role].attachedTo = t.iid;
    },
  },
});

defineCard("Snakeskin Veil", {
  complete: true,
  spell: {
    targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
    summary: "Un marqueur +1/+1 et la défense talismanique jusqu'à la fin du tour.",
    resolve: ({ state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!t) return;
      addCounters(state, t.iid, "+1/+1", 1);
      grantUntilEndOfTurn(state, t.iid, "Hexproof");
    },
  },
});

const artCreatureLand = (s: GameState, db: CardDb, iid: string) => ((c) => isArtifact(c) || isCreature(c) || isLand(c))(cardData(db, s.cards[iid]));
defineCard("Ghostly Flicker", {
  complete: true,
  spell: {
    targets: [
      { kind: "permanentYouControl", label: "Cible : un artefact, une créature ou un terrain que tu contrôles", where: artCreatureLand },
      { kind: "permanentYouControl", label: "Cible : un autre artefact, créature ou terrain que tu contrôles", where: artCreatureLand },
    ],
    summary: "Exile deux de tes artefacts, créatures ou terrains, puis les renvoie sous ton contrôle.",
    resolve: ({ db, state, controller, targets }) => {
      const iids = [...new Set(targets.map(targetCard).filter((i): i is string => !!i))];
      flicker(db, state, iids, controller);
    },
  },
});

// ───────────────────────── Artefacts, enchantements, terrain ─────────────────────────

defineCard("Herd Heirloom", {
  complete: true,
  activated: [
    {
      label: "{T} : une de tes créatures de force 4 ou plus gagne le piétinement et « blessures à un joueur : pioche »",
      cost: { tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature de force 4 ou plus que tu contrôles", where: (s, db, iid) => power(db, s, s.cards[iid]) >= 4 }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "Trample", "HerdHeirloom");
      },
    },
  ],
  triggered: [
    {
      label: "Une créature renforcée blesse un joueur : son contrôleur pioche",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.grants.includes("HerdHeirloom") && state.cards[e.iid].controller === me.controller,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Rhythm of the Wild", {
  complete: true, // « ne peuvent pas être contrecarrés » : dans le moteur
  triggered: [
    {
      label: "Émeute : marqueur +1/+1 ou célérité",
      event: "etb",
      condition: (db, state, me, e) => yourCreatureEnters(db, state, me, e) && !state.cards[e.iid!].isToken,
      resolve: ({ state, controller, event }) => {
        const c = alive(state, event.iid);
        if (c) askYesNo(state, controller, `Émeute (${c.name}) : un marqueur +1/+1 ? (non = célérité)`, "riot", { iid: c.iid });
      },
    },
  ],
});

defineCard("Impact Tremors", {
  complete: true,
  triggered: [{ label: "Une de tes créatures arrive : 1 blessure à chaque adversaire", event: "etb", condition: yourCreatureEnters, resolve: ({ db, state, controller, source }) => pingOpponents(db, state, source, controller) }],
});

defineCard("Innkeeper's Talent", {
  complete: true, // niveau 3 (marqueurs doublés) : dans le moteur
  activated: [levelUp(2, "{G}"), levelUp(3, "{3}{G}")],
  triggered: [
    {
      label: "Début du combat : un marqueur +1/+1 sur une de tes créatures",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (alive(state, t)) addCounters(state, t!, "+1/+1", 1);
      },
    },
  ],
  statics: [
    {
      label: "Niveau 2 : tes permanents avec des marqueurs ont ward {1}",
      appliesTo: (_db, _s, me, o) => classLevel(me) >= 2 && o.zone === "battlefield" && o.controller === me.controller && Object.values(o.counters).some((n) => n > 0),
      ward: 1,
    },
  ],
});

defineCard("Plaza of Heroes", {
  complete: true, // mana : dans le moteur
  activated: [
    {
      label: "{3}, {T}, exiler : une créature légendaire gagne la défense talismanique et l'indestructible",
      cost: { mana: "{3}", tap: true, exileSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature légendaire", where: (s, db, iid) => isLegendary(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "Hexproof", "Indestructible");
      },
    },
  ],
});
