// Cartes du deck « Krenko, Mob Boss » (bracket 3, Archidekt) : Gobelins, jetons, blessures.
// Règles ajoutées au moteur : vitesse (démarrez vos moteurs, ops.ts : recordLoss ; Player.speed), Gobelins arrivés ce tour
// (Player.goblinsEntered), City on Fire (ops.ts : modifyDamage), engager des créatures en coût (SpellScript.sacrificeAny.tap),
// Dropkick Bomber (events.ts : « quand cette créature inflige des blessures de combat, sacrifiez-la »).
import type { CardDb } from "../../shared/cards.ts";
import { lookupCard } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type StaticAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, toughness } from "../characteristics.ts";
import { grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, newInstance } from "../game.ts";
import { dealDamage, drawCards, log, moveCard, playerName, sacrifice, tokenDef } from "../ops.ts";
import { isActive } from "../teams.ts";
import type { CardInstance, GameState, StackItem } from "../types.ts";
import { alive, make, self, spell, targetCard } from "./lib/base.ts";
import { convoke } from "./lib/keywords.ts";
import { orderCards } from "./lib/library.ts";

const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const HASTY_GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"], ["Haste"]);

const isGoblin = (db: CardDb, state: GameState, i: CardInstance) => hasCreatureType(db, state, i, "Goblin");
const goblinsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)) && isGoblin(db, state, i));
const allGoblins = (db: CardDb, state: GameState) => state.battlefield.map((i) => state.cards[i]).filter((i) => i && isCreature(cardData(db, i)) && isGoblin(db, state, i));
const goblinCost = { n: 1, label: "un Gobelin", filter: (db: CardDb, state: GameState, i: CardInstance) => isGoblin(db, state, i) };
const otherGoblinsLord = (): StaticAbility => ({
  label: "Tes autres Gobelins reçoivent +1/+1",
  appliesTo: (db, state, me, o) => o.zone === "battlefield" && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && isGoblin(db, state, o),
  power: 1,
  toughness: 1,
});

/** Source des blessures d'un sort (la carte sur la pile, ou un objet temporaire pour une copie). */
function spellSource(db: CardDb, state: GameState, item: StackItem): CardInstance | null {
  const inst = item.iid ? state.cards[item.iid] : undefined;
  if (inst) {
    if (inst.zone === "stack") inst.controller = item.controller;
    return inst;
  }
  const card = lookupCard(db, item.name);
  if (!card) return null;
  return { ...newInstance(`copy-${item.id}`, item.name, item.controller, "stack", false), token: card };
}

/** Un permanent de ce contrôleur arrive : « ça gagne +2/+0 jusqu'à la fin du tour » (Ardoz, Enduring Courage). */
const yourCreatureEnters = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string }) => {
  const c = e.iid ? state.cards[e.iid] : undefined;
  return !!c && c.zone === "battlefield" && c.controller === me.controller && isCreature(cardData(db, c));
};

// ───────────────────────── Créatures ─────────────────────────

defineCard("Ardoz, Cobbler of War", {
  complete: true,
  replaceActivated: true,
  triggered: [
    {
      label: "Ardoz ou une autre créature arrive : elle reçoit +2/+0 jusqu'à la fin du tour",
      event: "etb",
      condition: yourCreatureEnters,
      resolve: ({ state, event }) => void (event.iid && pump(state, event.iid, 2, 0)),
    },
  ],
  activated: [
    {
      label: "{3}{R} : un jeton Gobelin 1/1 avec célérité (rituel)",
      cost: { mana: "{3}{R}" },
      sorcery: true,
      resolve: ({ state, controller }) => void make(state, controller, HASTY_GOBLIN),
    },
  ],
} as Parameters<typeof defineCard>[1]);

defineCard("Torch Courier", {
  complete: true,
  replaceActivated: true,
  activated: [
    {
      label: "Sacrifier cette créature : une autre créature cible gagne la célérité jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Haste");
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);

defineCard("Goblin Chirurgeon", {
  complete: true,
  replaceActivated: true,
  activated: [
    {
      label: "Sacrifier un Gobelin : régénérer une créature cible",
      cost: { sacrifice: goblinCost },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.regen = (t.regen ?? 0) + 1;
        log(state, `${t.name} reçoit un bouclier de régénération.`);
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);

defineCard("Goblin Recruiter", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chercher autant de cartes Gobelin que tu veux et les mettre sur le dessus dans l'ordre de ton choix",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => /\bGoblin\b/.test(c.typeLine) || c.keywords.includes("Changeling"), {
          to: "library-top",
          max: 99,
          reveal: true,
          prompt: "Goblin Recruiter : choisis autant de cartes Gobelin que tu veux (elles iront sur le dessus de ta bibliothèque).",
          then: { key: "krRecruiter", data: {} },
        }),
    },
  ],
});
defineChoice("krRecruiter", (_db, state, player, answer) => {
  const chosen = answer.iids ?? [];
  if (chosen.length > 1) orderCards(state, player, chosen, "top");
});

defineCard("Dropkick Bomber", {
  complete: true,
  replaceActivated: true,
  statics: [otherGoblinsLord()],
  activated: [
    {
      label: "{R} : un autre Gobelin que tu contrôles gagne le vol jusqu'à la fin du tour et « quand cette créature inflige des blessures de combat, sacrifie-la »",
      cost: { mana: "{R}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : un autre Gobelin que tu contrôles", where: (state, db, iid, src) => iid !== src && !!state.cards[iid] && isGoblin(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "Flying");
        t.activations.dropkickSac = state.turn;
        log(state, `${t.name} vole et sera sacrifié s'il inflige des blessures de combat.`);
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);
defineKeywordAbility("dropkickSac", {
  label: "Blessures de combat : sacrifier cette créature",
  event: "damage",
  condition: () => false,
  resolve: ({ state, source }) => void (source?.zone === "battlefield" && sacrifice(state, source.iid)),
});

defineCard("Hobgoblin Bandit Lord", {
  complete: true,
  replaceActivated: true,
  statics: [otherGoblinsLord()],
  activated: [
    {
      label: "{R}, {T} : blessures égales au nombre de Gobelins arrivés sous ton contrôle ce tour-ci, à n'importe quelle cible",
      cost: { mana: "{R}", tap: true },
      targets: [{ kind: "any", label: "Cible : n'importe laquelle" }],
      resolve: ({ db, state, source, controller, targets }) => {
        const g = state.players[controller].goblinsEntered;
        const n = g?.turn === state.turn ? g.n : 0;
        if (targets[0] && n > 0) dealDamage(state, db, source ?? null, targets[0], n);
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);

// Howlsquad Heavy : démarrez vos moteurs ! (vitesse), célérité des Gobelins, jeton à chaque combat, mana à vitesse maximale.
defineCard("Howlsquad Heavy", {
  complete: true,
  statics: [
    {
      label: "Tes autres Gobelins ont la célérité",
      appliesTo: (db, state, me, o) => o.zone === "battlefield" && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && isGoblin(db, state, o),
      keywords: ["Haste"],
    },
  ],
  triggered: [
    {
      label: "Démarrez vos moteurs ! (vitesse 1 si tu n'en as pas)",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        if (!p.speed) {
          p.speed = 1;
          log(state, `${playerName(state, controller)} démarre ses moteurs : vitesse 1.`);
        }
      },
    },
    {
      label: "Début du combat : un jeton Gobelin 1/1 qui attaque ce combat si possible",
      event: "beginCombat",
      condition: (_db, state, me, e) => e.player === me.controller && isActive(state, me.controller),
      resolve: ({ state, controller }) => {
        for (const iid of make(state, controller, GOBLIN)) grantUntilEndOfTurn(state, iid, "Attacks each combat if able");
      },
    },
  ],
  // Vitesse maximale — {T} : {R} par Gobelin : game/lands.ts (manaOptions).
} as Parameters<typeof defineCard>[1]);

defineCard("Searslicer Goblin", {
  complete: true,
  triggered: [
    {
      label: "Raid : au début de ton étape de fin, si tu as attaqué ce tour-ci, un jeton Gobelin 1/1",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].attackCount?.turn === state.turn && (state.players[me.controller].attackCount?.n ?? 0) > 0,
      resolve: ({ state, controller }) => void make(state, controller, GOBLIN),
    },
  ],
});

defineCard("Enduring Courage", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature arrive : +2/+0 et célérité jusqu'à la fin du tour",
      event: "etb",
      condition: (db, state, me, e) => e.iid !== me.iid && yourCreatureEnters(db, state, me, e),
      resolve: ({ state, event }) => {
        if (!event.iid) return;
        pump(state, event.iid, 2, 0);
        grantUntilEndOfTurn(state, event.iid, "Haste");
      },
    },
    {
      label: "Meurt : revient comme enchantement (pas une créature)",
      event: "dies",
      condition: (_db, _s, me, e) => e.iid === me.iid && !e.snapshot?.enchantmentOnly,
      fromGraveyard: true,
      resolve: ({ db, state, event }) => {
        const iid = event.iid;
        if (!iid || state.cards[iid]?.zone !== "graveyard" || event.snapshot?.enchantmentOnly) return;
        moveCard(state, iid, "battlefield");
        const inst = state.cards[iid];
        inst.controller = inst.owner;
        inst.enchantmentOnly = true;
        applyEtbRules(db, state, iid, 0);
        log(state, `${inst.name} revient sur le champ de bataille : c'est un enchantement, plus une créature.`);
      },
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Brightstone Ritual", {
  targets: [],
  summary: "Ajoute {R} par Gobelin sur le champ de bataille.",
  resolve: ({ db, state, controller }) => {
    const n = allGoblins(db, state).length;
    state.players[controller].manaPool.R += n;
    log(state, `${playerName(state, controller)} ajoute ${n} mana rouge (Brightstone Ritual).`);
  },
});

spell("Burn at the Stake", {
  targets: [{ kind: "any", label: "Cible : n'importe laquelle" }],
  sacrificeAny: { label: "des créatures", tap: true, filter: (db, _s, i) => isCreature(cardData(db, i)) },
  summary: "Coût : engager autant de créatures dégagées que tu veux. 3 blessures par créature engagée, à n'importe quelle cible.",
  resolve: ({ db, state, item, targets }) => {
    const n = (item.data?.sacrificed as number | undefined) ?? 0;
    if (targets[0] && n > 0) dealDamage(state, db, spellSource(db, state, item), targets[0], 3 * n);
  },
});

spell("Goblin War Strike", {
  targets: [{ kind: "playerOrPlaneswalker", label: "Cible : un joueur ou planeswalker" }],
  summary: "Blessures égales au nombre de Gobelins que tu contrôles, à un joueur ou un planeswalker.",
  resolve: ({ db, state, controller, item, targets }) => {
    const n = goblinsOf(db, state, controller).length;
    if (targets[0] && n > 0) dealDamage(state, db, spellSource(db, state, item), targets[0], n);
  },
});

spell("Massive Raid", {
  targets: [{ kind: "any", label: "Cible : n'importe laquelle" }],
  summary: "Blessures égales au nombre de créatures que tu contrôles, à n'importe quelle cible.",
  resolve: ({ db, state, controller, item, targets }) => {
    const n = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).length;
    if (targets[0] && n > 0) dealDamage(state, db, spellSource(db, state, item), targets[0], n);
  },
});

spell("Goblin Negotiation", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "X blessures à une créature ; un jeton Gobelin 1/1 par blessure en excès.",
  resolve: ({ db, state, controller, item, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    // Blessures mortelles restantes avant l'effet.
    const lethal = Math.max(0, toughness(db, state, t) - t.damage);
    const before = state.events.length;
    dealDamage(state, db, spellSource(db, state, item), targets[0], item.x);
    // Blessures réellement infligées (après les effets de remplacement) : lues dans l'événement.
    const ev = state.events.slice(before).find((e) => e.kind === "damage" && e.target === t.iid);
    const dealt = ev?.amount ?? 0;
    const excess = Math.max(0, dealt - lethal);
    if (excess > 0) make(state, controller, GOBLIN, excess);
  },
});

// ───────────────────────── Enchantement et artefacts ─────────────────────────

defineCard("City on Fire", { complete: true, activated: [convoke] }); // blessures triplées : ops.ts (modifyDamage)

defineCard("Slate of Ancestry", {
  complete: true,
  replaceActivated: true,
  activated: [
    {
      label: "{4}, {T}, défausser ta main : piocher une carte par créature que tu contrôles",
      cost: { mana: "{4}", tap: true, discardHand: true },
      resolve: ({ db, state, controller }) => {
        const n = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).length;
        drawCards(state, controller, n);
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);

const stingFirstStrike = (db: CardDb, state: GameState, _me: CardInstance, o: CardInstance): string[] => {
  const cb = state.combat;
  if (!cb) return [];
  const goblinOrOrc = (iid: string) => {
    const c = state.cards[iid];
    return !!c && (hasCreatureType(db, state, c, "Goblin") || hasCreatureType(db, state, c, "Orc"));
  };
  const hit = cb.blocks.some((b) => (b.blocker === o.iid && goblinOrOrc(b.attacker)) || (b.attacker === o.iid && goblinOrOrc(b.blocker)));
  return hit ? ["First strike"] : [];
};
defineCard("Sting, the Glinting Dagger", {
  complete: true,
  statics: [
    { label: "Première frappe si elle bloque un Gobelin ou un Orque, ou est bloquée par l'un d'eux", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: stingFirstStrike },
  ],
  triggered: [
    {
      label: "Au début de chaque combat : dégage la créature équipée",
      event: "beginCombat",
      condition: (_db, _s, me) => !!me.attachedTo,
      resolve: ({ state, source }) => {
        const host = source?.attachedTo ? alive(state, source.attachedTo) : null;
        if (host?.tapped) {
          host.tapped = false;
          log(state, `${host.name} se dégage (Sting).`);
        }
      },
    },
  ],
});
