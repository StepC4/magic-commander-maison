// Sideboard de la liste « Ashling, the Limitless » (ajout du 2026-12-22).
// Règles ajoutées au moteur : mana de Jegantha qui ne paie pas le générique (costs.ts, lands.ts : "nogeneric"),
// Tornado Elemental (combat.ts : répartir comme s'il n'était pas bloqué).
import type { GameEvent } from "../cardScripts.ts";
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type SpellScript } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isCreature, isLand, power, toughness } from "../characteristics.ts";
import { grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { askYesNo, autoPay, castWithoutPaying } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, gainLife, log, moveCard, opponents, playerName, sacrifice, shuffle } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, choose, self, spell, targetCard } from "./lib/base.ts";
import { copyTokens } from "./lib/actions.ts";
import { convoke, putOnto } from "./lib/keywords.ts";
import { evokeSacrifice } from "./animar.ts";
import { viaChoice, notSource } from "./lib/abilityTargets.ts";

/** Carte dont les capacités activées remplacent celles reconnues automatiquement. */
const ownCard = (name: string, s: Parameters<typeof defineCard>[1]) => defineCard(name, { ...s, replaceActivated: true } as Parameters<typeof defineCard>[1]);
const isElemental = (db: CardDb, state: GameState, i: CardInstance) => hasCreatureType(db, state, i, "Elemental");
const mine = (me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield";
const creatures = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i)));
const evoke = (cost: string, summary: string): SpellScript => ({ targets: [], summary, alt: [{ key: "evoke", label: `Évocation ${cost}`, cost, targets: [] }], resolve: () => undefined });
const otherElementals = (label: string, extra: { power?: number; keywords?: string[] }) => ({
  label,
  appliesTo: (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)) && isElemental(db, state, o),
  ...extra,
});

/** Regarde les quatre cartes du dessus : jusqu'à une (filtrée) en main, le reste au-dessous au hasard. */
function lookFour(state: GameState, player: number, filter: (i: CardInstance) => boolean, mustTake: boolean, label: string) {
  const top = state.players[player].library.slice(0, 4);
  if (!top.length) return;
  const opts = top.filter((i) => filter(state.cards[i]));
  if (!opts.length) return bottomRandom(state, top);
  choose(state, player, `${label} (vu : ${top.map((i) => state.cards[i].name).join(", ")})`, opts, mustTake ? 1 : 0, 1, "asLook", { top, reveal: !mustTake });
}
function bottomRandom(state: GameState, iids: string[]) {
  const rest = [...iids];
  shuffle(state, rest);
  for (const i of rest) if (state.cards[i]?.zone === "library") moveCard(state, i, "library", "bottom");
}
defineChoice("asLook", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") {
    log(state, `${playerName(state, player)} ${data.reveal ? `révèle ${state.cards[iid].name} et la prend` : "prend une carte"} en main.`);
    moveCard(state, iid, "hand");
  }
  bottomRandom(state, (data.top as string[]).filter((i) => i !== iid));
});

// ───────────────────────── Évocation ─────────────────────────

defineCard("Aethersnipe", {
  complete: true,
  spell: evoke("{1}{U}{U}", "Élémental 4/4 ; renvoie un permanent non-terrain ; évocation {1}{U}{U}."),
  triggered: [
    {
      label: "Arrive : un permanent non-terrain retourne en main",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) moveCard(state, t.iid, "hand");
      },
    },
    evokeSacrifice,
  ],
});

defineCard("Ingot Chewer", {
  complete: true,
  spell: evoke("{R}", "Élémental 3/3 ; détruit un artefact ; évocation {R}."),
  triggered: [
    {
      label: "Arrive : détruire un artefact",
      event: "etb",
      condition: self,
      targets: [{ kind: "artifact", label: "Cible : un artefact" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
    evokeSacrifice,
  ],
});

defineCard("Night Incarnate", {
  complete: true,
  spell: evoke("{3}{B}", "Élémental 3/4 contact mortel ; évocation {3}{B}."),
  triggered: [
    evokeSacrifice,
    {
      label: "Quitte le champ de bataille : toutes les créatures -3/-3",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state }) => {
        for (const iid of [...state.battlefield]) if (isCreature(cardData(db, state.cards[iid]))) pump(state, iid, -3, -3);
      },
    },
  ],
});

defineCard("Vesperlark", {
  complete: true,
  spell: evoke("{1}{W}", "Élémental 2/1 volant ; évocation {1}{W}."),
  triggered: [
    evokeSacrifice,
    {
      label: "Quitte le champ de bataille : une créature de force 1 ou moins revient du cimetière",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : carte de créature de force 1 ou moins", where: (state, db, iid) => { const c = cardData(db, state.cards[iid]); return isCreature(c) && (parseInt(c.power ?? "0", 10) || 0) <= 1; } }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (t && state.cards[t]?.zone === "graveyard") putOnto(db, state, t, controller);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

ownCard("Ashling the Pilgrim", {
  complete: true,
  activated: [
    {
      label: "{1}{R} : marqueur +1/+1 (la troisième fois, explose)",
      cost: { mana: "{1}{R}" },
      resolve: ({ db, state, source }) => {
        if (!source) return;
        const me = alive(state, source.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 1);
        const inst = state.cards[source.iid];
        if (!inst) return;
        const n = (inst.activations.pilgrim = (inst.activations.pilgrim ?? 0) + 1);
        if (n !== 3) return;
        const dmg = me?.counters["+1/+1"] ?? source.counters["+1/+1"] ?? 0;
        if (me) delete me.counters["+1/+1"];
        for (const iid of [...state.battlefield]) if (isCreature(cardData(db, state.cards[iid]))) dealDamage(state, db, me ?? source, { kind: "card", iid }, dmg);
        for (const p of state.players.filter((q) => !q.lost)) dealDamage(state, db, me ?? source, { kind: "player", player: p.id }, dmg);
      },
    },
  ],
});

ownCard("Creeping Trailblazer", {
  complete: true,
  statics: [otherElementals("Les autres Élémentaux ont +1/+0", { power: 1 })],
  activated: [
    {
      label: "{2}{R}{G} : +1/+1 par Élémental",
      cost: { mana: "{2}{R}{G}" },
      resolve: ({ db, state, controller, source }) => {
        const n = battlefieldOf(state, controller).filter((i) => isElemental(db, state, i)).length;
        if (source && alive(state, source.iid)) pump(state, source.iid, n, n);
      },
    },
  ],
});

defineCard("Doomgape", {
  complete: true,
  triggered: [
    {
      label: "Entretien : sacrifier une créature, gagner son endurance",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => choose(state, controller, "Doomgape : quelle créature sacrifier ?", creatures(db, state, controller).map((i) => i.iid), 1, 1, "asDoomgape"),
    },
  ],
});
defineChoice("asDoomgape", (db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  const t = toughness(db, state, c);
  sacrifice(state, c.iid);
  if (t > 0) gainLife(state, player, t);
});

defineCard("Eclipsed Flamekin", {
  complete: true,
  triggered: [
    {
      label: "Arrive : un Élémental, une Île ou une Montagne parmi les quatre du dessus",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        lookFour(state, controller, (i) => isElemental(db, state, i) || /\b(Island|Mountain)\b/.test(cardData(db, i).typeLine), false, "Eclipsed Flamekin : quelle carte prendre ?"),
    },
  ],
});

defineCard("Interdisciplinary Mascot", {
  complete: true, // parade : reconnue par le moteur
  activated: [convoke],
  triggered: [{ label: "Arrive : une des quatre cartes du dessus en main", event: "etb", condition: self, resolve: ({ db, state, controller }) => lookFour(state, controller, () => true, true, "Mascot : quelle carte prendre ?") }],
});

defineCard("Enraged Flamecaster", {
  complete: true,
  triggered: [
    {
      label: "Sort de valeur 4 ou plus : 2 blessures à chaque adversaire",
      event: "cast",
      condition: (db, state, me, e) => {
        const s = e.iid ? state.cards[e.iid] : undefined;
        if (!s || e.player !== me.controller) return false;
        const c = cardData(db, s);
        return c.cmc + (c.manaCost.split("{X}").length - 1) * (s.castX ?? 0) >= 4;
      },
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 2);
      },
    },
  ],
});

defineCard("Goblin Anarchomancer", {
  complete: true,
  costReductions: [{ label: "Tes sorts rouges ou verts coûtent {1} de moins", amount: (db, _s, me, s) => (s.controller === me.controller && cardData(db, s).colors.some((c) => c === "R" || c === "G") ? 1 : 0) }],
});

ownCard("Horde of Notions", {
  complete: true,
  activated: [
    {
      label: "{W}{U}{B}{R}{G} : jouer un Élémental de ton cimetière sans payer",
      cost: { mana: "{W}{U}{B}{R}{G}" },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte Élémental", where: (state, db, iid) => isElemental(db, state, state.cards[iid]) }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (!t || state.cards[t]?.zone !== "graveyard") return;
        if (!isLand(cardData(db, state.cards[t]))) return void castWithoutPaying(db, state, controller, t);
        const p = state.players[controller];
        if (state.activePlayer === controller && p.landsPlayed < 1) {
          p.landsPlayed++;
          putOnto(db, state, t, controller);
        }
      },
    },
  ],
});

ownCard("Jegantha, the Wellspring", {
  complete: true, // compagnon : la zone « hors partie » n'existe pas dans l'application
  activated: [
    {
      label: "{T} : ajouter {W}{U}{B}{R}{G} (pas pour le mana générique)",
      isMana: true,
      cost: { tap: true },
      resolve: ({ state, controller }) => {
        for (const color of ["W", "U", "B", "R", "G"] as ManaColor[]) state.players[controller].restricted.push({ color, n: 1, only: "nogeneric" });
      },
    },
  ],
});

const graveCount = (_db: CardDb, state: GameState) => state.players.reduce((n, p) => n + p.graveyard.length, 0);
defineCard("Lord of Extinction", {
  complete: true,
  statics: [{ label: "Force et endurance : cartes dans tous les cimetières", appliesTo: (_db, _s, me, o) => o.iid === me.iid, power: graveCount, toughness: graveCount }],
});

defineCard("Phytotitan", {
  complete: true,
  triggered: [
    {
      label: "Meurt : reviendra engagé à ton prochain entretien",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, source }) => {
        const c = source && state.cards[source.iid];
        if (c?.zone === "graveyard") c.counters.regrowth = 1;
      },
    },
    {
      label: "Entretien : revient du cimetière, engagé",
      event: "upkeep",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => me.zone === "graveyard" && e.player === me.owner && (me.counters.regrowth ?? 0) > 0,
      resolve: ({ db, state, source }) => {
        const c = source && state.cards[source.iid];
        if (c?.zone !== "graveyard" || !c.counters.regrowth) return;
        putOnto(db, state, c.iid, c.owner);
        const back = alive(state, c.iid);
        if (back) back.tapped = true;
      },
    },
  ],
});

defineCard("Pillar of Origins", { complete: true, etb: { chooseType: true } }); // mana réservé : game/lands.ts

defineCard("Redoubled Stormsinger", {
  complete: true,
  triggered: [
    {
      label: "Attaque : copie attaquante des jetons de créature arrivés ce tour",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        for (const t of creatures(db, state, controller).filter((i) => i.isToken && i.enteredTurn === state.turn)) {
          for (const iid of copyTokens(db, state, controller, t, 1)) {
            const c = state.cards[iid];
            if (!c) continue;
            c.tapped = true;
            c.sacrificeAtEnd = true;
            if (state.combat && event.defender !== undefined) state.combat.attacks.push({ attacker: iid, defender: event.defender });
          }
        }
      },
    },
  ],
});

defineCard("Rimekin Recluse", {
  complete: true,
  triggered: [
    {
      label: "Arrive : jusqu'à une autre créature retourne en main",
      event: "etb",
      condition: self,
      anyTargets: { spec: notSource({ kind: "creature", label: "Cible : une autre créature" }), prompt: "Rimekin Recluse : quelle créature renvoyer ? (aucune = non)", max: 1 },
      resolve: viaChoice("asRecluse"),
    },
  ],
});
defineChoice("asRecluse", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) moveCard(state, t.iid, "hand");
});

ownCard("Rumbleweed", {
  complete: true,
  selfReduction: (db, state, player) => state.players[player].graveyard.filter((i) => isLand(cardData(db, state.cards[i]))).length,
  triggered: [
    {
      label: "Arrive : tes autres créatures +3/+3 et piétinement",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        for (const c of creatures(db, state, controller).filter((i) => i.iid !== source?.iid)) {
          pump(state, c.iid, 3, 3);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
      },
    },
  ],
});

defineCard("Silverglade Elemental", {
  complete: true,
  triggered: [{ label: "Arrive : chercher une Forêt", event: "etb", condition: self, resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /\bForest\b/.test(c.typeLine), { to: "battlefield", prompt: "Silverglade : une Forêt ? (aucune = non)" }) }],
});

ownCard("Smelt-Ward Ignus", {
  complete: true,
  activated: [
    {
      label: "{2}{R}, sacrifier : prendre le contrôle d'une créature (force ≤ 3) jusqu'à la fin du tour",
      sorcery: true,
      cost: { mana: "{2}{R}", sacrificeSelf: true },
      targets: [{ kind: "creature", label: "Cible : créature de force 3 ou moins", where: (state, db, iid) => power(db, state, state.cards[iid]) <= 3 }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        if (t.controller !== controller) {
          t.eotControl ??= t.controller;
          t.controller = controller;
          log(state, `${playerName(state, controller)} prend le contrôle de ${t.name} jusqu'à la fin du tour.`);
        }
        t.tapped = false;
        grantUntilEndOfTurn(state, t.iid, "Haste");
      },
    },
  ],
});

defineCard("Soul of the Harvest", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature non-jeton arrive : tu peux piocher",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && !c.isToken && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller }) => askYesNo(state, controller, "Soul of the Harvest : piocher une carte ?", "asHarvest", {}),
    },
  ],
});
defineChoice("asHarvest", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

const beholds = (db: CardDb, state: GameState, player: number, except: string) =>
  battlefieldOf(state, player).some((i) => isElemental(db, state, i)) || state.players[player].hand.some((i) => i !== except && isElemental(db, state, state.cards[i]));

ownCard("Soulbright Seeker", {
  complete: true,
  spell: {
    targets: [],
    baseCost: "{2}{R}",
    summary: "Coût supplémentaire : apercevoir un Élémental ou payer {2}.",
    alt: [{ key: "behold", label: "Apercevoir un Élémental {R}", cost: "{R}", targets: [], available: (db, state, player, inst) => beholds(db, state, player, inst.iid) }],
    resolve: () => undefined,
  },
  activated: [
    {
      label: "{R} : une de tes créatures gagne le piétinement (3e fois : {R}{R}{R}{R})",
      cost: { mana: "{R}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Trample");
        const inst = source && state.cards[source.iid];
        if (inst && (inst.activations.seeker = (inst.activations.seeker ?? 0) + 1) === 3) state.players[controller].manaPool.R += 4;
      },
    },
  ],
});

defineCard("Supreme Exemplar", {
  complete: true,
  triggered: [
    {
      label: "Champion d'un Élémental : exiler un autre Élémental, sinon sacrifier",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source || !alive(state, source.iid)) return;
        const opts = battlefieldOf(state, controller).filter((i) => i.iid !== source.iid && isElemental(db, state, i)).map((i) => i.iid);
        if (!opts.length) return sacrifice(state, source.iid);
        choose(state, controller, "Supreme Exemplar : quel Élémental exiler ? (aucun = il est sacrifié)", opts, 0, 1, "asChampion", { src: source.iid });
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

defineCard("Thicket Crasher", { complete: true, statics: [otherElementals("Les autres Élémentaux ont le piétinement", { keywords: ["Trample"] })] });

defineCard("Tornado Elemental", {
  complete: true,
  triggered: [
    {
      label: "Arrive : 6 blessures à chaque créature avec le vol",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (isCreature(cardData(db, c)) && hasKeyword(db, state, c, "Flying")) dealDamage(state, db, source ?? null, { kind: "card", iid }, 6);
        }
      },
    },
    {
      label: "Bloqué : blessures de combat comme s'il n'était pas bloqué ?",
      event: "blocks",
      condition: (_db, state, me, e) => e.target === me.iid && state.combat?.blocks.find((b) => b.attacker === me.iid)?.blocker === e.iid,
      resolve: ({ state, controller, source }) => {
        if (source) askYesNo(state, controller, "Tornado Elemental : assigner les blessures comme s'il n'était pas bloqué ?", "asTornado", { iid: source.iid });
      },
    },
  ],
});
defineChoice("asTornado", (_db, state, _p, answer, data) => {
  if (answer.yes && alive(state, data.iid as string)) grantUntilEndOfTurn(state, data.iid as string, "AsUnblocked");
});

// ───────────────────────── Sorts, enchantements, artefacts, terrains ─────────────────────────

spell("Fling", {
  targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, i) => isCreature(cardData(db, i)) },
  summary: "Sacrifie une créature : blessures égales à sa force.",
  resolve: ({ db, state, targets, item }) => {
    const n = ((item.data?.costPower as number[] | undefined) ?? [])[0] ?? 0;
    const me = item.iid ? state.cards[item.iid] : null;
    if (targets[0]) dealDamage(state, db, me ?? null, targets[0], n);
  },
});

defineCard("Riveteers Ascendancy", {
  complete: true,
  triggered: [
    {
      label: "Tu sacrifies une créature : tu peux en ramener une de valeur inférieure",
      event: "sacrificed",
      condition: (db, state, me, e) => e.player === me.controller && !!e.snapshot && isCreature(cardData(db, e.snapshot)) && me.activations.ascendancy !== state.turn,
      anyTargets: {
        spec: { kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière, de valeur inférieure" },
        specFor: (item) => {
          const snap = ((item.data?.event as GameEvent | undefined))?.snapshot;
          return { kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière, de valeur inférieure", where: (s, d, iid) => !!snap && isCreature(cardData(d, s.cards[iid])) && cardData(d, s.cards[iid]).cmc < cardData(d, snap).cmc };
        },
        prompt: "Riveteers Ascendancy : quelle créature ramener ? (aucune = non)",
        max: 1,
      },
      resolve: (ctx) => {
        const { state, source, event } = ctx;
        if (!source || !event.snapshot || state.cards[source.iid]?.activations.ascendancy === state.turn) return;
        viaChoice("asAscend", () => ({ src: source.iid }))(ctx);
      },
    },
  ],
});
defineChoice("asAscend", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "graveyard") return;
  const me = alive(state, data.src as string);
  if (me) me.activations.ascendancy = state.turn;
  putOnto(db, state, iid, player);
  const c = alive(state, iid);
  if (c) c.tapped = true;
});

defineCard("Robe of Mirrors", { complete: true, statics: [{ label: "La créature enchantée a le linceul", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Shroud"] }] });

const bounceUnless = (label: string, mana: string): ActivatedAbility => ({
  label,
  cost: { mana, tap: true },
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) askYesNo(state, t.controller, `Crystal Shard : payer {1} pour que ${t.name} reste ?`, "asShard", { iid: t.iid });
  },
});
ownCard("Crystal Shard", { complete: true, activated: [bounceUnless("{3}, {T} : renvoyer une créature (sauf {1})", "{3}"), bounceUnless("{U}, {T} : renvoyer une créature (sauf {1})", "{U}")] });
defineChoice("asShard", (db, state, player, answer, data) => {
  const t = alive(state, data.iid as string);
  if (!t) return;
  if (answer.yes && autoPay(db, state, player, "{1}")) return;
  moveCard(state, t.iid, "hand");
});

ownCard("Command Beacon", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : ton commandant va dans ta main",
      cost: { tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => {
        const cmd = [...state.players[controller].command];
        if (cmd.length === 1) moveCard(state, cmd[0], "hand");
        else if (cmd.length) choose(state, controller, "Command Beacon : quel commandant prendre ?", cmd, 1, 1, "asBeacon");
      },
    },
  ],
});
defineChoice("asBeacon", (_db, state, _p, answer) => {
  const i = answer.iids?.[0];
  if (i && state.cards[i]?.zone === "command") moveCard(state, i, "hand");
});
