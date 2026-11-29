import docStore from '../database/docStore.js';
import { getOwners } from '../owners/ownerStore.js';
import { listStoredRanks } from './rankStore.js';

/**
 * Maximum holders per rank (granted ranks only; ranks earned with XP are not counted).
 * Creators are fixed at two: the bot account + one second creator.
 * Only the bot account changes these numbers (".rank limit <rank> <n>").
 */

const NAME = 'rankLimits';
export const MAX_CREATORS = 2;
export const DEFAULT_LIMITS = Object.freeze({ owner: 5, moderator: 10, vip: 20, premium: 50 });
export const LIMIT_RANGE = Object.freeze({ min: 0, max: 500 });
let doc = null;

export const loadRankLimits = async () => {
    doc = await docStore.open(NAME, () => ({}));
    return doc;
};

export const limitFor = (rank) => (Object.hasOwn(DEFAULT_LIMITS, rank) ? (Number.isInteger(doc?.[rank]) ? doc[rank] : DEFAULT_LIMITS[rank]) : Infinity);

export const setLimit = (rank, value) => {
    if (!Object.hasOwn(DEFAULT_LIMITS, rank)) throw new Error(`No limit for "${rank}". Ranks: ${Object.keys(DEFAULT_LIMITS).join(', ')}.`);
    if (!Number.isInteger(value) || value < LIMIT_RANGE.min || value > LIMIT_RANGE.max) throw new Error(`Limit must be a whole number from ${LIMIT_RANGE.min} to ${LIMIT_RANGE.max}.`);
    doc[rank] = value;
    docStore.touch(NAME);
    return value;
};

/** Current holders of a granted rank. */
export const holdersOf = (rank) => (rank === 'owner' ? getOwners().admins.length : listStoredRanks(rank).length);

export const allLimits = () => Object.keys(DEFAULT_LIMITS).map((rank) => ({ rank, limit: limitFor(rank), used: holdersOf(rank) }));
