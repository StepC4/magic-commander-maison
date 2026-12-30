// Cartes du deck « Voja, Jaws of the Conclave » de Stéphane (ajout du 2026-12-10) : Elfes, Loups, célérité, marqueurs +1/+1.
// Règles générales ajoutées au moteur pour ces cartes :
// - characteristics.ts : Maskwood Nexus (les créatures de son contrôleur ont tous les types) ; baseXY (Mirror Entity : force et endurance de base X/X) ;
// - game.ts : mana de Elvish Archdruid / Priest of Titania / Marwyn (manaOptions), coût « mettre un marqueur » (Devoted Druid), Torgal (marqueurs en plus à l'arrivée) ;
// - events.ts : Annie Joins Up (une capacité déclenchée d'une créature légendaire se déclenche une fois de plus).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isEnchantment, isLand, isLegendary, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay, planManaPayment } from "../game.ts";
import { addCounters, createToken, dealDamage, drawCards, log, moveCard, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, createTreasures, self, targetCard } from "./lib/base.ts";

// ───────────────────────── Aides ─────────────────────────

const ELF_WARRIOR = tokenDef("Elf Warrior", "Token Creature — Elf Warrior", 1, 1, ["G"]);
const SHAPESHIFTER = tokenDef("Shapeshifter", "Token Creature — Shapeshifter", 2, 2, ["U"], ["Changeling"]);

const mine = (me: CardInstance, o: CardInstance | undefined) => !!o && o.controller === me.controller && o.zone === "battlefield";
const isElf = (db: CardDb, state: GameState, o: CardInstance) => isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Elf");
const elvesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isElf(db, state, i));
const wolvesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Wolf"));

/** Un autre Elfe que tu contrôles arrive. */
const otherElfEnters = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string }) => {
  const c = e.iid ? state.cards[e.iid] : undefined;
  return !!c && c.iid !== me.iid && mine(me, c) && isElf(db, state, c);
};

const hasteStatic = {
  label: "Les créatures que tu contrôles ont la célérité",
  appliesTo: (db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => mine(me, o) && isCreature(cardData(db, o)),
  keywords: ["Haste"],
};

// ───────────────────────── Commandant et légendaires ─────────────────────────

defineCard("Voja, Jaws of the Conclave", {
  complete: true,
  triggered: [
    {
      label: "Attaque : X marqueurs +1/+1 sur chaque créature que tu contrôles (X = Elfes), pioche une carte par Loup",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const x = elvesOf(db, state, controller).length;
        if (x > 0) for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)))) addCounters(state, c.iid, "+1/+1", x);
        const wolves = wolvesOf(db, state, controller).length;
        log(state, `Voja : ${x} marqueur(s) +1/+1 sur chaque créature, ${wolves} carte(s) piochée(s).`);
        if (wolves > 0) drawCards(state, controller, wolves);
      },
    },
  ],
});

defineCard("Annie Joins Up", {
  complete: true,
  triggered: [
    {
      label: "Arrive : 5 blessures à une créature ou un planeswalker adverse ciblé",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOrPlaneswalkerOpponent", label: "Cible : une créature ou un planeswalker adverse" }],
      resolve: ({ db, state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) dealDamage(state, db, source ?? null, { kind: "card", iid: t.iid }, 5);
      },
    },
  ],
}); // le déclenchement supplémentaire pour les créatures légendaires est dans events.ts (throneExtras)

defineCard("Shalai and Hallar", {
  complete: true,
  triggered: [
    {
      label: "Des marqueurs +1/+1 sont mis sur une de tes créatures : autant de blessures à un adversaire ciblé",
      event: "counters",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return e.from === "+1/+1" && (e.amount ?? 0) > 0 && mine(me, c) && !!c && isCreature(cardData(db, c));
      },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, source, targets, event }) => {
        const t = targets[0];
        if (t?.kind === "player" && (event.amount ?? 0) > 0) dealDamage(state, db, source ?? null, t, event.amount!);
      },
    },
  ],
});

defineCard("Kutzil, Malamet Exemplar", {
  complete: true, // « tes adversaires ne peuvent pas lancer de sorts pendant ton tour » : géré par le moteur
  triggered: [
    {
      label: "Des créatures dont la force dépasse la force de base blessent un joueur : pioche une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || !mine(me, c) || !isCreature(cardData(db, c))) return false;
        const card = cardData(db, c);
        if (power(db, state, c) <= (parseInt(card.faces ? card.faces[0].power ?? "0" : (card.power ?? "0"), 10) || 0)) return false;
        // « Une ou plusieurs créatures » : un seul déclenchement par étape de blessures.
        return !state.triggers.some((t) => t.source === me.iid && t.ability === `${me.name}#t0`);
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

// ───────────────────────── Elfes ─────────────────────────

defineCard("Elvish Archdruid", {
  complete: true, // mana : géré par le moteur (manaOptions)
});

defineCard("Leaf-Crowned Visionary", {
  complete: true,
  statics: [
    {
      label: "Les autres Elfes que tu contrôles +1/+1",
      appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && o.zone === "battlefield" && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Elf"),
      power: 1,
      toughness: 1,
    },
  ],
  triggered: [
    {
      label: "Tu lances un sort d'Elfe : tu peux payer {G} ; si tu le fais, pioche une carte",
      event: "cast",
      condition: (db, state, me, e) => {
        const s = e.iid ? state.cards[e.iid] : undefined;
        return e.player === me.controller && !!s && isCreature(cardData(db, s)) && hasCreatureType(db, state, s, "Elf");
      },
      resolve: ({ db, state, controller }) => {
        if (!planManaPayment(db, state, controller, "{G}", 0)) return;
        askYesNo(state, controller, "Leaf-Crowned Visionary : payer {G} pour piocher une carte ?", "vjVisionary", {});
      },
    },
  ],
});
defineChoice("vjVisionary", (db, state, player, answer) => {
  if (!answer.yes) return;
  if (!autoPay(db, state, player, "{G}")) {
    log(state, `${playerName(state, player)} ne peut pas payer {G}.`);
    return;
  }
  drawCards(state, player, 1);
});

defineCard("Marwyn, the Nurturer", {
  complete: true, // mana : géré par le moteur (manaOptions)
  triggered: [
    {
      label: "Un autre Elfe que tu contrôles arrive : un marqueur +1/+1 sur Marwyn",
      event: "etb",
      condition: otherElfEnters,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Priest of Titania", { complete: true }); // mana : géré par le moteur (manaOptions)

defineCard("Elvish Warmaster", {
  complete: true,
  triggered: [
    {
      label: "Un ou plusieurs autres Elfes arrivent : un Guerrier Elfe 1/1 vert (une fois par tour)",
      event: "etb",
      condition: (db, state, me, e) => otherElfEnters(db, state, me, e) && !me.activations.vjWarmaster && !!(me.activations.vjWarmaster = 1),
      resolve: ({ state, controller }) => {
        createToken(state, controller, ELF_WARRIOR, 1);
        log(state, `${playerName(state, controller)} crée un jeton Guerrier Elfe 1/1.`);
      },
    },
  ],
  activated: [
    {
      label: "{5}{G}{G} : les Elfes que tu contrôles gagnent +2/+2 et le contact mortel jusqu'à la fin du tour",
      cost: { mana: "{5}{G}{G}" },
      resolve: ({ db, state, controller }) => {
        for (const e of elvesOf(db, state, controller)) {
          pump(state, e.iid, 2, 2);
          grantUntilEndOfTurn(state, e.iid, "Deathtouch");
        }
      },
    },
  ],
});

defineCard("Devoted Druid", {
  complete: true,
  activated: [
    {
      label: "Mettre un marqueur -1/-1 sur cette créature : la dégager",
      cost: { putCounter: { kind: "-1/-1", n: 1 } },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.tapped = false;
        state.events.push({ kind: "untapped", iid: me.iid, player: me.controller });
        state.events.push({ kind: "permanentUntapped", iid: me.iid, player: me.controller });
      },
    },
  ],
});

defineCard("Paradise Druid", {
  complete: true, // mana de n'importe quelle couleur : géré par le moteur
  statics: [
    {
      label: "Défense talismanique tant qu'il est dégagé",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid && !me.tapped,
      keywords: ["Hexproof"],
    },
  ],
});

// ───────────────────────── Loups et changelins ─────────────────────────

defineCard("Bejeweled Warg", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : un marqueur +1/+1 sur un Loup, ou un Trésor",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, source }) =>
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Bejeweled Warg : choisis un mode",
          modes: ["Mettre un marqueur +1/+1 sur un Loup que tu contrôles", "Créer un Trésor"],
          key: "vjWarg",
          data: { source: source?.iid },
        }),
    },
  ],
});
defineChoice("vjWarg", (db, state, player, answer) => {
  if ((answer.mode ?? 0) === 1) return createTreasures(state, player, 1);
  const wolves = wolvesOf(db, state, player).map((w) => w.iid);
  if (wolves.length === 1) addCounters(state, wolves[0], "+1/+1", 1);
  else choose(state, player, "Bejeweled Warg : choisis un Loup qui reçoit un marqueur +1/+1.", wolves, 1, 1, "vjWargTarget");
});
defineChoice("vjWargTarget", (_db, state, _player, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) addCounters(state, iid, "+1/+1", 1);
});

defineCard("Torgal, A Fine Hound", {
  complete: true, // mana de n'importe quelle couleur : géré par le moteur
  triggered: [
    {
      label: "Ton premier sort de créature Humain de chaque tour arrive avec un marqueur +1/+1 de plus par Chien et/ou Loup",
      event: "cast",
      condition: (db, state, me, e) => {
        const spell = e.iid ? state.cards[e.iid] : undefined;
        const h = state.players[me.controller].humanCast;
        return e.player === me.controller && !!spell && isCreature(cardData(db, spell)) && hasCreatureType(db, state, spell, "Human") && h?.turn === state.turn && h.n === 1;
      },
      resolve: ({ state, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid);
        if (item) item.data = { ...(item.data ?? {}), torgal: true };
      },
    },
  ],
});
defineCard("Masked Vandal", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux exiler une carte de créature de ton cimetière ; si tu le fais, exile un artefact ou un enchantement adverse ciblé",
      event: "etb",
      condition: self,
      targets: [
        {
          kind: "nonlandPermanentOpponent",
          label: "Cible : un artefact ou un enchantement qu'un adversaire contrôle",
          where: (state, db, iid) => {
            const c = cardData(db, state.cards[iid]);
            return isArtifact(c) || isEnchantment(c);
          },
        },
      ],
      resolve: ({ db, state, controller, targets }) => {
        const options = state.players[controller].graveyard.filter((i) => isCreature(cardData(db, state.cards[i])));
        if (!options.length) return;
        choose(state, controller, "Masked Vandal : tu peux exiler une carte de créature de ton cimetière (pour exiler la cible).", options, 0, 1, "vjVandal", { target: targetCard(targets[0]) });
      },
    },
  ],
});
defineChoice("vjVandal", (_db, state, _player, answer, data) => {
  const [iid] = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "graveyard");
  if (!iid) return;
  moveCard(state, iid, "exile");
  const t = alive(state, data.target as string | null);
  if (t) {
    moveCard(state, t.iid, "exile");
    log(state, `${t.name} est exilé.`);
  }
});

defineCard("Maskwood Nexus", {
  complete: true, // « tous les types » : géré par le moteur (hasCreatureType)
  activated: [
    {
      label: "{3}, {T} : créer un Métamorphe 2/2 bleu avec changelin",
      cost: { mana: "{3}", tap: true },
      resolve: ({ state, controller }) => {
        createToken(state, controller, SHAPESHIFTER, 1);
        log(state, `${playerName(state, controller)} crée un jeton Métamorphe 2/2.`);
      },
    },
  ],
});

defineCard("Mirror Entity", {
  complete: true,
  activated: [
    {
      label: "{X} : jusqu'à la fin du tour, tes créatures ont une force et une endurance de base X/X et tous les types de créature",
      cost: { mana: "{X}" },
      resolve: ({ db, state, controller, x }) => {
        for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)))) {
          c.baseXY = x;
          grantUntilEndOfTurn(state, c.iid, "AllTypes");
        }
        log(state, `Les créatures de ${playerName(state, controller)} ont une force et une endurance de base ${x}/${x}.`);
      },
    },
  ],
});

// ───────────────────────── Célérité ─────────────────────────

defineCard("Fires of Yavimaya", {
  complete: true,
  statics: [hasteStatic],
  activated: [
    {
      label: "Sacrifier cet enchantement : une créature ciblée gagne +2/+2 jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) pump(state, t.iid, 2, 2);
      },
    },
  ],
});

defineCard("Rising of the Day", {
  complete: true,
  statics: [
    hasteStatic,
    {
      label: "Les créatures légendaires que tu contrôles gagnent +1/+0",
      appliesTo: (db, _s, me, o) => mine(me, o) && isCreature(cardData(db, o)) && isLegendary(cardData(db, o)),
      power: 1,
    },
  ],
});

defineCard("Hit It!", {
  complete: true,
  statics: [hasteStatic],
  triggered: [
    {
      label: "Arrive : révèle les cinq cartes du dessus ; un terrain parmi elles arrive engagé, le reste va au cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 5);
        if (!top.length) return;
        log(state, `${playerName(state, controller)} révèle : ${top.map((i) => state.cards[i].name).join(", ")}.`);
        const lands = top.filter((i) => isLand(cardData(db, state.cards[i])));
        if (!lands.length) return hitItFinish(state, top, null);
        choose(state, controller, "Hit It! : choisis un terrain parmi les cartes révélées (il arrive engagé).", lands, 1, 1, "vjHitIt", { top });
      },
    },
  ],
});
function hitItFinish(state: GameState, top: string[], land: string | null) {
  for (const iid of top) if (iid !== land && state.cards[iid]?.zone === "library") moveCard(state, iid, "graveyard");
}
defineChoice("vjHitIt", (db, state, _player, answer, data) => {
  const land = (answer.iids ?? []).find((i) => state.cards[i]?.zone === "library") ?? null;
  if (land) {
    moveCard(state, land, "battlefield");
    state.cards[land].tapped = true;
    applyEtbRules(db, state, land, 0, true);
    log(state, `${state.cards[land].name} arrive engagé.`);
  }
  hitItFinish(state, data.top as string[], land);
});

// ───────────────────────── Farewell ─────────────────────────

const FAREWELL_PARTS = ["Exiler tous les artefacts", "Exiler toutes les créatures", "Exiler tous les enchantements", "Exiler tous les cimetières"];
// Les quinze combinaisons d'un ou plusieurs modes (le premier choix, le plus inoffensif, est « tous les cimetières »).
const FAREWELL_MODES = Array.from({ length: 15 }, (_, i) => 15 - i)
  .map((mask) => ({ mask, label: FAREWELL_PARTS.filter((_p, k) => mask & (1 << k)).join(" + ") }))
  .sort((a, b) => (a.mask === 8 ? -1 : b.mask === 8 ? 1 : a.mask - b.mask));
defineCard("Farewell", {
  complete: true,
  spell: {
    targets: [],
    summary: "Choisis un ou plusieurs modes : exiler tous les artefacts, toutes les créatures, tous les enchantements, tous les cimetières.",
    resolve: ({ state, controller }) =>
      ask(state, { kind: "chooseMode", player: controller, prompt: "Farewell : choisis un ou plusieurs modes", modes: FAREWELL_MODES.map((m) => m.label), key: "vjFarewell", data: { checks: FAREWELL_PARTS, masks: FAREWELL_MODES.map((m) => m.mask) } }),
  },
});
defineChoice("vjFarewell", (db, state, _player, answer) => {
  const mask = FAREWELL_MODES[answer.mode ?? 0]?.mask ?? 8;
  // Les modes se font dans l'ordre du texte, en une seule fois.
  const targets = state.battlefield.filter((iid) => {
    const c = cardData(db, state.cards[iid]);
    return (mask & 1 && isArtifact(c)) || (mask & 2 && isCreature(c)) || (mask & 4 && isEnchantment(c));
  });
  for (const iid of targets) if (state.cards[iid]?.zone === "battlefield") moveCard(state, iid, "exile");
  if (mask & 8) for (const p of state.players) for (const iid of [...p.graveyard]) moveCard(state, iid, "exile");
  log(state, `Farewell : ${FAREWELL_PARTS.filter((_p, k) => mask & (1 << k)).join(", ")}.`);
});
