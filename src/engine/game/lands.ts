// Moteur : terrains joués et production de mana.
import { type CardDb, lookupCard } from "../../shared/cards.ts";
import { scriptFor, defineChoice } from "../cardScripts.ts";
import { isMoonLand, isToxicLand, censorInPlay, cardData, subtypes, battlefieldOf, abilitiesLost, grantsFor, isCreature, power, isLegendary, hasKeyword, isArtifact, isLand, isPlaneswalker, addedLandTypes, hasCreatureType, isForest, isSliverCard, isInstant, isSorcery, cardHasType, landTypeOverride, nameOf } from "../characteristics.ts";
import { ask as askChoice } from "../effects.ts";
import { type ManaAbility, manaAbilities } from "../mana.ts";
import { addCounters, log, playerName, moveCard, lifeLocked, payLife, gainLife, dealDamage, moveSacrificed } from "../ops.ts";
import { isActive, isOpponent } from "../teams.ts";
import type { GameState, Pending, CardInstance, ManaColor } from "../types.ts";
import { RuleError } from "./setup.ts";
import { getCard, landFaces, landBack } from "./actions.ts";
import { playableBy, muldrothaType, useMuldrotha, paragonFor, useParagon } from "./costs.ts";

// ───────────────────────── Terrains et mana ─────────────────────────

export function isSorcerySpeed(state: GameState, player: number): boolean {
  return isActive(state, player) && (state.step === "main1" || state.step === "main2") && state.stack.length === 0;
}

/** Règles d'arrivée sur le champ de bataille (engagé, shockland, marqueurs). */
export function applyEtbRules(db: CardDb, state: GameState, iid: string, x: number, forcedTapped = false) {
  const chooser = state.cards[iid];
  // Giada, Font of Hope : chaque autre Ange arrive avec un marqueur +1/+1 de plus par Ange déjà contrôlé.
  if (chooser && isCreature(cardData(db, chooser)) && hasCreatureType(db, state, chooser, "Angel")) {
    const mine = battlefieldOf(state, chooser.controller).filter((o) => o.iid !== iid);
    const giadas = mine.filter((o) => o.name === "Giada, Font of Hope" && !abilitiesLost(db, state, o)).length;
    const n = mine.filter((o) => isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Angel")).length;
    if (giadas && n) addCounters(state, iid, "+1/+1", n * giadas);
  }
  if (chooser && scriptFor(db, cardData(db, chooser)).etb.chooseCardType) {
    const types = ["Creature", "Instant", "Sorcery", "Artifact", "Enchantment", "Planeswalker", "Land", "Battle"];
    const names = ["Créature", "Éphémère", "Rituel", "Artefact", "Enchantement", "Planeswalker", "Terrain", "Bataille"];
    askChoice(state, { kind: "chooseMode", player: chooser.controller, prompt: `${chooser.name} : choisis un type de carte.`, modes: names, key: "chooseCardType", data: { iid, types } });
  }
  const inst = state.cards[iid];
  if (isMoonLand(db, state, inst) || isToxicLand(db, state, inst)) return; // Magus of the Moon, Toxicrene : plus aucune capacité
  const rules = scriptFor(db, cardData(db, inst)).etb;
  // Horizon Explorer : les terrains que tu contrôles arrivent dégagés.
  const explorer = isLand(cardData(db, inst)) && battlefieldOf(state, inst.controller).some((o) => o.name === "Horizon Explorer" && !abilitiesLost(db, state, o));
  if (rules.saga) {
    // Lecture anticipée : on choisit le chapitre de départ.
    if (cardData(db, inst).keywords.includes("Read Ahead")) {
      const modes = Array.from({ length: rules.saga }, (_, i) => `Chapitre ${"I".repeat(i + 1).replace("IIII", "IV")}`);
      const p: Pending = { kind: "chooseMode", player: inst.controller, prompt: `Lecture anticipée : par quel chapitre commencer ${inst.name} ?`, modes, key: "readAhead", data: { iid } };
      if (state.pending) state.queue.push(p);
      else state.pending = p;
    } else {
      addCounters(state, iid, "lore", 1);
      state.events.push({ kind: "lore", iid, player: inst.controller, amount: 1 });
    }
  }
  // Echoing Deeps : « vous pouvez le faire arriver engagé comme copie d'une carte de terrain d'un cimetière ».
  if (inst.name === "Echoing Deeps" && !inst.copied) {
    const options = state.players.flatMap((p) => p.graveyard).filter((i) => isLand(cardData(db, state.cards[i])));
    if (options.length) askChoice(state, { kind: "choosePermanents", player: inst.controller, prompt: "Echoing Deeps : copier quel terrain d'un cimetière (engagé) ? Ou aucun.", options, min: 0, max: 1, key: "brDeeps", data: { iid } });
  }
  if (rules.prepared) inst.prepared = true;
  if (rules.withCounters) for (const [k, n] of Object.entries(rules.withCounters)) addCounters(state, iid, k, n);
  if (rules.counters) {
    const n = rules.counters(db, state, inst, x);
    if (n > 0) addCounters(state, iid, "+1/+1", n);
  }
  // Opal Palace : du mana du terrain a payé le commandant → autant de marqueurs en plus que de lancers depuis la zone de commandement.
  if (inst.palaceSpent) {
    delete inst.palaceSpent;
    const n = state.players[inst.owner].commanderCasts[iid] ?? 0;
    if (n > 0) {
      addCounters(state, iid, "+1/+1", n);
      log(state, `${inst.name} arrive avec ${n} marqueur(s) +1/+1 de plus (Opal Palace).`);
    }
  }
  if (rules.chooseType) askCreatureType(db, state, inst.controller, `Choisis un type de créature pour ${inst.name}.`, "chooseType", { iid });
  if (forcedTapped) {
    // Horizon Explorer : « arrive engagé » (effet) contre « arrive dégagé » (Explorer) : le contrôleur choisit l'ordre (616.1).
    if (explorer) askYesNo(state, inst.controller, `${inst.name} devrait arriver engagé : l'Horizon Explorer le fait arriver dégagé. Le faire arriver dégagé ?`, "explorerUntap", { iid });
    return; // sinon déjà engagé par l'effet qui l'a mis en jeu : rien à choisir
  }
  if (rules.shock) {
    askYesNo(state, inst.controller, `Payer 2 PV pour que ${inst.name} arrive dégagé ?`, "shock", { iid });
    return;
  }
  if (rules.behold) {
    const t = rules.behold;
    const has = (i: string) => cardData(db, state.cards[i]).typeLine.includes(t);
    const shown = [...battlefieldOf(state, inst.controller).map((o) => o.iid).filter(has), ...state.players[inst.controller].hand.filter((i) => i !== iid && has(i))];
    if (shown.length) askYesNo(state, inst.controller, `${inst.name} : évoquer un ${t} (en contrôler un ou en révéler un de ta main) pour qu'il arrive dégagé ?`, "revealLand", { iid, shown });
    else if (!explorer) {
      inst.tapped = true;
      log(state, `${inst.name} arrive engagé (aucun ${t} à évoquer).`);
    }
    return;
  }
  if (rules.reveal) {
    const types = rules.reveal;
    const shown = state.players[inst.controller].hand.filter((i) => i !== iid && types.some((t) => cardData(db, state.cards[i]).typeLine.includes(t)));
    if (shown.length) askYesNo(state, inst.controller, `${inst.name} : révéler une carte (${types.join(" ou ")}) de ta main pour qu'il arrive dégagé ?`, "revealLand", { iid, shown });
    else if (!explorer) {
      inst.tapped = true;
      log(state, `${inst.name} arrive engagé (aucune carte à révéler).`);
    }
    return;
  }
  // Blind Obedience : les artefacts et créatures d'un adversaire arrivent engagés.
  if ((isCreature(cardData(db, inst)) || isArtifact(cardData(db, inst))) && state.battlefield.some((i) => state.cards[i]?.name === "Blind Obedience" && !state.cards[i].suppressed && isOpponent(state, state.cards[i].controller, inst.controller))) inst.tapped = true;
  // Phyrexian Censor : les créatures non-Phyrexian arrivent engagées.
  if (isCreature(cardData(db, inst)) && !hasCreatureType(db, state, inst, "Phyrexian") && censorInPlay(state)) inst.tapped = true;
  // Urabrask the Hidden : les créatures d'un adversaire arrivent engagées.
  if (isCreature(cardData(db, inst)) && state.battlefield.some((i) => state.cards[i]?.name === "Urabrask the Hidden" && !state.cards[i].suppressed && isOpponent(state, state.cards[i].controller, inst.controller))) inst.tapped = true;
  // Authority of the Consuls : les créatures d'un adversaire arrivent engagées.
  if (isCreature(cardData(db, inst)) && state.battlefield.some((i) => state.cards[i]?.name === "Authority of the Consuls" && !state.cards[i].suppressed && isOpponent(state, state.cards[i].controller, inst.controller))) inst.tapped = true;
  if (rules.tapped && !explorer && !(rules.untappedIf && rules.untappedIf(db, state, inst.controller))) inst.tapped = true;
}

defineChoice("explorerUntap", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst || inst.zone !== "battlefield") return;
  inst.tapped = !answer.yes;
  log(state, `${inst.name} arrive ${answer.yes ? "dégagé (Horizon Explorer)" : "engagé"}.`);
  void player;
});

defineChoice("revealLand", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  if (answer.yes) {
    const shown = (data.shown as string[]).map((i) => state.cards[i]?.name).filter(Boolean);
    log(state, `${playerName(state, player)} révèle ${shown[0] ?? "une carte"} : ${inst.name} arrive dégagé.`);
  } else {
    inst.tapped = true;
    log(state, `${inst.name} arrive engagé.`);
  }
});

/** Types de créature proposés : ceux des cartes du joueur, les plus fréquents d'abord. */
export function creatureTypesFor(db: CardDb, state: GameState, player: number): string[] {
  const count = new Map<string, number>();
  for (const inst of Object.values(state.cards)) {
    if (inst.owner !== player || inst.isToken) continue;
    const card = cardData(db, inst);
    if (!card.typeLine.includes("Creature") && !card.typeLine.includes("Kindred")) continue;
    for (const t of subtypes(card)) count.set(t, (count.get(t) ?? 0) + (inst.isCommander ? 50 : 1));
  }
  const list = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  for (const t of ["Human", "Elf", "Dragon", "Sliver", "Zombie", "Goblin"]) if (!list.includes(t)) list.push(t);
  return list.slice(0, 8);
}

export function askCreatureType(db: CardDb, state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown>) {
  const modes = creatureTypesFor(db, state, player);
  const p: Pending = { kind: "chooseMode", player, prompt, modes, key, data: { ...data, modes } };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

export function askYesNo(state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown>) {
  const p: Pending = { kind: "yesNo", player, prompt, key, data };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

/** Nombre de terrains que le joueur peut jouer ce tour-ci (Icetill Explorer, Exploration en ajoutent un ; Azusa deux). */
export function landLimit(db: CardDb, state: GameState, player: number): number {
  let extra = 0;
  for (const i of battlefieldOf(state, player)) {
    if (abilitiesLost(db, state, i)) continue;
    const text = cardData(db, i).oracleText;
    if (i.name === "Druid Class" && (i.classLevel ?? 1) < 2) continue; // la capacité du niveau 2 seulement
    if (/You may play an additional land on each of your turns/.test(text)) extra += 1;
    if (/You may play two additional lands on each of your turns/.test(text)) extra += 2;
    if (/You may play any number of lands on each of your turns/.test(text)) extra += 99; // Fastbond
  }
  // Rites of Flourishing : chaque joueur peut jouer un terrain supplémentaire pendant chacun de ses tours.
  for (const iid of state.battlefield) {
    const i = state.cards[iid];
    if (i && !abilitiesLost(db, state, i) && /^Each player may play an additional land on each of their turns\.$/m.test(cardData(db, i).oracleText)) extra += 1;
  }
  return 1 + state.players[player].extraLands + extra;
}

/** Cartes d'où le joueur peut jouer un terrain : main, exil, dessus de la bibliothèque, cimetière. */
export function landSourceOk(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (inst.zone === "hand") return inst.owner === player;
  if (inst.zone === "exile") return playableBy(state, player, inst);
  const grants = grantsFor(db, state, inst).filter((g) => g.grantor.controller === player);
  if (inst.zone === "library") return inst.owner === player && state.players[player].library[0] === inst.iid && grants.some((g) => g.st.landFromTop);
  if (inst.zone === "graveyard") return (inst.owner === player && playableBy(state, player, inst)) || inst.owner === player && (grants.some((g) => g.st.landFromGraveyard) || !!muldrothaType(db, state, player, inst) || !!paragonFor(db, state, player, inst));
  return false;
}

export function playLand(db: CardDb, state: GameState, player: number, iid: string, wantBack?: boolean) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (!landSourceOk(db, state, player, inst)) throw new RuleError("Tu ne peux pas jouer ce terrain d'ici.");
  const faces = landFaces(db, inst);
  if (!faces.length) throw new RuleError("Ce n'est pas un terrain.");
  // Face demandée ; sans précision, la face avant si c'est un terrain, sinon la face arrière.
  const back = wantBack === undefined ? !faces.includes(false) : wantBack;
  if (!faces.includes(back)) throw new RuleError(back ? "La face arrière de cette carte n'est pas un terrain." : "La face avant de cette carte n'est pas un terrain.");
  if (!isSorcerySpeed(state, player)) throw new RuleError("Un terrain se joue pendant ta phase principale, pile vide.");
  if (p.landsPlayed >= landLimit(db, state, player)) throw new RuleError("Tu as déjà joué tous tes terrains ce tour-ci.");
  const otherWay = grantsFor(db, state, inst).some((g) => g.grantor.controller === player && g.st.landFromGraveyard) || inst.zone !== "graveyard" || playableBy(state, player, inst);
  const paragon = !otherWay && !muldrothaType(db, state, player, inst) && !!paragonFor(db, state, player, inst);
  if (paragon) useParagon(db, state, player, inst);
  else if (!otherWay) useMuldrotha(db, state, player, inst);
  const from = inst.zone;
  moveCard(state, iid, "battlefield");
  if (paragon) state.cards[iid].paragon = true;
  state.cards[iid].sick = false;
  state.cards[iid].controller = player;
  p.landsPlayed++;
  state.events.push({ kind: "landPlayed", iid, player, from });
  if (back) {
    state.cards[iid].backFace = true;
    const name = lookupCard(db, inst.name)?.faces?.[1]?.name ?? inst.name;
    log(state, `${p.name} joue ${name} (face arrière de ${inst.name}).`);
    if (/you may pay 3 life\. If you don't, it enters tapped/.test(cardData(db, state.cards[iid]).oracleText)) {
      askYesNo(state, player, `Payer 3 PV pour que ${name} arrive dégagé ?`, "payLifeUntapped", { iid, life: 3 });
    } else if (/^This land enters tapped\.$/m.test(cardData(db, state.cards[iid]).oracleText)) {
      state.cards[iid].tapped = true;
    }
    return;
  }
  const front = lookupCard(db, inst.name)?.faces?.[0]?.name;
  log(state, front && landBack(db, inst) ? `${p.name} joue ${front} (face avant de ${inst.name}).` : `${p.name} joue ${inst.name}.`);
  applyEtbRules(db, state, iid, 0);
}

const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];

/** Couleurs de l'identité des commandants d'un joueur. */
export function commanderIdentity(db: CardDb, state: GameState, player: number): ManaColor[] {
  const colors = new Set<ManaColor>();
  for (const inst of Object.values(state.cards)) {
    if (inst.isCommander && inst.owner === player) for (const c of cardData(db, inst).colorIdentity) colors.add(c as ManaColor);
  }
  return WUBRG.filter((c) => colors.has(c));
}

/** Toutes les façons dont ce permanent peut produire du mana en s'engageant. */
export function manaOptions(db: CardDb, state: GameState, inst: CardInstance): ManaAbility[] {
  if (isMoonLand(db, state, inst)) return [{ colors: ["R"], amount: 1 }];
  if (isToxicLand(db, state, inst)) return [{ colors: WUBRG, amount: 1 }]; // Toxicrene
  if (inst.songForest && inst.zone === "battlefield") return [{ colors: ["G"], amount: 1 }]; // Song of the Dryads : Forêt
  if (inst.suppressed && !inst.typeOverride) return [];
  const card = cardData(db, inst);
  const out: ManaAbility[] = [...manaAbilities(card)];
  // Elsewhere Flask : le terrain est du type de base choisi (il produit seulement ce mana).
  const landType = landTypeOverride(state, inst);
  if (landType) {
    const color = ({ Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" } as Record<string, ManaColor>)[landType];
    return color ? [{ colors: [color], amount: 1 }] : out;
  }
  const text = card.faces ? card.faces[0].oracleText : card.oracleText;
  const anyColor = (amount: number, extra: Partial<ManaAbility> = {}) => out.push({ colors: WUBRG, amount, ...extra });
  // Hazel's Brewmaster : les Nourritures ont aussi les capacités de mana des créatures exilées avec lui.
  if (inst.zone === "battlefield" && subtypes(card).includes("Food"))
    for (const b of battlefieldOf(state, inst.controller)) {
      if (b.name !== "Hazel's Brewmaster" || abilitiesLost(db, state, b)) continue;
      for (const ex of b.linked ?? []) if (state.cards[ex]?.zone === "exile" && isCreature(cardData(db, state.cards[ex]))) out.push(...manaAbilities(cardData(db, state.cards[ex])));
    }
  // New Horizons : le terrain enchanté a « {T} : Ajoutez deux mana d'une même couleur ».
  if (isLand(card) && state.battlefield.some((i) => state.cards[i]?.name === "New Horizons" && state.cards[i].attachedTo === inst.iid && !abilitiesLost(db, state, state.cards[i]))) anyColor(2);
  if (card.name === "Glistening Sphere" && state.players.some((q) => !q.lost && isOpponent(state, inst.controller, q.id) && q.poison >= 3)) anyColor(3);
  // Sanctum Weaver : X manas d'une même couleur, X = nombre d'enchantements contrôlés.
  if (card.name === "Sanctum Weaver") {
    const n = battlefieldOf(state, inst.controller).filter((i) => cardData(db, i).typeLine.includes("Enchantment")).length;
    if (n > 0) anyColor(n);
  }
  // Howlsquad Heavy : à vitesse maximale, {T} : {R} par Gobelin que l'on contrôle.
  if (card.name === "Howlsquad Heavy" && inst.zone === "battlefield" && (state.players[inst.controller].speed ?? 0) >= 4) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Goblin")).length;
    if (n > 0) out.push({ colors: ["R"], amount: n });
  }
  // Ilysian Caryatid : deux manas d'une couleur si on contrôle une créature de force 4 ou plus.
  if (/^\{T\}: Add one mana of any color\. If you control a creature with power 4 or greater, add two/m.test(text)) {
    anyColor(battlefieldOf(state, inst.controller).some((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4) ? 2 : 1);
  }
  // Kami of Whispered Hopes : X manas d'une couleur, X = sa force.
  if (/^\{T\}: Add X mana of any one color, where X is this creature's power\./m.test(text) && power(db, state, inst) > 0) anyColor(power(db, state, inst));
  // Somberwald Sage : trois manas d'une couleur, pour des sorts de créature.
  if (/^\{T\}: Add three mana of any one color\. Spend this mana only to cast creature spells\./m.test(text)) anyColor(3, { only: "creature" });
  // Lotus Field : trois manas d'une même couleur.
  if (/^\{T\}: Add three mana of any one color\.$/m.test(text)) anyColor(3);
  // Plaza of Heroes.
  if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a legendary spell\./m.test(text)) anyColor(1, { only: "legendary" });
  if (/^\{T\}: Add one mana of any color among legendary permanents you control\./m.test(text)) {
    const colors = new Set<string>();
    for (const i of battlefieldOf(state, inst.controller)) if (isLegendary(cardData(db, i))) cardData(db, i).colors.forEach((x) => colors.add(x));
    if (colors.size) out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
  }
  // Overgrown Battlement : {G} par créature avec le défenseur.
  const perDefender = /^\{T\}: Add \{([WUBRGC])\} for each creature you control with defender\./m.exec(text);
  if (perDefender) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasKeyword(db, state, i, "Defender")).length;
    if (n > 0) out.push({ colors: [perDefender[1] as ManaColor], amount: n });
  }
  // Jurassic Park : {G} par Dinosaure que l'on contrôle.
  if (/^\{T\}: Add \{G\} for each Dinosaur you control\./m.test(text)) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Dinosaur")).length;
    if (n > 0) out.push({ colors: ["G"], amount: n });
  }
  // Throne of Eldraine : quatre manas de la couleur choisie, pour des sorts monocolores de cette couleur.
  if (/^\{T\}: Add four mana of the chosen color\. Spend this mana only to cast monocolored spells of that color\./m.test(text) && inst.chosenColor) out.push({ colors: [inst.chosenColor], amount: 4, only: `mono:${inst.chosenColor}` });
  // Coldsteel Heart : la couleur choisie.
  if (/^\{T\}: Add one mana of the chosen color\./m.test(text) && inst.chosenColor) out.push({ colors: [inst.chosenColor], amount: 1 });
  // Jeton Powerstone : {C} qui ne paie pas les sorts non-artefact.
  if (/^\{T\}: Add \{C\}\. This mana can't be spent to cast a nonartifact spell\./m.test(text)) out.splice(0, out.length, { colors: ["C"], amount: 1, only: "powerstone" });
  // Mirrex : un mana de n'importe quelle couleur le tour où il est arrivé.
  if (/^\{T\}: Add one mana of any color\. Activate only if this land entered this turn\./m.test(text) && inst.enteredTurn === state.turn) anyColor(1);
  // Chrome Mox : un mana de l'une des couleurs de la carte exilée.
  if (/^\{T\}: Add one mana of any of the exiled card's colors\./m.test(text)) {
    const colors = new Set<string>();
    for (const l of inst.linked ?? []) if (state.cards[l]?.zone === "exile") cardData(db, state.cards[l]).colors.forEach((c) => colors.add(c));
    if (colors.size) out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
  }
  // Saprazzan Skerry : {U}{U} en retirant un marqueur d'épuisement.
  if (/^\{T\}, Remove a depletion counter from this land: Add \{U\}\{U\}\./m.test(text) && (inst.counters.depletion ?? 0) > 0) out.push({ colors: ["U"], amount: 2, depletion: true });
  // Everflowing Chalice : {C} par marqueur de charge.
  if (/^\{T\}: Add \{C\} for each charge counter on this artifact\./m.test(text) && (inst.counters.charge ?? 0) > 0) out.push({ colors: ["C"], amount: inst.counters.charge, ...(/Spend this mana only on costs that contain \{X\}/.test(text) ? { only: "xCost" } : {}) });
  // Astral Cornucopia : un mana d'une couleur par marqueur de charge.
  if (/^\{T\}: Choose a color\. Add one mana of that color for each charge counter on this artifact\./m.test(text) && (inst.counters.charge ?? 0) > 0) anyColor(inst.counters.charge);
  // Lotus Bloom : trois manas d'une couleur en se sacrifiant.
  if (/^\{T\}, Sacrifice this artifact: Add three mana of any one color\./m.test(text)) anyColor(3, { sacrifice: true });
  // Spire of Industry.
  if (/^\{T\}, Pay 1 life: Add one mana of any color\. Activate only if you control an artifact\./m.test(text) && battlefieldOf(state, inst.controller).some((i) => isArtifact(cardData(db, i)))) anyColor(1, { life: 1 });
  // Terrains « prospères » : la couleur choisie en arrivant.
  if (/^\{T\}: Add \{[WUBRG]\} or one mana of the chosen color\./m.test(text)) {
    const own = /^\{T\}: Add \{([WUBRG])\}/m.exec(text)![1] as ManaColor;
    out.push({ colors: inst.chosenColor ? [own, inst.chosenColor] : [own], amount: 1 });
  }
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^\{T\}: Add one mana of any color in your commander's color identity\./.test(line)) {
      out.push({ colors: commanderIdentity(db, state, inst.controller), amount: 1 });
    } else if (/^\{T\}: Add one mana of any color that a land an opponent controls could produce\./.test(line)) {
      const colors = new Set<ManaColor>();
      for (const other of state.battlefield.map((i) => state.cards[i])) {
        if (!other || other.controller === inst.controller || !isLand(cardData(db, other))) continue;
        const t = cardData(db, other).oracleText;
        if (/Add one mana of any color/.test(t)) WUBRG.forEach((c) => colors.add(c));
        for (const a of manaAbilities(cardData(db, other))) a.colors.forEach((c) => c !== "C" && colors.add(c));
      }
      out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
    } else if (/^\{T\}: Add X mana in any combination of colors, where X is the number of creatures you control with defender\./.test(line)) {
      // Axebane Guardian : X mana répartis comme on veut entre les couleurs.
      const x = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasKeyword(db, state, i, "Defender")).length;
      if (x > 0) out.push({ colors: WUBRG, amount: x, combo: true });
    } else if (/^\{T\}: Add two mana in any combination of colors\. Spend this mana only to cast spells from exile\./.test(line)) {
      // Interdimensional Web Watch.
      out.push({ colors: WUBRG, amount: 2, combo: true, only: "fromExile" });
    } else if (/^\{T\}: Add \{W\}\. Spend this mana only to cast an Angel spell\./.test(line)) {
      out.push({ colors: ["W"], amount: 1, only: "type:Angel" });
    } else if (/^\{T\}: Add two mana in any combination of colors\. Spend this mana only to cast creature spells or activate abilities of creature sources\./.test(line)) {
      // Gwenna, Eyes of Gaea : deux mana répartis comme on veut, pour des sorts de créature ou des capacités de créatures.
      out.push({ colors: WUBRG, amount: 2, combo: true, only: "creatureOrAbility" });
    } else if (/^\{T\}: Add two mana in any combination of colors\. Spend this mana only to cast Elemental spells or activate abilities of Elemental/.test(line)) {
      // Smokebraider, Flamebraider.
      out.push({ colors: WUBRG, amount: 2, combo: true, only: "elemental" });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast an Elemental spell or activate an ability of an Elemental\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "elemental" });
    } else if (/^\{T\}: Add \{G\} for each creature with power 4 or greater you control\./.test(line)) {
      const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4).length;
      if (n > 0) out.push({ colors: ["G"], amount: n });
    } else if (/^\{T\}, Pay 1 life: Add one mana of any color\. Spend this mana only to cast a spell with devoid\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, life: 1, only: "devoid" });
    } else if (/^\{T\}: Add one mana of any color\. This land deals (\d+) damage to you\./.test(line)) {
      // Grand Coliseum (1), Tarnished Citadel (3).
      out.push({ colors: WUBRG, amount: 1, pain: Number(/deals (\d+) damage/.exec(line)![1]) });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a Dragon spell or an Omen spell\./.test(line)) {
      // Maelstrom of the Spirit Dragon.
      out.push({ colors: WUBRG, amount: 1, only: "dragonOmen" });
    } else if (/^\{T\}: Add \{C\}\. If a card is exiled with this land, add \{C\}\{C\} instead\./.test(line)) {
      // Ugin's Labyrinth.
      out.push({ colors: ["C"], amount: (inst.linked ?? []).some((i) => state.cards[i]?.zone === "exile") ? 2 : 1 });
    } else if (/^\{T\}, Pay 1 life: Add one mana of any color\. Spend this mana only to cast a Vampire spell\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, life: 1, only: "type:Vampire" });
    } else if (/^\{T\}: Add one mana of any color\. Put a nest counter on this creature\.$/.test(line)) {
      // Twitching Doll : le marqueur nid est posé par son déclencheur « manaTapped » (cards/korvold.ts).
      out.push({ colors: WUBRG, amount: 1 });
    } else if (/^\{T\}, Pay \d+ life: Add one mana of any color\./.test(line)) {
      // Aussi Myr Convert et Staff of Compleation (2 PV).
      out.push({ colors: WUBRG, amount: 1, life: Number(/Pay (\d+) life/.exec(line)![1]) });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a spell of the chosen type or activate an ability of a source of the chosen type\./.test(line) && inst.chosenType) {
      out.push({ colors: WUBRG, amount: 1, only: `kin:${inst.chosenType}` });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a Sliver spell\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "sliver" });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a creature spell of the chosen type or activate an ability of a creature source of the chosen type\./.test(line) && inst.chosenType) {
      out.push({ colors: WUBRG, amount: 1, only: `typeOrAbility:${inst.chosenType}` });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a creature spell of the chosen type/.test(line) && inst.chosenType) {
      out.push({ colors: WUBRG, amount: 1, only: `type:${inst.chosenType}` });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast an? (\w+) creature spell\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: `type:${/cast an? (\w+) creature spell/.exec(line)![1]}` });
    } else if (/^Metalcraft — \{T\}: Add one mana of any color\./.test(line)) {
      if (battlefieldOf(state, inst.controller).filter((i) => isArtifact(cardData(db, i))).length >= 3) out.push({ colors: WUBRG, amount: 1 });
    } else if (/^\{T\}: Add one mana of any color among legendary creatures and planeswalkers you control\./.test(line)) {
      const colors = new Set<string>();
      for (const i of battlefieldOf(state, inst.controller)) {
        const c = cardData(db, i);
        if (isLegendary(c) && (isCreature(c) || isPlaneswalker(c))) c.colors.forEach((x) => colors.add(x));
      }
      out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
    } else if (/^Psychic Stimulus — \{T\}: Add \{C\}\{C\}\./.test(line)) {
      out.push({ colors: ["C"], amount: 2 });
    } else if (/^Genomic Enhancement — \{T\}: Add one mana of any color\. If this mana is spent to cast a creature spell/.test(line)) {
      out.push({ colors: WUBRG, amount: 1 });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a creature spell\.$/.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "creature" });
    } else if (/^\{T\}, Pay 1 life: Add \{([WUBRG])\} or \{([WUBRG])\}\.$/.test(line)) {
      const m = /\{([WUBRG])\} or \{([WUBRG])\}/.exec(line)!;
      out.push({ colors: [m[1] as ManaColor, m[2] as ManaColor], amount: 1, life: 1 });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a planeswalker spell\.$/.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "planeswalker" });
    } else if (/^\{T\}: Add \{R\}\. Spend this mana only to cast a planeswalker spell\.$/.test(line)) {
      out.push({ colors: ["R"], amount: 1, only: "planeswalker" });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a legendary spell/.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "legendary" });
    } else if (/^Ferocious — \{T\}: Add \{G\}\{G\}\{G\}\{G\}\./.test(line)) {
      if (battlefieldOf(state, inst.controller).some((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4)) out.push({ colors: ["G"], amount: 4 });
    } else if (/^\{T\}: Add \{C\}\. If Gemstone Caverns has a luck counter/.test(line) && (inst.counters.luck ?? 0) > 0) {
      out.splice(0, out.length, { colors: WUBRG, amount: 1 });
    } else if (/^I — This Saga gains "\{T\}: Add \{C\}\."/.test(line) && (inst.counters.lore ?? 0) >= 1) {
      out.push({ colors: ["C"], amount: 1 });
    } else if (/^(?:\{T\}, )?Sacrifice this (artifact|token): Add one mana of any color\./.test(line)) {
      // Trésor (deux mana d'une même couleur avec Goldspan Dragon).
      const goldspan = battlefieldOf(state, inst.controller).some((i) => i.name === "Goldspan Dragon" && !abilitiesLost(db, state, i));
      out.push({ colors: WUBRG, amount: goldspan && cardData(db, inst).typeLine.includes("Treasure") ? 2 : 1, sacrifice: true });
    }
  }
  if (inst.zone === "battlefield" && grantsFor(db, state, inst).some((g) => g.st.manaAny)) out.push({ colors: WUBRG, amount: 1 });
  if (inst.zone === "battlefield" && grantsFor(db, state, inst).some((g) => g.st.manaCreatureOnly)) out.push({ colors: WUBRG, amount: 1, only: "creature" });
  const xOnly = inst.zone === "battlefield" ? grantsFor(db, state, inst).find((g) => g.st.manaXOnly) : undefined;
  if (xOnly) out.push({ colors: ["C"], amount: xOnly.st.manaXOnly!, only: "xCost" });
  // Brightcap Badger : les Champignons et les Saprolings ont « {T} : Ajoutez {G} ».
  const grantedColor = inst.zone === "battlefield" ? grantsFor(db, state, inst).find((g) => g.st.manaColor)?.st.manaColor : undefined;
  if (grantedColor) out.push({ colors: [grantedColor], amount: 1 });
  // Verge : la seconde couleur seulement si l'on contrôle un terrain de l'un des deux types.
  const verge = /^\{T\}: Add \{([WUBRG])\}\. Activate only if you control an? (\w+) or an? (\w+)\./m.exec(text);
  if (verge) {
    const ok = battlefieldOf(state, inst.controller).some((o) => {
      const t = cardData(db, o).typeLine;
      const added = addedLandTypes(db, state, o);
      return t.includes("Land") && [verge[2], verge[3]].some((x) => t.includes(x) || added.includes(x));
    });
    if (ok) out.push({ colors: [verge[1] as ManaColor], amount: 1 });
  }
  // Nimbus Maze : chaque couleur seulement avec le bon type de terrain.
  if (inst.name === "Nimbus Maze") {
    for (const m of text.matchAll(/^\{T\}: Add \{([WUBRG])\}\. Activate only if you control an? (Plains|Island)\./gm)) {
      const ok = battlefieldOf(state, inst.controller).some((o) => cardData(db, o).typeLine.includes(m[2]) || addedLandTypes(db, state, o).includes(m[2]));
      if (ok) out.push({ colors: [m[1] as ManaColor], amount: 1 });
    }
  }
  // Tainted Isle, Tainted Peak : deux couleurs seulement si l'on contrôle un terrain de ce type.
  const tainted = /^\{T\}: Add \{([WUBRG])\} or \{([WUBRG])\}\. Activate only if you control an? (Plains|Island|Swamp|Mountain|Forest)\./m.exec(text);
  if (tainted) {
    const ok = battlefieldOf(state, inst.controller).some((o) => {
      const t = cardData(db, o).typeLine;
      return t.includes("Land") && (t.includes(tainted[3]) || addedLandTypes(db, state, o).includes(tainted[3]));
    });
    if (ok) out.push({ colors: [tainted[1] as ManaColor, tainted[2] as ManaColor], amount: 1 });
  }
  // Gyre Sage : {G} par marqueur +1/+1 sur cette créature.
  if (/^\{T\}: Add \{G\} for each \+1\/\+1 counter on this creature\./m.test(text) && (inst.counters["+1/+1"] ?? 0) > 0) out.push({ colors: ["G"], amount: inst.counters["+1/+1"] });
  // Rishkar, Peema Renegade : chaque créature de son contrôleur avec un marqueur a « {T} : Ajoutez {G}. »
  if (
    inst.zone === "battlefield" &&
    isCreature(card) &&
    Object.values(inst.counters).some((n) => n > 0) &&
    battlefieldOf(state, inst.controller).some((r) => cardData(db, r).name === "Rishkar, Peema Renegade" && !abilitiesLost(db, state, r))
  )
    out.push({ colors: ["G"], amount: 1 });
  // Sorcerer Class (niveau 2) : les créatures ont « {T} : Ajoutez {U} ou {R} » (pour des éphémères, des rituels ou un niveau de Classe).
  if (
    inst.zone === "battlefield" &&
    isCreature(card) &&
    battlefieldOf(state, inst.controller).some((r) => cardData(db, r).name === "Sorcerer Class" && (r.classLevel ?? 1) >= 2 && !abilitiesLost(db, state, r))
  )
    out.push({ colors: ["U", "R"], amount: 1, only: "instantSorceryClass" });
  // Tablet of Discovery : {R}{R} à dépenser seulement pour lancer des éphémères et des rituels.
  if (/^\{T\}: Add \{R\}\{R\}\. Spend this mana only to cast instant and sorcery spells\./m.test(text)) out.push({ colors: ["R"], amount: 2, only: "instantSorcery" });
  // Temple of the False God : {C}{C} si l'on contrôle cinq terrains ou plus.
  if (/^\{T\}: Add \{C\}\{C\}\. Activate only if you control five or more lands\./m.test(text) && battlefieldOf(state, inst.controller).filter((i) => isLand(cardData(db, i))).length >= 5) out.push({ colors: ["C"], amount: 2 });
  // The Notary Hobbits : {C} par Halfelin que l'on contrôle.
  if (/^\{T\}: Add \{C\} for each Halfling you control\./m.test(text)) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Halfling")).length;
    if (n > 0) out.push({ colors: ["C"], amount: n });
  }
  // White Lotus Tile : X manas d'une couleur, X = le plus grand nombre de créatures partageant un type.
  if (/^\{T\}: Add X mana of any one color, where X is the greatest number of creatures you control that have a creature type in common\./m.test(text)) {
    const mine = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)));
    const all = mine.filter((i) => cardData(db, i).keywords.includes("Changeling")).length;
    const by = new Map<string, number>();
    for (const i of mine) {
      if (cardData(db, i).keywords.includes("Changeling")) continue;
      for (const t of new Set(cardData(db, i).typeLine.split("—")[1]?.trim().split(" ").filter(Boolean) ?? [])) by.set(t, (by.get(t) ?? 0) + 1);
    }
    const n = all + Math.max(0, ...by.values());
    if (n > 0) anyColor(n);
  }
  // Jeton Mélange d'Eldrazi : se sacrifie pour {C} (sans s'engager).
  if (/^Sacrifice this (?:creature|token): Add \{C\}\./m.test(text)) out.push({ colors: ["C"], amount: 1, sacrifice: true });
  // Marvin, Murderous Mimic : les capacités de mana des autres créatures que son contrôleur contrôle.
  if (inst.zone === "battlefield" && card.name === "Marvin, Murderous Mimic") {
    for (const o of battlefieldOf(state, inst.controller)) {
      if (o.iid === inst.iid || o.isToken || !isCreature(cardData(db, o)) || cardData(db, o).name === card.name || abilitiesLost(db, state, o)) continue;
      out.push(...manaOptions(db, state, { ...inst, name: o.name, copied: o.copied, counters: inst.counters }));
    }
  }
  // Elvish Archdruid : {G} par Elfe que l'on contrôle ; Priest of Titania : {G} par Elfe sur le champ de bataille.
  const perElf = /^\{T\}: Add \{G\} for each Elf( you control|) ?(?:on the battlefield)?\./m.exec(text);
  if (perElf && inst.zone === "battlefield") {
    const mine = /^\{T\}: Add \{G\} for each Elf you control\./m.test(text);
    const n = state.battlefield.filter((i) => {
      const o = state.cards[i];
      return !!o && (!mine || o.controller === inst.controller) && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Elf");
    }).length;
    if (n > 0) out.push({ colors: ["G"], amount: n });
  }
  // Wirewood Channeler : X manas d'une couleur, X = les Elfes sur le champ de bataille.
  if (inst.zone === "battlefield" && /^\{T\}: Add X mana of any one color, where X is the number of Elves on the battlefield\./m.test(text)) {
    const n = state.battlefield.filter((i) => !!state.cards[i] && hasCreatureType(db, state, state.cards[i], "Elf")).length;
    if (n > 0) anyColor(n);
  }
  // Joraga Treespeaker : niveau 1-4, {G}{G} ; niveau 5+, tes Elfes (lui compris) ont « {T} : Ajoutez {G}{G} ».
  if (inst.zone === "battlefield") {
    const own = card.name === "Joraga Treespeaker" && (inst.counters.level ?? 0) >= 1;
    const granted = hasCreatureType(db, state, inst, "Elf") && battlefieldOf(state, inst.controller).some((t) => cardData(db, t).name === "Joraga Treespeaker" && (t.counters.level ?? 0) >= 5 && !abilitiesLost(db, state, t));
    if (own || granted) out.push({ colors: ["G"], amount: 2 });
  }
  // Marwyn, the Nurturer : {G} égal à sa force.
  if (/^\{T\}: Add an amount of \{G\} equal to [\w' ]+'s power\./m.test(text) && inst.zone === "battlefield") {
    const n = power(db, state, inst);
    if (n > 0) out.push({ colors: ["G"], amount: n });
  }
  // Serra's Sanctum : {W} pour chaque enchantement que l'on contrôle.
  if (/^\{T\}: Add \{W\} for each enchantment you control\./m.test(text)) {
    const n = battlefieldOf(state, inst.controller).filter((i) => cardData(db, i).typeLine.includes("Enchantment")).length;
    if (n > 0) out.push({ colors: ["W"], amount: n });
  }
  // Gaea's Cradle : {G} par créature que l'on contrôle.
  if (/^\{T\}: Add \{G\} for each creature you control\./m.test(text)) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i))).length;
    if (n > 0) out.push({ colors: ["G"], amount: n });
  }
  // Reflecting Pool : un mana d'un type que produirait un autre terrain que l'on contrôle.
  if (/^\{T\}: Add one mana of any type that a land you control could produce\./m.test(text)) {
    const colors = new Set<ManaColor>();
    for (const o of battlefieldOf(state, inst.controller)) {
      if (o.iid === inst.iid || !isLand(cardData(db, o)) || /any type that a land you control could produce/.test(cardData(db, o).oracleText)) continue;
      for (const a of manaOptions(db, state, o)) a.colors.forEach((c) => colors.add(c));
    }
    const all: ManaColor[] = ["W", "U", "B", "R", "G", "C"];
    // Incubation Druid : trois manas de ce type s'il a un marqueur +1/+1.
    const three = /If this creature has a \+1\/\+1 counter on it, add three mana of that type instead\./.test(text) && (inst.counters["+1/+1"] ?? 0) > 0;
    if (colors.size) out.push({ colors: all.filter((c) => colors.has(c)), amount: three ? 3 : 1 });
  }
  // Horizon of Progress : comme Reflecting Pool, mais en payant 1 PV.
  if (/^\{T\}, Pay 1 life: Add one mana of any type that a land you control could produce\./m.test(text)) {
    const colors = new Set<ManaColor>();
    for (const o of battlefieldOf(state, inst.controller)) {
      if (o.iid === inst.iid || !isLand(cardData(db, o)) || /any type that a land you control could produce/.test(cardData(db, o).oracleText)) continue;
      for (const a of manaOptions(db, state, o)) a.colors.forEach((c) => colors.add(c));
    }
    const all: ManaColor[] = ["W", "U", "B", "R", "G", "C"];
    if (colors.size) out.push({ colors: all.filter((c) => colors.has(c)), amount: 1, life: 1 });
  }
  // Urborg, Prismatic Omen, Leyline of the Guildpact : types de terrain de base ajoutés, donc leur mana.
  const BASIC_COLOR: Record<string, ManaColor> = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };
  const added = addedLandTypes(db, state, inst).map((t) => BASIC_COLOR[t]).filter((c) => !out.some((a) => a.colors.includes(c) && !a.only && !a.sacrifice && !a.life));
  if (added.length) out.push({ colors: added, amount: 1 });
  // Yavimaya, Cradle of Growth : chaque terrain est une Forêt, donc produit {G}.
  if (inst.zone === "battlefield" && isLand(card) && !out.some((a) => a.colors.includes("G") && !a.only && !a.sacrifice) && isForest(db, state, inst)) out.push({ colors: ["G"], amount: 1 });
  // Fertile Ground : le terrain enchanté donne un mana de plus, de la couleur de son choix.
  const fertile = isLand(card) ? state.battlefield.filter((i) => state.cards[i]?.name === "Fertile Ground" && state.cards[i].attachedTo === inst.iid && !abilitiesLost(db, state, state.cards[i])).length : 0;
  if (fertile) {
    let list = out.filter((a) => a.colors.length > 0);
    for (let k = 0; k < fertile; k++)
      list = list.flatMap((a) => {
        if (a.only || a.combo) return [a];
        return a.colors.flatMap((base) => {
          const made = a.all ?? (Array(a.amount).fill(base) as ManaColor[]);
          // La couleur de base d'abord : l'option « deux fois la même » reste la première choisie.
          const extras = [...new Set<ManaColor>([...(base === "C" ? [] : [base]), ...WUBRG])];
          return extras.map((e) => ({ ...a, colors: [...new Set<ManaColor>([e, ...made])], amount: made.length + 1, all: [...made, e] }));
        });
      });
    return list;
  }
  return out.filter((a) => a.colors.length > 0);
}

/** Le mana réservé `only` peut-il servir à lancer ce sort ? */
export function manaQualifies(db: CardDb, only: string, spell: CardInstance | undefined, abilitySource?: CardInstance, abilityX?: boolean): boolean {
  // Nexos : seulement pour les coûts qui contiennent {X} (sorts à {X} ou capacités à {X}).
  if (only === "xCost") return spell ? /\{X\}/.test(cardData(db, spell).manaCost.split(" // ")[0]) : !!abilityX;
  // Powerstone : paie les capacités et les sorts d'artefact.
  if (only === "powerstone") return !spell || isArtifact(cardData(db, spell));
  // Corrupted Crossroads : sorts avec le vide (devoid).
  if (only === "devoid") return !!spell && cardData(db, spell).keywords.includes("Devoid");
  // Castle Garenbrig : sorts de créature et capacités activées de créatures.
  if (only === "creatureOrAbility") return spell ? isCreature(cardData(db, spell)) : !!abilitySource && isCreature(cardData(db, abilitySource));
  // Tablet of Discovery : seulement des éphémères et des rituels.
  if (only === "instantSorcery") return !!spell && (isInstant(cardData(db, spell)) || isSorcery(cardData(db, spell)));
  // Sorcerer Class : éphémères, rituels, ou gagner un niveau de Classe.
  if (only === "instantSorceryClass") {
    if (!spell) return !!abilitySource && cardData(db, abilitySource).typeLine.includes("Class");
    return isInstant(cardData(db, spell)) || isSorcery(cardData(db, spell));
  }
  // Eclipsed Realms : un sort ou la capacité d'une source du type choisi (créature ou non).
  // Jegantha : la restriction (pas de générique) est appliquée au paiement.
  if (only === "fromExile") return spell?.zone === "exile";
  if (only === "nogeneric") return true;
  if (only.startsWith("kin:")) {
    const src = spell ?? abilitySource;
    return !!src && cardHasType(cardData(db, src), only.slice(4));
  }
  if (only.startsWith("typeOrAbility:")) {
    const type = only.slice(14);
    const src = spell ?? abilitySource;
    return !!src && isCreature(cardData(db, src)) && cardHasType(cardData(db, src), type);
  }
  // Smokebraider, Primal Beyond : sorts d'Élémental et capacités d'Élémentaux.
  if (only === "elemental") {
    const src = spell ?? abilitySource;
    return !!src && /\bElemental\b|Changeling/.test(`${cardData(db, src).typeLine} ${cardData(db, src).keywords.join(" ")}`);
  }
  if (!spell) return false;
  const card = cardData(db, spell);
  // Klauth : seulement pour lancer des sorts.
  if (only === "spell") return true;
  // Maelstrom of the Spirit Dragon : sorts de Dragon ou d'Aurore (Omen).
  if (only === "dragonOmen") return /\b(Dragon|Omen)\b/.test(card.typeLine.split("—")[1] ?? "");
  if (only === "sliver") return isSliverCard(card);
  if (only === "legendary") return isLegendary(card);
  if (only === "planeswalker") return isPlaneswalker(card);
  if (only === "noncreature") return !isCreature(card);
  // Codsworth, Handy Helper : sorts d'Aura et/ou d'Équipement.
  if (only === "auraEquipment") return /\b(Aura|Equipment)\b/.test(card.typeLine);
  if (only === "creature") return isCreature(card);
  // Jaya Ballard : sorts d'éphémère ou de rituel.
  if (only === "instantSorcery") return isInstant(card) || isSorcery(card);
  // Throne of Eldraine : sorts monocolores de cette couleur.
  if (only.startsWith("mono:")) return card.colors.length === 1 && card.colors[0] === only.slice(5);
  if (only.startsWith("card:")) return spell.iid === only.slice(5);
  if (only.startsWith("type:")) return isCreature(card) && cardHasType(card, only.slice(5));
  return false;
}

/** Phyrexian Revoker : les capacités activées des sources du nom choisi ne peuvent pas être activées. */
export function revoked(db: CardDb, state: GameState, inst: CardInstance, mana = true): boolean {
  if (karnLocked(db, state, inst) || myrelLocked(db, state, inst) || linvalaLocked(db, state, inst) || clarionLocked(db, state, inst)) return true;
  const name = nameOf(db, inst);
  return state.battlefield.some((i) => {
    const r = state.cards[i];
    if (!r || r.chosenName !== name || abilitiesLost(db, state, r)) return false;
    return r.name === "Phyrexian Revoker" || ((r.name === "Pithing Needle" || r.name === "Sorcerous Spyglass") && !mana);
  });
}

/** Clarion Conqueror : les capacités activées des artefacts, créatures et planeswalkers (mana comprises) ne peuvent pas être activées. */
export function clarionLocked(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield") return false;
  const c = cardData(db, inst);
  if (!isArtifact(c) && !isCreature(c) && !isPlaneswalker(c)) return false;
  return state.battlefield.some((i) => {
    const k = state.cards[i];
    return !!k && k.name === "Clarion Conqueror" && !abilitiesLost(db, state, k);
  });
}

/** Myrel, Shield of Argive : pendant le tour de son contrôleur, les adversaires n'activent pas de capacités d'artefacts, de créatures ou d'enchantements. */
export function myrelLocked(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || !/Artifact|Creature|Enchantment/.test(cardData(db, inst).typeLine)) return false;
  return state.battlefield.some((i) => {
    const m = state.cards[i];
    return !!m && (m.name === "Myrel, Shield of Argive" || m.name === "Grand Abolisher") && isActive(state, m.controller) && isOpponent(state, m.controller, inst.controller) && !abilitiesLost(db, state, m);
  });
}

/** Linvala, Keeper of Silence : les capacités activées des créatures adverses ne peuvent pas être activées. */
export function linvalaLocked(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || !isCreature(cardData(db, inst))) return false;
  // Cursed Totem : aucune capacité activée de créature, pour tout le monde.
  if (state.battlefield.some((i) => state.cards[i]?.name === "Cursed Totem" && !state.cards[i].suppressed)) return true;
  return state.battlefield.some((i) => {
    const l = state.cards[i];
    return !!l && l.name === "Linvala, Keeper of Silence" && isOpponent(state, l.controller, inst.controller) && !abilitiesLost(db, state, l);
  });
}

/** Karn, the Great Creator : les capacités activées des artefacts de ses adversaires ne peuvent pas être activées. */
export function karnLocked(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || !isArtifact(cardData(db, inst))) return false;
  return state.battlefield.some((i) => {
    const k = state.cards[i];
    return !!k && k.controller !== inst.controller && cardData(db, k).name === "Karn, the Great Creator" && !abilitiesLost(db, state, k);
  });
}

/** Badgermole Cub : engager une créature pour du mana ajoute {G}. */
export function badgermole(db: CardDb, state: GameState, player: number) {
  const n = battlefieldOf(state, player).filter((i) => i.name === "Badgermole Cub" && !abilitiesLost(db, state, i)).length;
  state.players[player].manaPool.G += n;
}

export function tapForMana(db: CardDb, state: GameState, player: number, iid: string, color: ManaColor, mix?: Partial<Record<ManaColor, number>>) {
  const inst = getCard(state, iid);
  if (inst.zone !== "battlefield" || inst.controller !== player) throw new RuleError("Tu ne contrôles pas ce permanent.");
  const card = cardData(db, inst);
  // Mélange d'Eldrazi : « Sacrifice this creature: Add {C} » ne demande ni dégagement ni absence de mal d'invocation.
  const sacOnly = /^Sacrifice this (?:creature|token): Add \{C\}\./m.test(card.oracleText);
  if (inst.tapped && !sacOnly) throw new RuleError(`${inst.name} est déjà engagé.`);
  if (isCreature(card) && inst.sick && !sacOnly && !hasKeyword(db, state, inst, "Haste")) throw new RuleError(`${inst.name} vient d'arriver (mal d'invocation).`);
  if (revoked(db, state, inst)) throw new RuleError(`Les capacités de ${inst.name} ne peuvent pas être activées (Phyrexian Revoker).`);
  // On préfère une capacité sans restriction ni coût en points de vie.
  const ability = manaOptions(db, state, inst)
    .filter((a) => a.colors.includes(color))
    .sort((a, b) => (a.only ? 1 : 0) + (a.life || a.pain ? 2 : 0) + (a.sacrifice ? 4 : 0) - ((b.only ? 1 : 0) + (b.life || b.pain ? 2 : 0) + (b.sacrifice ? 4 : 0)) || b.amount - a.amount)[0];
  if (!ability) throw new RuleError(`${inst.name} ne produit pas ce mana.`);
  const p = state.players[player];
  if (ability.life) {
    if (lifeLocked(state, p.id)) throw new RuleError("Ton total de points de vie ne peut pas changer.");
    payLife(state, p.id, ability.life);
  }
  inst.tapped = true;
  const beforeTap = { ...p.manaPool };
  const restrictedBefore = p.restricted.map((r) => ({ ...r }));
  if (ability.only) {
    const addRestricted = (c: ManaColor, n: number) => {
      const entry = p.restricted.find((r) => r.color === c && r.only === ability.only);
      if (entry) entry.n += n;
      else p.restricted.push({ color: c, n, only: ability.only! });
    };
    if (ability.combo && mix) {
      // Mélange de couleurs choisi par le joueur, avec restriction (Gwenna, Eyes of Gaea).
      const entries = Object.entries(mix) as [ManaColor, number][];
      const total = entries.reduce((n, [, k]) => n + k, 0);
      if (total !== ability.amount || entries.some(([c, k]) => k < 0 || !ability.colors.includes(c))) {
        inst.tapped = false;
        throw new RuleError(`Répartis exactement ${ability.amount} mana.`);
      }
      for (const [c, k] of entries) if (k > 0) addRestricted(c, k);
    } else addRestricted(color, ability.amount);
  } else if (ability.all) for (const c of ability.all) p.manaPool[c]++;
  else if (ability.combo && mix) {
    // Mélange de couleurs choisi par le joueur (Axebane Guardian).
    const entries = Object.entries(mix) as [ManaColor, number][];
    const total = entries.reduce((n, [, k]) => n + k, 0);
    if (total !== ability.amount || entries.some(([c, k]) => k < 0 || !ability.colors.includes(c))) {
      inst.tapped = false;
      throw new RuleError(`Répartis exactement ${ability.amount} mana.`);
    }
    for (const [c, k] of entries) p.manaPool[c] += k;
  } else p.manaPool[color] += ability.amount;
  // Mana venu d'une source neige (pour {S}).
  if (card.typeLine.includes("Snow"))
    for (const c of Object.keys(p.manaPool) as ManaColor[]) {
      const d = p.manaPool[c] - beforeTap[c];
      if (d > 0) (p.snowPool ??= {})[c] = (p.snowPool[c] ?? 0) + d;
    }
  // Mana Reflection : le permanent produit deux fois ce mana.
  reflectMana(db, state, player, beforeTap, restrictedBefore);
  // Forsaken Monument : un permanent engagé pour {C} donne un {C} de plus.
  if (!sacOnly) {
    const colorless = (rs: { color: ManaColor; n: number }[]) => rs.filter((r) => r.color === "C").reduce((n, r) => n + r.n, 0);
    if (p.manaPool.C > beforeTap.C || colorless(p.restricted) > colorless(restrictedBefore)) p.manaPool.C += monumentBonus(db, state, player);
  }
  if (isCreature(card)) p.creatureMana = (p.creatureMana ?? 0) + ability.amount;
  // Magus Lucea Kane : le prochain sort ou la prochaine capacité avec {X} ce tour-ci sera copié.
  if (/When you next cast a spell with \{X\} in its mana cost or activate an ability with \{X\} in its activation cost this turn, copy that spell or ability\./.test(card.oracleText)) (state.xCopyWatch ??= []).push({ turn: state.turn, controller: player, source: iid });
  if (/If this mana is spent to cast a creature spell, that creature enters with an additional \+1\/\+1 counter on it\./.test(card.oracleText)) p.growMana = (p.growMana ?? 0) + ability.amount;
  if (inst.name === "Path of Ancestry") p.ancestry = (p.ancestry ?? 0) + 1;
  if (card.name === "Barracks of the Thousand" || (card.faces && inst.transformed && card.faces[1]?.name === "Barracks of the Thousand")) p.barracksMana = (p.barracksMana ?? 0) + ability.amount;
  if (inst.transformed && card.faces?.[1]?.name === "Tecutlan, the Searing Rift") p.tecutlanMana = (p.tecutlanMana ?? 0) + ability.amount;
  state.events.push({ kind: "tapped", iid, player });
  state.events.push({ kind: "manaTapped", iid, player });
  // Mana supplémentaire : Wild Growth, Utopia Sprawl ; The Great Henge fait gagner 2 PV.
  for (const aura of state.battlefield.map((i) => state.cards[i]).filter((a) => a?.attachedTo === iid && !abilitiesLost(db, state, a))) {
    if (aura.name === "Wild Growth" || aura.name === "Wolfwillow Haven") p.manaPool.G++;
    if (aura.name === "Utopia Sprawl" && aura.chosenColor) p.manaPool[aura.chosenColor]++;
    if (aura.name === "Overgrowth") p.manaPool.G += 2;
    if (aura.name === "Elvish Guidance") p.manaPool.G += state.battlefield.filter((i) => !!state.cards[i] && hasCreatureType(db, state, state.cards[i], "Elf")).length;
  }
  if (inst.name === "The Great Henge" && !abilitiesLost(db, state, inst)) gainLife(state, player, 2);
  // Mana Flare, Heartbeat of Spring : un mana de plus d'un type produit par le terrain (celui que le joueur a demandé).
  if (isLand(card)) {
    const mixed = mix ? (Object.entries(mix) as [ManaColor, number][]).filter(([, k]) => k > 0).map(([c]) => c) : [];
    landManaBonus(db, state, player, mixed.includes(color) || !mixed.length ? color : mixed[0]);
  }
  // Extraplanar Lens : un terrain de même nom que la carte exilée produit un mana de plus.
  if (isLand(card)) lensBonus(db, state, player, inst, color);
  // Nissa, Who Shakes the World : une Forêt engagée pour du mana donne un {G} de plus.
  if (isForest(db, state, inst)) {
    const nissas = battlefieldOf(state, player).filter((i) => cardData(db, i).name === "Nissa, Who Shakes the World" && !abilitiesLost(db, state, i)).length;
    if (nissas) p.manaPool.G += nissas;
  }
  // Gauntlet of Power : un terrain de base engagé pour le mana de la couleur choisie en donne un de plus.
  if (card.typeLine.includes("Basic") && isLand(card)) {
    const gauntlets = state.battlefield.filter((i) => state.cards[i]?.name === "Gauntlet of Power" && state.cards[i].chosenColor === color && !abilitiesLost(db, state, state.cards[i])).length;
    if (gauntlets) p.manaPool[color] += gauntlets;
  }
  // Regal Behemoth : un terrain engagé pour du mana pendant que son contrôleur est le monarque donne un mana de plus
  // (de la couleur produite ; le mana de n'importe quelle couleur ne se choisit pas au milieu d'un paiement).
  if (isLand(card) && state.monarch === player && battlefieldOf(state, player).some((c) => c.name === "Regal Behemoth" && !abilitiesLost(db, state, c)))
    p.manaPool[color]++;
  if (isCreature(card)) badgermole(db, state, player);
  // High Tide : chaque Île engagée pour du mana donne {U} de plus (par exemplaire résolu ce tour-ci ; ce mana ne vient pas d'une source neige).
  if (state.highTide?.turn === state.turn && isLand(card) && (card.typeLine.includes("Island") || addedLandTypes(db, state, inst).includes("Island"))) {
    p.manaPool.U += state.highTide.n;
  }
  if (ability.pain) dealDamage(state, db, inst, { kind: "player", player }, ability.pain);
  if (ability.depletion) {
    addCounters(state, iid, "depletion", -1, true);
    if (!(inst.counters.depletion > 0)) {
      log(state, `${inst.name} n'a plus de marqueur d'épuisement : il est sacrifié.`);
      moveCard(state, iid, "graveyard");
    }
  }
  if (ability.sacrifice) {
    if (cardData(db, inst).typeLine.includes("Treasure")) p.treasureMana = (p.treasureMana ?? 0) + ability.amount;
    log(state, `${p.name} sacrifie ${inst.name} pour du mana.`);
    moveSacrificed(state, iid);
  }
}

/** Mana Reflection : ajoute à la réserve autant de mana que ce que le permanent vient de produire (par exemplaire, doublé à chaque fois). */
export function reflectMana(db: CardDb, state: GameState, player: number, before: Record<ManaColor, number>, restricted: { color: ManaColor; only: string; n: number }[] = []) {
  const n = battlefieldOf(state, player).filter((c) => c.name === "Mana Reflection" && !abilitiesLost(db, state, c)).length;
  if (!n) return;
  const pool = state.players[player].manaPool;
  for (const c of Object.keys(pool) as ManaColor[]) pool[c] += Math.max(0, pool[c] - (before[c] ?? 0)) * (2 ** n - 1);
  for (const r of state.players[player].restricted) r.n += Math.max(0, r.n - (restricted.find((b) => b.color === r.color && b.only === r.only)?.n ?? 0)) * (2 ** n - 1);
}

/** Forsaken Monument : {C} de plus par permanent engagé pour {C}. */
export function monumentBonus(db: CardDb, state: GameState, player: number): number {
  return battlefieldOf(state, player).filter((c) => c.name === "Forsaken Monument" && !abilitiesLost(db, state, c)).length;
}

/** Nombre de Mana Flare / Heartbeat of Spring en jeu (« Whenever a player taps a land for mana… »). */
export function landManaDoublers(db: CardDb, state: GameState, player?: number): number {
  // Mirari's Wake : seulement pour les terrains de son contrôleur.
  const wakes = player === undefined ? 0 : battlefieldOf(state, player).filter((c) => (c.name === "Mirari's Wake" || c.name === "Zendikar Resurgent") && !abilitiesLost(db, state, c)).length;
  return wakes + state.battlefield.filter((i) => {
    const c = state.cards[i];
    return !!c && !abilitiesLost(db, state, c) && /^Whenever a player taps a land for mana, that player adds one mana of any type that land produced\.$/m.test(cardData(db, c).oracleText);
  }).length;
}

/** Mana Flare, Heartbeat of Spring : le joueur ajoute un mana de ce type par exemplaire. */
export function landManaBonus(db: CardDb, state: GameState, player: number, type: ManaColor) {
  const n = landManaDoublers(db, state, player);
  if (!n) return;
  state.players[player].manaPool[type] += n;
}

/** Extraplanar Lens : un terrain de même nom que la carte exilée avec une Lentille ajoute un mana du type qu'il a produit (à son contrôleur). */
export function lensBonus(db: CardDb, state: GameState, player: number, land: CardInstance, type: ManaColor) {
  const n = state.battlefield.filter((i) => {
    const l = state.cards[i];
    return !!l && l.name === "Extraplanar Lens" && !abilitiesLost(db, state, l) && (l.linked ?? []).some((x) => state.cards[x]?.zone === "exile" && state.cards[x].name === land.name);
  }).length;
  if (n) state.players[player].manaPool[type] += n;
}

/** Mana Flare avec un terrain qui a produit plusieurs types : le joueur choisit le type du mana ajouté. */
export function askLandManaBonus(db: CardDb, state: GameState, player: number, types: ManaColor[]) {
  if (!types.length || !landManaDoublers(db, state, player)) return;
  if (types.length === 1) return landManaBonus(db, state, player, types[0]);
  const names: Record<ManaColor, string> = { W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert", C: "Incolore" };
  askChoice(state, { kind: "chooseMode", player, prompt: "Mana Flare / Heartbeat of Spring : quel type de mana ajouter (un type produit par le terrain) ?", modes: types.map((t) => names[t]), key: "landManaBonus", data: { types } });
}
defineChoice("landManaBonus", (db, state, player, answer, data) => {
  const types = data.types as ManaColor[];
  landManaBonus(db, state, player, types[answer.mode ?? 0] ?? types[0]);
});

defineChoice("chooseCardType", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  inst.chosenCardType = (data.types as string[])[answer.mode ?? 0];
  log(state, `${inst.name} : type choisi, ${inst.chosenCardType}.`);
});
