// Événements de partie et capacités déclenchées.
import { isActive, isOpponent } from "./teams.ts";
import type { CardDb } from "../shared/cards.ts";
import { lookupCard, type Card } from "../shared/cards.ts";
import { costOf, defineChoice, emblemAbility, emblemTriggers, keywordAbility, scriptFor, type ActivatedAbility, type GameEvent, type TriggeredAbility } from "./cardScripts.ts";
import { abilitiesLost, cardData, hasLandType, hasCreatureType, hasKeyword, isArtifact, grantsFor, staticSources, isCreature, isInstant, isSorcery, isLand, isLegendary, isPermanentCard, power, subtypes } from "./characteristics.ts";
import { knownTokens, moveCard } from "./ops.ts";
import { describeTarget, log, nextPlayer, playerName } from "./ops.ts";
import { RuleError } from "./game/setup.ts";
import { isValidTarget, possibleTargets, type TargetSpec } from "./targets.ts";
import { wardCost } from "./ward.ts";
import type { CardInstance, GameState, StackItem, Target } from "./types.ts";

/** Événement « ciblé » pour une cible d'un sort ou d'une capacité (aucun pour une capacité de la pile : ce n'est pas un permanent). */
export function targetedEvent(item: StackItem, t: Target): GameEvent | null {
  if (t.kind === "card") return { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id };
  if (t.kind === "player") return { kind: "targeted", player: t.player, controller: item.controller, item: item.id };
  return null;
}

export function emit(state: GameState, event: GameEvent) {
  state.events.push(event);
}

function triggerItem(state: GameState, source: CardInstance, ability: TriggeredAbility, key: string, event: GameEvent): StackItem {
  return {
    id: `s${state.nextId++}`,
    name: source.name,
    controller: source.controller,
    targets: [],
    x: 0,
    label: `${source.name} : ${ability.label}`,
    ability: key,
    source: source.iid,
    data: { event },
  };
}

/** Capacité sans permanent source (initiative, emblème…), désignée par "@nom". */
export function keywordTrigger(state: GameState, name: string, controller: number, label: string, event: GameEvent, source?: string): StackItem {
  return { id: `s${state.nextId++}`, name: label, controller, targets: [], x: 0, label, ability: `@${name}`, source, data: { event } };
}

/**
 * Roaming Throne : une capacité déclenchée d'une autre créature du type choisi que son contrôleur contrôle
 * se déclenche une fois de plus (une fois par Roaming Throne).
 */
function throneExtras(db: CardDb, state: GameState, inst: CardInstance, event: GameEvent): number {
  // Windcrag Siege (Mardu) vaut pour tous les permanents, pas seulement les créatures.
  const mardu = event.kind === "attacks" ? state.battlefield.filter((i) => state.cards[i]?.name === "Windcrag Siege" && state.cards[i].controller === inst.controller && state.cards[i].chosenType === "Mardu" && !abilitiesLost(db, state, state.cards[i])).length : 0;
  // Twinflame Travelers : la capacité déclenchée d'un autre Élémental que l'on contrôle se déclenche une fois de plus.
  const twins = hasCreatureType(db, state, inst, "Elemental") ? state.battlefield.filter((i) => i !== inst.iid && state.cards[i]?.name === "Twinflame Travelers" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length : 0;
  // Isshin, Two Heavens as One : une capacité déclenchée d'un permanent, provoquée par une créature qui attaque, se déclenche une fois de plus.
  const isshin = event.kind === "attacks" || event.kind === "attackersDeclared" ? state.battlefield.filter((i) => state.cards[i]?.name === "Isshin, Two Heavens as One" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length : 0;
  // Horizon Explorer : « chaque fois que vous attaquez un joueur » se déclenche une fois par joueur attaqué.
  const explorer = inst.name === "Horizon Explorer" && event.kind === "attackersDeclared" && event.player === inst.controller
    ? Math.max(0, new Set((state.combat?.attacks ?? []).filter((a) => state.cards[a.attacker]?.controller === inst.controller && !a.planeswalker).map((a) => a.defender)).size - 1)
    : 0;
  if (!isCreature(cardData(db, inst))) return mardu + twins + isshin + explorer;
  // Annie Joins Up : une capacité déclenchée d'une créature légendaire que l'on contrôle se déclenche une fois de plus.
  const annies = isLegendary(cardData(db, inst)) ? state.battlefield.filter((i) => state.cards[i]?.name === "Annie Joins Up" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length : 0;
  // Delney, Streetwise Lookout : une capacité déclenchée d'une créature de force 2 ou moins que l'on contrôle se déclenche une fois de plus.
  const delneys = power(db, state, inst) <= 2 ? state.battlefield.filter((i) => state.cards[i]?.name === "Delney, Streetwise Lookout" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length : 0;
  // Windcrag Siege (Mardu) : une capacité déclenchée d'un permanent que l'on contrôle, provoquée par une créature qui attaque, se déclenche une fois de plus.
  return mardu + twins + isshin + explorer + annies + delneys + state.battlefield.filter((i) => {
    const t = state.cards[i];
    return !!t && t.name === "Roaming Throne" && t.iid !== inst.iid && t.controller === inst.controller && !!t.chosenType && !abilitiesLost(db, state, t) && hasCreatureType(db, state, inst, t.chosenType);
  }).length;
}

/** Met la capacité sur la liste des déclenchements, avec les déclenchements supplémentaires (Roaming Throne). */
function queueTrigger(db: CardDb, state: GameState, inst: CardInstance, ab: TriggeredAbility, key: string, event: GameEvent) {
  state.triggers.push(triggerItem(state, inst, ab, key, event));
  for (let k = throneExtras(db, state, inst, event); k > 0; k--) state.triggers.push(triggerItem(state, inst, ab, key, event));
}

/** Transforme les événements en attente en capacités déclenchées. */
export function processEvents(db: CardDb, state: GameState) {
  // Permanents mis au cimetière en même temps (sacrifice groupé, destruction de masse) : ils « regardent en arrière »
  // et voient les autres mourir (Scrap Trawler qui meurt avec d'autres artefacts).
  const diedTogether = new Map<string, CardInstance>();
  for (const e of state.events) if (e.kind === "dies" && e.snapshot && e.iid) diedTogether.set(e.iid, e.snapshot);
  if (state.reflection && (state.reflection.used || state.reflection.turn !== state.turn)) delete state.reflection;
  const firstNew = state.triggers.length;
  const departed = new Set(state.events.filter((e) => e.kind === "leaves" || e.kind === "dies").map((e) => e.iid));
  while (state.events.length) {
    const event = state.events.shift()!;
    if (event.kind === "dies" && event.snapshot && event.iid) diedTogether.set(event.iid, event.snapshot);
    // Atterrissage : un terrain arrive.
    if (event.kind === "etb" && event.iid && state.cards[event.iid] && isLand(cardData(db, state.cards[event.iid]))) {
      state.events.unshift({ kind: "landfall", iid: event.iid, player: state.cards[event.iid].controller });
    }
    const seen = new Set<string>();
    // Theoretical Duplication : une créature non-jeton adverse arrive ce tour-ci.
    if (event.kind === "etb" && event.iid && state.dupWatch?.length) {
      const c = state.cards[event.iid];
      for (const w of state.dupWatch) {
        if (w.turn === state.turn && c && !c.isToken && isCreature(cardData(db, c)) && isOpponent(state, w.controller, c.controller)) state.triggers.push(keywordTrigger(state, "alDuplicate", w.controller, `Theoretical Duplication : copier ${c.name}`, event));
      }
    }
    // Magus Lucea Kane : le prochain sort avec {X} dans son coût de mana, ou la prochaine capacité avec {X} dans son coût d'activation, est copié.
    if ((event.kind === "cast" || event.kind === "activated") && event.iid && state.xCopyWatch?.length) {
      state.xCopyWatch = state.xCopyWatch.filter((w) => w.turn === state.turn);
      let hasX = false;
      if (event.kind === "cast") hasX = /\{X\}/.test(cardData(db, state.cards[event.iid]).manaCost.split(" // ")[0]);
      else {
        const it = state.stack.find((s) => s.id === event.item);
        const ab = it?.ability ? abilityByKey(db, state, it.ability, it.source) : undefined;
        if (ab && "cost" in ab && state.cards[event.iid]) hasX = /\{X\}/.test(costOf(db, state, ab, state.cards[event.iid]).mana ?? "");
      }
      if (hasX) {
        const keep: typeof state.xCopyWatch = [];
        for (const w of state.xCopyWatch) {
          if (w.controller === event.player) state.triggers.push(keywordTrigger(state, "magusCopy", w.controller, "Magus Lucea Kane : copier ce sort ou cette capacité", event, w.source));
          else keep.push(w);
        }
        state.xCopyWatch = keep;
      }
    }
    // Rebond : à son prochain entretien, le joueur peut relancer la carte depuis l'exil.
    if (event.kind === "upkeep" && event.player !== undefined)
      for (const c of Object.values(state.cards)) {
        if (c.zone === "exile" && c.rebound === event.player) state.triggers.push(keywordTrigger(state, "alRebound", event.player, `${c.name} : rebond`, event, c.iid));
      }
    // Paradigme : à chacune de ses premières phases principales, le joueur peut lancer une copie de la carte exilée.
    if (event.kind === "mainPhase" && event.player !== undefined)
      for (const c of Object.values(state.cards)) {
        if (c.zone === "exile" && c.paradigm === event.player) state.triggers.push(keywordTrigger(state, "wParadigm", event.player, `${c.name} : paradigme`, event, c.iid));
      }
    // Règles générales liées à l'événement : « descendre », créatures mortes, initiative, emblèmes.
    if (event.kind === "toGraveyard" && event.iid && state.cards[event.iid] && event.player !== undefined) {
      if (isPermanentCard(cardData(db, state.cards[event.iid]))) state.players[event.player].descended = state.turn;
    }
    // Duskmantle Guildmage : une carte est mise dans le cimetière d'un adversaire ce tour-ci : il perd 1 PV.
    if (event.kind === "toGraveyard" && event.player !== undefined && state.guildmageWatch?.length) {
      state.guildmageWatch = state.guildmageWatch.filter((w) => w.turn === state.turn);
      for (const w of state.guildmageWatch) {
        if (isOpponent(state, w.controller, event.player)) state.triggers.push(keywordTrigger(state, "guildmageDrain", w.controller, "Duskmantle Guildmage : cette carte dans son cimetière lui fait perdre 1 PV", { kind: "toGraveyard", player: event.player }, w.source));
      }
    }
    if (event.kind === "dies" && event.snapshot && !event.snapshot.isToken && isCreature(cardData(db, event.snapshot))) {
      state.diedThisTurn = (state.diedThisTurn ?? 0) + 1;
    }
    // Season of Loss : créatures (jetons compris) mortes ce tour-ci sous le contrôle de chaque joueur.
    if (event.kind === "dies" && event.snapshot && isCreature(cardData(db, event.snapshot))) {
      const pl = state.players[event.snapshot.controller];
      if (pl) pl.creaturesDied = { turn: state.turn, n: (pl.creaturesDied?.turn === state.turn ? pl.creaturesDied.n : 0) + 1 };
    }
    // Malakir Rebirth : « Quand cette créature meurt, renvoie-la sur le champ de bataille engagée sous le contrôle de son propriétaire ».
    if (event.kind === "dies" && event.iid && event.snapshot && !event.snapshot.isToken && event.snapshot.grants.includes("ReturnOnDeath")) {
      state.triggers.push(keywordTrigger(state, "returnOnDeath", event.snapshot.owner, `${event.snapshot.name} meurt : elle revient engagée`, event, event.iid));
    }
    // Undying (Flayer of the Hatebound, Mikaeus, the Unhallowed) : si elle n'avait pas de marqueur +1/+1, elle revient avec un marqueur +1/+1.
    if (event.kind === "dies" && event.iid && event.snapshot && !event.snapshot.isToken && isCreature(cardData(db, event.snapshot)) && (event.snapshot.counters["+1/+1"] ?? 0) <= 0 && hasKeyword(db, state, { ...event.snapshot, zone: "battlefield" } as CardInstance, "Undying")) {
      state.triggers.push(keywordTrigger(state, "undying", event.snapshot.owner, `${event.snapshot.name} meurt : elle revient avec un marqueur +1/+1 (persistance)`, event, event.iid));
    }
    // Not Dead After All : revient engagée avec un Rôle Méchant.
    if (event.kind === "dies" && event.iid && event.snapshot && !event.snapshot.isToken && event.snapshot.grants.includes("ReturnOnDeathWicked")) {
      state.triggers.push(keywordTrigger(state, "returnOnDeathWicked", event.snapshot.owner, `${event.snapshot.name} meurt : elle revient avec un Rôle Méchant`, event, event.iid));
    }
    // Ashling : un sort d'Élémental évoqué grâce à elle est sacrifié en arrivant.
    if (event.kind === "etb" && event.iid && state.cards[event.iid]?.castMode === "ashlingEvoke" && state.cards[event.iid].zone === "battlefield") {
      const c = state.cards[event.iid];
      state.triggers.push(keywordTrigger(state, "evokeGiven", c.controller, `${c.name} (évoquée) est sacrifiée`, event, c.iid));
    }
    // Subterfuge : « quand cette créature inflige des blessures de combat à un joueur, piochez autant de cartes ».
    if (event.kind === "combatDamagePlayer" && event.iid && state.cards[event.iid]?.grants.includes("DrawOnCombatDamage")) {
      const c = state.cards[event.iid];
      state.triggers.push(keywordTrigger(state, "drawOnCombatDamage", c.controller, `${c.name} : piocher ${event.amount ?? 0} carte(s)`, event, c.iid));
    }
    // Great Train Heist : un Trésor engagé par blessure de combat à l'adversaire visé.
    if (event.kind === "combatDamagePlayer" && event.iid && state.cards[event.iid]) {
      const who = state.cards[event.iid].controller;
      const heist = state.players[who]?.heist;
      if (heist?.turn === state.turn) for (const t of heist.targets) if (t === event.player) state.triggers.push(keywordTrigger(state, "brHeist", who, "Great Train Heist : un Trésor engagé", event, event.iid));
    }
    // Chiffrement : la créature encodée blesse un joueur en combat.
    if (event.kind === "combatDamagePlayer" && event.iid && state.cards[event.iid]?.encoded?.length) {
      const c = state.cards[event.iid];
      state.triggers.push(keywordTrigger(state, "cipherCast", c.controller, `${c.name} : chiffrement`, event, c.iid));
    }
    // Undying Malice : « Quand cette créature meurt, renvoie-la engagée sous le contrôle de son propriétaire avec un marqueur +1/+1 ».
    if (event.kind === "dies" && event.iid && event.snapshot && !event.snapshot.isToken && event.snapshot.grants.includes("ReturnOnDeathCounter")) {
      state.triggers.push(keywordTrigger(state, "returnOnDeathCounter", event.snapshot.owner, `${event.snapshot.name} meurt : elle revient engagée avec un marqueur +1/+1`, event, event.iid));
    }
    // Persistance donnée (Isilu, Cauldron of Souls) : sans marqueur -1/-1, elle revient avec un.
    if (event.kind === "dies" && event.iid && event.snapshot && !event.snapshot.isToken && !((event.snapshot.counters["-1/-1"] ?? 0) > 0) && hasKeyword(db, state, { ...event.snapshot, zone: "battlefield" } as CardInstance, "PersistGranted")) {
      state.triggers.push(keywordTrigger(state, "maybePersist", event.snapshot.owner, `${event.snapshot.name} meurt : persistance`, event, event.iid));
    }
    // Une créature (jeton compris) est morte ce tour-ci (Barad-dûr).
    if (event.kind === "dies" && event.snapshot && isCreature(cardData(db, event.snapshot))) state.creatureDiedTurn = state.turn;
    // Adarkar Valkyrie, Together Forever : la créature marquée meurt ce tour-ci, sa carte revient.
    if (event.kind === "dies" && event.iid && event.snapshot && !event.snapshot.isToken && event.snapshot.deathReturn?.turn === state.turn) {
      const d = event.snapshot.deathReturn;
      state.triggers.push(keywordTrigger(state, "deathReturn", d.controller, `${event.snapshot.name} meurt : la carte revient`, event, event.iid));
    }
    // Breathkeeper Seraph : la créature appariée qui meurt peut revenir au prochain entretien.
    if (event.kind === "dies" && event.iid && event.snapshot && !event.snapshot.isToken && event.snapshot.pairedWith) {
      const mate = diedTogether.get(event.snapshot.pairedWith) ?? state.cards[event.snapshot.pairedWith];
      if (event.snapshot.name === "Breathkeeper Seraph" || mate?.name === "Breathkeeper Seraph") state.triggers.push(keywordTrigger(state, "seraphReturn", event.snapshot.controller, `${event.snapshot.name} meurt : la renvoyer à ton prochain entretien ?`, event, event.iid));
    }
    // Serra Paragon : le permanent joué grâce à elle est exilé quand il va au cimetière, et tu gagnes 2 PV.
    if (event.kind === "leaves" && event.iid && event.snapshot?.paragon && state.cards[event.iid]?.zone === "graveyard") {
      state.triggers.push(keywordTrigger(state, "paragonExile", event.snapshot.controller, `${event.snapshot.name} : exilé, tu gagnes 2 PV (Serra Paragon)`, event, event.iid));
    }
    // L'Anneau : capacités du porteur selon le niveau de son contrôleur.
    ringTriggers(db, state, event);
    // Mishra's Bauble, Urza's Bauble : piocher au début du prochain entretien.
    if (event.kind === "upkeep" && state.upkeepDraws?.length) {
      for (const who of state.upkeepDraws) state.triggers.push(keywordTrigger(state, "upkeepDraw", who, "Piocher une carte (bibelot)", event));
      state.upkeepDraws = [];
    }
    // Jeton d'Ugin : quand il quitte le champ de bataille, la carte exilée va dans la main.
    if (event.kind === "leaves" && event.snapshot?.isToken && event.snapshot.linked?.length && /put the exiled card into your hand/.test(event.snapshot.token?.oracleText ?? "")) {
      for (const iid of event.snapshot.linked) {
        if (state.cards[iid]?.zone !== "exile") continue;
        moveCard(state, iid, "hand");
        log(state, `${state.players[state.cards[iid].owner].name} met la carte exilée par Ugin dans sa main.`);
      }
    }
    // Summoner's Pact : payer {2}{G}{G} à l'entretien, sinon perdre la partie.
    if (event.kind === "upkeep" && event.player !== undefined && (state.players[event.player].pacts ?? 0) > 0) {
      const n = state.players[event.player].pacts!;
      state.players[event.player].pacts = 0;
      for (let k = 0; k < n; k++) state.triggers.push(keywordTrigger(state, "pact", event.player, "Summoner's Pact : payer {2}{G}{G} ou perdre la partie", event));
    }
    // Pact of Negation : payer le coût du pacte à l'entretien, sinon perdre la partie.
    if (event.kind === "upkeep" && event.player !== undefined && state.players[event.player].pactCosts?.length) {
      const due = state.players[event.player].pactCosts!;
      state.players[event.player].pactCosts = [];
      for (const d of due) state.triggers.push({ ...keywordTrigger(state, "pactCost", event.player, `${d.name} : payer ${d.cost} ou perdre la partie`, event), data: { event, ...d } });
    }
    if (event.kind === "upkeep" && event.player !== undefined && state.initiative === event.player) {
      state.triggers.push(keywordTrigger(state, "undercity", event.player, "Initiative : s'aventurer dans l'Undercity", event));
    }
    if (event.kind === "combatDamagePlayer" && event.player !== undefined && state.initiative === event.player && event.iid) {
      const who = state.cards[event.iid]?.controller;
      if (who !== undefined && who !== event.player) {
        state.initiative = who;
        log(state, `${state.players[who].name} prend l'initiative.`);
        state.triggers.push(keywordTrigger(state, "undercity", who, "Initiative : s'aventurer dans l'Undercity", event));
      }
    }
    // Nombre de fois que ce permanent a été ciblé ce tour (Kira : « pour la première fois »).
    if (event.kind === "targeted" && event.iid && state.cards[event.iid]) {
      const a = state.cards[event.iid].activations;
      event.amount = a.targeted = (a.targeted ?? 0) + 1;
    }
    // Ward : un adversaire cible ce permanent → contrecarré à moins qu'il paie.
    if (event.kind === "targeted" && event.iid && state.cards[event.iid]?.zone === "battlefield" && event.controller !== undefined) {
      const t = state.cards[event.iid];
      const { mana: ward, life: wardLife, discard: ownDiscard, sacrifice: ownSacrifice, sacrificeThree } = wardCost(db, state, t);
      if (wardCost(db, state, t).sacrificeTwo && isOpponent(state, event.controller, t.controller)) {
        state.triggers.push({ ...keywordTrigger(state, "ulWardTwo", t.controller, `${t.name} : ward (sacrifier deux permanents)`, event, t.iid), data: { event } });
      }
      if (wardCost(db, state, t).sacrificeFood && isOpponent(state, event.controller, t.controller)) {
        state.triggers.push({ ...keywordTrigger(state, "wardFood", t.controller, `${t.name} : ward (sacrifier une Nourriture)`, event, t.iid), data: { event } });
      }
      if (sacrificeThree && isOpponent(state, event.controller, t.controller)) {
        state.triggers.push({ ...keywordTrigger(state, "wardThree", t.controller, `${t.name} : ward (sacrifier trois permanents non-terrain)`, event, t.iid), data: { event } });
      }
      if (ward > 0 && event.controller !== undefined && isOpponent(state, event.controller, t.controller)) {
        state.triggers.push({ ...keywordTrigger(state, "ward", t.controller, `${t.name} : ward {${ward}}`, event, t.iid), data: { event, ward } });
      }
      if (wardLife > 0 && event.controller !== undefined && isOpponent(state, event.controller, t.controller)) {
        state.triggers.push({ ...keywordTrigger(state, "ward", t.controller, `${t.name} : ward (payer ${wardLife} PV)`, event, t.iid), data: { event, wardLife } });
      }
      if (ownDiscard && event.controller !== undefined && isOpponent(state, event.controller, t.controller)) {
        state.triggers.push({ ...keywordTrigger(state, "ward", t.controller, `${t.name} : ward (défausser une carte)`, event, t.iid), data: { event, wardDiscard: true } });
      }
      if (ownSacrifice && event.controller !== undefined && isOpponent(state, event.controller, t.controller)) {
        state.triggers.push({ ...keywordTrigger(state, "ward", t.controller, `${t.name} : ward (sacrifier un artefact ou une créature légendaire)`, event, t.iid), data: { event, wardSacrifice: true } });
      }
    }
    // Annihilateur gagné jusqu'à la fin du tour (Hideous Taskmaster) : une capacité par exemplaire.
    if (event.kind === "attacks" && event.iid && event.defender !== undefined) {
      const a = state.cards[event.iid];
      for (const g of a?.grants ?? []) if (g === "Annihilator 1") state.triggers.push(keywordTrigger(state, "ulAnnihilate", a.controller, `${a.name} : annihilateur 1`, event, a.iid));
    }
    // Ugin's Binding, au cimetière : un sort incolore de valeur de mana 7 ou plus est lancé.
    if (event.kind === "cast" && event.player !== undefined && event.iid && state.cards[event.iid]) {
      const c = cardData(db, state.cards[event.iid]);
      const x = state.stack.find((s) => s.iid === event.iid)?.x ?? 0;
      if (!c.colors.length && c.cmc + x * (c.manaCost.match(/\{X\}/g)?.length ?? 0) >= 7)
        for (const iid of state.players[event.player].graveyard)
          if (state.cards[iid]?.name === "Ugin's Binding") state.triggers.push(keywordTrigger(state, "ulBinding", event.player, "Ugin's Binding : l'exiler du cimetière ?", event, iid));
    }
    // Legolas's Quick Reflexes : la créature engagée inflige des blessures égales à sa force.
    if (event.kind === "tapped" && event.iid && state.cards[event.iid]?.grants.includes("Legolas")) {
      const t = state.cards[event.iid];
      state.triggers.push(keywordTrigger(state, "legolas", t.controller, `${t.name} : blessures égales à sa force`, event, t.iid));
    }
    // Earthbend : le terrain revient s'il meurt ou est exilé.
    if (event.kind === "leaves" && event.snapshot?.earthbent && event.iid && ["graveyard", "exile"].includes(state.cards[event.iid]?.zone ?? "")) {
      moveCard(state, event.iid, "battlefield");
      state.cards[event.iid].tapped = true;
      log(state, `${state.cards[event.iid].name} revient sur le champ de bataille engagé.`);
    }
    // Prouesse : un sort non-créature lancé donne +1/+1 aux créatures de son lanceur qui ont la prouesse.
    if (event.kind === "cast" && event.player !== undefined && event.iid && state.cards[event.iid] && !isCreature(cardData(db, state.cards[event.iid]))) {
      for (const iid of state.battlefield) {
        const c = state.cards[iid];
        if (c && c.controller === event.player && isCreature(cardData(db, c)) && hasKeyword(db, state, c, "Prowess")) {
          state.triggers.push(keywordTrigger(state, "prowess", c.controller, `${c.name} : prouesse (+1/+1 jusqu'à la fin du tour)`, event, c.iid));
        }
      }
    }
    // Miracle : la première carte piochée ce tour-ci peut être révélée et lancée pour son coût de miracle.
    if (event.kind === "draw" && event.amount === 1 && event.iid && event.player !== undefined && state.cards[event.iid]?.zone === "hand") {
      const c = state.cards[event.iid];
      const m = /^Miracle (\{[^ ]+)/m.exec(cardData(db, c).oracleText);
      if (m) state.triggers.push({ ...keywordTrigger(state, "miracle", event.player, `${c.name} : miracle (${m[1]})`, event, c.iid), data: { event, cost: m[1] } });
    }
    // All-Out Assault : « à ta prochaine attaque ce tour-ci, dégage tes créatures ».
    if (event.kind === "attackersDeclared" && event.player !== undefined && state.assaultUntap?.includes(event.player)) {
      for (const who of state.assaultUntap.filter((p) => p === event.player)) state.triggers.push(keywordTrigger(state, "assaultUntap", who, "All-Out Assault : dégager tes créatures", event));
      state.assaultUntap = state.assaultUntap.filter((p) => p !== event.player);
    }
    // Basri Ket (−2) : les créatures non-jetons qui attaquent créent autant de Soldats attaquants.
    if (event.kind === "attackersDeclared" && event.player !== undefined && state.players[event.player].soldierTurn === state.turn) {
      const n = (event.iids ?? []).filter((i) => state.cards[i] && !state.cards[i].isToken).length;
      if (n > 0) state.triggers.push({ ...keywordTrigger(state, "basriSoldiers", event.player, `Basri Ket : ${n} Soldat(s) engagé(s) et attaquant(s)`, event), data: { event, n } });
    }
    // Emblème de Basri Ket : au début du combat, un Soldat puis un marqueur +1/+1 sur chaque créature.
    if (event.kind === "beginCombat" && event.player !== undefined) {
      const n = state.players[event.player].emblems?.filter((e) => e === "basri").length ?? 0;
      for (let k = 0; k < n; k++) state.triggers.push(keywordTrigger(state, "basriEmblem", event.player, "Emblème de Basri Ket : un Soldat, puis un marqueur +1/+1 sur chaque créature", event));
    }
    // Emblème de Koth : une Montagne arrive sous ton contrôle → 4 blessures à n'importe quelle cible.
    if (event.kind === "etb" && event.iid && state.cards[event.iid]?.zone === "battlefield") {
      const land = state.cards[event.iid];
      const kothCount = state.players[land.controller]?.emblems?.filter((e) => e === "kothResistance").length ?? 0;
      if (kothCount && hasLandType(db, state, land, "Mountain")) {
        for (let k = 0; k < kothCount; k++) state.triggers.push(keywordTrigger(state, "kothEmblem", land.controller, "Emblème de Koth : 4 blessures à n'importe quelle cible", event));
      }
    }
    // Tamiyo (Superfriends) : effets « jusqu'à ton prochain tour ».
    for (const fx of state.sfEffects ?? []) {
      if (fx.kind === "tamiyoDraw" && event.kind === "damage" && event.combat && event.iid && fx.iids?.includes(event.iid)) {
        state.triggers.push(keywordTrigger(state, "tamiyoDraw", fx.owner, "Tamiyo, Field Researcher : tu pioches une carte", event));
      }
      if (fx.kind === "tamiyoShrink" && event.kind === "attacks" && event.iid) {
        const pw = event.target ? state.cards[event.target] : undefined;
        if (event.defender === fx.owner || (pw && pw.controller === fx.owner)) state.triggers.push(keywordTrigger(state, "tamiyoShrink", fx.owner, "Tamiyo, Seasoned Scholar : l'attaquant gagne −1/−0 jusqu'à la fin du tour", event));
      }
    }
    // Emblèmes à capacité déclenchée (Chandra, Chill of Compliance ; Teferi, Hero of Dominaria).
    for (const [name, def] of emblemTriggers()) {
      if (def.event !== event.kind) continue;
      for (const pl of state.players) {
        const n = pl.emblems?.filter((e) => e === name).length ?? 0;
        if (!n || pl.lost) continue;
        let ok = false;
        try {
          ok = def.condition(db, state, pl.id, event);
        } catch {
          ok = false;
        }
        if (ok) for (let k = 0; k < n; k++) state.triggers.push(keywordTrigger(state, `emblem_${name}`, pl.id, def.label, event));
      }
    }
    if (event.kind === "cast" && event.player !== undefined && state.players[event.player].emblems?.includes("chandra")) {
      state.triggers.push(keywordTrigger(state, "chandraEmblem", event.player, "Emblème de Chandra : 5 blessures", event));
    }
    // Emblème de Daretti : un artefact mis dans ton cimetière revient à la prochaine étape de fin.
    if (event.kind === "leaves" && event.from === "graveyard" && event.snapshot && !event.snapshot.isToken && state.players[event.snapshot.owner]?.darettiEmblem && isArtifact(cardData(db, event.snapshot))) {
      (state.delayed ??= []).push({ key: "darettiReturn", controller: event.snapshot.owner, data: { iid: event.iid } });
    }
    // Exil « jusqu'à ce que ce permanent quitte le champ de bataille » : la carte revient.
    if (event.kind === "leaves" && event.iid) {
      // Capacités perdues « tant que ce permanent reste en jeu » (The Wondrous Wasp, Tishana's Tidebinder).
      for (const iid of state.battlefield) {
        const c = state.cards[iid];
        if (c?.animatedBy === event.iid) {
          delete c.animatedBy;
          delete c.animated;
        }
        if (c?.suppressedBy !== event.iid) continue;
        delete c.suppressedBy;
        delete c.suppressed;
        log(state, `${c.name} retrouve ses capacités.`);
      }
      for (const p of state.players) {
        for (const iid of [...p.exile]) {
          const c = state.cards[iid];
          if (c?.exiledBy !== event.iid) continue;
          delete c.exiledBy;
          moveCard(state, iid, "battlefield");
          log(state, `${c.name} revient sur le champ de bataille.`);
        }
      }
      // Contrôle « tant que ce permanent reste en jeu » : il revient à son propriétaire.
      for (const iid of state.battlefield) {
        const c = state.cards[iid];
        if (c?.stolenBy !== event.iid) continue;
        delete c.stolenBy;
        delete c.suppressed;
        c.controller = c.owner;
        c.sick = true;
        log(state, `${c.name} revient sous le contrôle de ${state.players[c.owner].name}.`);
      }
    }
    const fire = (inst: CardInstance, ab: TriggeredAbility, key: string) => {
      if (ab.event !== event.kind) return;
      if (inst.zone !== "battlefield" && !ab.fromGraveyard) return;
      try {
        if (!ab.condition(db, state, inst, event)) return;
      } catch {
        return;
      }
      queueTrigger(db, state, inst, ab, key, event);
      // Traveling Chocobo : un terrain ou un Oiseau qui arrive déclenche une fois de plus.
      if ((event.kind === "etb" || event.kind === "landfall") && event.iid && state.cards[event.iid]?.controller === inst.controller) {
        const entering = cardData(db, state.cards[event.iid]);
        if (isLand(entering) || subtypes(entering).includes("Bird")) {
          const chocobos = state.battlefield.filter((i) => state.cards[i]?.name === "Traveling Chocobo" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length;
          for (let k = 0; k < chocobos; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
        }
      }
      // Ancient Greenwarden : un terrain qui arrive déclenche une fois de plus les capacités des permanents de son contrôleur.
      if ((event.kind === "etb" || event.kind === "landfall") && event.iid && state.cards[event.iid] && isLand(cardData(db, state.cards[event.iid]))) {
        const wardens = state.battlefield.filter((i) => state.cards[i] && cardData(db, state.cards[i]).name === "Ancient Greenwarden" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length;
        for (let k = 0; k < wardens; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
      // Starfield Vocalist : un permanent qui arrive déclenche une fois de plus.
      if ((event.kind === "etb" || event.kind === "landfall") && event.iid) {
        const vocalists = state.battlefield.filter((i) => state.cards[i]?.name === "Starfield Vocalist" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length;
        for (let k = 0; k < vocalists; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
      // Fractured Realm : toute capacité déclenchée d'un permanent de son contrôleur se déclenche une fois de plus.
      if (inst.zone === "battlefield") {
        const realms = state.battlefield.filter((i) => {
          const o = state.cards[i];
          return !!o && o.controller === inst.controller && o.name === "Mirror Room // Fractured Realm" && !abilitiesLost(db, state, o) && (o.doors ? o.doors[1] : o.castMode === "gallery");
        }).length;
        for (let k = 0; k < realms; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
      // Yarok : un permanent qui arrive déclenche une fois de plus les capacités des permanents de son contrôleur.
      if ((event.kind === "etb" || event.kind === "landfall") && event.iid && inst.zone === "battlefield") {
        const yaroks = state.battlefield.filter((i) => state.cards[i]?.name === "Yarok, the Desecrated" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length;
        for (let k = 0; k < yaroks; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
      // Panharmonicon : un artefact ou une créature qui arrive déclenche une fois de plus.
      if (event.kind === "etb" && event.iid && state.cards[event.iid]) {
        const entering = cardData(db, state.cards[event.iid]);
        if (isArtifact(entering) || isCreature(entering)) {
          const pans = state.battlefield.filter((i) => state.cards[i]?.name === "Panharmonicon" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length;
          for (let k = 0; k < pans; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
        }
      }
      // Harmonic Prodigy : la capacité déclenchée d'un Chaman ou d'un autre Sorcier que son contrôleur contrôle se déclenche une fois de plus.
      // Wizard's Staff : celle de la créature équipée aussi.
      if (inst.zone === "battlefield" && isCreature(cardData(db, inst))) {
        const shaman = hasCreatureType(db, state, inst, "Shaman");
        const wizard = hasCreatureType(db, state, inst, "Wizard");
        let more = 0;
        for (const i of state.battlefield) {
          const o = state.cards[i];
          if (!o || abilitiesLost(db, state, o)) continue;
          if (o.name === "Harmonic Prodigy" && o.controller === inst.controller && (shaman || (wizard && o.iid !== inst.iid))) more++;
          if (o.name === "Wizard's Staff" && o.attachedTo === inst.iid) more++;
        }
        for (let k = 0; k < more; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
      // Lwaxana Troi : tant qu'elle reste engagée, les capacités déclenchées de la créature choisie se déclenchent une fois de plus.
      if (inst.zone === "battlefield") {
        const lwaxanas = state.battlefield.filter((i) => {
          const o = state.cards[i];
          return !!o && o.name === "Lwaxana Troi, Charming Guest" && o.tapped && o.linked?.[0] === inst.iid && !abilitiesLost(db, state, o);
        }).length;
        for (let k = 0; k < lwaxanas; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
      // Teysa Karlov, Drivnod : une créature qui meurt déclenche une fois de plus les capacités des permanents de leur contrôleur.
      if (event.kind === "dies" && event.snapshot && isCreature(cardData(db, event.snapshot))) {
        const doublers = state.battlefield.filter((i) => {
          const o = state.cards[i];
          return !!o && o.controller === inst.controller && (o.name === "Teysa Karlov" || o.name === "Drivnod, Carnage Dominus") && !abilitiesLost(db, state, o);
        }).length;
        for (let k = 0; k < doublers; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
      // Veyran : une capacité déclenchée par le lancement ou la copie d'un éphémère ou d'un rituel se déclenche une fois de plus.
      if (inst.zone === "battlefield" && event.player === inst.controller && (event.kind === "spellCopied" || (event.kind === "cast" && isInstantOrSorceryCast(event)))) {
        const veyrans = state.battlefield.filter((i) => state.cards[i]?.name === "Veyran, Voice of Duality" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length;
        for (let k = 0; k < veyrans; k++) state.triggers.push(triggerItem(state, inst, ab, key, event));
      }
    };
    const isInstantOrSorceryCast = (ev: GameEvent) => {
      const c = ev.iid && state.cards[ev.iid] ? cardData(db, state.cards[ev.iid]) : null;
      return !!c && (isInstant(c) || isSorcery(c));
    };
    // Effets continus en jeu : calculés une fois pour tous les permanents examinés (beaucoup de jetons = beaucoup d'appels).
    const sources = staticSources(db, state);
    const check = (inst: CardInstance) => {
      if (seen.has(inst.iid)) return;
      seen.add(inst.iid);
      if (abilitiesLost(db, state, inst)) return;
      const script = scriptFor(db, cardData(db, inst));
      script.triggered.forEach((ab, i) => fire(inst, ab, `${inst.name}#t${i}`));
      // Mutation : les capacités des cartes fusionnées.
      for (const name of inst.mutatedNames ?? []) {
        const merged = lookupCard(db, name);
        if (merged) scriptFor(db, merged).triggered.forEach((ab, i) => fire(inst, ab, `${name}#m${i}`));
      }
      // Capacités données par d'autres permanents (slivers…).
      for (const g of grantsFor(db, state, inst, sources)) g.st.triggered?.forEach((ab, j) => fire(inst, ab, `${g.grantor.name}#gT${g.si}.${j}`));
    };
    for (const iid of [...state.battlefield]) if (state.cards[iid]) check(state.cards[iid]);
    // « Au début de votre entretien » ou de la première phase principale depuis le cimetière (Squee, Goblin Nabob, Old One Eye).
    if ((event.kind === "upkeep" || event.kind === "landfall" || event.kind === "mainPhase" || event.kind === "proliferated") && event.player !== undefined)
      for (const iid of [...state.players[event.player].graveyard]) {
        const card = state.cards[iid];
        scriptFor(db, cardData(db, card)).triggered.forEach((ab, i) => {
          if (ab.event === event.kind && ab.fromGraveyard && ab.condition(db, state, card, event)) state.triggers.push(triggerItem(state, card, ab, `${card.name}#t${i}`, event));
        });
      }
    // Carte suspendue qui perd un marqueur de temps (Dinosaurs on a Spaceship).
    if (event.kind === "timeRemoved" && event.iid && state.cards[event.iid]) {
      const card = state.cards[event.iid];
      scriptFor(db, cardData(db, card)).triggered.forEach((ab, i) => {
        if (ab.event === "timeRemoved" && ab.condition(db, state, card, event)) state.triggers.push(triggerItem(state, card, ab, `${card.name}#t${i}`, event));
      });
    }
    // Éminence d'Edgar Markov depuis la zone de commandement.
    if (event.kind === "cast" && event.player !== undefined && event.iid && state.cards[event.iid] && hasCreatureType(db, state, state.cards[event.iid], "Vampire"))
      for (const iid of state.players[event.player].command)
        if (iid !== event.iid && state.cards[iid]?.name === "Edgar Markov") state.triggers.push(keywordTrigger(state, "edgarEminence", event.player, "Edgar Markov — éminence : un jeton Vampire 1/1", event, iid));
    // Éminence de Sidar Jabari depuis la zone de commandement.
    if (event.kind === "attackersDeclared" && event.player !== undefined && event.iids?.some((i) => state.cards[i] && hasCreatureType(db, state, state.cards[i], "Knight")))
      for (const iid of state.players[event.player].command)
        if (state.cards[iid]?.name === "Sidar Jabari of Zhalfir") state.triggers.push(keywordTrigger(state, "jabEminence", event.player, "Sidar Jabari — éminence : pioche puis défausse", event, iid));
    // Éminence d'Arahbo, Roar of the World depuis la zone de commandement.
    if (event.kind === "beginCombat" && event.player !== undefined)
      for (const iid of state.players[event.player].command)
        if (state.cards[iid]?.name === "Arahbo, Roar of the World") state.triggers.push(keywordTrigger(state, "arahboEminence", event.player, "Arahbo — éminence : un autre Chat gagne +3/+3", event, iid));
    // Strength of Will : « quand cette créature subit des blessures ».
    if (event.kind === "damage" && event.target && state.cards[event.target]?.grants.includes("StrengthOfWill"))
      for (const g of state.cards[event.target].grants) if (g === "StrengthOfWill") state.triggers.push(keywordTrigger(state, "strengthOfWill", state.cards[event.target].controller, "Strength of Will : des marqueurs +1/+1", event, event.target));
    // Folie.
    if (event.kind === "exiled" && event.from === "hand" && event.iid && state.cards[event.iid]?.madness)
      state.triggers.push(keywordTrigger(state, state.cards[event.iid].name === "Emrakul, the World Anew" ? "ulMadness" : state.cards[event.iid].name === "Shadowgrange Archfiend" ? "sgMadness" : "madness", state.cards[event.iid].owner, `${state.cards[event.iid].name} : folie`, event, event.iid));
    // Cascade d'un sort qui a ce mot-clé lui-même.
    if (event.kind === "cast" && event.iid && state.cards[event.iid]) {
      const spell = state.cards[event.iid];
      if (cardData(db, spell).keywords.includes("Cascade")) {
        // Maelstrom Wanderer : « Cascade, cascade » = deux cascades.
        if (/^Cascade, cascade/m.test(cardData(db, spell).oracleText)) state.triggers.push({ id: `s${state.nextId++}`, name: spell.name, controller: spell.controller, targets: [], x: 0, label: `${spell.name} : seconde cascade`, ability: "@cascade", source: spell.iid, data: { event } });
        state.triggers.push({
          id: `s${state.nextId++}`,
          name: spell.name,
          controller: spell.controller,
          targets: [],
          x: 0,
          label: `${spell.name} : cascade`,
          ability: "@cascade",
          source: spell.iid,
          data: { event },
        });
      }
    }
    // Yidris, Maelstrom Wielder : les sorts lancés depuis la main ce tour-ci gagnent la cascade.
    if (event.kind === "cast" && event.iid && event.player !== undefined && state.players[event.player]?.cascadeTurn === state.turn && state.cards[event.iid]?.castFrom === "hand" && state.cards[event.iid].zone === "stack" && !cardData(db, state.cards[event.iid]).keywords.includes("Cascade")) {
      const spell = state.cards[event.iid];
      state.triggers.push({ id: `s${state.nextId++}`, name: spell.name, controller: spell.controller, targets: [], x: 0, label: `${spell.name} : cascade (Yidris)`, ability: "@cascade", source: spell.iid, data: { event } });
    }
    // Galvanic Iteration et Season of the Bold : effets retardés sur les sorts lancés.
    if (event.kind === "cast" && event.iid && event.player !== undefined && state.cards[event.iid]) {
      const p = state.players[event.player];
      const c = cardData(db, state.cards[event.iid]);
      if ((isInstant(c) || isSorcery(c)) && p.copyNext?.turn === state.turn) {
        for (let k = 0; k < p.copyNext.n; k++) state.triggers.push(keywordTrigger(state, "galvanicCopy", event.player, `Galvanic Iteration : copie de ${c.name}`, event));
        delete p.copyNext;
      }
      for (const until of p.boldUntil ?? []) if (state.turn <= until) state.triggers.push(keywordTrigger(state, "boldDamage", event.player, "Season of the Bold : 2 blessures à une créature", event));
    }
    // « Quand vous lancez ce sort » : la carte sur la pile voit son propre lancement.
    if (event.kind === "cast" && event.iid && state.cards[event.iid]?.zone === "stack") {
      const spell = state.cards[event.iid];
      scriptFor(db, cardData(db, spell)).triggered.forEach((ab, i) => {
        if (ab.fromGraveyard) fire(spell, ab, `${spell.name}#t${i}`);
      });
    }
    // « Quand cette carte est mise dans un cimetière depuis n'importe où » (Kozilek, Butcher of Truth).
    if (event.kind === "toGraveyard" && event.iid && state.cards[event.iid]?.zone === "graveyard") {
      const card = state.cards[event.iid];
      scriptFor(db, cardData(db, card)).triggered.forEach((ab, i) => {
        if (ab.event === "toGraveyard" && ab.fromGraveyard && ab.condition(db, state, card, event)) state.triggers.push(triggerItem(state, card, ab, `${card.name}#t${i}`, event));
      });
    }
    // Dropkick Bomber : la créature désignée est sacrifiée quand elle inflige des blessures de combat (ce tour-ci).
    if (event.kind === "damage" && event.combat && event.iid && state.cards[event.iid]?.zone === "battlefield" && state.cards[event.iid].activations?.dropkickSac === state.turn) {
      const t = state.cards[event.iid];
      delete t.activations.dropkickSac;
      state.triggers.push(keywordTrigger(state, "dropkickSac", t.controller, `${t.name} : blessures de combat, elle est sacrifiée`, event, t.iid));
    }
    // Phantasmal Image : la copie est sacrifiée quand elle devient la cible d'un sort ou d'une capacité.
    if (event.kind === "targeted" && event.iid && state.cards[event.iid]?.zone === "battlefield" && state.cards[event.iid].copied?.oracleText.includes("When this creature becomes the target of a spell or ability, sacrifice it.")) {
      const t = state.cards[event.iid];
      state.triggers.push(keywordTrigger(state, "phantasmal", t.controller, `${t.name} : ciblée, elle est sacrifiée`, event, t.iid));
    }
    // Auras attachées à la créature qui meurt : « quand la créature enchantée meurt » (Public Enemy), même si l'aura est déjà partie.
    if (event.kind === "dies" && event.iids?.length) {
      for (const aid of event.iids) {
        const aura = state.cards[aid];
        if (!aura || aura.zone === "battlefield" || seen.has(aid)) continue;
        seen.add(aid);
        const script = scriptFor(db, cardData(db, aura));
        script.triggered.forEach((ab, i) => {
          if (ab.event !== "dies" || !ab.fromGraveyard || !ab.condition(db, state, aura, event)) return;
          state.triggers.push(triggerItem(state, aura, ab, `${aura.name}#t${i}`, event));
        });
      }
    }
    // Les autres permanents morts en même temps voient aussi cet événement (capacités « meurt » qui regardent en arrière).
    if (event.kind === "dies" && event.iid) {
      for (const [iid, snapshot] of diedTogether) {
        if (iid === event.iid || seen.has(iid) || state.cards[iid]?.zone === "battlefield") continue;
        const snap = { ...snapshot, zone: "battlefield" } as CardInstance;
        if (abilitiesLost(db, state, snap)) continue;
        scriptFor(db, cardData(db, snap)).triggered.forEach((ab, i) => {
          if (ab.event !== "dies" || !ab.fromGraveyard) return;
          try {
            if (!ab.condition(db, state, snap, event)) return;
          } catch {
            return;
          }
          queueTrigger(db, state, snap, ab, `${snap.name}#t${i}`, event);
        });
      }
    }
    // La carte qui vient de quitter le champ de bataille voit aussi l'événement (« quand cette créature meurt »).
    if ((event.kind === "dies" || event.kind === "leaves" || event.kind === "reflexive") && event.snapshot) {
      const now = state.cards[event.iid!];
      const snap = { ...event.snapshot, zone: now?.zone ?? "graveyard" } as CardInstance;
      seen.delete(snap.iid);
      const script = scriptFor(db, cardData(db, snap));
      script.triggered.forEach((ab, i) => {
        if (ab.event !== event.kind || !ab.fromGraveyard) return;
        if (!ab.condition(db, state, snap, event)) return;
        queueTrigger(db, state, snap, ab, `${snap.name}#t${i}`, event);
      });
    }
  }
  echoesOfEternity(db, state, firstNew, departed);
}

/**
 * Echoes of Eternity : une capacité déclenchée d'un sort incolore ou d'un autre permanent incolore que l'on
 * contrôle se déclenche une fois de plus (une fois par Echoes, quel que soit le nombre d'autres doubleurs).
 */
function echoesOfEternity(db: CardDb, state: GameState, firstNew: number, departed: Set<string | undefined>) {
  const echoes = state.battlefield.map((i) => state.cards[i]).filter((c) => c?.name === "Echoes of Eternity" && !abilitiesLost(db, state, c));
  if (!echoes.length) return;
  const done: { source: string; ability: string; event: unknown }[] = [];
  for (const item of state.triggers.slice(firstNew)) {
    const src = item.source ? state.cards[item.source] : undefined;
    if (!src || !item.ability) continue;
    const onField = src.zone === "battlefield" || src.zone === "stack";
    if (!onField && !departed.has(src.iid)) continue;
    if (cardData(db, src).colors.length) continue;
    if (done.some((d) => d.source === src.iid && d.ability === item.ability && d.event === item.data?.event)) continue;
    done.push({ source: src.iid, ability: item.ability, event: item.data?.event });
    for (const e of echoes) if (e.iid !== src.iid && e.controller === item.controller) state.triggers.push({ ...item, id: `s${state.nextId++}`, targets: [] });
  }
}

/**
 * L'Anneau tente un joueur : capacités de son porteur (niveau 2 : piocher puis défausser en attaquant ;
 * niveau 3 : la créature qui le bloque est sacrifiée à la fin du combat ; niveau 4 : chaque adversaire perd 3 PV).
 */
function ringTriggers(db: CardDb, state: GameState, event: GameEvent) {
  const bearerOf = (iid: string | undefined) => {
    const c = iid ? state.cards[iid] : undefined;
    if (!c || c.zone !== "battlefield") return null;
    const p = state.players[c.controller];
    return p?.ringBearer === c.iid ? { c, level: p.ringLevel ?? 0 } : null;
  };
  if (event.kind === "attacks") {
    const b = bearerOf(event.iid);
    if (b && b.level >= 2) state.triggers.push(keywordTrigger(state, "ringLoot", b.c.controller, `${b.c.name} (porteur de l'Anneau) attaque : piocher puis défausser`, event, b.c.iid));
  }
  if (event.kind === "blocks") {
    const b = bearerOf(event.target);
    if (b && b.level >= 3 && event.iid) state.triggers.push({ ...keywordTrigger(state, "ringBlocked", b.c.controller, `${b.c.name} (porteur de l'Anneau) est bloqué : le bloqueur sera sacrifié à la fin du combat`, event, b.c.iid), data: { event, blocker: event.iid } });
  }
  if (event.kind === "combatDamagePlayer") {
    const b = bearerOf(event.iid);
    if (b && b.level >= 4) state.triggers.push(keywordTrigger(state, "ringDrain", b.c.controller, `${b.c.name} (porteur de l'Anneau) : chaque adversaire perd 3 PV`, event, b.c.iid));
  }
  void db;
}

/**
 * Met les capacités déclenchées sur la pile, joueur actif d'abord (APNAP).
 * Celles qui ont des cibles demandent un choix au joueur.
 */
export function flushTriggers(db: CardDb, state: GameState) {
  if (!state.triggers.length || state.pending) return;
  const order: number[] = [];
  let id = state.activePlayer;
  for (let i = 0; i < state.players.length; i++) {
    order.push(id);
    id = nextPlayer(state, id);
  }
  // Troll à deux têtes : l'équipe active d'abord (APNAP par équipe).
  order.sort((a, b) => Number(!isActive(state, a)) - Number(!isActive(state, b)));
  const sorted = [...state.triggers].sort((a, b) => order.indexOf(a.controller) - order.indexOf(b.controller));
  state.triggers = [];
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    // 603.3b : un joueur qui l'a demandé ordonne lui-même ses déclenchements simultanés.
    if (i === 0 || sorted[i - 1].controller !== item.controller) {
      const group = sorted.filter((t) => t.controller === item.controller);
      if (needsOrdering(state, group)) {
        state.pending = { kind: "orderTriggers", player: item.controller, items: group };
        state.triggers = sorted.slice(i);
        return;
      }
    }
    let ability = abilityOf(db, state, item);
    if (ability?.modes && item.data?.modes === undefined && item.data?.mode === undefined) {
      const combos = modeCombos(db, state, ability, item);
      if (!combos.length) {
        log(state, `${item.label} : aucun mode ne peut être choisi, la capacité est retirée.`);
        continue;
      }
      // Un seul choix possible (dernier mode pas encore choisi ce tour-ci) : pas de question.
      if (combos.length === 1) {
        chooseModes(state, ability, item, combos[0]);
        ability = abilityOf(db, state, item);
      } else {
        state.triggers = sorted.slice(i + 1);
        const names = ability.modes.map((m) => m.name);
        const single = combos.every((c) => c.length <= 1);
        const label = (c: number[]) => (c.length ? c.map((k) => names[k]).join(" + ") : "Aucun mode");
        // Plusieurs modes : cases à cocher (une combinaison permise par masque).
        const data: Record<string, unknown> = single || combos.length <= 2 ? { item, combos } : { item, combos, checks: names, masks: combos.map((c) => c.reduce((m, k) => m | (1 << k), 0)) };
        const prompt = `${item.label} : ${modePrompt(ability)}`;
        state.pending = { kind: "chooseMode", player: item.controller, prompt, modes: combos.map(label), key: "triggerMode", data };
        return;
      }
    }
    // « Up to N target … » de la capacité elle-même : les cibles se choisissent ensemble à la mise sur la pile.
    if (ability?.anyTargets && item.data?.anyCount === undefined) {
      const any = ability.anyTargets;
      if (any.precondition && !any.precondition(db, state, item.controller, item.source)) {
        log(state, `${item.label} : aucune cible possible, la capacité est retirée.`);
        continue;
      }
      const options = possibleTargets(state, db, anySpec(any, item), item.controller, item.source).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
      if (!options.length) {
        pushTrigger(state, { ...item, data: { ...item.data, anyCount: 0 } });
        continue;
      }
      state.triggers = sorted.slice(i + 1);
      state.pending = { kind: "choosePermanents", player: item.controller, prompt: any.prompt, options, min: anyMin(any, state, item.controller, options.length, item.source, item.x), max: anyMax(any, state, item.controller, options.length, item.source, item.x), key: "triggerAnyTargets", data: { item, mode: -1 } };
      return;
    }
    // « Any number of target … » : les cibles se choisissent ensemble (de zéro à toutes).
    const anyMode = ability?.modes && item.data?.anyCount === undefined ? chosenModes(item).find((k) => ability!.modes![k]?.anyTargets) : undefined;
    if (ability && anyMode !== undefined) {
      const any = ability.modes![anyMode].anyTargets!;
      const options = possibleTargets(state, db, any.spec, item.controller, item.source).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
      state.triggers = sorted.slice(i + 1);
      state.pending = { kind: "choosePermanents", player: item.controller, prompt: any.prompt, options, min: 0, max: options.length, key: "triggerAnyTargets", data: { item, mode: anyMode } };
      return;
    }
    if (ability?.targets?.length && item.data?.anyCount === undefined) {
      const options = possibleTargets(state, db, ability.targets[0], item.controller, item.source);
      if (!options.length) {
        // « Jusqu'à une cible » : la capacité va sur la pile sans cible.
        if (ability.upTo) {
          pushTrigger(state, item);
          continue;
        }
        log(state, `${item.label} : aucune cible possible, la capacité est retirée.`);
        continue;
      }
      // On demande toujours les cibles au joueur ; les déclenchements suivants attendent.
      state.pending = { kind: "triggerTargets", player: item.controller, item };
      state.triggers = sorted.slice(i + 1);
      return;
    }
    pushTrigger(state, item);
  }
}

/** Faut-il demander l'ordre de ces déclenchements (même contrôleur) ? Seulement si le joueur l'a demandé et que l'ordre compte. */
function needsOrdering(state: GameState, group: StackItem[]): boolean {
  if (group.length < 2 || !state.orderTriggers?.includes(group[0].controller)) return false;
  if (group.every((t) => t.ordered)) return false;
  // Déclenchements identiques (même capacité, même description, exemplaires différents compris) : l'ordre ne change rien.
  return group.some((t) => t.ability !== group[0].ability || t.label !== group[0].label);
}

/**
 * Applique l'ordre choisi (`order` : ids, le premier résout en premier) aux déclenchements en attente du joueur.
 * Le dernier mis sur la pile résout en premier : on les range donc à l'envers.
 */
export function applyTriggerOrder(state: GameState, player: number, ids: string[], order: string[]) {
  const asked = new Set(ids);
  const byId = new Map(state.triggers.filter((t) => t.controller === player && asked.has(t.id)).map((t) => [t.id, t]));
  if (order.length !== byId.size || new Set(order).size !== order.length || order.some((id) => !byId.has(id))) return false;
  const chosen = [...order].reverse().map((id) => ({ ...byId.get(id)!, ordered: true }));
  state.triggers = [...chosen, ...state.triggers.filter((t) => !byId.has(t.id))];
  log(state, `${playerName(state, player)} ordonne ses déclenchements : ${order.map((id) => byId.get(id)!.label).join(" puis ")}.`);
  return true;
}

export function pushTrigger(state: GameState, item: StackItem) {
  delete item.ordered;
  state.stack.push(item);
  log(state, `Déclenchement : ${item.label}.`);
  for (const t of item.targets) {
    const ev = targetedEvent(item, t);
    if (ev) emit(state, ev);
  }
  state.priority = state.activePlayer;
  state.passes = 0;
}

/** Retrouve la carte qui porte une capacité, à partir de son nom (jeton compris). */
function cardNamed(db: CardDb, state: GameState, name: string, source?: CardInstance): Card | undefined {
  if (source && source.name === name) return cardData(db, source);
  const card = lookupCard(db, name);
  if (card) return card;
  const tok = Object.values(state.cards).find((c) => c.name === name && c.token);
  // Jeton sacrifié en coût (Lander) : il n'est plus dans la partie, on retrouve sa définition par son nom.
  return tok?.token ?? knownTokens().find((t) => t.def.name === name)?.def;
}

/** Capacité (activée ou déclenchée) désignée par la clé d'un élément de la pile. */
export function abilityByKey(db: CardDb, state: GameState, key: string, sourceIid?: string): ActivatedAbility | TriggeredAbility | undefined {
  if (key.startsWith("@emblem:")) return emblemAbility(key.slice(8))?.ability;
  if (key.startsWith("@")) return keywordAbility(key.slice(1));
  const [name, k] = key.split("#");
  if (!k) return undefined;
  if (k.startsWith("m") || k.startsWith("n")) {
    const merged = lookupCard(db, name);
    if (!merged) return undefined;
    const sc = scriptFor(db, merged);
    return k.startsWith("m") ? sc.triggered[parseInt(k.slice(1), 10)] : sc.activated[parseInt(k.slice(1), 10)];
  }
  const card = cardNamed(db, state, name, sourceIid ? state.cards[sourceIid] : undefined);
  if (!card) return undefined;
  const script = scriptFor(db, card);
  if (k.startsWith("t")) return script.triggered[parseInt(k.slice(1), 10)];
  if (k.startsWith("a")) return script.activated[parseInt(k.slice(1), 10)];
  const m = /^g([AT])(\d+)\.(\d+)$/.exec(k);
  if (!m) return undefined;
  const st = script.statics[parseInt(m[2], 10)];
  return (m[1] === "A" ? st?.activated : st?.triggered)?.[parseInt(m[3], 10)];
}

export function abilityOf(db: CardDb, state: GameState, item: StackItem): TriggeredAbility | undefined {
  if (!item.ability) return undefined;
  const ab = abilityByKey(db, state, item.ability, item.source);
  return ab && "event" in ab ? withMode(ab, item) : undefined;
}

/** Les modes choisis pour cette capacité (dans l'ordre imprimé). */
export function chosenModes(item: StackItem): number[] {
  const modes = item.data?.modes as number[] | undefined;
  if (modes) return modes;
  const mode = item.data?.mode as number | undefined;
  return mode === undefined || mode < 0 ? [] : [mode];
}

/** Capacité à modes : une fois les modes choisis, leurs cibles (mises bout à bout) remplacent celles de la capacité. */
export function withMode<T extends { modes?: TriggeredAbility["modes"]; targets?: TriggeredAbility["targets"]; anyTargets?: TriggeredAbility["anyTargets"] }>(ab: T, item: StackItem): T {
  if (ab.anyTargets && item.data?.anyCount !== undefined) return { ...ab, targets: Array<TargetSpec>(item.data.anyCount as number).fill(anySpec(ab.anyTargets, item)) };
  if (!ab.modes || (item.data?.modes === undefined && item.data?.mode === undefined)) return ab;
  const anyCount = (item.data?.anyCount as number | undefined) ?? 0;
  return { ...ab, targets: chosenModes(item).flatMap((k) => (ab.modes![k]?.anyTargets ? Array<TargetSpec>(anyCount).fill(ab.modes![k].anyTargets!.spec) : modeSpecs(ab.modes![k], item))) };
}

/** Nombre maximal de cibles choisies d'une capacité à nombre variable de cibles. */
export const anyMax = (any: { max?: number | ((state: GameState, controller: number, source?: string, x?: number) => number) }, state: GameState, controller: number, options: number, source?: string, x?: number): number =>
  Math.min(typeof any.max === "function" ? any.max(state, controller, source, x) : (any.max ?? options), options);
/** Nombre minimal de cibles (jamais plus que de cibles possibles). */
export const anyMin = (any: { min?: number | ((state: GameState, controller: number, source?: string, x?: number) => number) }, state: GameState, controller: number, options: number, source?: string, x?: number): number =>
  Math.min(typeof any.min === "function" ? any.min(state, controller, source, x) : (any.min ?? 0), options);

/** La spec des cibles d'un « nombre variable de cibles » (selon l'événement pour certaines capacités déclenchées). */
export const anySpec = (any: NonNullable<TriggeredAbility["anyTargets"]>, item: StackItem): TargetSpec => any.specFor?.(item) ?? any.spec;

/** Les cibles d'un mode (fixes, ou selon l'événement qui a déclenché la capacité). */
function modeSpecs(m: NonNullable<TriggeredAbility["modes"]>[number] | undefined, item: StackItem) {
  const t = m?.targets;
  return typeof t === "function" ? t(item) : (t ?? []);
}

/**
 * Les cibles d'un mode choisi, parmi celles de la capacité (les cibles des modes sont rangées bout à bout, dans l'ordre imprimé).
 * Renvoie null si ce mode n'a pas été choisi.
 */
export function modeTargets(db: CardDb, state: GameState, item: StackItem, targets: StackItem["targets"], mode: number) {
  const chosen = chosenModes(item);
  const ab = abilityOf(db, state, item);
  if (!chosen.includes(mode)) return null;
  let start = 0;
  for (const k of chosen) {
    const n = ab?.modes?.[k]?.anyTargets ? ((item.data?.anyCount as number | undefined) ?? 0) : modeSpecs(ab?.modes?.[k], item).length;
    if (k === mode) return targets.slice(start, start + n);
    start += n;
  }
  return null;
}

const turnModeKey = (item: StackItem) => `${item.source ?? ""}|${item.ability ?? ""}`;

/** Les combinaisons de modes permises : nombre de modes, modes déjà choisis ce tour-ci, modes sans cible possible (700.2a). */
function modeCombos(db: CardDb, state: GameState, ab: TriggeredAbility, item: StackItem): number[][] {
  const modes = ab.modes ?? [];
  const { min, max } = ab.modeCount ?? { min: 1, max: 1 };
  const used = ab.modeOncePerTurn ? state.turnModes?.[turnModeKey(item)] : undefined;
  const taken = used?.turn === state.turn ? used.modes : [];
  const ok = modes.map((m, k) => !taken.includes(k) && modeSpecs(m, item).every((spec) => possibleTargets(state, db, spec, item.controller, item.source).length > 0));
  const out: number[][] = [];
  for (let mask = 0; mask < 1 << modes.length; mask++) {
    const c = modes.map((_, k) => k).filter((k) => mask & (1 << k));
    const size = ab.modeCount?.sizes ? ab.modeCount.sizes.includes(c.length) : c.length >= min && c.length <= max;
    if (size && c.every((k) => ok[k])) out.push(c);
  }
  // Combinaisons de taille croissante, dans l'ordre imprimé ; « aucun mode » en dernier (le premier choix est celui par défaut).
  return out.sort((a, b) => (a.length ? a.length : 99) - (b.length ? b.length : 99) || a.join().localeCompare(b.join()));
}

function modePrompt(ab: TriggeredAbility): string {
  const { min, max, sizes } = ab.modeCount ?? { min: 1, max: 1 };
  if (sizes) return `choisis ${sizes.filter((n) => n > 0).join(" ou ")} modes${sizes.includes(0) ? " (ou aucun)" : ""}.`;
  if (min === max) return max === 1 ? "choisis un mode." : `choisis ${max} modes.`;
  if (min === 0 && max === 1) return "choisis au plus un mode.";
  return min === 0 ? "choisis autant de modes que tu veux." : `choisis de ${min} à ${max} modes.`;
}

/** Retient les modes choisis (au moment de mettre la capacité sur la pile) et les montre dans la description. */
function chooseModes(state: GameState, ab: TriggeredAbility, item: StackItem, modes: number[]) {
  item.data = { ...item.data, modes, mode: modes[0] ?? -1 };
  const names = modes.map((k) => ab.modes![k].name);
  item.label = `${item.label} — ${names.length ? names.join(" + ") : "aucun mode"}`;
  if (ab.modeOncePerTurn) {
    const key = turnModeKey(item);
    const prev = state.turnModes?.[key];
    const before = prev?.turn === state.turn ? prev.modes : [];
    state.turnModes = { ...state.turnModes, [key]: { turn: state.turn, modes: [...before, ...modes] } };
  }
}

defineChoice("triggerAnyTargets", (db, state, _player, answer, data) => {
  const item = data.item as StackItem;
  const iids = answer.iids ?? [];
  const ab = abilityOf(db, state, item);
  const any = (data.mode as number) >= 0 ? ab?.modes?.[data.mode as number]?.anyTargets : ab?.anyTargets;
  const spec = any && "specFor" in any ? anySpec(any as NonNullable<TriggeredAbility["anyTargets"]>, item) : any?.spec;
  if (spec && iids.some((i) => !isValidTarget(state, db, spec, { kind: "card", iid: i }, item.controller, item.source))) throw new RuleError(`Cible invalide : ${spec.label}`);
  const problem = any?.check?.(db, state, iids, item.controller, item.source);
  if (problem) throw new RuleError(problem);
  const targets = iids.map((iid) => ({ kind: "card" as const, iid }));
  const label = targets.length ? `${item.label} → ${targets.map((t) => describeTarget(state, t)).join(", ")}` : item.label;
  const base = { ...item, targets, label, data: { ...item.data, anyCount: targets.length } };
  const total = targets.length ? (any as { distribute?: (s: GameState, c: number, src?: string, x?: number) => number } | undefined)?.distribute?.(state, item.controller, item.source, item.x) : undefined;
  if (total !== undefined && targets.length > total) throw new RuleError(`Il faut au moins un marqueur par cible (${total} à répartir).`);
  if (total !== undefined && targets.length > 1 && hooks.distribute) {
    hooks.distribute(db, state, item.controller, total, iids, item.label, base); // la capacité est mise sur la pile une fois la répartition faite
    return;
  }
  pushTrigger(state, total !== undefined ? { ...base, data: { ...base.data, amounts: [total] } } : base);
  flushTriggers(db, state);
});
/** Répartition demandée au joueur (branchée par cards/lib/abilityTargets.ts). */
export const hooks: { distribute?: (db: CardDb, state: GameState, player: number, total: number, iids: string[], label: string, item: StackItem) => void } = {};

defineChoice("triggerMode", (db, state, _player, answer, data) => {
  const item = data.item as StackItem;
  const combos = data.combos as number[][];
  const ab = abilityOf(db, state, item);
  const modes = combos[answer.mode ?? 0] ?? combos[0];
  if (ab) chooseModes(state, ab, item, modes);
  else item.data = { ...item.data, modes, mode: modes[0] ?? -1 };
  state.triggers.unshift(item);
  flushTriggers(db, state);
});
