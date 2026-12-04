/**
 * Pokemon progression: level orbs, prestige/omega, simple item effects.
 * Uses docStore collections + economy wallet fields.
 */

import docStore from '../database/docStore.js';
import {
  COLLECTION_NAME,
  getLevelBadge
} from './constants.js';
import {
  getLevelCap,
  getPrestigeRequirements,
  getOmegaRequirements,
  removeInventoryItem,
  addInventoryItem,
  ensureAccount,
  getAccount
} from '../economy/economyStore.js';
import { getStaticData, activeSummons } from './pokemonStore.js';

async function getCollection() {
  return docStore.open(COLLECTION_NAME, () => ({}));
}

function walletOf(userKey) {
  // Prefer number/lid shape; fallback stores under bare key via getWallet paths
  return ensureAccount({ number: userKey, lid: userKey });
}

/**
 * Use a Level Orb on the highest-level copy of a named Pokémon.
 * 60% success; on success gains 1..remaining levels up to cap.
 */
export async function useLevelOrb(userKey, pokemonName) {
  const wallet = walletOf(userKey);
  const orb = (wallet.inventory || []).find((i) => i.itemName === 'Level Orb');
  if (!orb || orb.quantity <= 0) return { success: false, reason: 'no_orbs' };

  const collection = await getCollection();
  const data = collection[userKey];
  if (!data?.entries?.length) return { success: false, reason: 'no_pokemon' };

  const nameLower = pokemonName.toLowerCase();
  const candidates = data.entries
    .map((e, idx) => ({ e, idx }))
    .filter(({ e }) => e.name.toLowerCase() === nameLower && e.userId !== 'marketplace_listed');
  if (!candidates.length) return { success: false, reason: 'no_pokemon' };

  candidates.sort((a, b) => b.e.level - a.e.level);
  const { e: entry } = candidates[0];
  const cap = getLevelCap(wallet);
  if (entry.level >= cap) return { success: false, reason: 'max_level', cap };

  const removed = await removeInventoryItem(userKey, 'Level Orb', 1);
  if (!removed) return { success: false, reason: 'no_orbs' };

  // 60% success
  if (Math.random() > 0.6) {
    return {
      success: false,
      reason: 'failed',
      pokemonName: entry.name,
      level: entry.level
    };
  }

  const maxGain = cap - entry.level;
  const levelsGained = Math.floor(Math.random() * maxGain) + 1;
  const oldLevel = entry.level;
  entry.level = Math.min(entry.level + levelsGained, cap);
  docStore.touch(COLLECTION_NAME);

  return {
    success: true,
    pokemonName: entry.name,
    oldLevel,
    newLevel: entry.level,
    levelsGained,
    badge: getLevelBadge(entry.level)
  };
}

/** Enchanted Stardust: guaranteed boost, cannot use within 10 of cap. */
export async function useEnchantedStardust(userKey, pokemonName) {
  const wallet = walletOf(userKey);
  if ((wallet.prestigeLevel || 0) < 1) {
    return { success: false, reason: 'prestige_required' };
  }
  const item = (wallet.inventory || []).find((i) => i.itemName === 'Enchanted Stardust');
  if (!item || item.quantity <= 0) return { success: false, reason: 'no_stardust' };

  const collection = await getCollection();
  const data = collection[userKey];
  if (!data?.entries?.length) return { success: false, reason: 'no_pokemon' };

  const nameLower = pokemonName.toLowerCase();
  const candidates = data.entries
    .map((e) => e)
    .filter((e) => e.name.toLowerCase() === nameLower && e.userId !== 'marketplace_listed');
  if (!candidates.length) return { success: false, reason: 'no_pokemon' };
  candidates.sort((a, b) => b.level - a.level);
  const entry = candidates[0];
  const cap = getLevelCap(wallet);

  if (cap - entry.level < 10) {
    return { success: false, reason: 'too_close_to_cap', level: entry.level, cap };
  }

  const removed = await removeInventoryItem(userKey, 'Enchanted Stardust', 1);
  if (!removed) return { success: false, reason: 'no_stardust' };

  const minGain = 10;
  const maxGain = Math.max(minGain, cap - entry.level);
  const levelsGained = Math.floor(Math.random() * (maxGain - minGain + 1)) + minGain;
  const oldLevel = entry.level;
  entry.level = Math.min(entry.level + levelsGained, cap);
  docStore.touch(COLLECTION_NAME);

  return {
    success: true,
    pokemonName: entry.name,
    oldLevel,
    newLevel: entry.level,
    levelsGained
  };
}

export async function checkPrestigeEligibility(userKey) {
  const wallet = walletOf(userKey);
  const prestige = wallet.prestigeLevel || 0;
  const reqs = getPrestigeRequirements(prestige);
  const collection = await getCollection();
  const entries = (collection[userKey]?.entries || []).filter((e) => e.userId !== 'marketplace_listed');

  const total = entries.length;
  if (total < reqs.minDex) {
    return { eligible: false, reason: 'insufficient_dex', have: total, requirements: reqs, wallet };
  }

  const leveled = entries.filter((e) => e.level >= reqs.minPokemonLevel).length;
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

  return { eligible: true, requirements: reqs, wallet };
}

export async function performPrestige(userKey) {
  const check = await checkPrestigeEligibility(userKey);
  if (!check.eligible) return { success: false, reason: check.reason, ...check };

  const wallet = check.wallet;
  const reqs = check.requirements;
  if ((wallet.coins || 0) < reqs.minCoins) {
    return { success: false, reason: 'insufficient_coins' };
  }

  wallet.coins -= reqs.minCoins;
  wallet.prestigeLevel = (wallet.prestigeLevel || 0) + 1;
  wallet.totalPrestigeCount = (wallet.totalPrestigeCount || 0) + 1;
  // Reset common cooldowns
  wallet.lastDaily = null;
  wallet.lastWeekly = null;
  wallet.lastSummon = null;
  docStore.touch('economy');

  const collection = await getCollection();
  const data = collection[userKey];
  if (data?.entries) {
    for (const e of data.entries) {
      if (e.userId === 'marketplace_listed') continue;
      e.level = 1;
      e.prestigeStamp = wallet.prestigeLevel;
    }
    docStore.touch(COLLECTION_NAME);
  }

  return {
    success: true,
    newPrestige: wallet.prestigeLevel,
    newLevelCap: getLevelCap(wallet),
    coinsDeducted: reqs.minCoins
  };
}

export async function checkOmegaEligibility(userKey) {
  const wallet = walletOf(userKey);
  const omega = wallet.omegaLevel || 0;
  const reqs = typeof getOmegaRequirements === 'function'
    ? getOmegaRequirements(omega)
    : {
        minPrestige: 5 + omega * 2,
        minDex: 500 + omega * 200,
        minCoins: 2_000_000 + omega * 1_000_000
      };

  if ((wallet.prestigeLevel || 0) < (reqs.minPrestige || 5)) {
    return {
      eligible: false,
      reason: 'insufficient_prestige',
      have: wallet.prestigeLevel || 0,
      requirements: reqs,
      wallet
    };
  }

  const collection = await getCollection();
  const total = (collection[userKey]?.entries || []).filter((e) => e.userId !== 'marketplace_listed').length;
  if (total < (reqs.minDex || 500)) {
    return { eligible: false, reason: 'insufficient_dex', have: total, requirements: reqs, wallet };
  }

  if ((wallet.coins || 0) < (reqs.minCoins || 2_000_000)) {
    return {
      eligible: false,
      reason: 'insufficient_coins',
      have: wallet.coins || 0,
      requirements: reqs,
      wallet
    };
  }

  return { eligible: true, requirements: reqs, wallet };
}

export async function performOmega(userKey) {
  const check = await checkOmegaEligibility(userKey);
  if (!check.eligible) return { success: false, reason: check.reason, ...check };

  const wallet = check.wallet;
  const reqs = check.requirements;
  wallet.coins -= reqs.minCoins || 0;
  wallet.omegaLevel = (wallet.omegaLevel || 0) + 1;
  wallet.totalOmegaCount = (wallet.totalOmegaCount || 0) + 1;
  docStore.touch('economy');

  return {
    success: true,
    newOmega: wallet.omegaLevel,
    newLevelCap: getLevelCap(wallet),
    coinsDeducted: reqs.minCoins || 0
  };
}

/** Summon a specific species for the summoner only (basic). */
export function summonPokemon(groupId, summonerKey, pokemonName) {
  const staticData = getStaticData(pokemonName);
  if (!staticData) return null;

  const summon = {
    ...staticData,
    name: staticData.name,
    level: staticData.level || 50,
    summonerKey,
    triesLeft: 3,
    spawnedAt: Date.now(),
    isSummon: true
  };
  activeSummons.set(groupId, summon);
  return summon;
}

export function getSummonedSpawn(groupId) {
  return activeSummons.get(groupId) || null;
}
