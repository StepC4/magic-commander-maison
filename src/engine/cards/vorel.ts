// Cartes du deck « Vorel of the Hull Clade » de Stéphane (ajout du 2026-12-05) : marqueurs (doubler, proliférer),
// artefacts à marqueurs de charge, évolution, greffe.
// Règles générales ajoutées au moteur pour ces cartes :
// - ops.ts : Doubling Season (jetons et marqueurs doublés), Master Biomancer (marqueurs et type Mutant à l'arrivée) ;
// - game.ts : Fog (blessures de combat prévenues), Twenty-Toed Toad (main de vingt cartes), Unwinding Clock (artefacts dégagés
//   pendant l'étape de dégagement des autres), événement « untapStep » (The Millennium Calendar),
//   coût « retirer un marqueur d'un permanent » (Power Conduit) ;
// - bristly.ts : proliférer (exporté).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type SpellScript, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isLand, isLegendary, power, subtypes, toughness } from "../characteristics.ts";
import { adapt, ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, copySpell, offerNewTargets } from "../game.ts";
import { addCounters, addPoison, gainLife, createToken, destroy, drawCards, log, loseLife, moveCard, opponents, playerName, shuffle, tokenDef, vorinclexScale, winGame } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, filterMana, targetCard } from "./brago.ts";
import { proliferate } from "./bristly.ts";
import { choose } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const yours: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;
const spell = (name: string, s: SpellScript) => defineCard(name, { complete: true, spell: s });

/** Dégage un permanent. */
function untap(state: GameState, inst: CardInstance) {
  if (!inst.tapped) return;
  inst.tapped = false;
  state.events.push({ kind: "untapped", iid: inst.iid, player: inst.controller });
}

/** Double chaque sorte de marqueur d'un permanent. */
function doubleCounters(state: GameState, iid: string) {
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  for (const [k, n] of Object.entries({ ...inst.counters })) if (n > 0) addCounters(state, iid, k, n);
}

const hasCounters = (inst: CardInstance) => Object.values(inst.counters).some((n) => n > 0);
const totalCounters = (inst: CardInstance) => Object.values(inst.counters).reduce((a, n) => a + Math.max(0, n), 0);

const chargeOn = (label: string): ActivatedAbility["targets"] => [{ kind: "artifact", label }];
const putCharge = (n: number): ActivatedAbility["resolve"] => ({ state, targets }) => {
  const t = alive(state, targetCard(targets[0]));
  if (t) addCounters(state, t.iid, "charge", n);
};

const sacSelf = { sacrificeSelf: true } as const;

// ───────────────────────── Évolution et greffe ─────────────────────────

/** Évolution : une créature qui arrive sous ton contrôle a plus de force ou d'endurance que la source. */
const evolves = (db: CardDb, state: GameState, me: CardInstance, iid: string | undefined) => {
  const o = alive(state, iid);
  return !!o && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && (power(db, state, o) > power(db, state, me) || toughness(db, state, o) > toughness(db, state, me));
};
const evolve: TriggeredAbility = {
  label: "Évolution : une créature plus grosse arrive, un marqueur +1/+1",
  event: "etb",
  condition: (db, state, me, e) => evolves(db, state, me, e.iid),
  resolve: ({ db, state, source, event }) => {
    // Condition vérifiée aussi à la résolution.
    if (source && source.zone === "battlefield" && evolves(db, state, source, event.iid)) addCounters(state, source.iid, "+1/+1", 1);
  },
};

// ───────────────────────── Terrains ─────────────────────────

defineCard("Flooded Grove", {
  complete: true,
  activated: [
    filterMana("{G/U}, {T} : ajouter {G}{G}", "{G/U}", ["G", "G"]),
    filterMana("{G/U}, {T} : ajouter {G}{U}", "{G/U}", ["G", "U"]),
    filterMana("{G/U}, {T} : ajouter {U}{U}", "{G/U}", ["U", "U"]),
  ],
});

defineCard("Rejuvenating Springs", { complete: true, etb: { tapped: true, untappedIf: (_db, state, player) => opponents(state, player).length >= 2 } });

defineCard("Karn's Bastion", {
  complete: true,
  activated: [{ label: "{4}, {T} : proliférer", cost: { mana: "{4}", tap: true }, resolve: ({ state, controller }) => proliferate(state, controller) }],
});

/** Marqueurs de stockage : {T} en pose un ; {T} + retirer N marqueurs : N manas de la couleur. */
function storageLand(name: string, color: "G" | "U") {
  defineCard(name, {
    complete: true,
    activated: [
      { label: "{T} : un marqueur de stockage", cost: { tap: true }, resolve: ({ state, source }) => source && addCounters(state, source.iid, "storage", 1) },
      {
        label: `{T}, retirer des marqueurs de stockage : {${color}} par marqueur retiré`,
        cost: { tap: true },
        isMana: true,
        resolve: ({ state, controller, source }) => {
          const n = source?.counters.storage ?? 0;
          if (!source || n <= 0) return;
          const modes = Array.from({ length: n + 1 }, (_, i) => String(i));
          ask(state, { kind: "chooseMode", player: controller, prompt: `${name} : combien de marqueurs de stockage retirer (un {${color}} chacun) ?`, modes, key: "voStorage", data: { iid: source.iid, color } });
        },
      },
    ],
  });
}
defineChoice("voStorage", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  const n = Math.min(answer.mode ?? 0, inst?.counters.storage ?? 0);
  if (!inst || n <= 0) return;
  addCounters(state, inst.iid, "storage", -n, true);
  state.players[player].manaPool[data.color as "G" | "U"] += n;
  log(state, `${playerName(state, player)} retire ${n} marqueur(s) de stockage de ${inst.name} et ajoute ${n} {${data.color}}.`);
});
storageLand("Rushwood Grove", "G");
storageLand("Saprazzan Cove", "U");

defineCard("Myriad Landscape", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : chercher jusqu'à deux terrains de base qui partagent un type de terrain (engagés)",
      cost: { mana: "{2}", tap: true, ...sacSelf },
      resolve: ({ db, state, controller }) => {
        state.events.push({ kind: "search", player: controller });
        const p = state.players[controller];
        const basics = p.library.filter((i) => cardData(db, state.cards[i]).typeLine.includes("Basic"));
        if (!basics.length) {
          log(state, `${playerName(state, controller)} ne trouve aucun terrain de base.`);
          shuffle(state, p.library);
          return;
        }
        choose(state, controller, "Myriad Landscape : choisis un premier terrain de base (il arrive engagé).", basics, 0, 1, "voMyriad1");
      },
    },
  ],
});
const landTypes = (db: CardDb, state: GameState, iid: string) => subtypes(cardData(db, state.cards[iid]));
function fetchTapped(db: CardDb, state: GameState, player: number, iid: string) {
  const inst = state.cards[iid];
  if (inst?.zone !== "library") return;
  moveCard(state, iid, "battlefield");
  inst.tapped = true;
  applyEtbRules(db, state, iid, 0, true);
  log(state, `${playerName(state, player)} met ${inst.name} sur le champ de bataille (engagé).`);
}
defineChoice("voMyriad1", (db, state, player, answer) => {
  const first = answer.iids?.[0];
  if (!first || state.cards[first]?.zone !== "library") return shuffle(state, state.players[player].library);
  const types = landTypes(db, state, first);
  fetchTapped(db, state, player, first);
  const second = state.players[player].library.filter((i) => cardData(db, state.cards[i]).typeLine.includes("Basic") && landTypes(db, state, i).some((t) => types.includes(t)));
  if (!second.length) return shuffle(state, state.players[player].library);
  choose(state, player, "Myriad Landscape : choisis un second terrain de base du même type (il arrive engagé).", second, 0, 1, "voMyriad2");
});
defineChoice("voMyriad2", (db, state, player, answer) => {
  if (answer.iids?.[0]) fetchTapped(db, state, player, answer.iids[0]);
  shuffle(state, state.players[player].library);
});

/** Station : engager une autre créature pour mettre des marqueurs de charge égaux à sa force. */
defineCard("Uthros, Titanic Godcore", {
  complete: true,
  activated: [
    {
      label: "Station (engager une autre créature : marqueurs de charge égaux à sa force)",
      cost: { tapCreatures: { n: 1, label: "une autre créature", filter: (db, _s, inst) => isCreature(cardData(db, inst)) } },
      sorcery: true,
      resolve: ({ db, state, source, item }) => {
        const me = alive(state, source?.iid);
        const tapped = state.cards[(item.data?.costChoices as string[] | undefined)?.[0] ?? ""];
        if (!me || !tapped) return;
        const n = Math.max(0, power(db, state, tapped));
        if (n > 0) addCounters(state, me.iid, "charge", n);
        log(state, `${me.name} reçoit ${n} marqueur(s) de charge (${me.counters.charge ?? 0} au total).`);
      },
    },
    {
      label: "12+ : {U}, {T} : {U} par artefact que tu contrôles",
      cost: { mana: "{U}", tap: true },
      isMana: true,
      restriction: (_db, _s, inst) => ((inst.counters.charge ?? 0) >= 12 ? null : "Il faut 12 marqueurs de charge ou plus."),
      resolve: ({ db, state, controller }) => {
        const n = battlefieldOf(state, controller).filter((i) => isArtifact(cardData(db, i))).length;
        state.players[controller].manaPool.U += n;
        log(state, `${playerName(state, controller)} ajoute ${n} {U}.`);
      },
    },
  ],
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Simic Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {G}{U}", "{1}", ["G", "U"])] });

defineCard("Aetheric Amplifier", {
  complete: true, // {T} : un mana de n'importe quelle couleur : géré par le moteur
  activated: [
    {
      label: "{4}, {T} (rituel) : doubler les marqueurs d'un permanent ciblé",
      cost: { mana: "{4}", tap: true },
      sorcery: true,
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) doubleCounters(state, t.iid);
      },
    },
    {
      label: "{4}, {T} (rituel) : doubler tes marqueurs (poison, énergie)",
      cost: { mana: "{4}", tap: true },
      sorcery: true,
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        if (p.poison > 0) addPoison(state, controller, controller, p.poison);
        if ((p.energy ?? 0) > 0) p.energy = (p.energy ?? 0) + vorinclexScale(state, controller, p.energy ?? 0);
        log(state, `${p.name} double ses marqueurs (poison ${p.poison}, énergie ${p.energy ?? 0}).`);
      },
    },
  ],
});

defineCard("Coretapper", {
  complete: true,
  activated: [
    { label: "{T} : un marqueur de charge sur un artefact ciblé", cost: { tap: true }, targets: chargeOn("Cible : un artefact"), resolve: putCharge(1) },
    { label: "Sacrifier : deux marqueurs de charge sur un artefact ciblé", cost: { ...sacSelf }, targets: chargeOn("Cible : un artefact"), resolve: putCharge(2) },
  ],
});

defineCard("Darksteel Reactor", {
  complete: true, // indestructible : mot-clé géré par le moteur
  triggered: [
    {
      label: "Entretien : tu peux mettre un marqueur de charge",
      event: "upkeep",
      condition: yours,
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") askYesNo(state, controller, "Darksteel Reactor : mettre un marqueur de charge ?", "voReactor", { iid: source.iid });
      },
    },
    {
      label: "Vingt marqueurs de charge ou plus : tu gagnes la partie",
      event: "counters",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters.charge ?? 0) >= 20,
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield" && (source.counters.charge ?? 0) >= 20) winGame(state, controller, "Darksteel Reactor");
      },
    },
  ],
});
defineChoice("voReactor", (_db, state, _p, answer, data) => {
  const inst = alive(state, data.iid as string);
  if (answer.yes && inst) addCounters(state, inst.iid, "charge", 1);
});

defineCard("Energy Chamber", {
  complete: true,
  triggered: [
    {
      label: "Entretien : un marqueur +1/+1 sur un artefact-créature, ou un marqueur de charge sur un artefact non-créature",
      event: "upkeep",
      condition: yours,
      resolve: ({ db, state, controller }) => {
        const creatures = state.battlefield.filter((i) => isArtifact(cardData(db, state.cards[i])) && isCreature(cardData(db, state.cards[i])));
        const others = state.battlefield.filter((i) => isArtifact(cardData(db, state.cards[i])) && !isCreature(cardData(db, state.cards[i])));
        const modes: string[] = [];
        if (creatures.length) modes.push("Un marqueur +1/+1 sur un artefact-créature");
        if (others.length) modes.push("Un marqueur de charge sur un artefact non-créature");
        if (!modes.length) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Energy Chamber : choisis un mode.", modes, key: "voChamberMode", data: { creatures, others, first: creatures.length ? "creature" : "other", two: modes.length === 2 } });
      },
    },
  ],
});
defineChoice("voChamberMode", (_db, state, player, answer, data) => {
  const mode = data.two ? (answer.mode === 0 ? "creature" : "other") : (data.first as string);
  const options = (mode === "creature" ? data.creatures : data.others) as string[];
  choose(state, player, mode === "creature" ? "Energy Chamber : sur quel artefact-créature mettre un marqueur +1/+1 ?" : "Energy Chamber : sur quel artefact non-créature mettre un marqueur de charge ?", options, 1, 1, "voChamberTarget", { mode });
});
defineChoice("voChamberTarget", (_db, state, _p, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) addCounters(state, t.iid, data.mode === "creature" ? "+1/+1" : "charge", 1);
});

defineCard("Illusionist's Bracers", {
  complete: true, // Équipement {3} : géré par le moteur
  triggered: [
    {
      label: "Une capacité (hors mana) de la créature équipée est activée : la copier",
      event: "activated",
      condition: (_db, _s, me, e) => !!e.iid && me.attachedTo === e.iid,
      resolve: ({ db, state, controller, event }) => {
        const item = state.stack.find((s) => s.id === event.item);
        if (!item) return;
        const copy = copySpell(state, item, controller);
        log(state, `Illusionist's Bracers copie « ${item.label} ».`);
        offerNewTargets(db, state, controller, [copy.id]);
      },
    },
  ],
});

defineCard("Insight Engine", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : un marqueur de charge, puis pioche une carte par marqueur de charge",
      cost: { mana: "{2}", tap: true },
      resolve: ({ state, controller, source }) => {
        if (!source || source.zone !== "battlefield") return;
        addCounters(state, source.iid, "charge", 1);
        drawCards(state, controller, source.counters.charge ?? 0);
      },
    },
  ],
});

defineCard("Lux Cannon", {
  complete: true,
  activated: [
    { label: "{T} : un marqueur de charge", cost: { tap: true }, resolve: ({ state, source }) => source && addCounters(state, source.iid, "charge", 1) },
    {
      label: "{T}, retirer trois marqueurs de charge : détruire un permanent ciblé",
      cost: { tap: true, removeCounters: { kind: "charge", n: 3 } },
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
      },
    },
  ],
});

defineCard("Power Conduit", {
  complete: true,
  activated: [
    {
      label: "{T}, retirer un marqueur d'un de tes permanents : un marqueur de charge sur un artefact ciblé",
      cost: { tap: true, removeCounterFrom: { label: "Choisis le permanent dont retirer un marqueur" } },
      targets: chargeOn("Cible : un artefact"),
      resolve: putCharge(1),
    },
    {
      label: "{T}, retirer un marqueur d'un de tes permanents : un marqueur +1/+1 sur une créature ciblée",
      cost: { tap: true, removeCounterFrom: { label: "Choisis le permanent dont retirer un marqueur" } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Staff of Domination", {
  complete: true,
  activated: [
    { label: "{1} : dégager cet artefact", cost: { mana: "{1}" }, resolve: ({ state, source }) => source?.zone === "battlefield" && untap(state, source) },
    { label: "{2}, {T} : gagne 1 PV", cost: { mana: "{2}", tap: true }, resolve: ({ state, controller }) => gainLife(state, controller, 1) },
    {
      label: "{3}, {T} : dégager une créature ciblée",
      cost: { mana: "{3}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) untap(state, t);
      },
    },
    {
      label: "{4}, {T} : engager une créature ciblée",
      cost: { mana: "{4}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || t.tapped) return;
        t.tapped = true;
        state.events.push({ kind: "tapped", iid: t.iid, player: t.controller });
      },
    },
    { label: "{5}, {T} : pioche une carte", cost: { mana: "{5}", tap: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
  ],
});

defineCard("Surge Node", {
  complete: true,
  etb: { withCounters: { charge: 6 } },
  activated: [
    {
      label: "{1}, {T}, retirer un marqueur de charge : un marqueur de charge sur un artefact ciblé",
      cost: { mana: "{1}", tap: true, removeCounters: { kind: "charge", n: 1 } },
      targets: chargeOn("Cible : un artefact"),
      resolve: putCharge(1),
    },
  ],
});

const GOLEM = tokenDef("Golem", "Token Artifact Creature — Golem", 9, 9);
defineCard("Titan Forge", {
  complete: true,
  activated: [
    { label: "{3}, {T} : un marqueur de charge", cost: { mana: "{3}", tap: true }, resolve: ({ state, source }) => source && addCounters(state, source.iid, "charge", 1) },
    {
      label: "{T}, retirer trois marqueurs de charge : créer un Golem 9/9",
      cost: { tap: true, removeCounters: { kind: "charge", n: 3 } },
      resolve: ({ state, controller }) => {
        createToken(state, controller, GOLEM, 1);
        log(state, `${playerName(state, controller)} crée un Golem 9/9.`);
      },
    },
  ],
});

defineCard("The Millennium Calendar", {
  complete: true,
  triggered: [
    {
      label: "Tu dégages des permanents pendant ton étape de dégagement : autant de marqueurs de temps",
      event: "untapStep",
      condition: yours,
      resolve: ({ state, source, event }) => {
        if (source?.zone === "battlefield" && (event.amount ?? 0) > 0) addCounters(state, source.iid, "time", event.amount!);
      },
    },
    {
      label: "1 000 marqueurs de temps ou plus : le sacrifier, chaque adversaire perd 1 000 PV",
      event: "counters",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters.time ?? 0) >= 1000,
      resolve: ({ state, controller, source }) => {
        if (source?.zone !== "battlefield" || (source.counters.time ?? 0) < 1000) return;
        moveCard(state, source.iid, "graveyard");
        for (const o of opponents(state, controller)) loseLife(state, o, 1000);
        log(state, `The Millennium Calendar est sacrifié : chaque adversaire perd 1 000 PV.`);
      },
    },
  ],
  activated: [
    {
      label: "{2}, {T} : doubler les marqueurs de temps",
      cost: { mana: "{2}", tap: true },
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield" && (source.counters.time ?? 0) > 0) addCounters(state, source.iid, "time", source.counters.time);
      },
    },
  ],
});

defineCard("Unwinding Clock", { complete: true }); // artefacts dégagés pendant l'étape de dégagement des autres joueurs : game.ts

// ───────────────────────── Créatures ─────────────────────────

defineCard("Deepglow Skate", {
  complete: true,
  triggered: [
    {
      label: "Arrivée : doubler les marqueurs d'autant de permanents que tu veux",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const options = state.battlefield.filter((i) => hasCounters(state.cards[i]));
        choose(state, controller, "Deepglow Skate : choisis les permanents dont doubler chaque sorte de marqueurs.", options, 0, options.length, "voDouble");
      },
    },
  ],
});
defineChoice("voDouble", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) doubleCounters(state, iid);
  log(state, `${playerName(state, player)} double les marqueurs de ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "rien"}.`);
});

defineCard("Evolution Sage", {
  complete: true,
  triggered: [{ label: "Atterrissage : proliférer", event: "landfall", condition: yours, resolve: ({ state, controller }) => proliferate(state, controller) }],
});

defineCard("Fathom Mage", {
  complete: true,
  triggered: [
    evolve,
    {
      label: "Un marqueur +1/+1 est mis sur cette créature : tu peux piocher une carte",
      event: "counters",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.from === "+1/+1",
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") askYesNo(state, controller, "Fathom Mage : piocher une carte ?", "voFathomDraw", {});
      },
    },
  ],
});
defineChoice("voFathomDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

defineCard("Fertilid", {
  complete: true, // arrive avec deux marqueurs +1/+1 : compilé
  activated: [
    {
      label: "{1}{G}, retirer un marqueur +1/+1 : un joueur ciblé cherche un terrain de base (engagé)",
      cost: { mana: "{1}{G}", removeCounters: { kind: "+1/+1", n: 1 } },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ db, state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player" || state.players[t.player].lost) return;
        searchLibrary(db, state, t.player, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt: "Choisis un terrain de base (il arrive engagé)." });
      },
    },
  ],
});

defineCard("Flux Channeler", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : proliférer",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && !isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => proliferate(state, controller),
    },
  ],
});

/** Les deux capacités d'Ioreth et de Kiora's Follower : dégager. */
const untapOther = (label: string): TargetSpec => ({ kind: "permanent", label, where: (_s, _db, iid, src) => iid !== src });
defineCard("Ioreth of the Healing House", {
  complete: true,
  activated: [
    {
      label: "{T} : dégager un autre permanent ciblé",
      cost: { tap: true },
      targets: [untapOther("Cible : un autre permanent")],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) untap(state, t);
      },
    },
    {
      label: "{T} : dégager deux autres créatures légendaires ciblées",
      cost: { tap: true },
      targets: [0, 1].map((): TargetSpec => ({ kind: "creature", label: "Cible : une autre créature légendaire", where: (s, db, iid, src) => iid !== src && isLegendary(cardData(db, s.cards[iid])) })),
      resolve: ({ state, targets }) => {
        for (const t of targets) {
          const c = alive(state, targetCard(t));
          if (c) untap(state, c);
        }
      },
    },
  ],
});

defineCard("Kiora's Follower", {
  complete: true,
  activated: [
    {
      label: "{T} : dégager un autre permanent ciblé",
      cost: { tap: true },
      targets: [untapOther("Cible : un autre permanent")],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) untap(state, t);
      },
    },
  ],
});

defineCard("Managorger Hydra", {
  complete: true, // piétinement : mot-clé géré par le moteur
  triggered: [
    {
      label: "Un joueur lance un sort : un marqueur +1/+1",
      event: "cast",
      condition: () => true,
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Master Biomancer", { complete: true }); // marqueurs et type Mutant des autres créatures : ops.ts

defineCard("Plaxcaster Frogling", {
  complete: true, // greffe 3 : arrive avec trois marqueurs +1/+1
  etb: { counters: () => 3 },
  triggered: [
    {
      label: "Greffe : une autre créature arrive, tu peux déplacer un marqueur +1/+1 dessus",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = alive(state, e.iid);
        return !!o && o.iid !== me.iid && isCreature(cardData(db, o)) && (me.counters["+1/+1"] ?? 0) > 0;
      },
      resolve: ({ state, controller, source, event }) => {
        const o = alive(state, event.iid);
        if (!source || source.zone !== "battlefield" || !o || (source.counters["+1/+1"] ?? 0) <= 0) return;
        askYesNo(state, controller, `Greffe : déplacer un marqueur +1/+1 de ${source.name} sur ${o.name} ?`, "voGraft", { from: source.iid, to: o.iid });
      },
    },
  ],
  activated: [
    {
      label: "{2} : une créature avec un marqueur +1/+1 gagne la défense totale jusqu'à la fin du tour",
      cost: { mana: "{2}" },
      targets: [{ kind: "creature", label: "Cible : une créature avec un marqueur +1/+1", where: (s, _db, iid) => (s.cards[iid]?.counters["+1/+1"] ?? 0) > 0 }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Shroud");
      },
    },
  ],
});
defineChoice("voGraft", (_db, state, _p, answer, data) => {
  const from = alive(state, data.from as string);
  const to = alive(state, data.to as string);
  if (!answer.yes || !from || !to || (from.counters["+1/+1"] ?? 0) <= 0) return;
  addCounters(state, from.iid, "+1/+1", -1, true);
  addCounters(state, to.iid, "+1/+1", 1);
  log(state, `Un marqueur +1/+1 passe de ${from.name} à ${to.name}.`);
});

defineCard("Simic Manipulator", {
  complete: true,
  triggered: [evolve],
  // Retirer N marqueurs +1/+1 : prendre le contrôle d'une créature de force N ou moins (une capacité par valeur de N).
  activated: Array.from({ length: 10 }, (_, k): ActivatedAbility => {
    const n = k + 1;
    return {
      label: `{T}, retirer ${n} marqueur${n > 1 ? "s" : ""} +1/+1 : prendre le contrôle d'une créature de force ${n} ou moins`,
      cost: { tap: true, removeCounters: { kind: "+1/+1", n } },
      targets: [{ kind: "creature", label: `Cible : une créature de force ${n} ou moins`, where: (s, db, iid) => !!s.cards[iid] && power(db, s, s.cards[iid]) <= n }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || power(db, state, t) > n || t.controller === controller) return;
        t.controller = controller;
        t.sick = true;
        delete t.attachedTo;
        log(state, `${playerName(state, controller)} prend le contrôle de ${t.name}.`);
      },
    };
  }),
});

defineCard("Skatewing Spy", {
  complete: true,
  activated: [{ label: "{5}{U} : adaptation 2", cost: { mana: "{5}{U}" }, resolve: ({ state, source }) => adapt(state, source?.iid, 2) }],
  statics: [
    {
      label: "Tes créatures avec un marqueur +1/+1 ont le vol",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && (o.counters["+1/+1"] ?? 0) > 0,
      keywords: ["Flying"],
    } satisfies StaticAbility,
  ],
});

defineCard("Thrummingbird", {
  complete: true, // vol : mot-clé géré par le moteur
  triggered: [{ label: "Blessures de combat à un joueur : proliférer", event: "combatDamagePlayer", condition: self, resolve: ({ state, controller }) => proliferate(state, controller) }],
});

defineCard("Twenty-Toed Toad", {
  complete: true, // main de vingt cartes : game.ts
  triggered: [
    {
      label: "Tu attaques avec deux créatures ou plus : un marqueur +1/+1 et pioche une carte",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && (state.combat?.attacks.length ?? 0) >= 2,
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
        drawCards(state, controller, 1);
      },
    },
    {
      label: "Attaque : tu gagnes la partie s'il y a vingt marqueurs ou plus dessus, ou vingt cartes ou plus dans ta main",
      event: "attacks",
      condition: (_db, state, me, e) => e.iid === me.iid && (totalCounters(me) >= 20 || state.players[me.controller].hand.length >= 20),
      resolve: ({ state, controller, source }) => {
        if (!source || source.zone !== "battlefield") return;
        if (totalCounters(source) >= 20 || state.players[controller].hand.length >= 20) winGame(state, controller, "Twenty-Toed Toad");
      },
    },
  ],
});

defineCard("Zimone, Paradox Sculptor", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : un marqueur +1/+1 sur chacune de deux créatures (au plus)",
      event: "beginCombat",
      condition: yours,
      resolve: ({ db, state, controller }) => {
        const mine = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Zimone : choisis jusqu'à deux créatures qui reçoivent un marqueur +1/+1.", mine, 0, 2, "voZimoneCounter");
      },
    },
  ],
  activated: [
    {
      label: "{G}{U}, {T} : doubler les marqueurs de deux créatures et/ou artefacts (au plus)",
      cost: { mana: "{G}{U}", tap: true },
      resolve: ({ db, state, controller }) => {
        const mine = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)) || isArtifact(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Zimone : choisis jusqu'à deux créatures et/ou artefacts dont doubler les marqueurs.", mine, 0, 2, "voDouble");
      },
    },
  ],
});
defineChoice("voZimoneCounter", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) addCounters(state, iid, "+1/+1", 1);
});

// ───────────────────────── Sorts ─────────────────────────

spell("Aetherize", {
  targets: [],
  summary: "Renvoie toutes les créatures attaquantes dans la main de leur propriétaire.",
  resolve: ({ state }) => {
    const gone = (state.combat?.attacks ?? []).map((a) => a.attacker).filter((i) => alive(state, i));
    for (const iid of gone) moveCard(state, iid, "hand");
    if (state.combat) {
      state.combat.attacks = state.combat.attacks.filter((a) => !gone.includes(a.attacker));
      state.combat.blocks = state.combat.blocks.filter((b) => !gone.includes(b.attacker));
    }
    log(state, `Les créatures attaquantes retournent dans la main de leur propriétaire (${gone.length}).`);
  },
});

spell("Fog", {
  targets: [],
  summary: "Prévient toutes les blessures de combat de ce tour.",
  resolve: ({ state }) => {
    state.combatFog = state.turn;
    log(state, "Toutes les blessures de combat de ce tour seront prévenues.");
  },
});

spell("Equal Treatment", {
  targets: [],
  summary: "Ce tour-ci, toute blessure d'au moins 1 infligée à un permanent ou un joueur devient 2. Pioche une carte.",
  resolve: ({ state, controller }) => {
    state.equalTreatment = state.turn;
    log(state, "Ce tour-ci, toute source qui infligerait 1 blessure ou plus en inflige 2.");
    drawCards(state, controller, 1);
  },
});

spell("Growth Spiral", {
  targets: [],
  summary: "Pioche une carte. Tu peux mettre un terrain de ta main sur le champ de bataille.",
  resolve: ({ db, state, controller }) => {
    drawCards(state, controller, 1);
    const lands = state.players[controller].hand.filter((i) => isLand(cardData(db, state.cards[i])));
    choose(state, controller, "Growth Spiral : tu peux mettre un terrain de ta main sur le champ de bataille.", lands, 0, 1, "voSpiral");
  },
});
defineChoice("voSpiral", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].controller = player;
  applyEtbRules(db, state, iid, 0);
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille.`);
});

/** Quandrix Charm : trois modes, chacun avec sa cible. */
const charmCounter: TargetSpec = { kind: "spell", label: "Cible : un sort" };
const charmCounterResolve: SpellScript["resolve"] = ({ state, targets }) => {
  const item = state.stack.find((s) => s.iid === targetCard(targets[0]) && !s.ability);
  if (item) askYesNo(state, item.controller, `Quandrix Charm : payer {2} pour que ${item.name} ne soit pas contrecarré ?`, "payOrCounter", { item: item.id, cost: "{2}" });
};
const charmEnchantment: TargetSpec = { kind: "enchantment", label: "Cible : un enchantement" };
const charmEnchantmentResolve: SpellScript["resolve"] = ({ db, state, targets }) => {
  const t = alive(state, targetCard(targets[0]));
  if (t) destroy(state, db, t.iid);
};
const charmCreature: TargetSpec = { kind: "creature", label: "Cible : une créature" };
const charmCreatureResolve: SpellScript["resolve"] = ({ db, state, targets }) => {
  const t = alive(state, targetCard(targets[0]));
  if (!t) return;
  // Force et endurance de base 5/5 : on ajuste l'écart avec les valeurs imprimées.
  const card: Card = cardData(db, t);
  const base = (v: string | undefined) => parseInt(v ?? "0", 10) || 0;
  t.boost = [t.boost[0] + 5 - base(card.power), t.boost[1] + 5 - base(card.toughness)];
  log(state, `${t.name} a une force et une endurance de base de 5/5 jusqu'à la fin du tour.`);
};
spell("Quandrix Charm", {
  targets: [charmCounter],
  summary: "Mode 1 : contrecarre un sort sauf si son contrôleur paie {2}. Mode 2 : détruit un enchantement. Mode 3 : une créature a une force et une endurance de base de 5/5 jusqu'à la fin du tour.",
  alt: [
    { key: "destroy", label: "Mode 2 : détruire un enchantement", cost: "{G}{U}", targets: [charmEnchantment], instant: true, resolve: charmEnchantmentResolve },
    { key: "pump", label: "Mode 3 : une créature devient 5/5 (de base) jusqu'à la fin du tour", cost: "{G}{U}", targets: [charmCreature], instant: true, resolve: charmCreatureResolve },
  ],
  resolve: charmCounterResolve,
});

spell("Ripples of Potential", {
  targets: [],
  summary: "Proliférer, puis choisis des permanents à toi qui ont reçu un marqueur ainsi : ils passent hors phase.",
  resolve: ({ state, controller }) => {
    for (const o of opponents(state, controller)) {
      if (state.players[o].poison > 0) {
        addPoison(state, o, controller, 1);
        log(state, `${playerName(state, o)} reçoit un marqueur poison de plus.`);
      }
    }
    const options = state.battlefield.filter((i) => hasCounters(state.cards[i]));
    choose(state, controller, "Ripples of Potential : choisis les permanents qui reçoivent un marqueur de chaque sorte.", options, 0, options.length, "voRipples");
  },
});
defineChoice("voRipples", (_db, state, player, answer) => {
  const done: string[] = [];
  for (const iid of answer.iids ?? []) {
    const inst = state.cards[iid];
    if (inst?.zone !== "battlefield") continue;
    for (const [k, n] of Object.entries({ ...inst.counters })) if (n > 0) addCounters(state, iid, k, 1);
    done.push(iid);
  }
  log(state, `${playerName(state, player)} prolifère (${done.length} permanent(s)).`);
  const mine = done.filter((i) => state.cards[i]?.controller === player);
  choose(state, player, "Ripples of Potential : quels permanents à toi passent hors phase ?", mine, 0, mine.length, "voRipplesPhase");
});
defineChoice("voRipplesPhase", (_db, state, player, answer) => {
  const out = (answer.iids ?? []).filter((i) => state.battlefield.includes(i));
  if (!out.length) return;
  state.battlefield = state.battlefield.filter((i) => !out.includes(i));
  state.phased.push(...out);
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => !out.includes(a.attacker));
    state.combat.blocks = state.combat.blocks.filter((b) => !out.includes(b.blocker));
  }
  log(state, `${playerName(state, player)} : ${out.map((i) => state.cards[i].name).join(", ")} passe(nt) hors phase.`);
});

spell("Tezzeret's Gambit", {
  targets: [],
  summary: "Pioche deux cartes, puis proliférer.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    proliferate(state, controller);
  },
});

defineCard("Doubling Season", { complete: true }); // jetons et marqueurs doublés : ops.ts
