// Cartes du deck lathiel (bracket 3, Archidekt) : Lathiel, the Bounteous Dawn, gain de vie et marqueurs +1/+1.
// Dans le moteur : Rhox Faithmender et Cleric Class (ops.ts, gainLife), Conclave Mentor (ops.ts, marqueurs en plus),
// Champion of Lambholt (characteristics.ts, blocage), « créatures modifiées » (compile.ts, Envoy of the Ancestors).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isLand, isPermanentCard, power, toughness } from "../characteristics.ts";
import { adapt, ask, grantUntilEndOfTurn } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game/lands.ts";
import { addCounters, destroy, drawCards, gainLife, lifeGainedThisTurn, log, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import { possibleTargets, type TargetSpec } from "../targets.ts";
import { isTwoHeaded } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, karoo, levelUp, classLevel, make, phaseOut, reanimate, self, spell, targetCard } from "./lib/index.ts";

const SPAWN = tokenDef("Eldrazi Spawn", "Token Creature — Eldrazi Spawn", 0, 1, [], [], "Sacrifice this creature: Add {C}.");

const counter = (state: GameState, iid: string | null | undefined, n = 1) => {
  if (iid && state.cards[iid]?.zone === "battlefield") addCounters(state, iid, "+1/+1", n);
};
/** Une autre créature arrive sur le champ de bataille. */
const otherCreatureEnters: TriggeredAbility["condition"] = (db, state, me, e) => !!e.iid && e.iid !== me.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid]));
/** « Une fois par tour » : vrai au premier déclenchement du tour. */
const once = (state: GameState, me: CardInstance, key: string) => {
  const k = `${key}${state.turn}`;
  if (me.activations[k]) return false;
  me.activations[k] = 1;
  return true;
};
/** « Quand un ou plusieurs marqueurs +1/+1 sont mis sur cette créature. » */
const countersOnMe: TriggeredAbility["condition"] = (_db, _s, me, e) => e.iid === me.iid && e.from === "+1/+1";

/** Détruire un artefact ou un enchantement ciblé (choisi à la résolution, défense talismanique respectée). */
function destroyArtifactOrEnchantment(db: CardDb, state: GameState, player: number, source: string | undefined, label: string) {
  const spec: TargetSpec = { kind: "artifactOrEnchantment", label };
  const opts = possibleTargets(state, db, spec, player, source).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
  opts.sort((a, b) => Number(state.cards[a].controller === player) - Number(state.cards[b].controller === player));
  choose(state, player, `${label} : détruire quel artefact ou enchantement ?`, opts, 1, 1, "laDestroy");
}
defineChoice("laDestroy", (db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid) destroy(state, db, iid);
});

/** Met les cartes au-dessous de la bibliothèque dans un ordre aléatoire. */
function bottomRandom(state: GameState, player: number, cards: string[]) {
  const rest = [...cards];
  shuffle(state, rest);
  const p = state.players[player];
  p.library = [...p.library.filter((i) => !cards.includes(i)), ...rest];
}

/** Regarde les N cartes du dessus, peut en mettre une (terrain ou créature) sur le champ de bataille. */
function lookAndPut(db: CardDb, state: GameState, player: number, n: number, kind: "land" | "creature", label: string) {
  const top = state.players[player].library.slice(0, n);
  const opts = top.filter((i) => (kind === "land" ? isLand(cardData(db, state.cards[i])) : isCreature(cardData(db, state.cards[i]))));
  if (!opts.length) return bottomRandom(state, player, top);
  opts.sort((a, b) => cardData(db, state.cards[b]).cmc - cardData(db, state.cards[a]).cmc);
  ask(state, { kind: "choosePermanents", player, prompt: `${label} : mettre quelle carte sur le champ de bataille (ou aucune) ?`, options: opts, min: 0, max: 1, key: "laPut", data: { top, kind } });
}
defineChoice("laPut", (db, state, player, answer, data) => {
  const top = data.top as string[];
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") {
    const cmc = cardData(db, state.cards[iid]).cmc;
    moveCard(state, iid, "battlefield");
    const inst = state.cards[iid];
    if (inst.zone === "battlefield") {
      inst.controller = player;
      applyEtbRules(db, state, iid, 0);
      if (data.kind === "land") inst.tapped = true;
      else if (cmc <= 3) addCounters(state, iid, "+1/+1", 3);
      log(state, `${playerName(state, player)} met ${inst.name} sur le champ de bataille.`);
    }
  }
  bottomRandom(state, player, top.filter((i) => state.cards[i]?.zone === "library"));
});

// ───────────────────────── Commandant ─────────────────────────

defineCard("Lathiel, the Bounteous Dawn", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : répartir jusqu'à autant de marqueurs +1/+1 que de PV gagnés ce tour",
      event: "endStep",
      condition: (_db, state, me) => lifeGainedThisTurn(state, me.controller) > 0,
      resolve: ({ db, state, controller, source }) => {
        const n = lifeGainedThisTurn(state, controller);
        const spec: TargetSpec = { kind: "creature", label: "Cibles : d'autres créatures" };
        const opts = possibleTargets(state, db, spec, controller, source?.iid).flatMap((t) => (t.kind === "card" && t.iid !== source?.iid ? [t.iid] : []));
        opts.sort((a, b) => Number(state.cards[b].controller === controller) - Number(state.cards[a].controller === controller) || power(db, state, state.cards[b]) - power(db, state, state.cards[a]));
        if (n > 0) choose(state, controller, `Lathiel : quelles créatures reçoivent des marqueurs (jusqu'à ${n}) ?`, opts, 0, Math.min(n, opts.length), "laLathiel", { n });
      },
    },
  ],
});
/** Un nombre de marqueurs par créature choisie, au plus `left` au total. */
function lathielShare(state: GameState, player: number, iids: string[], left: number) {
  if (!iids.length || left <= 0) return;
  const max = left - (iids.length - 1);
  if (max <= 1) {
    counter(state, iids[0]);
    return lathielShare(state, player, iids.slice(1), left - 1);
  }
  // Le plus grand nombre d'abord : c'est le choix par défaut.
  const modes = Array.from({ length: max }, (_, k) => String(max - k));
  ask(state, { kind: "chooseMode", player, prompt: `Lathiel : combien de marqueurs sur ${state.cards[iids[0]]?.name} ? (il reste ${left})`, modes, key: "laShare", data: { iids, left, max } });
}
defineChoice("laShare", (_db, state, player, answer, data) => {
  const iids = data.iids as string[];
  const k = (data.max as number) - (answer.mode ?? 0);
  counter(state, iids[0], k);
  lathielShare(state, player, iids.slice(1), (data.left as number) - k);
});
defineChoice("laLathiel", (_db, state, player, answer, data) => lathielShare(state, player, answer.iids ?? [], data.n as number));

// ───────────────────────── Créatures ─────────────────────────

const outlast: ActivatedAbility = {
  label: "Longévité {W} : un marqueur +1/+1 (rituel)",
  cost: { mana: "{W}", tap: true },
  sorcery: true,
  resolve: ({ state, source }) => counter(state, source?.iid),
};

defineCard("Abzan Battle Priest", {
  complete: true,
  activated: [outlast],
  statics: [{ label: "Tes créatures avec un marqueur +1/+1 ont le lien de vie", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && (o.counters["+1/+1"] ?? 0) > 0 && isCreature(cardData(db, o)), keywords: ["Lifelink"] }],
});
// « Les créatures modifiées que tu contrôles ont le lien de vie » : lu par le compilateur.
defineCard("Envoy of the Ancestors", { complete: true, activated: [outlast] });

const mayGain: TriggeredAbility = {
  label: "Une autre créature arrive : tu peux gagner 1 PV",
  event: "etb",
  condition: otherCreatureEnters,
  resolve: ({ state, controller }) => askYesNo(state, controller, "Gagner 1 point de vie ?", "laMayGain", {}),
};
defineChoice("laMayGain", (_db, state, player, answer) => {
  if (answer.yes) gainLife(state, player, 1);
});
// La protection contre le noir et le rouge est lue dans le texte.
defineCard("Auriok Champion", { complete: true, triggered: [mayGain] });
defineCard("Soul's Attendant", { complete: true, triggered: [mayGain] });
defineCard("Essence Warden", {
  complete: true,
  triggered: [{ label: "Une autre créature arrive : tu gagnes 1 PV", event: "etb", condition: otherCreatureEnters, resolve: ({ state, controller }) => gainLife(state, controller, 1) }],
});

defineCard("Basking Broodscale", {
  complete: true,
  activated: [{ label: "{1}{G} : Adaptation 1", cost: { mana: "{1}{G}" }, resolve: ({ state, source }) => adapt(state, source?.iid, 1) }],
  triggered: [
    {
      label: "Marqueurs +1/+1 sur elle : tu peux créer un Rejeton eldrazi 0/1",
      event: "counters",
      condition: countersOnMe,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Basking Broodscale : créer un Rejeton eldrazi ?", "laSpawn", {}),
    },
  ],
});
defineChoice("laSpawn", (_db, state, player, answer) => {
  if (answer.yes) make(state, player, SPAWN);
});

defineCard("Bloombrute", {
  complete: true,
  triggered: [
    {
      label: "Tu gagnes des PV : pioche une carte (une fois par tour)",
      event: "lifeGained",
      condition: (_db, state, me, e) => e.player === me.controller && once(state, me, "bloom"),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "{4}{G}{W} : la créature ciblée gagne le piétinement et le lien de vie",
      cost: { mana: "{4}{G}{W}" },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Trample", "Lifelink");
      },
    },
  ],
});

defineCard("Champion of Lambholt", {
  complete: true, // le blocage interdit : characteristics.ts (canBlock)
  triggered: [{ label: "Une autre créature à toi arrive : un marqueur +1/+1", event: "etb", condition: (db, state, me, e) => otherCreatureEnters(db, state, me, e) && state.cards[e.iid!].controller === me.controller, resolve: ({ state, source }) => counter(state, source?.iid) }],
});

defineCard("Conclave Mentor", {
  complete: true, // le marqueur de plus : ops.ts (extraCounters)
  triggered: [
    {
      label: "Mort : tu gagnes autant de PV que sa force",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        if (event.snapshot) gainLife(state, controller, Math.max(0, power(db, state, event.snapshot)));
      },
    },
  ],
});

defineCard("Dusk Legion Duelist", {
  complete: true,
  triggered: [
    {
      label: "Marqueurs +1/+1 sur elle : pioche une carte (une fois par tour)",
      event: "counters",
      condition: (db, state, me, e) => countersOnMe(db, state, me, e) && once(state, me, "duel"),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Generous Pup", {
  complete: true,
  triggered: [
    {
      label: "Marqueurs +1/+1 sur lui : un marqueur sur chaque autre créature (une fois par tour)",
      event: "counters",
      condition: (db, state, me, e) => countersOnMe(db, state, me, e) && once(state, me, "pup"),
      resolve: ({ db, state, controller, source }) => {
        for (const c of battlefieldOf(state, controller)) if (c.iid !== source?.iid && isCreature(cardData(db, c))) counter(state, c.iid);
      },
    },
  ],
});

/** Les permanents choisis passent hors phase avec ce qui leur est attaché. */
defineCard("Guardian of Faith", {
  complete: true,
  triggered: [
    {
      label: "Arrive : n'importe quel nombre d'autres créatures à toi passent hors phase",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const mine = battlefieldOf(state, controller).filter((c) => c.iid !== source?.iid && isCreature(cardData(db, c))).map((c) => c.iid);
        choose(state, controller, "Guardian of Faith : quelles créatures passent hors phase ?", mine, 0, mine.length, "laPhase");
      },
    },
  ],
});
defineChoice("laPhase", (_db, state, player, answer) => {
  const ids = answer.iids ?? [];
  if (!ids.length) return;
  const attached = state.battlefield.filter((i) => ids.includes(state.cards[i].attachedTo ?? ""));
  phaseOut(state, player, [...new Set([...ids, ...attached])]);
});

const AUTUMN = ["Deux marqueurs +1/+1 sur Knight of Autumn", "Détruire un artefact ou un enchantement", "Gagner 4 PV"];
defineCard("Knight of Autumn", {
  complete: true,
  triggered: [
    {
      label: "Arrive : choisir un effet",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const foe = state.battlefield.some((i) => state.cards[i].controller !== controller && (isArtifact(cardData(db, state.cards[i])) || isEnchantment(cardData(db, state.cards[i]))));
        const order = foe ? [1, 0, 2] : [0, 2, 1];
        ask(state, { kind: "chooseMode", player: controller, prompt: "Knight of Autumn : quel effet ?", modes: order.map((k) => AUTUMN[k]), key: "laAutumn", data: { order, iid: source?.iid } });
      },
    },
  ],
});
defineChoice("laAutumn", (db, state, player, answer, data) => {
  const k = (data.order as number[])[answer.mode ?? 0];
  if (k === 0) counter(state, data.iid as string, 2);
  else if (k === 1) destroyArtifactOrEnchantment(db, state, player, data.iid as string, "Knight of Autumn");
  else gainLife(state, player, 4);
});

const ELDER = ["Détruire un artefact ou un enchantement", "Regarder cinq cartes : un terrain en jeu engagé", "Gagner 4 PV"];
defineCard("Silverback Elder", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort de créature : choisir un effet",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, source }) => {
        const foe = state.battlefield.some((i) => state.cards[i].controller !== controller && (isArtifact(cardData(db, state.cards[i])) || isEnchantment(cardData(db, state.cards[i]))));
        const order = foe ? [0, 1, 2] : [1, 2, 0];
        ask(state, { kind: "chooseMode", player: controller, prompt: "Silverback Elder : quel effet ?", modes: order.map((k) => ELDER[k]), key: "laElder", data: { order, iid: source?.iid } });
      },
    },
  ],
});
defineChoice("laElder", (db, state, player, answer, data) => {
  const k = (data.order as number[])[answer.mode ?? 0];
  if (k === 0) destroyArtifactOrEnchantment(db, state, player, data.iid as string, "Silverback Elder");
  else if (k === 1) lookAndPut(db, state, player, 5, "land", "Silverback Elder");
  else gainLife(state, player, 4);
});

defineCard("Druid of Purification", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chaque joueur peut choisir un artefact ou un enchantement que tu ne contrôles pas, puis on les détruit",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const living = state.players.filter((p) => !p.lost).map((p) => p.id);
        const at = living.indexOf(controller);
        const order = [...living.slice(at), ...living.slice(0, at)];
        purify(db, state, controller, order, []);
      },
    },
  ],
});
function purify(db: CardDb, state: GameState, owner: number, order: number[], picked: string[]) {
  const [who, ...rest] = order;
  if (who === undefined) {
    for (const iid of [...new Set(picked)]) destroy(state, db, iid);
    return;
  }
  const opts = state.battlefield.filter((i) => state.cards[i].controller !== owner && (isArtifact(cardData(db, state.cards[i])) || isEnchantment(cardData(db, state.cards[i]))));
  if (!opts.length) return purify(db, state, owner, rest, picked);
  // Les siens en dernier : on préfère frapper chez les autres.
  opts.sort((a, b) => Number(state.cards[a].controller === who) - Number(state.cards[b].controller === who));
  choose(state, who, "Druid of Purification : détruire quel artefact ou enchantement (ou aucun) ?", opts, 0, 1, "laPurify", { owner, rest, picked });
}
defineChoice("laPurify", (db, state, _p, answer, data) => purify(db, state, data.owner as number, data.rest as number[], [...(data.picked as string[]), ...(answer.iids ?? [])]));

const distinctPowers = (db: CardDb, state: GameState, player: number) => new Set(battlefieldOf(state, player).filter((c) => isCreature(cardData(db, c))).map((c) => power(db, state, c))).size;
const choirReturn = (event: "etb" | "attacks"): TriggeredAbility => ({
  label: "Cercle : renvoyer une carte de permanent de valeur 3 ou moins",
  event,
  condition: (db, state, me, e) => e.iid === me.iid && distinctPowers(db, state, me.controller) >= 3,
  targets: [{ kind: "yourGraveyardCard", label: "Cible : un permanent de valeur de mana 3 ou moins dans ton cimetière", where: (state, db, iid) => isPermanentCard(cardData(db, state.cards[iid])) && cardData(db, state.cards[iid]).cmc <= 3 }],
  resolve: ({ db, state, controller, targets }) => {
    if (distinctPowers(db, state, controller) >= 3) reanimate(db, state, targetCard(targets[0]), controller);
  },
});
defineCard("Redemption Choir", { complete: true, triggered: [choirReturn("etb"), choirReturn("attacks")] });

// Le doublement : ops.ts (gainLife).
defineCard("Rhox Faithmender", { complete: true });

defineCard("Spike Feeder", {
  complete: true,
  etb: { counters: () => 2 },
  activated: [
    {
      label: "{2}, retirer un marqueur +1/+1 : un marqueur +1/+1 sur la créature ciblée",
      cost: { mana: "{2}", removeCounters: { kind: "+1/+1", n: 1 } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => counter(state, targetCard(targets[0])),
    },
    { label: "Retirer un marqueur +1/+1 : gagner 2 PV", cost: { removeCounters: { kind: "+1/+1", n: 1 } }, resolve: ({ state, controller }) => gainLife(state, controller, 2) },
  ],
});

defineCard("Sunscorch Regent", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance un sort : un marqueur +1/+1 et 1 PV",
      event: "cast",
      condition: (_db, state, me, e) => e.player !== undefined && state.players[e.player] !== undefined && e.player !== me.controller && !sameSide(state, me.controller, e.player),
      resolve: ({ state, controller, source }) => {
        counter(state, source?.iid);
        gainLife(state, controller, 1);
      },
    },
  ],
});
const sameSide = (state: GameState, a: number, b: number) => isTwoHeaded(state) && Math.floor(a / 2) === Math.floor(b / 2);

// ───────────────────────── Sorts, classe et terrains ─────────────────────────

spell("Damning Verdict", {
  targets: [],
  summary: "Détruit toutes les créatures sans marqueur.",
  resolve: ({ db, state }) => {
    const doomed = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && !Object.values(state.cards[i].counters).some((n) => n > 0));
    for (const iid of doomed) destroy(state, db, iid);
  },
});

spell(
  "Vanquish the Horde",
  {
    targets: [],
    summary: "Coûte {1} de moins par créature sur le champ de bataille. Détruit toutes les créatures.",
    resolve: ({ db, state }) => {
      for (const iid of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) destroy(state, db, iid);
    },
  },
  { selfReduction: (db, state) => state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i]))).length },
);

// La face terrain (3 PV ou engagé) est gérée par le moteur.
spell("Turntimber Symbiosis // Turntimber, Serpentine Wood", {
  targets: [],
  summary: "Regarde sept cartes : une créature en jeu (trois marqueurs +1/+1 en plus si valeur ≤ 3).",
  resolve: ({ db, state, controller }) => lookAndPut(db, state, controller, 7, "creature", "Turntimber Symbiosis"),
});

const level3 = levelUp(3, "{4}{W}");
defineCard("Cleric Class", {
  complete: true, // niveau 1 (1 PV de plus) : ops.ts (gainLife)
  activated: [
    levelUp(2, "{3}{W}"),
    {
      ...level3,
      resolve: (ctx) => {
        level3.resolve(ctx);
        const { db, state, controller } = ctx;
        if (classLevel(ctx.source) !== 3) return;
        const dead = state.players[controller].graveyard.filter((i) => isCreature(cardData(db, state.cards[i])));
        dead.sort((a, b) => cardData(db, state.cards[b]).cmc - cardData(db, state.cards[a]).cmc);
        choose(state, controller, "Cleric Class : renvoyer quelle créature ?", dead, 1, 1, "laClericRevive");
      },
    },
  ],
  triggered: [
    {
      label: "Tu gagnes des PV : un marqueur +1/+1 sur une de tes créatures (niveau 2)",
      event: "lifeGained",
      condition: (_db, _s, me, e) => e.player === me.controller && classLevel(me) >= 2,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => counter(state, targetCard(targets[0])),
    },
  ],
});
defineChoice("laClericRevive", (db, state, player, answer) => {
  const inst = reanimate(db, state, answer.iids?.[0], player);
  if (inst) gainLife(state, player, Math.max(0, toughness(db, state, inst)));
});

defineCard("Gavony Township", {
  complete: true,
  activated: [
    {
      label: "{2}{G}{W}, {T} : un marqueur +1/+1 sur chacune de tes créatures",
      cost: { mana: "{2}{G}{W}", tap: true },
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) counter(state, c.iid);
      },
    },
  ],
});

karoo("Selesnya Sanctuary");
