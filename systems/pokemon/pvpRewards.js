import docStore from '../database/docStore.js';
import { addInventoryItem, rewardWin } from '../economy/economyStore.js';
import { personKey } from '../../utils/targets.js';
import { withUserMutationLocks } from './userMutationLock.js';

const STORE = 'pokemon_pvp_battles';
export const PVP_COOLDOWN_MS = 5 * 60_000;
export const PVP_DAILY_REWARD_LIMIT = 10;
const MAX_REWARDED_LEVEL = 100;

let state = null;
let opening = null;

const userKeyOf = (who) => {
  if (typeof who === 'string') return who.trim();
  if (!who || typeof who !== 'object') return '';
  return personKey(who);
};
const utcDay = (now) => new Date(now).toISOString().slice(0, 10);

async function getState() {
  if (state) return state;
  opening ||= docStore.open(STORE, () => ({}));
  try {
    state = await opening;
    return state;
  } finally {
    opening = null;
  }
}

const readRecord = (db, key, day) => {
  const saved = db[key] || {};
  return {
    lastBattleAt: Number(saved.lastBattleAt) || 0,
    day: saved.day === day ? day : '',
    played: saved.day === day ? Math.max(0, Number(saved.played) || 0) : 0
  };
};

/** Start an accepted PvP match under both trainers' mutation locks. */
export async function beginPvpBattle(players, { now = Date.now() } = {}) {
  const keys = [...new Set((players || []).map(userKeyOf).filter(Boolean))].sort();
  if (keys.length !== 2) return { allowed: false, reason: 'identity' };

  return withUserMutationLocks(keys, async () => {
    const db = await getState();
    const day = utcDay(now);
    const records = keys.map((key) => ({ key, record: readRecord(db, key, day) }));
    const blocked = records
      .map(({ key, record }) => ({ key, remainingMs: record.lastBattleAt + PVP_COOLDOWN_MS - now }))
      .filter((entry) => entry.remainingMs > 0)
      .sort((a, b) => b.remainingMs - a.remainingMs)[0];
    if (blocked) return { allowed: false, reason: 'cooldown', remainingMs: blocked.remainingMs };

    const rewardEligible = records.every(({ record }) => record.played < PVP_DAILY_REWARD_LIMIT);
    for (const { key, record } of records) {
      db[key] = {
        day,
        played: Math.min(PVP_DAILY_REWARD_LIMIT, record.played + 1),
        lastBattleAt: now
      };
    }
    docStore.touch(STORE);
    return { allowed: true, rewardEligible };
  });
}

/** Remaining cooldown for a trainer, or zero when they may start another match. */
export async function pvpCooldownRemaining(who, { now = Date.now() } = {}) {
  const key = userKeyOf(who);
  if (!key) return 0;
  const db = await getState();
  const record = db[key];
  return Math.max(0, (Number(record?.lastBattleAt) || 0) + PVP_COOLDOWN_MS - now);
}

/** Mint a level-scaled victory reward; the defeated trainer never loses coins or items. */
export async function rewardPvpVictory(winner, loser, { eligible = false, random = Math.random } = {}) {
  if (!eligible) return { awarded: false, reason: 'daily_limit' };
  const winnerKey = userKeyOf(winner?.userId);
  if (!winnerKey) return { awarded: false, reason: 'identity' };

  const level = Math.max(1, Math.min(MAX_REWARDED_LEVEL,
    Math.round(((Number(winner.level) || 1) + (Number(loser?.level) || 1)) / 2)));
  const coins = Math.round(50 + 2.5 * level);
  const xp = Math.round(25 + 1.25 * level);
  rewardWin({ number: winnerKey, lid: winnerKey }, { coins, xp, name: winner.name || '' });

  let rareCandy = false;
  const dropChance = 0.05 + 0.1 * (level / MAX_REWARDED_LEVEL);
  if (random() < dropChance) {
    try {
      await addInventoryItem(winnerKey, 'Rare Candy', 1);
      rareCandy = true;
    } catch (error) {
      console.error('[PvP] Rare Candy reward could not be delivered:', error);
    }
  }

  return { awarded: true, coins, xp, level, rareCandy };
}
