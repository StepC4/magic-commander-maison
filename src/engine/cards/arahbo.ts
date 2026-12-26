// Cartes du deck arahbo (bracket 3, Archidekt) : Arahbo, Roar of the World, les Chats.
// Dans le moteur : éminence (events.ts), Mirri et Nacatl (game/combat.ts), Deafening Silence et second souffle
// (game/costs.ts, abilities.ts), protection contre les Chiens (characteristics.ts), Serpopard (actions.ts).
import type { CardDb, Card } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, hasLandType, isCreature, isPermanentCard, power, toughness } from "../characteristics.ts";
import { grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game/lands.ts";
import { autoPay } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, moveCard, tokenDef } from "../ops.ts";
import { possibleTargets, type TargetSpec } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { sendToAttack } from "./isshin.ts";
import { alive, choose, copyTokens, delay, filterMana, make, modalSpell, spell, targetCard } from "./lib/index.ts";

const CAT = tokenDef("Cat", "Token Creature — Cat", 1, 1, ["W"]);
const CAT_SOLDIER = tokenDef("Cat Soldier", "Token Creature — Cat Soldier", 1, 1, ["W"], ["Vigilance"]);
const CAT_LIFELINK = tokenDef("Cat", "Token Creature — Cat", 1, 1, ["W"], ["Lifelink"]);

const isCat = (db: CardDb, state: GameState, c: CardInstance) => isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Cat");
const myCats = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((c) => isCat(db, state, c));
const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const otherCats = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.iid !== me.iid && o.controller === me.controller && o.zone === "battlefield" && isCat(db, state, o);
const catLord = (p: number, t: number, keywords: string[] = []): StaticAbility => ({ label: `Les autres Chats ont +${p}/+${t}`, power: p, toughness: t, keywords, appliesTo: otherCats });
/** Cette créature (ou un autre permanent) entre sous le contrôle de la source. */
const entersMine = (db: CardDb, state: GameState, me: CardInstance, iid: string | undefined) => {
  const c = iid ? state.cards[iid] : undefined;
  return c && c.zone === "battlefield" && c.controller === me.controller ? c : null;
};
const boost = (state: GameState, iid: string | null | undefined, p: number, t: number) => {
  const c = alive(state, iid);
  if (c) {
    c.boost[0] += p;
    c.boost[1] += t;
  }
};
/** « Un ou plusieurs … infligent des blessures de combat à un joueur » : une fois par joueur et par étape. */
const oncePerHit = (state: GameState, me: CardInstance, player: number, step: string) => {
  const k = `hitOnce:${state.turn}:${step}:${player}`;
  if (me.activations[k]) return false;
  me.activations[k] = 1;
  return true;
};

const AE_SPEC: TargetSpec = { kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" };

/** « Tu peux détruire l'artefact ou l'enchantement ciblé. » */
function mayDestroy(label: string, condition: TriggeredAbility["condition"]): TriggeredAbility {
  return {
    label,
    event: "etb",
    condition,
    targets: [AE_SPEC],
    resolve: ({ state, controller, targets }) => {
      const iid = targetCard(targets[0]);
      if (iid && state.cards[iid]?.zone === "battlefield") askYesNo(state, controller, `${label.split(" : ")[0]} : détruire ${state.cards[iid].name} ?`, "arDestroy", { iid });
    },
  };
}
defineChoice("arDestroy", (db, state, _p, answer, data) => {
  if (answer.yes) destroy(state, db, data.iid as string);
});

// ───────────────────────── Commandant ─────────────────────────

const otherCatTarget: TargetSpec = {
  kind: "creatureYouControl",
  label: "Cible : un autre Chat que tu contrôles",
  where: (state, db, iid, sourceIid) => iid !== sourceIid && hasCreatureType(db, state, state.cards[iid], "Cat"),
};
const eminence: Pick<TriggeredAbility, "label" | "targets" | "resolve"> = {
  label: "Éminence : un autre Chat gagne +3/+3",
  targets: [otherCatTarget],
  resolve: ({ state, targets }) => boost(state, targetCard(targets[0]), 3, 3),
};
// Depuis la zone de commandement (events.ts).
defineKeywordAbility("arahboEminence", { ...eminence, event: "beginCombat", condition: () => false });

defineCard("Arahbo, Roar of the World", {
  complete: true,
  triggered: [
    { ...eminence, event: "beginCombat", condition: (_db, _s, me, e) => e.player === me.controller },
    {
      label: "Arahbo : un Chat attaque, payer {1}{G}{W} : piétinement et +X/+X",
      event: "attacks",
      condition: (db, state, me, e) => e.iid !== me.iid && e.player === me.controller && !!state.cards[e.iid!] && hasCreatureType(db, state, state.cards[e.iid!], "Cat"),
      resolve: ({ state, controller, event }) => {
        if (alive(state, event.iid)) askYesNo(state, controller, `Arahbo : payer {1}{G}{W} pour ${state.cards[event.iid!].name} ?`, "arRoar", { iid: event.iid });
      },
    },
  ],
});
defineChoice("arRoar", (db, state, player, answer, data) => {
  const c = alive(state, data.iid as string);
  if (!answer.yes || !c || !autoPay(db, state, player, "{1}{G}{W}")) return;
  const x = Math.max(0, power(db, state, c));
  grantUntilEndOfTurn(state, c.iid, "Trample");
  boost(state, c.iid, x, x);
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Adorned Pouncer", {
  complete: true, // double initiative : mot-clé
  activated: [
    {
      label: "Éternisation {3}{W}{W} : un jeton copie 4/4, Chat Zombie noir",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{3}{W}{W}", exileSelf: true },
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        const card = structuredClone(cardData(db, source));
        const def: Card = { ...card, typeLine: "Creature — Zombie Cat", power: "4", toughness: "4", colors: ["B"], manaCost: "", cmc: 0, layout: "copy" };
        for (const iid of createToken(state, controller, def, 1)) applyEtbRules(db, state, iid, 0);
      },
    },
  ],
});

defineCard("Arahbo, the First Fang", {
  complete: true,
  statics: [catLord(1, 1)],
  triggered: [
    {
      label: "Arahbo ou un autre Chat non-jeton arrive : un jeton Chat 1/1",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = entersMine(db, state, me, e.iid);
        return !!c && (c.iid === me.iid || (!c.isToken && isCat(db, state, c)));
      },
      resolve: ({ state, controller }) => void make(state, controller, CAT),
    },
  ],
});

defineCard("Aura Shards", {
  complete: true,
  triggered: [mayDestroy("Aura Shards : une créature arrive, détruire un artefact ou un enchantement", (db, state, me, e) => {
    const c = entersMine(db, state, me, e.iid);
    return !!c && isCreature(cardData(db, c));
  })],
});

defineCard("Qasali Slingers", {
  complete: true,
  triggered: [mayDestroy("Qasali Slingers : un Chat arrive, détruire un artefact ou un enchantement", (db, state, me, e) => {
    const c = entersMine(db, state, me, e.iid);
    return !!c && (c.iid === me.iid || isCat(db, state, c));
  })],
});

defineCard("Brimaz, King of Oreskos", {
  complete: true,
  triggered: [
    {
      label: "Brimaz attaque : un Chat Soldat 1/1 attaquant",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const ids = make(state, controller, CAT_SOLDIER);
        sendToAttack(db, state, controller, ids);
        // Le jeton est attaquant mais n'est pas engagé (vigilance).
        for (const i of ids) if (state.cards[i]) state.cards[i].tapped = false;
      },
    },
    {
      label: "Brimaz bloque : un Chat Soldat 1/1 qui bloque la même créature",
      event: "blocks",
      condition: self,
      resolve: ({ state, controller, event }) => {
        const ids = make(state, controller, CAT_SOLDIER);
        const attacker = event.target;
        if (!attacker || !state.combat?.attacks.some((a) => a.attacker === attacker) || state.cards[attacker]?.zone !== "battlefield") return;
        for (const i of ids) state.combat.blocks.push({ blocker: i, attacker });
      },
    },
  ],
});

const lionGrant = (label: string, mana: string, resolve: ActivatedAbility["resolve"]): ActivatedAbility => ({ label, cost: { mana }, resolve });
defineCard("Bronzehide Lion", {
  complete: true,
  activated: [lionGrant("{G}{W} : indestructible jusqu'à la fin du tour", "{G}{W}", ({ state, source }) => grantUntilEndOfTurn(state, source!.iid, "Indestructible"))],
  triggered: [
    {
      label: "Mort : revient comme aura sur une créature que tu contrôles",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "graveyard" || source.isToken) return;
        const hosts = battlefieldOf(state, source.owner).filter((c) => isCreature(cardData(db, c))).sort((a, b) => power(db, state, b) - power(db, state, a)).map((c) => c.iid);
        if (hosts.length) choose(state, source.owner, "Bronzehide Lion : enchanter quelle créature ?", hosts, 1, 1, "arLion", { iid: source.iid });
      },
    },
  ],
});
defineChoice("arLion", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  const host = alive(state, answer.iids?.[0]);
  if (!host || state.cards[iid]?.zone !== "graveyard") return;
  const printed = cardData(db, state.cards[iid]);
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (inst.zone !== "battlefield") return;
  inst.controller = player;
  inst.copied = { ...printed, name: "Bronzehide Lion (aura)", typeLine: "Enchantment — Aura", oracleText: "Enchant creature you control", power: undefined, toughness: undefined, keywords: [], layout: "normal" };
  inst.attachedTo = host.iid;
  log(state, `${inst.name} revient comme aura sur ${host.name}.`);
});
defineCard("Bronzehide Lion (aura)", {
  complete: true,
  activated: [lionGrant("{G}{W} : la créature enchantée devient indestructible", "{G}{W}", ({ state, source }) => source?.attachedTo && grantUntilEndOfTurn(state, source.attachedTo, "Indestructible"))],
});

defineCard("Feline Sovereign", {
  complete: true, // protection contre les Chiens : characteristics.ts (protectedFromSource)
  statics: [catLord(1, 1)],
  triggered: [
    {
      label: "Des Chats blessent un joueur : détruire jusqu'à un artefact ou enchantement de ce joueur",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = state.cards[e.iid!];
        return !!c && c.controller === me.controller && hasCreatureType(db, state, c, "Cat") && oncePerHit(state, me, e.player!, state.step);
      },
      resolve: ({ db, state, controller, source, event }) => {
        const spec: TargetSpec = { ...AE_SPEC, where: (s, _d, iid) => s.cards[iid].controller === event.player };
        const opts = possibleTargets(state, db, spec, controller, source?.iid).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
        if (opts.length) choose(state, controller, "Feline Sovereign : détruire quel artefact ou enchantement (ou aucun) ?", opts, 0, 1, "arFeline");
      },
    },
  ],
});
defineChoice("arFeline", (db, state, _p, answer) => {
  if (answer.iids?.[0]) destroy(state, db, answer.iids[0]);
});

defineCard("Fleecemane Lion", {
  complete: true,
  activated: [
    {
      label: "Monstruosité 1 {3}{G}{W}",
      cost: { mana: "{3}{G}{W}" },
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield" || source.monstrous) return;
        addCounters(state, source.iid, "+1/+1", 1);
        source.monstrous = true;
        log(state, `${source.name} devient monstrueux.`);
      },
    },
  ],
  statics: [{ label: "Monstrueux : défense talismanique et indestructible", appliesTo: (_db, _s, me, o) => o.iid === me.iid && !!me.monstrous, keywords: ["Hexproof", "Indestructible"] }],
});

defineCard("Jazal Goldmane", {
  complete: true, // initiative : mot-clé
  activated: [
    {
      label: "{3}{W}{W} : les créatures attaquantes gagnent +X/+X",
      cost: { mana: "{3}{W}{W}" },
      resolve: ({ state, controller }) => {
        const attackers = (state.combat?.attacks ?? []).map((a) => state.cards[a.attacker]).filter((c) => c?.zone === "battlefield" && c.controller === controller);
        for (const c of attackers) boost(state, c.iid, attackers.length, attackers.length);
      },
    },
  ],
});

defineCard("Keeper of Fables", {
  complete: true,
  triggered: [
    {
      label: "Des créatures non-Humaines blessent un joueur : pioche une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = state.cards[e.iid!];
        return !!c && c.controller === me.controller && !hasCreatureType(db, state, c, "Human") && oncePerHit(state, me, e.player!, state.step);
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("King of the Pride", { complete: true, statics: [catLord(2, 1)] });

defineCard("Lion Sash", {
  complete: true, // reconfiguration : attachée, ce n'est plus une créature (characteristics.ts)
  activated: [
    {
      label: "{W} : exiler une carte ciblée d'un cimetière (marqueur si permanente)",
      cost: { mana: "{W}" },
      targets: [{ kind: "graveyardCard", label: "Cible : une carte dans un cimetière" }],
      resolve: ({ db, state, source, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        const permanent = isPermanentCard(cardData(db, state.cards[iid]));
        moveCard(state, iid, "exile");
        if (permanent && source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
    {
      label: "Équiper (reconfiguration) {2}",
      cost: { mana: "{2}" },
      sorcery: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _d, iid, sourceIid) => iid !== sourceIid }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (source?.zone !== "battlefield" || !t || t.iid === source.iid) return;
        source.attachedTo = t.iid;
        log(state, `${source.name} est attaché à ${t.name}.`);
      },
    },
    {
      label: "Détacher (reconfiguration) {2}",
      cost: { mana: "{2}" },
      sorcery: true,
      restriction: (_db, _s, inst) => (inst.attachedTo ? null : "Lion Sash n'est pas attaché."),
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield" || !source.attachedTo) return;
        delete source.attachedTo;
        log(state, `${source.name} redevient une créature.`);
      },
    },
  ],
  statics: [
    {
      label: "La créature équipée a +1/+1 par marqueur +1/+1 sur Lion Sash",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      power: (_db, _s, me) => me.counters["+1/+1"] ?? 0,
      toughness: (_db, _s, me) => me.counters["+1/+1"] ?? 0,
    },
  ],
});

defineCard("Loam Lion", {
  complete: true,
  statics: [{ label: "+1/+2 tant que tu contrôles une Forêt", power: 1, toughness: 2, appliesTo: (db, state, me, o) => o.iid === me.iid && battlefieldOf(state, me.controller).some((l) => hasLandType(db, state, l, "Forest")) }],
});

defineCard("Mirri, Weatherlight Duelist", {
  complete: true, // « engagée : une seule créature peut vous attaquer » : game/combat.ts
  triggered: [
    {
      label: "Mirri attaque : chaque adversaire ne peut bloquer qu'avec une créature ce combat",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => {
        if (!state.combat) return;
        state.combat.oneBlocker = state.players.filter((q) => q.id !== controller && !q.lost && !(state.teams && state.teams[q.id] === state.teams[controller])).map((q) => q.id);
      },
    },
  ],
});

defineCard("Nacatl War-Pride", {
  complete: true, // doit être bloquée par exactement une créature : game/combat.ts
  statics: [{ label: "Ne peut pas être bloquée par plus d'une créature", appliesTo: (_db, _s, me, o) => o.iid === me.iid, keywords: ["CantBeDoubleBlocked"] }],
  triggered: [
    {
      label: "Attaque : des jetons copies engagés et attaquants",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source, event }) => {
        const defender = event.defender;
        if (!source || defender === undefined) return;
        const x = battlefieldOf(state, defender).filter((c) => isCreature(cardData(db, c))).length;
        if (!x) return;
        const ids = copyTokens(db, state, controller, source, x);
        sendToAttack(db, state, controller, ids);
        delay(state, "arExile", controller, { ids });
      },
    },
  ],
});
defineChoice("arExile", (_db, state, _p, _a, data) => {
  for (const i of data.ids as string[]) if (state.cards[i]?.zone === "battlefield") moveCard(state, i, "exile");
});

defineCard("Pride Sovereign", {
  complete: true,
  statics: [
    {
      label: "+1/+1 pour chaque autre Chat que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => myCats(db, state, me.controller).filter((c) => c.iid !== me.iid).length,
      toughness: (db, state, me) => myCats(db, state, me.controller).filter((c) => c.iid !== me.iid).length,
    },
  ],
  activated: [
    {
      label: "{W}, {T}, s'épuiser : deux jetons Chat 1/1 lien de vie",
      cost: { mana: "{W}", tap: true },
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") source.exerted = true;
        make(state, controller, CAT_LIFELINK, 2);
      },
    },
  ],
});

defineCard("Prowling Serpopard", { complete: true }); // « ne peut pas être contrecarré » : game/actions.ts

defineCard("Qasali Pridemage", {
  complete: true,
  triggered: [
    {
      label: "Exaltation : la créature qui attaque seule gagne +1/+1",
      event: "attacks",
      condition: (_db, state, me, e) => e.player === me.controller && state.combat?.attacks.length === 1,
      resolve: ({ state, event }) => boost(state, event.iid, 1, 1),
    },
  ],
  activated: [
    {
      label: "{1}, sacrifier : détruire un artefact ou un enchantement",
      cost: { mana: "{1}", sacrificeSelf: true },
      targets: [AE_SPEC],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid) destroy(state, db, iid);
      },
    },
  ],
});

defineCard("Regal Caracal", {
  complete: true,
  statics: [catLord(1, 1, ["Lifelink"])],
  triggered: [{ label: "Arrive : deux jetons Chat 1/1 lien de vie", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, CAT_LIFELINK, 2) }],
});

const basePower = (db: CardDb, c: CardInstance) => c.basePT?.[0] ?? c.baseXY ?? (parseInt(cardData(db, c).power ?? "0", 10) || 0);
defineCard("Sovereign Okinec Ahau", {
  complete: true, // parade {2} : lue dans le texte
  triggered: [
    {
      label: "Attaque : des marqueurs sur les créatures plus fortes que leur force de base",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const todo = battlefieldOf(state, controller)
          .filter((c) => isCreature(cardData(db, c)))
          .map((c) => [c.iid, power(db, state, c) - basePower(db, c)] as const)
          .filter(([, n]) => n > 0);
        for (const [iid, n] of todo) addCounters(state, iid, "+1/+1", n);
      },
    },
  ],
});

// ───────────────────────── Enchantements et terrains ─────────────────────────

defineCard("Deafening Silence", { complete: true }); // un seul sort non-créature par tour : game/costs.ts

defineCard("Lignify", {
  complete: true,
  hostEffect: { loseAbilities: true, animated: { power: 0, toughness: 4, type: "Treefolk", keywords: [], lasting: true } },
});

defineCard("Rancor", {
  complete: true, // bonus d'aura : lu par le compilateur
  triggered: [
    {
      label: "Rancor : revient en main",
      event: "toGraveyard",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && e.from === "battlefield",
      resolve: ({ state, source }) => {
        if (source?.zone === "graveyard") moveCard(state, source.iid, "hand");
      },
    },
  ],
});

defineCard("Unnatural Growth", {
  complete: true,
  triggered: [
    {
      label: "Chaque combat : la force et l'endurance de tes créatures sont doublées",
      event: "beginCombat",
      condition: (_db, state, _me, e) => e.player === state.activePlayer,
      resolve: ({ db, state, controller }) => {
        const todo = battlefieldOf(state, controller)
          .filter((c) => isCreature(cardData(db, c)))
          .map((c) => [c, power(db, state, c), toughness(db, state, c)] as const);
        for (const [c, p, t] of todo) {
          c.boost[0] += p;
          c.boost[1] += t;
        }
      },
    },
  ],
});

defineCard("Selesnya Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {G}{W}", "{1}", ["G", "W"])] });

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Choose Your Weapon", modalSpell({
  cost: "{2}{G}",
  pick: 1,
  instant: true,
  summary: "Doubler la force et l'endurance d'une créature, ou 5 blessures à une créature avec le vol.",
  modes: [
    {
      name: "Doubler la force et l'endurance",
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      run: ({ db, state }, t) => {
        const c = alive(state, targetCard(t[0]));
        if (c) boost(state, c.iid, power(db, state, c), toughness(db, state, c));
      },
    },
    {
      name: "5 blessures à une créature avec le vol",
      targets: [{ kind: "creature", label: "Cible : une créature avec le vol", where: (state, db, iid) => hasKeyword(db, state, state.cards[iid], "Flying") }],
      run: ({ db, state, source }, t) => {
        const iid = targetCard(t[0]);
        if (iid && state.cards[iid]?.zone === "battlefield") dealDamage(state, db, source ?? null, { kind: "card", iid }, 5);
      },
    },
  ],
}));

spell("Nature's Claim", {
  targets: [AE_SPEC],
  summary: "Détruire un artefact ou un enchantement ; son contrôleur gagne 4 PV.",
  resolve: ({ db, state, targets }) => {
    const c = alive(state, targetCard(targets[0]));
    if (!c) return;
    const owner = c.controller;
    destroy(state, db, c.iid);
    gainLife(state, owner, 4);
  },
});

spell("Primal Bellow", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "+1/+1 pour chaque Forêt que tu contrôles.",
  resolve: ({ db, state, controller, targets }) => {
    const n = battlefieldOf(state, controller).filter((c) => hasLandType(db, state, c, "Forest")).length;
    boost(state, targetCard(targets[0]), n, n);
  },
});

spell("Safewright Quest", {
  targets: [],
  summary: "Chercher une Forêt ou une Plaine.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /\b(Forest|Plains)\b/.test(c.typeLine), { to: "hand", reveal: true, prompt: "Safewright Quest : une Forêt ou une Plaine" }),
});

spell("Stonewood Invocation", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Fraction de seconde. +5/+5 et le linceul jusqu'à la fin du tour.",
  resolve: ({ state, targets }) => {
    const iid = targetCard(targets[0]);
    if (!iid) return;
    boost(state, iid, 5, 5);
    grantUntilEndOfTurn(state, iid, "Shroud");
  },
});

spell("Strength of Will", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  summary: "Indestructible ; chaque blessure qu'elle subit lui donne autant de marqueurs +1/+1.",
  resolve: ({ state, targets }) => {
    const iid = targetCard(targets[0]);
    if (iid) grantUntilEndOfTurn(state, iid, "Indestructible", "StrengthOfWill");
  },
});
defineKeywordAbility("strengthOfWill", {
  label: "Strength of Will : des marqueurs +1/+1",
  event: "damage",
  condition: () => false,
  resolve: ({ state, source, event }) => {
    if (source?.zone === "battlefield" && event.amount) addCounters(state, source.iid, "+1/+1", event.amount);
  },
});
