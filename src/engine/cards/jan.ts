// Cartes du deck « Jan Jansen, Chaos Crafter » de Stéphane (ajout du 2026-12-10) : artefacts, jetons, sacrifices et drain.
// Règles générales ajoutées au moteur pour ces cartes :
// - ops.ts : Academy Manufactor (un Indice, une Nourriture ou un Trésor est remplacé par un de chaque), événements
//   « tokenCreated » (un jeton est créé) et « sacrificed » (un permanent est sacrifié) pour Mirkwood Bats ;
// - game.ts / characteristics.ts : Nim Deathmantle (la créature équipée est un Zombie noir tant qu'elle reste équipée) ;
// - targets.ts : cible « artefact dans un cimetière ou sur le champ de bataille » (Daretti, Ingenious Iconoclast).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type AdditionalCost, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { askYesNo, autoPay, planManaPayment } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, sacrifice, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, filterMana, self, targetCard } from "./brago.ts";
import { copyTokens } from "./hobbits.ts";
import { choose, createTreasures } from "./urdragon.ts";
import { reanimate } from "./zellix.ts";

// ───────────────────────── Aides ─────────────────────────

const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });
const discardCost = (): AdditionalCost => ({ label: "une carte à défausser", zone: "hand", discard: true, count: 1, filter: () => true });

const CONSTRUCT = tokenDef("Construct", "Token Artifact Creature — Construct", 1, 1, []);
const DEFENDER_CONSTRUCT = tokenDef("Construct", "Token Artifact Creature — Construct", 1, 1, [], ["Defender"]);
const SERVO = tokenDef("Servo", "Token Artifact Creature — Servo", 1, 1, []);
const THOPTER = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"]);
const HUMAN_SOLDIER = tokenDef("Human Soldier", "Token Creature — Human Soldier", 1, 1, ["W"]);
const MERCENARY = tokenDef("Shapeshifter", "Token Creature — Shapeshifter", 3, 2, [], ["Changeling"]);
const ELEPHANT = tokenDef("Elephant", "Token Creature — Elephant", 3, 3, ["G"]);

const isArtifactInst = (db: CardDb, _s: GameState, inst: CardInstance) => isArtifact(cardData(db, inst));
const isNoncreatureArtifact = (db: CardDb, _s: GameState, inst: CardInstance) => isArtifact(cardData(db, inst)) && !isCreature(cardData(db, inst));
const isArtifactCreature = (db: CardDb, _s: GameState, inst: CardInstance) => isArtifact(cardData(db, inst)) && isCreature(cardData(db, inst));
const artifactsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isArtifact(cardData(db, i)));

function make(state: GameState, player: number, def: Card, n = 1) {
  if (n <= 0) return;
  createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${n > 1 ? `${n} jetons` : "un jeton"} ${def.name}.`);
}

/** Chaque adversaire perd 1 PV et le joueur en gagne 1 (Zulaport Cutthroat, Bastion of Remembrance). */
function drainEach(state: GameState, player: number) {
  for (const o of opponents(state, player)) loseLife(state, o, 1);
  gainLife(state, player, 1);
}

/** Chaque adversaire perd `n` PV. */
function loseEachOpponent(state: GameState, player: number, n: number) {
  for (const o of opponents(state, player)) loseLife(state, o, n);
}

/** La créature (jeton compris) qui vient de mourir, vue par la capacité « meurt » d'une autre carte. */
const creatureDied = (db: CardDb, e: { snapshot?: CardInstance }) => !!e.snapshot && isCreature(cardData(db, e.snapshot));

// ───────────────────────── Fabrication (Fabricate) ─────────────────────────

/** Fabricate N : un marqueur +1/+1 ×N sur la créature, ou N Servos 1/1. */
function fabricate(n: number): TriggeredAbility {
  return {
    label: `Fabrication ${n} : ${n} marqueur(s) +1/+1 ou ${n} Servo(s)`,
    event: "etb",
    condition: self,
    resolve: ({ state, controller, source }) =>
      ask(state, {
        kind: "chooseMode",
        player: controller,
        prompt: `${source?.name ?? "Fabrication"} : fabrication ${n}`,
        modes: [`Mettre ${n} marqueur(s) +1/+1 sur la créature`, `Créer ${n} Servo(s) 1/1`],
        key: "fabricate",
        data: { iid: source?.iid, n },
      }),
  };
}
defineChoice("fabricate", (_db, state, player, answer, data) => {
  const n = data.n as number;
  const c = alive(state, data.iid as string);
  // Si la créature a quitté le champ de bataille, on ne peut que créer les Servos.
  if (c && (answer.mode ?? 0) === 0) {
    addCounters(state, c.iid, "+1/+1", n);
    log(state, `${c.name} reçoit ${n} marqueur(s) +1/+1.`);
  } else make(state, player, SERVO, n);
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Jan Jansen, Chaos Crafter", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier une créature artefact : créer deux Trésors",
      cost: { tap: true, sacrifice: { n: 1, label: "une créature artefact", filter: isArtifactCreature } },
      resolve: ({ state, controller }) => createTreasures(state, controller, 2),
    },
    {
      label: "{T}, sacrifier un artefact non-créature : créer deux Constructs 1/1",
      cost: { tap: true, sacrifice: { n: 1, label: "un artefact non-créature", filter: isNoncreatureArtifact } },
      resolve: ({ state, controller }) => make(state, controller, CONSTRUCT, 2),
    },
  ],
});

defineCard("Burnished Hart", {
  complete: true,
  activated: [
    {
      label: "{3}, sacrifier : chercher jusqu'à deux terrains de base (engagés)",
      cost: { mana: "{3}", sacrificeSelf: true },
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => c.typeLine.includes("Basic") && c.typeLine.includes("Land"), {
          to: "battlefield",
          tapped: true,
          max: 2,
          prompt: "Burnished Hart : choisis jusqu'à deux terrains de base.",
        }),
    },
  ],
});

defineCard("Pitiless Plunderer", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature que tu contrôles meurt : créer un Trésor",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => creatureDied(db, e) && e.iid !== me.iid && me.zone === "battlefield" && e.snapshot!.controller === me.controller,
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
});

defineCard("Reassembling Skeleton", {
  complete: true,
  activated: [
    {
      label: "{1}{B} : revenir du cimetière sur le champ de bataille (engagé)",
      zone: "graveyard",
      cost: { mana: "{1}{B}" },
      resolve: ({ db, state, source }) => {
        if (source) reanimate(db, state, source.iid, source.owner, { tapped: true });
      },
    },
  ],
});

defineCard("Disciple of the Vault", {
  complete: true,
  triggered: [
    {
      label: "Un artefact va au cimetière depuis le champ de bataille : un adversaire peut perdre 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && isArtifact(cardData(db, e.snapshot)) && (me.zone === "battlefield" || e.iid !== me.iid),
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player" || state.players[t.player]?.lost) return;
        askYesNo(state, controller, `Disciple of the Vault : ${playerName(state, t.player)} perd 1 PV ?`, "discipleDrain", { who: t.player });
      },
    },
  ],
});
defineChoice("discipleDrain", (_db, state, _player, answer, data) => {
  if (answer.yes) loseLife(state, data.who as number, 1);
});

defineCard("Marionette Apprentice", {
  complete: true,
  triggered: [
    fabricate(1),
    {
      label: "Une autre créature ou un autre artefact que tu contrôles va au cimetière : chaque adversaire perd 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) =>
        !!e.snapshot && e.iid !== me.iid && me.zone === "battlefield" && e.snapshot.controller === me.controller && (isCreature(cardData(db, e.snapshot)) || isArtifact(cardData(db, e.snapshot))),
      resolve: ({ state, controller }) => loseEachOpponent(state, controller, 1),
    },
  ],
});

defineCard("Reckless Fireweaver", {
  complete: true,
  triggered: [
    {
      label: "Un artefact que tu contrôles arrive : 1 blessure à chaque adversaire",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.zone === "battlefield" && c.controller === me.controller && isArtifact(cardData(db, c));
      },
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 1);
      },
    },
  ],
});

defineCard("Pia Nalaar", {
  complete: true,
  triggered: [{ label: "Arrive : créer un Thopter 1/1 volant", event: "etb", condition: self, resolve: ({ state, controller }) => make(state, controller, THOPTER) }],
  activated: [
    {
      label: "{1}{R} : une créature artefact gagne +1/+0 jusqu'à la fin du tour",
      cost: { mana: "{1}{R}" },
      targets: [{ kind: "creature", label: "Cible : une créature artefact", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.boost = [t.boost[0] + 1, t.boost[1]];
      },
    },
    {
      label: "{1}, sacrifier un artefact : une créature ne peut pas bloquer ce tour",
      cost: { mana: "{1}", sacrifice: { n: 1, label: "un artefact", filter: isArtifactInst } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "CantBlock");
      },
    },
  ],
});

defineCard("Zulaport Cutthroat", {
  complete: true,
  triggered: [
    {
      label: "Elle ou une autre créature que tu contrôles meurt : chaque adversaire perd 1 PV et tu gagnes 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => creatureDied(db, e) && e.snapshot!.controller === me.controller && (e.iid === me.iid || me.zone === "battlefield"),
      resolve: ({ state, controller }) => drainEach(state, controller),
    },
  ],
});

defineCard("Blood Artist", {
  complete: true,
  triggered: [
    {
      label: "Elle ou une autre créature meurt : un joueur perd 1 PV et tu gagnes 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => creatureDied(db, e) && (e.iid === me.iid || me.zone === "battlefield"),
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") loseLife(state, t.player, 1);
        gainLife(state, controller, 1);
      },
    },
  ],
});

defineCard("Mirkwood Bats", {
  complete: true,
  triggered: [
    {
      label: "Tu crées un jeton : chaque adversaire perd 1 PV",
      event: "tokenCreated",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => loseEachOpponent(state, controller, 1),
    },
    {
      label: "Tu sacrifies un jeton : chaque adversaire perd 1 PV",
      event: "sacrificed",
      condition: (_db, _s, me, e) => e.player === me.controller && !!e.snapshot?.isToken,
      resolve: ({ state, controller }) => loseEachOpponent(state, controller, 1),
    },
  ],
});

/** Dernière force connue d'un Marionette Master (pour le calcul quand il a quitté le champ de bataille). */
const masterPower = new Map<string, number>();
defineCard("Marionette Master", {
  complete: true,
  triggered: [
    fabricate(3),
    {
      label: "Un artefact que tu contrôles va au cimetière : un adversaire perd autant de PV que la force de Marionette Master",
      event: "dies",
      fromGraveyard: true,
      condition: (db, state, me, e) => {
        const ok = !!e.snapshot && isArtifact(cardData(db, e.snapshot)) && e.snapshot.controller === me.controller && (me.zone === "battlefield" || e.iid !== me.iid);
        if (ok) masterPower.set(me.iid, power(db, state, me));
        return ok;
      },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, source, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player" || !source) return;
        const n = source.zone === "battlefield" ? power(db, state, source) : (masterPower.get(source.iid) ?? 0);
        loseLife(state, t.player, Math.max(0, n));
      },
    },
  ],
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Rakdos Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {B}{R}", "{1}", ["B", "R"])] });
defineCard("Orzhov Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {W}{B}", "{1}", ["W", "B"])] });
// Indice : {2}, sacrifier : piocher une carte (créé par Academy Manufactor).
defineCard("Clue", {
  complete: true,
  activated: [
    {
      label: "{2}, sacrifier : piocher une carte",
      cost: { mana: "{2}", sacrificeSelf: true },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});
defineCard("Academy Manufactor", { complete: true }); // le remplacement des jetons est dans le moteur (ops.createToken)

defineCard("Patriar's Seal", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : dégager une créature légendaire que tu contrôles",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature légendaire que tu contrôles", where: (state, db, iid) => cardData(db, state.cards[iid]).typeLine.includes("Legendary") }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.tapped = false;
      },
    },
  ],
});

/** Équipement : se rattache à la créature visée. */
const attachTo: ActivatedAbility["resolve"] = ({ state, source, targets }) => {
  const t = alive(state, targetCard(targets[0]));
  if (!source || source.zone !== "battlefield" || !t) return;
  source.attachedTo = t.iid;
  log(state, `${source.name} est attaché à ${t.name}.`);
};

defineCard("Cranial Plating", {
  complete: true,
  statics: [
    {
      label: "La créature équipée gagne +1/+0 par artefact que tu contrôles",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      power: (db, state, me) => artifactsOf(db, state, me.controller).length,
    },
  ],
  activated: [
    {
      label: "{B}{B} : attacher à une créature que tu contrôles",
      cost: { mana: "{B}{B}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: attachTo,
    },
  ],
});

defineCard("Nim Deathmantle", {
  complete: true, // « est un Zombie noir » : nimZombie (characteristics.ts, synchronisé dans checkStateBased)
  statics: [
    {
      label: "La créature équipée gagne +2/+2 et l'intimidation (et devient un Zombie noir)",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      power: 2,
      toughness: 2,
      keywords: ["Intimidate"],
    },
  ],
  triggered: [
    {
      label: "Une créature non-jeton va dans ton cimetière : tu peux payer {4} pour la ramener et l'équiper",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && !e.snapshot.isToken && isCreature(cardData(db, e.snapshot)) && e.snapshot.owner === me.controller && me.zone === "battlefield",
      resolve: ({ db, state, controller, source, event }) => {
        const dead = event.iid ? state.cards[event.iid] : undefined;
        if (!dead || dead.zone !== "graveyard" || !planManaPayment(db, state, controller, "{4}", 0)) return;
        askYesNo(state, controller, `Nim Deathmantle : payer {4} pour ramener ${dead.name} et l'équiper ?`, "nimReturn", { iid: dead.iid, nim: source?.iid });
      },
    },
  ],
});
defineChoice("nimReturn", (db, state, player, answer, data) => {
  const dead = state.cards[data.iid as string];
  if (!answer.yes || !dead || dead.zone !== "graveyard") return;
  if (!autoPay(db, state, player, "{4}")) {
    log(state, `${playerName(state, player)} ne peut pas payer {4}.`);
    return;
  }
  const back = reanimate(db, state, dead.iid, dead.owner);
  const nim = alive(state, data.nim as string);
  if (back && nim) {
    nim.attachedTo = back.iid;
    log(state, `Nim Deathmantle est attaché à ${back.name}.`);
  }
});

defineCard("Black Market Connections", {
  complete: true,
  triggered: [
    {
      label: "Début de ta première phase principale : choisir un ou plusieurs modes",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) =>
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Black Market Connections : choisis un ou plusieurs modes",
          modes: BMC_MODES.map((m) => m.label),
          key: "blackMarket",
          data: {},
        }),
    },
  ],
});
// Les sept combinaisons d'un ou plusieurs des trois modes.
const BMC_PARTS = ["Vendre de la contrebande (Trésor, −1 PV)", "Acheter des informations (piocher, −2 PV)", "Engager un mercenaire (Métamorphe 3/2, −3 PV)"];
const BMC_MODES = Array.from({ length: 7 }, (_, i) => {
  const mask = i + 1;
  return { mask, label: BMC_PARTS.filter((_p, k) => mask & (1 << k)).join(" + ") };
});
defineChoice("blackMarket", (_db, state, player, answer) => {
  const mask = BMC_MODES[answer.mode ?? 0]?.mask ?? 1;
  if (mask & 1) {
    createTreasures(state, player, 1);
    loseLife(state, player, 1);
  }
  if (mask & 2) {
    drawCards(state, player, 1);
    loseLife(state, player, 2);
  }
  if (mask & 4) {
    make(state, player, MERCENARY);
    loseLife(state, player, 3);
  }
});

defineCard("Bastion of Remembrance", {
  complete: true,
  triggered: [
    { label: "Arrive : créer un Soldat Humain 1/1 blanc", event: "etb", condition: self, resolve: ({ state, controller }) => make(state, controller, HUMAN_SOLDIER) },
    {
      label: "Une créature que tu contrôles meurt : chaque adversaire perd 1 PV et tu gagnes 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => creatureDied(db, e) && e.snapshot!.controller === me.controller && me.zone === "battlefield",
      resolve: ({ state, controller }) => drainEach(state, controller),
    },
  ],
});

// ───────────────────────── Planeswalker ─────────────────────────

defineCard("Daretti, Ingenious Iconoclast", {
  complete: true,
  activated: [
    {
      label: "+1 : créer un Construct 1/1 incolore avec défenseur",
      cost: { loyalty: 1 },
      sorcery: true,
      resolve: ({ state, controller }) => make(state, controller, DEFENDER_CONSTRUCT),
    },
    {
      label: "−1 : tu peux sacrifier un artefact ; si tu le fais, détruire un artefact ou une créature ciblé",
      cost: { loyalty: -1 },
      sorcery: true,
      targets: [{ kind: "artifactOrCreature", label: "Cible : un artefact ou une créature" }],
      resolve: ({ db, state, controller, targets }) => {
        const target = targetCard(targets[0]);
        const options = artifactsOf(db, state, controller).map((i) => i.iid);
        if (!target || !options.length) return;
        choose(state, controller, "Daretti : sacrifier un artefact pour détruire la cible ? (aucun = ne rien faire)", options, 0, 1, "daretti3Sacrifice", { target });
      },
    },
    {
      label: "−6 : trois jetons copies d'un artefact ciblé (sur le champ de bataille ou dans un cimetière)",
      cost: { loyalty: -6 },
      sorcery: true,
      targets: [{ kind: "artifactAnywhere", label: "Cible : un artefact sur le champ de bataille ou dans un cimetière" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targetCard(targets[0]);
        const inst = t ? state.cards[t] : undefined;
        if (inst && (inst.zone === "battlefield" || inst.zone === "graveyard")) copyTokens(db, state, controller, inst, 3);
      },
    },
  ],
});
defineChoice("daretti3Sacrifice", (db, state, _player, answer, data) => {
  const pick = answer.iids?.[0];
  if (!pick || state.cards[pick]?.zone !== "battlefield") return;
  sacrifice(state, pick);
  if (state.cards[pick]?.zone === "battlefield") return; // sacrifice impossible : rien ne se passe
  const target = data.target as string;
  if (state.cards[target]?.zone === "battlefield") destroy(state, db, target);
});

// ───────────────────────── Sorts ─────────────────────────

const permanentMv4 = (state: GameState, db: CardDb, iid: string) => cardData(db, state.cards[iid]).cmc >= 4;

spell("Vindicate", {
  targets: [{ kind: "permanent", label: "Cible : un permanent" }],
  summary: "Détruit un permanent.",
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    if (t) destroy(state, db, t);
  },
});

spell("Anguished Unmaking", {
  targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
  summary: "Exile un permanent non-terrain. Tu perds 3 PV.",
  resolve: ({ state, controller, targets }) => {
    const t = targetCard(targets[0]);
    if (t && state.cards[t]?.zone === "battlefield") moveCard(state, t, "exile");
    loseLife(state, controller, 3);
  },
});

spell("Despark", {
  targets: [{ kind: "permanent", label: "Cible : un permanent de valeur de mana 4 ou plus", where: permanentMv4 }],
  summary: "Exile un permanent de valeur de mana 4 ou plus.",
  resolve: ({ state, targets }) => {
    const t = targetCard(targets[0]);
    if (t && state.cards[t]?.zone === "battlefield") moveCard(state, t, "exile");
  },
});

spell("Generous Gift", {
  targets: [{ kind: "permanent", label: "Cible : un permanent" }],
  summary: "Détruit un permanent ; son contrôleur crée un Éléphant 3/3 vert.",
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    const inst = t ? state.cards[t] : undefined;
    if (!t || !inst || inst.zone !== "battlefield") return;
    const ctrl = inst.controller;
    destroy(state, db, t);
    make(state, ctrl, ELEPHANT);
  },
});

const controlsCommander = (state: GameState, player: number) => battlefieldOf(state, player).some((i) => i.isCommander);
const indestructibleTeam: SpellScript["resolve"] = ({ db, state, controller }) => {
  for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) grantUntilEndOfTurn(state, c.iid, "Indestructible");
  log(state, `Les créatures de ${playerName(state, controller)} gagnent l'indestructible jusqu'à la fin du tour.`);
};
spell("Flawless Maneuver", {
  targets: [],
  summary: "Gratuit si tu contrôles un commandant. Tes créatures gagnent l'indestructible jusqu'à la fin du tour.",
  alt: [
    {
      key: "free",
      label: "Lancer sans payer son coût (tu contrôles un commandant)",
      cost: "",
      targets: [],
      instant: true,
      available: (_db, state, player) => controlsCommander(state, player),
      resolve: indestructibleTeam,
    },
  ],
  resolve: indestructibleTeam,
});

const windfall: SpellScript = {
  targets: [],
  additional: discardCost(),
  summary: "Coût supplémentaire : défausser une carte. Pioche deux cartes et crée deux Trésors.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    createTreasures(state, controller, 2);
  },
};
spell("Unexpected Windfall", windfall);
spell("Pirate's Pillage", windfall);

// ───────────────────────── Terrains ─────────────────────────

/** « Arrive engagé sauf si tu as deux adversaires ou plus » (terrains des suites de Commander Legends). */
const SUITE = { tapped: true, untappedIf: (_db: CardDb, state: GameState, player: number) => opponents(state, player).length >= 2 };
defineCard("Luxury Suite", { complete: true, etb: SUITE });
defineCard("Vault of Champions", { complete: true, etb: SUITE });
defineCard("Spectator Seating", { complete: true, etb: SUITE });

defineCard("Buried Ruin", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : reprendre un artefact de ton cimetière en main",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un artefact de ton cimetière", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) }],
      resolve: ({ state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (!t || state.cards[t]?.zone !== "graveyard") return;
        moveCard(state, t, "hand");
        log(state, `${playerName(state, controller)} reprend ${state.cards[t].name} en main.`);
      },
    },
  ],
});
