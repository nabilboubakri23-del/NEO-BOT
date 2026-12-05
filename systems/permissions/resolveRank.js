import { isAdmin as isCoOwner, isBotAccount, isMainOwner } from '../owners/ownerStore.js';
import { isBanned } from '../users/userStore.js';
import { earnedRank } from '../xp/xpStore.js';
import { getStoredRank } from './rankStore.js';
import { DEFAULT_RANK, getRank, levelOf } from './ranks.js';
import config from '../../config/config.js';

/**
 * Works out the rank of a person from the one place each rank lives:
 *
 *   creator (root) the bot account itself: permanent       → ownerStore (bot account)
 *   creator        the second creator (at most one)          → ownerStore (owner)
 *   owner          co-owners ("admins" in data/owners.json)  → ownerStore
 *   banned         banned flag on the user record            → userStore
 *   moderator / vip / premium granted (maybe temporary)      → rankStore
 *   premium / vip  earned with season XP (max VIP)           → xpStore
 *   user           everyone else
 *
 * A granted rank and an XP rank never add up: the higher one applies.
 * `person` is a message or { senderNumber, senderLid, fromMe }.
 * Returns { name, level, emoji, label, perks, source, expiresAt, root }.
 */
export const resolveRank = (person, now = Date.now()) => {
    const make = (name, source, extra = {}) => ({ ...getRank(name), source, expiresAt: null, root: false, ...extra });
    // A child account is an owner only; it never inherits the main bot's Creator root.
    if (config.subBot.worker && (isBotAccount(person) || isMainOwner(person))) return make('owner', 'subbot-owner');
    if (isBotAccount(person)) return make('creator', 'bot', { root: true });
    if (isMainOwner(person)) return make('creator', 'owners');
    if (isCoOwner(person)) return make('owner', 'owners');
    if (isBanned(person)) return make('banned', 'users');
    const who = { number: person.senderNumber || '', lid: person.senderLid || '' };
    const stored = getStoredRank(who);
    const earned = earnedRank(who, now);
    if (earned && levelOf(earned) > levelOf(stored?.rank)) return make(earned, 'xp');
    if (stored) return make(stored.rank, 'ranks', { expiresAt: stored.expiresAt, grantedBy: stored.grantedBy, reason: stored.reason });
    return make(DEFAULT_RANK, 'default');
};

/** Rank of a target given as { number, lid } (e.g. from utils/targets.js). */
export const rankOfTarget = (target, now = Date.now()) => resolveRank({ senderNumber: target.number || '', senderLid: target.lid || '', fromMe: false }, now);
