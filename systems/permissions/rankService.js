import * as owners from '../owners/ownerStore.js';
import { setBanned } from '../users/userStore.js';
import { suspendXpRanks } from '../xp/xpStore.js';
import { audit, who } from './auditLog.js';
import { clearAllowExceptions } from './commandOverrides.js';
import { holdersOf, limitFor } from './rankLimits.js';
import { canSetRank, canTarget } from './rankRules.js';
import { clearStoredRanks, removeStoredRank, setStoredRank } from './rankStore.js';
import { rankOfTarget } from './resolveRank.js';
import { badge, getRank, STORED_RANKS } from './ranks.js';
import { UserError } from '../../utils/errors.js';

/**
 * Changing someone's rank, with the rules checked and every change audited.
 * Each rank is written to its own single source of truth:
 *   owner → ownerStore, banned → userStore, moderator/vip/premium → rankStore, user → clears them.
 *
 * `actor` is { rank, person } where rank comes from resolveRank / ctx.access.rank
 * and person is the actor's message (for the audit log).
 */

const fail = (result) => {
    if (!result.ok) throw new UserError(result.reason);
};

/**
 * Sets `target` ({ number, lid }) to rank `next`. `durationMs` null = permanent.
 * @returns {{ before: object, after: string, expiresAt: number|null }}
 */
export const changeRank = async (actor, target, next, { durationMs = null, reason = '' } = {}) => {
    const wanted = getRank(next);
    if (!wanted) throw new UserError(`Unknown rank "${next}".`);
    const before = rankOfTarget(target);
    fail(canSetRank(actor.rank, before, wanted.name));
    if (durationMs && !STORED_RANKS.includes(wanted.name)) throw new UserError(`${badge(wanted.name)} cannot be temporary.`);
    // Rank caps (granted ranks only). A grant that only changes the duration of the same rank is not a new holder.
    const sameStored = before.name === wanted.name && before.source !== 'xp';
    if (!sameStored && holdersOf(wanted.name) >= limitFor(wanted.name)) {
        throw new UserError(`${badge(wanted.name)} is full: ${limitFor(wanted.name)} max. Free a place first${actor.rank.root ? ' or raise it with .rank limit' : ''}.`);
    }

    // Leave the previous source of truth first.
    if (before.name === 'owner' && wanted.name !== 'owner') await owners.removeAdmin(target.number || target.lid).catch(() => target.lid && owners.removeAdmin(target.lid));
    if (before.name === 'banned' && wanted.name !== 'banned') setBanned(target, false);

    let expiresAt = null;
    if (wanted.name === 'owner') {
        removeStoredRank(target);
        if (before.name !== 'owner') await owners.addAdmin(target);
    } else if (wanted.name === 'banned') {
        setBanned(target, true, reason);
    } else if (wanted.name === 'user') {
        removeStoredRank(target);
    } else {
        expiresAt = setStoredRank(target, wanted.name, { grantedBy: who(actor.person), durationMs, reason }).expiresAt;
    }

    audit({ action: wanted.name === 'user' ? 'rank:revoke' : 'rank:set', actor: actor.person, target, detail: `${before.name} → ${wanted.name}${durationMs ? ` (until ${new Date(expiresAt).toISOString()})` : ''}${reason ? ` · ${reason}` : ''}` });
    return { before, after: wanted.name, expiresAt };
};

/** Ban keeps any granted rank underneath; unban brings it back. */
export const banUser = (actor, target, reason = '') => {
    const before = rankOfTarget(target);
    fail(canTarget(actor.rank, before));
    const user = setBanned(target, true, reason);
    audit({ action: 'ban', actor: actor.person, target, detail: reason });
    return user;
};

export const unbanUser = (actor, target) => {
    const user = setBanned(target, false);
    audit({ action: 'unban', actor: actor.person, target });
    return user;
};

/** Makes `target` the second creator (replacing the old one). Bot account only. */
export const setCreator = async (actor, target) => {
    if (!actor.rank.root) throw new UserError('Only the bot account can choose the second creator.');
    const before = rankOfTarget(target);
    if (before.root) throw new UserError('The bot account is already the permanent creator.');
    if (before.name === 'banned') setBanned(target, false);
    if (before.name === 'owner') await owners.removeAdmin(target.number || target.lid).catch(() => target.lid && owners.removeAdmin(target.lid));
    removeStoredRank(target);
    const old = owners.getOwners().owner;
    const entry = await owners.setMainOwner(target).catch((e) => { throw new UserError(e.message); });
    audit({ action: 'creator:set', actor: actor.person, target, detail: old.number || old.lid ? `replaced ${old.number || old.lid}` : '' });
    return { entry, replaced: old.number || old.lid ? old : null };
};

/** Removes the second creator (they become a plain user). Bot account only. */
export const removeCreator = async (actor) => {
    if (!actor.rank.root) throw new UserError('Only the bot account can remove the second creator.');
    if (!owners.getOwners().owner.number && !owners.getOwners().owner.lid) throw new UserError('There is no second creator.');
    const removed = await owners.clearMainOwner();
    audit({ action: 'creator:del', actor: actor.person, target: removed });
    return removed;
};

/**
 * Everyone from owner down becomes a plain user: co-owners, granted ranks and personal
 * "allow" access are removed and XP ranks stop counting until next week. Creators only.
 * Creators, bans, locks and deny lists are kept.
 */
export const wipeRanks = async (actor) => {
    if (actor.rank.name !== 'creator') throw new UserError(`Only a ${badge('creator')} can wipe ranks.`);
    const result = {
        owners: await owners.clearAdmins(),
        ranks: clearStoredRanks(),
        allows: clearAllowExceptions()
    };
    suspendXpRanks();
    audit({ action: 'rank:wipe', actor: actor.person, target: 'everyone', detail: `owners ${result.owners}, ranks ${result.ranks}, allows ${result.allows}` });
    return result;
};
