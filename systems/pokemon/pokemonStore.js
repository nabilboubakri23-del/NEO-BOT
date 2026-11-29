/**
 * Pokemon Store - Core data layer for the Pokemon game.
 * Ported from Kitsune's store/pokemonStore.js, adapted for NEO-BOT's docStore.
 *
 * Data Structures:
 * - pokemon_collections: { [userKey]: { entries: [{ name, level, dexId, caughtAt, prestigeStamp }] } }
 * - pokemon_listings: { [listingId]: { sellerKey, pokemonName, level, price, entryIndex, createdAt } }
 * - pokemon_obtained_cards: [string] - globally obtained special cards
 */

import docStore from '../database/docStore.js';
import { personKey, samePerson } from '../../utils/targets.js';
import {
  COLLECTION_NAME,
  LISTINGS_NAME,
  OBTAINED_CARDS_NAME,
  SPAWN_INTERVAL,
  SPAWN_EXPIRY_MS,
  GRACE_PERIOD_MS,
  POKELOCK_DURATION_MS,
  BASE_CATCH_RATE,
  CATCH_COOLDOWN,
  SPECIAL_CARDS,
  CATCH_XP,
  SUMMON_CATCH_XP,
  MYTHICAL_CRYSTALS,
  LEGENDARY_CRYSTALS,
  getLevelBadge
} from './constants.js';
import { addXp, addCoins, ensureAccount, getAccount, getRadiantCrystals, getLevelCap } from '../economy/economyStore.js';

// In-memory state (not persisted)
const messageCounters = new Map();      // groupId -> count
const activeSpawns = new Map();         // groupId -> spawnData
const pokeLocks = new Map();            // userKey -> expiry timestamp
const catchCooldowns = new Map();       // "groupId:userKey" -> remaining catches
const activeSummons = new Map();        // groupId -> summonData
const activeBattles = new Map();        // groupId -> battleData (from battleManager)

// Lazy-loaded Pokemon list (large file)
let pokemonListCache = null;
let metaMapCache = null;
let nameToIdMapCache = null;

async function loadPokemonData() {
  if (pokemonListCache) return;

  // Dynamic import to avoid loading 19MB at startup
  const { default: list } = await import('../../data/pokemon.json');
  pokemonListCache = list;

  // Build lookup maps
  metaMapCache = {};
  nameToIdMapCache = {};

  for (const p of list) {
    if (!p.name) continue;
    const nameLower = p.name.toLowerCase();
    nameToIdMapCache[nameLower] = p.id;

    const desc = (p.description || '').toLowerCase();
    const gen = (p.genus || '').toLowerCase();
    const isLeg = p.isLegendary || desc.includes('legendary pokemon');
    const isMyth = p.isMythical || desc.includes('mythical pokemon');
    const isUB = gen.includes('beast') || gen.includes('ultra') || desc.includes('ultra beast');

    if (!metaMapCache[nameLower]) {
      metaMapCache[nameLower] = { isLeg, isMyth, isUB };
    } else {
      if (isLeg) metaMapCache[nameLower].isLeg = true;
      if (isMyth) metaMapCache[nameLower].isMyth = true;
      if (isUB) metaMapCache[nameLower].isUB = true;
    }
  }
}

// Export for commands that need direct access
export { pokemonListCache as POKEMON_LIST, metaMapCache as pokemonMetaMap, nameToIdMapCache as nameToIdMap };

// Re-export constants for convenience
export {
  COLLECTION_NAME,
  LISTINGS_NAME,
  OBTAINED_CARDS_NAME,
  SPAWN_INTERVAL,
  SPAWN_EXPIRY_MS,
  GRACE_PERIOD_MS,
  POKELOCK_DURATION_MS,
  BASE_CATCH_RATE,
  CATCH_COOLDOWN,
  SPECIAL_CARDS,
  CATCH_XP,
  SUMMON_CATCH_XP,
  MYTHICAL_CRYSTALS,
  LEGENDARY_CRYSTALS
};

// Utility functions (ported from Kitsune's pokemonStore.js)

/**
 * Get the Pokedex ID for a Pokemon name.
 * Handles variants like "shiny", "mega", "alolan", etc.
 */
export async function getDexId(pokemonName) {
  if (!pokemonName) return 0;
  await loadPokemonData();
  let name = pokemonName.toLowerCase().trim();
  if (nameToIdMapCache[name]) return nameToIdMapCache[name];
  name = name.replace(/\b(shiny|gacha|shadow|mega|gigantamax|alolan|galarian|hisuian|paldean)\b/g, '').replace(/[()[\]{}]/g, '').trim();
  if (nameToIdMapCache[name]) return nameToIdMapCache[name];
  for (const key of Object.keys(nameToIdMapCache)) {
    if (name.includes(key) || key.includes(name)) {
      return nameToIdMapCache[key];
    }
  }
  return 0;
}

/**
 * Calculate the spawn level for a Pokemon based on its base stats and other factors.
 */
export function calculateSpawnLevel(pkmn) {
  if (!pkmn) return 15;
  const bs = pkmn.baseStats || {
    hp: 50, atk: 50, def: 50, spAtk: 50, spDef: 50, speed: 50
  };
  const bst = (bs.hp || 50) + (bs.atk || 50) + (bs.def || 50) + (bs.spAtk || 50) + (bs.spDef || 50) + (bs.speed || 50);
  const bstScore = bst / 720 * 35;
  const tcgHp = parseInt(pkmn.hp) || 70;
  const hpScore = Math.min(15, tcgHp / 340 * 15);
  const capRate = pkmn.captureRate || 45;
  const capScore = (255 - capRate) / 252 * 15;
  const rarityScore = (pkmn.isLegendary ? 7.5 : 0) + (pkmn.isMythical ? 7.5 : 0);
  let growthBonus = 0;
  const gr = (pkmn.growthRate || 'medium').toLowerCase();
  if (gr === 'slow') growthBonus = 5;
  else if (gr === 'medium-slow') growthBonus = 3;
  else if (gr === 'medium') growthBonus = 2;
  else if (gr === 'medium-fast') growthBonus = 1;
  const movesList = pkmn.attacks || pkmn.moves || [];
  const maxPower = Math.max(...movesList.map(m => m.power || 0), 0);
  const moveScore = Math.min(10, maxPower / 180 * 10);
  const weight = parseFloat(pkmn.weight) || 10;
  const height = parseFloat(pkmn.height) || 1.0;
  const density = weight / (height || 1);
  const densityBonus = Math.min(5, Math.max(-5, Math.log10(density) * 1.5));
  const hapBonus = (pkmn.baseHappiness || 70) / 255 * 5;
  const tcgAttacksCount = Array.isArray(pkmn.tcgAttacks) ? pkmn.tcgAttacks.length : 0;
  const tcgBonus = Math.min(5, tcgAttacksCount * 2.5);
  let calculatedLevel = Math.round(bstScore + hpScore + capScore + rarityScore + growthBonus + moveScore + densityBonus + hapBonus + tcgBonus);
  return Math.min(100, Math.max(1, calculatedLevel));
}

/**
 * Calculate the coin reward for catching a Pokemon.
 */
export function calculateCoinReward(pkmn) {
  if (!pkmn) return 50;
  const bs = pkmn.baseStats || {
    hp: 50, atk: 50, def: 50, spAtk: 50, spDef: 50, speed: 50
  };
  const bst = (bs.hp || 50) + (bs.atk || 50) + (bs.def || 50) + (bs.spAtk || 50) + (bs.spDef || 50) + (bs.speed || 50);
  const bstCoins = bst / 720 * 220;
  const rarityCoins = (pkmn.isLegendary ? 160 : 0) + (pkmn.isMythical ? 200 : 0);
  const capRate = pkmn.captureRate || 45;
  const capCoins = (255 - capRate) / 252 * 80;
  const tcgHp = parseInt(pkmn.hp) || 70;
  const hpCoins = Math.min(50, tcgHp / 340 * 50);
  const movesList = pkmn.attacks || pkmn.moves || [];
  const maxPower = Math.max(...movesList.map(m => m.power || 0), 0);
  const moveCoins = Math.min(50, maxPower / 180 * 50);
  const baseReward = bstCoins + rarityCoins + capCoins + hpCoins + moveCoins;
  const variance = Math.floor(Math.random() * 41) - 20;
  const finalCoins = Math.round(baseReward + variance);
  return Math.min(650, Math.max(30, finalCoins));
}

/**
 * Get or create a user's Pokemon collection document.
 * Returns the live in-memory object (changes auto-saved via docStore.touch).
 */
async function getCollectionDoc() {
  await loadPokemonData();
  return docStore.open(COLLECTION_NAME, () => ({}));
}

/**
 * Get or create the marketplace listings document.
 */
async function getListingsDoc() {
  await loadPokemonData();
  return docStore.open(LISTINGS_NAME, () => ({}));
}

/**
 * Get or create the obtained special cards document.
 */
async function getObtainedCardsDoc() {
  await loadPokemonData();
  return docStore.open(OBTAINED_CARDS_NAME, () => []);
}

/**
 * Normalize a user identifier to a consistent key for docStore.
 * Uses personKey from utils/targets.js which returns "{number}:{lid}".
 */
function normalizeUserKey(who) {
  const key = personKey(who);
  return key || (typeof who === 'string' ? who : JSON.stringify(who));
}

/**
 * Check if a user is pokelocked (caught too fast).
 */
export function isPokelocked(userKey) {
  const expiry = pokeLocks.get(userKey);
  if (!expiry) return false;
  if (Date.now() >= expiry) {
    pokeLocks.delete(userKey);
    return false;
  }
  return true;
}

export function getPokelockRemaining(userKey) {
  const expiry = pokeLocks.get(userKey);
  if (!expiry) return 0;
  const remaining = expiry - Date.now();
  return remaining > 0 ? remaining : 0;
}

export function applyPokelock(userKey) {
  pokeLocks.set(userKey, Date.now() + POKELOCK_DURATION_MS);
}

/**
 * Catch cooldown per group per user (max 2 catches per spawn).
 */
export function isCatchCooledDown(groupId, userKey) {
  const key = `${groupId}:${userKey}`;
  return (catchCooldowns.get(key) || 0) > 0;
}

export function getCatchCooldownRemaining(groupId, userKey) {
  const key = `${groupId}:${userKey}`;
  return catchCooldowns.get(key) || 0;
}

export function applyCatchCooldown(groupId, userKey) {
  const key = `${groupId}:${userKey}`;
  catchCooldowns.set(key, CATCH_COOLDOWN);
}

export function tickCatchCooldowns(groupId) {
  const prefix = `${groupId}:`;
  for (const [key, value] of catchCooldowns.entries()) {
    if (key.startsWith(prefix) && value > 0) {
      const newValue = value - 1;
      if (newValue <= 0) {
        catchCooldowns.delete(key);
      } else {
        catchCooldowns.set(key, newValue);
      }
    }
  }
}

/**
 * Count a message in a group; spawn a Pokemon every SPAWN_INTERVAL messages.
 * Called from message handler for every group message.
 */
export async function countMessage(groupId, isMaster = false) {
  await loadPokemonData();

  if (!messageCounters.has(groupId)) messageCounters.set(groupId, 0);
  const count = messageCounters.get(groupId) + 1;
  messageCounters.set(groupId, count);

  if (count >= SPAWN_INTERVAL) {
    messageCounters.set(groupId, 0);
    const spawn = spawnPokemon(groupId, isMaster);
    if (spawn) {
      tickCatchCooldowns(groupId);
    }
    return spawn;
  }
  return null;
}

/**
 * Spawn a random Pokemon in a group.
 */
export function spawnPokemon(groupId, isMaster = false) {
  if (!pokemonListCache) {
    console.warn('[Pokemon] Attempted spawn before data loaded');
    return null;
  }

  let pkmn = null;

  // 25% chance for special card (if not globally obtained)
  if (Math.random() < 0.25) {
    const obtainedCards = getObtainedCardsSync();
    const availableSpecials = SPECIAL_CARDS.filter(c => !obtainedCards.includes(c.name));
    if (availableSpecials.length > 0) {
      const totalWeight = availableSpecials.reduce((sum, card) => sum + card.weight, 0);
      let rand = Math.random() * totalWeight;
      for (const card of availableSpecials) {
        if (rand < card.weight) {
          pkmn = pokemonListCache.find(p => p.name.toLowerCase() === card.name);
          break;
        }
        rand -= card.weight;
      }
    }
  }

  // Regular spawn
  if (!pkmn) {
    let spawnableList = pokemonListCache.filter(p => p.isSpawnable !== false);
    if (isMaster && Math.random() < 0.05) {
      const rareList = spawnableList.filter(p => p.isLegendary || p.isMythical);
      if (rareList.length > 0) spawnableList = rareList;
    }
    pkmn = spawnableList[Math.floor(Math.random() * spawnableList.length)];
  }

  if (!pkmn) return null;

  const level = calculateSpawnLevel(pkmn);
  const spawn = {
    name: pkmn.name,
    level,
    cardImage: pkmn.cardImage,
    spriteUrl: pkmn.spriteUrl,
    types: pkmn.types,
    hp: pkmn.hp,
    description: pkmn.description,
    attacks: pkmn.attacks,
    abilities: pkmn.abilities,
    dexId: pkmn.id,
    baseStats: pkmn.baseStats || null,
    weight: pkmn.weight || null,
    height: pkmn.height || null,
    genus: pkmn.genus || null,
    captureRate: pkmn.captureRate || null,
    isLegendary: pkmn.isLegendary || false,
    isMythical: pkmn.isMythical || false,
    rarity: pkmn.rarity || null,
    spawnedAt: Date.now() + 999999 // Mark as not yet sent
  };

  activeSpawns.set(groupId, spawn);

  // Auto-expire after 2 minutes
  setTimeout(() => {
    const current = activeSpawns.get(groupId);
    if (current && current.spawnedAt === spawn.spawnedAt) {
      activeSpawns.delete(groupId);
      console.log(`[Pokemon] Spawn expired in ${groupId}: ${spawn.name}`);
    }
  }, SPAWN_EXPIRY_MS);

  return spawn;
}

/**
 * Force spawn a specific Pokemon (admin command).
 */
export function forceSpawnPokemon(groupId, pokemonName) {
  if (!pokemonListCache) return null;

  const pkmn = pokemonListCache.find(p => p.name.toLowerCase() === pokemonName.toLowerCase());
  if (!pkmn) return null;

  const level = calculateSpawnLevel(pkmn);
  const spawn = {
    name: pkmn.name,
    level,
    cardImage: pkmn.cardImage,
    spriteUrl: pkmn.spriteUrl,
    types: pkmn.types,
    hp: pkmn.hp,
    description: pkmn.description,
    attacks: pkmn.attacks,
    abilities: pkmn.abilities,
    dexId: pkmn.id,
    baseStats: pkmn.baseStats || null,
    weight: pkmn.weight || null,
    height: pkmn.height || null,
    genus: pkmn.genus || null,
    captureRate: pkmn.captureRate || null,
    isLegendary: pkmn.isLegendary || false,
    isMythical: pkmn.isMythical || false,
    rarity: pkmn.rarity || null,
    spawnedAt: Date.now() + 999999
  };

  activeSpawns.set(groupId, spawn);

  setTimeout(() => {
    const current = activeSpawns.get(groupId);
    if (current && current.spawnedAt === spawn.spawnedAt) {
      activeSpawns.delete(groupId);
      console.log(`[Pokemon] Force spawn expired in ${groupId}: ${spawn.name}`);
    }
  }, SPAWN_EXPIRY_MS);

  return spawn;
}

export function markSpawnSent(groupId) {
  const spawn = activeSpawns.get(groupId);
  if (spawn) {
    spawn.spawnedAt = Date.now();
  }
}

export function getActiveSpawn(groupId) {
  const spawn = activeSpawns.get(groupId);
  if (!spawn) return null;
  if (Date.now() - spawn.spawnedAt > SPAWN_EXPIRY_MS) {
    activeSpawns.delete(groupId);
    return null;
  }
  return spawn;
}

// Synchronous version for spawn logic (reads from file cache)
function getObtainedCardsSync() {
  try {
    const fs = require('fs');
    const path = require('path');
    const dataDir = process.env.SUBBOT_WORKER === '1' && process.env.BOT_DATA_DIR
      ? process.env.BOT_DATA_DIR
      : path.join(process.cwd(), 'data');
    const file = path.join(dataDir, 'pokemon_obtained_cards.json');
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (e) {}
  return [];
}

/**
 * Attempt to catch the active spawn.
 * Returns { success, reason?, pokemon?, coinReward?, crystalReward?, totalCoins?, totalCrystals?, remainingBalls?, levelCap?, diaperTriesLeft? }
 */
export async function attemptCatch(groupId, userKey, guessedName) {
  await loadPokemonData();

  const spawn = getActiveSpawn(groupId);
  if (!spawn) {
    return { success: false, reason: 'no_spawn' };
  }
  if (spawn.locked) {
    return { success: false, reason: 'no_spawn' };
  }
  spawn.locked = true;
  const unlock = () => {
    if (activeSpawns.get(groupId) === spawn) spawn.locked = false;
  };

  try {
    // Check pokelock
    if (isPokelocked(userKey)) {
      const remaining = Math.ceil(getPokelockRemaining(userKey) / 1000);
      unlock();
      return { success: false, reason: 'pokelocked', remaining };
    }

    // Check catch cooldown (max 2 per spawn)
    if (isCatchCooledDown(groupId, userKey)) {
      const skipsLeft = getCatchCooldownRemaining(groupId, userKey);
      unlock();
      return { success: false, reason: 'catch_cooldown', skipsLeft };
    }

    // Grace period - prevent sniping
    const elapsed = Date.now() - spawn.spawnedAt;
    if (elapsed < GRACE_PERIOD_MS) {
      applyPokelock(userKey);
      const lockSecs = Math.ceil(POKELOCK_DURATION_MS / 1000);
      unlock();
      return { success: false, reason: 'too_fast', lockDuration: lockSecs };
    }

    // Check name match (case-insensitive)
    if (spawn.name.toLowerCase() !== guessedName.toLowerCase()) {
      unlock();
      return { success: false, reason: 'wrong_name' };
    }

    // Check pokeballs via economy
    const wallet = await ensureAccount({ key: userKey });
    if ((wallet.pokeballs || 0) <= 0) {
      unlock();
      return { success: false, reason: 'no_pokeballs' };
    }

    // Consume pokeball
    wallet.pokeballs -= 1;
    docStore.touch('economy');
    const remainingBalls = wallet.pokeballs;

    // Catch roll (85% base chance)
    const catchRoll = Math.random();
    if (catchRoll > BASE_CATCH_RATE) {
      unlock();
      return { success: false, reason: 'ball_failed', pokemonName: spawn.name, remainingBalls };
    }

    // SUCCESS - Remove spawn
    activeSpawns.delete(groupId);

    // Mark special cards as obtained
    const specialNames = SPECIAL_CARDS.map(c => c.name);
    if (specialNames.includes(spawn.name.toLowerCase())) {
      const obtained = await getObtainedCardsDoc();
      const nameLower = spawn.name.toLowerCase();
      if (!obtained.includes(nameLower)) {
        obtained.push(nameLower);
        docStore.touch(OBTAINED_CARDS_NAME);
      }
    }

    // Apply cooldown
    applyCatchCooldown(groupId, userKey);

    // Rewards
    const coinReward = calculateCoinReward(spawn);
    await addCoins({ key: userKey }, coinReward);
    const xpResult = await addXp({ key: userKey }, CATCH_XP, { season: true });

    let crystalReward = 0;
    if (spawn.isMythical) crystalReward = MYTHICAL_CRYSTALS;
    else if (spawn.isLegendary) crystalReward = LEGENDARY_CRYSTALS;

    if (crystalReward > 0) {
      await addRadiantCrystals({ key: userKey }, crystalReward);
    }

    // Level cap based on prestige/omega (from wallet)
    const levelCap = getLevelCap(wallet);
    let finalLevel = spawn.level;
    if (levelCap > 100) {
      finalLevel = Math.min(levelCap, Math.max(1, Math.round(spawn.level / 100 * levelCap)));
    }

    // Add to collection
    const collection = await getCollectionDoc();
    if (!collection[userKey]) collection[userKey] = { entries: [] };

    const entry = {
      name: spawn.name,
      level: finalLevel,
      dexId: spawn.dexId,
      caughtAt: new Date().toISOString(),
      prestigeStamp: wallet.prestigeLevel || 0
    };
    collection[userKey].entries.push(entry);
    docStore.touch(COLLECTION_NAME);

    const updatedWallet = await getAccount({ key: userKey });

    return {
      success: true,
      pokemon: {
        name: spawn.name,
        level: finalLevel,
        cardImage: spawn.cardImage,
        spriteUrl: spawn.spriteUrl,
        types: spawn.types,
        hp: spawn.hp,
        description: spawn.description,
        attacks: spawn.attacks,
        abilities: spawn.abilities,
        dexId: spawn.dexId,
        baseStats: spawn.baseStats,
        weight: spawn.weight,
        height: spawn.height,
        genus: spawn.genus,
        isLegendary: spawn.isLegendary,
        isMythical: spawn.isMythical,
        dbId: entry._id
      },
      coinReward,
      crystalReward,
      totalCoins: updatedWallet.coins,
      totalCrystals: updatedWallet.radiantCrystals || 0,
      remainingBalls,
      levelCap,
      xpGained: CATCH_XP,
      newLevel: xpResult.level,
      levelUp: xpResult.levelUp
    };
  } finally {
    unlock();
  }
}

/**
 * Get a user's full Pokedex (aggregated by species).
 */
export async function getUserPokedex(userKey) {
  await loadPokemonData();
  const collection = await getCollectionDoc();
  const userData = collection[userKey];
  if (!userData || !userData.entries || userData.entries.length === 0) {
    return [];
  }

  const dex = {};
  for (const entry of userData.entries) {
    const name = entry.name;
    if (!dex[name]) {
      dex[name] = { name, count: 0, bestLevel: 0, entries: [] };
    }
    dex[name].count++;
    if (entry.level > dex[name].bestLevel) dex[name].bestLevel = entry.level;
    dex[name].entries.push({ level: entry.level, caughtAt: entry.caughtAt, id: entry._id });
  }

  return Object.values(dex).sort((a, b) => b.bestLevel - a.bestLevel);
}

/**
 * Get detailed info about a specific Pokemon in user's collection.
 */
export async function getPokemonDetails(userKey, pokemonName) {
  await loadPokemonData();
  const collection = await getCollectionDoc();
  const userData = collection[userKey];
  if (!userData || !userData.entries) return null;

  const entries = userData.entries.filter(e =>
    e.name.toLowerCase() === pokemonName.toLowerCase()
  ).sort((a, b) => b.level - a.level);

  if (entries.length === 0) return null;

  const staticData = pokemonListCache.find(p => p.name.toLowerCase() === pokemonName.toLowerCase());
  const wallet = await getAccount({ key: userKey });
  const ownerPrestige = wallet.prestigeLevel || 0;
  const bestEntry = entries[0];
  const effectivePrestige = Math.max(ownerPrestige, bestEntry.prestigeStamp || 0);
  const mult = getPrestigeMultiplier(effectivePrestige);

  const rawStats = staticData?.baseStats || null;
  const boostedStats = rawStats ? applyPrestigeToStats(rawStats, effectivePrestige) : null;
  const rawAttacks = staticData?.attacks || [];
  const boostedAttacks = applyPrestigeToAttacks(rawAttacks, effectivePrestige);

  const rawHp = staticData?.hp || '??';
  let boostedHp = rawHp;
  if (rawHp !== '??' && !isNaN(parseInt(rawHp)) && mult > 1) {
    boostedHp = Math.floor(parseInt(rawHp) * mult).toString();
  }

  return {
    name: entries[0].name,
    count: entries.length,
    bestLevel: entries[0].level,
    entries: entries.map(e => ({ level: e.level, caughtAt: e.caughtAt })),
    cardImage: staticData?.cardImage || null,
    spriteUrl: staticData?.spriteUrl || null,
    types: staticData?.types || [],
    hp: boostedHp,
    description: staticData?.description || 'A mysterious Pokémon.',
    attacks: boostedAttacks,
    abilities: staticData?.abilities || [],
    dexId: staticData?.id || 0,
    baseStats: boostedStats,
    weight: staticData?.weight || null,
    height: staticData?.height || null,
    genus: staticData?.genus || null,
    captureRate: staticData?.captureRate || null,
    isLegendary: staticData?.isLegendary || false,
    isMythical: staticData?.isMythical || false,
    rarity: staticData?.rarity || null,
    growthRate: staticData?.growthRate || null,
    prestigeMultiplier: mult,
    inheritedPrestige: bestEntry.prestigeStamp || 0
  };
}

/**
 * Get user's collection stats (total caught, unique species).
 */
export async function getUserStats(userKey) {
  const collection = await getCollectionDoc();
  const userData = collection[userKey];
  if (!userData || !userData.entries) {
    return { total: 0, unique: 0 };
  }

  const uniqueIds = new Set();
  for (const entry of userData.entries) {
    const speciesId = entry.dexId || getDexId(entry.name);
    if (speciesId) uniqueIds.add(speciesId);
  }

  return {
    total: userData.entries.length,
    unique: uniqueIds.size
  };
}

/**
 * Get static Pokemon data by name.
 */
export function getStaticData(pokemonName) {
  if (!pokemonListCache) return null;
  return pokemonListCache.find(p => p.name.toLowerCase() === pokemonName.toLowerCase()) || null;
}

/**
 * Check if a name is a valid Pokemon.
 */
export function isValidPokemon(name) {
  if (!name) return false;
  return metaMapCache?.hasOwnProperty(name.toLowerCase()) ?? false;
}

/**
 * Gift a Pokemon from one user to another.
 */
export async function giftPokemon(fromUserKey, toUserKey, pokemonName) {
  await loadPokemonData();
  const collection = await getCollectionDoc();

  const fromData = collection[fromUserKey];
  if (!fromData || !fromData.entries) {
    return { success: false, reason: 'not_owned' };
  }

  const entryIndex = fromData.entries.findIndex(e =>
    e.name.toLowerCase() === pokemonName.toLowerCase()
  );
  if (entryIndex === -1) {
    return { success: false, reason: 'not_owned' };
  }

  const entry = fromData.entries[entryIndex];
  const fromWallet = await getAccount({ key: fromUserKey });
  const fromPrestige = fromWallet.prestigeLevel || 0;
  entry.prestigeStamp = Math.max(entry.prestigeStamp || 0, fromPrestige);

  // Remove from sender
  fromData.entries.splice(entryIndex, 1);

  // Add to recipient
  if (!collection[toUserKey]) collection[toUserKey] = { entries: [] };
  collection[toUserKey].entries.push(entry);

  docStore.touch(COLLECTION_NAME);

  return {
    success: true,
    pokemon: { name: entry.name, level: entry.level, inheritedPrestige: entry.prestigeStamp }
  };
}

/**
 * List a Pokemon for sale on the marketplace.
 */
export async function sellPokemon(sellerKey, cost, pokemonName) {
  await loadPokemonData();

  if (isNaN(cost) || cost <= 0) {
    return { success: false, reason: 'invalid_price' };
  }

  const collection = await getCollectionDoc();
  const sellerData = collection[sellerKey];
  if (!sellerData || !sellerData.entries) {
    return { success: false, reason: 'not_owned' };
  }

  const entryIndex = sellerData.entries.findIndex(e =>
    e.name.toLowerCase() === pokemonName.toLowerCase()
  );
  if (entryIndex === -1) {
    return { success: false, reason: 'not_owned' };
  }

  const entry = sellerData.entries[entryIndex];
  const listings = await getListingsDoc();
  const listingId = `listing_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  listings[listingId] = {
    sellerKey,
    pokemonName: entry.name,
    level: entry.level,
    price: cost,
    entryIndex, // Index in seller's collection at time of listing
    createdAt: new Date().toISOString()
  };

  // Mark as listed (change userKey to special value)
  entry.userId = 'marketplace_listed';
  docStore.touch(COLLECTION_NAME);
  docStore.touch(LISTINGS_NAME);

  return {
    success: true,
    pokemonName: entry.name,
    level: entry.level,
    price: cost,
    listingId
  };
}

/**
 * Buy a Pokemon from the marketplace.
 */
export async function buyPokemon(buyerKey, sellerKey, pokemonName) {
  await loadPokemonData();

  if (samePerson({ key: buyerKey }, { key: sellerKey })) {
    return { success: false, reason: 'buy_self' };
  }

  const listings = await getListingsDoc();
  const listingEntry = Object.entries(listings).find(([id, l]) =>
    l.sellerKey === sellerKey && l.pokemonName.toLowerCase() === pokemonName.toLowerCase()
  );

  if (!listingEntry) {
    return { success: false, reason: 'listing_not_found' };
  }

  const [listingId, listing] = listingEntry;
  const buyerWallet = await ensureAccount({ key: buyerKey });
  const sellerWallet = await ensureAccount({ key: sellerKey });

  // Tax: 18% to "father" (bot owner)
  const TAX_RATE = 0.18;
  const taxAmount = Math.ceil(listing.price * TAX_RATE);
  const totalCost = listing.price + taxAmount;

  if (buyerWallet.coins < totalCost) {
    return {
      success: false,
      reason: 'insufficient_coins',
      needed: totalCost,
      have: buyerWallet.coins,
      basePrice: listing.price,
      taxAmount
    };
  }

  // Transfer coins
  buyerWallet.coins -= totalCost;
  sellerWallet.coins += listing.price;
  docStore.touch('economy');

  // Move Pokemon to buyer
  const collection = await getCollectionDoc();
  const sellerData = collection[sellerKey];
  if (!sellerData || !sellerData.entries || !sellerData.entries[listing.entryIndex]) {
    delete listings[listingId];
    docStore.touch(LISTINGS_NAME);
    return { success: false, reason: 'pokemon_not_found' };
  }

  const entry = sellerData.entries[listing.entryIndex];
  const sellerPrestige = sellerWallet.prestigeLevel || 0;
  entry.prestigeStamp = Math.max(entry.prestigeStamp || 0, sellerPrestige);

  sellerData.entries.splice(listing.entryIndex, 1);
  if (!collection[buyerKey]) collection[buyerKey] = { entries: [] };
  collection[buyerKey].entries.push(entry);

  delete listings[listingId];
  docStore.touch(COLLECTION_NAME);
  docStore.touch(LISTINGS_NAME);

  return {
    success: true,
    pokemonName: listing.pokemonName,
    level: listing.level,
    price: listing.price,
    basePrice: listing.price,
    taxAmount,
    totalCost
  };
}

/**
 * Get trainer leaderboard (top by score).
 */
export async function getTrainerLeaderboard() {
  await loadPokemonData();
  const collection = await getCollectionDoc();
  const { FATHER } = await import('../../config/config.js');

  const excludeKeys = new Set();
  for (const f of FATHER) {
    excludeKeys.add(f);
    excludeKeys.add(`${f}@c.us`);
    excludeKeys.add(`${f}@s.whatsapp.net`);
  }

  const userStats = {};
  for (const [userKey, data] of Object.entries(collection)) {
    if (excludeKeys.has(userKey)) continue;
    if (!data.entries) continue;

    let totalCaught = 0;
    const uniqueIds = new Set();
    let bestLevel = 0;
    let sumLevels = 0;

    for (const entry of data.entries) {
      totalCaught++;
      const speciesId = entry.dexId || getDexId(entry.name);
      if (speciesId) uniqueIds.add(speciesId);
      if (entry.level > bestLevel) bestLevel = entry.level;
      sumLevels += entry.level;
    }

    const uniqueCount = uniqueIds.size;
    const avgLevel = totalCaught > 0 ? Math.round(sumLevels / totalCaught) : 0;
    const score = uniqueCount * 150 + totalCaught * 35 + bestLevel * 10 + avgLevel;

    userStats[userKey] = { userKey, totalCaught, uniqueCount, bestLevel, avgLevel, score };
  }

  return Object.values(userStats)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
}

// Prestige/Omega helpers (from economyStore)
export function getPrestigeMultiplier(prestigeLevel) {
  if (!prestigeLevel || prestigeLevel <= 0) return 1;
  return prestigeLevel * 5;
}

export function applyPrestigeToStats(baseStats, prestigeLevel) {
  if (!baseStats) return null;
  const mult = getPrestigeMultiplier(prestigeLevel);
  if (mult <= 1) return { ...baseStats };
  const boosted = {};
  for (const key in baseStats) {
    boosted[key] = Math.floor(baseStats[key] * mult);
  }
  return boosted;
}

export function applyPrestigeToAttacks(attacks, prestigeLevel) {
  if (!attacks || !Array.isArray(attacks)) return attacks;
  const mult = getPrestigeMultiplier(prestigeLevel);
  if (mult <= 1) return attacks;
  return attacks.map(atk => {
    if (atk && typeof atk.power === 'number' && atk.power > 0) {
      return { ...atk, power: Math.floor(atk.power * mult) };
    }
    return atk;
  });
}

// Export in-memory state for battle manager
export { activeSpawns, activeSummons, activeBattles, pokeLocks, catchCooldowns, messageCounters };

// Backward-compatible facade used by the current Pokemon commands and message handler.
export const pokemonStore = Object.freeze({
  countMessage,
  attemptCatch,
  forceSpawnPokemon,
  getActiveSpawn,
  markSpawnSent,
  tickCatchCooldowns,
  getStaticData,
  getUserPokedex,
  getUserStats,
  getPokemonDetails,
  sellPokemon,
  buyPokemon,
  get pokemonMetaMap() { return metaMapCache; }
});
