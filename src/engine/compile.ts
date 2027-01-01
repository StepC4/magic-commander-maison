// « Compilateur » de textes de règles : reconnaît les formulations les plus courantes
// et en déduit les capacités, sans avoir à écrire un script pour chaque carte.
import type { Card, CardDb } from "../shared/cards.ts";
import { defineChoice, hasHandScript, setCompiler, type ActivatedAbility, type CardScript, type StaticAbility, type TriggeredAbility } from "./cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand, isType } from "./characteristics.ts";
import { addCounters, dealDamage, drawCards, gainLife, log, playerName } from "./ops.ts";
import { ask, landFilter, parseNumber, searchLibrary } from "./effects.ts";
import type { CardInstance, GameState } from "./types.ts";
import { manaAbilities } from "./mana.ts";
import { readCard } from "./reader.ts";

const KEYWORD_LIST = [
  "plainswalk",
  "islandwalk",
  "swampwalk",
  "mountainwalk",
  "forestwalk",
  "flying",
  "first strike",
  "double strike",
  "deathtouch",
  "defender",
  "haste",
  "hexproof",
  "indestructible",
  "lifelink",
  "menace",
  "reach",
  "shroud",
  "trample",
  "vigilance",
];

function titleCase(k: string) {
  return k.charAt(0).toUpperCase() + k.slice(1);
}

/** "flying, haste, and trample" → ["Flying", "Haste", "Trample"] (mots-clés connus seulement). */
function parseKeywords(text: string): string[] {
  const out: string[] = [];
  for (const k of KEYWORD_LIST) if (new RegExp(`\\b${k}\\b`, "i").test(text)) out.push(titleCase(k));
  return out;
}

/** Retire le texte de rappel entre parenthèses. */
function clean(text: string): string {
  return text.replace(/\s*\([^)]*\)/g, "").trim();
}

function lines(card: Card): string[] {
  const text = card.faces ? card.faces[0].oracleText : card.oracleText;
  return text
    .split("\n")
    .map(clean)
    .filter(Boolean);
}

/** Filtre "Sliver creatures", "Other Elf creatures", "Creatures", "artifact creatures"… */
function creatureScope(phrase: string): { other: boolean; subtype?: string; artifact?: boolean } | null {
  const m = /^(other )?(?:(artifact) )?(?:([A-Z][a-z]+) )?creatures$/i.exec(phrase.trim());
  if (!m) return null;
  return { other: !!m[1], artifact: !!m[2], subtype: m[3] && m[3].toLowerCase() !== "artifact" ? m[3] : undefined };
}

function matchesScope(db: CardDb, state: GameState, scope: { other: boolean; subtype?: string; artifact?: boolean }, self: CardInstance, other: CardInstance, youControl: boolean): boolean {
  if (other.zone !== "battlefield") return false;
  if (scope.other && other.iid === self.iid) return false;
  if (youControl && other.controller !== self.controller) return false;
  const card = cardData(db, other);
  if (!isCreature(card)) return false;
  if (scope.artifact && !isArtifact(card)) return false;
  // « Créatures modifiées » : un marqueur, un équipement, ou une aura de leur contrôleur (Envoy of the Ancestors).
  if (scope.subtype === "Modified") {
    return Object.values(other.counters).some((n) => n > 0) || state.battlefield.some((i) => {
      const a = state.cards[i];
      if (a.attachedTo !== other.iid) return false;
      const types = cardData(db, a).typeLine;
      return types.includes("Equipment") || (types.includes("Aura") && a.controller === other.controller);
    });
  }
  // « Colorless creatures … » n'est pas un type de créature (Forsaken Monument).
  if (scope.subtype?.toLowerCase() === "colorless") return card.colors.length === 0;
  // « Enchantment creatures » (Anikthea, Weaver of Harmony) : un type de carte, pas un type de créature.
  if (scope.subtype?.toLowerCase() === "enchantment") return isType(card, "Enchantment");
  if (scope.subtype && !hasCreatureType(db, state, other, scope.subtype)) return false;
  return true;
}

// Fabled Passage : une fois la recherche faite, le terrain trouvé se dégage si l'on contrôle quatre terrains ou plus.
defineChoice("fetchUntapAt4", (db, state, player, answer) => {
  const lands = battlefieldOf(state, player).filter((i) => isLand(cardData(db, i))).length;
  if (lands < 4) return;
  for (const iid of answer.iids ?? []) {
    const c = state.cards[iid];
    if (c?.zone !== "battlefield" || c.controller !== player || !c.tapped) continue;
    c.tapped = false;
    log(state, `${c.name} se dégage (${playerName(state, player)} contrôle ${lands} terrains).`);
  }
});

export function compileCard(card: Card, useReader = true): Partial<CardScript> {
  const activated: ActivatedAbility[] = [];
  const triggered: TriggeredAbility[] = [];
  const statics: StaticAbility[] = [];
  const script: Partial<CardScript> = { activated, triggered, statics, costReductions: [], etb: {} };
  const all = lines(card);
  let handled = 0;
  // Les capacités de mana simples sont gérées par mana.ts.
  const manaLines = manaAbilities(card).length;

  for (const line of all) {
    let m: RegExpExecArray | null;

    // ── Arrivée sur le champ de bataille ──
    if (/^This (land|artifact|creature|enchantment) enters tapped\.$/.test(line)) {
      script.etb!.tapped = true;
      handled++;
      continue;
    }
    if (/^As this land enters, you may pay 2 life\. If you don't, it enters tapped\.$/.test(line)) {
      script.etb!.shock = true;
      handled++;
      continue;
    }
    if (/^This land enters tapped unless you control two or fewer other lands\.$/.test(line)) {
      script.etb!.tapped = true;
      // Le terrain qui arrive est déjà sur le champ de bataille : « deux autres ou moins » = trois terrains au plus en le comptant.
      script.etb!.untappedIf = (db, state, ctrl) => battlefieldOf(state, ctrl).filter((i) => isLand(cardData(db, i))).length <= 3;
      handled++;
      continue;
    }
    if (/^This land enters tapped unless you control two or more other lands\.$/.test(line)) {
      script.etb!.tapped = true;
      // Le terrain qui arrive est déjà sur le champ de bataille : « deux autres » = trois terrains en comptant celui-ci.
      script.etb!.untappedIf = (db, state, ctrl) => battlefieldOf(state, ctrl).filter((i) => isLand(cardData(db, i))).length >= 3;
      handled++;
      continue;
    }
    if ((m = /^This land enters tapped unless you control an? (\w+) or an? (\w+)\.$/.exec(line))) {
      const [a, b] = [m[1], m[2]];
      script.etb!.tapped = true;
      script.etb!.untappedIf = (db, state, ctrl) => battlefieldOf(state, ctrl).some((i) => cardData(db, i).typeLine.includes(a) || cardData(db, i).typeLine.includes(b));
      handled++;
      continue;
    }
    if ((m = /^This (creature|artifact) enters with (X|a|one|two|three|four|five|\d+) \+1\/\+1 counters? on it\.$/.exec(line))) {
      const word = m[2];
      script.etb!.counters = (_db, _s, _i, x) => (word === "X" ? x : parseNumber(word));
      handled++;
      continue;
    }

    // ── Fetchlands ──
    // Fabled Passage : « Then if you control four or more lands, untap that land. »
    if ((m = /^\{T\}, (?:Pay 1 life, )?Sacrifice this land: Search your library for an? (.+?) card, put it onto the battlefield( tapped)?, then shuffle\.( Then if you control four or more lands, untap that land\.)?$/.exec(line))) {
      const what = m[1];
      const tapped = !!m[2];
      const untapAt4 = !!m[3];
      const payLife = line.includes("Pay 1 life");
      activated.push({
        label: `Chercher ${what === "basic land" ? "un terrain de base" : `un ${what.replace(" or ", " ou ")}`}${payLife ? " (1 PV)" : ""}`,
        cost: { tap: true, sacrificeSelf: true, life: payLife ? 1 : undefined },
        resolve: ({ db, state, controller }) =>
          searchLibrary(db, state, controller, landFilter(what), {
            to: "battlefield",
            tapped,
            prompt: `Choisis un terrain (${what === "basic land" ? "terrain de base" : what.replace(" or ", " ou ")})${untapAt4 ? " : il arrive engagé, puis se dégage si tu contrôles quatre terrains ou plus" : ""}.`,
            ...(untapAt4 ? { then: { key: "fetchUntapAt4", data: {} } } : {}),
          }),
      });
      handled++;
      continue;
    }

    // ── Auras ──
    if ((m = /^Enchant (creature|creature you control|permanent|artifact|land|nonland permanent)$/.exec(line)) && card.typeLine.includes("Aura")) {
      const kind = ({ creature: "creature", "creature you control": "creatureYouControl", permanent: "permanent", artifact: "artifact", land: "land", "nonland permanent": "nonlandPermanent" } as const)[m[1] as "creature"];
      script.spell = {
        targets: [{ kind, label: `Cible : ${m[1] === "creature" ? "une créature" : m[1]} à enchanter` }],
        summary: `Aura (enchanter ${m[1]})`,
        resolve: ({ state, item, targets }) => {
          const t = targets[0];
          const aura = item.iid ? state.cards[item.iid] : undefined;
          if (!aura || aura.zone !== "battlefield" || t?.kind !== "card") return;
          aura.attachedTo = t.iid;
          log(state, `${aura.name} enchante ${state.cards[t.iid].name}.`);
        },
      };
      handled++;
      continue;
    }
    if ((m = /^Enchanted creature (?:gets ([+-]\d+)\/([+-]\d+))?(?:(?: and)? has (.+?))?\.$/.exec(line)) && (m[1] || m[3])) {
      const p = m[1] ? parseInt(m[1], 10) : 0;
      const t = m[2] ? parseInt(m[2], 10) : 0;
      const kws = m[3] ? parseKeywords(m[3]) : [];
      statics.push({ label: "Bonus d'aura", appliesTo: (_db, _s, self, other) => self.attachedTo === other.iid, power: p, toughness: t, keywords: kws });
      handled++;
      continue;
    }

    // ── Équipements ──
    if ((m = /^Equip \{(\d+)\}$/.exec(line))) {
      const cost = `{${m[1]}}`;
      activated.push({
        label: `Équiper ${cost}`,
        cost: { mana: cost },
        sorcery: true,
        targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
        resolve: ({ state, source, targets }) => {
          const t = targets[0];
          if (!source || source.zone !== "battlefield" || t?.kind !== "card") return;
          source.attachedTo = t.iid;
          log(state, `${source.name} est attaché à ${state.cards[t.iid].name}.`);
        },
      });
      handled++;
      continue;
    }
    if ((m = /^Equipped creature (?:gets ([+-]\d+)\/([+-]\d+))?(?:(?: and)? has (.+?))?\.$/.exec(line)) && (m[1] || m[3])) {
      const p = m[1] ? parseInt(m[1], 10) : 0;
      const t = m[2] ? parseInt(m[2], 10) : 0;
      const kws = m[3] ? parseKeywords(m[3]) : [];
      statics.push({
        label: "Bonus d'équipement",
        appliesTo: (_db, _s, self, other) => self.attachedTo === other.iid,
        power: p,
        toughness: t,
        keywords: kws,
      });
      handled++;
      continue;
    }

    // ── Seigneurs ──
    if ((m = /^(All|Other)? ?(.*?creatures)( you control)? get \+(\d+)\/\+(\d+)(?: and have (.+?))?\.$/.exec(line))) {
      const scopeText = (m[1] === "Other" ? "Other " : "") + m[2];
      const scope = creatureScope(scopeText);
      if (scope) {
        const youControl = !!m[3];
        const p = parseInt(m[4], 10);
        const t = parseInt(m[5], 10);
        const kws = m[6] ? parseKeywords(m[6]) : [];
        statics.push({
          label: line,
          appliesTo: (db, state, self, other) => matchesScope(db, state, scope, self, other, youControl),
          power: p,
          toughness: t,
          keywords: kws,
        });
        handled++;
        continue;
      }
    }
    if ((m = /^(All )?(.*?creatures)( you control)? have (.+?)\.$/.exec(line))) {
      const scope = creatureScope(m[2]);
      const kws = parseKeywords(m[4]);
      if (scope && kws.length) {
        const youControl = !!m[3];
        statics.push({
          label: line,
          appliesTo: (db, state, self, other) => matchesScope(db, state, scope, self, other, youControl),
          keywords: kws,
        });
        handled++;
        continue;
      }
    }

    // ── Réductions de coût ──
    if ((m = /^(Artifact|Creature|[A-Z][a-z]+) spells you cast cost \{(\d+)\} less to cast\.$/.exec(line))) {
      const kind = m[1];
      const n = parseInt(m[2], 10);
      script.costReductions!.push({
        label: line,
        amount: (db, state, _self, spell) => {
          const c = cardData(db, spell);
          if (kind === "Artifact") return isArtifact(c) ? n : 0;
          if (kind === "Creature") return isCreature(c) ? n : 0;
          // « Incolore » : une couleur, pas un type (artefacts incolores, Eldrazi à dévotion…).
          if (kind === "Colorless") return c.colors.length === 0 ? n : 0;
          const color = ({ White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" } as Record<string, string>)[kind];
          if (color) return (c.colors as string[]).includes(color) ? n : 0;
          return c.typeLine.includes(kind) ? n : 0;
        },
      });
      handled++;
      continue;
    }

    // ── Capacités déclenchées simples à l'arrivée ──
    if ((m = /^When this creature enters, draw (a card|two cards|three cards)\.$/.exec(line))) {
      const n = m[1] === "a card" ? 1 : parseNumber(m[1].split(" ")[0]);
      triggered.push({
        label: `Piocher ${n} carte(s)`,
        event: "etb",
        condition: (_db, _s, self, e) => e.iid === self.iid,
        resolve: ({ state, controller }) => {
          drawCards(state, controller, n);
          log(state, `${playerName(state, controller)} pioche ${n} carte(s).`);
        },
      });
      handled++;
      continue;
    }
    if ((m = /^When this creature enters, you gain (\d+) life\.$/.exec(line))) {
      const n = parseInt(m[1], 10);
      triggered.push({
        label: `Gagner ${n} PV`,
        event: "etb",
        condition: (_db, _s, self, e) => e.iid === self.iid,
        resolve: ({ state, controller }) => gainLife(state, controller, n),
      });
      handled++;
      continue;
    }
    if ((m = /^When this creature enters, put a \+1\/\+1 counter on target creature\.$/.exec(line))) {
      triggered.push({
        label: "Marqueur +1/+1 sur une créature",
        event: "etb",
        condition: (_db, _s, self, e) => e.iid === self.iid,
        targets: [{ kind: "creature", label: "Cible : une créature" }],
        resolve: ({ state, targets }) => {
          const t = targets[0];
          if (t?.kind === "card") addCounters(state, t.iid, "+1/+1", 1);
        },
      });
      handled++;
      continue;
    }
    if ((m = /^Whenever this land becomes tapped, it deals 1 damage to you\.$/.exec(line))) {
      triggered.push({
        label: "1 blessure à son contrôleur",
        event: "tapped",
        condition: (_db, _s, self, e) => e.iid === self.iid,
        resolve: ({ db, state, controller, source }) => dealDamage(state, db, source ?? null, { kind: "player", player: controller }, 1),
      });
      handled++;
      continue;
    }

    // ── Cyclage ──
    if ((m = /^Cycling (\{[^ ]+\})$/.exec(line))) {
      const cost = m[1];
      activated.push({ label: `Cyclage ${cost}`, zone: "hand", cost: { mana: cost, discardSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) });
      handled++;
      continue;
    }
    // ── Surveillance à l'arrivée (terrains) ──
    if ((m = /^When this land enters, surveil (\d+)\.$/.exec(line))) {
      const n = parseInt(m[1], 10);
      triggered.push({
        label: `Surveillance ${n}`,
        event: "etb",
        condition: (_db, _s, self, e) => e.iid === self.iid,
        resolve: ({ state, controller }) => {
          const top = state.players[controller].library.slice(0, n);
          if (top.length) ask(state, { kind: "choosePermanents", player: controller, prompt: `Surveillance ${n} : choisis les cartes à mettre au cimetière (les autres restent dessus).`, options: top, min: 0, max: top.length, key: "surveilYard", data: { top } });
        },
      });
      handled++;
      continue;
    }
    // ── Verge : « {T}: Add {R}. Activate only if you control a Swamp or a Mountain. » (mana calculé par le moteur) ──
    if (/^\{T\}: Add \{[WUBRG]\}\. Activate only if you control an? \w+ or an? \w+\.$/.test(line)) {
      handled++;
      continue;
    }

    // ── Tainted Isle… : « {T}: Add {U} or {B}. Activate only if you control a Swamp. » (mana calculé par le moteur) ──
    if (/^\{T\}: Add \{[WUBRG]\} or \{[WUBRG]\}\. Activate only if you control an? (Plains|Island|Swamp|Mountain|Forest)\.$/.test(line)) {
      handled++;
      continue;
    }

    // ── Mots-clés seuls ("Flying", "Flying, haste"…) ──
    if (/^[A-Z][a-z]+( [a-z]+)?(, [a-z]+( [a-z]+)?)*$/.test(line) && parseKeywords(line).length === line.split(",").length) {
      handled++;
      continue;
    }
    if (/^(Changeling|Defender|Flash|Devoid|This spell can't be countered\.)$/.test(line)) {
      handled++;
      continue;
    }
  }
  const total = all.length;
  script.complete = handled + manaLines >= total;
  // Seule la face avant est lue : une aventure, une moitié de carte scindée ou une face arrière modale non-terrain
  // (un sort) reste à programmer à la main (Zanarkand // Lasting Fayth).
  const back = card.faces?.[1];
  if (back && (card.layout === "adventure" || card.layout === "split" || (card.layout === "modal_dfc" && !back.typeLine.includes("Land")))) script.complete = false;
  // Carte sans script écrit à la main que ces règles ne gèrent pas entièrement : le lecteur automatique
  // essaie de comprendre tout son texte (tout ou rien, voir reader.ts).
  if (!script.complete && useReader && !hasHandScript(card.name)) {
    // Bataille : le lecteur lit sa face avant seule (la face arrière est une autre carte, lue sous son propre nom).
    const front = card.faces?.[0];
    const readable = front && card.layout === "transform" && front.typeLine.startsWith("Battle") ? { ...card, typeLine: front.typeLine, oracleText: front.oracleText, faces: undefined, layout: "normal" } : card;
    const read = readCard(readable, (line) => {
      const one = compileCard({ ...card, oracleText: line, faces: undefined }, false);
      return one.complete ? one : null;
    });
    if (read) return read;
  }
  return script;
}

setCompiler(compileCard);
