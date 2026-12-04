/**
 * Pokemon Store - Core data layer for the Pokemon game.
 * Ported from Kitsune's store/pokemonStore.js, adapted for NEO-BOT's docStore.
 *
 * Data Structures:
 * - pokemon_collections: { [userKey]: { entries: [{ name, level, dexId, caughtAt, prestigeStamp }] } }
 * - pokemon_listings: { [listingId]: { sellerKey, pokemonName, level, price, entryIndex, createdAt } }
 * - pokemon_obtained_cards: [string] - globally obtained special cards
 */

import fs from 'fs';
import path from 'path';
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
import { addXp, addCoins, ensureAccount, getAccount, getRadiantCrystals, addRadiantCrystals, getLevelCap } from '../economy/economyStore.js';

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

export async function loadPokemonData() {
  if (pokemonListCache) return;

  // Dynamic import to avoid loading 19MB at startup until needed
  const { default: list } = await import('../../data/pokemon.json', { with: { type: 'json' } });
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

/**
 * Get the Pokedex ID for a Pokemon name.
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

async function getCollectionDoc() {
  await loadPokemonData();
  return docStore.open(COLLECTION_NAME, () => ({}));
}

async function getListingsDoc() {
  await loadPokemonData();
  return docStore.open(LISTINGS_NAME, () => ({}));
}

async function getObtainedCardsDoc() {
  await loadPokemonData();
  return docStore.open(OBTAINED_CARDS_NAME, () => []);
}

function normalizeUserKey(who) {
  const key = personKey(who);
  return key || (typeof who === 'string' ? who : JSON.stringify(who));
}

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

export function spawnPokemon(groupId, isMaster = false) {
  if (!pokemonListCache) {
    console.warn('[Pokemon] Attempted spawn before data loaded');
    return null;
  }

  let pkmn = null;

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
    spawnedAt: Date.now() + 999999
  };

  activeSpawns.set(groupId, spawn);

  setTimeout(() => {
    const current = activeSpawns.get(groupId);
    if (current && current.spawnedAt === spawn.spawnedAt) {
      activeSpawns.delete(groupId);
      console.log(`[Pokemon] Spawn expired in ${groupId}: ${spawn.name}`);
    }
  }, SPAWN_EXPIRY_MS);

  return spawn;
}

export async function forceSpawnPokemon(groupId, pokemonName) {
  await loadPokemonData();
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

function getObtainedCardsSync() {
  try {
    // Sync disk read is best-effort only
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

export async function attemptCatch(groupId, userKey, guessedName) {
  await loadPokemonData();

  const summon = activeSummons.get(groupId);
  let spawn = getActiveSpawn(groupId);
  let isSummonCatch = false;

  if (summon && (!spawn || spawn.isSummon || summon.name === spawn?.name)) {
    spawn = summon;
    isSummonCatch = true;
  }

  if (!spawn) {
    return { success: false, reason: 'no_spawn' };
  }
  if (spawn.locked) {
    return { success: false, reason: 'no_spawn' };
  }
  spawn.locked = true;
  const unlock = () => {
    if (activeSpawns.get(groupId) === spawn) spawn.locked = false;
    if (activeSummons.get(groupId) === spawn) spawn.locked = false;
  };

  try {
    const wallet = await ensureAccount({ number: userKey, lid: userKey });

    if ((wallet.wandBlockSpawns || 0) > 0) {
      wallet.wandBlockSpawns -= 1;
      docStore.touch('economy');
      unlock();
      return { success: false, reason: 'wand_blocked', remaining: wallet.wandBlockSpawns };
    }

    if (isSummonCatch && spawn.summonerKey && spawn.summonerKey !== userKey) {
      unlock();
      return { success: false, reason: 'summon_locked' };
    }

    if (isPokelocked(userKey)) {
      const remaining = Math.ceil(getPokelockRemaining(userKey) / 1000);
      unlock();
      return { success: false, reason: 'pokelocked', remaining };
    }

    const karenActive = wallet.karenExpiry && new Date(wallet.karenExpiry).getTime() > Date.now();
    if (!karenActive && isCatchCooledDown(groupId, userKey)) {
      const skipsLeft = getCatchCooldownRemaining(groupId, userKey);
      unlock();
      return { success: false, reason: 'catch_cooldown', skipsLeft };
    }

    if (!isSummonCatch) {
      const elapsed = Date.now() - spawn.spawnedAt;
      if (elapsed < GRACE_PERIOD_MS) {
        applyPokelock(userKey);
        const lockSecs = Math.ceil(POKELOCK_DURATION_MS / 1000);
        unlock();
        return { success: false, reason: 'too_fast', lockDuration: lockSecs };
      }
    }

    const diaperCharges = wallet.diaperModeSpawns || 0;
    const nameOk = diaperCharges > 0 ||
      (guessedName && spawn.name.toLowerCase() === guessedName.toLowerCase());
    if (!nameOk) {
      unlock();
      return { success: false, reason: 'wrong_name' };
    }
    if (diaperCharges > 0 && (!guessedName || spawn.name.toLowerCase() !== guessedName.toLowerCase())) {
      wallet.diaperModeSpawns = diaperCharges - 1;
      docStore.touch('economy');
    }

    const ballCost = isSummonCatch ? 2 : 1;
    if ((wallet.pokeballs || 0) < ballCost) {
      unlock();
      return { success: false, reason: 'no_pokeballs' };
    }
    wallet.pokeballs -= ballCost;
    docStore.touch('economy');
    const remainingBalls = wallet.pokeballs;

    let rate = BASE_CATCH_RATE;
    if (isSummonCatch) {
      const tries = spawn.triesLeft ?? 3;
      rate = tries >= 3 ? 0.5 : tries === 2 ? 0.65 : 0.75;
    }

    const catchRoll = Math.random();
    if (catchRoll > rate) {
      if (isSummonCatch) {
        spawn.triesLeft = (spawn.triesLeft ?? 3) - 1;
        if (spawn.triesLeft <= 0) {
          activeSummons.delete(groupId);
          activeSpawns.delete(groupId);
        }
      }
      unlock();
      return {
        success: false,
        reason: 'ball_failed',
        pokemonName: spawn.name,
        remainingBalls,
        triesLeft: isSummonCatch ? spawn.triesLeft : undefined
      };
    }

    activeSpawns.delete(groupId);
    if (isSummonCatch) activeSummons.delete(groupId);

    const specialNames = SPECIAL_CARDS.map(c => c.name);
    if (specialNames.includes(spawn.name.toLowerCase())) {
      const obtained = await getObtainedCardsDoc();
      const nameLower = spawn.name.toLowerCase();
      if (!obtained.includes(nameLower)) {
        obtained.push(nameLower);
        docStore.touch(OBTAINED_CARDS_NAME);
      }
    }

    if (!karenActive) applyCatchCooldown(groupId, userKey);

    const coinReward = calculateCoinReward(spawn);
    await addCoins({ number: userKey, lid: userKey }, coinReward);
    let xpResult = { level: null, levelUp: false };
    try {
      xpResult = await addXp({ number: userKey, lid: userKey }, isSummonCatch ? SUMMON_CATCH_XP : CATCH_XP, { season: true }) || xpResult;
    } catch (_) {}

    let crystalReward = 0;
    if (spawn.isMythical) crystalReward = MYTHICAL_CRYSTALS;
    else if (spawn.isLegendary) crystalReward = LEGENDARY_CRYSTALS;
    if (crystalReward > 0) {
      try { await addRadiantCrystals({ number: userKey, lid: userKey }, crystalReward); } catch (_) {}
    }

    const levelCap = getLevelCap(wallet);
    let finalLevel = spawn.level;
    if (levelCap > 100) {
      finalLevel = Math.min(levelCap, Math.max(1, Math.round(spawn.level / 100 * levelCap)));
    }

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

    const updatedWallet = getAccount({ number: userKey, lid: userKey }) || wallet;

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
        isMythical: spawn.isMythical
      },
      coinReward,
      crystalReward,
      totalCoins: updatedWallet.coins,
      totalCrystals: updatedWallet.radiantCrystals || 0,
      remainingBalls,
      levelCap,
      xpGained: isSummonCatch ? SUMMON_CATCH_XP : CATCH_XP,
      newLevel: xpResult.level,
      levelUp: xpResult.levelUp,
      wasSummon: isSummonCatch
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
  const data = collection[userKey];
  if (!data?.entries?.length) return [];

  const byName = new Map();
  for (const e of data.entries) {
    if (e.userId === 'marketplace_listed') continue;
    const key = e.name.toLowerCase();
    const prev = byName.get(key);
    if (!prev) {
      byName.set(key, { name: e.name, count: 1, bestLevel: e.level || 1, dexId: e.dexId });
    } else {
      prev.count += 1;
      if ((e.level || 1) > prev.bestLevel) prev.bestLevel = e.level || 1;
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function getUserStats(userKey) {
  const dex = await getUserPokedex(userKey);
  return {
    total: dex.reduce((s, p) => s + p.count, 0),
    unique: dex.length
  };
}

export async function getPokemonDetails(userKey, pokemonName) {
  await loadPokemonData();
  const collection = await getCollectionDoc();
  const data = collection[userKey];
  if (!data?.entries?.length) return null;

  const entries = data.entries.filter(
    (e) => e.name.toLowerCase() === pokemonName.toLowerCase() && e.userId !== 'marketplace_listed'
  );
  if (!entries.length) return null;

  const staticData = getStaticData(entries[0].name) || {};
  const bestLevel = Math.max(...entries.map((e) => e.level || 1));
  const prestigeStamp = Math.max(...entries.map((e) => e.prestigeStamp || 0));
  const prestigeMultiplier = prestigeStamp > 0 ? prestigeStamp * 5 : 1;

  let baseStats = staticData.baseStats || null;
  if (baseStats && prestigeMultiplier > 1) {
    baseStats = applyPrestigeToStats(baseStats, prestigeStamp);
  }

  return {
    name: entries[0].name,
    bestLevel,
    count: entries.length,
    entries,
    dexId: staticData.id || entries[0].dexId || 0,
    types: staticData.types || [],
    cardImage: staticData.cardImage,
    spriteUrl: staticData.spriteUrl,
    description: staticData.description,
    attacks: prestigeMultiplier > 1 ? applyPrestigeToAttacks(staticData.attacks || [], prestigeStamp) : (staticData.attacks || []),
    abilities: staticData.abilities || [],
    baseStats,
    weight: staticData.weight,
    height: staticData.height,
    genus: staticData.genus,
    isLegendary: !!staticData.isLegendary,
    isMythical: !!staticData.isMythical,
    rarity: staticData.rarity,
    prestigeMultiplier,
    inheritedPrestige: prestigeStamp
  };
}

export function getStaticData(pokemonName) {
  if (!pokemonListCache) return null;
  return pokemonListCache.find(p => p.name.toLowerCase() === pokemonName.toLowerCase()) || null;
}

/** Resolve static Pokémon data by National Dex id. */
export function getPokemonByDexId(dexId) {
  if (!pokemonListCache || dexId == null) return null;
  const id = Number(dexId);
  return pokemonListCache.find(p => Number(p.id) === id) || null;
}

/** Awaitable ensure data is loaded (boot / commands). */
export async function ensurePokemonData() {
  await loadPokemonData();
  return Boolean(pokemonListCache?.length);
}

/** Boot preload used by index.js. */
export async function loadPokemon() {
  await loadPokemonData();
}

export function isValidPokemon(name) {
  if (!name) return false;
  return metaMapCache?.hasOwnProperty(name.toLowerCase()) ?? false;
}

export async function giftPokemon(fromUserKey, toUserKey, pokemonName) {
  await loadPokemonData();
  const collection = await getCollectionDoc();

  const fromData = collection[fromUserKey];
  if (!fromData || !fromData.entries) {
    return { success: false, reason: 'not_owned' };
  }

  const entryIndex = fromData.entries.findIndex(e =>
    e.name.toLowerCase() === pokemonName.toLowerCase() && e.userId !== 'marketplace_listed'
  );
  if (entryIndex === -1) {
    return { success: false, reason: 'not_owned' };
  }

  const entry = fromData.entries[entryIndex];
  const fromWallet = getAccount({ number: fromUserKey, lid: fromUserKey }) || {};
  const fromPrestige = fromWallet.prestigeLevel || 0;
  entry.prestigeStamp = Math.max(entry.prestigeStamp || 0, fromPrestige);

  fromData.entries.splice(entryIndex, 1);

  if (!collection[toUserKey]) collection[toUserKey] = { entries: [] };
  collection[toUserKey].entries.push(entry);

  docStore.touch(COLLECTION_NAME);

  return {
    success: true,
    pokemon: { name: entry.name, level: entry.level, inheritedPrestige: entry.prestigeStamp }
  };
}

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
    e.name.toLowerCase() === pokemonName.toLowerCase() && e.userId !== 'marketplace_listed'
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
    entryIndex,
    createdAt: new Date().toISOString()
  };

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

export async function buyPokemon(buyerKey, sellerKey, pokemonName) {
  await loadPokemonData();
  if (buyerKey === sellerKey) return { success: false, reason: 'cannot_buy_own' };

  const listings = await getListingsDoc();
  const listingEntry = Object.entries(listings).find(([, L]) =>
    L.sellerKey === sellerKey && L.pokemonName.toLowerCase() === pokemonName.toLowerCase()
  );
  if (!listingEntry) return { success: false, reason: 'not_listed' };

  const [listingId, listing] = listingEntry;
  const tax = Math.ceil(listing.price * 0.18);
  const total = listing.price + tax;

  const buyerWallet = await ensureAccount({ number: buyerKey, lid: buyerKey });
  if ((buyerWallet.coins || 0) < total) {
    return { success: false, reason: 'insufficient_coins', have: buyerWallet.coins || 0, needed: total };
  }

  buyerWallet.coins -= total;
  const sellerWallet = await ensureAccount({ number: sellerKey, lid: sellerKey });
  sellerWallet.coins = (sellerWallet.coins || 0) + listing.price;
  docStore.touch('economy');

  const collection = await getCollectionDoc();
  const sellerData = collection[sellerKey];
  if (sellerData?.entries) {
    const idx = sellerData.entries.findIndex(
      (e) => e.name.toLowerCase() === listing.pokemonName.toLowerCase() && e.userId === 'marketplace_listed'
    );
    if (idx >= 0) {
      const [entry] = sellerData.entries.splice(idx, 1);
      entry.userId = undefined;
      if (!collection[buyerKey]) collection[buyerKey] = { entries: [] };
      collection[buyerKey].entries.push(entry);
    }
  }
  delete listings[listingId];
  docStore.touch(COLLECTION_NAME);
  docStore.touch(LISTINGS_NAME);

  return {
    success: true,
    pokemonName: listing.pokemonName,
    level: listing.level,
    paid: total
  };
}

export async function getTrainerLeaderboard() {
  await loadPokemonData();
  const collection = await getCollectionDoc();
  let FATHER = [];
  try {
    const cfg = await import('../../config/config.js');
    FATHER = cfg.FATHER || [];
  } catch (_) {}

  const excludeKeys = new Set();
  for (const f of FATHER) {
    excludeKeys.add(String(f));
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
      if (entry.userId === 'marketplace_listed') continue;
      totalCaught++;
      const speciesId = entry.dexId || 0;
      if (speciesId) uniqueIds.add(speciesId);
      if (entry.level > bestLevel) bestLevel = entry.level;
      sumLevels += entry.level || 0;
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

export { activeSpawns, activeSummons, activeBattles, pokeLocks, catchCooldowns, messageCounters };

export const pokemonStore = Object.freeze({
  loadPokemonData,
  ensurePokemonData,
  countMessage,
  attemptCatch,
  forceSpawnPokemon,
  getActiveSpawn,
  markSpawnSent,
  tickCatchCooldowns,
  getStaticData,
  getPokemonByDexId,
  getUserPokedex,
  getUserStats,
  getPokemonDetails,
  sellPokemon,
  buyPokemon,
  giftPokemon,
  getTrainerLeaderboard,
  get pokemonMetaMap() { return metaMapCache; }
});
