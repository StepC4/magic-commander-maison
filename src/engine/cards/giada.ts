// Cartes du deck giada (bracket 3, Archidekt) : Giada, Font of Hope, tribu des Anges.
// Dans le moteur : Giada et le type choisi de Serra's Emissary (game/lands.ts, characteristics.ts), Linvala (game/lands.ts),
// Herald of Eternal Dawn (ops.ts, game/stateBased.ts), Brisela et Serra Paragon (game/costs.ts), retours à la mort (events.ts).
import { type Card } from "../../shared/cards.ts";
import { STARTING_LIFE } from "../../shared/deckValidation.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, cardHasType, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isLand, isPermanentCard, isPlaneswalker, power, subtypes, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game/lands.ts";
import { autoPay } from "../game/costs.ts";
import { addCounters, destroy, drawCards, gainLife, log, moveCard, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isActive, isTwoHeaded, TWO_HEADED_LIFE } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { chosenTargets, legalTargets } from "./lib/chosenTargets.ts";
import { alive, choose, convoke, copyTokens, delay, equip, make, modalSpell, onHost, filterMana, phaseOut, reanimate, self, spell, targetCard } from "./lib/index.ts";

const BRUNA = "Bruna, the Fading Light";
const GISELA = "Gisela, the Broken Blade";

const startingLife = (state: GameState) => (isTwoHeaded(state) ? TWO_HEADED_LIFE : STARTING_LIFE[state.format]);
const angel = (db: Parameters<typeof cardData>[0], state: GameState, c: CardInstance) => isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Angel");
const etbSelf = (label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({ label, event: "etb", condition: self, resolve });
const yourUpkeep: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;
const myGraveyard = (state: GameState, player: number) => state.players[player].graveyard;

// ───────────────────────── Cartes partagées ─────────────────────────

defineCard("Archivist of Oghma", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire fouille sa bibliothèque : tu gagnes 1 PV et pioches",
      event: "search",
      condition: (_db, state, me, e) => e.player !== undefined && e.player !== me.controller && !sameTeam(state, me.controller, e.player),
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});
function sameTeam(state: GameState, a: number, b: number) {
  return isTwoHeaded(state) && Math.floor(a / 2) === Math.floor(b / 2);
}

const landCount = (db: Parameters<typeof cardData>[0], state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isLand(cardData(db, i))).length;

defineCard("Land Tax", {
  complete: true,
  triggered: [
    {
      label: "Entretien : un adversaire a plus de terrains, cherche jusqu'à trois terrains de base",
      event: "upkeep",
      condition: (db, state, me, e) => e.player === me.controller && state.players.some((p) => !p.lost && p.id !== me.controller && !sameTeam(state, p.id, me.controller) && landCount(db, state, p.id) > landCount(db, state, me.controller)),
      resolve: ({ db, state, controller }) => {
        if (!state.players.some((p) => !p.lost && p.id !== controller && !sameTeam(state, p.id, controller) && landCount(db, state, p.id) > landCount(db, state, controller))) return;
        searchLibrary(db, state, controller, (c) => c.typeLine.includes("Basic") && isLand(c), { to: "hand", reveal: true, max: 3, prompt: "Land Tax : jusqu'à trois terrains de base" });
      },
    },
  ],
});

/** Fait passer hors phase des permanents avec ce qui leur est attaché. */
function phaseOutWithAttached(state: GameState, player: number, ids: string[]) {
  const attached = state.battlefield.filter((i) => ids.includes(state.cards[i].attachedTo ?? ""));
  phaseOut(state, player, [...new Set([...ids, ...attached])]);
  // Chacun revient au dégagement de son propre contrôleur.
}

defineCard("Talon Gates of Madara", {
  complete: true,
  triggered: [
    etbSelf("Arrive : jusqu'à une créature passe hors phase", ({ db, state, controller }) => {
      const all = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
      all.sort((a, b) => Number(state.cards[a].controller === controller) - Number(state.cards[b].controller === controller));
      choose(state, controller, "Talon Gates : quelle créature passe hors phase (jusqu'à une) ?", all, 0, 1, "giPhase");
    }),
  ],
  activated: [
    ...(["W", "U", "B", "R", "G"] as const).map((c) => filterMana(`{1}, {T} : ajouter {${c}}`, "{1}", [c])),
    {
      label: "{4} : mettre cette carte de ta main sur le champ de bataille",
      zone: "hand",
      cost: { mana: "{4}" },
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "hand") return;
        moveCard(state, source.iid, "battlefield");
        state.cards[source.iid].controller = controller;
        applyEtbRules(db, state, source.iid, 0);
      },
    },
  ],
});
defineChoice("giPhase", (_db, state, player, answer) => {
  if (answer.iids?.length) phaseOutWithAttached(state, player, answer.iids);
});

defineCard("Urza's Cave", {
  complete: true,
  activated: [
    {
      label: "{3}, {T}, sacrifier : chercher une carte de terrain, mise en jeu engagée",
      cost: { mana: "{3}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isLand, { to: "battlefield", tapped: true, prompt: "Urza's Cave : une carte de terrain" }),
    },
  ],
});

const CONCEAL = chosenTargets({ key: "giConcealTargets", name: "Clever Concealment", spec: { kind: "nonlandPermanentYouControl", label: "Cible : un permanent non-terrain que tu contrôles" }, count: () => ({ min: 0, max: 999 }), label: () => "les permanents non-terrain qui passent hors phase" });
spell(
  "Clever Concealment",
  {
    targets: [],
    ...CONCEAL,
    summary: "Convocation. N'importe quel nombre de permanents non-terrain ciblés que tu contrôles passent hors phase.",
    resolve: ({ db, state, controller, item }) => phaseOut(state, controller, legalTargets(db, state, controller, item, CONCEAL.anyTargets)),
  },
  { activated: [convoke] },
);

spell("Flare of Fortitude", {
  targets: [],
  alt: [
    {
      key: "flare",
      label: "Sacrifier une créature blanche non-jeton au lieu de payer",
      cost: "",
      targets: [],
      instant: true,
      additional: { label: "une créature blanche non-jeton à sacrifier", zone: "battlefield", filter: (db, _s, inst) => !inst.isToken && isCreature(cardData(db, inst)) && cardData(db, inst).colors.includes("W") },
      resolve: ({ state, controller }) => fortify(state, controller),
    },
  ],
  summary: "Jusqu'à la fin du tour, ton total de PV ne peut pas changer et tes permanents ont la défense talismanique et l'indestructible.",
  resolve: ({ state, controller }) => fortify(state, controller),
});
function fortify(state: GameState, controller: number) {
  state.players[controller].lifeLockTurn = state.turn;
  for (const c of battlefieldOf(state, controller)) grantUntilEndOfTurn(state, c.iid, "Hexproof", "Indestructible");
  log(state, `${playerName(state, controller)} : points de vie figés, permanents indestructibles avec la défense talismanique.`);
}

// ───────────────────────── Terrains ─────────────────────────

defineCard("Bonders' Enclave", {
  complete: true,
  activated: [
    {
      label: "{3}, {T} : piocher une carte (créature de force 4 ou plus)",
      cost: { mana: "{3}", tap: true },
      restriction: (db, state, inst) => (battlefieldOf(state, inst.controller).some((c) => isCreature(cardData(db, c)) && power(db, state, c) >= 4) ? null : "Il faut une créature de force 4 ou plus."),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Endless Atlas", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : piocher une carte (trois terrains du même nom)",
      cost: { mana: "{2}", tap: true },
      restriction: (db, state, inst) => {
        const counts = new Map<string, number>();
        for (const c of battlefieldOf(state, inst.controller)) if (isLand(cardData(db, c))) counts.set(cardData(db, c).name, (counts.get(cardData(db, c).name) ?? 0) + 1);
        return [...counts.values()].some((n) => n >= 3) ? null : "Il faut trois terrains du même nom.";
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Emeria, the Sky Ruin", {
  complete: true,
  triggered: [
    {
      label: "Entretien : avec sept Plaines, renvoyer une créature de ton cimetière",
      event: "upkeep",
      condition: (db, state, me, e) => e.player === me.controller && plains(db, state, me.controller) >= 7,
      resolve: ({ db, state, controller }) => {
        if (plains(db, state, controller) < 7) return;
        const opts = myGraveyard(state, controller).filter((i) => isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Emeria : renvoyer quelle créature sur le champ de bataille (ou aucune) ?", opts, 0, 1, "giRevive");
      },
    },
  ],
});
const plains = (db: Parameters<typeof cardData>[0], state: GameState, player: number) => battlefieldOf(state, player).filter((i) => subtypes(cardData(db, i)).includes("Plains")).length;
defineChoice("giRevive", (db, state, player, answer, data) => {
  const inst = reanimate(db, state, answer.iids?.[0], player);
  if (inst && data.angelCounters && angel(db, state, inst)) addCounters(state, inst.iid, "+1/+1", data.angelCounters as number);
});

defineCard("Idyllic Grange", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => plains(db, state, ctrl) >= 3 },
  triggered: [
    {
      label: "Arrive dégagé : un marqueur +1/+1 sur une créature que tu contrôles",
      event: "etb",
      condition: (_db, state, me, e) => e.iid === me.iid && !state.cards[me.iid].tapped,
      resolve: ({ db, state, controller }) => choose(state, controller, "Idyllic Grange : un marqueur +1/+1 sur quelle créature ?", battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid), 1, 1, "giCounter"),
    },
  ],
});
defineChoice("giCounter", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) addCounters(state, iid, "+1/+1", 1);
});

defineCard("Karoo", {
  complete: true,
  triggered: [
    etbSelf("Arrive : sacrifie-le à moins de renvoyer une Plaine dégagée", ({ db, state, controller, source }) => {
      const opts = battlefieldOf(state, controller).filter((i) => i.iid !== source?.iid && !i.tapped && subtypes(cardData(db, i)).includes("Plains")).map((i) => i.iid);
      if (!opts.length) {
        if (alive(state, source?.iid)) sacrifice(state, source!.iid);
        return;
      }
      choose(state, controller, "Karoo : renvoyer quelle Plaine dégagée ? (aucune = sacrifier Karoo)", opts, 0, 1, "giKaroo", { iid: source?.iid });
    }),
  ],
});
defineChoice("giKaroo", (_db, state, _p, answer, data) => {
  const land = alive(state, answer.iids?.[0]);
  if (land) moveCard(state, land.iid, "hand");
  else if (alive(state, data.iid as string)) sacrifice(state, data.iid as string);
});

defineCard("Kor Haven", {
  complete: true,
  activated: [
    {
      label: "{1}{W}, {T} : prévenir les blessures de combat d'une créature attaquante",
      cost: { mana: "{1}{W}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature attaquante", where: (state, _db, iid) => !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid) grantUntilEndOfTurn(state, iid, "NoCombatDamageDealt");
      },
    },
  ],
});

defineCard("Seraph Sanctuary", {
  complete: true,
  triggered: [
    etbSelf("Arrive : tu gagnes 1 PV", ({ state, controller }) => gainLife(state, controller, 1)),
    {
      label: "Un Ange arrive : tu gagnes 1 PV",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && angel(db, state, state.cards[e.iid]),
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
});

spell("Ondu Inversion // Ondu Skyruins", {
  targets: [],
  summary: "Détruis tous les permanents non-terrain.",
  resolve: ({ db, state }) => {
    for (const iid of [...state.battlefield]) if (!isLand(cardData(db, state.cards[iid]))) destroy(state, db, iid);
  },
});

// ───────────────────────── Artefacts et enchantements ─────────────────────────

defineCard("Conjurer's Mantle", {
  complete: true,
  statics: [{ label: "+1/+1 et la vigilance", appliesTo: onHost, power: 1, toughness: 1, keywords: ["Vigilance"] }],
  triggered: [
    {
      label: "La créature équipée attaque : regarder six cartes, prendre une qui partage un type",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ db, state, controller, event }) => {
        const host = state.cards[event.iid!];
        const top = state.players[controller].library.slice(0, 6);
        if (!top.length || !host) return;
        const match = top.filter((i) => isCreature(cardData(db, state.cards[i])) && creatureTypesShared(db, state, host, state.cards[i]));
        if (match.length) choose(state, controller, "Conjurer's Mantle : quelle carte révéler et prendre (ou aucune) ?", match, 0, 1, "giMantle", { top });
        else bottomRandom(state, controller, top);
      },
    },
  ],
  activated: [],
});
function creatureTypesShared(db: Parameters<typeof cardData>[0], state: GameState, a: CardInstance, b: CardInstance) {
  return subtypes(cardData(db, b)).some((t) => hasCreatureType(db, state, a, t)) || cardData(db, b).keywords.includes("Changeling");
}
function bottomRandom(state: GameState, player: number, ids: string[]) {
  const lib = state.players[player].library;
  const rest = ids.filter((i) => lib.includes(i));
  for (const i of rest) lib.splice(lib.indexOf(i), 1);
  shuffle(state, rest);
  lib.push(...rest);
}
defineChoice("giMantle", (_db, state, player, answer, data) => {
  const picked = answer.iids?.[0];
  if (picked) {
    moveCard(state, picked, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[picked].name} et la prend en main.`);
  }
  bottomRandom(state, player, (data.top as string[]).filter((i) => i !== picked));
});

defineCard("Archaeomancer's Map", {
  complete: true,
  triggered: [
    etbSelf("Arrive : chercher jusqu'à deux Plaines de base", ({ db, state, controller }) =>
      searchLibrary(db, state, controller, (c) => c.typeLine.includes("Basic") && c.typeLine.includes("Plains"), { to: "hand", reveal: true, max: 2, prompt: "Archaeomancer's Map : jusqu'à deux Plaines de base" })),
    {
      label: "Un adversaire a un terrain de plus que toi : tu peux poser un terrain de ta main",
      event: "landfall",
      condition: (db, state, me, e) => e.player !== undefined && e.player !== me.controller && !sameTeam(state, e.player, me.controller) && landCount(db, state, e.player) > landCount(db, state, me.controller),
      resolve: ({ db, state, controller, event }) => {
        if (landCount(db, state, event.player!) <= landCount(db, state, controller)) return;
        const lands = state.players[controller].hand.filter((i) => isLand(cardData(db, state.cards[i])));
        choose(state, controller, "Archaeomancer's Map : poser quel terrain (ou aucun) ?", lands, 0, 1, "giMapLand");
      },
    },
  ],
});
defineChoice("giMapLand", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].controller = player;
  state.cards[iid].sick = false;
  applyEtbRules(db, state, iid, 0);
});

defineCard("Folk Hero", {
  complete: true,
  statics: [
    {
      label: "Tes commandants : lancer un sort qui partage leur type fait piocher",
      appliesTo: (db, _s, me, o) => o.isCommander && o.owner === me.owner && isCreature(cardData(db, o)),
      triggered: [
        {
          label: "Folk Hero : piocher (une fois par tour)",
          event: "cast",
          condition: (db, state, me, e) => {
            const spellCard = e.iid ? state.cards[e.iid] : undefined;
            if (e.player !== me.controller || !spellCard || me.activations.folk || !isCreature(cardData(db, spellCard)) || !creatureTypesShared(db, state, me, spellCard)) return false;
            me.activations.folk = 1;
            return true;
          },
          resolve: ({ state, controller }) => drawCards(state, controller, 1),
        },
      ],
    },
  ],
});

spell("Heliod's Intervention", modalSpell({
  cost: "{X}{W}{W}",
  instant: true,
  pick: 1,
  summary: "Détruis X artefacts et/ou enchantements ; ou un joueur gagne deux fois X PV.",
  modes: [
    {
      name: "Détruire X artefacts et/ou enchantements",
      targets: [],
      run: ({ db, state, controller, x }) => {
        const opts = state.battlefield.filter((i) => isArtifact(cardData(db, state.cards[i])) || isEnchantment(cardData(db, state.cards[i])));
        opts.sort((a, b) => Number(state.cards[a].controller === controller) - Number(state.cards[b].controller === controller));
        const n = Math.min(x, opts.length);
        if (n > 0) choose(state, controller, `Heliod's Intervention : détruire ${n} artefacts et/ou enchantements.`, opts, n, n, "giDestroy");
      },
    },
    {
      name: "Un joueur gagne deux fois X PV",
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      run: ({ state, x }, t) => {
        if (t[0]?.kind === "player") gainLife(state, t[0].player, 2 * x);
      },
    },
  ],
}));
defineChoice("giDestroy", (db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) destroy(state, db, iid);
});

spell("Defy Death", {
  targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
  summary: "Renvoie une créature de ton cimetière ; si c'est un Ange, deux marqueurs +1/+1.",
  resolve: ({ db, state, controller, targets }) => {
    const inst = reanimate(db, state, targetCard(targets[0]), controller);
    if (inst && angel(db, state, inst)) addCounters(state, inst.iid, "+1/+1", 2);
  },
});

defineCard("Together Forever", {
  complete: true,
  triggered: [
    etbSelf("Arrive : soutien 2", ({ db, state, controller }) => {
      const all = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
      all.sort((a, b) => Number(state.cards[b].controller === controller) - Number(state.cards[a].controller === controller));
      choose(state, controller, "Soutien 2 : un marqueur +1/+1 sur jusqu'à deux créatures.", all, 0, 2, "giCounter");
    }),
  ],
  activated: [
    {
      label: "{1} : une créature avec un marqueur reviendra en main si elle meurt ce tour",
      cost: { mana: "{1}" },
      targets: [{ kind: "creature", label: "Cible : une créature avec un marqueur", where: (state, _db, iid) => Object.values(state.cards[iid].counters).some((n) => n > 0) }],
      resolve: ({ state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) c.deathReturn = { turn: state.turn, to: "hand", controller };
      },
    },
  ],
});
defineKeywordAbility("deathReturn", {
  label: "La créature morte revient",
  event: "dies",
  condition: () => false,
  resolve: ({ db, state, event }) => {
    const d = event.snapshot?.deathReturn;
    const inst = event.iid ? state.cards[event.iid] : undefined;
    if (!d || inst?.zone !== "graveyard") return;
    if (d.to === "hand") {
      moveCard(state, inst.iid, "hand");
      log(state, `${inst.name} retourne dans la main de ${playerName(state, inst.owner)}.`);
    } else reanimate(db, state, inst.iid, d.controller);
  },
});

// ───────────────────────── Les Anges ─────────────────────────

defineCard("Giada, Font of Hope", { complete: true }); // marqueurs et mana : game/lands.ts
defineCard("Akroma, Angel of Wrath", { complete: true }); // vol, initiative, protections : lus sur la carte
defineCard("Herald of Eternal Dawn", { complete: true }); // ops.ts (cantLose)
defineCard("Linvala, Keeper of Silence", { complete: true }); // game/lands.ts (linvalaLocked)

defineCard("Adarkar Valkyrie", {
  complete: true,
  activated: [
    {
      label: "{T} : si une autre créature ciblée meurt ce tour, elle revient sous ton contrôle",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) c.deathReturn = { turn: state.turn, to: "battlefield", controller };
      },
    },
  ],
});

defineCard("Angel of Destiny", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur : vous gagnez chacun autant de PV",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller, event }) => {
        gainLife(state, controller, event.amount ?? 0);
        gainLife(state, event.player!, event.amount ?? 0);
      },
    },
    {
      label: "Étape de fin : avec 15 PV de plus qu'au départ, les joueurs attaqués perdent",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].life >= startingLife(state) + 15,
      resolve: ({ state, controller, source }) => {
        if (!source || state.players[controller].life < startingLife(state) + 15) return;
        for (const p of state.players) if (!p.lost && source.activations[`attacked${p.id}`]) p.lostReason = `Angel of Destiny (${playerName(state, controller)})`;
      },
    },
  ],
});

defineCard("Angel of Indemnity", {
  complete: true,
  triggered: [
    etbSelf("Arrive : renvoyer une carte de permanent (valeur de mana 4 ou moins)", ({ db, state, controller }) => {
      const opts = myGraveyard(state, controller).filter((i) => isPermanentCard(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= 4);
      choose(state, controller, "Angel of Indemnity : renvoyer quelle carte sur le champ de bataille ?", opts, 1, 1, "giRevive");
    }),
  ],
  activated: [
    {
      label: "Rappel {6}{W}{W} (encore)",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{6}{W}{W}", exileSelf: true },
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        for (const p of state.players) {
          if (p.lost || p.id === controller || sameTeam(state, p.id, controller)) continue;
          for (const iid of copyTokens(db, state, controller, source, 1)) {
            const t = state.cards[iid];
            t.grants.push("Haste");
            t.mustAttack = p.id;
            t.sacrificeAtEnd = true;
          }
        }
      },
    },
  ],
});

defineCard("Angel of the Dire Hour", {
  complete: true,
  triggered: [
    {
      label: "Lancé depuis la main : exiler toutes les créatures attaquantes",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.wasCast === true && me.castFrom === "hand",
      resolve: ({ state }) => {
        for (const iid of (state.combat?.attacks ?? []).map((a) => a.attacker)) if (alive(state, iid)) moveCard(state, iid, "exile");
      },
    },
  ],
});

defineCard("Angel of the Ruins", {
  complete: true,
  triggered: [
    etbSelf("Arrive : exiler jusqu'à deux artefacts et/ou enchantements", ({ db, state, controller }) => {
      const opts = state.battlefield.filter((i) => isArtifact(cardData(db, state.cards[i])) || isEnchantment(cardData(db, state.cards[i])));
      opts.sort((a, b) => Number(state.cards[a].controller === controller) - Number(state.cards[b].controller === controller));
      choose(state, controller, "Angel of the Ruins : exiler jusqu'à deux artefacts et/ou enchantements.", opts, 0, 2, "giExile");
    }),
  ],
  activated: [
    {
      label: "Cyclage de Plaine {2}",
      zone: "hand",
      cost: { mana: "{2}", discardSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Plains"), { to: "hand", reveal: true, prompt: "Cyclage de Plaine : une carte de Plaine" }),
    },
  ],
});
defineChoice("giExile", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) moveCard(state, iid, "exile");
});

const MERCENARY = tokenDef("Mercenary", "Token Creature — Mercenary", 1, 1, ["R"], [], "{T}: Target creature you control gets +1/+0 until end of turn. Activate only as a sorcery.");
defineCard("Mercenary", {
  ...{ replaceActivated: true },
  complete: true,
  activated: [
    {
      label: "{T} : +1/+0 jusqu'à la fin du tour à une créature que tu contrôles",
      cost: { tap: true },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) c.boost = [c.boost[0] + 1, c.boost[1]];
      },
    },
  ],
});

defineCard("Angelic Sell-Sword", {
  complete: true,
  triggered: [
    {
      label: "Lui ou une autre créature non-jeton arrive : un Mercenaire",
      event: "etb",
      condition: (db, state, me, e) => e.iid === me.iid || (!!e.iid && state.cards[e.iid]?.controller === me.controller && !state.cards[e.iid].isToken && isCreature(cardData(db, state.cards[e.iid]))),
      resolve: ({ state, controller }) => void make(state, controller, MERCENARY),
    },
    {
      label: "Attaque avec une force de 6 ou plus : piocher",
      event: "attacks",
      condition: (db, state, me, e) => e.iid === me.iid && power(db, state, me) >= 6,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Archangel of Thune", {
  complete: true,
  triggered: [
    {
      label: "Tu gagnes des PV : un marqueur +1/+1 sur chacune de tes créatures",
      event: "lifeGained",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

const colorNames = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const colorLetters = ["W", "U", "B", "R", "G"];
function askColor(state: GameState, player: number, data: Record<string, unknown>) {
  ask(state, { kind: "chooseMode", player, prompt: "Avacyn : quelle couleur de sources ?", modes: colorNames, key: "giColor", data });
}
defineChoice("giColor", (_db, state, _p, answer, data) => {
  const color = colorLetters[answer.mode ?? 0];
  const c = alive(state, data.iid as string | undefined);
  if (c) grantUntilEndOfTurn(state, c.iid, `PreventColor:${color}`);
  else if (data.player !== undefined) {
    const p = state.players[data.player as number];
    p.preventColors = { turn: state.turn, colors: [...(p.preventColors?.turn === state.turn ? p.preventColors.colors : []), color] };
  }
});
defineCard("Avacyn, Guardian Angel", {
  complete: true,
  activated: [
    {
      label: "{1}{W} : protéger une autre créature des sources d'une couleur",
      cost: { mana: "{1}{W}" },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (alive(state, iid)) askColor(state, controller, { iid });
      },
    },
    {
      label: "{5}{W}{W} : protéger un joueur ou un planeswalker des sources d'une couleur",
      cost: { mana: "{5}{W}{W}" },
      targets: [{ kind: "playerOrPlaneswalker", label: "Cible : un joueur ou un planeswalker" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") askColor(state, controller, { player: t.player });
        else if (t?.kind === "card" && alive(state, t.iid)) askColor(state, controller, { iid: t.iid });
      },
    },
  ],
});

defineCard("Breathkeeper Seraph", {
  complete: true,
  triggered: [
    {
      label: "Appariement",
      event: "etb",
      condition: (db, state, me, e) => !partnerOf(state, me) && !!e.iid && (e.iid === me.iid || (state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])) && !partnerOf(state, state.cards[e.iid]))),
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me || partnerOf(state, me)) return;
        const opts = event.iid === me.iid ? battlefieldOf(state, controller).filter((c) => c.iid !== me.iid && isCreature(cardData(db, c)) && !partnerOf(state, c)).map((c) => c.iid) : alive(state, event.iid) ? [event.iid!] : [];
        choose(state, controller, "Appariement : apparier Breathkeeper Seraph avec quelle créature ?", opts, 0, 1, "giPair", { iid: me.iid });
      },
    },
  ],
});
function partnerOf(state: GameState, me: CardInstance) {
  const p = alive(state, me.pairedWith);
  return p && p.pairedWith === me.iid && p.controller === me.controller ? p : null;
}
defineChoice("giPair", (_db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  const other = alive(state, answer.iids?.[0]);
  if (!me || !other) return;
  me.pairedWith = other.iid;
  other.pairedWith = me.iid;
  log(state, `${me.name} est apparié avec ${other.name}.`);
});
defineKeywordAbility("seraphReturn", {
  label: "Revenir au prochain entretien",
  event: "dies",
  condition: () => false,
  resolve: ({ state, controller, event }) => {
    if (event.iid && state.cards[event.iid]?.zone === "graveyard") askYesNo(state, controller, `${state.cards[event.iid].name} : la renvoyer au début de ton prochain entretien ?`, "giSeraph", { iid: event.iid });
  },
});
defineChoice("giSeraph", (_db, state, player, answer, data) => {
  if (answer.yes) (state.upkeepDelayed ??= []).push({ key: "giSeraphBack", controller: player, data });
});
defineChoice("giSeraphBack", (db, state, player, _a, data) => {
  if (!isActive(state, player)) {
    (state.upkeepDelayed ??= []).push({ key: "giSeraphBack", controller: player, data });
    return;
  }
  const inst = state.cards[data.iid as string];
  if (inst) reanimate(db, state, inst.iid, inst.owner);
});

defineCard(BRUNA, {
  complete: true,
  triggered: [
    {
      label: "Lancée : renvoyer un Ange ou un Humain de ton cimetière",
      event: "cast",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ db, state, controller }) => {
        const opts = myGraveyard(state, controller).filter((i) => isCreature(cardData(db, state.cards[i])) && (cardHasType(cardData(db, state.cards[i]), "Angel") || cardHasType(cardData(db, state.cards[i]), "Human")));
        choose(state, controller, "Bruna : renvoyer quelle créature (ou aucune) ?", opts, 0, 1, "giRevive");
      },
    },
  ],
});

const BRISELA: Card = {
  id: "brisela", name: "Brisela, Voice of Nightmares", manaCost: "", cmc: 11, typeLine: "Legendary Creature — Eldrazi Angel",
  oracleText: "Flying, first strike, vigilance, lifelink\nYour opponents can't cast spells with mana value 3 or less.",
  colors: ["W"], colorIdentity: ["W"], power: "9", toughness: "10", keywords: ["Flying", "First strike", "Vigilance", "Lifelink"],
  image: "https://cards.scryfall.io/normal/front/7/e/7e926e19-553c-470a-afde-358541af5caa.jpg?1783908189",
  imageSmall: "https://cards.scryfall.io/small/front/7/e/7e926e19-553c-470a-afde-358541af5caa.jpg?1783908189",
  layout: "meld", legal: { commander: true, duel: true },
};

defineCard(GISELA, {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : avec Bruna, fusionner en Brisela",
      event: "endStep",
      condition: (db, state, me, e) => e.player === me.controller && me.owner === me.controller && !!brunaFor(db, state, me.controller),
      resolve: ({ db, state, controller, source }) => {
        const gisela = alive(state, source?.iid);
        const bruna = brunaFor(db, state, controller);
        if (!gisela || !bruna || gisela.controller !== controller || gisela.owner !== controller) return;
        for (const c of [gisela, bruna]) c.flickering = true;
        moveCard(state, bruna.iid, "exile");
        moveCard(state, gisela.iid, "exile");
        moveCard(state, gisela.iid, "battlefield");
        const now = state.cards[gisela.iid];
        now.controller = controller;
        now.copied = structuredClone(BRISELA);
        now.mutatedUnder = [bruna.iid];
        now.sick = true;
        delete now.flickering;
        delete state.cards[bruna.iid].flickering;
        log(state, "Gisela et Bruna fusionnent : Brisela, Voice of Nightmares arrive.");
      },
    },
  ],
});
function brunaFor(db: Parameters<typeof cardData>[0], state: GameState, player: number) {
  return battlefieldOf(state, player).find((c) => !c.isToken && c.owner === player && cardData(db, c).name === BRUNA) ?? null;
}

defineCard("Emeria Shepherd", {
  complete: true,
  triggered: [
    {
      label: "Toucheterre : renvoyer une carte de permanent non-terrain de ton cimetière",
      event: "landfall",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, event }) => {
        const opts = myGraveyard(state, controller).filter((i) => isPermanentCard(cardData(db, state.cards[i])) && !isLand(cardData(db, state.cards[i])));
        const land = event.iid ? state.cards[event.iid] : undefined;
        const isPlains = !!land && subtypes(cardData(db, land)).includes("Plains");
        choose(state, controller, "Emeria Shepherd : renvoyer quelle carte (ou aucune) ?", opts, 0, 1, "giShepherd", { plains: isPlains });
      },
    },
  ],
});
defineChoice("giShepherd", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "graveyard") return;
  if (!data.plains) return void moveCard(state, iid, "hand");
  ask(state, { kind: "chooseMode", player, prompt: `${cardData(db, state.cards[iid]).name} : sur le champ de bataille ou en main ?`, modes: ["Sur le champ de bataille", "Dans ta main"], key: "giShepherdWhere", data: { iid } });
});
defineChoice("giShepherdWhere", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "graveyard") return;
  if ((answer.mode ?? 0) === 0) reanimate(db, state, iid, player);
  else moveCard(state, iid, "hand");
});

defineCard("Exemplar of Light", {
  complete: true,
  triggered: [
    {
      label: "Tu gagnes des PV : un marqueur +1/+1",
      event: "lifeGained",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
    {
      label: "Des marqueurs +1/+1 arrivent : piocher (une fois par tour)",
      event: "counters",
      condition: (_db, _s, me, e) => {
        if (e.iid !== me.iid || e.from !== "+1/+1" || me.activations.exemplar) return false;
        me.activations.exemplar = 1;
        return true;
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Firemane Commando", {
  complete: true,
  triggered: [
    {
      label: "Attaque avec deux créatures ou plus : pioche",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => (e.iids?.length ?? 0) >= 2 && (e.player === me.controller || !state.combat?.attacks.some((a) => a.defender === me.controller && !a.planeswalker)),
      resolve: ({ state, event }) => drawCards(state, event.player!, 1),
    },
  ],
});

defineCard("Herald of War", {
  complete: true,
  triggered: [
    {
      label: "Attaque : un marqueur +1/+1",
      event: "attacks",
      condition: self,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
  costReductions: [
    {
      label: "Anges et Humains coûtent {1} de moins par marqueur +1/+1",
      amount: (db, state, me, spellCard) => (spellCard.owner === me.controller && (hasCreatureType(db, state, spellCard, "Angel") || hasCreatureType(db, state, spellCard, "Human")) ? (me.counters["+1/+1"] ?? 0) : 0),
    },
  ],
});

defineCard("Inspiring Overseer", {
  complete: true,
  triggered: [
    etbSelf("Arrive : 1 PV et une carte", ({ state, controller }) => {
      gainLife(state, controller, 1);
      drawCards(state, controller, 1);
    }),
  ],
});

defineCard("Karmic Guide", {
  complete: true,
  triggered: [
    etbSelf("Arrive : renvoyer une créature de ton cimetière", ({ db, state, controller }) => {
      const opts = myGraveyard(state, controller).filter((i) => isCreature(cardData(db, state.cards[i])));
      choose(state, controller, "Karmic Guide : renvoyer quelle créature ?", opts, 1, 1, "giRevive");
    }),
    {
      label: "Écho {3}{W}{W} : payer ou sacrifier",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && me.echoPaid !== me.controller,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me || me.echoPaid === controller) return;
        me.echoPaid = controller;
        askYesNo(state, controller, "Karmic Guide : payer l'écho {3}{W}{W} ? (sinon sacrifice)", "giEcho", { iid: me.iid });
      },
    },
  ],
});
defineChoice("giEcho", (db, state, player, answer, data) => {
  const me = alive(state, data.iid as string);
  if (!me) return;
  if (answer.yes && autoPay(db, state, player, "{3}{W}{W}")) return;
  log(state, `${me.name} : écho non payé.`);
  sacrifice(state, me.iid);
});

defineCard("Lyra Dawnbringer", {
  complete: true,
  statics: [
    {
      label: "Les autres Anges que tu contrôles gagnent +1/+1 et le lien de vie",
      appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && angel(db, state, o),
      power: 1,
      toughness: 1,
      keywords: ["Lifelink"],
    },
  ],
});

defineCard("Righteous Valkyrie", {
  complete: true,
  triggered: [
    {
      label: "Un autre Ange ou Clerc arrive : PV égaux à son endurance",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && e.iid !== me.iid && state.cards[e.iid]?.controller === me.controller && (hasCreatureType(db, state, state.cards[e.iid], "Angel") || hasCreatureType(db, state, state.cards[e.iid], "Cleric")),
      resolve: ({ db, state, controller, event }) => {
        const c = state.cards[event.iid!];
        if (c) gainLife(state, controller, Math.max(0, toughness(db, state, c)));
      },
    },
  ],
  statics: [
    {
      label: "Avec 7 PV de plus qu'au départ, tes créatures gagnent +2/+2",
      appliesTo: (db, state, me, o) => o.controller === me.controller && isCreature(cardData(db, o)) && state.players[me.controller].life >= startingLife(state) + 7,
      power: 2,
      toughness: 2,
    },
  ],
});

const CITIZEN = tokenDef("Citizen", "Token Creature — Citizen", 1, 1, ["G", "W"]);
const wardenAsk: TriggeredAbility["resolve"] = ({ db, state, controller }) => {
  const opts = battlefieldOf(state, controller)
    .filter((c) => (isCreature(cardData(db, c)) || isPlaneswalker(cardData(db, c))) && Object.values(c.counters).some((n) => n > 0))
    .map((c) => c.iid);
  choose(state, controller, "Sanctuary Warden : retirer un marqueur de quel permanent (ou aucun) ?", opts, 0, 1, "giWarden");
};
defineCard("Sanctuary Warden", {
  complete: true,
  etb: { withCounters: { shield: 2 } },
  triggered: [etbSelf("Arrive : retirer un marqueur, piocher et un Citoyen", wardenAsk), { label: "Attaque : retirer un marqueur, piocher et un Citoyen", event: "attacks", condition: self, resolve: wardenAsk }],
});
defineChoice("giWarden", (_db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  const kinds = Object.entries(c.counters).filter(([, n]) => n > 0).map(([k]) => k);
  if (kinds.length === 1) return wardenPay(state, player, c.iid, kinds[0]);
  ask(state, { kind: "chooseMode", player, prompt: `${c.name} : retirer quel marqueur ?`, modes: kinds, key: "giWardenKind", data: { iid: c.iid, kinds } });
});
defineChoice("giWardenKind", (_db, state, player, answer, data) => wardenPay(state, player, data.iid as string, (data.kinds as string[])[answer.mode ?? 0]));
function wardenPay(state: GameState, player: number, iid: string, kind: string) {
  if (!alive(state, iid)) return;
  addCounters(state, iid, kind, -1, true);
  drawCards(state, player, 1);
  make(state, player, CITIZEN);
}

// « Avec le vol » : lu à travers les effets continus, sans boucler sur ce même effet.
let checkingFlight = false;
function flies(db: Parameters<typeof cardData>[0], state: GameState, o: CardInstance) {
  if (checkingFlight) return false;
  checkingFlight = true;
  try {
    return hasKeyword(db, state, o, "Flying");
  } finally {
    checkingFlight = false;
  }
}
defineCard("Sephara, Sky's Blade", {
  complete: true,
  statics: [
    {
      label: "Tes autres créatures volantes sont indestructibles",
      appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && flies(db, state, o),
      keywords: ["Indestructible"],
    },
  ],
  spell: {
    targets: [],
    summary: "Vol, lien de vie ; tes autres créatures volantes sont indestructibles.",
    alt: [
      {
        key: "sephara",
        label: "Payer {W} et engager quatre créatures volantes",
        cost: "{W}",
        targets: [],
        additional: { label: "quatre créatures volantes dégagées à engager", zone: "battlefield", tap: true, count: 4, filter: (db, state, inst) => !inst.tapped && isCreature(cardData(db, inst)) && hasKeyword(db, state, inst, "Flying") },
      },
    ],
    resolve: () => undefined,
  },
});

defineCard("Serra Paragon", { complete: true }); // game/costs.ts (paragonFor) et events.ts
defineKeywordAbility("paragonExile", {
  label: "Exilé par Serra Paragon : tu gagnes 2 PV",
  event: "leaves",
  condition: () => false,
  resolve: ({ state, controller, event }) => {
    if (event.iid && state.cards[event.iid]?.zone === "graveyard") moveCard(state, event.iid, "exile");
    gainLife(state, controller, 2);
  },
});

defineCard("Serra's Emissary", { complete: true, etb: { chooseCardType: true } });

defineCard("Sigarda's Vanguard", {
  complete: true,
  triggered: [
    etbSelf("Arrive : des créatures de forces différentes gagnent la double initiative", doubleStrikeAsk),
    { label: "Attaque : des créatures de forces différentes gagnent la double initiative", event: "attacks", condition: self, resolve: doubleStrikeAsk },
  ],
});
function doubleStrikeAsk({ db, state, controller }: Parameters<TriggeredAbility["resolve"]>[0]) {
  const mine = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).sort((a, b) => power(db, state, b) - power(db, state, a));
  const rest = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && state.cards[i].controller !== controller);
  choose(state, controller, "Sigarda's Vanguard : des créatures de forces différentes gagnent la double initiative.", [...mine.map((c) => c.iid), ...rest], 0, mine.length + rest.length, "giDouble");
}
defineChoice("giDouble", (db, state, _p, answer) => {
  const seen = new Set<number>();
  for (const iid of answer.iids ?? []) {
    const c = alive(state, iid);
    if (!c) continue;
    const p = power(db, state, c);
    if (seen.has(p)) continue; // « de forces différentes » : une seule par force
    seen.add(p);
    grantUntilEndOfTurn(state, iid, "Double strike");
  }
});

defineCard("Windshaper Planetar", {
  complete: true,
  triggered: [
    etbSelf("Arrive pendant la déclaration des attaquants : rediriger les attaques", ({ db, state, controller }) => {
      if (state.step !== "declareAttackers" || !state.combat) return;
      redirect(db, state, controller, state.combat.attacks.map((a) => a.attacker));
    }),
  ],
});
type Spot = { defender: number; planeswalker?: string };
function redirect(db: Parameters<typeof cardData>[0], state: GameState, player: number, todo: string[]) {
  const [iid, ...rest] = todo;
  const attack = state.combat?.attacks.find((a) => a.attacker === iid);
  if (!iid || !attack) return;
  const owner = state.cards[iid].controller;
  const spots: Spot[] = [];
  for (const p of state.players) {
    if (p.lost || p.id === owner || sameTeam(state, p.id, owner)) continue;
    spots.push({ defender: p.id });
    for (const c of battlefieldOf(state, p.id)) if (isPlaneswalker(cardData(db, c))) spots.push({ defender: p.id, planeswalker: c.iid });
  }
  const now = Math.max(0, spots.findIndex((s) => s.defender === attack.defender && s.planeswalker === attack.planeswalker));
  spots.unshift(...spots.splice(now, 1)); // ne rien changer en premier
  if (spots.length < 2) return redirect(db, state, player, rest);
  const modes = spots.map((s, i) => `${i ? "Attaquer" : "Garder"} ${s.planeswalker ? state.cards[s.planeswalker].name : playerName(state, s.defender)}`);
  ask(state, { kind: "chooseMode", player, prompt: `${state.cards[iid].name} : qui doit-elle attaquer ?`, modes, key: "giRedirect", data: { iid, spots, rest } });
}
defineChoice("giRedirect", (db, state, player, answer, data) => {
  const attack = state.combat?.attacks.find((a) => a.attacker === data.iid);
  const s = (data.spots as Spot[])[answer.mode ?? 0];
  if (attack && s) {
    attack.defender = s.defender;
    if (s.planeswalker) attack.planeswalker = s.planeswalker;
    else delete attack.planeswalker;
  }
  redirect(db, state, player, data.rest as string[]);
});
