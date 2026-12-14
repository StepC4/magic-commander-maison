// Cartes du deck « Marchesa, the Black Rose » de Stéphane (ajout du 2026-12-14) : créatures qui font quelque chose en arrivant
// (le deck les rejoue avec Panharmonicon, Conjurer's Closet, Thassa…), sacrifices, destruction de masse, réanimation.
// Règles générales ajoutées au moteur pour ces cartes :
// - events.ts : persistance (Undying, mot-clé de Flayer of the Hatebound ou donné par Mikaeus, the Unhallowed) et « Undying Malice » ;
// - game/actions.ts : Thassa, Deep-Dwelling n'est pas une créature tant que la dévotion au bleu est inférieure à cinq ;
// - targets.ts : cible « un sort ou un permanent » (Venser, Shaper Savant) ;
// - game/stack.ts + CardInstance.exileInstead : Torrential Gearhulk exile le sort au lieu de l'envoyer au cimetière.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isInstant, isPlaneswalker, power, toughness } from "../characteristics.ts";
import { ask, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, castWithoutPaying } from "../game.ts";
import { addCounters, canBeSacrificed, dealDamage, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { alive, choose, createTreasures, make, self, spell, targetCard } from "./lib/base.ts";
import { devotion } from "./lib/actions.ts";
import { modalSpell, type Mode } from "./lib/common.ts";
import { scry } from "./lib/library.ts";
import { flicker } from "./lib/zones.ts";
import { anyTargetOptions, evokeSacrifice, optionLabel, optionTarget } from "./animar.ts";
import { giveRole, WICKED_ROLE } from "./killian.ts";

// ───────────────────────── Aides ─────────────────────────

const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);
const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);

const isCreatureInst = (db: CardDb, _s: GameState, inst: CardInstance) => isCreature(cardData(db, inst));

/** Détruit toutes les créatures qui répondent au filtre (sans régénération) ; renvoie le nombre de créatures détruites. */
function destroyAll(db: CardDb, state: GameState, filter: (inst: CardInstance) => boolean = () => true, source?: CardInstance): number {
  let n = 0;
  for (const iid of [...state.battlefield]) {
    const c = state.cards[iid];
    if (!c || !isCreature(cardData(db, c)) || !filter(c)) continue;
    destroy(state, db, iid, true);
    if (state.cards[iid]?.zone !== "battlefield") n++;
  }
  void source;
  return n;
}

// ───────────────────────── Persistance (Undying) ─────────────────────────

defineKeywordAbility("undying", {
  label: "Persistance : revient avec un marqueur +1/+1",
  event: "dies",
  condition: () => false,
  resolve: ({ db, state, source }) => {
    const c = source && state.cards[source.iid];
    if (!c || c.zone !== "graveyard" || c.isToken) return;
    moveCard(state, c.iid, "battlefield");
    if (state.cards[c.iid]?.zone !== "battlefield") return;
    applyEtbRules(db, state, c.iid, 0);
    addCounters(state, c.iid, "+1/+1", 1);
    log(state, `${c.name} revient sur le champ de bataille avec un marqueur +1/+1 (persistance).`);
  },
});

defineKeywordAbility("returnOnDeathCounter", {
  label: "Meurt : revient engagée avec un marqueur +1/+1",
  event: "dies",
  condition: () => false,
  resolve: ({ db, state, source }) => {
    const c = source && state.cards[source.iid];
    if (!c || c.zone !== "graveyard" || c.isToken) return;
    moveCard(state, c.iid, "battlefield");
    const after = state.cards[c.iid];
    if (after?.zone !== "battlefield") return;
    applyEtbRules(db, state, c.iid, 0, true);
    after.tapped = true;
    addCounters(state, c.iid, "+1/+1", 1);
    log(state, `${c.name} revient sur le champ de bataille engagée avec un marqueur +1/+1.`);
  },
});

// ───────────────────────── Créatures avec persistance et bonus ─────────────────────────

defineCard("Mikaeus, the Unhallowed", {
  complete: true, // intimidation : dans le moteur
  statics: [
    {
      label: "Tes autres créatures non-Humains ont +1/+1 et la persistance",
      appliesTo: (db, _s, me, o) => o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && !hasCreatureType(db, null, o, "Human"),
      power: 1,
      toughness: 1,
      keywords: ["Undying"],
    },
  ],
  triggered: [
    {
      label: "Un Humain te blesse : le détruire",
      event: "damage",
      condition: (db, _s, me, e) => e.player === me.controller && !!e.snapshot && isCreature(cardData(db, e.snapshot)) && hasCreatureType(db, null, e.snapshot, "Human"),
      resolve: ({ db, state, event }) => {
        if (event.iid && alive(state, event.iid)) destroy(state, db, event.iid);
      },
    },
  ],
});

defineCard("Necropolis Regent", {
  complete: true, // vol : dans le moteur
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur en combat : autant de marqueurs +1/+1 sur elle",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, event }) => {
        if (event.iid && alive(state, event.iid) && (event.amount ?? 0) > 0) addCounters(state, event.iid, "+1/+1", event.amount ?? 0);
      },
    },
  ],
});

defineCard("Flayer of the Hatebound", {
  complete: true, // persistance : dans le moteur (events.ts)
  triggered: [
    {
      label: "Une créature arrive de ton cimetière : elle inflige des blessures égales à sa force à n'importe quelle cible",
      event: "etb",
      condition: (db, state, me, e) => e.from === "graveyard" && !!e.iid && state.cards[e.iid]?.owner === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, event, targets }) => {
        const c = alive(state, event.iid);
        if (c && targets[0]) dealDamage(state, db, c, targets[0], power(db, state, c));
      },
    },
  ],
});

// ───────────────────────── Thassa et Conjurer's Closet ─────────────────────────

defineChoice("marFlicker", (db, state, player, answer) => {
  flicker(db, state, (answer.iids ?? []).filter((i) => alive(state, i)), player);
});

defineCard("Thassa, Deep-Dwelling", {
  complete: true, // indestructible, pas une créature sous cinq de dévotion : dans le moteur (game/actions.ts)
  triggered: [
    {
      label: "Début de ta étape de fin : exiler jusqu'à une autre créature que tu contrôles, puis la renvoyer sous ton contrôle",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Thassa : quelle autre créature exiler puis renvoyer ? (jusqu'à une)", battlefieldOf(state, controller).filter((i) => i.iid !== source?.iid && isCreature(cardData(db, i))).map((i) => i.iid), 0, 1, "marFlicker"),
    },
  ],
  activated: [
    {
      label: "{3}{U} : engager une autre créature",
      cost: { mana: "{3}{U}" },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) {
          t.tapped = true;
          log(state, `${t.name} est engagé.`);
        }
      },
    },
  ],
});

defineCard("Conjurer's Closet", {
  complete: true,
  triggered: [
    {
      label: "Début de ton étape de fin : tu peux exiler une créature que tu contrôles, puis la renvoyer sous ton contrôle",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) =>
        choose(state, controller, "Conjurer's Closet : quelle créature exiler puis renvoyer ? (jusqu'à une)", battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid), 0, 1, "marFlicker"),
    },
  ],
});

// ───────────────────────── Sacrifices ─────────────────────────

defineCard("Viscera Seer", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une créature : regarde la carte du dessus (scry 1)",
      cost: { sacrifice: { n: 1, label: "une créature", filter: isCreatureInst } },
      resolve: ({ state, controller }) => scry(state, controller, 1),
    },
  ],
});

defineCard("Carrion Feeder", {
  complete: true, // ne peut pas bloquer : dans le moteur
  activated: [
    {
      label: "Sacrifier une créature : un marqueur +1/+1 sur cette créature",
      cost: { sacrifice: { n: 1, label: "une créature", filter: isCreatureInst } },
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
});

interface SacData {
  queue: number[];
  picks: string[];
  none: number[];
  pw: boolean;
  discard: boolean;
  source: string;
}

/** Chaque joueur (dans l'ordre du tour) choisit ce qu'il sacrifie ; les sacrifices ont lieu ensemble, puis ceux qui ne pouvaient pas défaussent une carte. */
function sacrificeStep(db: CardDb, state: GameState, d: SacData) {
  const q = [...d.queue];
  while (q.length) {
    const p = q.shift()!;
    const options = battlefieldOf(state, p)
      .filter((i) => canBeSacrificed(i) && (isCreature(cardData(db, i)) || (d.pw && isPlaneswalker(cardData(db, i)))))
      .map((i) => i.iid);
    if (!options.length) d.none.push(p);
    else if (options.length === 1) d.picks.push(options[0]);
    else return choose(state, p, `${d.source} : choisis ${d.pw ? "la créature ou le planeswalker" : "la créature"} que tu sacrifies.`, options, 1, 1, "marSacrifice", { ...d, queue: q });
  }
  for (const iid of d.picks) sacrifice(state, iid);
  if (d.discard) for (const p of d.none) if (state.players[p].hand.length) ask(state, { kind: "discard", player: p, count: 1 });
}
defineChoice("marSacrifice", (db, state, _p, answer, data) => {
  const d = data as unknown as SacData;
  if (answer.iids?.[0]) d.picks.push(answer.iids[0]);
  sacrificeStep(db, state, d);
});
function eachPlayerSacrifices(db: CardDb, state: GameState, source: string, pw: boolean) {
  const n = state.players.length;
  const queue = [...Array(n).keys()].map((k) => (state.activePlayer + k) % n).filter((i) => !state.players[i].lost);
  sacrificeStep(db, state, { queue, picks: [], none: [], pw, discard: pw, source });
}

defineCard("Fleshbag Marauder", {
  complete: true,
  triggered: [{ label: "Arrive : chaque joueur sacrifie une créature", event: "etb", condition: self, resolve: ({ db, state }) => eachPlayerSacrifices(db, state, "Fleshbag Marauder", false) }],
});

defineCard("Plaguecrafter", {
  complete: true,
  triggered: [{ label: "Arrive : chaque joueur sacrifie une créature ou un planeswalker ; ceux qui ne peuvent pas défaussent une carte", event: "etb", condition: self, resolve: ({ db, state }) => eachPlayerSacrifices(db, state, "Plaguecrafter", true) }],
});

// ───────────────────────── Destruction ciblée et de masse ─────────────────────────

const nonartifactNonblack = {
  kind: "creature" as const,
  label: "Cible : une créature non-artefact et non-noire",
  where: (state: GameState, db: CardDb, iid: string) => {
    const c = cardData(db, state.cards[iid]);
    return !isArtifact(c) && !c.colors.includes("B");
  },
};

defineCard("Shriekmaw", {
  complete: true, // peur : dans le moteur
  spell: { targets: [], summary: "Créature 3/2 ; détruit une créature non-artefact et non-noire en arrivant ; évocation {1}{B}.", alt: [{ key: "evoke", label: "Évocation {1}{B}", cost: "{1}{B}", targets: [] }], resolve: () => undefined },
  triggered: [
    {
      label: "Arrive : détruire une créature non-artefact et non-noire",
      event: "etb",
      condition: self,
      targets: [nonartifactNonblack],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t && alive(state, t)) destroy(state, db, t);
      },
    },
    evokeSacrifice,
  ],
});

defineCard("Noxious Gearhulk", {
  complete: true, // menace : dans le moteur
  triggered: [
    {
      label: "Arrive : tu peux détruire une autre créature ; gagne autant de PV que son endurance",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) askYesNo(state, controller, `Noxious Gearhulk : détruire ${t.name} ?`, "marGearhulk", { iid: t.iid });
      },
    },
  ],
});
defineChoice("marGearhulk", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const t = alive(state, data.iid as string);
  if (!t) return;
  const life = toughness(db, state, t);
  destroy(state, db, t.iid);
  if (state.cards[t.iid]?.zone !== "battlefield") {
    gainLife(state, player, life);
    log(state, `${playerName(state, player)} gagne ${life} PV.`);
  }
});

defineCard("Massacre Wurm", {
  complete: true,
  triggered: [
    {
      label: "Arrive : les créatures de tes adversaires ont -2/-2 jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const foes = opponents(state, controller);
        for (const iid of state.battlefield) {
          const c = state.cards[iid];
          if (c && foes.includes(c.controller) && isCreature(cardData(db, c))) pump(state, iid, -2, -2);
        }
        log(state, "Les créatures des adversaires ont -2/-2 jusqu'à la fin du tour (Massacre Wurm).");
      },
    },
    {
      label: "Une créature d'un adversaire meurt : son contrôleur perd 2 PV",
      event: "dies",
      condition: (db, state, me, e) => !!e.snapshot && opponents(state, me.controller).includes(e.snapshot.controller) && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, event }) => {
        if (event.snapshot) loseLife(state, event.snapshot.controller, 2);
      },
    },
  ],
});

spell("Damnation", {
  targets: [],
  summary: "Détruit toutes les créatures ; elles ne peuvent pas être régénérées.",
  resolve: ({ db, state }) => {
    destroyAll(db, state);
  },
});

defineCard("Decree of Pain", {
  complete: true,
  replaceActivated: true,
  spell: {
    targets: [],
    summary: "Détruit toutes les créatures (sans régénération) ; pioche une carte par créature détruite. Cyclage {3}{B}{B} : toutes les créatures ont -2/-2.",
    resolve: ({ db, state, controller }) => {
      const n = destroyAll(db, state);
      if (n) drawCards(state, controller, n);
    },
  },
  activated: [
    {
      label: "Cyclage {3}{B}{B} (toutes les créatures ont -2/-2 jusqu'à la fin du tour)",
      zone: "hand",
      cost: { mana: "{3}{B}{B}", discardSelf: true },
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 1);
        for (const iid of state.battlefield) if (isCreature(cardData(db, state.cards[iid]))) pump(state, iid, -2, -2);
        log(state, "Cyclage de Decree of Pain : toutes les créatures ont -2/-2 jusqu'à la fin du tour.");
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);

const CRUX_MODES: Mode[] = [
  { name: "Détruire tous les Dragons", targets: [], run: ({ db, state }) => void destroyAll(db, state, (c) => hasCreatureType(db, state, c, "Dragon")) },
  { name: "Détruire toutes les créatures qui ne sont pas des Dragons", targets: [], run: ({ db, state }) => void destroyAll(db, state, (c) => !hasCreatureType(db, state, c, "Dragon")) },
];
defineCard("Crux of Fate", {
  complete: true,
  spell: modalSpell({ cost: "{3}{B}{B}", modes: CRUX_MODES, pick: 1, summary: "Au choix : détruit tous les Dragons ; ou détruit toutes les créatures qui ne sont pas des Dragons." }),
});

// ───────────────────────── Arrivées de créatures ─────────────────────────

defineCard("Venser, Shaper Savant", {
  complete: true, // flash : dans le moteur
  triggered: [
    {
      label: "Arrive : renvoyer un sort ou un permanent dans la main de son propriétaire",
      event: "etb",
      condition: self,
      targets: [{ kind: "spellOrPermanent", label: "Cible : un sort ou un permanent" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        const inst = iid ? state.cards[iid] : undefined;
        if (!inst || (inst.zone !== "stack" && inst.zone !== "battlefield")) return;
        if (inst.zone === "stack" && !state.stack.some((s) => s.iid === iid && !s.ability)) return;
        moveCard(state, inst.iid, "hand");
        log(state, `${inst.name} retourne dans la main de son propriétaire.`);
      },
    },
  ],
});

defineCard("Rune-Scarred Demon", {
  complete: true, // vol : dans le moteur
  triggered: [
    {
      label: "Arrive : cherche une carte et la met dans ta main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Rune-Scarred Demon : choisis une carte pour ta main." }),
    },
  ],
});

defineCard("Gonti, Lord of Luxury", {
  complete: true, // contact mortel : dans le moteur
  triggered: [
    {
      label: "Arrive : regarde les quatre cartes du dessus de la bibliothèque d'un adversaire, exile-en une face cachée ; tu peux la lancer",
      event: "etb",
      condition: self,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const top = state.players[t.player].library.slice(0, 4);
        if (!top.length) return;
        choose(state, controller, `Gonti : choisis la carte à exiler face cachée (bibliothèque de ${playerName(state, t.player)}).`, top, 1, 1, "marGonti", { opp: t.player, top });
      },
    },
  ],
});
defineChoice("marGonti", (_db, state, player, answer, data) => {
  const top = (data.top as string[]).filter((i) => state.cards[i]?.zone === "library");
  const pick = answer.iids?.[0];
  if (pick && top.includes(pick)) {
    moveCard(state, pick, "exile");
    const c = state.cards[pick];
    if (c?.zone === "exile") {
      c.playable = { player, anyMana: true };
      log(state, `${playerName(state, player)} exile face cachée une carte de la bibliothèque de ${playerName(state, data.opp as number)} (Gonti) ; il peut la lancer avec du mana de n'importe quel type.`);
    }
  }
  const rest = top.filter((i) => i !== pick);
  shuffle(state, rest);
  for (const iid of rest) moveCard(state, iid, "library", "bottom");
});

defineCard("Charming Scoundrel", {
  complete: true, // célérité : dans le moteur
  triggered: [
    {
      label: "Arrive : au choix, défausser puis piocher, créer un Trésor, ou un Rôle maléfique sur une de tes créatures",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Charming Scoundrel : choisis un mode.", modes: ["Défausse une carte, puis pioche une carte", "Crée un jeton Trésor", "Crée un Rôle maléfique (Wicked) attaché à une de tes créatures"], key: "marScoundrel", data: {} }),
    },
  ],
});
defineChoice("marScoundrel", (db, state, player, answer) => {
  const mode = answer.mode ?? 0;
  if (mode === 0) {
    const hand = [...state.players[player].hand];
    if (hand.length) choose(state, player, "Charming Scoundrel : quelle carte défausser ? (puis tu pioches)", hand, 1, 1, "marScoundrelLoot");
    else drawCards(state, player, 1);
  } else if (mode === 1) {
    createTreasures(state, player, 1);
  } else {
    const mine = battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
    choose(state, player, "Charming Scoundrel : sur quelle créature attacher le Rôle maléfique ?", mine, 1, 1, "marScoundrelRole");
  }
});
defineChoice("marScoundrelLoot", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") {
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name}.`);
  }
  drawCards(state, player, 1);
});
defineChoice("marScoundrelRole", (db, state, player, answer) => {
  const host = alive(state, answer.iids?.[0]);
  if (host) giveRole(db, state, player, host, WICKED_ROLE);
});

defineCard("Snapcaster Mage", {
  complete: true, // flash : dans le moteur
  triggered: [
    {
      label: "Arrive : un éphémère ou un rituel de ton cimetière gagne le flashback jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère ou un rituel de ton cimetière", where: (s, db, iid) => { const c = cardData(db, s.cards[iid]); return isInstant(c) || c.typeLine.includes("Sorcery"); } }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        const p = state.players[controller];
        const before = p.flashbackGrant?.turn === state.turn ? p.flashbackGrant.iids : [];
        p.flashbackGrant = { turn: state.turn, iids: [...new Set([...before, iid])] };
        log(state, `${state.cards[iid].name} gagne le flashback jusqu'à la fin du tour (coût de flashback : son coût de mana).`);
      },
    },
  ],
});

defineCard("Torrential Gearhulk", {
  complete: true, // flash : dans le moteur
  triggered: [
    {
      label: "Arrive : tu peux lancer un éphémère de ton cimetière sans payer son coût ; il est exilé s'il devait aller au cimetière",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère de ton cimetière", where: (s, db, iid) => isInstant(cardData(db, s.cards[iid])) }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") askYesNo(state, controller, `Torrential Gearhulk : lancer ${state.cards[iid].name} sans payer son coût ?`, "marTorrential", { iid });
      },
    },
  ],
});
defineChoice("marTorrential", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const inst = state.cards[data.iid as string];
  if (!inst || inst.zone !== "graveyard") return;
  inst.exileInstead = true;
  if (!castWithoutPaying(db, state, player, inst.iid)) delete inst.exileInstead;
});

defineCard("Gravedigger", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux reprendre en main une carte de créature de ton cimetière",
      event: "etb",
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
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

// Spark Double : arrive en copie d'une créature ou d'un planeswalker que l'on contrôle (pas légendaire, un marqueur de plus).
defineCard("Spark Double", {
  complete: true,
  spell: {
    targets: [],
    summary: "Arrive en copie d'une créature ou d'un planeswalker que tu contrôles, non légendaire, avec un marqueur +1/+1 (ou de loyauté) de plus.",
    resolve: ({ db, state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone !== "battlefield") return;
      const options = battlefieldOf(state, controller)
        .filter((o) => o.iid !== inst.iid && (isCreature(cardData(db, o)) || isPlaneswalker(cardData(db, o))))
        .map((o) => o.iid);
      if (!options.length) return;
      inst.copyPending = true;
      choose(state, controller, "Spark Double : quel permanent copier ? (aucun = 0/0)", options, 0, 1, "marSparkDouble", { iid: inst.iid });
    },
  },
});
defineChoice("marSparkDouble", (db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  delete inst.copyPending;
  const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!model || inst.zone !== "battlefield") return;
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  card.typeLine = card.typeLine.replace("Legendary ", "");
  inst.copied = card;
  log(state, `${playerName(state, player)} : Spark Double arrive en tant que copie non légendaire de ${card.name}.`);
  if (isCreature(card)) addCounters(state, inst.iid, "+1/+1", 1);
  else inst.counters.loyalty = (parseInt(card.loyalty ?? "0", 10) || 0) + 1;
  state.events.push({ kind: "etb", iid: inst.iid, player: inst.controller, from: "stack" });
});

// ───────────────────────── Finisseurs ─────────────────────────

defineCard("Gray Merchant of Asphodel", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chaque adversaire perd X PV (X = ta dévotion au noir) ; tu gagnes autant de PV que de PV perdus",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const x = devotion(db, state, controller, "B");
        let lost = 0;
        for (const o of opponents(state, controller)) lost += loseLife(state, o, x);
        if (lost > 0) gainLife(state, controller, lost);
        log(state, `Gray Merchant : dévotion ${x}, ${lost} PV perdus par les adversaires.`);
      },
    },
  ],
});

defineCard("Phyrexian Gargantua", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu piches deux cartes et tu perds 2 PV",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 2);
        loseLife(state, controller, 2);
      },
    },
  ],
});

defineCard("Grave Titan", {
  complete: true, // contact mortel : dans le moteur
  triggered: (["etb", "attacks"] as const).map(
    (event): TriggeredAbility => ({
      label: event === "etb" ? "Arrive : deux Zombies 2/2 noirs" : "Attaque : deux Zombies 2/2 noirs",
      event,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, controller }) => make(state, controller, ZOMBIE, 2),
    }),
  ),
});

defineCard("Siege-Gang Commander", {
  complete: true,
  triggered: [{ label: "Arrive : trois Gobelins 1/1 rouges", event: "etb", condition: self, resolve: ({ state, controller }) => make(state, controller, GOBLIN, 3) }],
  activated: [
    {
      label: "{1}{R}, sacrifier un Gobelin : 2 blessures à n'importe quelle cible",
      cost: { mana: "{1}{R}", sacrifice: { n: 1, label: "un Gobelin", filter: (db, state, inst) => isCreature(cardData(db, inst)) && hasCreatureType(db, state, inst, "Goblin") } },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 2);
      },
    },
  ],
});

// Inferno Titan : 3 blessures réparties entre une, deux ou trois cibles (choix à la résolution, convention du dépôt).
defineCard("Inferno Titan", {
  complete: true,
  activated: [
    {
      label: "{R} : +1/+0 jusqu'à la fin du tour",
      cost: { mana: "{R}" },
      resolve: ({ state, source }) => {
        if (source) pump(state, source.iid, 1, 0);
      },
    },
  ],
  triggered: (["etb", "attacks"] as const).map(
    (event): TriggeredAbility => ({
      label: event === "etb" ? "Arrive : 3 blessures réparties entre une, deux ou trois cibles" : "Attaque : 3 blessures réparties entre une, deux ou trois cibles",
      event,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ db, state, controller, source }) => titanPick(db, state, controller, source?.iid ?? "", []),
    }),
  ),
});

function titanPick(db: CardDb, state: GameState, player: number, source: string, picked: string[]) {
  if (picked.length >= 3) return titanSplit(db, state, player, source, picked);
  const options = anyTargetOptions(db, state, player, source).filter((o) => !picked.includes(o));
  if (!options.length) return titanSplit(db, state, player, source, picked);
  const first = picked.length === 0;
  ask(state, {
    kind: "chooseMode",
    player,
    prompt: first ? "Inferno Titan : première cible des 3 blessures ?" : `Inferno Titan : cible suivante ? (${picked.length}/3 choisie(s))`,
    modes: [...(first ? [] : ["Aucune autre cible"]), ...options.map((o) => optionLabel(state, o))],
    key: "marTitanPick",
    data: { source, picked, options },
  });
}
defineChoice("marTitanPick", (db, state, player, answer, data) => {
  const picked = data.picked as string[];
  const options = data.options as string[];
  const first = picked.length === 0;
  const m = answer.mode ?? 0;
  if (!first && m === 0) return titanSplit(db, state, player, data.source as string, picked);
  const o = options[m - (first ? 0 : 1)];
  titanPick(db, state, player, data.source as string, o ? [...picked, o] : picked);
});
function titanSplit(db: CardDb, state: GameState, player: number, source: string, picked: string[]) {
  if (!picked.length) return;
  if (picked.length === 2) {
    ask(state, { kind: "chooseMode", player, prompt: `Inferno Titan : combien de blessures pour ${optionLabel(state, picked[0])} ? (le reste pour ${optionLabel(state, picked[1])})`, modes: ["1", "2"], key: "marTitanSplit", data: { source, picked } });
    return;
  }
  titanDeal(db, state, source, picked, picked.length === 1 ? [3] : [1, 1, 1]);
}
defineChoice("marTitanSplit", (db, state, _p, answer, data) => {
  const a = (answer.mode ?? 0) + 1;
  titanDeal(db, state, data.source as string, data.picked as string[], [a, 3 - a]);
});
function titanDeal(db: CardDb, state: GameState, source: string, picked: string[], amounts: number[]) {
  const src = state.cards[source] ?? null;
  picked.forEach((o, i) => dealDamage(state, db, src, optionTarget(o) as Target, amounts[i]));
}

// ───────────────────────── Éphémères de protection ─────────────────────────

spell("Undying Malice", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Jusqu'à la fin du tour, la créature gagne « Quand cette créature meurt, renvoie-la sur le champ de bataille engagée sous le contrôle de son propriétaire avec un marqueur +1/+1 ».",
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) {
      t.grants.push("ReturnOnDeathCounter");
      log(state, `${t.name} reviendra engagée avec un marqueur +1/+1 si elle meurt ce tour-ci.`);
    }
  },
});

spell("Supernatural Stamina", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Jusqu'à la fin du tour, la créature gagne +2/+0 et « Quand cette créature meurt, renvoie-la sur le champ de bataille engagée sous le contrôle de son propriétaire ».",
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) {
      pump(state, t.iid, 2, 0);
      t.grants.push("ReturnOnDeath");
      log(state, `${t.name} gagne +2/+0 et reviendra engagée si elle meurt ce tour-ci.`);
    }
  },
});

