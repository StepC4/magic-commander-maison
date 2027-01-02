// Cartes du deck « Korvold, Fae-Cursed King » (bracket 3, Archidekt) : sacrifices, Trésors, pioche.
// Règles ajoutées au moteur pour ces cartes : Dauthi Voidwalker (ops.ts, moveCard : les cartes qui iraient au cimetière
// d'un adversaire sont exilées avec un marqueur « void »), Horizon Explorer (game/lands.ts : les terrains arrivent dégagés).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasKeyword, isArtifact, isCreature, isEnchantment, isLand, isLegendary, power } from "../characteristics.ts";
import { grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { addCounters, createToken, drawCards, log, opponents, playerName, sacrifice, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, createTreasures, delay, self, spell } from "./lib/base.ts";
import { modalSpell } from "./lib/common.ts";
import { equip } from "./lib/keywords.ts";
import { sendToAttack } from "./isshin.ts";

const SPIDER = tokenDef("Spider", "Token Creature — Spider", 2, 2, ["G"], ["Reach"]);
const WARRIOR = tokenDef("Warrior", "Token Creature — Warrior", 1, 1, ["R"]);
const LANDER = tokenDef("Lander", "Token Artifact — Lander", null, null, [], [], "{2}, {T}, Sacrifice this token: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.");

/** Choix de permanents à sacrifier par un joueur (clé déjà définie par le deck Ur-Dragon, redéfinie ici sous un autre nom). */
defineChoice("kvSacrifice", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "battlefield") sacrifice(state, iid);
});

// ───────────────────────── Korvold ─────────────────────────

function sacrificeAnother(state: GameState, me: CardInstance | undefined, player: number) {
  if (!me) return;
  const options = battlefieldOf(state, player).filter((i) => i.iid !== me.iid).map((i) => i.iid);
  if (!options.length) return;
  choose(state, player, "Korvold, Fae-Cursed King : quel autre permanent sacrifier ?", options, 1, 1, "kvSacrifice");
}

defineCard("Korvold, Fae-Cursed King", {
  complete: true,
  triggered: [
    {
      label: "Arrive ou attaque : sacrifie un autre permanent",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => sacrificeAnother(state, source, controller),
    },
    {
      label: "Arrive ou attaque : sacrifie un autre permanent",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller, source }) => sacrificeAnother(state, source, controller),
    },
    {
      label: "Tu sacrifies un permanent : marqueur +1/+1 sur Korvold et pioche une carte",
      event: "sacrificed",
      condition: (_db, _s, me, e) => e.player === me.controller && e.iid !== me.iid,
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});

// ───────────────────────── Archfiend of Depravity ─────────────────────────

defineChoice("kvArchfiend", (_db, state, player, answer, data) => {
  const keep = new Set(answer.iids ?? []);
  for (const iid of data.options as string[]) if (!keep.has(iid) && state.cards[iid]?.zone === "battlefield" && state.cards[iid].controller === player) sacrifice(state, iid);
});

defineCard("Archfiend of Depravity", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin d'un adversaire : il garde deux créatures et sacrifie les autres",
      event: "endStep",
      condition: (_db, state, me, e) => e.player !== undefined && opponents(state, me.controller).includes(e.player),
      resolve: ({ db, state, event }) => {
        const p = event.player!;
        const options = battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
        if (options.length <= 2) return;
        choose(state, p, "Archfiend of Depravity : choisis jusqu'à deux créatures à garder (les autres sont sacrifiées).", options, 0, 2, "kvArchfiend", { options });
      },
    },
  ],
});

// ───────────────────────── Twitching Doll ─────────────────────────

defineCard("Twitching Doll", {
  complete: true, // le mana de n'importe quelle couleur : game/lands.ts (manaOptions)
  triggered: [
    {
      label: "Tu l'engages pour du mana : un marqueur nid",
      event: "manaTapped",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, source }) => void (source?.zone === "battlefield" && addCounters(state, source.iid, "nest", 1)),
    },
  ],
  activated: [
    {
      label: "{T}, sacrifier : une Araignée 2/2 avec la portée par marqueur nid (rituel)",
      cost: { tap: true, sacrificeSelf: true },
      sorcery: true,
      resolve: ({ state, controller, item }) => {
        const n = ((item.data?.selfCounters as Record<string, number> | undefined)?.nest ?? 0) as number;
        if (n <= 0) return;
        createToken(state, controller, SPIDER, n);
        log(state, `${playerName(state, controller)} crée ${n} jeton(s) Araignée.`);
      },
    },
  ],
});

// ───────────────────────── Dauthi Voidwalker ─────────────────────────

defineChoice("kvVoid", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  const card = iid ? state.cards[iid] : undefined;
  if (!card || card.zone !== "exile" || !(card.counters.void > 0)) return;
  card.playable = { player, until: state.turn, free: true };
  log(state, `${playerName(state, player)} peut jouer ${card.name} ce tour-ci sans payer son coût de mana (Dauthi Voidwalker).`);
});

defineCard("Dauthi Voidwalker", {
  complete: true, // l'ombre : characteristics.ts ; l'exil avec marqueur « void » : ops.ts (moveCard)
  activated: [
    {
      label: "{T}, sacrifier : jouer gratuitement une carte exilée d'un adversaire (marqueur « void »)",
      cost: { tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => {
        const options = opponents(state, controller).flatMap((p) => state.players[p].exile).filter((i) => state.cards[i]?.counters.void > 0);
        choose(state, controller, "Dauthi Voidwalker : quelle carte exilée jouer gratuitement ce tour-ci ?", options, 1, 1, "kvVoid");
      },
    },
  ],
});

// ───────────────────────── The Reaver Cleaver ─────────────────────────

defineCard("The Reaver Cleaver", {
  complete: true, // Équiper {3} : compilateur
  statics: [{ label: "La créature équipée a +1/+1 et le piétinement", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, power: 1, toughness: 1, keywords: ["Trample"] }],
  triggered: [
    {
      label: "La créature équipée blesse un joueur ou un planeswalker en combat : autant de Trésors",
      event: "damage",
      condition: (db, state, me, e) => {
        if (!e.combat || !me.attachedTo || e.iid !== me.attachedTo || !e.amount) return false;
        if (e.player !== undefined) return true;
        const t = e.target ? state.cards[e.target] : undefined;
        return !!t && cardData(db, t).typeLine.includes("Planeswalker");
      },
      resolve: ({ state, controller, event }) => createTreasures(state, controller, event.amount ?? 0),
    },
  ],
});

// ───────────────────────── Hajar, Loyal Bodyguard ─────────────────────────

defineCard("Hajar, Loyal Bodyguard", {
  complete: true,
  activated: [
    {
      label: "Sacrifier Hajar : les créatures légendaires que tu contrôles gagnent +1/+0 et l'indestructible",
      cost: { sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) {
          if (!isCreature(cardData(db, c)) || !isLegendary(cardData(db, c))) continue;
          pump(state, c.iid, 1, 0);
          grantUntilEndOfTurn(state, c.iid, "Indestructible");
        }
      },
    },
  ],
});

// ───────────────────────── Horizon Explorer, Lander ─────────────────────────

defineCard("Horizon Explorer", {
  complete: true, // « les terrains arrivent dégagés » : game/lands.ts (applyEtbRules)
  triggered: [
    {
      label: "Tu attaques un joueur : un jeton Lander",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && (state.combat?.attacks ?? []).some((a) => state.cards[a.attacker]?.controller === me.controller && !a.planeswalker),
      resolve: ({ state, controller }) => {
        const players = new Set((state.combat?.attacks ?? []).filter((a) => state.cards[a.attacker]?.controller === controller && !a.planeswalker).map((a) => a.defender));
        const n = Math.max(1, players.size);
        createToken(state, controller, LANDER, n);
        log(state, `${playerName(state, controller)} crée ${n} jeton(s) Lander.`);
      },
    },
  ],
});

defineCard("Lander", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : chercher un terrain de base, le mettre en jeu engagé",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt: "Lander : quel terrain de base ?" }),
    },
  ],
});

// ───────────────────────── Bootleggers' Stash ─────────────────────────

defineCard("Bootleggers' Stash", {
  complete: true,
  statics: [
    {
      label: "Tes terrains ont « {T} : crée un Trésor »",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && o.zone === "battlefield" && isLand(cardData(db, o)),
      activated: [
        {
          label: "{T} : crée un Trésor",
          cost: { tap: true },
          resolve: ({ state, controller }) => createTreasures(state, controller, 1),
        },
      ],
    },
  ],
});

// ───────────────────────── Infantry Shield ─────────────────────────

defineChoice("kvWarriorsEnd", (_db, state, _p, _a, data) => {
  for (const iid of data.ids as string[]) if (state.cards[iid]?.zone === "battlefield") sacrifice(state, iid);
});

defineCard("Infantry Shield", {
  complete: true, // Équiper {2} : compilateur
  statics: [{ label: "La créature équipée a la menace", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Menace"] }],
  triggered: [
    {
      label: "La créature équipée attaque : mobilisation X (X = sa force)",
      event: "attacks",
      condition: (_db, state, me, e) => !!me.attachedTo && e.iid === me.attachedTo && !!state.cards[me.attachedTo],
      resolve: ({ db, state, source }) => {
        const host = source?.attachedTo ? alive(state, source.attachedTo) : null;
        if (!host) return;
        const x = Math.max(0, power(db, state, host));
        if (x <= 0) return;
        const ids = createToken(state, host.controller, WARRIOR, x);
        log(state, `${playerName(state, host.controller)} mobilise ${x} : ${ids.length} Guerrier(s) engagé(s) et attaquant(s).`);
        sendToAttack(db, state, host.controller, ids);
        delay(state, "kvWarriorsEnd", host.controller, { ids });
      },
    },
  ],
});

// ───────────────────────── Pick Your Poison ─────────────────────────

function eachOpponentSacrifices(db: CardDb, state: GameState, player: number, label: string, test: (c: CardInstance) => boolean) {
  for (const o of opponents(state, player)) {
    const options = battlefieldOf(state, o).filter(test).map((i) => i.iid);
    if (options.length === 1) sacrifice(state, options[0]);
    else if (options.length > 1) choose(state, o, `Pick Your Poison : sacrifie ${label}.`, options, 1, 1, "kvSacrifice");
  }
  void db;
}

spell(
  "Pick Your Poison",
  modalSpell({
    cost: "{G}",
    pick: 1,
    summary: "Choisis un mode : chaque adversaire sacrifie un artefact, un enchantement ou une créature avec le vol de son choix.",
    modes: [
      { name: "Chaque adversaire sacrifie un artefact", targets: [], run: ({ db, state, controller }) => eachOpponentSacrifices(db, state, controller, "un artefact", (c) => isArtifact(cardData(db, c))) },
      { name: "Chaque adversaire sacrifie un enchantement", targets: [], run: ({ db, state, controller }) => eachOpponentSacrifices(db, state, controller, "un enchantement", (c) => isEnchantment(cardData(db, c))) },
      { name: "Chaque adversaire sacrifie une créature avec le vol", targets: [], run: ({ db, state, controller }) => eachOpponentSacrifices(db, state, controller, "une créature avec le vol", (c) => isCreature(cardData(db, c)) && hasKeyword(db, state, c, "Flying")) },
    ],
  }),
);

// ───────────────────────── My Precious // Allure of Power ─────────────────────────

const preciousEquip = equip("{2}");
defineCard("My Precious // Allure of Power", {
  complete: true,
  spell: {
    targets: [],
    summary: "Équipement légendaire {3}. Aventure Allure of Power {1}{B} : sacrifie une créature, pioche deux cartes.",
    resolve: () => undefined,
    alt: [
      {
        key: "adventure",
        label: "Aventure : Allure of Power {1}{B}",
        cost: "{1}{B}",
        targets: [],
        instant: true,
        adventure: true,
        additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, i) => isCreature(cardData(db, i)) },
        resolve: ({ state, controller }) => void drawCards(state, controller, 2),
      },
    ],
  },
  activated: [{ ...preciousEquip, label: "Équiper — {2}, paie 2 PV", cost: { mana: "{2}", life: 2 } }],
  statics: [{ label: "La créature équipée est insensible aux cibles adverses (hexproof) et ne peut pas être bloquée", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Hexproof", "Unblockable"] }],
});
