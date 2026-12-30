// Deck Wonderland (mono-rouge chaos), groupe C : cartes qui récompensent les sorts lancés depuis une zone autre que la main.
// Dans le moteur : CardInstance.castFrom (game/stack.ts), Player.exileCast (premier sort lancé depuis l'exil ce tour-ci),
// données de pile copyHaste / copySacEnd (la copie d'un sort de permanent devient un jeton hâtif sacrifié à la fin du tour),
// règle des légendes ignorée pour les Araignées avec Spider-Verse (game/stateBased.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { cardData, isCreature, isPermanentCard } from "../characteristics.ts";
import { pump } from "../effects.ts";
import { askYesNo, copySpell, offerNewTargets } from "../game.ts";
import { dealDamage, log, playerName, tokenDef } from "../ops.ts";
import type { GameState } from "../types.ts";
import { cascade } from "./sliver.ts";
import { make, self } from "./lib/index.ts";

type Cond = TriggeredAbility["condition"];

const ALIEN_WARRIOR = tokenDef("Alien Warrior", "Token Creature — Alien Warrior", 2, 2, ["R"]);

/** Valeur de mana d'un sort sur la pile (le X compte pour la valeur choisie). */
function spellValue(db: CardDb, state: GameState, iid: string | undefined): number {
  const inst = iid ? state.cards[iid] : undefined;
  if (!inst) return 0;
  const card = cardData(db, inst);
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  const xs = (card.manaCost.split(" // ")[0].match(/\{X\}/g) ?? []).length;
  return card.cmc + xs * (item?.x ?? 0);
}

/** « Quand vous lancez un sort depuis n'importe où sauf votre main » / depuis l'exil. */
const youCastFrom = (zone: "exile" | "notHand"): Cond => (_db, state, me, e) => {
  const s = e.iid ? state.cards[e.iid] : undefined;
  if (!s || e.player !== me.controller || s.zone !== "stack") return false;
  return zone === "exile" ? s.castFrom === "exile" : !!s.castFrom && s.castFrom !== "hand";
};

// ───────────────────────── Wild-Magic Sorcerer ─────────────────────────

defineCard("Wild-Magic Sorcerer", {
  complete: true,
  triggered: [
    {
      label: "Le premier sort lancé depuis l'exil ce tour-ci a la cascade",
      event: "cast",
      condition: (db, state, me, e) => youCastFrom("exile")(db, state, me, e) && state.players[me.controller].exileCast?.turn === state.turn && state.players[me.controller].exileCast?.n === 1,
      resolve: ({ db, state, controller, event }) => {
        if (!event.iid || !state.cards[event.iid]) return;
        cascade(db, state, controller, cardData(db, state.cards[event.iid]).cmc);
      },
    },
  ],
});

// ───────────────────────── Nalfeshnee ─────────────────────────

/** Copie le sort d'une pile ; une copie de sort de permanent gagne la célérité (et, si demandé, est sacrifiée à la fin du tour). */
function copyCastSpell(db: CardDb, state: GameState, controller: number, iid: string | undefined, sacrificeAtEnd: boolean) {
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  if (!item || !iid) return;
  const copy = copySpell(state, item, controller);
  const card = cardData(db, state.cards[iid]);
  if (isPermanentCard(card)) copy.data = { ...copy.data, copyHaste: true, ...(sacrificeAtEnd ? { copySacEnd: true } : {}) };
  offerNewTargets(db, state, controller, [copy.id]);
}

defineCard("Nalfeshnee", {
  complete: true,
  triggered: [
    {
      label: "Copier ce sort lancé depuis l'exil (une copie de permanent a la célérité et est sacrifiée à la fin du tour)",
      event: "cast",
      condition: youCastFrom("exile"),
      resolve: ({ db, state, controller, event }) => copyCastSpell(db, state, controller, event.iid, true),
    },
  ],
});

// ───────────────────────── Keeper of Secrets ─────────────────────────

defineCard("Keeper of Secrets", {
  complete: true, // initiative et célérité : moteur
  triggered: [
    {
      label: "Symphonie de douleur : blessures égales à la valeur de mana du sort à un adversaire",
      event: "cast",
      condition: youCastFrom("notHand"),
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, source, targets, event }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        dealDamage(state, db, source ?? null, t, spellValue(db, state, event.iid));
      },
    },
  ],
});

// ───────────────────────── Passionate Archaeologist ─────────────────────────

defineCard("Passionate Archaeologist", {
  complete: true,
  statics: [
    {
      label: "Tes créatures commandants ont : quand tu lances un sort depuis l'exil, elle inflige des blessures égales à sa valeur de mana à un adversaire",
      appliesTo: (db, _s, me, o) => o.isCommander && o.owner === me.controller && isCreature(cardData(db, o)),
      triggered: [
        {
          label: "Sort lancé depuis l'exil : blessures égales à sa valeur de mana à un adversaire",
          event: "cast",
          condition: youCastFrom("exile"),
          targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
          resolve: ({ db, state, source, targets, event }) => {
            const t = targets[0];
            if (t?.kind !== "player") return;
            dealDamage(state, db, source ?? null, t, spellValue(db, state, event.iid));
          },
        },
      ],
    },
  ],
});

// ───────────────────────── Iraxxa, Empress of Mars ─────────────────────────

defineCard("Iraxxa, Empress of Mars", {
  complete: true, // piétinement : moteur
  triggered: [
    {
      label: "Cri de guerre : chaque autre créature attaquante gagne +1/+0 jusqu'à la fin du tour",
      event: "attacks",
      condition: self,
      resolve: ({ state, source }) => {
        for (const a of state.combat?.attacks ?? []) {
          if (a.attacker !== source?.iid && state.cards[a.attacker]?.zone === "battlefield") pump(state, a.attacker, 1, 0);
        }
      },
    },
    {
      label: "Paradoxe : créer un Guerrier extraterrestre 2/2 rouge",
      event: "cast",
      condition: youCastFrom("notHand"),
      resolve: ({ state, controller }) => void make(state, controller, ALIEN_WARRIOR),
    },
  ],
});

// ───────────────────────── Spider-Verse ─────────────────────────

defineCard("Spider-Verse", {
  complete: true, // règle des légendes ignorée pour les Araignées : game/stateBased.ts
  triggered: [
    {
      label: "Copier ce sort lancé hors de ta main (une fois par tour ; une copie de permanent a la célérité)",
      event: "cast",
      condition: youCastFrom("notHand"),
      resolve: ({ state, controller, event }) => {
        const p = state.players[controller];
        if (p.spiderTurn === state.turn || !event.iid || !state.cards[event.iid]) return;
        askYesNo(state, controller, `Spider-Verse : copier ${state.cards[event.iid].name} ?`, "wlSpiderCopy", { iid: event.iid });
      },
    },
  ],
});
defineChoice("wlSpiderCopy", (db, state, player, answer, data) => {
  const p = state.players[player];
  if (!answer.yes || p.spiderTurn === state.turn) return;
  p.spiderTurn = state.turn;
  log(state, `${playerName(state, player)} : Spider-Verse copie le sort.`);
  copyCastSpell(db, state, player, data.iid as string, false);
});
