// Bibliothèque commune : terrains particuliers (filtres de mana, karoos, terrains « Thriving »).
import { defineCard, defineChoice, type ActivatedAbility } from "../../cardScripts.ts";
import { battlefieldOf, cardData, isLand } from "../../characteristics.ts";
import { ask } from "../../effects.ts";
import { moveCard } from "../../ops.ts";
import type { ManaColor } from "../../types.ts";
import { alive } from "./base.ts";
import { choose, self } from "./base.ts";

/** Signets et terrains « {1}, {T} : Ajoutez {W}{U} ». */
export function filterMana(label: string, mana: string, colors: ManaColor[]): ActivatedAbility {
  return {
    label,
    cost: { mana, tap: true },
    isMana: true,
    resolve: ({ state, controller }) => {
      for (const c of colors) state.players[controller].manaPool[c]++;
    },
  };
}

export const karoo = (name: string) =>
  defineCard(name, {
    complete: true,
    triggered: [
      {
        label: "Arrive : renvoyer un terrain que tu contrôles dans ta main",
        event: "etb",
        condition: self,
        resolve: ({ db, state, controller }) => choose(state, controller, `${name} : quel terrain renvoyer dans ta main ?`, battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).map((i) => i.iid), 1, 1, "bounceOwnLand"),
      },
    ],
  });

defineChoice("bounceOwnLand", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) moveCard(state, t.iid, "hand");
});

export const thriving = (name: string, own: ManaColor) =>
  defineCard(name, {
    complete: true,
    etb: { tapped: true },
    triggered: [
      {
        label: "Arrive : choisir une couleur",
        event: "etb",
        condition: self,
        resolve: ({ state, controller, source }) => {
          const colors = (["W", "U", "B", "R", "G"] as ManaColor[]).filter((c) => c !== own);
          ask(state, { kind: "chooseMode", player: controller, prompt: `${name} : quelle couleur ?`, modes: colors.map((c) => ({ W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert" })[c as "W"]), key: "thrivingColor", data: { iid: source?.iid, colors } });
        },
      },
    ],
  });

defineChoice("thrivingColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (inst) inst.chosenColor = (data.colors as ManaColor[])[answer.mode ?? 0];
});
