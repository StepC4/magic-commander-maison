// Plan de jeu de chaque deck : une direction à court, moyen et long terme pour l'IA.
//
// - Court terme (« se développer ») : peu de mana en jeu. Les sources de mana (elfes, rochers) comptent plus.
// - Moyen terme (« installer le moteur ») : le commandant et les cartes-moteurs du deck en jeu comptent plus.
// - Long terme (« gagner ») : selon le style du deck. Un deck agressif cherche les blessures,
//   un deck combo assemble ses pièces, un deck de valeur accumule les cartes et garde son moteur.
//
// Le plan s'ajoute à la note de la position (playerValue dans ai.ts) : il ne remplace pas la simulation,
// il oriente les choix serrés (poser un elfe au tour 2 plutôt qu'une créature moyenne, garder Doubling Season…).

import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isCreature, isLand, power } from "./characteristics.ts";
import { manaOptions } from "./game.ts";
import { sameTeam } from "./teams.ts";
import type { GameState } from "./types.ts";
import type { Card } from "../shared/cards.ts";
import { ongoingValue } from "./ai/ongoing.ts";
import { possibleCombos, COMBOS } from "./ai/combos.ts";
import { isGroupHug } from "./ai/groupHug.ts";

export type PlanStyle = "aggro" | "combo" | "value" | "hug" | "mill";
export type PlanPhase = "early" | "mid" | "late";

export interface GamePlan {
  style: PlanStyle;
  /** Ce que le deck cherche à faire, en une phrase. */
  summary: string;
  /** Cartes-moteurs : à poser et à garder en jeu à partir du moyen terme. */
  engine: string[];
}

/** Plans des decks de départ, par commandant. */
export const PLANS: Record<string, GamePlan> = {
  "Atraxa, Praetors' Voice": {
    style: "value",
    summary: "poser tôt des créatures toxiques ou avec l'infection, donner du poison (sorts et attaques), poser Atraxa puis proliférer (Inexorable Tide, Evolution Sage, Staff of Compleation, planeswalkers) jusqu'à dix marqueurs poison",
    engine: ["Inexorable Tide", "Evolution Sage", "Tekuthal, Inquiry Dominus", "Ezuri, Stalker of Spheres", "Contaminant Grafter", "Necrogen Rotpriest", "Phyrexian Swarmlord", "Skrelv's Hive", "Staff of Compleation", "Vishgraz, the Doomhive", "Grafted Exoskeleton"],
  },
  "Light-Paws, Emperor's Voice": {
    style: "aggro",
    summary: "poser Light-Paws tôt, l'habiller d'Auras (chaque Aura lancée en cherche une autre) et attaquer à 21 blessures de commandant",
    engine: ["Light-Paws, Emperor's Voice", "All That Glitters", "Ethereal Armor", "Daybreak Coronet", "Celestial Mantle", "Mantle of the Ancients", "Brilliant Wings"],
  },
  "Animar, Soul of Elements": {
    style: "combo",
    summary: "accélérer, poser Animar tôt, enchaîner les créatures de moins en moins chères puis assembler un combo",
    engine: ["Animar, Soul of Elements", "Ancestral Statue", "Fauna Shaman", "Birthing Pod", "Seedborn Muse", "Beast Whisperer"],
  },
  "Sai, Master Thopterist": {
    style: "combo",
    summary: "artefacts à bas coût et thopters, puis un combo (Basalt Monolith + Rings, Painter + Grindstone)",
    engine: ["Sai, Master Thopterist", "Mystic Forge", "Skullclamp", "Rings of Brighthearth", "Urza, Lord High Artificer", "Steel Overseer"],
  },
  "Vorel of the Hull Clade": {
    style: "combo",
    summary: "accélérer, doubler les marqueurs avec Vorel et les proliférateurs, puis Darksteel Reactor",
    engine: ["Vorel of the Hull Clade", "Doubling Season", "Darksteel Reactor", "Power Conduit", "Coretapper", "Master Biomancer", "Evolution Sage"],
  },
  "Urza, Lord High Artificer": {
    style: "combo",
    summary: "artefacts de mana, contresorts pour protéger, puis une boucle de mana infinie",
    engine: ["Urza, Lord High Artificer", "Isochron Scepter", "Power Artifact", "Basalt Monolith", "Grim Monolith", "Mystic Remora"],
  },
  "Jhoira, Weatherlight Captain": {
    style: "combo",
    summary: "artefacts à bas coût, piocher avec Jhoira à chaque artefact, puis Aetherflux Reservoir ou Grapeshot",
    engine: ["Jhoira, Weatherlight Captain", "Paradox Engine", "Aetherflux Reservoir", "Etherium Sculptor", "Foundry Inspector", "Krark-Clan Ironworks"],
  },
  "The First Sliver": {
    style: "aggro",
    summary: "poser beaucoup de Slivers qui se renforcent les uns les autres, puis attaquer en masse",
    engine: ["The First Sliver", "Morophon, the Boundless", "Herald's Horn", "Urza's Incubator", "Sliver Queen", "Heart Sliver", "Crystalline Sliver"],
  },
  "The Ur-Dragon": {
    style: "aggro",
    summary: "accélérer, poser les dragons à moindre coût et frapper fort dans les airs",
    engine: ["The Ur-Dragon", "Goldspan Dragon", "Glorybringer", "Old Gnawbone", "Utvara Hellkite"],
  },
  "Bristly Bill, Spine Sower": {
    style: "aggro",
    summary: "elfes de mana, terrains à chaque tour pour les marqueurs, puis doubler et attaquer",
    engine: ["Bristly Bill, Spine Sower", "Kalonian Hydra", "Kodama of the West Tree", "Avatar of the Resolute", "Walking Ballista"],
  },
  "Anim Pakal, Thousandth Moon": {
    style: "aggro",
    summary: "créer des Gnomes en attaquant, multiplier les jetons et les blessures",
    engine: ["Anim Pakal, Thousandth Moon", "Mondrak, Glory Dominus", "Krenko, Tin Street Kingpin", "Impact Tremors", "Iroas, God of Victory", "Elspeth, Storm Slayer"],
  },
  "Arcades, the Strategist": {
    style: "aggro",
    summary: "murs qui piochent en arrivant, puis attaquer avec leur endurance",
    engine: ["Arcades, the Strategist", "Assault Formation", "Crashing Drawbridge", "Wakestone Gargoyle", "Rolling Stones"],
  },
  "Daretti, Scrap Savant": {
    style: "value",
    summary: "défausser les gros artefacts, les ramener avec Daretti et le Welder, puis dominer la table",
    engine: ["Daretti, Scrap Savant", "Goblin Welder", "Goblin Engineer", "Feldon of the Third Path", "Krark-Clan Ironworks"],
  },
  "Jhoira, Ageless Innovator": {
    style: "value",
    summary: "accumuler les marqueurs d'ingéniosité et poser gratuitement les gros artefacts",
    engine: ["Jhoira, Ageless Innovator", "Paradox Engine", "Krark-Clan Ironworks", "Emry, Lurker of the Loch"],
  },
  "Brago, King Eternal": {
    style: "value",
    summary: "faire revenir ses créatures à effet d'arrivée (Brago, clignotements) pour prendre l'avantage",
    engine: ["Brago, King Eternal", "Soulherder", "Displacer Kitten", "Restoration Angel", "Panharmonicon"],
  },
  "Electro, Assaulting Battery": {
    style: "value",
    summary: "garder le mana rouge d'un tour à l'autre, puis un énorme sort X ou un combo de mana",
    engine: ["Electro, Assaulting Battery", "Ashling, Flame Dancer", "Doubling Cube", "Nykthos, Shrine to Nyx", "Lithoform Engine"],
  },
  "The Notary Hobbits": {
    style: "value",
    summary: "accélérer fort, piocher, puis lancer les Eldrazi et les gros planeswalkers",
    engine: ["The Notary Hobbits", "The One Ring", "Up the Beanstalk", "Nykthos, Shrine to Nyx", "Ugin, the Spirit Dragon"],
  },
  "Zellix, Sanity Flayer": {
    style: "mill",
    summary: "accélérer, meuler les adversaires et se servir des cimetières : voler leurs créatures et réanimer les meilleures",
    engine: ["Zellix, Sanity Flayer", "The Scarab God", "Hedron Crab", "Ruin Crab", "Mesmeric Orb", "Mindcrank", "Psychic Corrosion", "Sphinx's Tutelage", "Altar of Dementia", "Mystic Remora", "Rhystic Study"],
  },
  "Jan Jansen, Chaos Crafter": {
    style: "value",
    summary: "accélérer avec les artefacts de mana, installer le moteur de sacrifices (Jan, Ashnod's Altar, Krark-Clan Ironworks), puis drainer avec Blood Artist, Zulaport et Mirkwood Bats",
    engine: ["Jan Jansen, Chaos Crafter", "Academy Manufactor", "Ashnod's Altar", "Krark-Clan Ironworks", "Blood Artist", "Zulaport Cutthroat", "Mirkwood Bats", "Bastion of Remembrance", "Marionette Master", "Skullclamp"],
  },
  "Voja, Jaws of the Conclave": {
    style: "aggro",
    summary: "accélérer avec les elfes, poser des Elfes et des Loups, puis attaquer avec Voja pour mettre des marqueurs sur toute l'équipe et piocher",
    engine: ["Voja, Jaws of the Conclave", "Annie Joins Up", "Elvish Archdruid", "Leaf-Crowned Visionary", "Maskwood Nexus", "Shalai and Hallar", "Mirror Entity", "The Great Henge", "Hardened Scales"],
  },
  "Zimone, Infinite Analyst": {
    style: "value",
    summary: "accélérer, lancer des sorts avec {X} pour grossir Zimone et doubler les terrains et les marqueurs (Doubling Season, Unbound Flourishing), puis finir avec de grosses Hydres",
    engine: ["Zimone, Infinite Analyst", "Doubling Season", "Unbound Flourishing", "Guardian Project", "Seedborn Muse", "Wilderness Reclamation", "The Great Henge", "Beast Whisperer", "Walking Ballista"],
  },
  "Dromoka, the Eternal": {
    style: "aggro",
    summary: "poser des Dragons volants et accélérer (Dragon's Hoard), faire grossir les créatures avec les marqueurs +1/+1 (renforcement de Dromoka à chaque attaque d'un Dragon, Loading Zone, Canopy Gargantuan) puis attaquer dans les airs ; Old Gnawbone, Cosmic Cube et Broodcaller Scourge récompensent les blessures de combat",
    engine: ["Dromoka, the Eternal", "Dragonlord Dromoka", "Dragon's Hoard", "Loading Zone", "Canopy Gargantuan", "Enduring Scalelord", "Old Gnawbone", "Broodcaller Scourge", "Cosmic Cube", "Scalelord Reckoner", "Clarion Conqueror"],
  },
  "Kykar, Wind's Fury": {
    style: "value",
    summary: "accélérer avec les Signets, jouer des éphémères et des rituels peu chers pour déclencher Kykar, Guttersnipe, Archmage Emeritus et Storm-Kiln Artist (Esprits, Trésors, jetons, blessures), puis finir avec les blessures et les gros Requins",
    engine: ["Kykar, Wind's Fury", "Guttersnipe", "Archmage Emeritus", "Storm-Kiln Artist", "Vivi Ornitier", "Shark Typhoon", "Jeskai Ascendancy", "Whirlwind of Thought", "Rhystic Study", "Birgi, God of Storytelling // Harnfel, Horn of Bounty", "Harmonic Prodigy", "Narset, Enlightened Exile"],
  },
  "Admiral Brass, Unsinkable": {
    style: "aggro",
    summary: "lancer des Pirates tôt, attaquer pour générer des Trésors et voler des permanents, garder Admiral Brass pour relancer chaque combat le meilleur Pirate du cimetière, puis finir avec les bonus de Pirates, les combats supplémentaires et le Great Train Heist",
    engine: ["Admiral Brass, Unsinkable", "Admiral Beckett Brass", "Corsair Captain", "Malcolm, Keen-Eyed Navigator", "Breeches, Brazen Plunderer", "Angrath's Marauders", "Port Razer", "Glint-Horn Buccaneer", "Pitiless Plunderer", "Aggravated Assault", "Great Train Heist", "Ragavan, Nimble Pilferer"],
  },
  "Ulalek, Fused Atrocity": {
    style: "value",
    summary: "accélérer avec les Engeances et les terrains, lancer de gros Eldrazi incolores (effets au lancement), et garder {C}{C} pour qu'Ulalek copie le sort et ses capacités, surtout avec Echoes of Eternity",
    engine: ["Ulalek, Fused Atrocity", "Echoes of Eternity", "Forsaken Monument", "Glaring Fleshraker", "Kozilek's Unsealing", "Eye of Ugin", "Ugin's Labyrinth", "Zendikar Resurgent", "Path of Annihilation", "Emrakul, the World Anew", "Ulamog, the Defiler", "Kozilek, the Broken Reality"],
  },
  "Thromok the Insatiable": {
    style: "aggro",
    summary: "poser beaucoup de petites créatures et de jetons (Moloids, Insectes, Saprolings, Élémentaux), lancer Thromok en sacrifiant les jetons pour qu'il arrive énorme, puis finir avec les blessures de créature (Soul's Fire, Chandra's Ignition) et les créatures qui gagnent le piétinement et la célérité",
    engine: ["Thromok the Insatiable", "Cactusfolk Sureshot", "Mole Man, Moloid Master", "Hornet Nest", "Seasoned Pyromancer", "Generous Patron", "Chandra's Ignition", "Soul's Fire", "Tempt with Vengeance", "Song of Totentanz"],
  },
  "Yuriko, the Tiger's Shadow": {
    style: "aggro",
    summary: "attaquer tôt avec de petites créatures évasives, puis les échanger contre des Ninjas par ninjutsu (Yuriko en priorité) pour faire perdre des PV et piocher",
    engine: ["Yuriko, the Tiger's Shadow", "Ingenious Infiltrator", "Ninja of the Deep Hours", "Prosperous Thief", "Silver-Fur Master", "Satoru, the Infiltrator", "Kaito, Bane of Nightmares", "Thousand-Faced Shadow"],
  },
  "Kaalia of the Vast": {
    style: "aggro",
    summary: "accélérer, poser Kaalia (ou Kaalia, Zenith Seeker) puis attaquer avec elle pour mettre en jeu, engagés et attaquants, les Anges, Démons et Dragons les plus gros de la main (Sower of Discord, Rakdos, Vilis, Bloodthirster, Gisela, Balefire Dragon) ; Liliana's Contract et quatre Démons différents gagnent la partie",
    engine: ["Kaalia of the Vast", "Kaalia, Zenith Seeker", "Gisela, Blade of Goldnight", "Bloodthirster", "Balefire Dragon", "Ancient Copper Dragon", "Ancient Gold Dragon", "Rakdos, Patron of Chaos", "Sower of Discord", "Vilis, Broker of Blood", "Archfiend of Despair", "Liliana's Contract"],
  },
  "Prosper, Tome-Bound": {
    style: "value",
    summary: "accélérer avec les Trésors, lancer Prosper, jouer les cartes depuis l'exil (chaque fois un Trésor) et finir avec Mayhem Devil, Delayed Blast Fireball et les blessures répétées",
    engine: ["Prosper, Tome-Bound", "Mayhem Devil", "Grim Hireling", "Urabrask, Heretic Praetor", "Ob Nixilis, Captive Kingpin", "Unstable Amulet", "Shadow of the Goblin", "Magda, Brazen Outlaw", "Interdimensional Web Watch", "Kalain, Reclusive Painter"],
  },
  "Niv-Mizzet, Parun": {
    style: "value",
    summary: "accélérer avec les cailloux, garder des contresorts, puis lancer Niv-Mizzet (ou The Locust God) et piocher avec les roues et les éphémères pour blesser ou créer des Insectes",
    engine: ["Niv-Mizzet, Parun", "The Locust God", "Arjun, the Shifting Flame", "Mindmoil", "Veyran, Voice of Duality", "Jace's Archivist", "Archmage Emeritus", "Guttersnipe", "Underworld Breach"],
  },
  "Nekusar, the Mindrazer": {
    style: "value",
    summary: "accélérer avec les cailloux, poser Underworld Dreams, Sheoldred ou Liliana's Caress, puis lancer Nekusar et faire tourner les roues pour que chaque pioche et défausse adverse blesse",
    engine: ["Nekusar, the Mindrazer", "Sheoldred, the Apocalypse", "Underworld Dreams", "Liliana's Caress", "Waste Not", "Spiteful Visions", "Teferi's Puzzle Box", "Niv-Mizzet, Visionary", "Orcish Bowmasters", "Geth's Grimoire"],
  },
  "Millicent, Restless Revenant": {
    style: "aggro",
    summary: "poser des Esprits volants, les renforcer (Supreme Phantom, Patrician Geist, Empyrean Eagle), lancer Millicent à prix réduit et attaquer par les airs ; garder les Esprits à flash pour répondre",
    engine: ["Millicent, Restless Revenant", "Supreme Phantom", "Patrician Geist", "Empyrean Eagle", "Drogskol Reaver", "Kira, Great Glass-Spinner", "Drumbellower", "Spell Queller", "Rattlechains", "Curiosity Crafter"],
  },
  "Chatterfang, Squirrel General": {
    style: "value",
    summary: "créer beaucoup de jetons (Chatterfang les double en Écureuils), sacrifier avec Al Bhed Salvagers, Vraan et Priest of Forgotten Gods, et tuer les créatures adverses en sacrifiant des Écureuils",
    engine: ["Chatterfang, Squirrel General", "Deep Forest Hermit", "Al Bhed Salvagers", "Vraan, Executioner Thane", "Morbid Opportunist", "Insidious Roots", "Hazel of the Rootbloom", "Peregrin Took", "Squirrel Nest", "Priest of Forgotten Gods"],
  },
  "Zaxara, the Exemplary": {
    style: "value",
    summary: "accélérer le mana, poser Zaxara, puis lancer de gros sorts à {X} pour créer des Hydres (Unbound Flourishing les double), et attaquer avec les Hydres",
    engine: ["Zaxara, the Exemplary", "Unbound Flourishing", "Doubling Season", "Branching Evolution", "Mana Reflection", "Gargos, Vicious Watcher", "Elementalist's Palette", "Primordial Hydra", "Genesis Hydra", "Bloom Tender"],
  },
  "Sidar Jabari of Zhalfir": {
    style: "aggro",
    summary: "déployer des Chevaliers et attaquer chaque tour (l'éminence pioche et garnit le cimetière), les renforcer avec les seigneurs, lancer Sidar pour ramener un Chevalier à chaque coup au but ; Knights' Charge, Corpse Knight et Moonshaker Cavalry concluent",
    engine: ["Sidar Jabari of Zhalfir", "Knights' Charge", "Haytham Kenway", "Marshal of Zhalfir", "Corpse Knight", "Moonshaker Cavalry", "Haakon, Stromgald Scourge", "The Council of Four", "Exsanguinator Cavalry", "Summon: Knights of Round", "Virtue of Loyalty // Ardenvale Fealty"],
  },
  "Plargg and Nassari": {
    style: "combo",
    summary: "accélérer avec les rochers rouges, poser Plargg et Nassari (chaque upkeep lance gratuitement des sorts exilés) ; les cartes qui exilent le dessus (Etali, Triple Triad, Wanda's Vision, Dance with Calamity, Call Forth the Tempest) enchaînent des sorts gratuits que Keeper of Secrets, Nalfeshnee et Iraxxa transforment en dégâts, copies et jetons",
    engine: ["Plargg and Nassari", "Etali, Primal Storm", "Triple Triad", "Wanda's Vision", "Nalfeshnee", "Keeper of Secrets", "Iraxxa, Empress of Mars", "Spider-Verse", "Wild-Magic Sorcerer", "The Fire Crystal", "Passionate Archaeologist"],
  },
  "Edgar Markov": {
    style: "aggro",
    summary: "poser des Vampires à bas coût (chaque Vampire lancé crée un jeton), les renforcer avec les seigneurs, lancer Edgar et attaquer en masse ; Exquisite Blood avec Vito ou Sanctum Seeker draine la table",
    engine: ["Edgar Markov", "Legion Lieutenant", "Captivating Vampire", "Sanctum Seeker", "Vito, Thorn of the Dusk Rose", "Exquisite Blood", "Bloodline Keeper // Lord of Lineage", "Cordial Vampire", "Drana, Liberator of Malakir", "Cathars' Crusade"],
  },
  "Marchesa, the Black Rose": {
    style: "value",
    summary: "accélérer avec les Signets, poser des créatures qui font quelque chose en arrivant, les rejouer avec Panharmonicon, Conjurer's Closet et Thassa, sacrifier avec Viscera Seer et finir avec Gray Merchant ou les Titans",
    engine: ["Marchesa, the Black Rose", "Panharmonicon", "Conjurer's Closet", "Thassa, Deep-Dwelling", "Mikaeus, the Unhallowed", "Viscera Seer", "Carrion Feeder", "Necropolis Regent", "Flayer of the Hatebound", "The Ozolith"],
  },
  "Pashalik Mons": {
    style: "aggro",
    summary: "poser beaucoup de Gobelins, les renforcer avec les seigneurs, puis attaquer en masse ou les sacrifier pour blesser (Pashalik, Goblin Bombardment)",
    engine: ["Pashalik Mons", "Krenko, Mob Boss", "Goblin King", "Goblin Trashmaster", "Goblin Chieftain", "Goblin Warchief", "Goblin Bombardment", "Goblin Sharpshooter", "Goblin Rabblemaster", "Rundvelt Hordemaster", "Torbran, Thane of Red Fell"],
  },
  "Krenko, Mob Boss": {
    style: "aggro",
    summary: "poser des Gobelins tôt, lancer Krenko puis l'activer chaque tour pour doubler les Gobelins, renforcer avec les seigneurs et finir avec Burn at the Stake, Goblin War Strike ou une attaque en masse",
    engine: ["Krenko, Mob Boss", "Dropkick Bomber", "Hobgoblin Bandit Lord", "Howlsquad Heavy", "Searslicer Goblin", "Ardoz, Cobbler of War", "Goblin Recruiter", "City on Fire", "Burn at the Stake", "Goblin War Strike", "Brightstone Ritual"],
  },
  "Miirym, Sentinel Wyrm": {
    style: "value",
    summary: "poser des Dragons, laisser Miirym les copier, attaquer en volant pour faire tourner Utvara, Ganax et Klauth, et dépenser le mana gardé avant la fin du tour",
    engine: ["Miirym, Sentinel Wyrm", "Utvara Hellkite", "Ganax, Astral Hunter", "Klauth, Unrivaled Ancient", "Savage Ventmaw", "Dragon Broodmother", "Twinflame Tyrant", "Wrathful Red Dragon", "Ureni of the Unwritten", "Astral Dragon", "Temur Ascendancy", "Goreclaw, Terror of Qal Sisma"],
  },
  "Teysa Karlov": {
    style: "value",
    summary: "poser d'abord les moteurs de mort (Teysa, Drivnod, Elas il-Kor, Cruel Celebrant, Syr Konrad, Grave Pact), puis sacrifier des jetons pour drainer ; ne pas sacrifier pour rien sans moteur en jeu",
    engine: ["Teysa Karlov", "Drivnod, Carnage Dominus", "Elas il-Kor, Sadistic Pilgrim", "Cruel Celebrant", "Syr Konrad, the Grim", "Grave Pact", "Dictate of Erebos", "The Meathook Massacre", "Elenda, the Dusk Rose", "Teysa, Orzhov Scion", "Spawning Pit", "Village Rites", "Dread Return"],
  },
  "Ghave, Guru of Spores": {
    style: "combo",
    summary: "assembler Ghave avec Pir, Grave Pact ou Moldervine Reclamation : retirer un marqueur pour un Saprobionte, le sacrifier pour remettre un marqueur, en boucle ; sinon aller large et balayer avec Martial Coup",
    engine: ["Ghave, Guru of Spores", "Pir, Imaginative Rascal", "Grave Pact", "Moldervine Reclamation", "Divine Visitation", "Increasing Devotion", "Martial Coup", "Hour of Reckoning", "Martyr's Bond", "Attrition", "Ophiomancer", "Oracle of Mul Daya", "Woodfall Primus"],
  },
  "Anikthea, Hand of Erebos": {
    style: "value",
    summary: "poser les enchantements et les sagas, lancer Anikthea dès qu'un enchantement non-Aura est au cimetière, puis attaquer pour recréer des copies ; garder Extinguish All Hope pour quand il y a peu de créatures alliées",
    engine: ["Anikthea, Hand of Erebos", "Out of the Tombs", "Deadbridge Chant", "Cemetery Tampering", "Three Blind Mice", "City of Death", "The Eldest Reborn", "Binding the Old Gods", "Starfield of Nyx", "Living Plane", "Omnipresence", "Teleportation Circle", "Caretaker's Talent"],
  },
  "Muldrotha, the Gravetide": {
    style: "value",
    summary: "meuler avec Lluwen, Teval et World Shaper, puis jouer depuis le cimetière avec Muldrotha (un permanent de chaque type par tour) ; Vampire Hexmage sur Dark Depths pour Marit Lage ; Glacial Chasm seulement sous la menace",
    engine: ["Muldrotha, the Gravetide", "Lluwen, Imperious Naturalist", "Teval, the Balanced Scale", "World Shaper", "Dark Depths", "Vampire Hexmage", "Thespian's Stage", "Titania, Gaea Incarnate", "Ertai Resurrected", "Champion of Wits", "Ashaya, Soul of the Wild", "Ygra, Eater of All"],
  },
  "Korvold, Fae-Cursed King": {
    style: "value",
    summary: "poser Korvold avec des permanents à sacrifier (Trésors, jetons, terrains inutiles, Lander) pour grossir et piocher à chaque arrivée et chaque attaque ; Archfiend of Depravity et Dauthi tôt, Hajar pour protéger Korvold",
    engine: ["Korvold, Fae-Cursed King", "Archfiend of Depravity", "Dauthi Voidwalker", "Hajar, Loyal Bodyguard", "Twitching Doll", "Horizon Explorer", "Bootleggers' Stash", "Infantry Shield", "Pick Your Poison", "The Reaver Cleaver"],
  },
  "Aesi, Tyrant of Gyre Strait": {
    style: "value",
    summary: "jouer un terrain par tour (deux avec Aesi) pour déclencher les atterrissages (pioche d'Aesi, Baloths, Hydra, Scythecat, Zendikar's Roil) ; Thwart et Daze seulement pour contrer un sort important",
    engine: ["Aesi, Tyrant of Gyre Strait", "Rampaging Baloths", "Oran-Rief Hydra", "Territorial Scythecat", "Vinelasher Kudzu", "Zendikar's Roil", "Lumra, Bellow of the Woods", "Multani, Yavimaya's Avatar", "Wrenn and Seven", "Druid Class", "Kederekt Leviathan"],
  },
  "Yidris, Maelstrom Wielder": {
    style: "combo",
    summary: "poser d'abord les créatures qui punissent la pioche adverse et récompensent la défausse (Notion Thief, Fate Unraveler, Archfiend of Ifnir, Bone Miser), puis lancer les roues (Magus of the Wheel, Wheel of Fate, Khorvath's Fury) ; Yidris attaque pour la cascade",
    engine: ["Yidris, Maelstrom Wielder", "Notion Thief", "Fate Unraveler", "Kederekt Parasite", "Archfiend of Ifnir", "Bone Miser", "Rielle, the Everwise", "Monument to Endurance", "Magus of the Wheel", "Wheel of Fate", "Khorvath's Fury", "Naktamun Lorespinner // Wheel of Fortune", "Variable Chaser // Arc of Fortune"],
  },
  "Talrand, Sky Summoner": {
    style: "value",
    summary: "jouer des éclairs et sorts bon marché pour nourrir Talrand (Drakes), Hermes (Oiseaux) et Archmage of Runes, garder Delay, Submerge et Into the Flood Maw pour les sorts clés adverses ; Eluge pour réduire le coût",
    engine: ["Talrand, Sky Summoner", "Hermes, Overseer of Elpis", "Archmage of Runes", "Eluge, the Shoreless Sea", "Enduring Curiosity", "Meeting of Minds", "Unexpected Assistance", "Theorist's Sanctum"],
  },
  "Ghired, Conclave Exile": {
    style: "aggro",
    summary: "accumuler des jetons de créature (Rhino, Bêtes, Citoyens) et les multiplier avec Ojer Taq, Exalted Sunborn et le peuplement (Ghired, Trostani, Sundering Growth), puis équiper les Épées et attaquer",
    engine: ["Ghired, Conclave Exile", "Ojer Taq, Deepest Foundation // Temple of Civilization", "Exalted Sunborn", "Trostani, Selesnya's Voice", "Rampaging Baloths", "Godsire", "Warstorm Surge", "Neyali, Suns' Vanguard", "Sundering Growth", "Sword of Feast and Famine", "Sword of Forge and Frontier"],
  },
  "Lathril, Blade of the Elves": {
    style: "aggro",
    summary: "poser beaucoup d'Elfes accélérateurs, les renforcer avec les seigneurs, puis drainer avec Lathril (dix Elfes engagés) ou attaquer avec Ezuri",
    engine: ["Lathril, Blade of the Elves", "Ezuri, Renegade Leader", "Elvish Archdruid", "Heritage Druid", "Imperious Perfect", "Canopy Tactician", "Immaculate Magistrate", "Wolverine Riders", "Quest for Renewal", "Parallel Lives"],
  },
  "Meren of Clan Nel Toth": {
    style: "value",
    summary: "remplir le cimetière, sacrifier ses créatures pour gagner de l'expérience et les faire revenir avec Meren, drainer avec Kokusho et Jarad",
    engine: ["Meren of Clan Nel Toth", "Yawgmoth, Thran Physician", "Razaketh, the Foulblooded", "Protean Hulk", "Kokusho, the Evening Star", "Jarad, Golgari Lich Lord", "Spore Frog", "Buried Alive", "Ripples of Undeath", "Valgavoth, Terror Eater"],
  },
  "Sythis, Harvest's Hand": {
    style: "value",
    summary: "poser Sythis et les enchanteresses tôt, piocher avec chaque enchantement, doubler le mana avec Mirari's Wake ou Mana Reflection, puis gagner avec les Anges, Pégases et Esprits",
    engine: ["Sythis, Harvest's Hand", "Argothian Enchantress", "Enchantress's Presence", "Sigil of the Empty Throne", "Archon of Sun's Grace", "Hallowed Haunting", "Mirari's Wake", "Setessan Champion", "Eidolon of Blossoms", "Sterling Grove"],
  },
  "Lord Windgrace": {
    style: "value",
    summary: "poser des terrains en plus, les faire revenir du cimetière, profiter des atterrissages et garder ses planeswalkers en jeu",
    engine: ["Lord Windgrace", "Crucible of Worlds", "Captain Kathryn Janeway", "Dryad of the Ilysian Grove", "The Gitrog Monster", "Blossoming Tortoise", "Sapling Nursery", "Valakut Exploration", "Liliana, Dreadhorde General", "Disa the Restless"],
  },
  "Pantlaza, Sun-Favored": {
    style: "aggro",
    summary: "accélérer le mana, poser Pantlaza puis de gros Dinosaures pour enchaîner les découvertes, faire combattre et attaquer en masse avec Gishath, Ghalta ou Akroma's Memorial",
    engine: ["Pantlaza, Sun-Favored", "Gishath, Sun's Avatar", "Ghalta, Stampede Tyrant", "Akroma's Memorial", "Devil Dinosaur", "Dinosaurs on a Spaceship", "Zacama, Primal Calamity", "Sylvan Library", "Chimil, the Inner Sun", "Vaultborn Tyrant"],
  },
  "Hakbal of the Surging Soul": {
    style: "aggro",
    summary: "poser des Ondins bon marché, les faire explorer avec Hakbal au début de chaque combat, les renforcer avec les seigneurs, puis attaquer en masse (traversée des îles, pioche)",
    engine: ["Hakbal of the Surging Soul", "Lord of Atlantis", "Attuma, Atlantean Warlord", "Mist Dancer", "Seafloor Oracle", "Nicanzil, Current Conductor", "Topography Tracker", "Deeproot Waters", "Deeproot Pilgrimage", "Sphere Grid", "Tatyova, Benthic Druid"],
  },
  "The Swarmlord": {
    style: "aggro",
    summary: "accélérer avec les terrains et les Signets, poser des Tyranides à marqueurs +1/+1, puis attaquer en masse avec Trygon Prime, Old One Eye et Winged Hive Tyrant",
    engine: ["The Swarmlord", "Trygon Prime", "Old One Eye", "Winged Hive Tyrant", "Clamavus", "Tyranid Prime", "Magus Lucea Kane", "Tyranid Harridan", "Bone Sabres", "Hardened Scales"],
  },
  "Wilhelt, the Rotcleaver": {
    style: "value",
    summary: "poser des Zombies et leurs seigneurs, les sacrifier pour piocher avec Wilhelt, drainer à chaque mort puis submerger avec les jetons",
    engine: ["Wilhelt, the Rotcleaver", "Diregraf Captain", "Vengeful Dead", "Plague Belcher", "Undead Augur", "Headless Rider", "Death Baron", "Lord of the Accursed", "Diregraf Colossus", "Rooftop Storm", "Necroduality", "Graveborn Muse"],
  },
  "Arahbo, Roar of the World": {
    style: "aggro",
    summary: "Déployer les Chats et leurs seigneurs, profiter de l'éminence d'Arahbo, puis payer pour doubler l'attaquant avec piétinement.",
    engine: ["Arahbo, the First Fang", "Regal Caracal", "King of the Pride", "Feline Sovereign", "Brimaz, King of Oreskos", "Unnatural Growth", "Sovereign Okinec Ahau"],
  },
  "Lathiel, the Bounteous Dawn": {
    style: "aggro",
    summary: "gagner des points de vie avec les soigneurs, faire grossir les créatures avec des marqueurs +1/+1 (Lathiel en fin de tour), puis attaquer",
    engine: ["Lathiel, the Bounteous Dawn", "Rhox Faithmender", "Cleric Class", "Conclave Mentor", "Champion of Lambholt", "Essence Warden", "Soul's Attendant", "Gavony Township"],
  },
  "Giada, Font of Hope": {
    style: "aggro",
    summary: "poser Giada tôt, enchaîner des Anges de plus en plus gros et frapper dans les airs en gagnant des points de vie",
    engine: ["Giada, Font of Hope", "Lyra Dawnbringer", "Righteous Valkyrie", "Archangel of Thune", "Herald of War", "Exemplar of Light", "Sephara, Sky's Blade", "Emeria Shepherd", "Serra's Emissary"],
  },
  "Gishath, Sun's Avatar": {
    style: "aggro",
    summary: "accélérer le mana, poser Gishath puis des Dinosaures qui piétinent (chaque attaque en ramène d'autres : Gishath, Ghalta and Mavren, Quartzwood Crasher, Rhonas), les équiper avec Embercleave et frapper fort",
    engine: ["Gishath, Sun's Avatar", "Ghalta and Mavren", "Quartzwood Crasher", "Regisaur Alpha", "Palani's Hatcher", "Bonehoard Dracosaur", "God-Eternal Rhonas", "Embercleave", "Mana Reflection", "Mirari's Wake", "Intrepid Paleontologist", "Regal Behemoth"],
  },
  "Isshin, Two Heavens as One": {
    style: "aggro",
    summary: "accélérer avec les talismans, poser Isshin puis les créatures qui se déclenchent en attaquant, et submerger la table de jetons attaquants",
    engine: ["Isshin, Two Heavens as One", "Adeline, Resplendent Cathar", "Hero of Bladehold", "Leonin Warleader", "Brutal Hordechief", "Ingris Stingerquill", "Aurelia, the Warleader", "All-Out Assault", "Mishra, Claimed by Gix", "Otharri, Suns' Glory"],
  },
  "Doran, Besieged by Time": {
    style: "aggro",
    summary: "accélérer, poser des Sylvins à grosse endurance, puis attaquer avec Doran et drainer avec Jaws of Defeat",
    engine: ["Doran, Besieged by Time", "Doran, the Siege Tower", "Jaws of Defeat", "Timber Protector", "Orchard Warden", "Colfenor, the Last Yew", "Quickbeam, Upstart Ent", "Bosk Banneret", "Primal Rage", "Elemental Bond"],
  },
  "Ashling, the Limitless": {
    style: "value",
    summary: "accélérer, évoquer les Élémentaux à effet d'arrivée pour que Ashling en garde une copie, doubler les déclenchements puis submerger la table",
    engine: ["Ashling, the Limitless", "Yarok, the Desecrated", "Twinflame Travelers", "Risen Reef", "Incandescent Soulstoke", "Omnath, Locus of Rage", "Champion of the Path", "Smokebraider", "Flamebraider"],
  },
  "Alela, Cunning Conqueror": {
    style: "value",
    summary: "jouer au moment des adversaires (éphémères, éclair) pour créer des Fées, les renforcer, puis attaquer dans les airs en contrant",
    engine: ["Alela, Cunning Conqueror", "Scion of Oona", "Tegwyll, Duke of Splendor", "Obyra, Dreaming Duelist", "Bitterblossom", "Faerie Tauntings", "Bident of Thassa", "Anowon, the Ruin Thief", "Talion, the Kindly Lord"],
  },
  "Vraska, Soul of Stone": {
    style: "value",
    summary: "accélérer, lancer des sorts non-créatures pour créer des Sculptures-Trésors avec Vraska, poser des artefacts et des jetons (Thopters, Gnomes) avec Thopter Spy Network, Wanderglyph et Stridehangar Automaton, puis frapper avec Salvation Engine et Craterclaw Colossus",
    engine: ["Vraska, Soul of Stone", "Stridehangar Automaton", "Thopter Spy Network", "Illustrious Wanderglyph", "Salvation Engine", "Thousand Moons Smithy // Barracks of the Thousand", "Third Path Iconoclast", "Xorn", "Draconic Visitor", "Fateful Discovery"],
  },
  "Tam, the Possibility": {
    style: "value",
    summary: "accélérer avec les rochers et les Oath, poser des planeswalkers le plus tôt possible (Tam et Oath of Ajani réduisent leur coût), activer leurs capacités chaque tour (Oath of Teferi, Chain Veil), les protéger avec Onakke Oathkeeper et Jace, puis finir avec Kasmina qui donne ses capacités aux autres, Elspeth, Teferi ou Chandra",
    engine: ["Tam, the Possibility", "Kasmina, Enigma Sage", "Oath of Teferi", "Oath of Ajani", "The Chain Veil", "Carth the Lion", "Sanctum Lurker", "Way of the Pyromancer", "Brokers Ascendancy", "Atraxa, Praetors' Voice", "Commodore Guff", "Nicol Bolas, Dragon-God"],
  },
  "Uugguu, the Omniplasm": {
    style: "value",
    summary: "accélérer, poser des Oozes et des clones (Copycrook, Stunt Double, Pirated Copy…), sacrifier ou détruire ses propres créatures pour que Uugguu en crée deux copies 2/2, et finir avec Poison-Tip Archer, South Wind Avatar et les drains",
    engine: ["Uugguu, the Omniplasm", "Umori, the Collector", "Gelatinous Cube", "Acidic Slime", "Green Slime", "Come Back Wrong", "Saw in Half", "Birthing Ritual", "Poison-Tip Archer", "South Wind Avatar", "Grave Venerations", "Ninja Teen"],
  },
  "Witherbloom, the Balancer": {
    style: "value",
    summary: "accélérer, faire des jetons (Saprolings, Peste, Fées) et les sacrifier (Phyrexian Altar, Ashnod's Altar) pour drainer avec Zulaport Cutthroat et Ayara",
    engine: ["Witherbloom, the Balancer", "Bitterblossom", "Phyrexian Altar", "Ashnod's Altar", "Zulaport Cutthroat", "Ayara, First of Locthwain", "Dina, Essence Brewer", "Skullclamp", "Sedgemoor Witch", "Deathrite Shaman"],
  },
  "Killian, Decisive Mentor": {
    style: "value",
    summary: "poser des Auras sur ses créatures (et sur celles des adversaires, provoquées), piocher avec Killian et Mesa Enchantress, puis drainer avec Eriette",
    engine: ["Killian, Decisive Mentor", "Killian, Ink Duelist", "Eriette of the Charmed Apple", "Mesa Enchantress", "Sram, Senior Edificer", "Kor Spiritdancer", "Ondu Spiritdancer", "Psemilla, Meletian Poet", "Hateful Eidolon", "Duelist's Heritage"],
  },
  "Excava, the Risen Past": {
    style: "aggro",
    summary: "poser des créatures et des artefacts bon marché, défausser pour piocher, puis attaquer avec Excava dans les airs pour ramener des cartes du cimetière",
    engine: ["Excava, the Risen Past", "Hardened Academic", "Relic Retriever", "Gau, Feral Youth", "Tersa Lightshatter", "Smuggler's Copter", "Fable of the Mirror-Breaker", "Laelia, the Blade Reforged"],
  },
  "Kenrith, the Returned King": {
    style: "hug",
    summary: "aider tout le monde (group hug) et gagner par une victoire alternative",
    engine: ["Kenrith, the Returned King", "Howling Mine", "Rites of Flourishing", "Laboratory Maniac", "Revel in Riches"],
  },
  "Kynaios and Tiro of Meletis": {
    style: "hug",
    summary: "faire piocher et poser des terrains à toute la table, punir les attaques et les pioches adverses, finir avec Jace ou des Serpents",
    engine: ["Kynaios and Tiro of Meletis", "Font of Mythos", "Xyris, the Writhing Storm", "Kodama of the East Tree", "Gleaming Splendor", "Jace, Wielder of Mysteries"],
  },
};

const planCache = new Map<string, { plan: GamePlan; iid?: string; name?: string }>();

/** Valeur durable à partir de laquelle une carte compte comme moteur du deck (pioche, plusieurs mana, jetons + drain…). */
const ENGINE_MIN = 1.5;
/** Part de créatures (hors terrains) au-delà de laquelle le deck est agressif. */
const AGGRO_SHARE = 0.45;
/** Cartes qui meulent à partir desquelles le deck est un deck de meule. */
const MILL_CARDS = 6;

/**
 * Plan déduit du deck lui-même, sans réglage : combo s'il contient toutes les pièces d'un combo connu,
 * meule s'il a beaucoup de cartes qui meulent, agressif s'il a surtout des créatures, valeur sinon.
 * Moteur : le commandant, les pièces de ses combos et les cartes dont le texte rapporte à chaque tour.
 */
export function inferPlan(db: CardDb, s: GameState, id: number): GamePlan {
  const owned = Object.values(s.cards).filter((c) => c.owner === id);
  const cards = owned.map((c) => safe(() => cardData(db, c), undefined as Card | undefined)).filter((c): c is Card => !!c);
  const spells = cards.filter((c) => !isLand(c));
  const creatures = spells.filter((c) => isCreature(c)).length;
  const mill = spells.filter((c) => /\bmills?\b/i.test(c.oracleText)).length;
  const combos = possibleCombos(s, id);
  const pieces = new Set<string>();
  for (const k of combos) for (const piece of COMBOS[k]) for (const n of piece) pieces.add(n);
  const engine = new Set<string>(owned.filter((c) => c.isCommander).map((c) => c.name));
  for (const c of spells) if (pieces.has(c.name) || ongoingValue(c) >= ENGINE_MIN) engine.add(c.name);
  const style: PlanStyle = isGroupHug(s, id) ? "hug" : combos.size ? "combo" : mill >= MILL_CARDS ? "mill" : creatures >= AGGRO_SHARE * spells.length ? "aggro" : "value";
  return { style, summary: "plan déduit du deck", engine: [...engine] };
}

/**
 * Plan du joueur : celui écrit pour son commandant (PLANS) s'il existe, sinon le plan déduit de son deck (inferPlan).
 * Un nouveau deck n'a donc pas besoin de plan écrit à la main : PLANS ne sert qu'à affiner un deck connu.
 */
export function planOf(s: GameState, id: number, db?: CardDb): GamePlan {
  const q = s.players[id];
  const key = `${db ? "db|" : ""}${s.seed}|${id}|${q?.name}`;
  const hit = planCache.get(key);
  // Vérification : le commandant retenu est toujours là (même graine et même nom, mais autre deck).
  if (hit && (hit.iid === undefined || (s.cards[hit.iid]?.name === hit.name && s.cards[hit.iid]?.owner === id))) return hit.plan;
  const commanders = Object.values(s.cards).filter((c) => c.owner === id && c.isCommander);
  const known = commanders.find((c) => PLANS[c.name]);
  const plan = known ? PLANS[known.name] : db ? inferPlan(db, s, id) : { style: "value" as const, summary: "se développer, poser son commandant et prendre l'avantage", engine: commanders.map((c) => c.name) };
  if (planCache.size > 200) planCache.clear();
  const ref = known ?? commanders[0];
  planCache.set(key, { plan, iid: ref?.iid, name: ref?.name });
  return plan;
}

function safe<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

/** Sources de mana en jeu qui ne sont pas des terrains (elfes, rochers, Trésors exclus). */
function manaRocks(db: CardDb, s: GameState, id: number): number {
  let n = 0;
  for (const inst of battlefieldOf(s, id)) {
    const card = safe(() => cardData(db, inst), undefined);
    if (!card || isLand(card) || inst.isToken) continue;
    if (safe(() => manaOptions(db, s, inst).length > 0, false)) n++;
  }
  return n;
}

/**
 * Où en est le joueur : court terme tant qu'il a moins de 4 sources de mana,
 * long terme à partir de 7 (ou au 8e tour de table), moyen terme entre les deux.
 */
export function planPhase(db: CardDb, s: GameState, id: number): PlanPhase {
  const lands = battlefieldOf(s, id).filter((i) => safe(() => isLand(cardData(db, i)), false)).length;
  const mana = lands + manaRocks(db, s, id);
  const round = Math.ceil(s.turn / Math.max(1, s.players.length));
  if (mana >= 7 || round >= 8) return "late";
  if (mana < 4 && round <= 4) return "early";
  return "mid";
}

/** Sources de mana comptées en plus au court terme (au-delà, elles ne valent que ce qu'elles sont). */
const EARLY_ROCK_BONUS = 1.2;
const EARLY_ROCK_CAP = 4;
/** Carte-moteur en jeu, à partir du moyen terme. */
const ENGINE_BONUS = 1.2;
const ENGINE_CAP = 4;
/** Long terme, deck agressif : force totale des créatures (la pression sur la table). */
const AGGRO_PRESSURE = 0.12;
/** Deck de meule : chaque carte meulée dans la bibliothèque d'un adversaire (jusqu'à 60 cartes de moins que le départ) compte un peu. */
const MILL_CARD = 0.1;
const MILL_START = 90;
/** Long terme, deck de valeur : chaque carte en main compte un peu plus. */
const VALUE_HAND = 0.3;

/**
 * Bonus du plan de jeu pour la position du joueur `id`.
 * `combo` : la valeur de ses combos en cours (comboValue de ai.ts), renforcée au long terme pour un deck combo.
 */
export function planBonus(db: CardDb, s: GameState, id: number, combo: number): number {
  const plan = planOf(s, id, db);
  if (plan.style === "hug") return 0; // Kenrith a déjà sa propre façon de juger (isGroupHug dans ai.ts).
  const phase = planPhase(db, s, id);
  let v = 0;
  if (phase === "early") {
    v += EARLY_ROCK_BONUS * Math.min(manaRocks(db, s, id), EARLY_ROCK_CAP);
    return v;
  }
  // Deck de meule : les bibliothèques adverses qui fondent comptent à partir du moment où le moteur démarre.
  if (plan.style === "mill") {
    for (const o of s.players) if (o.id !== id && !o.lost && !sameTeam(s, o.id, id)) v += MILL_CARD * Math.min(60, Math.max(0, MILL_START - o.library.length));
  }
  const engine = new Set(plan.engine);
  let pieces = 0;
  // Le commandant compte déjà comme moteur du deck (permanentValue) : ici, les autres cartes-moteurs.
  for (const inst of battlefieldOf(s, id)) if (engine.has(inst.name) && !inst.isCommander && !inst.suppressed) pieces++;
  v += ENGINE_BONUS * Math.min(pieces, ENGINE_CAP);
  // Deck combo : dès le moyen terme, un combo assemblé (ou presque) passe avant le reste du moteur.
  if (plan.style === "combo") v += 0.5 * combo;
  if (phase === "late") {
    if (plan.style === "aggro") {
      let total = 0;
      for (const inst of battlefieldOf(s, id)) if (safe(() => isCreature(cardData(db, inst)), false)) total += Math.max(0, safe(() => power(db, s, inst), 0));
      v += AGGRO_PRESSURE * Math.min(total, 40);
    } else if (plan.style === "combo") v += 0.5 * combo;
    else if (plan.style === "value") v += VALUE_HAND * Math.min(s.players[id].hand.length, 7);
  }
  return v;
}
