// Cartes du deck « Ghave, Guru of Spores » (bracket 3, Archidekt) : jetons, marqueurs +1/+1, sacrifices, planeswalkers Selesnya/Golgari.
// Règles ajoutées au moteur pour ces cartes :
// - ops.ts : Divine Visitation (les jetons de créature sont des Anges 4/4 avec le vol et la vigilance), Pir, Imaginative Rascal (un marqueur de plus de chaque sorte) ;
// - cardScripts.ts / game/abilities.ts : `removeCounterFrom.kind` (Ghave : seulement un marqueur +1/+1).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemStatic, defineEmblemTrigger } from "../cardScripts.ts";
import { battlefieldOf, cardData, frontType, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isLand, isPermanentCard, isPlaneswalker, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game.ts";
import { addCounters, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isActive } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, make, self, spell, targetCard, targetOptions } from "./lib/base.ts";
import { modalSpell } from "./lib/common.ts";
import { convoke, putOnto } from "./lib/keywords.ts";
import { scry } from "./lib/library.ts";
import { fixEtbController, reanimate } from "./lib/zones.ts";
import { viaChoice, liveIids } from "./lib/abilityTargets.ts";

// ───────────────────────── Jetons et aides ─────────────────────────

const SAPROLING = tokenDef("Saproling", "Token Creature — Saproling", 1, 1, ["G"]);
const PLANT = tokenDef("Plant", "Token Creature — Plant", 0, 1, ["G"]);
const SOLDIER = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
const BEAST = tokenDef("Beast", "Token Creature — Beast", 3, 3, ["G"]);
const HUMAN = tokenDef("Human", "Token Creature — Human", 1, 1, ["W"]);
const WOLF = tokenDef("Wolf", "Token Creature — Wolf", 2, 2, ["B", "G"], [], "When this token dies, put a loyalty counter on each Garruk you control.");
const SNAKE = tokenDef("Snake", "Token Creature — Snake", 1, 1, ["B"], ["Deathtouch"]);
const RABBIT = tokenDef("Rabbit", "Token Creature — Rabbit", 1, 1, ["W"]);
const HERO = tokenDef("Hero", "Token Creature — Hero", 1, 1);

const myCreatures = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));
const emblem = (state: GameState, player: number, name: string, text: string) => {
  (state.players[player].emblems ??= []).push(name);
  log(state, `${playerName(state, player)} obtient l'emblème « ${text} ».`);
};
const untap = (state: GameState, inst: CardInstance) => {
  if (!inst.tapped) return;
  inst.tapped = false;
  state.events.push({ kind: "permanentUntapped", iid: inst.iid, player: inst.controller });
};
const yourLand = (state: GameState, _db: CardDb, iid: string, src?: string) => state.cards[iid]?.controller === state.cards[src ?? ""]?.controller;

// ───────────────────────── Ghave ─────────────────────────

defineCard("Ghave, Guru of Spores", {
  complete: true,
  etb: { counters: () => 5 },
  activated: [
    {
      label: "{1}, retire un marqueur +1/+1 d'une créature que tu contrôles : crée un jeton Saprobionte 1/1 vert",
      cost: {
        mana: "{1}",
        removeCounterFrom: { label: "Choisis une créature à toi portant un marqueur +1/+1", kind: "+1/+1", filter: (db, _s, c) => isCreature(cardData(db, c)) },
      },
      resolve: ({ state, controller }) => void make(state, controller, SAPROLING),
    },
    {
      label: "{1}, sacrifie une créature : un marqueur +1/+1 sur la créature ciblée",
      cost: { mana: "{1}", sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

// ───────────────────────── Terrain et enchantements ─────────────────────────

defineCard("Windbrisk Heights", {
  complete: true,
  etb: { tapped: true },
  triggered: [
    {
      label: "Repaire 4 : regarder les quatre cartes du dessus, en exiler une face cachée",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const top = state.players[controller].library.slice(0, 4);
        if (!top.length) return;
        choose(state, controller, "Windbrisk Heights (repaire 4) : quelle carte exiler face cachée ? (les autres vont au-dessous dans un ordre aléatoire)", top, 1, 1, "hideaway", { top, src: source?.iid });
      },
    },
  ],
  activated: [
    {
      label: "{W}, {T} : jouer la carte exilée sans payer son coût (si tu as attaqué avec trois créatures ou plus ce tour-ci)",
      cost: { mana: "{W}", tap: true },
      resolve: ({ state, controller, source }) => {
        const hidden = (source?.linked ?? []).find((i) => state.cards[i]?.zone === "exile");
        if (!hidden) return void log(state, "Windbrisk Heights : aucune carte exilée.");
        const n = state.players[controller].attackCount;
        if (!(n?.turn === state.turn && n.n >= 3)) return void log(state, "Windbrisk Heights : tu n'as pas attaqué avec trois créatures ou plus ce tour-ci.");
        askYesNo(state, controller, `Windbrisk Heights : jouer ${state.cards[hidden].name} sans payer son coût ?`, "hideawayPlay", { iid: hidden });
      },
    },
  ],
});

defineCard("Resourceful Defense", {
  complete: true,
  triggered: [
    {
      label: "Un permanent à toi quitte le champ de bataille avec des marqueurs : les mettre sur un permanent ciblé que tu contrôles",
      event: "leaves",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.snapshot && e.iid !== me.iid && e.snapshot.controller === me.controller && Object.values(e.snapshot.counters).some((n) => n > 0),
      targets: [{ kind: "permanentYouControl", label: "Cible : un permanent que tu contrôles" }],
      resolve: ({ state, event, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || !event.snapshot) return;
        for (const [k, n] of Object.entries(event.snapshot.counters)) if (n > 0) addCounters(state, t.iid, k, n);
        log(state, `Les marqueurs de ${event.snapshot.name} passent sur ${t.name}.`);
      },
    },
  ],
  activated: [
    {
      label: "{4}{W} : déplace des marqueurs d'un permanent que tu contrôles vers un second",
      cost: { mana: "{4}{W}" },
      targets: [
        { kind: "permanentYouControl", label: "Cible : le permanent qui perd des marqueurs" },
        { kind: "permanentYouControl", label: "Cible : un second permanent que tu contrôles" },
      ],
      resolve: ({ state, controller, targets }) => {
        const a = alive(state, targetCard(targets[0]));
        const b = alive(state, targetCard(targets[1]));
        if (!a || !b || a.iid === b.iid) return;
        moveCountersStep(state, controller, a.iid, b.iid, Object.keys(a.counters).filter((k) => a.counters[k] > 0), 0);
      },
    },
  ],
});

function moveCountersStep(state: GameState, player: number, from: string, to: string, kinds: string[], i: number) {
  const a = alive(state, from);
  const b = alive(state, to);
  if (!a || !b) return;
  while (i < kinds.length && (a.counters[kinds[i]] ?? 0) <= 0) i++;
  if (i >= kinds.length) return;
  const n = a.counters[kinds[i]];
  ask(state, {
    kind: "chooseMode",
    player,
    prompt: `${a.name} → ${b.name} : combien de marqueurs « ${kinds[i]} » déplacer ? (0 à ${n})`,
    modes: Array.from({ length: n + 1 }, (_, k) => String(k)),
    key: "gvDefMove",
    data: { from, to, kinds, i },
  });
}
defineChoice("gvDefMove", (_db, state, player, answer, data) => {
  const kinds = data.kinds as string[];
  const i = data.i as number;
  const a = alive(state, data.from as string);
  const b = alive(state, data.to as string);
  if (!a || !b) return;
  const m = Math.min(answer.mode ?? 0, a.counters[kinds[i]] ?? 0);
  if (m > 0) {
    addCounters(state, a.iid, kinds[i], -m, true);
    addCounters(state, b.iid, kinds[i], m);
    log(state, `${playerName(state, player)} déplace ${m} marqueur(s) « ${kinds[i]} » de ${a.name} sur ${b.name}.`);
  }
  moveCountersStep(state, player, a.iid, b.iid, kinds, i + 1);
});

const typesOf = (card: Card) =>
  frontType(card)
    .split(" — ")[0]
    .split(" ")
    .filter((w) => ["Artifact", "Creature", "Enchantment", "Planeswalker", "Land", "Battle", "Kindred", "Instant", "Sorcery"].includes(w));

defineCard("Martyr's Bond", {
  complete: true,
  triggered: [
    {
      label: "Ce permanent ou un autre permanent non-terrain à toi va au cimetière : chaque adversaire sacrifie un permanent de son choix partageant un type de carte",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && !isLand(cardData(db, e.snapshot)),
      resolve: ({ db, state, controller, event }) => {
        if (!event.snapshot) return;
        const types = typesOf(cardData(db, event.snapshot));
        for (const o of opponents(state, controller)) {
          const options = battlefieldOf(state, o)
            .filter((i) => typesOf(cardData(db, i)).some((t) => types.includes(t)))
            .map((i) => i.iid);
          if (!options.length) continue;
          if (options.length === 1) sacrifice(state, options[0]);
          else choose(state, o, `Martyr's Bond : sacrifie un permanent partageant un type avec ${event.snapshot.name} (${types.join(", ")}).`, options, 1, 1, "gvMartyrSac");
        }
      },
    },
  ],
});
defineChoice("gvMartyrSac", (_db, state, _p, answer) => void (answer.iids?.[0] && sacrifice(state, answer.iids[0])));

defineCard("Attrition", {
  complete: true,
  activated: [
    {
      label: "{B}, sacrifie une créature : détruis la créature non noire ciblée",
      cost: { mana: "{B}", sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      targets: [{ kind: "nonblackCreature", label: "Cible : une créature non noire" }],
      resolve: ({ db, state, targets }) => void (alive(state, targetCard(targets[0])) && destroy(state, db, targetCard(targets[0])!)),
    },
  ],
});

defineCard("Grave Pact", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi meurt : chaque autre joueur sacrifie une créature de son choix",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)),
      resolve: ({ db, state, controller }) => {
        for (const p of state.players) {
          if (p.id === controller || p.lost) continue;
          const options = myCreatures(db, state, p.id).map((i) => i.iid);
          if (!options.length) continue;
          if (options.length === 1) sacrifice(state, options[0]);
          else choose(state, p.id, "Grave Pact : sacrifie une créature.", options, 1, 1, "gvMartyrSac");
        }
      },
    },
  ],
});

defineCard("Moldervine Reclamation", {
  complete: true,
  triggered: [
    {
      label: "Une créature à toi meurt : gagne 1 PV et pioche une carte",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Divine Visitation", { complete: true }); // jetons de créature remplacés par des Anges 4/4 blancs avec le vol et la vigilance : ops.ts

defineCard("Gatewatch Beacon", {
  complete: true,
  etb: { withCounters: { loyalty: 3 } },
  triggered: [
    {
      label: "Un planeswalker à toi arrive : tu peux déplacer un marqueur de loyauté de ce permanent sur lui",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.iid !== me.iid && o.zone === "battlefield" && o.controller === me.controller && isPlaneswalker(cardData(db, o)) && (me.counters.loyalty ?? 0) > 0;
      },
      resolve: ({ state, controller, source, event }) => {
        if (!source || !event.iid || (source.counters.loyalty ?? 0) <= 0) return;
        askYesNo(state, controller, `Gatewatch Beacon : déplacer un marqueur de loyauté sur ${state.cards[event.iid].name} ?`, "gvBeaconMove", { beacon: source.iid, pw: event.iid });
      },
    },
  ],
});
defineChoice("gvBeaconMove", (_db, state, _p, answer, data) => {
  const beacon = alive(state, data.beacon as string);
  const pw = alive(state, data.pw as string);
  if (!answer.yes || !beacon || !pw || (beacon.counters.loyalty ?? 0) <= 0) return;
  addCounters(state, beacon.iid, "loyalty", -1, true);
  addCounters(state, pw.iid, "loyalty", 1);
  log(state, `Gatewatch Beacon : un marqueur de loyauté passe sur ${pw.name}.`);
});

defineCard("Champions from Beyond", {
  complete: true,
  triggered: [
    {
      label: "Arrivée : crée X jetons Héros 1/1 incolores",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => void make(state, controller, HERO, source?.castX ?? 0),
    },
    {
      label: "Groupe léger : attaque avec quatre créatures ou plus : regard 2, puis pioche une carte",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller && (e.iids?.length ?? 0) >= 4,
      resolve: ({ state, controller }) => scry(state, controller, 2, { draw: 1 }),
    },
    {
      label: "Groupe complet : attaque avec huit créatures ou plus : elles gagnent +4/+4 jusqu'à la fin du tour",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller && (e.iids?.length ?? 0) >= 8,
      resolve: ({ state, event }) => {
        for (const iid of event.iids ?? []) if (alive(state, iid)) pump(state, iid, 4, 4);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Oracle of Mul Daya", {
  complete: true, // terrain supplémentaire (game/lands.ts) et dessus de la bibliothèque révélé : texte lu par le moteur
  statics: [
    {
      label: "Jouer des terrains depuis le dessus de la bibliothèque",
      appliesTo: (db, state, me, o) => o.zone === "library" && o.owner === me.controller && state.players[me.controller].library[0] === o.iid && isLand(cardData(db, o)),
      landFromTop: true,
    },
  ],
});

defineCard("Woodfall Primus", {
  complete: true,
  triggered: [
    {
      label: "Arrivée : détruis le permanent non-créature ciblé",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un permanent non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, targets }) => void (alive(state, targetCard(targets[0])) && destroy(state, db, targetCard(targets[0])!)),
    },
    {
      label: "Persistance : revient avec un marqueur -1/-1 si elle n'en avait pas",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && !((e.snapshot?.counters["-1/-1"] ?? 0) > 0) && !e.snapshot?.isToken,
      resolve: ({ db, state, event }) => {
        const iid = event.iid;
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "battlefield");
        const back = state.cards[iid];
        if (back?.zone !== "battlefield") return;
        fixEtbController(state, iid, back.owner);
        applyEtbRules(db, state, iid, 0);
        addCounters(state, iid, "-1/-1", 1);
        log(state, `${back.name} revient avec un marqueur -1/-1 (persistance).`);
      },
    },
  ],
});

defineCard("Pir, Imaginative Rascal", {
  complete: true, // un marqueur de plus de chaque sorte : ops.ts (addCounters)
  triggered: [
    {
      label: "Partenaire avec Toothy : un joueur ciblé peut mettre Toothy de sa bibliothèque dans sa main",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const toothy = state.players[t.player].library.find((i) => state.cards[i]?.name === "Toothy, Imaginary Friend");
        if (toothy) askYesNo(state, t.player, "Mettre Toothy, Imaginary Friend dans ta main (puis mélanger) ?", "gvToothy", { iid: toothy });
      },
    },
  ],
});
defineChoice("gvToothy", (_db, state, player, answer, data) => {
  if (answer.yes && state.cards[data.iid as string]?.zone === "library") {
    moveCard(state, data.iid as string, "hand");
    log(state, `${playerName(state, player)} prend Toothy, Imaginary Friend.`);
  }
  shuffle(state, state.players[player].library);
});

defineCard("Ophiomancer", {
  complete: true,
  triggered: [
    {
      label: "Au début de chaque entretien, si tu ne contrôles aucun Serpent : crée un jeton Serpent 1/1 noir avec le contact mortel",
      event: "upkeep",
      condition: (db, state, me) => noSnake(db, state, me.controller),
      resolve: ({ db, state, controller }) => void (noSnake(db, state, controller) && make(state, controller, SNAKE)),
    },
  ],
});
const noSnake = (db: CardDb, state: GameState, player: number) => !myCreatures(db, state, player).some((i) => hasCreatureType(db, state, i, "Snake"));

// ───────────────────────── Sorts ─────────────────────────

spell("Increasing Devotion", {
  targets: [],
  summary: "Crée cinq jetons Humain 1/1 blancs (dix si lancé depuis le cimetière). Flashback {7}{W}{W}.",
  resolve: ({ state, controller }) => void make(state, controller, HUMAN, 5),
  alt: [{ key: "flashback", label: "Flashback {7}{W}{W} (depuis le cimetière)", cost: "{7}{W}{W}", targets: [], fromGraveyard: true, resolve: ({ state, controller }) => void make(state, controller, HUMAN, 10) }],
});

spell(
  "Hour of Reckoning",
  {
    targets: [],
    summary: "Convocation. Détruit toutes les créatures non-jetons.",
    resolve: ({ db, state }) => {
      for (const iid of [...state.battlefield]) {
        const c = state.cards[iid];
        if (c && !c.isToken && isCreature(cardData(db, c))) destroy(state, db, iid);
      }
    },
  },
  { activated: [convoke] },
);

spell("Martial Coup", {
  targets: [],
  summary: "Crée X jetons Soldat 1/1 blancs. Si X est 5 ou plus, détruit toutes les autres créatures.",
  resolve: ({ db, state, controller, x }) => {
    const made = make(state, controller, SOLDIER, x);
    if (x < 5) return;
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && !made.includes(iid) && isCreature(cardData(db, c))) destroy(state, db, iid);
    }
  },
});

spell("Skyshroud Claim", {
  targets: [],
  summary: "Cherche jusqu'à deux cartes Forêt et les met sur le champ de bataille, puis mélange.",
  resolve: ({ db, state, controller }) =>
    searchLibrary(db, state, controller, (c) => isLand(c) && /\bForest\b/.test(c.typeLine.split("—")[1] ?? ""), { to: "battlefield", max: 2, prompt: "Choisis jusqu'à deux cartes Forêt." }),
});

// Collective Effort : escalade — engager une créature dégagée pour chaque mode en plus du premier.
{
  const script = modalSpell({
    cost: "{1}{W}{W}",
    pick: "any",
    summary: "Escalade (engager une créature dégagée par mode en plus du premier). Détruit une créature de force 4+, un enchantement, et/ou un marqueur +1/+1 sur chaque créature d'un joueur.",
    modes: [
      {
        name: "Détruire la créature ciblée de force 4 ou plus",
        targets: [{ kind: "creature", label: "Cible : une créature de force 4 ou plus", where: (state, db, iid) => power(db, state, state.cards[iid]) >= 4 }],
        run: ({ db, state }, t) => void (alive(state, targetCard(t[0])) && destroy(state, db, targetCard(t[0])!)),
      },
      {
        name: "Détruire l'enchantement ciblé",
        targets: [{ kind: "enchantment", label: "Cible : un enchantement" }],
        run: ({ db, state }, t) => void (alive(state, targetCard(t[0])) && destroy(state, db, targetCard(t[0])!)),
      },
      {
        name: "Un marqueur +1/+1 sur chaque créature d'un joueur ciblé",
        targets: [{ kind: "player", label: "Cible : un joueur" }],
        run: ({ db, state }, t) => {
          const p = t[0];
          if (p?.kind !== "player") return;
          for (const c of myCreatures(db, state, p.player)) addCounters(state, c.iid, "+1/+1", 1);
        },
      },
    ],
  });
  for (const alt of script.alt ?? []) {
    const combo = script.modal!.entries.find((e) => e.key === alt.key)!.combo;
    if (combo.length > 1) alt.additional = { label: `${combo.length - 1} créature(s) dégagée(s) à engager (escalade)`, zone: "battlefield", tap: true, count: combo.length - 1, filter: (db, _s, inst) => !inst.tapped && isCreature(cardData(db, inst)) };
  }
  spell("Collective Effort", script);
}

// Season of the Burrow : jusqu'à cinq {P} de modes répétables ; les modes s'appliquent dans l'ordre imprimé, les cibles sont choisies à la résolution.
const BURROW_MODES = [
  { pips: 1, label: "{P} : crée un jeton Lapin 1/1 blanc" },
  { pips: 2, label: "{P}{P} : exile un permanent non-terrain ciblé ; son contrôleur pioche une carte" },
  { pips: 3, label: "{P}{P}{P} : ramène un permanent de valeur de mana 3 ou moins de ton cimetière avec un marqueur indestructible" },
];
function askBurrow(state: GameState, player: number, counts: number[]) {
  const left = 5 - counts.reduce((n, k, i) => n + k * BURROW_MODES[i].pips, 0);
  const modes = BURROW_MODES.filter((m) => m.pips <= left);
  const chosen = counts.map((k, i) => (k ? `${k}× mode ${i + 1}` : "")).filter(Boolean).join(", ") || "aucun";
  ask(state, { kind: "chooseMode", player, prompt: `Season of the Burrow : choisis un mode (${left} {P} restant(s) ; déjà : ${chosen}).`, modes: [...modes.map((m) => m.label), "Terminer"], key: "gvBurrow", data: { counts, n: modes.length } });
}
spell("Season of the Burrow", { targets: [], summary: "Jusqu'à cinq {P} de modes (répétables).", resolve: ({ state, controller }) => askBurrow(state, controller, [0, 0, 0]) });
defineChoice("gvBurrow", (db, state, player, answer, data) => {
  const counts = [...(data.counts as number[])];
  const mode = answer.mode ?? 0;
  if (mode < (data.n as number)) {
    counts[mode]++;
    if (5 - counts.reduce((n, k, i) => n + k * BURROW_MODES[i].pips, 0) > 0) return askBurrow(state, player, counts);
  }
  log(state, `${playerName(state, player)} choisit : ${counts.map((k, i) => `${k}× mode ${i + 1}`).join(", ")}.`);
  burrowStep(db, state, player, counts);
});
function burrowStep(db: CardDb, state: GameState, player: number, counts: number[]) {
  if (counts[0] > 0) {
    make(state, player, RABBIT, counts[0]);
    return burrowStep(db, state, player, [0, counts[1], counts[2]]);
  }
  if (counts[1] > 0) {
    const options = targetOptions(db, state, { kind: "nonlandPermanent", label: "" }, player);
    const next = [0, counts[1] - 1, counts[2]];
    if (!options.length) return burrowStep(db, state, player, [0, 0, counts[2]]);
    return choose(state, player, `Season of the Burrow : quel permanent non-terrain exiler ? (encore ${counts[1]})`, options, 1, 1, "gvBurrowExile", { next });
  }
  if (counts[2] > 0) {
    const options = state.players[player].graveyard.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return isPermanentCard(c) && c.cmc <= 3;
    });
    const next = [0, 0, counts[2] - 1];
    if (!options.length) return;
    return choose(state, player, `Season of the Burrow : quel permanent de valeur de mana 3 ou moins ramener ? (encore ${counts[2]})`, options, 1, 1, "gvBurrowReturn", { next });
  }
}
defineChoice("gvBurrowExile", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) {
    const owner = c.controller;
    moveCard(state, c.iid, "exile");
    log(state, `${c.name} est exilé.`);
    drawCards(state, owner, 1);
  }
  burrowStep(db, state, player, data.next as number[]);
});
defineChoice("gvBurrowReturn", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.players[player].graveyard.includes(iid)) {
    const back = reanimate(db, state, iid, player);
    if (back) addCounters(state, back.iid, "indestructible", 1);
  }
  burrowStep(db, state, player, data.next as number[]);
});

// ───────────────────────── Planeswalkers ─────────────────────────

defineCard("Nissa, Vital Force", {
  complete: true,
  activated: [
    {
      label: "+1 : dégage le terrain ciblé que tu contrôles ; jusqu'à ton prochain tour, c'est un Élémentaire 5/5 avec la célérité (toujours un terrain)",
      cost: { loyalty: 1 },
      targets: [{ kind: "land", label: "Cible : un terrain que tu contrôles", where: yourLand }],
      resolve: ({ state, controller, targets }) => {
        const land = alive(state, targetCard(targets[0]));
        if (!land) return;
        untap(state, land);
        land.animated = { power: 5, toughness: 5, type: "Elemental", keywords: ["Haste"], lasting: true, untilTurnOf: controller };
        log(state, `${land.name} devient un Élémentaire 5/5 avec la célérité jusqu'à ton prochain tour.`);
      },
    },
    {
      label: "−3 : ramène dans ta main la carte de permanent ciblée de ton cimetière",
      cost: { loyalty: -3 },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent de ton cimetière", where: (state, db, iid) => isPermanentCard(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
    {
      label: "−6 : tu obtiens un emblème « chaque fois qu'un terrain arrive sous ton contrôle, tu peux piocher une carte »",
      cost: { loyalty: -6 },
      resolve: ({ state, controller }) => emblem(state, controller, "gvNissaVF", "chaque fois qu'un terrain arrive sous ton contrôle, tu peux piocher une carte"),
    },
  ],
});
defineEmblemTrigger("gvNissaVF", {
  label: "Emblème de Nissa : un terrain arrive, tu peux piocher une carte",
  event: "landfall",
  condition: (_db, state, player, e) => e.player === player && !!e.iid && state.cards[e.iid]?.controller === player,
  resolve: ({ state, controller }) => askYesNo(state, controller, "Emblème de Nissa : piocher une carte ?", "gvNissaDraw", {}),
});
defineChoice("gvNissaDraw", (_db, state, player, answer) => void (answer.yes && drawCards(state, player, 1)));

defineCard("Nissa, Voice of Zendikar", {
  complete: true,
  activated: [
    { label: "+1 : crée un jeton Plante 0/1 vert", cost: { loyalty: 1 }, resolve: ({ state, controller }) => void make(state, controller, PLANT) },
    {
      label: "−2 : un marqueur +1/+1 sur chaque créature que tu contrôles",
      cost: { loyalty: -2 },
      resolve: ({ db, state, controller }) => {
        for (const c of myCreatures(db, state, controller)) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
    {
      label: "−7 : gagne X PV et pioche X cartes (X = nombre de terrains que tu contrôles)",
      cost: { loyalty: -7 },
      resolve: ({ db, state, controller }) => {
        const x = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length;
        gainLife(state, controller, x);
        drawCards(state, controller, x);
      },
    },
  ],
});

defineCard("Elspeth, Knight-Errant", {
  complete: true,
  activated: [
    { label: "+1 : crée un jeton Soldat 1/1 blanc", cost: { loyalty: 1 }, resolve: ({ state, controller }) => void make(state, controller, SOLDIER) },
    {
      label: "+1 : la créature ciblée gagne +3/+3 et le vol jusqu'à la fin du tour",
      cost: { loyalty: 1 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        pump(state, c.iid, 3, 3);
        grantUntilEndOfTurn(state, c.iid, "Flying");
      },
    },
    {
      label: "−8 : tu obtiens un emblème « tes artefacts, créatures, enchantements et terrains sont indestructibles »",
      cost: { loyalty: -8 },
      resolve: ({ state, controller }) => emblem(state, controller, "gvElspethKE", "tes artefacts, créatures, enchantements et terrains sont indestructibles"),
    },
  ],
});
defineEmblemStatic("gvElspethKE", {
  appliesTo: (db, _s, _p, other) => {
    const c = cardData(db, other);
    return isArtifact(c) || isCreature(c) || isEnchantment(c) || isLand(c);
  },
  keywords: ["Indestructible"],
});

defineCard("Garruk Wildspeaker", {
  complete: true,
  activated: [
    {
      label: "+1 : dégage deux terrains ciblés",
      cost: { loyalty: 1 },
      targets: [
        { kind: "land", label: "Cible : un terrain (à toi)", where: yourLand },
        { kind: "land", label: "Cible : un second terrain (à toi)", where: yourLand },
      ],
      resolve: ({ state, targets }) => {
        for (const t of targets) {
          const land = alive(state, targetCard(t));
          if (land) untap(state, land);
        }
      },
    },
    { label: "−1 : crée un jeton Bête 3/3 vert", cost: { loyalty: -1 }, resolve: ({ state, controller }) => void make(state, controller, BEAST) },
    {
      label: "−4 : tes créatures gagnent +3/+3 et le piétinement jusqu'à la fin du tour",
      cost: { loyalty: -4 },
      resolve: ({ db, state, controller }) => {
        for (const c of myCreatures(db, state, controller)) {
          pump(state, c.iid, 3, 3);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
      },
    },
  ],
});

defineCard("Vivien Reid", {
  complete: true,
  activated: [
    {
      label: "+1 : regarde les quatre cartes du dessus ; tu peux révéler une créature ou un terrain et le prendre en main, le reste va au-dessous",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        if (!top.length) return;
        const options = top.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isCreature(c) || isLand(c);
        });
        if (options.length) choose(state, controller, "Vivien Reid : quelle créature ou terrain prendre en main ? (le reste va au-dessous dans un ordre aléatoire)", options, 0, 1, "gvVivienTake", { top });
        else bottomRandom(state, top);
      },
    },
    {
      label: "−3 : détruis l'artefact, l'enchantement ou la créature avec le vol ciblé",
      cost: { loyalty: -3 },
      targets: [
        {
          kind: "permanent",
          label: "Cible : un artefact, un enchantement ou une créature avec le vol",
          where: (state, db, iid) => {
            const inst = state.cards[iid];
            const c = cardData(db, inst);
            return isArtifact(c) || isEnchantment(c) || (isCreature(c) && hasKeyword(db, state, inst, "Flying"));
          },
        },
      ],
      resolve: ({ db, state, targets }) => void (alive(state, targetCard(targets[0])) && destroy(state, db, targetCard(targets[0])!)),
    },
    {
      label: "−8 : tu obtiens un emblème « tes créatures ont +2/+2, la vigilance, le piétinement et sont indestructibles »",
      cost: { loyalty: -8 },
      resolve: ({ state, controller }) => emblem(state, controller, "gvVivien", "tes créatures ont +2/+2 et ont la vigilance, le piétinement et l'indestructible"),
    },
  ],
});
function bottomRandom(state: GameState, iids: string[]) {
  const rest = iids.filter((i) => state.cards[i]?.zone === "library");
  shuffle(state, rest);
  for (const iid of rest) moveCard(state, iid, "library", "bottom");
}
defineChoice("gvVivienTake", (_db, state, player, answer, data) => {
  const chosen = answer.iids?.[0];
  if (chosen && state.cards[chosen]?.zone === "library") {
    moveCard(state, chosen, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[chosen].name} et le prend en main.`);
  }
  bottomRandom(state, (data.top as string[]).filter((i) => i !== chosen));
});
defineEmblemStatic("gvVivien", {
  appliesTo: (db, _s, _p, other) => isCreature(cardData(db, other)),
  power: 2,
  toughness: 2,
  keywords: ["Vigilance", "Trample", "Indestructible"],
});

defineCard("Garruk, Cursed Huntsman", {
  complete: true,
  activated: [
    {
      label: "0 : crée deux jetons Loup 2/2 noirs et verts (« quand ce jeton meurt, mets un marqueur de loyauté sur chaque Garruk que tu contrôles »)",
      cost: { loyalty: 0 },
      resolve: ({ state, controller }) => void make(state, controller, WOLF, 2),
    },
    {
      label: "−3 : détruis la créature ciblée, puis pioche une carte",
      cost: { loyalty: -3 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, controller, targets }) => {
        if (alive(state, targetCard(targets[0]))) destroy(state, db, targetCard(targets[0])!);
        drawCards(state, controller, 1);
      },
    },
    {
      label: "−6 : tu obtiens un emblème « tes créatures ont +3/+3 et le piétinement »",
      cost: { loyalty: -6 },
      resolve: ({ state, controller }) => emblem(state, controller, "gvGarrukCH", "tes créatures ont +3/+3 et le piétinement"),
    },
  ],
});
defineEmblemStatic("gvGarrukCH", {
  appliesTo: (db, _s, _p, other) => isCreature(cardData(db, other)),
  power: 3,
  toughness: 3,
  keywords: ["Trample"],
});
// Jeton Loup de Garruk : le script est lié au nom « Wolf » ; seul le jeton avec ce texte se déclenche.
defineCard("Wolf", {
  triggered: [
    {
      label: "Ce jeton meurt : un marqueur de loyauté sur chaque Garruk que tu contrôles",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && /loyalty counter on each Garruk/.test(e.snapshot?.token?.oracleText ?? ""),
      resolve: ({ db, state, controller }) => {
        for (const g of battlefieldOf(state, controller)) if (isPlaneswalker(cardData(db, g)) && /\bGarruk\b/.test(cardData(db, g).typeLine)) addCounters(state, g.iid, "loyalty", 1);
      },
    },
  ],
});

defineCard("Kaya, Ghost Assassin", {
  complete: true,
  activated: [
    {
      label: "0 : exile Kaya ou jusqu'à une créature ciblée ; elle revient au début de ton prochain entretien. Tu perds 2 PV",
      cost: { loyalty: 0 },
      anyTargets: { spec: { kind: "creature", label: "Cible : une créature" }, prompt: "Kaya : exiler une créature ciblée ou Kaya elle-même (aucune cible = Kaya).", max: 1 },
      resolve: (ctx) => {
        loseLife(ctx.state, ctx.controller, 2);
        const options = [...(ctx.source ? [ctx.source.iid] : []), ...liveIids(ctx)];
        choose(ctx.state, ctx.controller, "Kaya : exiler Kaya ou la créature ciblée (elle revient au début de ton prochain entretien).", options, 1, 1, "gvKayaExile", {});
      },
    },
    {
      label: "−1 : chaque adversaire perd 2 PV et tu gagnes 2 PV",
      cost: { loyalty: -1 },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 2);
        gainLife(state, controller, 2);
      },
    },
    {
      label: "−2 : chaque adversaire défausse une carte et tu pioches une carte",
      cost: { loyalty: -2 },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) if (state.players[o].hand.length) ask(state, { kind: "discard", player: o, count: 1 });
        drawCards(state, controller, 1);
      },
    },
  ],
});
defineChoice("gvKayaExile", (_db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  moveCard(state, c.iid, "exile");
  log(state, `${c.name} est exilé jusqu'au début de ton prochain entretien.`);
  if (state.cards[c.iid]?.zone === "exile") (state.upkeepDelayed ??= []).push({ key: "gvKayaBack", controller: player, data: { iid: c.iid } });
});
defineChoice("gvKayaBack", (db, state, player, _a, data) => {
  // « Au début de ton prochain entretien » : si ce n'est pas encore ton tour, on attend le suivant.
  if (!isActive(state, player)) return void (state.upkeepDelayed ??= []).push({ key: "gvKayaBack", controller: player, data });
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "exile") return;
  putOnto(db, state, iid, state.cards[iid].owner);
  log(state, `${state.cards[iid].name} revient sur le champ de bataille sous le contrôle de son propriétaire.`);
});
