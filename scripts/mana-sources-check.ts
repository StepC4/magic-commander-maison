// Liste les permanents non-terrains des decks qui produisent du mana et la façon dont le paiement automatique les voit.
// Usage : node scripts/mana-sources-check.ts [decks.json de l'application]
import { readFileSync, readdirSync } from "node:fs";
import type { CardDb } from "../src/shared/cards.ts";
import { lookupCard } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { createGame, manaOptions, abilityList } from "../src/engine/game.ts";
import { costOf } from "../src/engine/cardScripts.ts";

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
const names = new Set<string>();
for (const f of readdirSync("data/decks")) {
  const p = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
  for (const c of [...p.commanders, ...p.main]) names.add(c.name);
}
if (process.argv[2]) for (const d of JSON.parse(readFileSync(process.argv[2], "utf8"))) for (const n of [...d.commanders, ...d.cards.map((c: { name: string }) => c.name)]) names.add(n);
const list = [...names].map((n) => lookupCard(db, n)).filter((c) => c && !c.typeLine.includes("Land") && /\bAdd \{|\bAdd (one|two|three|X|an amount)|mana of any/.test(c.faces ? c.faces[0].oracleText : c.oracleText));
const deck = { name: "x", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 99 }] };
const s = createGame(db, [{ name: "A", deck, ai: true }, { name: "B", deck, ai: true }], "duel", 1);
for (const card of list) {
  const inst = { ...Object.values(s.cards).find((c) => c.zone === "library")!, name: card!.name, iid: "probe", zone: "battlefield", tapped: false, sick: false, controller: 0, owner: 0, counters: {}, grants: [] } as never;
  s.cards.probe = inst;
  s.battlefield.push("probe");
  const opts = (() => { try { return manaOptions(db, s, inst); } catch (e) { return String(e); } })();
  const abs = (() => { try { return abilityList(db, s, inst).filter((a) => a.ab.isMana).map((a) => { const c = costOf(db, s, a.ab, inst); return JSON.stringify({ tap: c.tap, mana: c.mana, sac: c.sacrificeSelf || c.sacrifice ? 1 : undefined, tc: c.tapCreatures ? 1 : undefined }); }); } catch (e) { return [String(e)]; } })();
  s.battlefield.pop();
  delete s.cards.probe;
  const ok = Array.isArray(opts) && opts.length > 0;
  console.log(`${ok ? "OK " : "-- "} ${card!.name} | ${card!.typeLine} | auto=${JSON.stringify(opts)} | actives=${abs.join(" ")}\n     ${(card!.faces ? card!.faces[0].oracleText : card!.oracleText).replace(/\n/g, " / ").slice(0, 220)}`);
}
