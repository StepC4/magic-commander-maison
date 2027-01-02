// Cartes du deck « Lathril, Blade of the Elves » (bracket 3, Archidekt).
// Règles ajoutées au moteur pour ces cartes :
// - lands.ts : Wirewood Channeler (X manas), Elvish Guidance, Joraga Treespeaker (niveaux) ;
// - ops.ts : Parallel Lives et Primal Vigor (jetons), Primal Vigor (marqueurs +1/+1) ;
// - turns.ts : Quest for Renewal (dégagement pendant l'étape de dégagement des autres) ;
// - CardInstance.tyvarHaste (emblème de Tyvar).
import { modeVia } from "./lib/base.ts";
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemStatic, defineEmblemTrigger, type ActivatedAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isLand, isLegendary, isPlaneswalker, power, subtypes, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { askYesNo } from "../game/lands.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, livingPlayers, log, loseLife, mill, moveCard, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, delay, make, modalSpell, self, spell, targetCard } from "./lib/index.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const ELF_WARRIOR = tokenDef("Elf Warrior", "Token Creature — Elf Warrior", 1, 1, ["G"]);
const ELF_DRUID = tokenDef("Elf Druid", "Token Creature — Elf Druid", 1, 1, ["G"], [], "{T}: Add {G}.");

const isElf = (db: CardDb, state: GameState, i: CardInstance) => hasCreatureType(db, state, i, "Elf");
const isElfCard = (card: Card) => subtypes(card).includes("Elf") || card.keywords.includes("Changeling");
/** Elfes (permanents) que ce joueur contrôle. */
const myElves = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isElf(db, state, i));
const otherElf = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.iid !== me.iid && o.zone === "battlefield" && isCreature(cardData(db, o)) && isElf(db, state, o);
const myOtherElf = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.controller === me.controller && otherElf(db, state, me, o);

// ───────────────────────── Commandant ─────────────────────────

defineCard("Lathril, Blade of the Elves", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : autant de jetons Elfe Guerrier 1/1",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, event }) => void make(state, controller, ELF_WARRIOR, event.amount ?? 0),
    },
  ],
  activated: [
    {
      label: "{T}, engager dix Elfes : chaque adversaire perd 10 points de vie, tu en gagnes 10",
      cost: { tap: true, tapCreatures: { n: 10, label: "dix Elfes dégagés", filter: (db, state, i, src) => !i.tapped && i.iid !== src?.iid && isElf(db, state, i) } },
      resolve: ({ state, controller }) => {
        for (const p of livingPlayers(state)) if (isOpponent(state, controller, p.id)) loseLife(state, p.id, 10);
        gainLife(state, controller, 10);
      },
    },
  ],
});

// ───────────────────────── Seigneurs ─────────────────────────

defineCard("Canopy Tactician", {
  complete: true,
  statics: [{ label: "Les autres Elfes +1/+1", appliesTo: myOtherElf, power: 1, toughness: 1 }],
});

defineCard("Imperious Perfect", {
  complete: true,
  statics: [{ label: "Les autres Elfes +1/+1", appliesTo: myOtherElf, power: 1, toughness: 1 }],
  activated: [{ label: "{G}, {T} : un jeton Elfe Guerrier 1/1", cost: { mana: "{G}", tap: true }, resolve: ({ state, controller }) => void make(state, controller, ELF_WARRIOR) }],
});

defineCard("Eladamri, Lord of Leaves", {
  complete: true,
  statics: [
    { label: "Les autres créatures Elfes ont la traversée des forêts", appliesTo: (db, state, me, o) => otherElf(db, state, me, o), keywords: ["Forestwalk"] },
    { label: "Les autres Elfes ont le linceul", appliesTo: (db, state, me, o) => o.iid !== me.iid && o.zone === "battlefield" && isElf(db, state, o), keywords: ["Shroud"] },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Elvish Harbinger", {
  complete: true,
  triggered: [
    {
      label: "Arrivée : tu peux chercher une carte Elfe et la mettre sur le dessus de ta bibliothèque",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, isElfCard, { to: "library-top", reveal: true, prompt: "Elvish Harbinger : une carte Elfe à mettre sur le dessus (facultatif)." }),
    },
  ],
});

defineCard("Ezuri, Renegade Leader", {
  complete: true,
  activated: [
    {
      label: "{G} : régénérer un autre Elfe",
      cost: { mana: "{G}" },
      targets: [{ kind: "creature", label: "Cible : un autre Elfe", where: (state, db, iid, src) => iid !== src && isElf(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.regen = (t.regen ?? 0) + 1;
      },
    },
    {
      label: "{2}{G}{G}{G} : tes créatures Elfes +3/+3 et le piétinement jusqu'à la fin du tour",
      cost: { mana: "{2}{G}{G}{G}" },
      resolve: ({ db, state, controller }) => {
        for (const c of myElves(db, state, controller)) if (isCreature(cardData(db, c))) {
          pump(state, c.iid, 3, 3);
          grantUntilEndOfTurn(state, c.iid, "Trample");
        }
        log(state, "Les Elfes gagnent +3/+3 et le piétinement jusqu'à la fin du tour.");
      },
    },
  ],
});

defineCard("Heritage Druid", {
  complete: true,
  activated: [
    {
      label: "Engager trois Elfes : ajouter {G}{G}{G}",
      cost: { tapCreatures: { n: 3, label: "trois Elfes dégagés", filter: (db, state, i) => !i.tapped && isElf(db, state, i) } },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.G += 3;
      },
    },
  ],
});

defineCard("Immaculate Magistrate", {
  complete: true,
  activated: [
    {
      label: "{T} : un marqueur +1/+1 sur la créature ciblée par Elfe que tu contrôles",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", myElves(db, state, controller).length);
      },
    },
  ],
});

const elfCount = (db: CardDb, state: GameState, me: CardInstance) => myElves(db, state, me.controller).length;
defineCard("Jagged-Scar Archers", {
  complete: true,
  statics: [{ label: "Force et endurance = nombre d'Elfes que tu contrôles", appliesTo: (_db, _s, me, o) => o.iid === me.iid, power: elfCount, toughness: elfCount }],
  activated: [
    {
      label: "{T} : blessures égales à sa force à une créature volante",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature avec le vol", where: (state, db, iid) => hasKeyword(db, state, state.cards[iid], "Flying") }],
      resolve: ({ db, state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && source) dealDamage(state, db, source, { kind: "card", iid: t.iid }, power(db, state, source));
      },
    },
  ],
});

const treeLevel = (i: CardInstance) => i.counters.level ?? 0;
defineCard("Joraga Treespeaker", {
  complete: true, // le mana des niveaux est géré par le moteur (lands.ts)
  activated: [
    {
      label: "Monter de niveau {1}{G}",
      cost: { mana: "{1}{G}" },
      sorcery: true,
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "level", 1);
      },
    },
  ],
  statics: [
    {
      label: "Niveau 1-4 : 1/2 ; niveau 5+ : 1/4",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid && treeLevel(me) >= 1,
      toughness: (_db, _s, me) => (treeLevel(me) >= 5 ? 3 : 1),
    },
  ],
});

const warcallerKick = (n: number) => ({ key: `kick${n}`, label: `Multikicker ×${n}`, cost: `{${n}}${"{G}".repeat(n + 1)}`, targets: [] });
defineCard("Joraga Warcaller", {
  complete: true,
  spell: { targets: [], summary: "Multikicker {1}{G} : un marqueur +1/+1 par kick.", alt: [1, 2, 3, 4, 5, 6].map(warcallerKick), resolve: () => undefined },
  etb: { counters: (_db, _s, inst) => (inst.castMode?.startsWith("kick") ? parseInt(inst.castMode.slice(4), 10) : 0) },
  statics: [
    {
      label: "Les autres Elfes +1/+1 par marqueur +1/+1 sur Joraga Warcaller",
      appliesTo: myOtherElf,
      power: (_db, _s, me) => me.counters["+1/+1"] ?? 0,
      toughness: (_db, _s, me) => me.counters["+1/+1"] ?? 0,
    },
  ],
});

defineCard("Ruthless Winnower", {
  complete: true,
  triggered: [
    {
      label: "À chaque entretien, le joueur sacrifie une créature non-Elfe de son choix",
      event: "upkeep",
      condition: () => true,
      resolve: ({ db, state, event }) => {
        const p = event.player!;
        const options = battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i)) && !isElf(db, state, i)).map((i) => i.iid);
        choose(state, p, "Ruthless Winnower : sacrifie une créature non-Elfe.", options, 1, 1, "lathWinnow");
      },
    },
  ],
});
defineChoice("lathWinnow", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && alive(state, iid)) sacrifice(state, iid);
});

defineCard("Skemfar Avenger", {
  complete: true,
  triggered: [
    {
      label: "Un autre Elfe ou Berserker non-jeton meurt : tu pioches et perds 1 point de vie",
      event: "dies",
      condition: (db, state, me, e) => {
        const s = e.snapshot;
        return !!s && e.iid !== me.iid && !s.isToken && s.controller === me.controller && (isElf(db, state, s) || hasCreatureType(db, state, s, "Berserker"));
      },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});

/** Plus grand nombre de créatures contrôlées ayant un type de créature en commun. */
function sharedType(db: CardDb, state: GameState, player: number): number {
  const creatures = battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));
  const types = new Set<string>(["Elf"]);
  for (const c of creatures) subtypes(cardData(db, c)).forEach((t) => types.add(t));
  return Math.max(0, ...[...types].map((t) => creatures.filter((c) => hasCreatureType(db, state, c, t)).length));
}
defineCard("Skemfar Shadowsage", {
  complete: true,
  triggered: [
    {
      label: "Arrivée : drain ou gain de X (créatures partageant un type)",
      event: "etb",
      condition: self,
      modes: [{ name: "Chaque adversaire perd X points de vie" }, { name: "Tu gagnes X points de vie" }],
      resolve: modeVia("lathShadowsage"),
    },
  ],
});
defineChoice("lathShadowsage", (db, state, player, answer) => {
  const x = sharedType(db, state, player);
  if (answer.mode === 1) gainLife(state, player, x);
  else for (const p of livingPlayers(state)) if (isOpponent(state, player, p.id)) loseLife(state, p.id, x);
});

defineCard("Wirewood Channeler", { complete: true }); // X manas : géré par le moteur (lands.ts)

defineCard("Wolverine Riders", {
  complete: true,
  triggered: [
    { label: "À chaque entretien : un jeton Elfe Guerrier 1/1", event: "upkeep", condition: () => true, resolve: ({ state, controller }) => void make(state, controller, ELF_WARRIOR) },
    {
      label: "Un autre Elfe arrive : tu gagnes autant de points de vie que son endurance",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.iid !== me.iid && o.controller === me.controller && isElf(db, state, o);
      },
      resolve: ({ db, state, controller, event }) => {
        const o = state.cards[event.iid!];
        const t = o.zone === "battlefield" ? toughness(db, state, o) : Number(cardData(db, o).toughness ?? 0) || 0;
        gainLife(state, controller, Math.max(0, t));
      },
    },
  ],
});

defineCard("Yeva, Nature's Herald", {
  complete: true,
  statics: [
    {
      label: "Tes sorts de créature verte ont le flash",
      appliesTo: (db, _s, me, o) => o.owner === me.controller && o.zone !== "battlefield" && isCreature(cardData(db, o)) && cardData(db, o).colors.includes("G"),
      flash: true,
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Gilt-Leaf Palace", { complete: true, etb: { reveal: ["Elf"] } });
defineCard("Necroblossom Snarl", { complete: true, etb: { reveal: ["Swamp", "Forest"] } });

defineCard("Okina, Temple to the Grandfathers", {
  complete: true,
  activated: [
    {
      label: "{G}, {T} : une créature légendaire +1/+1 jusqu'à la fin du tour",
      cost: { mana: "{G}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature légendaire", where: (state, db, iid) => isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) pump(state, t.iid, 1, 1);
      },
    },
  ],
});

defineCard("Wirewood Lodge", {
  complete: true,
  activated: [
    {
      label: "{G}, {T} : dégager un Elfe",
      cost: { mana: "{G}", tap: true },
      targets: [{ kind: "permanent", label: "Cible : un Elfe", where: (state, db, iid) => isElf(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t?.tapped) {
          t.tapped = false;
          state.events.push({ kind: "untapped", iid: t.iid, player: t.controller });
        }
      },
    },
  ],
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

defineCard("Bow of Nylea", {
  complete: true,
  statics: [
    {
      label: "Tes créatures attaquantes ont le contact mortel",
      appliesTo: (_db, state, me, o) => o.controller === me.controller && !!state.combat?.attacks.some((a) => a.attacker === o.iid),
      keywords: ["Deathtouch"],
    },
  ],
  activated: [
    {
      label: "{1}{G}, {T} : un marqueur +1/+1 sur une créature",
      cost: { mana: "{1}{G}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
    {
      label: "{1}{G}, {T} : 2 blessures à une créature volante",
      cost: { mana: "{1}{G}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature avec le vol", where: (state, db, iid) => hasKeyword(db, state, state.cards[iid], "Flying") }],
      resolve: ({ db, state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && source) dealDamage(state, db, source, { kind: "card", iid: t.iid }, 2);
      },
    },
    { label: "{1}{G}, {T} : tu gagnes 3 points de vie", cost: { mana: "{1}{G}", tap: true }, resolve: ({ state, controller }) => gainLife(state, controller, 3) },
    {
      label: "{1}{G}, {T} : jusqu'à quatre cartes de ton cimetière sous ta bibliothèque",
      cost: { mana: "{1}{G}", tap: true },
      anyTargets: { spec: { kind: "yourGraveyardCard", label: "Cible : une carte de ton cimetière" }, prompt: "Bow of Nylea : jusqu'à quatre cartes à mettre au-dessous de ta bibliothèque (dans l'ordre choisi).", max: 4 },
      resolve: viaChoice("lathBowBottom"),
    },
  ],
});
defineChoice("lathBowBottom", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "library", "bottom");
});

defineCard("Elvish Guidance", {
  complete: true, // mana supplémentaire : géré par le moteur (tapForMana)
  spell: {
    targets: [{ kind: "land", label: "Cible : un terrain à enchanter" }],
    summary: "Aura (enchanter un terrain) : {G} de plus par Elfe quand il est engagé pour du mana.",
    resolve: ({ state, item, targets }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const t = alive(state, targetCard(targets[0]));
      if (aura?.zone === "battlefield" && t) aura.attachedTo = t.iid;
    },
  },
});

// Parallel Lives et Primal Vigor : doublement géré par le moteur (ops.ts).
defineCard("Parallel Lives", { complete: true });
defineCard("Primal Vigor", { complete: true });

defineCard("Quest for Renewal", {
  complete: true, // dégagement pendant l'étape de dégagement des autres : géré par le moteur (turns.ts)
  triggered: [
    {
      label: "Une de tes créatures est engagée : tu peux mettre un marqueur de quête",
      event: "tapped",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && isCreature(cardData(db, o));
      },
      resolve: ({ state, controller, source }) => {
        if (source?.zone !== "battlefield") return;
        // Au-delà de quatre marqueurs, la réponse ne change plus rien : pas de question.
        if ((source.counters.quest ?? 0) >= 4) addCounters(state, source.iid, "quest", 1);
        else askYesNo(state, controller, "Quest for Renewal : mettre un marqueur de quête ?", "lathQuest", { iid: source.iid });
      },
    },
  ],
});
defineChoice("lathQuest", (_db, state, _p, answer, data) => {
  if (answer.yes && alive(state, data.iid as string)) addCounters(state, data.iid as string, "quest", 1);
});

// ───────────────────────── Saga ─────────────────────────

const chapter = (n: number) => (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid && (me.counters.lore ?? 0) === n;
defineCard("Harald Unites the Elves", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "I — meule trois cartes, puis tu peux faire revenir un Elfe ou un Tyvar",
      event: "lore",
      condition: chapter(1),
      resolve: ({ db, state, controller }) => {
        mill(state, controller, 3);
        const options = state.players[controller].graveyard.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isElfCard(c) || subtypes(c).includes("Tyvar");
        });
        choose(state, controller, "Harald Unites the Elves : quelle carte Elfe ou Tyvar mettre sur le champ de bataille ? (facultatif)", options, 0, 1, "lathHarald");
      },
    },
    {
      label: "II — un marqueur +1/+1 sur chaque Elfe que tu contrôles",
      event: "lore",
      condition: chapter(2),
      resolve: ({ db, state, controller }) => {
        for (const c of myElves(db, state, controller)) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
    {
      label: "III — ce tour-ci, chaque Elfe qui attaque affaiblit une créature adverse de -1/-1",
      event: "lore",
      condition: chapter(3),
      resolve: ({ state, controller }) => {
        const emblems = (state.players[controller].emblems ??= []);
        if (!emblems.includes("lathHaraldIII")) emblems.push("lathHaraldIII");
        delay(state, "lathHaraldTurn", controller, {});
      },
    },
  ],
});
defineChoice("lathHarald", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].controller = player;
});
// L'effet retardé disparaît à l'étape de fin ; l'emblème interne ne fait rien sans lui.
defineChoice("lathHaraldTurn", () => undefined);
const haraldCount = (state: GameState, player: number) => (state.delayed ?? []).filter((d) => d.key === "lathHaraldTurn" && d.controller === player).length;
defineEmblemTrigger("lathHaraldIII", {
  label: "Harald Unites the Elves : un Elfe attaque, une créature adverse a -1/-1",
  event: "attacks",
  condition: (db, state, player, e) => {
    const o = e.iid ? state.cards[e.iid] : undefined;
    return !!o && o.controller === player && haraldCount(state, player) > 0 && isElf(db, state, o);
  },
  targets: [{ kind: "creatureOpponent", label: "Cible : une créature adverse (-1/-1)" }],
  resolve: ({ state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    const n = Math.max(1, haraldCount(state, controller));
    if (t) pump(state, t.iid, -n, -n);
  },
});

// ───────────────────────── Rituels et éphémères ─────────────────────────

const promenade = {
  targets: [],
  summary: "Un jeton Elfe Guerrier 1/1 par Elfe que tu contrôles.",
  resolve: ({ db, state, controller }: { db: CardDb; state: GameState; controller: number }) => void make(state, controller, ELF_WARRIOR, myElves(db, state, controller).length),
};
spell("Elven Ambush", promenade);
spell("Elvish Promenade", promenade);

spell("Bounty of Skemfar", {
  targets: [],
  summary: "Révèle six cartes : un terrain sur le champ de bataille (engagé) et un Elfe en main.",
  resolve: ({ db, state, controller }) => {
    const top = state.players[controller].library.slice(0, 6);
    if (!top.length) return;
    log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ")}.`);
    const lands = top.filter((i) => isLand(cardData(db, state.cards[i])));
    if (lands.length) choose(state, controller, "Bounty of Skemfar : un terrain à mettre sur le champ de bataille engagé (facultatif).", lands, 0, 1, "lathBountyLand", { top });
    else bountyElf(db, state, controller, top);
  },
});
function bountyRest(state: GameState, player: number, top: string[]) {
  const rest = top.filter((i) => state.cards[i]?.zone === "library");
  shuffle(state, rest);
  const lib = state.players[player].library;
  state.players[player].library = [...lib.filter((i) => !rest.includes(i)), ...rest];
}
function bountyElf(db: CardDb, state: GameState, player: number, top: string[]) {
  const elves = top.filter((i) => state.cards[i].zone === "library" && isElfCard(cardData(db, state.cards[i])));
  if (elves.length) choose(state, player, "Bounty of Skemfar : une carte Elfe à mettre en main (facultatif).", elves, 0, 1, "lathBountyElf", { top });
  else bountyRest(state, player, top);
}
defineChoice("lathBountyLand", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid) {
    moveCard(state, iid, "battlefield");
    state.cards[iid].tapped = true;
  }
  bountyElf(db, state, player, data.top as string[]);
});
defineChoice("lathBountyElf", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid) moveCard(state, iid, "hand");
  bountyRest(state, player, data.top as string[]);
});

const destroyMode = (name: string, kind: "artifact" | "creature" | "enchantment" | "land" | "permanent", where?: (state: GameState, db: CardDb, iid: string) => boolean) => ({
  name,
  targets: [{ kind, label: `Cible : ${name.toLowerCase()}`, ...(where ? { where } : {}) }],
  run: ({ db, state }: { db: CardDb; state: GameState }, t: import("../types.ts").Target[]) => {
    const inst = alive(state, targetCard(t[0]));
    if (inst) destroy(state, db, inst.iid);
  },
});
defineCard("Casualties of War", {
  complete: true,
  spell: modalSpell({
    cost: "{2}{B}{B}{G}{G}",
    pick: "any",
    summary: "Détruire un artefact, une créature, un enchantement, un terrain et/ou un planeswalker.",
    modes: [
      destroyMode("Détruire l'artefact", "artifact", (s, db, i) => isArtifact(cardData(db, s.cards[i]))),
      destroyMode("Détruire la créature", "creature"),
      destroyMode("Détruire l'enchantement", "enchantment", (s, db, i) => isEnchantment(cardData(db, s.cards[i]))),
      destroyMode("Détruire le terrain", "land"),
      destroyMode("Détruire le planeswalker", "permanent", (s, db, i) => isPlaneswalker(cardData(db, s.cards[i]))),
    ],
  }),
});

spell("Harvest Season", {
  targets: [],
  summary: "Jusqu'à X terrains de base sur le champ de bataille, X = tes créatures engagées.",
  resolve: ({ db, state, controller }) => {
    const x = battlefieldOf(state, controller).filter((i) => i.tapped && isCreature(cardData(db, i))).length;
    searchLibrary(db, state, controller, (c) => x > 0 && /^Basic\b.*Land/.test(c.typeLine), { to: "battlefield", tapped: true, max: x, prompt: `Harvest Season : jusqu'à ${x} terrain(s) de base, engagés.` });
  },
});

// ───────────────────────── Planeswalkers ─────────────────────────

const loyalty = (n: number, label: string, resolve: ActivatedAbility["resolve"], targets?: ActivatedAbility["targets"]): ActivatedAbility => ({
  label,
  cost: { loyalty: n },
  sorcery: true,
  targets,
  resolve,
});

defineCard("Tyvar Kell", {
  complete: true,
  statics: [{ label: "Tes Elfes ont « {T} : Ajoutez {B} »", appliesTo: (db, state, me, o) => o.zone === "battlefield" && o.controller === me.controller && isElf(db, state, o), manaColor: "B" }],
  activated: [
    {
      ...loyalty(1, "+1 : un marqueur +1/+1 sur un Elfe, le dégager, contact mortel", viaChoice("lathTyvar")),
      anyTargets: { spec: { kind: "creature", label: "Cible : un Elfe", where: (s, d, iid) => isElf(d, s, s.cards[iid]) }, prompt: "Tyvar Kell : jusqu'à un Elfe ciblé.", max: 1 },
    },
    loyalty(0, "0 : un jeton Elfe Guerrier 1/1", ({ state, controller }) => void make(state, controller, ELF_WARRIOR)),
    loyalty(-6, "−6 : emblème (tes sorts d'Elfe ont la célérité, pioche deux cartes)", ({ state, controller }) => {
      (state.players[controller].emblems ??= []).push("lathTyvarEmblem");
      log(state, `${playerName(state, controller)} obtient l'emblème de Tyvar.`);
    }),
  ],
});
defineChoice("lathTyvar", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  addCounters(state, t.iid, "+1/+1", 1);
  if (t.tapped) {
    t.tapped = false;
    state.events.push({ kind: "untapped", iid: t.iid, player: t.controller });
  }
  grantUntilEndOfTurn(state, t.iid, "Deathtouch");
});
defineEmblemTrigger("lathTyvarEmblem", {
  label: "Emblème de Tyvar : sort d'Elfe, célérité et pioche deux cartes",
  event: "cast",
  condition: (db, state, player, e) => e.player === player && !!e.iid && isElfCard(cardData(db, state.cards[e.iid])),
  resolve: ({ state, controller, event }) => {
    const c = event.iid ? state.cards[event.iid] : undefined;
    if (c) c.tyvarHaste = state.turn;
    drawCards(state, controller, 2);
  },
});
// La célérité donnée par l'emblème dure jusqu'à la fin du tour où le sort a été lancé.
defineEmblemStatic("lathTyvarEmblem", {
  appliesTo: (_db, state, player, o) => o.controller === player && o.tyvarHaste === state.turn,
  keywords: ["Haste"],
});

defineCard("Freyalise, Llanowar's Fury", {
  complete: true,
  activated: [
    loyalty(2, "+2 : un jeton Elfe Druide 1/1 « {T} : Ajoutez {G} »", ({ state, controller }) => void createToken(state, controller, ELF_DRUID, 1)),
    loyalty(
      -2,
      "−2 : détruire un artefact ou un enchantement",
      ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
      },
      [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
    ),
    loyalty(-6, "−6 : pioche une carte par créature verte que tu contrôles", ({ db, state, controller }) => {
      drawCards(state, controller, battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)) && cardData(db, i).colors.includes("G")).length);
    }),
  ],
});
