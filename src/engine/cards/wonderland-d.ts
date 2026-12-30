// Deck Wonderland (mono-rouge chaos), groupe D : copie de sorts et changement de cible.
// Dualcaster Mage, Flare of Duplication, Chef's Kiss, Redirect Lightning, Bolt Bend, Panoptic Mirror.
import type { Card, CardDb } from "../../shared/cards.ts";
import { lookupCard } from "../../shared/cards.ts";
import { defineCard, defineChoice, type EffectCtx, type TriggeredAbility } from "../cardScripts.ts";
import { cardData, isCreature, isInstant, isSorcery, power as powerOf, battlefieldOf } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { copySpell, offerNewTargets } from "../game.ts";
import { findAlt } from "../game/costs.ts";
import { describeTarget, log, moveCard, playerName, random } from "../ops.ts";
import { possibleTargets } from "../targets.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, StackItem, Target } from "../types.ts";
import { castCardCopy } from "./lib/actions.ts";
import { alive, choose, spell, targetCard } from "./lib/base.ts";
import { changeTarget, itemSpecs } from "./lib/stack.ts";

const isIS = (c: Card) => isInstant(c) || isSorcery(c);
const instantOrSorcerySpell: TargetSpec = {
  kind: "spell",
  label: "Cible : un sort d'éphémère ou de rituel",
  where: (state, db, iid) => {
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    return !!item && isIS(cardData(db, state.cards[iid]));
  },
};

/** Copie le sort ciblé (toujours sur la pile), puis propose de nouvelles cibles. */
function copyTarget(db: CardDb, state: GameState, player: number, t: Target | undefined) {
  const iid = targetCard(t);
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  if (!item) return;
  offerNewTargets(db, state, player, [copySpell(state, item, player).id]);
}

// ───────────────────────── Dualcaster Mage ─────────────────────────

defineCard("Dualcaster Mage", {
  complete: true, // flash : moteur
  triggered: [
    {
      label: "Arrive : copie un sort d'éphémère ou de rituel ciblé (nouvelles cibles possibles)",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      targets: [instantOrSorcerySpell],
      resolve: ({ db, state, controller, targets }) => copyTarget(db, state, controller, targets[0]),
    } satisfies TriggeredAbility,
  ],
});

// ───────────────────────── Flare of Duplication ─────────────────────────

spell("Flare of Duplication", {
  targets: [instantOrSorcerySpell],
  summary: "Tu peux sacrifier une créature rouge non-jeton au lieu de payer son coût de mana. Copie un sort d'éphémère ou de rituel (nouvelles cibles possibles).",
  alt: [
    {
      key: "flare",
      label: "Sacrifier une créature rouge non-jeton au lieu de payer",
      cost: "",
      targets: [instantOrSorcerySpell],
      instant: true,
      additional: { label: "une créature rouge non-jeton à sacrifier", zone: "battlefield", filter: (db, _s, inst) => !inst.isToken && isCreature(cardData(db, inst)) && cardData(db, inst).colors.includes("R") },
      resolve: ({ db, state, controller, targets }) => copyTarget(db, state, controller, targets[0]),
    },
  ],
  resolve: ({ db, state, controller, targets }) => copyTarget(db, state, controller, targets[0]),
});

// ───────────────────────── Redirect Lightning / Bolt Bend ─────────────────────────

/** « Changez la cible d'un sort ou d'une capacité à cible unique » (choisi à la résolution). */
function redirect({ db, state, controller, item }: EffectCtx) {
  const options = state.stack.filter((s) => s.id !== item.id && s.targets.length === 1 && itemSpecs(db, state, s).length === 1);
  if (!options.length) {
    log(state, `${item.name} : aucun sort ni capacité à cible unique.`);
    return;
  }
  ask(state, { kind: "chooseMode", player: controller, prompt: `${item.name} : de quel sort ou capacité changer la cible ?`, modes: options.map((s) => s.label), key: "wdRedirect", data: { ids: options.map((s) => s.id) } });
}
defineChoice("wdRedirect", (db, state, player, answer, data) => {
  const item = state.stack.find((s) => s.id === (data.ids as string[])[answer.mode ?? 0]);
  if (item) changeTarget(db, state, player, item);
});

spell("Redirect Lightning", {
  targets: [],
  summary: "Coût supplémentaire : payer 5 PV ou {2}. Change la cible d'un sort ou d'une capacité à cible unique.",
  baseCost: "{2}{R}",
  alt: [{ key: "life", label: "Payer 5 PV au lieu de {2}", cost: "{R}", life: 5, targets: [], instant: true, resolve: redirect }],
  resolve: redirect,
});

spell(
  "Bolt Bend",
  { targets: [], summary: "Coûte {3} de moins si tu contrôles une créature de force 4 ou plus. Change la cible d'un sort ou d'une capacité à cible unique.", resolve: redirect },
  { selfReduction: (db, state, player) => (battlefieldOf(state, player).some((i) => isCreature(cardData(db, i)) && powerOf(db, state, i) >= 4) ? 3 : 0) },
);

// ───────────────────────── Chef's Kiss ─────────────────────────

/** Sort qui ne cible qu'un seul permanent ou joueur. */
const singleTargetSpell: TargetSpec = {
  kind: "spell",
  label: "Cible : un sort qui ne cible qu'un seul permanent ou joueur",
  where: (state, _db, iid) => {
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    const t = item?.targets;
    if (!item || !t || t.length !== 1) return false;
    return t[0].kind === "player" || state.cards[t[0].iid]?.zone === "battlefield";
  },
};

function specsOf(db: CardDb, state: GameState, item: StackItem): TargetSpec[] {
  if (item.ability || item.iid) return itemSpecs(db, state, item);
  const card = lookupCard(db, item.name);
  const alt = card ? findAlt(db, card, item.data?.castMode as string | undefined) : undefined;
  return alt ? alt.targets : itemSpecs(db, state, item);
}

/** Nouvelle cible au hasard, ni le contrôleur ni un de ses permanents. */
function randomRetarget(db: CardDb, state: GameState, me: number, item: StackItem) {
  const spec = specsOf(db, state, item)[0];
  if (!spec) return;
  const options = possibleTargets(state, db, spec, me, item.source ?? item.iid).filter((t) => (t.kind === "player" ? t.player !== me : state.cards[t.iid]?.controller !== me));
  if (!options.length) {
    log(state, `Chef's Kiss : aucune nouvelle cible possible pour ${item.name}, la cible ne change pas.`);
    return;
  }
  const t = options[Math.floor(random(state) * options.length)];
  item.targets = [t];
  item.label = `${item.label.replace(/ → .*$/, "")} → ${describeTarget(state, t)}`;
  state.events.push(t.kind === "card" ? { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id } : { kind: "targeted", player: t.player, controller: item.controller, item: item.id });
  log(state, `Chef's Kiss : ${item.label} (au hasard).`);
}

spell("Chef's Kiss", {
  targets: [singleTargetSpell],
  summary: "Prends le contrôle d'un sort qui ne cible qu'un seul permanent ou joueur, copie-le, puis choisis au hasard de nouvelles cibles pour le sort et la copie (jamais toi ni tes permanents).",
  resolve: ({ db, state, controller, targets }) => {
    const iid = targetCard(targets[0]);
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    if (!item) return;
    item.controller = controller;
    const card = state.cards[item.iid!];
    if (card) card.controller = controller;
    log(state, `${playerName(state, controller)} prend le contrôle de ${item.name}.`);
    const copy = copySpell(state, item, controller);
    randomRetarget(db, state, controller, item);
    randomRetarget(db, state, controller, copy);
  },
});

// ───────────────────────── Panoptic Mirror ─────────────────────────

defineCard("Panoptic Mirror", {
  complete: true,
  activated: [
    {
      label: "Empreinte — {X}, {T} : exiler un éphémère ou un rituel de valeur de mana X de ta main",
      cost: { mana: "{X}", tap: true },
      resolve: ({ db, state, controller, source, item }) => {
        if (!source) return;
        const x = item.x ?? 0;
        const options = state.players[controller].hand.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isIS(c) && c.cmc === x;
        });
        choose(state, controller, `Panoptic Mirror : exiler un éphémère ou un rituel de valeur de mana ${x} de ta main ? (facultatif)`, options, 0, 1, "wdMirrorExile", { src: source.iid });
      },
    },
  ],
  triggered: [
    {
      label: "Début de ton entretien : tu peux copier une carte exilée avec lui et lancer la copie sans payer son coût",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const options = (source?.linked ?? []).filter((i) => state.cards[i]?.zone === "exile");
        if (!source || !options.length) return;
        choose(state, controller, "Panoptic Mirror : copier une carte exilée avec lui et la lancer sans payer son coût ? (facultatif)", options, 0, 1, "wdMirrorCopy", { src: source.iid });
      },
    },
  ],
});
defineChoice("wdMirrorExile", (_db, state, _p, answer, data) => {
  const iid = answer.iids?.[0];
  const src = alive(state, data.src as string);
  if (!iid || !src || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "exile");
  src.linked = [...(src.linked ?? []), iid];
  log(state, `${state.cards[iid].name} est exilée avec Panoptic Mirror.`);
});
defineChoice("wdMirrorCopy", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  const card: CardInstance | undefined = iid ? state.cards[iid] : undefined;
  if (card) castCardCopy(db, state, player, card.name);
});
