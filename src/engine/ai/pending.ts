// IA : choix en attente, décidés par simulation.
import { abilityOf } from "../events.ts";
import { isActive } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import { stackItemSpecs, freeCastSpecs } from "../game.ts";
import { lureBlocks, mirriAttacks } from "../game/combat.ts";
import type { TargetSpec } from "../targets.ts";
import { saiComboPending } from "../aiSai.ts";
import { sliverTypeChoice } from "../aiSliver.ts";
import { comboChoice, comboAttacks } from "../aiCombo.ts";
import type { GameState, Pending, Action } from "../types.ts";
import { now } from "./settings.ts";
import { safe, evaluate } from "./evaluate.ts";
import { comboPieceScore } from "./combos.ts";
import { quickChoice, valueAnywhere, setAiDb } from "./quick.ts";
import { tryActions, simCopy, rollout, settledAt } from "./simulate.ts";
import { castNowCandidates, targetOptions } from "./candidates.ts";
import { chooseAttacks, chooseBlocks } from "./combat.ts";
import { bestFollowUp } from "./priority.ts";
import { copyTargetChoice, scriptedChoice } from "./choices.ts";

// ───────────────────────── Choix en attente (simulés) ─────────────────────────

export function pendingCandidates(db: CardDb, s: GameState, p: Pending): Action[][] {
  const me = p.player;
  const quick = quickChoice(db, s, p);
  const out: Action[][] = [quick];
  const choose = (extra: Partial<Extract<Action, { type: "choose" }>>): Action[] => [{ type: "choose", player: me, ...extra }];
  switch (p.kind) {
    case "yesNo":
      out.push(choose({ yes: false }));
      break;
    case "castNow":
      out.push(choose({ yes: false }));
      for (const a of castNowCandidates(db, s, me, p.iid).slice(1, 6)) out.push(a);
      break;
    case "chooseMode":
      for (let m = 1; m < p.modes.length && m < 12; m++) out.push(choose({ mode: m }));
      break;
    case "spellTargets":
    case "triggerTargets": {
      const specs = p.kind === "spellTargets"
        ? safe(() => freeCastSpecs(db, s, p.iid, p.mode), [] as TargetSpec[])
        : safe(() => stackItemSpecs(db, s, p.item), [] as TargetSpec[]);
      const source = p.kind === "spellTargets" ? p.iid : p.item.source;
      for (const t of targetOptions(db, s, me, specs, source, 8)) out.push(choose({ targets: t }));
      // « Jusqu'à une cible » : aucune.
      if (p.kind === "triggerTargets" && safe(() => abilityOf(db, s, p.item)?.upTo, undefined)) out.push(choose({ targets: [] }));
      break;
    }
    case "search":
    case "choosePermanents": {
      const byValue = [...p.options].sort((a, b) => valueAnywhere(db, s, b) - valueAnywhere(db, s, a));
      const low = [...byValue].reverse();
      const sizes = [...new Set([p.min, p.max, Math.min(p.max, Math.max(p.min, 1))])].filter((n) => n <= p.options.length);
      for (const n of sizes) {
        out.push(choose({ iids: byValue.slice(0, n) }));
        out.push(choose({ iids: low.slice(0, n) }));
      }
      // Une seule carte à choisir parmi peu : on les essaie toutes.
      if (p.max === 1 && p.options.length <= 10) for (const o of p.options) out.push(choose({ iids: [o] }));
      // Recherche dans la bibliothèque : chaque pièce de combo possible (un exemplaire par nom).
      if (p.kind === "search" && p.max >= 1) {
        const seen = new Set<string>();
        for (const o of p.options) {
          const name = s.cards[o]?.name ?? "";
          if (seen.has(name) || !comboPieceScore(s, me, name)) continue;
          seen.add(name);
          out.push(choose({ iids: [o] }));
        }
      }
      break;
    }
    default:
      break;
  }
  return out;
}

/** La carte qui pose la question (« Nom : … ») s'est-elle déjà déclenchée plus de trente fois ce tour ? */
function endlessTrigger(s: GameState, prompt: string): boolean {
  const start = `Déclenchement : ${prompt.split(" : ")[0]} :`;
  let n = 0;
  for (let i = s.log.length - 1; i >= 0 && s.log[i].turn === s.turn; i--) if (s.log[i].text.startsWith(start) && ++n > 30) return true;
  return false;
}

/** Choix en attente pour lequel on simule les réponses possibles. */
export function decidePending(db: CardDb, s: GameState, p: Pending, deadline: number): Action[] {
  const me = p.player;
  if (p.kind === "mulligan" || p.kind === "bottom" || p.kind === "discard") return quickChoice(db, s, p);
  setAiDb(db);
  const copies = copyTargetChoice(db, s, p);
  if (copies) return copies;
  const scripted = scriptedChoice(db, s, p) ?? saiComboPending(db, s, p) ?? safe(() => sliverTypeChoice(db, s, p), null);
  if (scripted) return scripted;
  // Combo en cours (Pestermite qui dégage Kiki-Jiki, Ancestral Statue qui se renvoie…).
  const combo = safe(() => comboChoice(db, s, p), null);
  if (combo) return combo;
  if (p.kind === "declareAttackers") {
    // Une attaque qui tue tous les adversaires (armée de copies de Kiki-Jiki…).
    const lethal = safe(() => comboAttacks(db, s, me), null);
    if (lethal) return [{ type: "declareAttackers", player: me, attacks: mirriAttacks(db, s, lethal) }];
  }
  if (p.kind === "declareAttackers") return [{ type: "declareAttackers", player: me, attacks: mirriAttacks(db, s, chooseAttacks(db, s, me, deadline)) }];
  if (p.kind === "declareBlockers") return [{ type: "declareBlockers", player: me, blocks: lureBlocks(db, s, me, chooseBlocks(db, s, me, deadline)) }];
  // Boucle facultative sans fin (Basking Broodscale + Heliod + Soul Warden : un Rejeton à chaque tour de boucle) :
  // après trente déclenchements de la même carte dans le tour, on répond non.
  // Dance with Calamity : continuer d'exiler tant que la valeur totale reste basse.
  if (p.kind === "yesNo" && p.key === "waDance") return quickChoice(db, s, p);
  if (p.kind === "yesNo" && endlessTrigger(s, p.prompt)) return [{ type: "choose", player: me, yes: false }];
  // Payer pour que son sort ne soit pas contrecarré (ward, Force Spike…) : on regarde jusqu'à ce que ce sort se résolve,
  // sinon payer semblait ne rien rapporter (le sort encore sur la pile ne compte pas) et garder le mana valait mieux.
  const saved = p.kind === "yesNo" && typeof p.data?.item === "string" ? s.stack.findIndex((x) => x.id === p.data.item && x.controller === me) : -1;
  const depth = saved >= 0 ? saved : s.stack.length;
  const tried: { actions: Action[]; end: GameState; score: number }[] = [];
  for (const actions of pendingCandidates(db, s, p)) {
    if (tried.length && now() >= deadline) break;
    const next = tryActions(db, simCopy(s), actions);
    if (!next) continue;
    const end = rollout(db, next, settledAt(depth));
    tried.push({ actions, end, score: evaluate(db, end, me) });  }
  if (!tried.length) return quickChoice(db, s, p);
  // Pendant sa phase principale, un choix peut préparer le coup suivant sans rien rapporter tout de suite
  // (Pestermite qui dégage Kiki-Jiki, Peregrine Drake qui dégage les terrains…) : on regarde le meilleur coup d'après.
  const main = isActive(s, me) && (s.step === "main1" || s.step === "main2");
  if (main && tried.length > 1) {
    // Les choix identiques (même réponse proposée deux fois) ne sont regardés qu'une fois.
    const seen = new Set<string>();
    const promising = [...tried]
      .sort((a, b) => b.score - a.score)
      .filter((t) => {
        const k = JSON.stringify(t.actions);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 8);
    for (const t of promising) {
      if (now() >= deadline) break;
      const e = t.end;
      if (e.priority !== me || !isActive(e, me) || e.pending || e.stack.length || e.step !== s.step || e.winner !== null) continue;
      const follow = bestFollowUp(db, e, me, deadline);
      if (follow > 0) t.score += 0.9 * follow;
    }
  }
  let best = tried[0];
  for (const t of tried) if (t.score > best.score) best = t;
  return best.actions;
}
