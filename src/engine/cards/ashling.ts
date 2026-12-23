// Cartes du deck « Ashling, the Limitless » (élémentaux), ajout du 2026-12-22.
// Règles ajoutées au moteur pour ces cartes : évocation donnée par Ashling (costs.ts), double cascade et capacités
// doublées par Yarok / Twinflame Travelers, « Not Dead After All » et Subterfuge (events.ts), marqueurs bouclier
// (ops.ts), terrains éveillés (characteristics.ts), mana réservé aux Élémentaux (lands.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isEnchantment, isLand, power, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { askYesNo, autoPay } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, gainLife, log, loseLife, mill, moveCard, opponents, playerName, random, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isActive } from "../teams.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, choose, delay, make, self, spell, targetCard } from "./lib/base.ts";
import { copyTokens } from "./lib/actions.ts";
import { equip, putOnto } from "./lib/keywords.ts";
import { orderCards, scry } from "./lib/library.ts";
import { evokeSacrifice } from "./animar.ts";
import { giveRole, WICKED_ROLE } from "./killian.ts";

/** Carte dont les capacités activées remplacent celles reconnues automatiquement. */
const ownCard = (name: string, s: Parameters<typeof defineCard>[1]) => defineCard(name, { ...s, replaceActivated: true } as Parameters<typeof defineCard>[1]);

const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const isElemental = (db: CardDb, state: GameState, i: CardInstance) => hasCreatureType(db, state, i, "Elemental");
const mine = (me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield";
const creatures = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i)));
/** Un autre Élémental que tu contrôles (ou cette carte) arrive. */
const yourElementalEnters = (other: boolean): TriggeredAbility["condition"] => (db, state, me, e) => {
  const c = e.iid ? state.cards[e.iid] : undefined;
  return !!c && c.controller === me.controller && (other ? c.iid !== me.iid && isElemental(db, state, c) : c.iid === me.iid || isElemental(db, state, c));
};
const yourLandfall: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;

const evoke = (cost: string, summary: string): SpellScript => ({ targets: [], summary, alt: [{ key: "evoke", label: `Évocation ${cost}`, cost, targets: [] }], resolve: () => undefined });

/** Rappel (encore) : depuis le cimetière, un jeton copie par adversaire qui doit l'attaquer, sacrifié à la prochaine étape de fin. */
export function encore(cost: string): ActivatedAbility {
  return {
    label: `Rappel ${cost}`,
    zone: "graveyard",
    sorcery: true,
    cost: { mana: cost, exileSelf: true },
    resolve: ({ db, state, controller, source }) => {
      if (!source) return;
      for (const opp of opponents(state, controller)) {
        for (const iid of copyTokens(db, state, controller, source, 1)) {
          const t = state.cards[iid];
          if (!t) continue;
          t.grants.push("Haste");
          t.mustAttack = opp;
          t.sacrificeAtEnd = true;
        }
      }
    },
  };
}

// ───────────────────────── Commandant ─────────────────────────

defineCard("Ashling, the Limitless", {
  complete: true, // « évocation {4} » des sorts d'Élémental de la main : game/costs.ts
  triggered: [
    {
      label: "Tu sacrifies un Élémental non-jeton : jeton copie avec la célérité",
      event: "sacrificed",
      condition: (db, state, me, e) => e.player === me.controller && !!e.snapshot && !e.snapshot.isToken && hasCreatureType(db, state, e.snapshot, "Elemental"),
      resolve: ({ db, state, controller, event }) => {
        if (!event.snapshot) return;
        for (const iid of copyTokens(db, state, controller, event.snapshot, 1)) {
          grantUntilEndOfTurn(state, iid, "Haste");
          delay(state, "ashlingPay", controller, { iid });
        }
      },
    },
  ],
});
defineChoice("ashlingPay", (_db, state, player, _a, data) => {
  const t = alive(state, data.iid as string);
  if (!t) return;
  if (!isActive(state, player)) return delay(state, "ashlingPay", player, data);
  askYesNo(state, player, `${t.name} (copie) : payer {W}{U}{B}{R}{G} pour la garder ? (Non : elle est sacrifiée)`, "ashlingKeep", { iid: t.iid });
});
defineChoice("ashlingKeep", (db, state, player, answer, data) => {
  const t = alive(state, data.iid as string);
  if (!t) return;
  if (answer.yes && autoPay(db, state, player, "{W}{U}{B}{R}{G}")) log(state, `${playerName(state, player)} paie pour garder ${t.name}.`);
  else sacrifice(state, t.iid);
});
defineKeywordAbility("evokeGiven", {
  label: "Évoquée : sacrifiée",
  event: "etb",
  condition: () => false,
  resolve: ({ state, source }) => {
    if (source && alive(state, source.iid)) sacrifice(state, source.iid);
  },
});

// ───────────────────────── Terrains et artefacts ─────────────────────────

ownCard("Escape Tunnel", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : chercher un terrain de base (engagé)",
      cost: { tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /^Basic\b.*Land/.test(c.typeLine), { to: "battlefield", tapped: true, prompt: "Escape Tunnel : un terrain de base ?" }),
    },
    {
      label: "{T}, sacrifier : une créature de force 2 ou moins ne peut pas être bloquée ce tour",
      cost: { tap: true, sacrificeSelf: true },
      targets: [{ kind: "creature", label: "Cible : créature de force 2 ou moins", where: (state, db, iid) => power(db, state, state.cards[iid]) <= 2 }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "Unblockable");
      },
    },
  ],
});

ownCard("Flamekin Village", {
  complete: true,
  etb: { reveal: ["Elemental"] },
  activated: [
    {
      label: "{R}, {T} : la créature ciblée acquiert la célérité",
      cost: { mana: "{R}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) grantUntilEndOfTurn(state, t, "Haste");
      },
    },
  ],
});
defineCard("Primal Beyond", { complete: true, etb: { reveal: ["Elemental"] } }); // mana réservé : game/lands.ts

const TYPES = ["Artifact", "Creature", "Enchantment", "Instant", "Sorcery", "Planeswalker", "Land", "Kindred", "Battle"];
const sharesType = (a: string, b: string) => TYPES.some((t) => a.split("—")[0].includes(t) && b.split("—")[0].includes(t));

defineCard("Semblance Anvil", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux exiler une carte non-terrain de ta main (empreinte)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const opts = state.players[controller].hand.filter((i) => !isLand(cardData(db, state.cards[i])));
        choose(state, controller, "Semblance Anvil : exiler une carte non-terrain ? (aucune = non)", opts, 0, 1, "asAnvil", { src: source?.iid });
      },
    },
  ],
  costReductions: [
    {
      label: "Les sorts qui partagent un type avec la carte exilée coûtent {2} de moins",
      amount: (db, state, me, s) => {
        if (s.controller !== me.controller) return 0;
        const l = me.linked?.[0] ? state.cards[me.linked[0]] : undefined;
        return l && l.zone === "exile" && sharesType(cardData(db, l).typeLine, cardData(db, s).typeLine) ? 2 : 0;
      },
    },
  ],
});
defineChoice("asAnvil", (_db, state, player, answer, data) => {
  const me = alive(state, data.src as string);
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "exile");
  if (me) me.linked = [iid];
  log(state, `${playerName(state, player)} exile ${state.cards[iid].name} (empreinte).`);
});

ownCard("Neurok Stealthsuit", {
  complete: true,
  statics: [{ label: "La créature équipée a le linceul", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Shroud"] }],
  activated: [
    {
      label: "{U}{U} : attacher à une créature que tu contrôles",
      cost: { mana: "{U}{U}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (source?.zone === "battlefield" && t) source.attachedTo = t.iid;
      },
    },
    equip("{1}"),
  ],
});

defineCard("Pyre of Heroes", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier une créature : chercher une créature du même type, valeur +1",
      sorcery: true,
      cost: { mana: "{2}", tap: true, sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      resolve: ({ db, state, controller, item }) => {
        const types = ((item.data?.costTypes as string[][] | undefined) ?? [])[0] ?? [];
        const mv = (((item.data?.costMv as number[] | undefined) ?? [])[0] ?? 0) + 1;
        searchLibrary(
          db,
          state,
          controller,
          (c) => isCreature(c) && c.cmc === mv && types.length > 0 && (types[0] === "*" || c.keywords.includes("Changeling") || types.some((t) => (c.typeLine.split("—")[1] ?? "").split(" ").includes(t))),
          { to: "battlefield", prompt: `Pyre of Heroes : une créature de valeur de mana ${mv} partageant un type ?` },
        );
      },
    },
  ],
});

defineCard("Gathering Stone", {
  complete: true,
  etb: { chooseType: true },
  costReductions: [{ label: "Les sorts du type choisi coûtent {1} de moins", amount: (db, state, me, s) => (s.controller === me.controller && me.chosenType && hasCreatureType(db, state, s, me.chosenType) ? 1 : 0) }],
  triggered: (["etb", "upkeep"] as const).map(
    (event): TriggeredAbility => ({
      label: "Regarde le dessus de ta bibliothèque",
      event,
      condition: (_db, _s, me, e) => (event === "etb" ? e.iid === me.iid : e.player === me.controller),
      resolve: ({ db, state, controller, source }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const card = cardData(db, state.cards[top]);
        if (source?.chosenType && hasCreatureType(db, state, state.cards[top], source.chosenType))
          askYesNo(state, controller, `Gathering Stone : le dessus est ${card.name}. La révéler et la mettre en main ?`, "asStoneHand", { iid: top });
        else askYesNo(state, controller, `Gathering Stone : le dessus est ${card.name}. La mettre au cimetière ?`, "asStoneYard", { iid: top });
      },
    }),
  ),
});
defineChoice("asStoneHand", (_db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "library") return;
  if (answer.yes) {
    log(state, `${playerName(state, player)} révèle ${c.name} et la prend en main.`);
    moveCard(state, c.iid, "hand");
  } else askYesNo(state, player, `Gathering Stone : mettre ${c.name} au cimetière ?`, "asStoneYard", { iid: c.iid });
});
defineChoice("asStoneYard", (_db, state, _p, answer, data) => {
  const c = state.cards[data.iid as string];
  if (answer.yes && c?.zone === "library") moveCard(state, c.iid, "graveyard");
});

// ───────────────────────── Enchantements et sorts ─────────────────────────

defineCard("Aspect of Mongoose", {
  complete: true,
  statics: [{ label: "La créature enchantée a le linceul", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Shroud"] }],
  triggered: [
    {
      label: "Mise au cimetière depuis le champ de bataille : retourne en main",
      event: "toGraveyard",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && e.from === "battlefield",
      resolve: ({ state, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") moveCard(state, source.iid, "hand");
      },
    },
  ],
});

/** Révèle jusqu'à une carte de créature : elle va en main, le reste dessous dans un ordre aléatoire. */
function revealCreature(db: CardDb, state: GameState, player: number) {
  const revealed: string[] = [];
  let hit: string | undefined;
  for (const iid of state.players[player].library) {
    if (isCreature(cardData(db, state.cards[iid]))) {
      hit = iid;
      break;
    }
    revealed.push(iid);
  }
  log(state, `${playerName(state, player)} révèle : ${[...revealed, ...(hit ? [hit] : [])].map((i) => state.cards[i].name).join(", ")}.`);
  if (hit) moveCard(state, hit, "hand");
  shuffle(state, revealed);
  for (const i of revealed) moveCard(state, i, "library", "bottom");
}

defineCard("Evolutionary Leap", {
  complete: true,
  activated: [
    {
      label: "{G}, sacrifier une créature : révéler jusqu'à une créature, en main",
      cost: { mana: "{G}", sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      resolve: ({ db, state, controller }) => revealCreature(db, state, controller),
    },
  ],
});

defineCard("Greater Good", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une créature : piocher sa force, puis défausser trois cartes",
      cost: { sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      resolve: ({ state, controller, item }) => {
        const n = ((item.data?.costPower as number[] | undefined) ?? [])[0] ?? 0;
        if (n > 0) drawCards(state, controller, n);
        const hand = [...state.players[controller].hand];
        const k = Math.min(3, hand.length);
        if (k) choose(state, controller, "Greater Good : défausse trois cartes.", hand, k, k, "asDiscard");
      },
    },
  ],
});
defineChoice("asDiscard", (_db, state, player, answer) => {
  const gone = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const i of gone) moveCard(state, i, "graveyard");
  if (gone.length) log(state, `${playerName(state, player)} se défausse de ${gone.map((i) => state.cards[i].name).join(", ")}.`);
});

const dieReturn = (name: string, grant: string, summary: string) =>
  spell(name, {
    targets: [{ kind: name === "Feign Death" ? "creature" : "creatureYouControl", label: "Cible : une créature" }],
    summary,
    resolve: ({ state, targets }) => {
      const t = targetCard(targets[0]);
      if (t) grantUntilEndOfTurn(state, t, grant);
    },
  });
dieReturn("Feign Death", "ReturnOnDeathCounter", "Si elle meurt ce tour, elle revient engagée avec un marqueur +1/+1.");
dieReturn("Not Dead After All", "ReturnOnDeathWicked", "Si elle meurt ce tour, elle revient engagée avec un Rôle Méchant.");
defineKeywordAbility("returnOnDeathWicked", {
  label: "Meurt : revient engagée avec un Rôle Méchant",
  event: "dies",
  condition: () => false,
  resolve: ({ db, state, source, controller }) => {
    const c = source && state.cards[source.iid];
    if (!c || c.zone !== "graveyard" || c.isToken) return;
    moveCard(state, c.iid, "battlefield");
    const back = alive(state, c.iid);
    if (!back) return;
    back.tapped = true;
    giveRole(db, state, controller, back, WICKED_ROLE);
  },
});

// ───────────────────────── Mana ─────────────────────────

defineCard("Smokebraider", { complete: true }); // mana réservé : game/lands.ts
defineCard("Flamebraider", { complete: true }); // mana réservé : game/lands.ts

ownCard("Catalyst Elemental", {
  complete: true,
  activated: [{ label: "Sacrifier : ajouter {R}{R}", isMana: true, cost: { sacrificeSelf: true }, resolve: ({ state, controller }) => void (state.players[controller].manaPool.R += 2) }],
});

ownCard("Generator Servant", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : ajouter {C}{C} (la prochaine créature lancée a la célérité)",
      isMana: true,
      cost: { tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.C += 2;
        state.players[controller].hasteMana = true;
      },
    },
  ],
});

/** « X mana de n'importe quelle combinaison de couleurs » : une couleur à la fois. */
function anyMana(state: GameState, player: number, n: number) {
  if (n <= 0) return;
  ask(state, { kind: "chooseMode", player, prompt: `Couleur du mana (encore ${n})`, modes: COLOR_NAMES, key: "asMana", data: { n } });
}
defineChoice("asMana", (_db, state, player, answer, data) => {
  state.players[player].manaPool[WUBRG[answer.mode ?? 4]]++;
  anyMana(state, player, (data.n as number) - 1);
});

ownCard("Selvala, Heart of the Wilds", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature arrive : son contrôleur peut piocher si elle a la plus grande force",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && c.zone === "battlefield" && isCreature(cardData(db, c));
      },
      resolve: ({ db, state, event }) => {
        const c = alive(state, event.iid);
        if (!c) return;
        const p = power(db, state, c);
        if (state.battlefield.some((i) => i !== c.iid && isCreature(cardData(db, state.cards[i])) && power(db, state, state.cards[i]) >= p)) return;
        askYesNo(state, c.controller, `Selvala : piocher une carte (${c.name} a la plus grande force) ?`, "asSelvalaDraw", {});
      },
    },
  ],
  activated: [
    {
      label: "{G}, {T} : X mana (X = plus grande force parmi tes créatures)",
      isMana: true,
      cost: { mana: "{G}", tap: true },
      resolve: ({ db, state, controller }) => anyMana(state, controller, Math.max(0, ...creatures(db, state, controller).map((i) => power(db, state, i)))),
    },
  ],
});
defineChoice("asSelvalaDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

ownCard("Leafkin Avenger", {
  complete: true, // mana : game/lands.ts
  activated: [
    {
      label: "{7}{R} : blessures égales à sa force à un joueur ou planeswalker",
      cost: { mana: "{7}{R}" },
      targets: [{ kind: "playerOrPlaneswalker", label: "Cible : un joueur ou planeswalker" }],
      resolve: ({ db, state, source, targets }) => {
        const me = source && (alive(state, source.iid) ?? source);
        if (me && targets[0]) dealDamage(state, db, me, targets[0], power(db, state, me));
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Nevermaker", {
  complete: true,
  spell: evoke("{3}{U}", "Élémental 2/3 volant ; évocation {3}{U}."),
  triggered: [
    evokeSacrifice,
    {
      label: "Quitte le champ de bataille : un permanent non-terrain retourne sur le dessus de la bibliothèque",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        log(state, `${t.name} est mis sur le dessus de la bibliothèque de son propriétaire.`);
        moveCard(state, t.iid, "library", "top");
      },
    },
  ],
});

defineCard("Spitebellows", {
  complete: true,
  spell: evoke("{1}{R}{R}", "Élémental 6/1 ; évocation {1}{R}{R}."),
  triggered: [
    evokeSacrifice,
    {
      label: "Quitte le champ de bataille : 6 blessures à une créature",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) dealDamage(state, db, source ?? null, { kind: "card", iid: t.iid }, 6);
      },
    },
  ],
});

defineCard("Foundation Breaker", {
  complete: true,
  spell: evoke("{1}{G}", "Élémental 2/2 ; détruit un artefact ou un enchantement ; évocation {1}{G}."),
  triggered: [
    {
      label: "Arrive : tu peux détruire un artefact ou un enchantement",
      event: "etb",
      condition: self,
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : artefact ou enchantement" }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) askYesNo(state, controller, `Foundation Breaker : détruire ${t.name} ?`, "asBreak", { iid: t.iid });
      },
    },
    evokeSacrifice,
  ],
});
defineChoice("asBreak", (db, state, _p, answer, data) => {
  if (answer.yes) destroy(state, db, data.iid as string);
});

defineCard("Mournwhelk", {
  complete: true,
  spell: evoke("{3}{B}", "Élémental 3/3 ; un joueur défausse deux cartes ; évocation {3}{B}."),
  triggered: [
    {
      label: "Arrive : un joueur ciblé se défausse de deux cartes",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        if (targets[0]?.kind === "player") discardTwo(state, targets[0].player);
      },
    },
    evokeSacrifice,
  ],
});
function discardTwo(state: GameState, who: number) {
  const hand = [...state.players[who].hand];
  const k = Math.min(2, hand.length);
  if (k) choose(state, who, "Défausse deux cartes.", hand, k, k, "asDiscard");
}

defineCard("Lightning Skelemental", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : il se défausse de deux cartes",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, event }) => {
        if (event.player !== undefined) discardTwo(state, event.player);
      },
    },
    {
      label: "Étape de fin : sacrifié",
      event: "endStep",
      condition: () => true,
      resolve: ({ state, source }) => {
        if (source && alive(state, source.iid)) sacrifice(state, source.iid);
      },
    },
  ],
});

defineCard("Omnath, Locus of the Roil", {
  complete: true,
  triggered: [
    {
      label: "Arrive : blessures égales au nombre de tes Élémentaux",
      event: "etb",
      condition: self,
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, controller, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], battlefieldOf(state, controller).filter((i) => isElemental(db, state, i)).length);
      },
    },
    {
      label: "Terrain : marqueur +1/+1 sur un Élémental ; pioche avec huit terrains",
      event: "landfall",
      condition: yourLandfall,
      targets: [{ kind: "permanentYouControl", label: "Cible : un Élémental que tu contrôles", where: (state, db, iid) => isElemental(db, state, state.cards[iid]) }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
        if (battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length >= 8) drawCards(state, controller, 1);
      },
    },
  ],
});

const RAGE_TOKEN = tokenDef("Elemental", "Token Creature — Elemental", 5, 5, ["R", "G"]);
defineCard("Omnath, Locus of Rage", {
  complete: true,
  triggered: [
    { label: "Terrain : un jeton Élémental 5/5", event: "landfall", condition: yourLandfall, resolve: ({ state, controller }) => void make(state, controller, RAGE_TOKEN) },
    {
      label: "Omnath ou un autre Élémental meurt : 3 blessures",
      event: "dies",
      fromGraveyard: true,
      condition: (db, state, me, e) => !!e.snapshot && (e.iid === me.iid || (e.snapshot.controller === me.controller && hasCreatureType(db, state, e.snapshot, "Elemental"))),
      targets: [{ kind: "any", label: "Cible : 3 blessures" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 3);
      },
    },
  ],
});

defineCard("Brighthearth Banneret", {
  complete: true,
  costReductions: [{ label: "Sorts d'Élémental et de Guerrier : {1} de moins", amount: (db, state, me, s) => (s.controller === me.controller && (isElemental(db, state, s) || hasCreatureType(db, state, s, "Warrior")) ? 1 : 0) }],
  activated: [
    {
      label: "Renfort 1 ({1}{R}, défausser) : un marqueur +1/+1",
      zone: "hand",
      cost: { mana: "{1}{R}", discardSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Thunderkin Awakener", {
  complete: true,
  triggered: [
    {
      label: "Attaque : ramène un Élémental du cimetière, engagé et attaquant",
      event: "attacks",
      condition: self,
      targets: [
        {
          kind: "yourGraveyardCard",
          label: "Cible : carte de créature Élémental d'endurance inférieure",
          where: (state, db, iid, src) => {
            const c = state.cards[iid];
            const me = src ? state.cards[src] : undefined;
            return !!me && isCreature(cardData(db, c)) && isElemental(db, state, c) && (parseInt(cardData(db, c).toughness ?? "0", 10) || 0) < toughness(db, state, me);
          },
        },
      ],
      resolve: ({ db, state, controller, targets, event }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        putOnto(db, state, iid, controller);
        const c = alive(state, iid);
        if (!c) return;
        c.tapped = true;
        c.sacrificeAtEnd = true;
        if (state.combat && event.defender !== undefined) state.combat.attacks.push({ attacker: iid, defender: event.defender });
      },
    },
  ],
});

defineCard("Champion of the Path", {
  complete: true,
  spell: {
    targets: [],
    summary: "Créature 7/3. Coût supplémentaire : apercevoir un Élémental (main ou champ de bataille) et l'exiler.",
    additional: { label: "un Élémental de ta main à exiler", zone: "hand", filter: (db, state, i) => isElemental(db, state, i) },
    alt: [
      {
        key: "beholdField",
        label: "Exiler un Élémental que tu contrôles",
        cost: "{3}{R}",
        targets: [],
        additional: { label: "un Élémental que tu contrôles à exiler", zone: "battlefield", exile: true, filter: (db, state, i) => isElemental(db, state, i) },
      },
    ],
    resolve: ({ state, item }) => {
      const me = item.iid ? alive(state, item.iid) : null;
      if (me) me.linked = [...((item.data?.costChoices as string[] | undefined) ?? [])];
    },
  },
  triggered: [
    {
      label: "Un autre Élémental arrive : blessures égales à sa force à chaque adversaire",
      event: "etb",
      condition: yourElementalEnters(true),
      resolve: ({ db, state, controller, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        if (!c) return;
        const n = c.zone === "battlefield" ? power(db, state, c) : parseInt(cardData(db, c).power ?? "0", 10) || 0;
        for (const o of opponents(state, controller)) dealDamage(state, db, c, { kind: "player", player: o }, n);
      },
    },
    {
      label: "Quitte le champ de bataille : la carte exilée retourne en main",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, event }) => {
        for (const i of event.snapshot?.linked ?? []) if (state.cards[i]?.zone === "exile") moveCard(state, i, "hand");
      },
    },
  ],
});

defineCard("Nova Chaser", {
  complete: true,
  triggered: [
    {
      label: "Champion d'un Élémental : exiler un autre Élémental, sinon sacrifier Nova Chaser",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source || !alive(state, source.iid)) return;
        const opts = battlefieldOf(state, controller).filter((i) => i.iid !== source.iid && isElemental(db, state, i)).map((i) => i.iid);
        if (!opts.length) return sacrifice(state, source.iid);
        choose(state, controller, "Nova Chaser : quel Élémental exiler ? (aucun = Nova Chaser est sacrifié)", opts, 0, 1, "asChampion", { src: source.iid });
      },
    },
    {
      label: "Quitte le champ de bataille : la carte championnée revient",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, event }) => {
        for (const i of event.snapshot?.linked ?? []) if (state.cards[i]?.zone === "exile") putOnto(db, state, i, state.cards[i].owner);
      },
    },
  ],
});
defineChoice("asChampion", (_db, state, _p, answer, data) => {
  const me = alive(state, data.src as string);
  if (!me) return;
  const t = alive(state, answer.iids?.[0]);
  if (!t) return sacrifice(state, me.iid);
  log(state, `${me.name} champion : ${t.name} est exilé.`);
  me.linked = [t.iid];
  moveCard(state, t.iid, "exile");
});

defineCard("Flamekin Harbinger", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chercher un Élémental et le mettre sur le dessus",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => /\bElemental\b/.test(c.typeLine) || c.keywords.includes("Changeling"), { to: "library-top", reveal: true, prompt: "Flamekin Harbinger : une carte Élémental ?" }),
    },
  ],
});

defineCard("Jubilation", {
  complete: true,
  activated: [encore("{7}{G}{G}")],
  triggered: [
    {
      label: "Arrive : tes créatures +2/+2 et piétinement",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        for (const c of creatures(db, state, controller)) {
          pump(state, c.iid, 2, 2);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
      },
    },
  ],
});

defineCard("Lamentation", {
  complete: true,
  activated: [encore("{6}{B}{B}")],
  triggered: [
    {
      label: "Arrive : détruire une créature adverse, gagner 3 PV",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature adverse" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
        gainLife(state, controller, 3);
      },
    },
  ],
});

defineCard("Subterfuge", {
  complete: true,
  activated: [encore("{7}{U}{U}")],
  triggered: [
    {
      label: "Arrive : vol et « blessures de combat à un joueur : piochez autant de cartes »",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Flying", "DrawOnCombatDamage");
      },
    },
  ],
});
defineKeywordAbility("drawOnCombatDamage", {
  label: "Piocher autant de cartes que de blessures",
  event: "combatDamagePlayer",
  condition: () => false,
  resolve: ({ state, controller, event }) => void drawCards(state, controller, event.amount ?? 0),
});

defineCard("Shinestriker", {
  complete: true,
  triggered: [
    {
      label: "Arrive : une carte par couleur parmi tes permanents",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const n = new Set(battlefieldOf(state, controller).flatMap((i) => cardData(db, i).colors)).size;
        if (n) drawCards(state, controller, n);
      },
    },
  ],
});

defineCard("Shroudstomper", {
  complete: true,
  triggered: (["etb", "attacks"] as const).map(
    (event): TriggeredAbility => ({
      label: "Chaque adversaire perd 2 PV ; tu gagnes 2 PV et pioches",
      event,
      condition: self,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 2);
        gainLife(state, controller, 2);
        drawCards(state, controller, 1);
      },
    }),
  ),
});

ownCard("Bramble Familiar // Fetch Quest", {
  complete: true,
  spell: {
    targets: [],
    summary: "Raton 2/2. Aventure Fetch Quest {5}{G}{G} : meuler sept, mettre une créature, un enchantement ou un terrain parmi elles en jeu.",
    alt: [
      {
        key: "adventure",
        adventure: true,
        label: "Aventure : Fetch Quest {5}{G}{G}",
        cost: "{5}{G}{G}",
        targets: [],
        resolve: ({ db, state, controller }) => {
          const milled = mill(state, controller, 7).filter((i) => {
            const c = cardData(db, state.cards[i]);
            return state.cards[i].zone === "graveyard" && (isCreature(c) || isEnchantment(c) || isLand(c));
          });
          choose(state, controller, "Fetch Quest : quelle carte mettre sur le champ de bataille ?", milled, 1, 1, "asFetch");
        },
      },
    ],
    resolve: () => undefined,
  },
  activated: [
    { label: "{T} : ajouter {G}", isMana: true, cost: { tap: true }, resolve: ({ state, controller }) => void state.players[controller].manaPool.G++ },
    {
      label: "{1}{G}, {T}, défausser une carte : retourne en main",
      cost: { mana: "{1}{G}", tap: true, discard: 1 },
      resolve: ({ state, source }) => {
        if (source && alive(state, source.iid)) moveCard(state, source.iid, "hand");
      },
    },
  ],
});
defineChoice("asFetch", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") putOnto(db, state, iid, player);
});

defineCard("Tyrant of Discord", {
  complete: true,
  triggered: [
    {
      label: "Arrive : un adversaire sacrifie des permanents au hasard",
      event: "etb",
      condition: self,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        for (;;) {
          const perms = battlefieldOf(state, t.player);
          if (!perms.length) return;
          const pick = perms[Math.floor(random(state) * perms.length)];
          const land = isLand(cardData(db, pick));
          sacrifice(state, pick.iid);
          if (land || state.cards[pick.iid]?.zone === "battlefield") return;
        }
      },
    },
  ],
});

defineCard("Maelstrom Wanderer", {
  complete: true, // double cascade : events.ts
  statics: [{ label: "Tes créatures ont la célérité", appliesTo: (db, _s, me, o) => mine(me, o) && isCreature(cardData(db, o)), keywords: ["Haste"] }],
});

defineCard("Sunderflock", {
  complete: true,
  selfReduction: (db, state, player) => Math.max(0, ...battlefieldOf(state, player).filter((i) => isElemental(db, state, i)).map((i) => cardData(db, i).cmc)),
  triggered: [
    {
      label: "Arrive (lancée) : les créatures non-Élémentaux retournent en main",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.wasCast,
      resolve: ({ db, state }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && isCreature(cardData(db, c)) && !isElemental(db, state, c)) moveCard(state, iid, "hand");
        }
      },
    },
  ],
});

defineCard("Twinflame Travelers", { complete: true }); // déclenchements doublés : events.ts
defineCard("Yarok, the Desecrated", { complete: true }); // déclenchements doublés : events.ts

const VERNAL = tokenDef("Elemental", "Token Creature — Elemental", 0, 0, ["G", "W"], [], "This token's power and toughness are each equal to the number of creatures you control.");
defineCard("Vernal Sovereign", {
  complete: true,
  triggered: (["etb", "attacks"] as const).map(
    (event): TriggeredAbility => ({ label: "Un jeton Élémental aussi grand que ton armée", event, condition: self, resolve: ({ state, controller }) => void make(state, controller, VERNAL) }),
  ),
});
const creatureCount = (db: CardDb, state: GameState, me: CardInstance) => creatures(db, state, me.controller).length;
defineCard("Elemental", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre de tes créatures",
      appliesTo: (db, _s, me, o) => o.iid === me.iid && /power and toughness are each equal to the number of creatures you control/.test(cardData(db, me).oracleText),
      power: creatureCount,
      toughness: creatureCount,
    },
  ],
});

defineCard("Greenwarden of Murasa", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux reprendre une carte de ton cimetière",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => choose(state, controller, "Greenwarden : reprendre une carte ? (aucune = non)", [...state.players[controller].graveyard], 0, 1, "asReturn"),
    },
    {
      label: "Meurt : tu peux l'exiler pour reprendre une carte",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") askYesNo(state, controller, "Exiler Greenwarden of Murasa pour reprendre une carte de ton cimetière ?", "asWarden", { iid: source.iid });
      },
    },
  ],
});
defineChoice("asWarden", (_db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (!answer.yes || c?.zone !== "graveyard") return;
  moveCard(state, c.iid, "exile");
  choose(state, player, "Greenwarden : quelle carte reprendre ?", [...state.players[player].graveyard], 1, 1, "asReturn");
});
defineChoice("asReturn", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") {
    log(state, `${playerName(state, player)} reprend ${state.cards[iid].name}.`);
    moveCard(state, iid, "hand");
  }
});

defineCard("Risen Reef", {
  complete: true,
  triggered: [
    {
      label: "Un Élémental arrive : regarde le dessus (terrain en jeu engagé, sinon en main)",
      event: "etb",
      condition: yourElementalEnters(false),
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        if (isLand(cardData(db, state.cards[top]))) askYesNo(state, controller, `Risen Reef : mettre ${state.cards[top].name} sur le champ de bataille engagé ? (Non : en main)`, "asReef", { iid: top });
        else moveCard(state, top, "hand");
      },
    },
  ],
});
defineChoice("asReef", (db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "library") return;
  if (!answer.yes) return moveCard(state, c.iid, "hand");
  putOnto(db, state, c.iid, player);
  const land = alive(state, c.iid);
  if (land) land.tapped = true;
});

ownCard("Incandescent Soulstoke", {
  complete: true,
  statics: [{ label: "Les autres Élémentaux ont +1/+1", appliesTo: (db, state, me, o) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)) && isElemental(db, state, o), power: 1, toughness: 1 }],
  activated: [
    {
      label: "{1}{R}, {T} : un Élémental de la main en jeu (célérité, sacrifié à la fin)",
      cost: { mana: "{1}{R}", tap: true },
      resolve: ({ db, state, controller }) => {
        const opts = state.players[controller].hand.filter((i) => isCreature(cardData(db, state.cards[i])) && isElemental(db, state, state.cards[i]));
        choose(state, controller, "Soulstoke : quel Élémental mettre en jeu ? (aucun = non)", opts, 0, 1, "asSoulstoke");
      },
    },
  ],
});
defineChoice("asSoulstoke", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  putOnto(db, state, iid, player);
  const c = alive(state, iid);
  if (!c) return;
  grantUntilEndOfTurn(state, iid, "Haste");
  c.sacrificeAtEnd = true;
});

defineCard("Cavalier of Gales", {
  complete: true,
  triggered: [
    {
      label: "Arrive : piocher trois, remettre deux cartes sur le dessus",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 3);
        const hand = [...state.players[controller].hand];
        const k = Math.min(2, hand.length);
        if (k) choose(state, controller, "Cavalier of Gales : deux cartes à remettre sur le dessus.", hand, k, k, "asGales");
      },
    },
    {
      label: "Meurt : mélangé dans la bibliothèque, puis regard 2",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller, source }) => {
        const c = source && state.cards[source.iid];
        if (c?.zone === "graveyard") {
          moveCard(state, c.iid, "library");
          shuffle(state, state.players[c.owner].library);
        }
        scry(state, controller, 2);
      },
    },
  ],
});
defineChoice("asGales", (_db, state, player, answer) => {
  const picked = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const i of picked) moveCard(state, i, "library", "top");
  orderCards(state, player, picked, "top");
});

defineCard("Liege of the Tangle", {
  complete: true, // terrains éveillés : characteristics.ts
  triggered: [
    {
      label: "Blessures de combat à un joueur : éveiller des terrains (8/8)",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const lands = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Liege of the Tangle : quels terrains éveiller ?", lands, 0, lands.length, "asAwaken");
      },
    },
  ],
});
defineChoice("asAwaken", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (alive(state, i)) addCounters(state, i, "awakening", 1);
});

// Titan of Industry : deux modes différents choisis à l'arrivée.
const TITAN_MODES = ["Détruire un artefact ou un enchantement", "Un joueur gagne 5 PV", "Un jeton Guerrier Rhinocéros 4/4", "Un marqueur bouclier sur une de tes créatures"];
const RHINO = tokenDef("Rhino Warrior", "Token Creature — Rhino Warrior", 4, 4, ["G"]);
function titanAsk(state: GameState, player: number, picked: number[]) {
  const left = TITAN_MODES.map((_, i) => i).filter((i) => !picked.includes(i));
  ask(state, { kind: "chooseMode", player, prompt: `Titan of Industry : mode ${picked.length + 1} sur 2`, modes: left.map((i) => TITAN_MODES[i]), key: "asTitan", data: { picked, left } });
}
defineChoice("asTitan", (db, state, player, answer, data) => {
  const picked = [...(data.picked as number[]), (data.left as number[])[answer.mode ?? 0]];
  if (picked.length < 2) return titanAsk(state, player, picked);
  for (const m of picked.sort()) {
    if (m === 0) {
      const opts = state.battlefield.filter((i) => isArtifact(cardData(db, state.cards[i])) || isEnchantment(cardData(db, state.cards[i])));
      choose(state, player, "Titan : détruire quoi ?", opts, 1, 1, "asTitanDestroy");
    } else if (m === 1) {
      const alivePlayers = state.players.filter((p) => !p.lost);
      ask(state, { kind: "chooseMode", player, prompt: "Titan : qui gagne 5 PV ?", modes: alivePlayers.map((p) => p.name), key: "asTitanLife", data: { ids: alivePlayers.map((p) => p.id) } });
    } else if (m === 2) make(state, player, RHINO);
    else choose(state, player, "Titan : marqueur bouclier sur quelle créature ?", creatures(db, state, player).map((i) => i.iid), 1, 1, "asTitanShield");
  }
});
defineChoice("asTitanDestroy", (db, state, _p, answer) => {
  if (answer.iids?.[0]) destroy(state, db, answer.iids[0]);
});
defineChoice("asTitanLife", (_db, state, _p, answer, data) => void gainLife(state, (data.ids as number[])[answer.mode ?? 0], 5));
defineChoice("asTitanShield", (_db, state, _p, answer) => {
  if (answer.iids?.[0]) addCounters(state, answer.iids[0], "shield", 1);
});
defineCard("Titan of Industry", {
  complete: true,
  triggered: [{ label: "Arrive : choisis deux modes", event: "etb", condition: self, resolve: ({ state, controller }) => titanAsk(state, controller, []) }],
});

defineCard("Temur Battlecrier", {
  complete: true,
  costReductions: [
    {
      label: "Pendant ton tour, {1} de moins par créature de force 4 ou plus",
      amount: (db, state, me, s) => (s.controller === me.controller && isActive(state, me.controller) ? creatures(db, state, me.controller).filter((i) => power(db, state, i) >= 4).length : 0),
    },
  ],
});
