import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBackend } from './helpers.js';
import docStore from '../systems/database/docStore.js';
import { loadEconomy, getAccount } from '../systems/economy/economyStore.js';
import { loadXp } from '../systems/xp/xpStore.js';
import {
  beginPvpBattle,
  PVP_COOLDOWN_MS,
  PVP_DAILY_REWARD_LIMIT,
  rewardPvpVictory
} from '../systems/pokemon/pvpRewards.js';

before(async () => {
  await docStore.init(new MemoryBackend());
  await loadEconomy();
  await loadXp();
});

test('PvP starts enforce a five-minute cooldown and stop rewards after ten matches per UTC day', async () => {
  const first = 'pvp-limit-trainer-a';
  const second = 'pvp-limit-trainer-b';
  const dayStart = Date.UTC(2026, 0, 1, 0, 0, 0);

  const initial = await beginPvpBattle([first, second], { now: dayStart });
  assert.deepEqual(initial, { allowed: true, rewardEligible: true });

  const immediateRetry = await beginPvpBattle([first, second], { now: dayStart });
  assert.equal(immediateRetry.allowed, false);
  assert.equal(immediateRetry.reason, 'cooldown');
  assert.equal(immediateRetry.remainingMs, PVP_COOLDOWN_MS);

  for (let match = 1; match < PVP_DAILY_REWARD_LIMIT; match += 1) {
    const result = await beginPvpBattle([first, second], {
      now: dayStart + match * PVP_COOLDOWN_MS
    });
    assert.equal(result.allowed, true);
    assert.equal(result.rewardEligible, true);
  }

  const eleventh = await beginPvpBattle([first, second], {
    now: dayStart + PVP_DAILY_REWARD_LIMIT * PVP_COOLDOWN_MS
  });
  assert.deepEqual(eleventh, { allowed: true, rewardEligible: false });

  const nextDay = await beginPvpBattle([first, second], {
    now: dayStart + 24 * 60 * 60_000
  });
  assert.deepEqual(nextDay, { allowed: true, rewardEligible: true });
});

test('PvP victory scales rewards and grants system loot without deducting the loser', async () => {
  const winner = { userId: 'pvp-winner-555', name: 'Winner', level: 30 };
  const loser = { userId: 'pvp-loser-666', name: 'Loser', level: 30 };

  const payout = await rewardPvpVictory(winner, loser, { eligible: true, random: () => 0 });
  assert.deepEqual(payout, { awarded: true, coins: 125, xp: 63, level: 30, rareCandy: true });

  const winnerAccount = getAccount({ number: winner.userId, lid: winner.userId });
  const loserAccount = getAccount({ number: loser.userId, lid: loser.userId });
  assert.equal(winnerAccount.coins, 125);
  assert.equal(winnerAccount.xp, 63);
  assert.equal(winnerAccount.wins, 1);
  assert.ok(winnerAccount.inventory.some((item) => /rare candy/i.test(item.itemName) && item.quantity === 1));
  assert.equal(loserAccount, null);

  const capped = await rewardPvpVictory(winner, loser, { eligible: false, random: () => 0 });
  assert.deepEqual(capped, { awarded: false, reason: 'daily_limit' });
  assert.equal(getAccount({ number: winner.userId, lid: winner.userId }).coins, 125);
});
