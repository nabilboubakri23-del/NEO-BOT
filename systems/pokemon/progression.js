/**
 * Progression facade — single implementation lives in actions.js
 * Keep this file so existing command imports continue to work.
 */
export {
  applyLevelOrb as useLevelOrb,
  applyRareCandy,
  applyEnchantedStardust as useEnchantedStardust,
  checkPrestigeEligibility,
  performPrestige,
  getSummonedSpawn,
  summonPokemon,
  applyDirtyDiaper,
  applyLiterallyKaren,
  applyEnchantedWand
} from './actions.js';

import docStore from '../database/docStore.js';
import { COLLECTION_NAME } from './constants.js';
import { withUserMutationLock } from './userMutationLock.js';
import {
  getLevelCap,
  getOmegaRequirements,
  ensureAccount
} from '../economy/economyStore.js';

function walletOf(userKey) {
  return ensureAccount({ number: userKey, lid: userKey });
}

export async function checkOmegaEligibility(userKey) {
  const wallet = walletOf(userKey);
  const omega = wallet.omegaLevel || 0;
  const reqs =
    typeof getOmegaRequirements === 'function'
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

  const collection = await docStore.open(COLLECTION_NAME, () => ({}));
  const entries = (collection[userKey]?.entries || []).filter(
    (e) => e.userId !== 'marketplace_listed'
  );
  const total = entries.length;
  const requiredTotal = reqs.minTotalPokemon ?? reqs.minDex ?? 500;
  if (total < requiredTotal) {
    return {
      eligible: false,
      reason: 'insufficient_total_pokemon',
      have: total,
      requirements: reqs,
      wallet
    };
  }

  const requiredLevel = reqs.minPokemonLevel ?? 1;
  const leveled = entries.filter((entry) => (entry.level || 0) >= requiredLevel).length;
  const requiredLeveled = reqs.minLeveledPokemon ?? 0;
  if (leveled < requiredLeveled) {
    return {
      eligible: false,
      reason: 'insufficient_leveled',
      have: leveled,
      requiredLevel,
      requirements: reqs,
      wallet
    };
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
  return withUserMutationLock(userKey, async () => {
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
  });
}
