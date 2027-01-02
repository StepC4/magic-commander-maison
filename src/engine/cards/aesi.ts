// Cartes du deck « Aesi, Tyrant of Gyre Strait » (bracket 3, Archidekt) : terrains, atterrissage (landfall), ramp Simic.
// Règles ajoutées au moteur : Murkfiend Liege (dégagement des créatures vertes/bleues pendant l'étape de dégagement des
// autres joueurs : game/turns.ts), Druid Class (terrain supplémentaire seulement au niveau 2 : game/lands.ts ; terrain
// créature « force et endurance = nombre de terrains » : CardInstance.landsPT, characteristics.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasLandType, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isSorcery } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, landFilter, pump, searchLibrary } from "../effects.ts";
import { askYesNo, counterItem } from "../game.ts";
import { addCounters, destroy, drawCards, gainLife, log, mill, moveCard, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, make, self, spell, targetCard, targetOptions } from "./lib/base.ts";
import { counterUnlessPays, modalSpell, targetSpellItem, type Mode } from "./lib/common.ts";
import { equip, levelUp, classLevel, putOnto, unearth } from "./lib/keywords.ts";
import { reanimate } from "./lib/zones.ts";
import { scry } from "./lib/library.ts";
import { viaChoice, emitReflexive, reflexiveTrigger } from "./lib/abilityTargets.ts";

const yourLandfall: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;
const lands = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isLand(cardData(db, i)));
const landCount = (db: CardDb, state: GameState, me: CardInstance) => lands(db, state, me.controller).length;
const onSelf = (_db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => o.iid === me.iid;
const landfall = (label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility => ({ label: `Atterrissage : ${label}`, event: "landfall", condition: yourLandfall, targets, resolve });
const mayDo = (key: string) => (state: GameState, player: number, prompt: string, data: Record<string, unknown> = {}) => askYesNo(state, player, prompt, key, data);

const ILLUSION = tokenDef("Illusion", "Token Creature — Illusion", 1, 1, ["U"], ["Flying"], "Flying");
const ELEMENTAL_2 = tokenDef("Elemental", "Token Creature — Elemental", 2, 2, ["G"]);
const BEAST_4 = tokenDef("Beast", "Token Creature — Beast", 4, 4, ["G"]);
const TREEFOLK = tokenDef("Treefolk", "Token Creature — Treefolk", 0, 0, ["G"], ["Reach"], "Reach\nThis token's power and toughness are each equal to the number of lands you control.");
const ELEMENTAL_X = tokenDef("Elemental", "Token Creature — Elemental", 0, 0, ["G"]);

const isBasicSearch = landFilter("basic land");
/** Cherche jusqu'à n terrains de base et les met sur le champ de bataille engagés. */
function basicsTapped(db: CardDb, state: GameState, player: number, n: number, source: string) {
  searchLibrary(db, state, player, isBasicSearch, { to: "battlefield", tapped: true, max: n, prompt: `${source} : choisis jusqu'à ${n} terrain${n > 1 ? "s" : ""} de base.` });
}

/** Met des terrains de la main sur le champ de bataille (choix du joueur) : data.tapped, data.then (clé de suite). */
defineChoice("aesiLandsFromHand", (db, state, player, answer, data) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    putOnto(db, state, iid, player);
    if (data.tapped) state.cards[iid].tapped = true;
  }
});
function landsFromHand(db: CardDb, state: GameState, player: number, max: number, tapped: boolean, source: string) {
  const options = state.players[player].hand.filter((i) => isLand(cardData(db, state.cards[i])));
  if (options.length) ask(state, { kind: "choosePermanents", player, prompt: `${source} : quels terrains mettre sur le champ de bataille${tapped ? " engagés" : ""} ?`, options, min: 0, max: Math.min(max, options.length), key: "aesiLandsFromHand", data: { tapped } });
}

// ───────────────────────── Commandant ─────────────────────────

defineChoice("aesiDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});
defineCard("Aesi, Tyrant of Gyre Strait", {
  complete: true, // « terrain supplémentaire par tour » : game/lands.ts (landLimit)
  triggered: [landfall("tu peux piocher une carte", ({ state, controller }) => mayDo("aesiDraw")(state, controller, "Aesi : piocher une carte ?"))],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Meloku the Clouded Mirror", {
  complete: true,
  activated: [
    {
      label: "{1}, renvoyer un terrain dans ta main : un Illusion 1/1 bleu volant",
      cost: { mana: "{1}", sacrifice: { n: 1, label: "un terrain à renvoyer dans ta main", toHand: true, filter: (db, _s, inst) => isLand(cardData(db, inst)) } },
      resolve: ({ state, controller }) => void make(state, controller, ILLUSION),
    },
  ],
});

defineCard("Jaddi Offshoot", {
  complete: true,
  triggered: [landfall("tu gagnes 1 PV", ({ state, controller }) => gainLife(state, controller, 1))],
});

defineCard("Territorial Scythecat", {
  complete: true,
  triggered: [landfall("un marqueur +1/+1 sur Territorial Scythecat", ({ state, source }) => source && alive(state, source.iid) && addCounters(state, source.iid, "+1/+1", 1))],
});

defineCard("Vinelasher Kudzu", {
  complete: true,
  triggered: [landfall("un marqueur +1/+1 sur Vinelasher Kudzu", ({ state, source }) => source && alive(state, source.iid) && addCounters(state, source.iid, "+1/+1", 1))],
});

defineCard("Oran-Rief Hydra", {
  complete: true,
  triggered: [
    landfall("un marqueur +1/+1 (deux si le terrain est une Forêt)", ({ db, state, source, event }) => {
      if (!source || !alive(state, source.iid)) return;
      const land = event.iid ? state.cards[event.iid] : undefined;
      addCounters(state, source.iid, "+1/+1", land && hasLandType(db, state, land, "Forest") ? 2 : 1);
    }),
  ],
});

defineCard("Rampaging Baloths", {
  complete: true,
  triggered: [landfall("un jeton Bête 4/4 vert", ({ state, controller }) => void make(state, controller, BEAST_4))],
});

defineCard("Grappling Kraken", {
  complete: true,
  triggered: [
    landfall(
      "engager une créature d'un adversaire et y mettre un marqueur d'étourdissement",
      ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.tapped = true;
        addCounters(state, t.iid, "stun", 1);
        log(state, `${t.name} est engagé et étourdi.`);
      },
      [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
    ),
  ],
});

defineCard("Kazandu Mammoth // Kazandu Valley", {
  complete: true, // face arrière (terrain) : gérée par le moteur
  triggered: [
    {
      label: "Atterrissage : +2/+2 jusqu'à la fin du tour",
      event: "landfall",
      condition: (_db, _s, me, e) => e.player === me.controller && !me.backFace,
      resolve: ({ state, source }) => void (source && pump(state, source.iid, 2, 2)),
    },
  ],
});

defineCard("Springbloom Druid", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux sacrifier un terrain pour chercher deux terrains de base",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        if (lands(db, state, controller).length) askYesNo(state, controller, "Springbloom Druid : sacrifier un terrain pour chercher deux terrains de base ?", "aesiSpringbloom", {});
      },
    },
  ],
});
defineChoice("aesiSpringbloom", (db, state, player, answer) => {
  if (!answer.yes) return;
  choose(state, player, "Springbloom Druid : quel terrain sacrifier ?", lands(db, state, player).map((i) => i.iid), 1, 1, "aesiSpringbloomSac");
});
defineChoice("aesiSpringbloomSac", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!alive(state, iid)) return;
  sacrifice(state, iid!);
  basicsTapped(db, state, player, 2, "Springbloom Druid");
});

defineCard("Lumra, Bellow of the Woods", {
  complete: true,
  statics: [{ label: "Force et endurance égales au nombre de terrains que tu contrôles", appliesTo: onSelf, power: landCount, toughness: landCount }],
  triggered: [
    {
      label: "Arrive : meuler quatre cartes, puis tous les terrains de ton cimetière reviennent engagés",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        mill(state, controller, 4);
        for (const iid of [...state.players[controller].graveyard]) if (isLand(cardData(db, state.cards[iid]))) reanimate(db, state, iid, controller, { tapped: true });
      },
    },
  ],
});

// Budoka Gardener : carte à retournement (flip). Face avant = nom complet, face arrière = Dokai (garde la capacité de la face avant).
const budokaLand: ActivatedAbility = {
  label: "{T} : tu peux mettre un terrain de ta main sur le champ de bataille (dix terrains : retourner)",
  cost: { tap: true },
  resolve: ({ db, state, controller, source }) => {
    const options = state.players[controller].hand.filter((i) => isLand(cardData(db, state.cards[i])));
    if (options.length) ask(state, { kind: "choosePermanents", player: controller, prompt: "Budoka Gardener : quel terrain mettre sur le champ de bataille ? (aucun = non)", options, min: 0, max: 1, key: "aesiBudoka", data: { iid: source?.iid } });
    else budokaFlip(db, state, controller, source?.iid);
  },
};
function budokaFlip(db: CardDb, state: GameState, player: number, iid?: string) {
  const me = alive(state, iid);
  if (!me || me.transformed || lands(db, state, player).length < 10) return;
  me.transformed = true;
  log(state, `${me.name} se retourne : Dokai, Weaver of Life.`);
}
defineChoice("aesiBudoka", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") putOnto(db, state, iid, player);
  budokaFlip(db, state, player, data.iid as string);
});
defineCard("Budoka Gardener // Dokai, Weaver of Life", { complete: true, activated: [budokaLand] });
defineCard("Dokai, Weaver of Life", {
  complete: true,
  activated: [
    budokaLand,
    {
      label: "{4}{G}{G}, {T} : un jeton Élémental vert X/X (X = nombre de tes terrains)",
      cost: { mana: "{4}{G}{G}", tap: true },
      resolve: ({ db, state, controller }) => {
        const x = lands(db, state, controller).length;
        for (const i of make(state, controller, ELEMENTAL_X)) state.cards[i].baseXY = x;
      },
    },
  ],
});

defineCard("Multani, Yavimaya's Avatar", {
  complete: true,
  statics: [
    {
      label: "+1/+1 pour chaque terrain que tu contrôles et chaque carte de terrain de ton cimetière",
      appliesTo: onSelf,
      power: (db, state, me) => landCount(db, state, me) + state.players[me.controller].graveyard.filter((i) => isLand(cardData(db, state.cards[i]))).length,
      toughness: (db, state, me) => landCount(db, state, me) + state.players[me.controller].graveyard.filter((i) => isLand(cardData(db, state.cards[i]))).length,
    },
  ],
  activated: [
    {
      label: "{1}{G}, renvoyer deux terrains dans ta main : reprendre Multani dans ta main (depuis le cimetière)",
      zone: "graveyard",
      cost: { mana: "{1}{G}", sacrifice: { n: 2, label: "deux terrains à renvoyer dans ta main", toHand: true, filter: (db, _s, inst) => isLand(cardData(db, inst)) } },
      resolve: ({ state, source }) => {
        if (source?.zone !== "graveyard") return;
        moveCard(state, source.iid, "hand");
        log(state, `${source.name} revient dans la main.`);
      },
    },
  ],
});

// Le compilateur lit « green » comme un type de créature (sans effet) : les bonus de couleur sont écrits ici.
const colorLord = (color: "G" | "U", label: string) => ({
  label,
  appliesTo: (db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => o.zone === "battlefield" && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && cardData(db, o).colors.includes(color),
  power: 1,
  toughness: 1,
});
defineCard("Murkfiend Liege", {
  complete: true, // dégagement pendant l'étape de dégagement des autres joueurs : game/turns.ts
  statics: [colorLord("G", "Les autres créatures vertes que tu contrôles ont +1/+1"), colorLord("U", "Les autres créatures bleues que tu contrôles ont +1/+1")],
});

defineCard("Kederekt Leviathan", {
  complete: true,
  activated: [unearth("{6}{U}")],
  triggered: [
    {
      label: "Arrive : tous les autres permanents non-terrain retournent dans la main de leur propriétaire",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && c.iid !== source?.iid && !isLand(cardData(db, c))) moveCard(state, iid, "hand");
        }
      },
    },
  ],
});

// ───────────────────────── Équipements, artefacts ─────────────────────────

const equippedPump = (db: CardDb, state: GameState, me: CardInstance) => {
  const host = alive(state, me.attachedTo);
  if (host) pump(state, host.iid, 2, 2);
  void db;
};
defineCard("Skyclave Pick-Axe", {
  complete: true,
  activated: [equip("{2}{G}")],
  triggered: [
    {
      label: "Arrive : s'attacher à une créature que tu contrôles",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (source && alive(state, source.iid) && t) {
          state.cards[source.iid].attachedTo = t.iid;
          log(state, `${source.name} est attaché à ${t.name}.`);
        }
      },
    },
    landfall("la créature équipée gagne +2/+2 jusqu'à la fin du tour", ({ db, state, source }) => void (source && equippedPump(db, state, source))),
  ],
});

defineCard("Adventuring Gear", {
  complete: true, // équipement {1} : compilateur
  triggered: [landfall("la créature équipée gagne +2/+2 jusqu'à la fin du tour", ({ db, state, source }) => void (source && equippedPump(db, state, source)))],
});

defineCard("Blackblade Reforged", {
  complete: true, // Équiper {7} : compilateur
  statics: [
    {
      label: "La créature équipée gagne +1/+1 pour chaque terrain que tu contrôles",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      power: landCount,
      toughness: landCount,
    },
  ],
  activated: [
    {
      label: "Équiper une créature légendaire {3}",
      cost: { mana: "{3}" },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature légendaire que tu contrôles", where: (state, db, iid) => isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!source || source.zone !== "battlefield" || !t) return;
        source.attachedTo = t.iid;
        log(state, `${source.name} est attaché à ${t.name}.`);
      },
    },
  ],
});

defineCard("Conduit of Worlds", {
  complete: true,
  statics: [{ label: "Tu peux jouer des terrains depuis ton cimetière", appliesTo: (db, _s, me, o) => o.zone === "graveyard" && o.owner === me.controller && isLand(cardData(db, o)), landFromGraveyard: true }],
  activated: [
    {
      label: "{T} : lancer un permanent non-terrain de ton cimetière (si tu n'as lancé aucun sort ce tour-ci)",
      cost: { tap: true },
      sorcery: true,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent non-terrain de ton cimetière", where: (state, db, iid) => { const c = cardData(db, state.cards[iid]); return !isLand(c) && !isInstant(c) && !isSorcery(c); } }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        const c = iid ? state.cards[iid] : undefined;
        if (!c || c.zone !== "graveyard") return;
        if (state.players[controller].spellsCast > 0) return log(state, "Conduit of Worlds : un sort a déjà été lancé ce tour-ci.");
        // « You may cast that card » : le sort se lance tout de suite, pendant la résolution (608.2g), en payant son coût.
        state.resolutionCast = { iid: c.iid, player: controller, turn: state.turn, key: "aesiConduit" };
        ask(state, { kind: "castNow", player: controller, iid: c.iid, prompt: `Conduit of Worlds : lancer ${c.name} depuis ton cimetière maintenant, en payant son coût ? (si tu le fais, tu ne pourras plus lancer d'autre sort ce tour-ci)` });
      },
    },
  ],
});
defineChoice("aesiConduit", (_db, state, player, answer) => {
  if (!answer.yes) return;
  // « If you do, you can't cast additional spells this turn. »
  const p = state.players[player];
  p.castLimit = { turn: state.turn, n: p.spellsCast };
  log(state, `${playerName(state, player)} ne peut plus lancer d'autre sort ce tour-ci.`);
});

// Thaumatic Compass // Spires of Orazca : se transforme en terrain à la fin du tour de son contrôleur avec sept terrains.
defineCard("Thaumatic Compass // Spires of Orazca", {
  complete: true,
  activated: [
    {
      label: "{3}, {T} : chercher un terrain de base, le révéler et le mettre dans ta main",
      cost: { mana: "{3}", tap: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isBasicSearch, { to: "hand", reveal: true, prompt: "Thaumatic Compass : choisis un terrain de base." }),
    },
  ],
  triggered: [
    {
      label: "Étape de fin : avec sept terrains ou plus, se transformer",
      event: "endStep",
      condition: (db, state, me, e) => e.player === me.controller && !me.transformed && lands(db, state, me.controller).length >= 7,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me || me.transformed || lands(db, state, controller).length < 7) return;
        me.transformed = true;
        log(state, `${me.name} se transforme en Spires of Orazca.`);
      },
    },
  ],
});
defineCard("Spires of Orazca", {
  complete: true,
  activated: [
    {
      label: "{T} : dégager une créature attaquante d'un adversaire et la retirer du combat",
      cost: { tap: true },
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature attaquante d'un adversaire", where: (state, _db, iid) => !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c || !state.combat) return;
        state.combat.attacks = state.combat.attacks.filter((a) => a.attacker !== c.iid);
        state.combat.blocks = state.combat.blocks.filter((b) => b.attacker !== c.iid);
        if (c.tapped) {
          c.tapped = false;
          state.events.push({ kind: "untapped", iid: c.iid, player: c.controller });
        }
        log(state, `${c.name} est dégagée et retirée du combat.`);
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Zendikar's Roil", {
  complete: true,
  triggered: [landfall("un jeton Élémental 2/2 vert", ({ state, controller }) => void make(state, controller, ELEMENTAL_2))],
});

defineCard("Overburden", {
  complete: true,
  triggered: [
    {
      label: "Un joueur met une créature non-jeton sur le champ de bataille : il renvoie un terrain dans sa main",
      event: "etb",
      condition: (db, state, _me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && !c.isToken && isCreature(cardData(db, c));
      },
      resolve: ({ db, state, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        if (!c) return;
        const who = c.controller;
        choose(state, who, "Overburden : quel terrain renvoyer dans ta main ?", lands(db, state, who).map((i) => i.iid), 1, 1, "bounceOwnLand");
      },
    },
  ],
});

defineCard("Retreat to Coralhelm", {
  complete: true,
  triggered: [
    {
      ...landfall("mode au choix", ({ state, controller, item, targets }) => {
        if (item.data?.mode === 1) return scry(state, controller, 1);
        const iid = targetCard(targets[0]);
        if (!alive(state, iid)) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: `Retreat to Coralhelm : ${state.cards[iid!].name} ?`, modes: ["Engager", "Dégager", "Ne rien faire"], key: "aesiCoralhelmTap", data: { iid } });
      }),
      // Le mode et la créature ciblée se choisissent quand la capacité est mise sur la pile (events.ts : ability.modes).
      modes: [
        { name: "Tu peux engager ou dégager une créature cible", targets: [{ kind: "creature", label: "Cible : une créature" }] },
        { name: "Regarder 1" },
      ],
    },
  ],
});
defineChoice("aesiCoralhelmTap", (_db, state, _player, answer, data) => {
  const c = alive(state, data.iid as string);
  if (!c) return;
  if (answer.mode === 2) return;
  c.tapped = answer.mode !== 1;
  if (!c.tapped) state.events.push({ kind: "untapped", iid: c.iid, player: c.controller });
  log(state, `${c.name} est ${c.tapped ? "engagé" : "dégagé"}.`);
});

defineCard("Druid Class", {
  complete: true, // niveau 1 : gain de PV ci-dessous ; niveau 2 : terrain supplémentaire (game/lands.ts)
  activated: [
    levelUp(2, "{2}{G}"),
    {
      ...levelUp(3, "{4}{G}"),
      resolve: (ctx) => {
        levelUp(3, "{4}{G}").resolve(ctx);
        const { db, state, controller, source } = ctx;
        if (classLevel(source) !== 3) return;
        emitReflexive(state, source?.iid, "aesiDruid3"); // « quand cette Classe passe au niveau 3 » : la cible se choisit alors
      },
    },
  ],
  triggered: [
    reflexiveTrigger("aesiDruid3", "Niveau 3 : un terrain que tu contrôles devient une créature", {
      targets: [{ kind: "permanentYouControl", label: "Cible : un terrain que tu contrôles", where: (s, d, iid) => isLand(cardData(d, s.cards[iid])) }],
      resolve: viaChoice("aesiDruidLand"),
    }),landfall("tu gagnes 1 PV", ({ state, controller }) => gainLife(state, controller, 1))],
});
defineChoice("aesiDruidLand", (_db, state, _player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  c.animated = { power: 0, toughness: 0, type: "", keywords: ["Haste"], lasting: true };
  c.landsPT = true;
  log(state, `${c.name} devient une créature (force et endurance = nombre de terrains).`);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Blighted Woodland", {
  complete: true,
  activated: [
    {
      label: "{3}{G}, {T}, sacrifier ce terrain : chercher deux terrains de base (engagés)",
      cost: { mana: "{3}{G}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => basicsTapped(db, state, controller, 2, "Blighted Woodland"),
    },
  ],
});

defineCard("Hidden Grotto", { complete: true }); // surveillance 1 et mana : compilateur / moteur

defineCard("Jungle Basin", {
  complete: true,
  etb: { tapped: true },
  triggered: [
    {
      label: "Arrive : sacrifier ce terrain sauf si tu renvoies une Forêt dégagée dans ta main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const forests = battlefieldOf(state, controller).filter((i) => i.iid !== source?.iid && !i.tapped && hasLandType(db, state, i, "Forest")).map((i) => i.iid);
        if (!forests.length) return void (source && sacrifice(state, source.iid));
        ask(state, { kind: "choosePermanents", player: controller, prompt: "Jungle Basin : renvoyer une Forêt dégagée dans ta main ? (aucune = sacrifier Jungle Basin)", options: forests, min: 0, max: 1, key: "aesiJungleBasin", data: { iid: source?.iid } });
      },
    },
  ],
});
defineChoice("aesiJungleBasin", (_db, state, _player, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) return void moveCard(state, t.iid, "hand");
  if (alive(state, data.iid as string)) sacrifice(state, data.iid as string);
});

// ───────────────────────── Sorts ─────────────────────────

spell("Migration Path", {
  targets: [],
  summary: "Cherche jusqu'à deux terrains de base et les met sur le champ de bataille engagés.",
  resolve: ({ db, state, controller }) => basicsTapped(db, state, controller, 2, "Migration Path"),
}); // cyclage {2} : compilateur

const counterSpell = (db: CardDb, state: GameState, t: Parameters<typeof targetSpellItem>[1]) => {
  const item = targetSpellItem(state, t);
  if (item) counterItem(db, state, item);
};
const ANY_SPELL = { kind: "spell" as const, label: "Cible : un sort" };
const islandFilter = (db: CardDb, state: GameState, inst: CardInstance) => hasLandType(db, state, inst, "Island");

spell("Thwart", {
  targets: [ANY_SPELL],
  summary: "Contrecarre un sort. Tu peux renvoyer trois Îles que tu contrôles dans ta main au lieu de payer son coût.",
  alt: [{ key: "islands", label: "Renvoyer trois Îles que tu contrôles dans ta main", cost: "", instant: true, targets: [ANY_SPELL], additional: { label: "trois Îles à renvoyer dans ta main", zone: "battlefield", toHand: true, count: 3, filter: islandFilter } }],
  resolve: ({ db, state, targets }) => counterSpell(db, state, targets[0]),
});

spell("Daze", {
  targets: [ANY_SPELL],
  summary: "Contrecarre un sort à moins que son contrôleur paie {1}. Tu peux renvoyer une Île que tu contrôles dans ta main au lieu de payer son coût.",
  alt: [{ key: "island", label: "Renvoyer une Île que tu contrôles dans ta main", cost: "", instant: true, targets: [ANY_SPELL], additional: { label: "une Île à renvoyer dans ta main", zone: "battlefield", toHand: true, filter: islandFilter } }],
  resolve: ({ state, targets }) => counterUnlessPays(state, targetSpellItem(state, targets[0]), "{1}", "Daze"),
});

spell("Gift of the Viper", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Un marqueur +1/+1, un marqueur portée et un marqueur contact mortel sur la créature, puis elle se dégage.",
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    addCounters(state, t.iid, "+1/+1", 1);
    addCounters(state, t.iid, "reach", 1);
    addCounters(state, t.iid, "deathtouch", 1);
    if (t.tapped) {
      t.tapped = false;
      state.events.push({ kind: "untapped", iid: t.iid, player: t.controller });
    }
  },
});

defineCard("Broken Bond", {
  complete: true,
  spell: {
    targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
    summary: "Détruit l'artefact ou l'enchantement. Tu peux mettre un terrain de ta main sur le champ de bataille.",
    resolve: ({ db, state, controller, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (t) destroy(state, db, t.iid);
      landsFromHand(db, state, controller, 1, false, "Broken Bond");
    },
  },
});

spell(
  "Simic Charm",
  modalSpell({
    cost: "{G}{U}",
    pick: 1,
    instant: true,
    summary: "Au choix : +3/+3 à une créature ; tes permanents gagnent la défense talismanique ; renvoie une créature dans la main de son propriétaire.",
    modes: [
      { name: "Une créature gagne +3/+3 jusqu'à la fin du tour", targets: [{ kind: "creature", label: "Cible : une créature" }], run: ({ state }, [t]) => void pump(state, targetCard(t) ?? "", 3, 3) },
      {
        name: "Tes permanents gagnent la défense talismanique jusqu'à la fin du tour",
        targets: [],
        run: ({ state, controller }) => {
          for (const i of battlefieldOf(state, controller)) grantUntilEndOfTurn(state, i.iid, "Hexproof");
        },
      },
      { name: "Renvoyer une créature dans la main de son propriétaire", targets: [{ kind: "creature", label: "Cible : une créature" }], run: ({ state }, [t]) => void (alive(state, targetCard(t)) && moveCard(state, targetCard(t)!, "hand")) },
    ],
  }),
);

const artifactOrEnchantmentSpell = { kind: "spell" as const, label: "Cible : un sort d'artefact ou d'enchantement", where: (state: GameState, db: CardDb, iid: string) => { const c = cardData(db, state.cards[iid]); return isArtifact(c) || isEnchantment(c); } };
/** « Un joueur mélange jusqu'à trois cartes ciblées de son cimetière » : un mode par nombre de cartes ciblées (0 à 3), les cartes sont visées au lancement. */
const shuffleMode = (n: number): Mode => ({
  name: `Un joueur mélange ${n === 0 ? "aucune carte" : `${n} carte${n > 1 ? "s" : ""} ciblée${n > 1 ? "s" : ""}`} de son cimetière dans sa bibliothèque`,
  targets: [{ kind: "player", label: "Cible : un joueur" }, ...Array.from({ length: n }, (_, i) => ({ kind: "graveyardCard" as const, label: `Cible : une carte de son cimetière (${i + 1}/${n})` }))],
  check: (state, _db, [who, ...cards]) => {
    if (who?.kind !== "player") return "Choisis un joueur.";
    if (new Set(cards.map((c) => (c.kind === "card" ? c.iid : ""))).size !== cards.length) return "Quandrix Command : choisis des cartes différentes.";
    return cards.every((c) => c.kind === "card" && state.cards[c.iid]?.zone === "graveyard" && state.cards[c.iid].owner === who.player) ? null : "Quandrix Command : les cartes doivent être dans le cimetière du joueur ciblé.";
  },
  run: ({ state }, [who, ...cards]) => {
    if (who?.kind !== "player") return;
    const moved = cards.map((c) => (c.kind === "card" ? c.iid : "")).filter((iid) => state.cards[iid]?.zone === "graveyard" && state.cards[iid].owner === who.player);
    for (const iid of moved) moveCard(state, iid, "library");
    shuffle(state, state.players[who.player].library);
    log(state, `${playerName(state, who.player)} mélange ${moved.length} carte(s) de son cimetière dans sa bibliothèque.`);
  },
});
spell(
  "Quandrix Command",
  modalSpell({
    cost: "{1}{G}{U}",
    pick: 2,
    instant: true,
    // Deux modes parmi quatre ; le quatrième (mélange) a un mode par nombre de cartes ciblées, exclusifs entre eux.
    combos: [[0, 1], [0, 2], [1, 2], ...[0, 1, 2].flatMap((i) => [3, 4, 5, 6].map((s) => [i, s]))],
    summary: "Choisis deux : renvoyer une créature ou un planeswalker ; contrecarrer un sort d'artefact ou d'enchantement ; deux marqueurs +1/+1 sur une créature ; un joueur mélange jusqu'à trois cartes ciblées de son cimetière dans sa bibliothèque.",
    modes: [
      { name: "Renvoyer une créature ou un planeswalker dans la main de son propriétaire", targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }], run: ({ state }, [t]) => void (alive(state, targetCard(t)) && moveCard(state, targetCard(t)!, "hand")) },
      { name: "Contrecarrer un sort d'artefact ou d'enchantement", targets: [artifactOrEnchantmentSpell], run: ({ db, state }, [t]) => counterSpell(db, state, t) },
      { name: "Deux marqueurs +1/+1 sur une créature", targets: [{ kind: "creature", label: "Cible : une créature" }], run: ({ state }, [t]) => void (alive(state, targetCard(t)) && addCounters(state, targetCard(t)!, "+1/+1", 2)) },
      shuffleMode(0),
      shuffleMode(1),
      shuffleMode(2),
      shuffleMode(3),
    ],
  }),
);

const permanentCard = (state: GameState, db: CardDb, iid: string) => { const c = cardData(db, state.cards[iid]); return !isInstant(c) && !isSorcery(c); };
spell(
  "Verdant Confluence",
  modalSpell({
    cost: "{4}{G}{G}",
    pick: 3,
    repeat: true,
    summary: "Choisis trois (tu peux choisir plusieurs fois le même mode) : deux marqueurs +1/+1 sur une créature ; reprendre une carte de permanent de ton cimetière ; chercher un terrain de base et le mettre engagé.",
    modes: [
      { name: "Deux marqueurs +1/+1 sur une créature", targets: [{ kind: "creature", label: "Cible : une créature" }], run: ({ state }, [t]) => void (alive(state, targetCard(t)) && addCounters(state, targetCard(t)!, "+1/+1", 2)) },
      {
        name: "Reprendre une carte de permanent de ton cimetière",
        targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent de ton cimetière", where: permanentCard }],
        run: ({ state }, [t]) => {
          const iid = targetCard(t);
          if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
        },
      },
      { name: "Chercher un terrain de base et le mettre sur le champ de bataille engagé", targets: [], run: ({ db, state, controller }) => basicsTapped(db, state, controller, 1, "Verdant Confluence") },
    ],
  }),
);

// ───────────────────────── Wrenn and Seven ─────────────────────────

defineCard("Wrenn and Seven", {
  complete: true,
  activated: [
    {
      label: "+1 : révéler les quatre cartes du dessus ; les terrains vont dans ta main, le reste au cimetière",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        log(state, `${playerName(state, controller)} révèle : ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        for (const iid of top) moveCard(state, iid, isLand(cardData(db, state.cards[iid])) ? "hand" : "graveyard");
      },
    },
    {
      label: "0 : mettre autant de terrains que tu veux de ta main sur le champ de bataille (engagés)",
      cost: { loyalty: 0 },
      resolve: ({ db, state, controller }) => landsFromHand(db, state, controller, 99, true, "Wrenn and Seven"),
    },
    {
      label: "−3 : un jeton Tréant vert avec la portée (force et endurance = nombre de tes terrains)",
      cost: { loyalty: -3 },
      resolve: ({ state, controller }) => {
        for (const i of make(state, controller, TREEFOLK)) state.cards[i].landsPT = true;
      },
    },
    {
      label: "−8 : reprendre tous les permanents de ton cimetière ; emblème : pas de taille maximale de main",
      cost: { loyalty: -8 },
      resolve: ({ db, state, controller }) => {
        for (const iid of [...state.players[controller].graveyard]) if (permanentCard(state, db, iid)) moveCard(state, iid, "hand");
        state.players[controller].noMaxHand = true;
        log(state, `${playerName(state, controller)} obtient un emblème : pas de taille maximale de main.`);
      },
    },
  ],
});

