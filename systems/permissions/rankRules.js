import { badge, getRank, levelOf } from './ranks.js';

/**
 * Rank hierarchy enforcement.
 * - The linked bot account is the permanent root creator.
 * - Only root may appoint/remove the second creator (two creators total).
 * - Owners may manage ranks through Owner, including granting/revoking co-owner.
 * - Owners may not target creators; creator remains outside the owner hierarchy.
 * - Moderator and below may only manage strictly lower ranks.
 */

export const MANAGE_MIN = 'moderator';

const deny = (reason) => ({ ok: false, reason });
const OK = Object.freeze({ ok: true });

/** May actor act on target at all? */
export const canTarget = (actor, target) => {
    if (target.root) return deny('The bot account is the permanent creator and cannot be targeted.');
    if (actor.root) return OK;
    if (target.name === 'creator') return deny('A creator cannot be targeted; only the bot account can act on a creator.');
    // Co-owners can administer one another's Owner rank. They still cannot touch creators.
    if (actor.name === 'owner' && target.name === 'owner') return OK;
    if (actor.name === 'creator') return OK;
    if (target.level >= actor.level) return deny(`${badge(target.name)} is not below your rank (${badge(actor.name)}).`);
    return OK;
};

/** May actor change target to next rank? */
export const canSetRank = (actor, target, next) => {
    const wanted = getRank(next);
    if (!wanted) return deny(`Unknown rank "${next}".`);
    if (wanted.name === 'creator') return deny('Creators are set only by the bot account: .powers creator <user>');
    if (actor.level < levelOf(MANAGE_MIN)) return deny(`Managing ranks requires ${badge(MANAGE_MIN)}.`);
    const reach = canTarget(actor, target);
    if (!reach.ok) return reach;
    if (target.name === 'creator') return deny('A creator cannot be changed through rank management.');
    if (wanted.name === 'owner' && actor.name !== 'creator' && actor.name !== 'owner') {
        return deny(`Only a Creator or Owner can grant ${badge('owner')}.`);
    }
    if (target.name === 'owner' && actor.name !== 'creator' && actor.name !== 'owner') {
        return deny(`Only a Creator or Owner can remove ${badge('owner')}.`);
    }
    if (actor.name !== 'creator' && actor.name !== 'owner' && wanted.level >= actor.level) {
        return deny(`You can only grant ranks below ${badge(actor.name)}.`);
    }
    return OK;
};

/** Group moderation: ranked members are protected from lower-ranked actors. */
export const canModerateMember = (actor, target) => {
    if (target.root || target.name === 'creator') return canTarget(actor, target);
    if (target.level <= levelOf('user')) return OK;
    return canTarget(actor, target);
};
