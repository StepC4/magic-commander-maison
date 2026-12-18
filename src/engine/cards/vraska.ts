// Cartes du deck « Theory Vraska » de Stéphane (ajout du 2026-12-18) : artefacts, Trésors, Thopters, jetons d'artefact.
// Règles générales ajoutées au moteur pour ces cartes :
// - ops.ts : remplacements de création de jetons (Draconic Visitor, Stridehangar Automaton, Xorn) ;
// - game/stateBased.ts : Ascension (le bénéfice de la cité, Player.citysBlessing) ;
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemAbility, type ActivatedAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isInstant, isSorcery, power } from "../characteristics.ts";
import { grantUntilEndOfTurn, pump } from "../effects.ts";
import { addCounters, createToken, drawCards, log, moveCard, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { destroy } from "../ops.ts";
import { alive, choose, createTreasures, self, spell, targetCard } from "./lib/base.ts";
import { surveil } from "./lib/library.ts";
import { improvise } from "./lib/keywords.ts";
import { filterMana } from "./lib/lands.ts";
import { reanimate } from "./lib/zones.ts";

// ───────────────────────── Aides ─────────────────────────

const THOPTER = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"]);
const GNOME = tokenDef("Gnome", "Token Artifact Creature — Gnome", 1, 1);
const SOLDIER = tokenDef("Soldier", "Token Artifact Creature — Soldier", 1, 1);
const SCULPTURE = tokenDef("Sculpture Treasure", "Token Artifact Creature — Sculpture Treasure", 1, 1, [], [], "{T}, Sacrifice this token: Add one mana of any color.");
const GNOME_SOLDIER = tokenDef(
  "Gnome Soldier",
  "Token Artifact Creature — Gnome Soldier",
  null,
  null,
  ["W"],
  [],
  "This token's power and toughness are each equal to the number of artifacts and/or creatures you control.",
);

const isArtifactInst = (db: CardDb, _s: GameState, inst: CardInstance) => isArtifact(cardData(db, inst));
const isArtifactCreatureInst = (db: CardDb, _s: GameState, inst: CardInstance) => isArtifact(cardData(db, inst)) && isCreature(cardData(db, inst));
const artifactsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isArtifact(cardData(db, i)));
const artifactCreaturesOf = (db: CardDb, state: GameState, player: number) => artifactsOf(db, state, player).filter((i) => isCreature(cardData(db, i)));
const make = (state: GameState, player: number, def: Card, n = 1) => {
  const ids = createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${ids.length > 1 ? `${ids.length} jetons` : "un jeton"} ${def.name}.`);
  return ids;
};

/** Véhicule : devient une créature artefact (force et endurance imprimées) jusqu'à la fin du tour. */
const crewN = (n: number): ActivatedAbility => ({
  label: `Équipage ${n} (engager des créatures de force totale ${n} ou plus)`,
  cost: { tapCreatures: { n: 1, label: `des créatures de force totale ${n} ou plus`, minPower: n, filter: (db, _s, i) => isCreature(cardData(db, i)) } },
  resolve: ({ db, state, source }) => {
    if (source?.zone !== "battlefield") return;
    const c = cardData(db, source);
    source.animated = { power: parseInt(c.power ?? "0", 10) || 0, toughness: parseInt(c.toughness ?? "0", 10) || 0, type: "Vehicle", keywords: [], artifact: true };
    log(state, `${source.name} est piloté : c'est une créature artefact jusqu'à la fin du tour.`);
  },
});

const ARTIFACT_CARD_IN_YARD = { kind: "yourGraveyardCard" as const, label: "Cible : une carte d'artefact de ton cimetière", where: (s: GameState, db: CardDb, iid: string) => isArtifact(cardData(db, s.cards[iid])) };

// ───────────────────────── Vraska, Soul of Stone (commandante) ─────────────────────────

defineCard("Vraska, Soul of Stone", {
  complete: true,
  // vigilance des créatures artefacts : compilateur
  triggered: [
    {
      label: "Tu lances un sort non-créature : un jeton Sculpture Trésor 1/1",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && !isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => void make(state, controller, SCULPTURE),
    },
  ],
});

defineCard("Sculpture Treasure", { complete: true });

// ───────────────────────── Artefacts et créatures artefacts ─────────────────────────

defineCard("Salvation Engine", {
  complete: true,
  // +2/+2 aux autres créatures artefacts : compilateur
  activated: [crewN(6)],
  triggered: [
    {
      label: "Attaque : ramener jusqu'à un artefact de ton cimetière sur le champ de bataille",
      event: "attacks",
      condition: self,
      targets: [ARTIFACT_CARD_IN_YARD],
      resolve: ({ db, state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") reanimate(db, state, iid, controller);
      },
    },
  ],
});

defineCard("Thousand Moons Smithy // Barracks of the Thousand", {
  complete: true,
  triggered: [
    {
      label: "Arrive : un jeton Gnome Soldat blanc (force et endurance = artefacts et créatures que tu contrôles)",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => void make(state, controller, GNOME_SOLDIER),
    },
    {
      label: "Début de ta première phase principale : tu peux engager cinq artefacts et/ou créatures dégagés ; si tu le fais, transforme-la",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me || me.transformed) return;
        const options = battlefieldOf(state, controller).filter((i) => !i.tapped && (isArtifact(cardData(db, i)) || isCreature(cardData(db, i)))).map((i) => i.iid);
        if (options.length < 5) return;
        choose(state, controller, "Thousand Moons Smithy : engager cinq artefacts et/ou créatures dégagés pour la transformer (sinon, ne rien choisir) ?", options, 0, 5, "thousandMoonsTap", { iid: me.iid });
      },
    },
  ],
});
defineChoice("thousandMoonsTap", (_db, state, player, answer, data) => {
  const me = alive(state, data.iid as string);
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "battlefield" && !state.cards[i].tapped);
  if (!me || chosen.length !== 5) return;
  for (const i of chosen) {
    state.cards[i].tapped = true;
    state.events.push({ kind: "tapped", iid: i, player });
  }
  me.transformed = true;
  log(state, `${playerName(state, player)} engage cinq permanents : Thousand Moons Smithy se transforme en Barracks of the Thousand.`);
});
defineCard("Barracks of the Thousand", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort d'artefact ou de créature avec du mana de Barracks : un jeton Gnome Soldat",
      event: "cast",
      condition: (db, state, me, e) => {
        if (e.player !== me.controller || !e.iid || !state.cards[e.iid]) return false;
        const c = cardData(db, state.cards[e.iid]);
        if (!isArtifact(c) && !isCreature(c)) return false;
        return !!e.barracks;
      },
      resolve: ({ state, controller }) => void make(state, controller, GNOME_SOLDIER),
    },
  ],
});
defineCard("Gnome Soldier", {
  complete: true,
  statics: [
    {
      label: "Force et endurance = nombre d'artefacts et/ou de créatures que tu contrôles",
      appliesTo: (db, _s, me, o) => o.iid === me.iid && cardData(db, me).oracleText.includes("each equal to the number of artifacts and/or creatures"),
      power: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isArtifact(cardData(db, i)) || isCreature(cardData(db, i))).length,
      toughness: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isArtifact(cardData(db, i)) || isCreature(cardData(db, i))).length,
    },
  ],
});

defineCard("Craterclaw Colossus", {
  complete: true, // célérité : dans le moteur
  triggered: [
    {
      label: "Arrive : tes créatures gagnent le piétinement et +X/+0 jusqu'à la fin du tour (X = tes artefacts)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const x = artifactsOf(db, state, controller).length;
        for (const c of battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)))) {
          grantUntilEndOfTurn(state, c.iid, "Trample");
          pump(state, c.iid, x, 0);
        }
      },
    },
  ],
});

defineCard("Cyberdrive Awakener", {
  complete: true, // vol : dans le moteur
  // vol des autres créatures artefacts : compilateur
  triggered: [
    {
      label: "Arrive : tes artefacts non-créatures deviennent des créatures artefacts 4/4 jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        for (const a of artifactsOf(db, state, controller).filter((i) => !isCreature(cardData(db, i)))) a.animated = { power: 4, toughness: 4, type: "", keywords: [], artifact: true };
      },
    },
  ],
});

defineCard("Illustrious Wanderglyph", {
  complete: true, // ascension : dans le moteur (stateBased.ts)
  statics: [
    {
      label: "Tes autres créatures artefacts ont +2/+2 tant que tu as le bénéfice de la cité",
      appliesTo: (db, s, me, o) => o.iid !== me.iid && o.controller === me.controller && isArtifactCreatureInst(db, s, o) && !!s.players[me.controller].citysBlessing,
      power: 2,
      toughness: 2,
    },
  ],
  triggered: [
    {
      label: "Au début de chaque entretien : un jeton Gnome 1/1 artefact incolore",
      event: "upkeep",
      condition: () => true,
      resolve: ({ state, controller }) => void make(state, controller, GNOME),
    },
  ],
});

defineCard("Stridehangar Automaton", {
  complete: true, // remplacement de la création de jetons : ops.ts
  statics: [
    {
      label: "Tes Thopters ont +1/+1",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && hasCreatureType(db, null, o, "Thopter"),
      power: 1,
      toughness: 1,
    },
  ],
});

defineCard("Draconic Visitor", { complete: true }); // remplacement de la création de jetons d'artefact : ops.ts
defineCard("Xorn", { complete: true }); // remplacement de la création de Trésors : ops.ts

defineCard("Third Path Iconoclast", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : un jeton Soldat artefact 1/1",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && !isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => void make(state, controller, SOLDIER),
    },
  ],
});

defineCard("Thopter Spy Network", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : si tu contrôles un artefact, un Thopter 1/1 volant",
      event: "upkeep",
      condition: (_db, state, me) => state.activePlayer === me.controller,
      resolve: ({ db, state, controller }) => {
        if (artifactsOf(db, state, controller).length) make(state, controller, THOPTER);
      },
    },
    {
      label: "Une ou plusieurs de tes créatures artefacts blessent un joueur en combat : piocher une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isArtifactCreatureInst(db, state, state.cards[e.iid]),
      resolve: ({ state, controller, event }) => {
        // Une seule fois par source de dégâts et par combat : on ne pioche qu'une fois pour le groupe.
        const key = `thopterSpy:${state.turn}`;
        const p = state.players[controller] as unknown as Record<string, unknown>;
        if (p[key]) return;
        p[key] = true;
        void event;
        drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Fateful Discovery", {
  complete: true,
  triggered: [
    {
      label: "Un de tes artefacts arrive : piocher une carte",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isArtifact(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Thought Monitor", {
  complete: true, // vol : dans le moteur
  selfReduction: (db, state, player) => artifactsOf(db, state, player).length,
  // pioche de deux cartes : compilateur
});

defineCard("Inspiring Statuary", {
  complete: true,
  statics: [
    {
      label: "Tes sorts non-artefacts ont l'improvisation",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && o.zone === "hand" && !isArtifact(cardData(db, o)),
      activated: [improvise],
    },
  ],
});

defineCard("Uthros Research Craft", {
  complete: true,
  statics: [
    {
      label: "12+ : vol, +1/+0 par artefact que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid && (me.counters.charge ?? 0) >= 12,
      keywords: ["Flying"],
      power: (db, state, me) => artifactsOf(db, state, me.controller).length,
    },
  ],
  activated: [
    {
      label: "Station : engager une autre créature ; autant de marqueurs de charge que sa force",
      sorcery: true,
      cost: { tapCreatures: { n: 1, label: "une autre créature dégagée", filter: (db, _s, i, src) => isCreature(cardData(db, i)) && i.iid !== src?.iid } },
      resolve: ({ db, state, source, item }) => {
        const iid = ((item.data?.costChoices as string[] | undefined) ?? [])[0];
        if (!source || !iid || !state.cards[iid]) return;
        addCounters(state, source.iid, "charge", Math.max(0, power(db, state, state.cards[iid])));
        syncSpacecraft(db, source);
      },
    },
  ],
  triggered: [
    {
      label: "3+ : tu lances un sort d'artefact : piocher une carte, puis un marqueur de charge",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && (me.counters.charge ?? 0) >= 3 && !!e.iid && !!state.cards[e.iid] && isArtifact(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, source }) => {
        drawCards(state, controller, 1);
        if (source) {
          addCounters(state, source.iid, "charge", 1);
          syncSpacecraft(db, state.cards[source.iid]);
        }
      },
    },
  ],
});
/** Vaisseau spatial : à 12 marqueurs de charge ou plus, c'est une créature artefact (les 12+ ont vol et bonus de force). */
function syncSpacecraft(db: CardDb, inst: CardInstance) {
  if (!inst || inst.zone !== "battlefield") return;
  const c = cardData(db, inst);
  const charges = inst.counters.charge ?? 0;
  if (charges >= 12) inst.animated = { power: parseInt(c.power ?? "0", 10) || 0, toughness: parseInt(c.toughness ?? "0", 10) || 0, type: "", keywords: ["Flying"], artifact: true, lasting: true };
  else if (inst.animated?.lasting && !inst.animated.untilTurnOf) delete inst.animated;
}

defineCard("Treasure Vault", {
  complete: true,
  activated: [
    {
      label: "{X}{X}, {T}, sacrifier : créer X Trésors",
      costFor: () => ({ mana: "{X}{X}", tap: true, sacrificeSelf: true }),
      cost: { mana: "{X}{X}", tap: true, sacrificeSelf: true },
      resolve: ({ state, controller, x }) => createTreasures(state, controller, x),
    },
  ],
});

defineEmblemAbility("improviseNext", { appliesTo: () => true, ability: improvise });
defineCard("Archway of Innovation", {
  complete: true, // arrive engagé sauf Île et mana : compilateur
  activated: [
    {
      label: "{U}, {T} : ton prochain sort ce tour-ci a l'improvisation",
      cost: { mana: "{U}", tap: true },
      resolve: ({ state, controller }) => {
        state.players[controller].improviseTurn = state.turn;
        log(state, `Le prochain sort de ${playerName(state, controller)} ce tour-ci a l'improvisation.`);
      },
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Consider", {
  targets: [],
  summary: "Surveille 1, puis pioche une carte.",
  resolve: ({ state, controller }) => {
    surveil(state, controller, 1);
    drawCards(state, controller, 1);
  },
});

spell("Dispatch", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Engage la créature ; métal : si tu contrôles trois artefacts ou plus, l'exile.",
  resolve: ({ db, state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    t.tapped = true;
    state.events.push({ kind: "tapped", iid: t.iid, player: t.controller });
    log(state, `${t.name} est engagé.`);
    if (artifactsOf(db, state, controller).length >= 3) {
      moveCard(state, t.iid, "exile");
      log(state, `Métal : ${t.name} est exilé.`);
    }
  },
});

spell(
  "Organic Extinction",
  {
    targets: [],
    summary: "Improvisation. Détruit toutes les créatures non-artefacts.",
    resolve: ({ db, state }) => {
      for (const iid of [...state.battlefield]) {
        const c = state.cards[iid];
        if (c && isCreature(cardData(db, c)) && !isArtifact(cardData(db, c))) destroy(state, db, iid, true);
      }
    },
  },
  { activated: [improvise] },
);

spell("Stock Up", {
  targets: [],
  summary: "Regarde les cinq premières cartes de ta bibliothèque, en met deux dans ta main et le reste dessous.",
  resolve: ({ state, controller }) => {
    const top = state.players[controller].library.slice(0, 5);
    if (!top.length) return;
    choose(state, controller, "Stock Up : choisis deux cartes pour ta main (le reste va sous la bibliothèque).", top, Math.min(2, top.length), Math.min(2, top.length), "stockUp", { top });
  },
});
defineChoice("stockUp", (_db, state, player, answer, data) => {
  const top = data.top as string[];
  const picked = (answer.iids ?? []).filter((i) => top.includes(i));
  const p = state.players[player];
  for (const i of picked) moveCard(state, i, "hand");
  const rest = top.filter((i) => !picked.includes(i) && p.library.includes(i));
  p.library = p.library.filter((i) => !rest.includes(i)).concat(rest);
  log(state, `${playerName(state, player)} prend ${picked.length} carte(s) et met ${rest.length} carte(s) sous sa bibliothèque.`);
});

spell("Negate", {
  targets: [{ kind: "spell", label: "Cible : un sort non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) }],
  summary: "Contrecarre un sort non-créature.",
  resolve: ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    if (item) counter(db, state, item);
  },
});

spell("Strike It Rich", {
  targets: [],
  summary: "Crée un Trésor. Flashback {2}{R}.",
  resolve: ({ state, controller }) => createTreasures(state, controller, 1),
  alt: [
    {
      key: "flashback",
      label: "Flashback {2}{R} (depuis le cimetière)",
      cost: "{2}{R}",
      targets: [],
      fromGraveyard: true,
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
});

// Contrecarrer (importé tard pour éviter un cycle d'imports avec game.ts).
import { counterItem } from "../game.ts";
function counter(db: CardDb, state: GameState, item: Parameters<typeof counterItem>[2]) {
  counterItem(db, state, item);
}

defineCard("Roar of Resistance", {
  complete: true,
  statics: [
    {
      label: "Tes jetons de créature ont la célérité",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && o.isToken && isCreature(cardData(db, o)),
      keywords: ["Haste"],
    },
  ],
  triggered: [
    {
      label: "Des créatures attaquent : tu peux payer {1}{R} ; si tu le fais, tes créatures attaquantes ont +2/+0",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && (e.iids ?? []).length > 0,
      resolve: ({ state, controller, event, source }) => {
        const who = event.iids ?? [];
        askPay(state, controller, "Roar of Resistance : payer {1}{R} pour donner +2/+0 aux créatures qui attaquent ?", "roarPay", { iids: who, src: source?.iid });
      },
    },
  ],
});
import { askYesNo, autoPay } from "../game.ts";
function askPay(state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown>) {
  askYesNo(state, player, prompt, key, data);
}
defineChoice("roarPay", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  if (!autoPay(db, state, player, "{1}{R}")) {
    log(state, `${playerName(state, player)} ne peut pas payer {1}{R}.`);
    return;
  }
  for (const i of (data.iids as string[]) ?? []) if (alive(state, i)) pump(state, i, 2, 0);
  log(state, `Roar of Resistance : les créatures qui attaquent ont +2/+0.`);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Pinnacle Monk // Mystic Peak", {
  complete: true, // prouesse : dans le moteur
  triggered: [
    {
      label: "Arrive : ramener un éphémère ou un rituel de ton cimetière dans ta main",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.backFace,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère ou un rituel de ton cimetière", where: (s, db, iid) => ((c) => isInstant(c) || isSorcery(c))(cardData(db, s.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
  ],
});
defineCard("Sea Gate Restoration // Sea Gate, Reborn", {
  complete: true,
  spell: {
    targets: [],
    summary: "Pioche autant de cartes que de cartes dans ta main plus une. Tu n'as plus de taille maximale de main.",
    resolve: ({ state, controller }) => {
      const p = state.players[controller];
      drawCards(state, controller, p.hand.length + 1);
      p.noMaxHand = true;
      log(state, `${playerName(state, controller)} n'a plus de taille maximale de main.`);
    },
  },
});

void filterMana;
