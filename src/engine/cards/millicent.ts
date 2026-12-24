// Cartes du deck « Millicent, Restless Revenant » (Esprits, bracket 3, Archidekt).
// Règles ajoutées au moteur : perturbation (mode « transformed » depuis le cimetière ; ops.ts exile la face arrière qui devrait
// aller au cimetière), protection contre les Vampires (characteristics.ts), flash pendant l'étape de fin adverse (Final-Word
// Phantom, game/costs.ts), Drumbellower (game/turns.ts), Faithbound Judge et Nimbus Maze (characteristics.ts, game/lands.ts),
// « ciblée pour la première fois ce tour » (events.ts), force du permanent sacrifié en coût (game/abilities.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type SpellScript, type TriggeredAbility, type StaticAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isPlaneswalker, isSorcery, power, subtypes } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn } from "../effects.ts";
import { castWithoutPaying, counterItem } from "../game.ts";
import { addCounters, drawCards, gainLife, log, mill, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState, StackItem } from "../types.ts";
import { alive, choose, delay, make, self, spell, targetCard } from "./lib/base.ts";
import { copyTokens } from "./lib/actions.ts";
import { convoke } from "./lib/keywords.ts";
import { counterUnlessPays, enterAsCopy, targetSpellItem } from "./lib/common.ts";
import { reanimate } from "./lib/zones.ts";

const SPIRIT = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, ["W"], ["Flying"]);
const SPIRIT4 = tokenDef("Spirit", "Token Creature — Spirit", 4, 4, ["W"], ["Flying"]);

// ───────────────────────── Aides ─────────────────────────

const isSpirit = (db: CardDb, state: GameState, c: CardInstance) => hasCreatureType(db, state, c, "Spirit");
const foes = (state: GameState, me: number) => state.players.filter((p) => !p.lost && isOpponent(state, me, p.id)).map((p) => p.id);
const creatureIds = (db: CardDb, state: GameState) => state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
const yesNo = (state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown> = {}) => ask(state, { kind: "yesNo", player, prompt, key, data });
const makeSpirit = (state: GameState, player: number, n = 1) => make(state, player, SPIRIT, n);

/** Des jetons créés engagés et attaquants : leur contrôleur choisit le joueur ou le planeswalker attaqué. */
function attackWith(db: CardDb, state: GameState, player: number, ids: string[]) {
  for (const iid of ids) if (state.cards[iid]) state.cards[iid].tapped = true;
  if (!ids.length || !state.combat) return;
  const spots: { defender: number; planeswalker?: string }[] = [];
  for (const d of foes(state, player)) {
    spots.push({ defender: d });
    for (const c of battlefieldOf(state, d)) if (isPlaneswalker(cardData(db, c))) spots.push({ defender: d, planeswalker: c.iid });
  }
  if (spots.length === 1) return pushAttackers(state, ids, spots[0]);
  if (spots.length) {
    const names = spots.map((s) => (s.planeswalker ? `${state.cards[s.planeswalker].name} (${playerName(state, s.defender)})` : playerName(state, s.defender)));
    ask(state, { kind: "chooseMode", player, prompt: "Les jetons arrivent attaquants : qui attaquent-ils ?", modes: names, key: "milAttack", data: { ids, spots } });
  }
}
function pushAttackers(state: GameState, ids: string[], spot: { defender: number; planeswalker?: string }) {
  if (!state.combat) return;
  for (const iid of ids) if (state.cards[iid]?.zone === "battlefield") state.combat.attacks.push({ attacker: iid, ...spot });
}
defineChoice("milAttack", (_db, state, _p, answer, data) => {
  const spot = (data.spots as { defender: number; planeswalker?: string }[])[answer.mode ?? 0];
  if (spot) pushAttackers(state, data.ids as string[], spot);
});

const otherSpirits: StaticAbility["appliesTo"] = (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && isSpirit(db, state, o);
const lord = (label: string): StaticAbility => ({ label, appliesTo: otherSpirits, power: 1, toughness: 1 });

/** Perturbation : lancée depuis le cimetière transformée (face arrière, une aura). */
function disturb(cost: string, kind: "creature" | "player"): SpellScript["alt"] {
  return [
    {
      key: "transformed",
      label: `Perturbation ${cost} (depuis le cimetière, transformée)`,
      cost,
      fromGraveyard: true,
      targets: [kind === "player" ? { kind: "player", label: "Cible : un joueur à enchanter" } : { kind: "creature", label: "Cible : une créature à enchanter" }],
    } as never,
  ];
}
const disturbed = (cost: string, kind: "creature" | "player"): SpellScript => ({ targets: [], summary: "", alt: disturb(cost, kind), resolve: () => {} });

// ───────────────────────── Commandant et créatures ─────────────────────────

const spiritCredit = (db: CardDb, state: GameState, e: { iid?: string; snapshot?: CardInstance }, me: CardInstance) => {
  if (e.iid === me.iid) return true;
  const c = e.snapshot ?? (e.iid ? state.cards[e.iid] : undefined);
  return !!c && me.zone === "battlefield" && c.controller === me.controller && !c.isToken && isSpirit(db, state, c) && isCreature(cardData(db, c));
};
const millicentToken: TriggeredAbility["resolve"] = ({ state, controller }) => void makeSpirit(state, controller);

defineCard("Millicent, Restless Revenant", {
  complete: true,
  selfReduction: (db, state, player) => battlefieldOf(state, player).filter((i) => isSpirit(db, state, i)).length,
  triggered: [
    { label: "Millicent ou un Esprit non-jeton à toi meurt : un Esprit 1/1 volant", event: "dies", fromGraveyard: true, condition: (db, state, me, e) => spiritCredit(db, state, e, me), resolve: millicentToken },
    { label: "Millicent ou un Esprit non-jeton à toi blesse un joueur : un Esprit 1/1 volant", event: "combatDamagePlayer", condition: (db, state, me, e) => spiritCredit(db, state, { iid: e.iid }, me), resolve: millicentToken },
  ],
});

defineCard("Ao, the Dawn Sky", {
  complete: true,
  triggered: [
    {
      label: "Ao meurt : choisis un effet",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Ao, the Dawn Sky", modes: ["Mettre en jeu des permanents parmi les sept du dessus (valeur de mana totale 4 au plus)", "Deux marqueurs +1/+1 sur chacune de tes créatures et véhicules"], key: "milAo", data: {} }),
    },
  ],
});
defineChoice("milAo", (db, state, player, answer) => {
  if (answer.mode === 1) {
    for (const c of battlefieldOf(state, player)) {
      const t = cardData(db, c);
      if (isCreature(t) || t.typeLine.includes("Vehicle")) addCounters(state, c.iid, "+1/+1", 2);
    }
    return;
  }
  const top = state.players[player].library.slice(0, 7);
  aoPick(db, state, player, top, 4);
});
function aoPick(db: CardDb, state: GameState, player: number, top: string[], left: number) {
  const ok = top.filter((i) => {
    const c = state.cards[i];
    if (c?.zone !== "library") return false;
    const t = cardData(db, c);
    return !isLand(t) && !isInstant(t) && !isSorcery(t) && t.cmc <= left;
  });
  if (!ok.length) return aoRest(state, player, top);
  choose(state, player, `Ao : un permanent non-terrain à mettre en jeu (valeur de mana ${left} au plus, ou aucun).`, ok, 0, 1, "milAoPick", { top, left });
}
defineChoice("milAoPick", (db, state, player, answer, data) => {
  const top = data.top as string[];
  const iid = answer.iids?.[0];
  if (!iid) return aoRest(state, player, top);
  const cmc = cardData(db, state.cards[iid]).cmc;
  reanimate(db, state, iid, player);
  aoPick(db, state, player, top.filter((i) => i !== iid), (data.left as number) - cmc);
});
function aoRest(state: GameState, player: number, top: string[]) {
  const lib = state.players[player].library;
  const rest = top.filter((i) => lib.includes(i));
  for (const i of rest) lib.splice(lib.indexOf(i), 1);
  shuffle(state, rest); // au-dessous, dans un ordre aléatoire
  lib.push(...rest);
}

defineCard("Clarion Spirit", {
  complete: true,
  triggered: [
    { label: "Deuxième sort du tour : un Esprit 1/1 volant", event: "cast", condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].spellsCast === 2, resolve: millicentToken },
  ],
});

defineCard("Curiosity Crafter", {
  complete: true, // « pas de taille de main maximale » : reconnu par le moteur
  triggered: [
    {
      label: "Un jeton de créature à toi blesse un joueur : piocher une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = e.snapshot ?? (e.iid ? state.cards[e.iid] : undefined);
        return !!c && !!c.isToken && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Dorothea, Vengeful Victim // Dorothea's Retribution", {
  complete: true,
  spell: disturbed("{1}{W}{U}", "creature"),
  triggered: (["attacks", "blocks"] as const).map(
    (event): TriggeredAbility => ({
      label: "Dorothea attaque ou bloque : la sacrifier à la fin du combat",
      event,
      condition: self,
      resolve: ({ state, source }) => void (source && alive(state, source.iid) && source.grants.push("SacrificeAtEndOfCombat")),
    }),
  ),
});
defineCard("Dorothea's Retribution", {
  complete: true,
  statics: [
    {
      label: "Quand elle attaque : un Esprit 4/4 volant engagé et attaquant, sacrifié à la fin du combat",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      triggered: [
        {
          label: "La créature enchantée attaque : un Esprit 4/4 volant attaquant",
          event: "attacks",
          condition: self,
          resolve: ({ db, state, controller }) => {
            const ids = make(state, controller, SPIRIT4, 1);
            for (const i of ids) state.cards[i].grants.push("SacrificeAtEndOfCombat");
            attackWith(db, state, controller, ids);
          },
        },
      ],
    },
  ],
});

defineCard("Dreamshackle Geist", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : engager une créature, ou l'empêcher de se dégager",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Dreamshackle Geist", modes: ["Engager une créature ciblée", "La créature ciblée ne se dégage pas à la prochaine étape de dégagement", "Aucun"], key: "milGeist", data: {} }),
    },
  ],
});
defineChoice("milGeist", (db, state, player, answer) => {
  const mode = answer.mode ?? 2;
  if (mode > 1) return;
  const all = creatureIds(db, state).sort((a, b) => Number(state.cards[a].controller === player) - Number(state.cards[b].controller === player));
  if (all.length) choose(state, player, mode === 0 ? "Quelle créature engager ?" : "Quelle créature ne se dégagera pas ?", all, 0, 1, "milGeistPick", { mode });
});
defineChoice("milGeistPick", (_db, state, _p, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  if (data.mode === 0) c.tapped = true;
  else c.frozen = true;
  log(state, `Dreamshackle Geist : ${c.name} ${data.mode === 0 ? "est engagée" : "ne se dégagera pas la prochaine fois"}.`);
});

defineCard("Drogskol Reaver", {
  complete: true,
  triggered: [{ label: "Tu gagnes des PV : piocher une carte", event: "lifeGained", condition: (_db, _s, me, e) => e.player === me.controller, resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
});

defineCard("Drumbellower", { complete: true }); // dans le moteur (étape de dégagement)

defineCard("Elesh Norn, Grand Cenobite", {
  complete: true,
  statics: [{ label: "Les créatures de tes adversaires gagnent -2/-2", appliesTo: (db, state, me, o) => isOpponent(state, me.controller, o.controller) && isCreature(cardData(db, o)), power: -2, toughness: -2 }],
});

/** Évite une récursion : « les autres créatures avec le vol » lit les effets continus de la créature regardée. */
let eagleBusy = false;
defineCard("Empyrean Eagle", {
  complete: true,
  statics: [
    {
      label: "Tes autres créatures avec le vol : +1/+1",
      appliesTo: (db, state, me, o) => {
        if (eagleBusy || o.iid === me.iid || o.controller !== me.controller || !isCreature(cardData(db, o))) return false;
        eagleBusy = true;
        try {
          return hasKeyword(db, state, o, "Flying");
        } finally {
          eagleBusy = false;
        }
      },
      power: 1,
      toughness: 1,
    },
  ],
});

spell(
  "Everything Comes to Dust",
  {
    targets: [],
    summary: "Exiler les créatures (sauf celles qui partagent un type avec une créature ayant convoqué), les artefacts et les enchantements.",
    resolve: ({ db, state, source }) => {
      const helpers = (source?.convoked?.turn === state.turn ? source.convoked.iids : []).map((i) => state.cards[i]).filter(Boolean);
      if (source) delete state.cards[source.iid]?.convoked;
      const changeling = helpers.some((h) => cardData(db, h).keywords.includes("Changeling"));
      const types = [...new Set(helpers.flatMap((h) => subtypes(cardData(db, h))))];
      const spared = (c: CardInstance) => {
        if (!helpers.length) return false;
        if (changeling) return cardData(db, c).keywords.includes("Changeling") || subtypes(cardData(db, c)).length > 0;
        return types.some((t) => hasCreatureType(db, state, c, t));
      };
      const gone = state.battlefield.filter((i) => {
        const c = state.cards[i];
        const t = cardData(db, c);
        return isArtifact(t) || isEnchantment(t) || (isCreature(t) && !spared(c));
      });
      for (const i of gone) moveCard(state, i, "exile");
    },
  },
  { activated: [convoke] },
);

defineCard("Faithbound Judge // Sinner's Judgment", {
  complete: true, // « peut attaquer » : characteristics.ts (ignoresDefender)
  spell: disturbed("{5}{W}{W}", "player"),
  triggered: [
    {
      label: "Entretien : un marqueur de jugement (s'il en a deux ou moins)",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && (me.counters.judgment ?? 0) <= 2,
      resolve: ({ state, source }) => {
        const c = source && alive(state, source.iid);
        if (c && (c.counters.judgment ?? 0) <= 2) addCounters(state, c.iid, "judgment", 1, true);
      },
    },
  ],
});
defineCard("Sinner's Judgment", {
  complete: true,
  spell: {
    targets: [{ kind: "player", label: "Cible : un joueur à enchanter" }],
    summary: "Enchanter un joueur : à trois marqueurs de jugement, il perd la partie.",
    resolve: ({ state, item, targets }) => {
      const t = targets[0];
      const aura = item.iid ? state.cards[item.iid] : undefined;
      if (!aura || aura.zone !== "battlefield" || t?.kind !== "player") return;
      aura.enchantedPlayer = t.player;
      log(state, `${aura.name} enchante ${playerName(state, t.player)}.`);
    },
  },
  triggered: [
    {
      label: "Entretien : un marqueur de jugement ; à trois, le joueur enchanté perd la partie",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source }) => {
        const c = source && alive(state, source.iid);
        if (!c || c.enchantedPlayer === undefined) return;
        addCounters(state, c.iid, "judgment", 1, true);
        if ((c.counters.judgment ?? 0) >= 3) {
          state.players[c.enchantedPlayer].lostReason = "Sinner's Judgment a trois marqueurs de jugement";
        }
      },
    },
  ],
});

defineCard("Final-Word Phantom", { complete: true }); // dans le moteur (canCastNow)

defineCard("Kairi, the Swirling Sky", {
  complete: true,
  triggered: [
    {
      label: "Kairi meurt : choisis un effet",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Kairi, the Swirling Sky", modes: ["Renvoyer des permanents non-terrain (valeur de mana totale 6 au plus)", "Meuler six cartes puis reprendre deux éphémères ou rituels"], key: "milKairi", data: {} }),
    },
  ],
});
defineChoice("milKairi", (db, state, player, answer) => {
  if (answer.mode === 1) {
    mill(state, player, 6);
    const ok = state.players[player].graveyard.filter((i) => isInstant(cardData(db, state.cards[i])) || isSorcery(cardData(db, state.cards[i])));
    if (ok.length) choose(state, player, "Kairi : jusqu'à deux éphémères ou rituels à reprendre en main.", ok, 0, 2, "milKairiBack");
    return;
  }
  kairiPick(db, state, player, 6);
});
function kairiPick(db: CardDb, state: GameState, player: number, left: number) {
  const ok = state.battlefield.filter((i) => {
    const t = cardData(db, state.cards[i]);
    return !isLand(t) && t.cmc <= left;
  });
  ok.sort((a, b) => Number(state.cards[a].controller === player) - Number(state.cards[b].controller === player));
  if (ok.length) choose(state, player, `Kairi : un permanent non-terrain à renvoyer (valeur de mana ${left} au plus, ou aucun).`, ok, 0, 1, "milKairiBounce", { left });
}
defineChoice("milKairiBounce", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || !alive(state, iid)) return;
  const cmc = cardData(db, state.cards[iid]).cmc;
  moveCard(state, iid, "hand");
  kairiPick(db, state, player, (data.left as number) - cmc);
});
defineChoice("milKairiBack", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
});

defineCard("Kami of False Hope", {
  complete: true,
  activated: [
    {
      label: "Sacrifier : prévenir toutes les blessures de combat ce tour-ci",
      cost: { sacrificeSelf: true },
      resolve: ({ state }) => {
        state.combatFog = state.turn;
        log(state, "Toutes les blessures de combat sont prévenues ce tour-ci.");
      },
    },
  ],
});

defineCard("Katilda, Dawnhart Martyr // Katilda's Rising Dawn", {
  complete: true, // protection contre les Vampires : characteristics.ts
  spell: disturbed("{3}{W}{W}", "creature"),
  statics: [{ label: "Force et endurance : tes Esprits et enchantements", appliesTo: (_db, _s, me, o) => me.iid === o.iid, power: (db, state, me) => katilda(db, state, me.controller), toughness: (db, state, me) => katilda(db, state, me.controller) }],
});
function katilda(db: CardDb, state: GameState, player: number): number {
  return battlefieldOf(state, player).filter((c) => isEnchantment(cardData(db, c)) || isSpirit(db, state, c)).length;
}
defineCard("Katilda's Rising Dawn", {
  complete: true,
  statics: [
    {
      label: "Vol, lien de vie, protection contre les Vampires, +X/+X",
      appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid,
      power: (db, state, me) => katilda(db, state, me.controller),
      toughness: (db, state, me) => katilda(db, state, me.controller),
      keywords: ["Flying", "Lifelink", "Protection from Vampires"],
    },
  ],
});

defineCard("Keiga, the Tide Star", {
  complete: true,
  triggered: [
    {
      label: "Keiga meurt : prendre le contrôle d'une créature",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature à voler" }],
      resolve: ({ state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c || c.controller === controller) return;
        c.controller = controller;
        c.sick = true;
        delete c.controlSource;
        log(state, `${playerName(state, controller)} prend le contrôle de ${c.name}.`);
      },
    },
  ],
});

defineCard("Kira, Great Glass-Spinner", {
  complete: true,
  statics: [
    {
      label: "Contrecarre le premier sort ou capacité du tour qui cible la créature",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && isCreature(cardData(db, o)),
      triggered: [
        {
          label: "Ciblée pour la première fois ce tour : contrecarrer",
          event: "targeted",
          condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
          resolve: ({ db, state, event }) => {
            const item = state.stack.find((s: StackItem) => s.id === event.item);
            if (item) counterItem(db, state, item);
          },
        },
      ],
    },
  ],
});

defineCard("Mausoleum Wanderer", {
  complete: true,
  triggered: [
    {
      label: "Un autre Esprit à toi arrive : +1/+1 jusqu'à la fin du tour",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && e.iid !== me.iid && state.cards[e.iid]?.controller === me.controller && isSpirit(db, state, state.cards[e.iid]),
      resolve: ({ state, source }) => {
        const c = source && alive(state, source.iid);
        if (c) c.boost = [c.boost[0] + 1, c.boost[1] + 1];
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier : contrecarrer un éphémère ou un rituel sauf paiement de {X} (sa force)",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "spell", label: "Cible : un sort d'éphémère ou de rituel", where: (state, db, iid) => isInstant(cardData(db, state.cards[iid])) || isSorcery(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets, item }) => counterUnlessPays(state, targetSpellItem(state, targets[0]), `{${Math.max(0, (item.data?.selfPower as number | undefined) ?? 0)}}`, "Mausoleum Wanderer"),
    },
  ],
});

defineCard("Mirrorhall Mimic // Ghastly Mimicry", {
  complete: true,
  spell: {
    ...enterAsCopy("Mirrorhall Mimic", {
      filter: () => true,
      prompt: "Mirrorhall Mimic : arriver comme copie de quelle créature (ou aucune) ?",
      summary: "Peut arriver comme copie d'une créature (Esprit en plus).",
      modify: (card) => {
        if (!subtypes(card).includes("Spirit")) card.typeLine = card.typeLine.includes("—") ? `${card.typeLine} Spirit` : `${card.typeLine} — Spirit`;
      },
    }),
    alt: disturb("{3}{U}{U}", "creature"),
  },
});
defineCard("Ghastly Mimicry", {
  complete: true,
  triggered: [
    {
      label: "Entretien : un jeton copie de la créature enchantée (Esprit en plus)",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        const host = alive(state, source?.attachedTo);
        if (!host) return;
        for (const iid of copyTokens(db, state, controller, host, 1)) {
          const tok = state.cards[iid]?.token;
          if (tok && !subtypes(tok).includes("Spirit")) state.cards[iid].token = { ...tok, typeLine: tok.typeLine.includes("—") ? `${tok.typeLine} Spirit` : `${tok.typeLine} — Spirit` };
        }
      },
    },
  ],
});

defineCard("Patrician Geist", {
  complete: true,
  statics: [lord("Autres Esprits : +1/+1")],
  costReductions: [{ label: "Sorts lancés depuis ton cimetière : {1} de moins", amount: (_db, _s, me, spell) => (spell.owner === me.controller && (spell.zone === "graveyard" || (spell.zone === "stack" && spell.castFrom === "graveyard")) ? 1 : 0) }],
});
defineCard("Supreme Phantom", { complete: true, statics: [lord("Autres Esprits : +1/+1")] });

defineCard("Rattlechains", {
  complete: true,
  statics: [{ label: "Sorts d'Esprit : flash", appliesTo: (db, state, me, o) => o.owner === me.controller && o.zone !== "battlefield" && isSpirit(db, state, o), flash: true }],
  triggered: [
    {
      label: "Arrive : un Esprit ciblé acquiert la défense talismanique",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : un Esprit", where: (state, db, iid) => isSpirit(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) grantUntilEndOfTurn(state, c.iid, "Hexproof");
      },
    },
  ],
});

defineCard("Spell Queller", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exiler un sort de valeur de mana 4 ou moins",
      event: "etb",
      condition: self,
      targets: [
        {
          kind: "spell",
          label: "Cible : un sort de valeur de mana 4 ou moins",
          where: (state, db, iid) => {
            const c = state.cards[iid];
            const item = state.stack.find((s) => s.iid === iid && !s.ability);
            const xs = cardData(db, c).manaCost.split("{X}").length - 1;
            return !!item && cardData(db, c).cmc + xs * item.x <= 4;
          },
        },
      ],
      resolve: ({ state, source, targets }) => {
        const item = targetSpellItem(state, targets[0]);
        if (!item) return;
        state.stack = state.stack.filter((s) => s !== item);
        const c = item.iid ? state.cards[item.iid] : undefined;
        if (!c) return;
        moveCard(state, c.iid, "exile");
        const queller = source && alive(state, source.iid);
        if (queller) queller.linked = [...(queller.linked ?? []), c.iid];
        // Déjà parti avant de résoudre : la carte reste en exil (règle des capacités d'arrivée et de départ).
        log(state, `Spell Queller exile ${c.name}.`);
      },
    },
    {
      label: "Quitte le champ de bataille : le propriétaire peut lancer la carte exilée",
      event: "leaves",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && !!e.snapshot?.linked?.length,
      resolve: ({ state, event }) => {
        for (const iid of event.snapshot?.linked ?? []) {
          const c = state.cards[iid];
          if (c?.zone === "exile") yesNo(state, c.owner, `Spell Queller part : lancer ${c.name} sans payer son coût de mana ?`, "milQueller", { iid });
        }
      },
    },
  ],
});
defineChoice("milQueller", (db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (answer.yes && c?.zone === "exile") castWithoutPaying(db, state, player, c.iid);
});

defineCard("Staff of the Storyteller", {
  complete: true,
  triggered: [
    { label: "Arrive : un Esprit 1/1 volant", event: "etb", condition: self, resolve: millicentToken },
    {
      label: "Tu crées des jetons de créature : un marqueur d'histoire",
      event: "tokensCreated",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iids?.some((i) => state.cards[i] && isCreature(cardData(db, state.cards[i]))),
      resolve: ({ state, source }) => void (source && alive(state, source.iid) && addCounters(state, source.iid, "story", 1, true)),
    },
  ],
  activated: [{ label: "{W}, {T}, retirer un marqueur d'histoire : piocher une carte", cost: { mana: "{W}", tap: true, removeCounters: { kind: "story", n: 1 } }, resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
});

defineCard("Wall of Reverence", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : tu peux gagner des PV égaux à la force d'une de tes créatures",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && alive(state, iid)) yesNo(state, controller, `Wall of Reverence : gagner des PV égaux à la force de ${state.cards[iid].name} ?`, "milWall", { iid });
      },
    },
  ],
});
defineChoice("milWall", (db, state, player, answer, data) => {
  const c = alive(state, data.iid as string);
  if (answer.yes && c) gainLife(state, player, Math.max(0, power(db, state, c)));
});

// ───────────────────────── Terrains et équipements ─────────────────────────

defineCard("Accursed Duneyard", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : régénérer une Ombre, un Squelette, un Spectre, un Esprit, un Vampire, un Spectral ou un Zombie",
      cost: { mana: "{2}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature de ces types", where: (state, db, iid) => ["Shade", "Skeleton", "Specter", "Spirit", "Vampire", "Wraith", "Zombie"].some((t) => hasCreatureType(db, state, state.cards[iid], t)) }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) c.regen = (c.regen ?? 0) + 1;
      },
    },
  ],
});

defineCard("Nimbus Maze", { complete: true }); // dans le moteur (game/lands.ts)
defineCard("Port Town", { complete: true, etb: { reveal: ["Plains", "Island"] } });

defineCard("Andúril, Flame of the West", {
  complete: true,
  triggered: [
    {
      label: "La créature équipée attaque : deux Esprits 1/1 volants engagés (attaquants si elle est légendaire)",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ db, state, controller, source, event }) => {
        const host = state.cards[event.iid ?? source?.attachedTo ?? ""];
        const ids = make(state, controller, SPIRIT, 2);
        if (host && isLegendary(cardData(db, host))) attackWith(db, state, controller, ids);
        else for (const i of ids) state.cards[i].tapped = true;
      },
    },
  ],
});
