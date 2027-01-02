// Cartes du deck « Killian, Decisive Mentor » de Stéphane (ajout du 2026-12-11) : Auras, Rôles, provocation, enchantements.
// Règles ajoutées au moteur pour ces cartes :
// - cardScripts.ts : hostEffect (effet d'une aura sur la créature enchantée : provocation, « devient », perd ses capacités),
//   synchronisé dans game/stateBased.ts (syncHostEffects) ; mots-clés d'une capacité statique calculés (protection de la couleur choisie) ;
// - Eriette (ne peut pas attaquer), Delney (blocage, déclenchement en plus), Serra's Sanctum, mana de Codsworth réservé aux Auras/Équipements.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, power } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { autoPay } from "../game/costs.ts";
import { askYesNo } from "../game/lands.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, loseLife, mill, moveCard, opponents, playerName, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { targetSpellItem } from "./lib/common.ts";
import { alive, choose, copyTokens, creaturesOf, karoo, make, reanimate, scry, self, spell, targetCard, targetOptions } from "./lib/index.ts";

// ───────────────────────── Aides ─────────────────────────

const isAuraCard = (db: CardDb, o: CardInstance) => cardData(db, o).typeLine.includes("Aura");
/** Auras attachées à une créature (ou un permanent). */
const aurasOn = (db: CardDb, state: GameState, host: CardInstance) => state.battlefield.map((i) => state.cards[i]).filter((o): o is CardInstance => !!o && o.attachedTo === host.iid && isAuraCard(db, o));
/** Auras que ce joueur contrôle. */
const aurasOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((o) => isAuraCard(db, o));
/** Auras que ce joueur contrôle qui enchantent une créature. */
const aurasOnCreatures = (db: CardDb, state: GameState, player: number) => aurasOf(db, state, player).filter((o) => !!o.attachedTo && state.cards[o.attachedTo] && isCreature(cardData(db, state.cards[o.attachedTo])));
const enchanted = (db: CardDb, state: GameState, c: CardInstance) => aurasOn(db, state, c).length > 0;
const colorNames = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];
const colorWord: Record<string, string> = { W: "white", U: "blue", B: "black", R: "red", G: "green" };

/** Sort lancé par le contrôleur de `me` (pile). */
const youCast = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; player?: number }) => {
  const s = e.iid ? state.cards[e.iid] : undefined;
  return e.player === me.controller && !!s && s.zone === "stack" ? cardData(db, s) : null;
};
const castTrigger = (label: string, pred: (card: ReturnType<typeof cardData>) => boolean, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({
  label,
  event: "cast",
  condition: (db, state, me, e) => {
    const c = youCast(db, state, me, e);
    return !!c && pred(c);
  },
  resolve,
});
const drawIfYes = (name: string): TriggeredAbility["resolve"] => ({ state, controller }) => askYesNo(state, controller, `${name} : piocher une carte ?`, "killianDraw", {});
defineChoice("killianDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

/** Attache une aura (ou un équipement) à une créature. */
const attach = (state: GameState, aura: CardInstance, host: CardInstance) => {
  aura.attachedTo = host.iid;
  log(state, `${aura.name} est attaché à ${host.name}.`);
};
const goad = (state: GameState, c: CardInstance, by: number) => {
  c.goadedBy = by;
  log(state, `${c.name} est provoqué.`);
};

// ───────────────────────── Rôles ─────────────────────────

export const WICKED_ROLE = tokenDef("Wicked Role", "Token Enchantment — Aura Role", null, null, [], [], "Enchant creature. Enchanted creature gets +1/+1. When this Aura is put into a graveyard from the battlefield, each opponent loses 1 life.");
const SORCERER_ROLE = tokenDef("Sorcerer Role", "Token Enchantment — Aura Role", null, null, [], [], 'Enchant creature. Enchanted creature gets +1/+1 and has "Whenever this creature attacks, scry 1."');

/** Crée un Rôle attaché à la créature ; un autre Rôle du même contrôleur sur elle va au cimetière. */
export function giveRole(db: CardDb, state: GameState, controller: number, host: CardInstance, def: typeof WICKED_ROLE) {
  for (const iid of [...state.battlefield]) {
    const r = state.cards[iid];
    if (r?.attachedTo === host.iid && r.controller === controller && cardData(db, r).typeLine.includes("Role")) moveCard(state, iid, "graveyard");
  }
  const [role] = make(state, controller, def);
  if (role) attach(state, state.cards[role], host);
}
const onHost = (_db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => me.attachedTo === o.iid;

defineCard("Wicked Role", {
  complete: true,
  statics: [{ label: "La créature enchantée a +1/+1", appliesTo: onHost, power: 1, toughness: 1 }],
  triggered: [
    {
      label: "Mis dans un cimetière depuis le champ de bataille : chaque adversaire perd 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
});
defineCard("Sorcerer Role", {
  complete: true,
  statics: [
    {
      label: "La créature enchantée a +1/+1 et « Quand cette créature attaque, regarde une carte (scry 1) »",
      appliesTo: onHost,
      power: 1,
      toughness: 1,
      triggered: [
        {
          label: "Attaque : regarde la carte du dessus (scry 1)",
          event: "attacks",
          condition: (_db, _s, me, e) => e.iid === me.iid,
          resolve: ({ state, controller }) => scry(state, controller, 1),
        },
      ],
    },
  ],
});

// ───────────────────────── Auras : provocation et effets sur la créature enchantée ─────────────────────────

defineCard("Eye of Nidhogg", {
  complete: true,
  hostEffect: { goad: true, animated: { power: 4, toughness: 2, type: "Dragon", keywords: ["Flying", "Deathtouch"], colors: ["B"], lasting: true } },
  triggered: [
    {
      label: "Mise dans un cimetière depuis le champ de bataille : retourne dans la main de son propriétaire",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, event }) => {
        if (event.iid && state.cards[event.iid]?.zone === "graveyard") moveCard(state, event.iid, "hand");
      },
    },
  ],
});

defineCard("Redemption Arc", {
  complete: true,
  hostEffect: { goad: true },
  statics: [{ label: "La créature enchantée a l'indestructible", appliesTo: onHost, keywords: ["Indestructible"] }],
  activated: [
    {
      label: "{1}{W} : exile la créature enchantée",
      cost: { mana: "{1}{W}" },
      resolve: ({ state, source }) => {
        const host = source?.attachedTo ? alive(state, source.attachedTo) : null;
        if (host) moveCard(state, host.iid, "exile");
      },
    },
  ],
});

/** Ghoulish Impetus : à la fin du tour, l'Aura revient sur le champ de bataille (on choisit la créature qu'elle enchante). */
defineChoice("ghoulishReturn", (db, state, player, _a, data) => {
  const aura = state.cards[data.aura as string];
  if (!aura || aura.zone !== "graveyard") return;
  const options = creaturesOf(db, state, player).map((i) => i.iid).concat(opponents(state, player).flatMap((o) => creaturesOf(db, state, o).map((i) => i.iid)));
  const legal = options.filter((i) => targetOptions(db, state, { kind: "creature", label: "" }, player, aura.iid).includes(i));
  if (!legal.length) return;
  choose(state, player, "Ghoulish Impetus : quelle créature enchante-t-elle en revenant ?", legal, 1, 1, "ghoulishAttach", { aura: aura.iid });
});
defineChoice("ghoulishAttach", (_db, state, _p, answer, data) => {
  const aura = state.cards[data.aura as string];
  const host = alive(state, answer.iids?.[0]);
  if (!aura || aura.zone !== "graveyard" || !host) return;
  moveCard(state, aura.iid, "battlefield");
  if (state.cards[aura.iid]?.zone === "battlefield") attach(state, state.cards[aura.iid], host);
});

defineCard("Ghoulish Impetus", {
  complete: true,
  hostEffect: { goad: true },
  statics: [{ label: "La créature enchantée a +1/+1 et la déchéance (deathtouch)", appliesTo: onHost, power: 1, toughness: 1, keywords: ["Deathtouch"] }],
  triggered: [
    {
      label: "La créature enchantée meurt : cette carte revient sur le champ de bataille au début de la prochaine étape de fin",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.iids?.includes(me.iid),
      resolve: ({ state, controller, source }) => {
        if (source) (state.delayed ??= []).push({ key: "ghoulishReturn", controller, data: { aura: source.iid } });
      },
    },
  ],
});

defineCard("Parasitic Impetus", {
  complete: true,
  hostEffect: { goad: true },
  statics: [{ label: "La créature enchantée a +2/+2", appliesTo: onHost, power: 2, toughness: 2 }],
  triggered: [
    {
      label: "La créature enchantée attaque : son contrôleur perd 2 PV et tu gagnes 2 PV",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ state, controller, source }) => {
        const host = source?.attachedTo ? state.cards[source.attachedTo] : undefined;
        if (host) loseLife(state, host.controller, 2);
        gainLife(state, controller, 2);
      },
    },
  ],
});

defineCard("Darksteel Mutation", {
  complete: true,
  hostEffect: { loseAbilities: true, animated: { power: 0, toughness: 1, type: "Insect", keywords: ["Indestructible"], artifact: true, onlyCreature: true, lasting: true } },
});

defineCard("Temporal Isolation", {
  complete: true, // « prévenir toutes les blessures infligées par la créature enchantée » : géré par le moteur (ops.ts)
  statics: [{ label: "La créature enchantée a l'ombre", appliesTo: onHost, keywords: ["Shadow"] }],
});

defineCard("Spirit Link", {
  complete: true,
  triggered: [
    {
      label: "La créature enchantée inflige des blessures : tu gagnes autant de PV",
      event: "damage",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo && (e.amount ?? 0) > 0,
      resolve: ({ state, controller, event }) => gainLife(state, controller, event.amount ?? 0),
    },
  ],
});

/** Auras : « Enchanted creature has protection from the chosen color » (la couleur choisie à l'arrivée). */
const chooseColorOnEnter = (name: string): TriggeredAbility => ({
  label: "En arrivant, choisis une couleur",
  event: "etb",
  condition: self,
  resolve: ({ state, controller, source }) => ask(state, { kind: "chooseMode", player: controller, prompt: `${name} : quelle couleur ?`, modes: colorNames, key: "killianAuraColor", data: { iid: source?.iid } }),
});
defineChoice("killianAuraColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (inst) inst.chosenColor = WUBRG[answer.mode ?? 0];
});
const protectionStatic = {
  label: "La créature enchantée a la protection contre la couleur choisie",
  appliesTo: onHost,
  keywords: (_db: CardDb, _s: GameState, me: CardInstance) => (me.chosenColor ? [`Protection from ${colorWord[me.chosenColor]}`] : []),
};
defineCard("Benevolent Blessing", { complete: true, triggered: [chooseColorOnEnter("Benevolent Blessing")], statics: [protectionStatic] });
defineCard("Flickering Ward", {
  complete: true,
  triggered: [chooseColorOnEnter("Flickering Ward")],
  statics: [protectionStatic],
  activated: [{ label: "{W} : renvoie cette Aura dans la main de son propriétaire", cost: { mana: "{W}" }, resolve: ({ state, source }) => void (source?.zone === "battlefield" && moveCard(state, source.iid, "hand")) }],
});

defineCard("Shardmage's Rescue", {
  complete: true,
  statics: [{ label: "Tant que cette Aura est arrivée ce tour-ci, la créature enchantée a la défense talismanique", appliesTo: onHost, keywords: (_db, state, me) => (me.enteredTurn === state.turn ? ["Hexproof"] : []) }],
});
defineCard("Feather of Flight", { complete: true }); // « Arrive : pioche une carte », +1/+0 et le vol : lus dans le texte de la carte
defineCard("Timely Ward", {
  complete: true,
  statics: [{ label: "La créature enchantée a l'indestructible", appliesTo: onHost, keywords: ["Indestructible"] }],
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature à enchanter" }],
    summary: "Aura (enchanter une créature) : la créature enchantée a l'indestructible. Tu peux la lancer avec le flash si elle cible un commandant.",
    alt: [{ key: "flashCommander", label: "Avec flash (elle cible un commandant)", cost: "{2}{W}", targets: [{ kind: "creature", label: "Cible : un commandant à enchanter", where: (state, _db, iid) => !!state.cards[iid]?.isCommander }], instant: true }],
    resolve: ({ state, item, targets }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const t = targets[0];
      if (!aura || aura.zone !== "battlefield" || t?.kind !== "card") return;
      attach(state, aura, state.cards[t.iid]);
    },
  },
});

defineCard("Minion's Return", {
  complete: true,
  triggered: [
    {
      label: "La créature enchantée meurt : renvoie cette carte sur le champ de bataille sous ton contrôle",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.iids?.includes(me.iid) && !!e.snapshot,
      resolve: ({ db, state, controller, event }) => void reanimate(db, state, event.iid, controller),
    },
  ],
});

defineCard("Nurgle's Rot", {
  complete: true,
  spell: {
    targets: [{ kind: "creatureOpponent", label: "Cible : une créature qu'un adversaire contrôle" }],
    summary: "Aura (enchanter une créature d'un adversaire).",
    resolve: ({ state, item, targets }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const t = targets[0];
      if (!aura || aura.zone !== "battlefield" || t?.kind !== "card") return;
      attach(state, aura, state.cards[t.iid]);
    },
  },
  triggered: [
    {
      label: "La créature enchantée meurt : renvoie cette carte dans la main de son propriétaire et crée un Démon 1/3 noir nommé Plaguebearer of Nurgle",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.iids?.includes(me.iid) && !!e.snapshot,
      resolve: ({ state, controller, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") moveCard(state, source.iid, "hand");
        make(state, controller, PLAGUEBEARER, 1);
      },
    },
  ],
});
const PLAGUEBEARER = tokenDef("Plaguebearer of Nurgle", "Token Creature — Demon", 1, 3, ["B"]);
defineCard("Plaguebearer of Nurgle", { complete: true });

defineCard("Glistening Oil", {
  complete: true,
  statics: [{ label: "La créature enchantée a l'infection", appliesTo: onHost, keywords: ["Infect"] }],
  triggered: [
    {
      label: "Entretien : un marqueur -1/-1 sur la créature enchantée",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && !!me.attachedTo,
      resolve: ({ state, source }) => {
        const host = source?.attachedTo ? alive(state, source.attachedTo) : null;
        if (host) addCounters(state, host.iid, "-1/-1", 1);
      },
    },
    {
      label: "Mise dans un cimetière depuis le champ de bataille : retourne dans la main de son propriétaire",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, event }) => {
        if (event.iid && state.cards[event.iid]?.zone === "graveyard") moveCard(state, event.iid, "hand");
      },
    },
  ],
});

defineCard("Flickerform", {
  complete: true,
  activated: [
    {
      label: "{2}{W}{W} : exile la créature enchantée et toutes ses Auras ; elles reviennent à la prochaine étape de fin",
      cost: { mana: "{2}{W}{W}" },
      resolve: ({ db, state, source }) => {
        const host = source?.attachedTo ? alive(state, source.attachedTo) : null;
        if (!host) return;
        const auras = aurasOn(db, state, host).map((a) => a.iid);
        const owner = host.owner;
        const data = { host: host.iid, auras, owners: auras.map((a) => state.cards[a].owner) };
        moveCard(state, host.iid, "exile");
        for (const a of auras) if (state.cards[a]?.zone === "battlefield") moveCard(state, a, "exile");
        (state.delayed ??= []).push({ key: "flickerformReturn", controller: owner, data });
        log(state, `${host.name} et ses Auras sont exilés jusqu'à la prochaine étape de fin.`);
      },
    },
  ],
});
defineChoice("flickerformReturn", (_db, state, _p, _a, data) => {
  const host = state.cards[data.host as string];
  if (!host || host.zone !== "exile") return;
  moveCard(state, host.iid, "battlefield");
  if (state.cards[host.iid]?.zone !== "battlefield") return;
  for (const a of data.auras as string[]) {
    const aura = state.cards[a];
    if (!aura || aura.zone !== "exile") continue;
    moveCard(state, a, "battlefield");
    if (state.cards[a]?.zone === "battlefield") {
      state.cards[a].controller = state.cards[a].owner;
      attach(state, state.cards[a], host);
    }
  }
});

defineCard("Sage's Reverie", {
  complete: true,
  triggered: [
    {
      label: "Arrive : pioche une carte par Aura que tu contrôles qui enchante une créature",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => void drawCards(state, controller, aurasOnCreatures(db, state, controller).length),
    },
  ],
  statics: [
    {
      label: "La créature enchantée gagne +1/+1 par Aura que tu contrôles qui enchante une créature",
      appliesTo: onHost,
      power: (db, state, me) => aurasOnCreatures(db, state, me.controller).length,
      toughness: (db, state, me) => aurasOnCreatures(db, state, me.controller).length,
    },
  ],
});

defineCard("Songbirds' Blessing", {
  complete: true,
  triggered: [
    {
      label: "La créature enchantée attaque : révèle des cartes jusqu'à une Aura ; tu peux la mettre sur le champ de bataille, sinon dans ta main",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ db, state, controller }) => {
        const lib = state.players[controller].library;
        const seen: string[] = [];
        let found: string | undefined;
        for (const iid of lib) {
          seen.push(iid);
          if (isAuraCard(db, state.cards[iid])) {
            found = iid;
            break;
          }
        }
        log(state, `${playerName(state, controller)} révèle ${seen.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        const rest = seen.filter((i) => i !== found);
        const bottom = () => {
          const shuffled = [...rest];
          shuffle(state, shuffled);
          for (const iid of shuffled) {
            const at = lib.indexOf(iid);
            if (at >= 0) lib.splice(at, 1);
            lib.push(iid);
          }
        };
        if (!found) return bottom();
        bottom();
        askYesNo(state, controller, `Songbirds' Blessing : mettre ${state.cards[found].name} sur le champ de bataille (sinon dans ta main) ?`, "songbirdsPut", { aura: found });
      },
    },
  ],
});
defineChoice("songbirdsPut", (db, state, player, answer, data) => {
  const aura = state.cards[data.aura as string];
  if (!aura || aura.zone !== "library") return;
  if (!answer.yes) {
    moveCard(state, aura.iid, "hand");
    return;
  }
  const spec = ((db, c) => cardData(db, c))(db, aura);
  void spec;
  const options = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && targetOptions(db, state, { kind: "creature", label: "" }, player, aura.iid).includes(i));
  if (!options.length) {
    moveCard(state, aura.iid, "hand");
    return;
  }
  choose(state, player, `Songbirds' Blessing : quelle créature ${aura.name} enchante-t-elle ?`, options, 1, 1, "songbirdsAttach", { aura: aura.iid });
});
defineChoice("songbirdsAttach", (_db, state, _p, answer, data) => {
  const aura = state.cards[data.aura as string];
  const host = alive(state, answer.iids?.[0]);
  if (!aura || aura.zone !== "library") return;
  if (!host) return void moveCard(state, aura.iid, "hand");
  moveCard(state, aura.iid, "battlefield");
  if (state.cards[aura.iid]?.zone === "battlefield") attach(state, state.cards[aura.iid], host);
});

defineCard("Sheltered by Ghosts", {
  complete: true,
  statics: [{ label: "La créature enchantée a +1/+0, le lien de vie et ward {2}", appliesTo: onHost, keywords: ["Lifelink"], ward: 2 }],
  triggered: [
    {
      label: "Arrive : exile un permanent non-terrain d'un adversaire tant que cette Aura reste en jeu",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain qu'un adversaire contrôle" }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || !source) return;
        moveCard(state, t.iid, "exile");
        const ex = state.cards[t.iid] as CardInstance | undefined;
        if (ex && (ex.zone as string) === "exile") ex.exiledBy = source.iid;
      },
    },
  ],
});

// ───────────────────────── Créatures légendaires et mentors ─────────────────────────

defineCard("Killian, Decisive Mentor", {
  complete: true,
  triggered: [
    {
      label: "Un enchantement que tu contrôles arrive : engage jusqu'à une créature ciblée et provoque-la",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && o.zone === "battlefield" && isEnchantment(cardData(db, o));
      },
      resolve: ({ db, state, controller }) => {
        const options = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Killian : engage jusqu'à une créature et provoque-la.", options, 0, 1, "killianGoad", { by: controller });
      },
    },
    {
      label: "Une ou plusieurs créatures enchantées par une Aura que tu contrôles attaquent : pioche une carte",
      event: "attackersDeclared",
      condition: (db, state, me, e) => (e.iids ?? []).some((i) => state.cards[i] && aurasOn(db, state, state.cards[i]).some((a) => a.controller === me.controller)),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});
defineChoice("killianGoad", (_db, state, _p, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  c.tapped = true;
  goad(state, c, data.by as number);
});

/** Ses sorts qui ciblent une créature coûtent {2} de moins. */
const targetsCreature = (db: CardDb, spellInst: CardInstance) => {
  const spec = (cardDataSpell(db, spellInst) ?? []).some((t) => /creature|nonblackCreature/i.test(t.kind));
  return spec;
};
import { scriptFor } from "../cardScripts.ts";
function cardDataSpell(db: CardDb, inst: CardInstance) {
  return scriptFor(db, cardData(db, inst)).spell?.targets;
}
defineCard("Killian, Ink Duelist", {
  complete: true,
  costReductions: [
    {
      label: "Tes sorts qui ciblent une créature coûtent {2} de moins",
      amount: (db, _s, me, spellInst) => (spellInst.owner === me.controller && targetsCreature(db, spellInst) ? 2 : 0),
    },
  ],
});

defineCard("Eriette of the Charmed Apple", {
  complete: true, // « ne peut pas attaquer » : synchronisé dans game/stateBased.ts
  triggered: [
    {
      label: "Début de ton étape de fin : chaque adversaire perd X PV et tu gagnes X PV (X = ses Auras)",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const x = aurasOf(db, state, controller).length;
        for (const o of opponents(state, controller)) loseLife(state, o, x);
        gainLife(state, controller, x);
      },
    },
  ],
});

defineCard("Abigale, Eloquent First-Year", {
  complete: true,
  triggered: [
    {
      label: "Arrive : jusqu'à une autre créature ciblée perd toutes ses capacités ; mets-y un marqueur de vol, de initiative et de lien de vie",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const options = state.battlefield.filter((i) => i !== source?.iid && isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Abigale : jusqu'à une autre créature perd ses capacités et reçoit trois marqueurs de mots-clés.", options, 0, 1, "abigale");
      },
    },
  ],
});
defineChoice("abigale", (_db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  c.suppressed = true;
  addCounters(state, c.iid, "flying", 1);
  addCounters(state, c.iid, "first strike", 1);
  addCounters(state, c.iid, "lifelink", 1);
  log(state, `${c.name} perd toutes ses capacités et reçoit un marqueur de vol, de initiative et de lien de vie.`);
});

defineCard("Victor, Valgavoth's Seneschal", {
  complete: true,
  triggered: [
    {
      label: "Frisson : un enchantement que tu contrôles arrive — scry 2 la première fois du tour ; chaque adversaire défausse la deuxième ; une créature d'un cimetière arrive la troisième",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && o.zone === "battlefield" && isEnchantment(cardData(db, o));
      },
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        const n = (source.activations[`eerie${state.turn}`] ?? 0) + 1;
        source.activations[`eerie${state.turn}`] = n;
        if (n === 1) scrySurveil(state, controller);
        else if (n === 2) for (const o of opponents(state, controller)) ask(state, { kind: "discard", player: o, count: Math.min(1, state.players[o].hand.length) } as never);
        else if (n === 3) {
          const options = state.players.flatMap((p) => p.graveyard).filter((i) => isCreature(cardData(db, state.cards[i])));
          choose(state, controller, "Victor : choisis une carte de créature dans un cimetière : elle arrive sous ton contrôle.", options, 1, 1, "victorReanimate");
        }
      },
    },
  ],
});
import { surveil } from "./lib/index.ts";
const scrySurveil = (state: GameState, player: number) => surveil(state, player, 2);
defineChoice("victorReanimate", (db, state, player, answer) => void reanimate(db, state, answer.iids?.[0], player));

defineCard("Mesa Enchantress", { complete: true, triggered: [castTrigger("Tu lances un sort d'enchantement : tu peux piocher une carte", (c) => isEnchantment(c), drawIfYes("Mesa Enchantress"))] });
defineCard("Sram, Senior Edificer", { complete: true, triggered: [castTrigger("Tu lances un sort d'Aura, d'Équipement ou de Véhicule : pioche une carte", (c) => /\b(Aura|Equipment|Vehicle)\b/.test(c.typeLine), ({ state, controller }) => void drawCards(state, controller, 1))] });

defineCard("Kor Spiritdancer", {
  complete: true,
  statics: [
    {
      label: "+2/+2 par Aura attachée",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => 2 * aurasOn(db, state, me).length,
      toughness: (db, state, me) => 2 * aurasOn(db, state, me).length,
    },
  ],
  triggered: [castTrigger("Tu lances un sort d'Aura : tu peux piocher une carte", (c) => c.typeLine.includes("Aura"), drawIfYes("Kor Spiritdancer"))],
});

defineCard("Hateful Eidolon", {
  complete: true,
  triggered: [
    {
      label: "Une créature enchantée meurt : pioche une carte par Aura que tu contrôlais qui lui était attachée",
      event: "dies",
      condition: (_db, state, me, e) => !!e.snapshot && (e.iids ?? []).some((i) => state.cards[i]?.controller === me.controller),
      resolve: ({ state, controller, event }) => void drawCards(state, controller, (event.iids ?? []).filter((i) => state.cards[i]?.controller === controller).length),
    },
  ],
});
defineCard("Doomwake Giant", {
  complete: true,
  triggered: [
    {
      label: "Constellation : cette créature ou un autre enchantement que tu contrôles arrive : les créatures adverses reçoivent -1/-1 jusqu'à la fin du tour",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && o.zone === "battlefield" && isEnchantment(cardData(db, o));
      },
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) for (const c of creaturesOf(db, state, o)) c.boost = [c.boost[0] - 1, c.boost[1] - 1];
        log(state, "Les créatures adverses reçoivent -1/-1 jusqu'à la fin du tour.");
      },
    },
  ],
});

defineCard("Ondu Spiritdancer", {
  complete: true,
  triggered: [
    {
      label: "Un enchantement que tu contrôles arrive : tu peux créer un jeton copie (une fois par tour)",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && o.zone === "battlefield" && isEnchantment(cardData(db, o)) && !me.activations[`ondu${state.turn}`];
      },
      resolve: ({ state, controller, source, event }) => {
        if (!source || source.activations[`ondu${state.turn}`]) return;
        askYesNo(state, controller, `Ondu Spiritdancer : créer un jeton copie de ${state.cards[event.iid ?? ""]?.name ?? "l'enchantement"} ?`, "onduCopy", { src: source.iid, iid: event.iid });
      },
    },
  ],
});
defineChoice("onduCopy", (db, state, player, answer, data) => {
  const src = state.cards[data.src as string];
  const ench = state.cards[data.iid as string];
  if (!answer.yes || !src || !ench || ench.zone !== "battlefield" || src.activations[`ondu${state.turn}`]) return;
  src.activations[`ondu${state.turn}`] = 1;
  const ids = copyTokens(db, state, player, ench, 1);
  // Une Aura copiée arrive attachée à la créature de son choix.
  for (const iid of ids) {
    const token = state.cards[iid];
    if (token && cardData(db, token).typeLine.includes("Aura")) {
      const options = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
      if (options.length) choose(state, player, `Ondu Spiritdancer : quelle créature enchante ${token.name} ?`, options, 1, 1, "onduAttach", { aura: iid });
    }
  }
});
defineChoice("onduAttach", (_db, state, _p, answer, data) => {
  const aura = state.cards[data.aura as string];
  const host = alive(state, answer.iids?.[0]);
  if (aura && host) attach(state, aura, host);
});

defineCard("Breena, the Demagogue", {
  complete: true,
  triggered: [
    {
      label: "Un joueur attaque un de tes adversaires qui a plus de PV qu'un autre de tes adversaires : il pioche une carte et tu mets deux marqueurs +1/+1 sur une de tes créatures",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => {
        const attacker = e.player;
        if (attacker === undefined) return false;
        const foes = opponents(state, me.controller);
        return (state.combat?.attacks ?? []).some((a) => state.cards[a.attacker]?.controller === attacker && foes.includes(a.defender) && foes.some((f) => f !== a.defender && state.players[f].life < state.players[a.defender].life));
      },
      resolve: ({ db, state, controller, event }) => {
        if (event.player !== undefined) drawCards(state, event.player, 1);
        choose(state, controller, "Breena : mets deux marqueurs +1/+1 sur une créature que tu contrôles.", creaturesOf(db, state, controller).map((i) => i.iid), 1, 1, "breenaCounters");
      },
    },
  ],
});
defineChoice("breenaCounters", (_db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) addCounters(state, c.iid, "+1/+1", 2);
});

defineCard("Pearl-Ear, Imperial Advisor", {
  complete: true,
  costReductions: [
    {
      label: "Tes sorts d'enchantement ont l'affinité pour les Auras",
      amount: (db, state, me, s) => (s.owner === me.controller && isEnchantment(cardData(db, s)) ? aurasOf(db, state, me.controller).length : 0),
    },
  ],
  triggered: [
    {
      label: "Tu lances un sort d'Aura qui cible un permanent modifié que tu contrôles : pioche une carte",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = youCast(db, state, me, e);
        if (!c || !c.typeLine.includes("Aura")) return false;
        const item = state.stack.find((s) => s.iid === e.iid);
        return !!item && item.targets.some((t) => {
          const o = t.kind === "card" ? state.cards[t.iid] : undefined;
          if (!o || o.controller !== me.controller || o.zone !== "battlefield") return false;
          const counters = Object.entries(o.counters).some(([k, n]) => k !== "loyalty" && n > 0);
          const attachments = state.battlefield.some((a) => state.cards[a]?.attachedTo === o.iid && (cardData(db, state.cards[a]).typeLine.includes("Equipment") || state.cards[a].controller === me.controller));
          return counters || attachments;
        });
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Psemilla, Meletian Poet", {
  complete: true,
  triggered: [
    {
      label: "Tu lances ton premier sort d'enchantement du tour : crée un Nymphe 2/2 blanc (enchantement)",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = youCast(db, state, me, e);
        if (!c || !isEnchantment(c)) return false;
        const n = (me.activations[`psemilla${state.turn}`] ?? 0) + 1;
        me.activations[`psemilla${state.turn}`] = n;
        return n === 1;
      },
      resolve: ({ state, controller }) => void make(state, controller, NYMPH, 1),
    },
    {
      label: "Début de chaque combat : avec cinq enchantements ou plus, +4/+4 et lien de vie jusqu'à la fin du tour",
      event: "beginCombat",
      condition: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isEnchantment(cardData(db, i))).length >= 5,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.boost = [me.boost[0] + 4, me.boost[1] + 4];
        me.grants.push("Lifelink");
      },
    },
  ],
});
const NYMPH = tokenDef("Nymph", "Token Enchantment Creature — Nymph", 2, 2, ["W"]);
defineCard("Nymph", { complete: true });

defineCard("Soaring Lightbringer", {
  complete: true,
  statics: [
    {
      label: "Les autres créatures-enchantements que tu contrôles ont le vol",
      appliesTo: (db, _s, me, o) => o.iid !== me.iid && o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && isEnchantment(cardData(db, o)),
      keywords: ["Flying"],
    },
  ],
  triggered: [
    {
      label: "Tu attaques un joueur : crée un Glimmer 1/1 blanc (enchantement) engagé et attaquant ce joueur",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && !!state.combat?.attacks.length,
      resolve: ({ state, controller }) => {
        const first = state.combat?.attacks[0];
        const ids = make(state, controller, GLIMMER, 1);
        for (const iid of ids) {
          state.cards[iid].tapped = true;
          if (state.combat && first) state.combat.attacks.push({ attacker: iid, defender: first.defender });
        }
      },
    },
  ],
});
const GLIMMER = tokenDef("Glimmer", "Token Enchantment Creature — Glimmer", 1, 1, ["W"]);
defineCard("Glimmer", { complete: true });

defineCard("Spellbook Vendor", {
  complete: true,
  triggered: [
    {
      label: "Début du combat de ton tour : tu peux payer {1} ; si tu le fais, crée un Rôle de Sorcier attaché à une créature que tu contrôles",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Spellbook Vendor : payer {1} pour créer un Rôle de Sorcier ?", "vendorPay", {}),
    },
  ],
});
defineChoice("vendorPay", (db, state, player, answer) => {
  if (!answer.yes || !autoPay(db, state, player, "{1}")) return;
  choose(state, player, "Spellbook Vendor : quelle créature reçoit le Rôle de Sorcier ?", creaturesOf(db, state, player).map((i) => i.iid), 1, 1, "vendorRole");
});
defineChoice("vendorRole", (db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) giveRole(db, state, player, c, SORCERER_ROLE);
});

defineCard("Lord Skitter's Blessing", {
  complete: true,
  triggered: [
    {
      label: "Arrive : crée un Rôle de Méchant attaché à une créature ciblée que tu contrôles",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) giveRole(db, state, controller, c, WICKED_ROLE);
      },
    },
    {
      label: "Début de ta pioche : avec une créature enchantée, tu perds 1 PV et tu pioches une carte de plus",
      event: "drawStep",
      condition: (db, state, me, e) => e.player === me.controller && creaturesOf(db, state, me.controller).some((c) => enchanted(db, state, c)),
      resolve: ({ state, controller }) => {
        loseLife(state, controller, 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Codsworth, Handy Helper", {
  complete: true,
  statics: [{ label: "Tes commandants ont ward {2}", appliesTo: (_db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && !!o.isCommander, ward: 2 }],
  activated: [
    {
      label: "{T} : ajoute {W}{W} (seulement pour des sorts d'Aura et/ou d'Équipement)",
      cost: { tap: true },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].restricted.push({ color: "W", n: 2, only: "auraEquipment" });
      },
    },
    {
      label: "{T} : attache une Aura ou un Équipement que tu contrôles à une créature que tu contrôles (rituel)",
      cost: { tap: true },
      sorcery: true,
      targets: [
        { kind: "permanentYouControl", label: "Cible : une Aura ou un Équipement que tu contrôles", where: (state, db, iid) => /\b(Aura|Equipment)\b/.test(cardData(db, state.cards[iid]).typeLine) },
        { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
      ],
      resolve: ({ state, targets }) => {
        const a = alive(state, targetCard(targets[0]));
        const c = alive(state, targetCard(targets[1]));
        if (a && c) attach(state, a, c);
      },
    },
  ],
});

defineCard("Ardenn, Intrepid Archaeologist", {
  complete: true, // Partenaire : géré par le moteur
  triggered: [
    {
      label: "Début du combat de ton tour : tu peux attacher n'importe quel nombre d'Auras et d'Équipements à un permanent ciblé",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const options = battlefieldOf(state, controller).filter((i) => /\b(Aura|Equipment)\b/.test(cardData(db, i).typeLine)).map((i) => i.iid);
        choose(state, controller, `Ardenn : choisis les Auras et Équipements à attacher à ${t.name}.`, options, 0, options.length, "ardennAttach", { to: t.iid });
      },
    },
  ],
});
defineChoice("ardennAttach", (db, state, _p, answer, data) => {
  const host = alive(state, data.to as string);
  if (!host) return;
  for (const iid of answer.iids ?? []) {
    const a = alive(state, iid);
    if (!a) continue;
    const isAura = cardData(db, a).typeLine.includes("Aura");
    // Une Aura ne peut enchanter que ce qu'elle peut (créature…) ; un Équipement seulement une créature.
    if (isAura && cardData(db, a).oracleText.includes("Enchant creature") && !isCreature(cardData(db, host))) continue;
    if (!isAura && !isCreature(cardData(db, host))) continue;
    attach(state, a, host);
  }
});

defineCard("Shadrix Silverquill", {
  complete: true,
  triggered: [
    {
      label: "Début du combat de ton tour : tu peux choisir deux modes, chacun ciblant un joueur différent",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        const players = state.players.filter((p) => !p.lost).map((p) => p.id);
        if (players.length < 2) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Shadrix Silverquill : choisis le premier mode (un joueur crée un Encrier 2/1 volant / pioche et perd 1 PV / marqueur +1/+1 sur chaque créature).", modes: [...SHADRIX_MODES, "Aucun"], key: "shadrixMode1", data: {} });
      },
    },
  ],
});
const SHADRIX_MODES = ["Un joueur crée un Encrier 2/1 blanc et noir avec le vol", "Un joueur pioche une carte et perd 1 PV", "Un joueur met un marqueur +1/+1 sur chaque créature qu'il contrôle"];
const INKLING = tokenDef("Inkling", "Token Creature — Inkling", 2, 1, ["W", "B"], ["Flying"]);
defineCard("Inkling", { complete: true });
defineChoice("shadrixMode1", (_db, state, player, answer) => {
  const m = answer.mode ?? 3;
  if (m >= 3) return;
  const options = state.players.filter((p) => !p.lost).map((p) => p.id);
  ask(state, { kind: "chooseMode", player, prompt: `Shadrix : quel joueur pour « ${SHADRIX_MODES[m]} » ?`, modes: options.map((o) => playerName(state, o)), key: "shadrixTarget1", data: { m, options } });
});
defineChoice("shadrixTarget1", (db, state, player, answer, data) => {
  const options = data.options as number[];
  const first = options[answer.mode ?? 0];
  shadrixApply(db, state, data.m as number, first);
  const left = options.filter((o) => o !== first);
  const modes = SHADRIX_MODES.map((m, i) => ({ m, i })).filter((x) => x.i !== (data.m as number));
  if (!left.length) return;
  ask(state, { kind: "chooseMode", player, prompt: "Shadrix Silverquill : choisis le second mode (un joueur différent).", modes: [...modes.map((x) => x.m), "Aucun"], key: "shadrixMode2", data: { first, modes: modes.map((x) => x.i), left } });
});
defineChoice("shadrixMode2", (_db, state, player, answer, data) => {
  const idx = (data.modes as number[])[answer.mode ?? 99];
  if (idx === undefined) return;
  const left = data.left as number[];
  ask(state, { kind: "chooseMode", player, prompt: `Shadrix : quel joueur pour « ${SHADRIX_MODES[idx]} » ?`, modes: left.map((o) => playerName(state, o)), key: "shadrixTarget2", data: { m: idx, left } });
});
defineChoice("shadrixTarget2", (db, state, _p, answer, data) => {
  const who = (data.left as number[])[answer.mode ?? 0];
  if (who !== undefined) shadrixApply(db, state, data.m as number, who);
});
function shadrixApply(db: CardDb, state: GameState, mode: number, who: number) {
  if (mode === 0) make(state, who, INKLING, 1);
  else if (mode === 1) {
    drawCards(state, who, 1);
    loseLife(state, who, 1);
  } else for (const c of creaturesOf(db, state, who)) addCounters(state, c.iid, "+1/+1", 1);
}

defineCard("Delney, Streetwise Lookout", { complete: true }); // blocage et déclenchement en plus : dans le moteur (characteristics.ts, events.ts)
defineCard("Witch Enchanter // Witch-Blessed Meadow", {
  complete: true,
  triggered: [
    {
      label: "Arrive : détruis un artefact ou un enchantement d'un adversaire",
      event: "etb",
      condition: self,
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement d'un adversaire", where: (state, _db, iid, src) => state.cards[iid]?.controller !== state.cards[src ?? ""]?.controller }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});
defineCard("Boggart Trawler // Boggart Bog", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exile le cimetière d'un joueur",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        for (const iid of [...state.players[t.player].graveyard]) moveCard(state, iid, "exile");
        log(state, `Le cimetière de ${playerName(state, t.player)} est exilé.`);
      },
    },
  ],
});

// ───────────────────────── Sorts et enchantements ─────────────────────────

spell("Damn", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Détruit la créature ciblée ; elle ne peut pas être régénérée. Surcharge {2}{W}{W} : détruit chaque créature.",
  alt: [{ key: "overload", label: "Surcharge {2}{W}{W} : chaque créature", cost: "{2}{W}{W}", targets: [], resolve: ({ db, state }) => destroyAll(db, state) }],
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    if (t) destroy(state, db, t, true);
  },
});
function destroyAll(db: CardDb, state: GameState) {
  for (const i of [...state.battlefield]) if (state.cards[i] && isCreature(cardData(db, state.cards[i]))) destroy(state, db, i, true);
}

spell("Reprieve", {
  targets: [{ kind: "spell", label: "Cible : un sort" }],
  summary: "Renvoie le sort ciblé dans la main de son propriétaire. Tu pioches une carte.",
  resolve: ({ state, controller, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    // Le sort quitte la pile (sinon il se résoudrait quand même) ; une copie de sort cesse simplement d'exister.
    if (item) {
      state.stack = state.stack.filter((s) => s !== item);
      const t = item.iid && !item.copy ? state.cards[item.iid] : undefined;
      if (t?.zone === "stack") moveCard(state, t.iid, "hand");
      log(state, `${item.label} retourne dans la main de son propriétaire.`);
    }
    drawCards(state, controller, 1);
  },
});

spell("Retether", {
  targets: [],
  summary: "Renvoie chaque carte d'Aura de ton cimetière sur le champ de bataille (elles n'enchantent que des créatures).",
  resolve: ({ db, state, controller }) => retetherNext(db, state, controller, state.players[controller].graveyard.filter((i) => isAuraCard(db, state.cards[i]))),
});
function retetherNext(db: CardDb, state: GameState, player: number, auras: string[]) {
  const [aura, ...rest] = auras;
  if (!aura) return;
  if (state.cards[aura]?.zone !== "graveyard") return retetherNext(db, state, player, rest);
  const spec = scriptFor(db, cardData(db, state.cards[aura])).spell?.targets[0];
  const legal = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && (!spec || targetOptions(db, state, spec, player, aura).includes(i)));
  if (!legal.length) return retetherNext(db, state, player, rest);
  choose(state, player, `Retether : quelle créature ${state.cards[aura].name} enchante-t-elle ?`, legal, 1, 1, "retetherAttach", { aura, rest });
}
defineChoice("retetherAttach", (db, state, player, answer, data) => {
  const aura = state.cards[data.aura as string];
  const host = alive(state, answer.iids?.[0]);
  if (aura?.zone === "graveyard" && host) {
    moveCard(state, aura.iid, "battlefield");
    if (state.cards[aura.iid]?.zone === "battlefield") attach(state, state.cards[aura.iid], host);
  }
  retetherNext(db, state, player, data.rest as string[]);
});

spell("Inkshield", {
  targets: [],
  summary: "Prévient toutes les blessures de combat qui te seraient infligées ce tour-ci. Pour chaque blessure prévenue, crée un Encrier 2/1 blanc et noir avec le vol.",
  resolve: ({ state, controller }) => {
    state.players[controller].inkshield = state.turn;
    log(state, `Les blessures de combat infligées à ${playerName(state, controller)} sont prévenues ce tour-ci.`);
  },
});

spell("Immortal Obligation", {
  targets: [{ kind: "graveyardCard", label: "Cible : une carte de créature dans le cimetière d'un adversaire", where: (state, db, iid) => !!state.cards[iid] && isCreature(cardData(db, state.cards[iid])) } ],
  summary: "Renvoie la carte de créature ciblée du cimetière d'un adversaire sur le champ de bataille sous son contrôle avec un marqueur de devoir. Tant qu'elle en a un : provoquée, ne peut pas t'attaquer ni attaquer ce que tu contrôles, ne peut pas bloquer tes créatures.",
  resolve: ({ state, controller, targets }) => {
    const c = (state.cards[targetCard(targets[0]) ?? ""] as CardInstance | undefined);
    if (!c || c.zone !== "graveyard") return;
    const owner = c.owner;
    moveCard(state, c.iid, "battlefield");
    const back = state.cards[c.iid];
    if (back?.zone !== "battlefield") return;
    back.controller = owner;
    addCounters(state, back.iid, "duty", 1);
    back.dutyBy = controller;
    log(state, `${back.name} revient avec un marqueur de devoir.`);
  },
});

defineCard("Duelist's Heritage", {
  complete: true,
  triggered: [
    {
      label: "Une ou plusieurs créatures attaquent : tu peux donner la double initiative à une créature attaquante ciblée jusqu'à la fin du tour",
      event: "attackersDeclared",
      targets: [{ kind: "creature", label: "Cible : une créature attaquante", where: (state, _db, iid) => !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      condition: () => true,
      resolve: ({ state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (t) askYesNo(state, controller, `Duelist's Heritage : donner la double initiative à ${state.cards[t]?.name} ?`, "duelistDouble", { iid: t });
      },
    },
  ],
});
defineChoice("duelistDouble", (_db, state, _p, answer, data) => {
  const c = alive(state, data.iid as string);
  if (answer.yes && c) c.grants.push("Double strike");
});

defineCard("Blind Obedience", {
  complete: true, // « Artefacts et créatures adverses arrivent engagés » : dans le moteur (game/lands.ts)
  triggered: [
    {
      label: "Extorsion : tu lances un sort : tu peux payer {W/B} ; chaque adversaire perd alors 1 PV et tu gagnes autant de PV",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && !!e.iid && state.cards[e.iid]?.zone === "stack",
      resolve: ({ state, controller }) => askYesNo(state, controller, "Blind Obedience (extorsion) : payer {W/B} ?", "extortPay", {}),
    },
  ],
});
defineChoice("extortPay", (db, state, player, answer) => {
  if (!answer.yes || !autoPay(db, state, player, "{W/B}")) return;
  let n = 0;
  for (const o of opponents(state, player)) {
    const before = state.players[o].life;
    loseLife(state, o, 1);
    n += before - state.players[o].life;
  }
  gainLife(state, player, n);
});

defineCard("Grasp of Fate", {
  complete: true,
  triggered: [
    {
      label: "Arrive : pour chaque adversaire, exile jusqu'à un permanent non-terrain qu'il contrôle tant que cet enchantement reste en jeu",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        for (const o of opponents(state, controller)) {
          const options = battlefieldOf(state, o).filter((i) => !isLand(cardData(db, i)) && targetOptions(db, state, { kind: "nonlandPermanentOpponent", label: "" }, controller, source.iid).includes(i.iid)).map((i) => i.iid);
          choose(state, controller, `Grasp of Fate : exile jusqu'à un permanent non-terrain de ${playerName(state, o)}.`, options, 0, 1, "graspExile", { src: source.iid });
        }
      },
    },
  ],
});
defineChoice("graspExile", (_db, state, _p, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  const src = state.cards[data.src as string];
  if (!t || !src || src.zone !== "battlefield") return;
  moveCard(state, t.iid, "exile");
  const ex = state.cards[t.iid] as CardInstance | undefined;
  if (ex && (ex.zone as string) === "exile") ex.exiledBy = src.iid;
});

defineCard("Sigarda's Aid", {
  complete: true,
  statics: [
    {
      label: "Tu peux lancer des sorts d'Aura et d'Équipement comme s'ils avaient le flash",
      appliesTo: (db, _s, me, o) => o.zone !== "battlefield" && o.owner === me.controller && /\b(Aura|Equipment)\b/.test(cardData(db, o).typeLine),
      flash: true,
    },
  ],
  triggered: [
    {
      label: "Un Équipement que tu contrôles arrive : tu peux l'attacher à une créature ciblée que tu contrôles",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && o.zone === "battlefield" && cardData(db, o).typeLine.includes("Equipment");
      },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, controller, targets, event }) => {
        const t = targetCard(targets[0]);
        if (t && event.iid) askYesNo(state, controller, `Sigarda's Aid : attacher ${state.cards[event.iid]?.name} à ${state.cards[t]?.name} ?`, "sigardaAttach", { equip: event.iid, to: t });
      },
    },
  ],
});
defineChoice("sigardaAttach", (_db, state, _p, answer, data) => {
  const eq = alive(state, data.equip as string);
  const host = alive(state, data.to as string);
  if (answer.yes && eq && host) attach(state, eq, host);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Serra's Sanctum", { complete: true }); // « {T} : {W} par enchantement » : dans le moteur (game/lands.ts)
karoo("Orzhov Basilica");

/** Réduction de canalisation : {1} de moins par créature légendaire que l'on contrôle. */
const channelCost = (base: { generic: number; color: string }) => (db: CardDb, state: GameState, inst: CardInstance) => {
  const legends = creaturesOf(db, state, inst.owner).filter((c) => isLegendary(cardData(db, c))).length;
  return { mana: `{${Math.max(0, base.generic - legends)}}${base.color}`.replace("{0}", ""), discardSelf: true };
};

defineCard("Eiganjo, Seat of the Empire", {
  complete: true,
  activated: [
    {
      label: "Canalisation — {2}{W}, défausse cette carte : 4 blessures à une créature attaquante ou bloquante (coûte {1} de moins par créature légendaire que tu contrôles)",
      zone: "hand",
      cost: { mana: "{2}{W}", discardSelf: true },
      costFor: channelCost({ generic: 2, color: "{W}" }),
      targets: [
        {
          kind: "creature",
          label: "Cible : une créature attaquante ou bloquante",
          where: (state, _db, iid) => !!state.combat && (state.combat.attacks.some((a) => a.attacker === iid) || state.combat.blocks.some((b) => b.blocker === iid)),
        },
      ],
      resolve: ({ db, state, targets, source }) => dealDamage(state, db, source ?? null, targets[0], 4),
    },
  ],
});

defineCard("Takenuma, Abandoned Mire", {
  complete: true,
  activated: [
    {
      label: "Canalisation — {3}{B}, défausse cette carte : meule trois cartes, puis renvoie en main une créature ou un planeswalker de ton cimetière (coûte {1} de moins par créature légendaire que tu contrôles)",
      zone: "hand",
      cost: { mana: "{3}{B}", discardSelf: true },
      costFor: channelCost({ generic: 3, color: "{B}" }),
      resolve: ({ db, state, controller }) => {
        mill(state, controller, 3);
        const options = state.players[controller].graveyard.filter((i) => ((c) => isCreature(c) || c.typeLine.includes("Planeswalker"))(cardData(db, state.cards[i])));
        choose(state, controller, "Takenuma : renvoie une créature ou un planeswalker de ton cimetière dans ta main.", options, 1, 1, "takenumaReturn");
      },
    },
  ],
});
defineChoice("takenumaReturn", (_db, state, _p, answer) => {
  const c = answer.iids?.[0];
  if (c && state.cards[c]?.zone === "graveyard") moveCard(state, c, "hand");
});

defineCard("Shizo, Death's Storehouse", {
  complete: true,
  activated: [
    {
      label: "{B}, {T} : une créature légendaire ciblée gagne la peur jusqu'à la fin du tour",
      cost: { mana: "{B}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature légendaire", where: (state, db, iid) => isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) c.grants.push("Fear");
      },
    },
  ],
});

defineCard("Hall of Heliod's Generosity", {
  complete: true,
  activated: [
    {
      label: "{1}{W}, {T} : mets une carte d'enchantement de ton cimetière sur le dessus de ta bibliothèque",
      cost: { mana: "{1}{W}", tap: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un enchantement dans ton cimetière", where: (state, db, iid) => isEnchantment(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const c = (state.cards[targetCard(targets[0]) ?? ""] as CardInstance | undefined);
        if (c?.zone === "graveyard") moveCard(state, c.iid, "library", "top");
      },
    },
  ],
});
