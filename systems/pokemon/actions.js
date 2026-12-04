/**
 * Pokemon item & prestige actions (NEO-BOT).
 * Keeps heavy gameplay mutations out of the large pokemonStore module.
 */
import docStore from '../database/docStore.js';
import {
  COLLECTION_NAME,
  getLevelBadge
} from './constants.js';
import {
  getStaticData,
  calculateSpawnLevel,
  activeSummons,
  activeSpawns
} from './pokemonStore.js';
import { withUserMutationLock } from './userMutationLock.js';
import {
  getAccount,
  ensureAccount,
  getLevelCap,
  getPrestigeRequirements,
  removeInventoryItem,
  addInventoryItem,
  checkSummonCooldown,
  recordSummonUsage
} from '../economy/economyStore.js';

async function openCollection() {
  return docStore.open(COLLECTION_NAME, () => ({}));
}

function findEntry(collection, userKey, pokemonName) {
  const data = collection[userKey];
  if (!data?.entries?.length) return null;
  const idx = data.entries.findIndex(
    (e) => e.name.toLowerCase() === pokemonName.toLowerCase() && e.userId !== 'marketplace_listed'
  );
  if (idx === -1) return null;
  return { data, idx, entry: data.entries[idx] };
}

/** Rare Candy: deterministic +1 level, with inventory and cap validation. */
export function applyRareCandy(userKey, pokemonName) {
  return withUserMutationLock(userKey, () => applyRareCandyLocked(userKey, pokemonName));
}

async function applyRareCandyLocked(userKey, pokemonName) {
  const collection = await openCollection();
  const found = findEntry(collection, userKey, pokemonName);
  if (!found) return { success: false, reason: 'no_pokemon' };
  const wallet = getAccount({ number: userKey, lid: userKey }) || (await ensureAccount({ number: userKey }));
  const cap = getLevelCap(wallet);
  const oldLevel = found.entry.level || 1;
  if (oldLevel >= cap) return { success: false, reason: 'max_level', cap, level: oldLevel };
  const removed = await removeInventoryItem(userKey, 'Rare Candy', 1);
  if (!removed) return { success: false, reason: 'no_candy' };
  found.entry.level = oldLevel + 1;
  docStore.touch(COLLECTION_NAME);
  return { success: true, pokemonName: found.entry.name, oldLevel, newLevel: found.entry.level, levelsGained: 1, cap };
}

/** Level Orb: 60% success, +1..5 levels up to cap */
export function applyLevelOrb(userKey, pokemonName) {
  return withUserMutationLock(userKey, () => applyLevelOrbLocked(userKey, pokemonName));
}

async function applyLevelOrbLocked(userKey, pokemonName) {
  const collection = await openCollection();
  const found = findEntry(collection, userKey, pokemonName);
  if (!found) return { success: false, reason: 'no_pokemon' };

  const wallet = getAccount({ number: userKey, lid: userKey }) || (await ensureAccount({ number: userKey }));
  const removed = await removeInventoryItem(userKey, 'Level Orb', 1);
  if (!removed) return { success: false, reason: 'no_orbs' };

  const cap = getLevelCap(wallet);
  const oldLevel = found.entry.level || 1;
  if (oldLevel >= cap) {
    await addInventoryItem(userKey, 'Level Orb', 1); // refund
    return { success: false, reason: 'max_level', cap, pokemonName: found.entry.name };
  }

  // 60% success
  if (Math.random() > 0.6) {
    return { success: false, reason: 'failed', pokemonName: found.entry.name, level: oldLevel };
  }

  const gain = 1 + Math.floor(Math.random() * 5);
  const newLevel = Math.min(cap, oldLevel + gain);
  found.entry.level = newLevel;
  docStore.touch(COLLECTION_NAME);

  return {
    success: true,
    pokemonName: found.entry.name,
    oldLevel,
    newLevel,
    levelsGained: newLevel - oldLevel,
    badge: getLevelBadge(newLevel)
  };
}

/** Enchanted Stardust: guaranteed boost, cannot use within 10 of cap */
export function applyEnchantedStardust(userKey, pokemonName) {
  return withUserMutationLock(userKey, () => applyEnchantedStardustLocked(userKey, pokemonName));
}

async function applyEnchantedStardustLocked(userKey, pokemonName) {
  const collection = await openCollection();
  const found = findEntry(collection, userKey, pokemonName);
  if (!found) return { success: false, reason: 'no_pokemon' };

  const wallet = getAccount({ number: userKey }) || {};
  const removed = await removeInventoryItem(userKey, 'Enchanted Stardust', 1);
  if (!removed) return { success: false, reason: 'no_stardust' };

  const cap = getLevelCap(wallet);
  const oldLevel = found.entry.level || 1;
  if (cap - oldLevel < 10) {
    await addInventoryItem(userKey, 'Enchanted Stardust', 1);
    return { success: false, reason: 'too_close_to_cap', level: oldLevel, cap };
  }

  const gain = 10 + Math.floor(Math.random() * Math.min(20, cap - oldLevel - 9));
  const newLevel = Math.min(cap, oldLevel + gain);
  found.entry.level = newLevel;
  docStore.touch(COLLECTION_NAME);

  return {
    success: true,
    pokemonName: found.entry.name,
    oldLevel,
    newLevel,
    levelsGained: newLevel - oldLevel
  };
}

export async function checkPrestigeEligibility(userKey) {
  const wallet = getAccount({ number: userKey }) || (await ensureAccount({ number: userKey }));
  const reqs = getPrestigeRequirements(wallet.prestigeLevel || 0);
  const collection = await openCollection();
  const entries = (collection[userKey]?.entries || []).filter((entry) => entry.userId !== 'marketplace_listed');

  const total = entries.length;
  if (total < reqs.minDex) {
    return { eligible: false, reason: 'insufficient_dex', have: total, requirements: reqs, wallet };
  }

  const leveled = entries.filter((e) => (e.level || 0) >= reqs.minPokemonLevel).length;
  if (leveled < reqs.minLeveledPokemon) {
    return { eligible: false, reason: 'insufficient_leveled', have: leveled, requirements: reqs, wallet };
  }

  if ((wallet.coins || 0) < reqs.minCoins) {
    return {
      eligible: false,
      reason: 'insufficient_coins',
      have: wallet.coins || 0,
      requirements: reqs,
      wallet
    };
  }

  return { eligible: true, requirements: reqs, wallet, total, leveled };
}

export async function performPrestige(userKey) {
  return withUserMutationLock(userKey, async () => {
  const eligibility = await checkPrestigeEligibility(userKey);
  if (!eligibility.eligible) return { success: false, reason: eligibility.reason, ...eligibility };

  const wallet = eligibility.wallet;
  const reqs = eligibility.requirements;
  if ((wallet.coins || 0) < reqs.minCoins) {
    return { success: false, reason: 'insufficient_coins' };
  }

  wallet.coins -= reqs.minCoins;
  wallet.prestigeLevel = (wallet.prestigeLevel || 0) + 1;
  wallet.totalPrestigeCount = (wallet.totalPrestigeCount || 0) + 1;
  // reset cooldowns
  wallet.lastDaily = null;
  wallet.lastWeekly = null;
  wallet.lastMonthly = null;
  wallet.lastSummon = null;
  docStore.touch('economy');

  const collection = await openCollection();
  const data = collection[userKey];
  if (data?.entries) {
    for (const e of data.entries) {
      e.level = 1;
      e.prestigeStamp = wallet.prestigeLevel;
    }
    docStore.touch(COLLECTION_NAME);
  }

  const newLevelCap = getLevelCap(wallet);
  return {
    success: true,
    newPrestige: wallet.prestigeLevel,
    newLevelCap,
    coinsDeducted: reqs.minCoins
  };
  });
}

/** Summon candle: exclusive spawn for summoner */
export function getSummonedSpawn(groupId) {
  const s = activeSummons.get(groupId);
  if (!s) return null;
  return s;
}

export function summonPokemon(groupId, userKey, pokemonName) {
  const staticData = getStaticData(pokemonName);
  if (!staticData) return null;

  // Prefer a matching name variant from static data
  const level = calculateSpawnLevel(staticData) || 50;
  const summon = {
    name: staticData.name,
    level,
    cardImage: staticData.cardImage,
    spriteUrl: staticData.spriteUrl,
    types: staticData.types || [],
    hp: staticData.hp,
    description: staticData.description,
    attacks: staticData.attacks,
    abilities: staticData.abilities,
    dexId: staticData.id || staticData.dexId,
    baseStats: staticData.baseStats || null,
    isLegendary: !!staticData.isLegendary,
    isMythical: !!staticData.isMythical,
    rarity: staticData.rarity || null,
    summonerKey: userKey,
    triesLeft: 3,
    spawnedAt: Date.now(),
    isSummon: true
  };

  activeSummons.set(groupId, summon);
  // Also register as active spawn so catch flow can see it
  activeSpawns.set(groupId, {
    ...summon,
    locked: false,
    spawnedAt: Date.now()
  });

  return summon;
}

export async function applyDirtyDiaper(userKey) {
  const removed = await removeInventoryItem(userKey, 'Dirty Diaper', 1);
  if (!removed) return { success: false, reason: 'no_diaper' };
  const wallet = getAccount({ number: userKey }) || (await ensureAccount({ number: userKey }));
  wallet.diaperModeSpawns = (wallet.diaperModeSpawns || 0) + 20;
  docStore.touch('economy');
  return { success: true, totalCharges: wallet.diaperModeSpawns };
}

export async function applyLiterallyKaren(userKey) {
  const removed = await removeInventoryItem(userKey, 'Literally Karen', 1);
  if (!removed) return { success: false, reason: 'no_karen' };
  const wallet = getAccount({ number: userKey }) || (await ensureAccount({ number: userKey }));
  wallet.karenExpiry = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  docStore.touch('economy');
  return { success: true, minutes: 30 };
}

export async function applyEnchantedWand(userKey, targetKey) {
  if (userKey === targetKey) return { success: false, reason: 'invalid_target' };
  const removed = await removeInventoryItem(userKey, 'Enchanted Wand', 1);
  if (!removed) return { success: false, reason: 'no_wand' };

  const backfired = Math.random() < 0.5;
  const victimKey = backfired ? userKey : targetKey;
  const victim = getAccount({ number: victimKey }) || (await ensureAccount({ number: victimKey }));
  victim.wandBlockSpawns = 5;
  docStore.touch('economy');
  return { success: true, backfired, victimKey };
}
