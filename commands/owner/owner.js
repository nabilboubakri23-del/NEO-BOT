import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import * as owners from '../../systems/owners/ownerStore.js';
import { audit } from '../../systems/permissions/auditLog.js';
import { limitFor } from '../../systems/permissions/rankLimits.js';
import { changeRank, removeCreator, setCreator } from '../../systems/permissions/rankService.js';
import { rankOfTarget } from '../../systems/permissions/resolveRank.js';
import { box } from '../../utils/formatter.js';
import { resolveUserTarget } from '../../utils/targets.js';

/**
 * .owner — the 🔱 Creators and the 👑 Owners (co-owners).
 *   Creators: at most two. #1 is the bot account (permanent). #2 is chosen only by the bot account:
 *     .owner creator <user>   ·   .owner creator del
 *   Owners: added / removed by a creator, capped (".rank limit"):
 *     .owner add <user>   ·   .owner del <user>
 */

const log = child('owners');
const P = config.bot.prefix;
const CMD = `${P}owner`;

const panel = (title, lines) => box(title, lines);
const describe = (entry) => [entry.number && `+${entry.number}`, entry.lid && `LID ${entry.lid}`].filter(Boolean).join('  ') || 'not set';

const resolveTarget = resolveUserTarget;

const actions = {
    async list(sock, message) {
        const data = owners.getOwners();
        const bot = owners.getBotAccount();
        const lines = ['[ 🔱 CREATORS ] max 2', `1. ${describe(bot)}  (bot account, permanent)`, `2. ${data.owner.number || data.owner.lid ? describe(data.owner) : 'empty'}`];
        lines.push('', `[ 👑 OWNERS ] ${data.admins.length}/${limitFor('owner')}`);
        if (!data.admins.length) lines.push('None yet.');
        data.admins.forEach((a, i) => lines.push(`${i + 1}. ${describe(a)}${a.name ? `  ${a.name}` : ''}`));
        lines.push('', 'Owners have every permission below the creators.', `More ranks: ${P}rank list`);
        await message.reply(panel('OWNERS', lines));
    },

    async add(sock, message, [arg], ctx) {
        if (!ctx.access.isCreator) return message.reply(panel('OWNERS', ['Only a 🔱 Creator can add owners.']));
        const target = await resolveTarget(sock, message, arg);
        if (!target) return message.reply(panel('OWNERS', [`Usage: ${CMD} add 2126XXXXXXXX`, `or ${CMD} add @mention`, `or reply to their message with ${CMD} add`]));
        await changeRank({ rank: ctx.access.rank, person: message }, target, 'owner');
        log.warn({ target: describe(target) }, 'Owner added.');
        await message.reply(panel('OWNER ADDED', [describe(target), '', 'They now have full owner permissions.', `Remove: ${CMD} del ${target.number || target.lid}`]));
    },

    async del(sock, message, [arg], ctx) {
        if (!ctx.access.isCreator) return message.reply(panel('OWNERS', ['Only a 🔱 Creator can remove owners.']));
        const target = await resolveTarget(sock, message, arg);
        if (!target) return message.reply(panel('OWNERS', [`Usage: ${CMD} del 2126XXXXXXXX`, `or ${CMD} del @mention`]));
        if (rankOfTarget(target).name !== 'owner') return message.reply(panel('OWNERS', ['Not in the owners list.']));
        await changeRank({ rank: ctx.access.rank, person: message }, target, 'user');
        log.warn({ target: describe(target) }, 'Owner removed.');
        await message.reply(panel('OWNER REMOVED', [describe(target), '', 'Owner permissions revoked.']));
    },

    async creator(sock, message, [arg], ctx) {
        if (!ctx.access.isRoot) return message.reply(panel('CREATORS', ['Only the bot account can choose the second creator.']));
        const actor = { rank: ctx.access.rank, person: message };
        if (['del', 'remove', 'rm', 'delete'].includes(String(arg || '').toLowerCase())) {
            const removed = await removeCreator(actor);
            log.warn({ target: describe(removed) }, 'Second creator removed.');
            return message.reply(panel('CREATOR REMOVED', [describe(removed), '', 'They are a plain user now.']));
        }
        const target = await resolveTarget(sock, message, arg);
        if (!target) return message.reply(panel('CREATORS', [`Usage: ${CMD} creator <number|@mention|reply>`, `Remove: ${CMD} creator del`]));
        const { replaced } = await setCreator(actor, target);
        log.warn({ target: describe(target) }, 'Second creator set.');
        await message.reply(panel('🔱 CREATOR SET', [describe(target), replaced ? `Replaced: ${describe(replaced)}` : null, '', 'Creators: the bot account + this person (max 2).'].filter((l) => l !== null)));
    },

    async claim(sock, message) {
        await message.reply(panel('OWNERS', ['Claiming is disabled.', 'Only the bot account can set the second creator:', `${CMD} creator <user>`]));
    },

    async reload(sock, message, args, ctx) {
        if (!ctx.access.isOwner) return message.reply(panel('OWNERS', ['Access denied.']));
        owners.loadOwners();
        await actions.list(sock, message);
    }
};

const ALIASES = { ls: 'list', remove: 'del', rm: 'del', delete: 'del' };

export default {
    name: 'owner',
    aliases: ['owners', 'sudo'],
    category: 'owner',
    description: 'Manage owners: list, add, remove, claim.',
    usage: '[list|add|del|creator|reload] [number|@mention]',
    // Checked per action: "claim" must be usable before anyone is an owner.
    permission: 'public',

    async execute(sock, message, args, ctx) {
        const sub = (args[0] || 'list').toLowerCase();
        const action = actions[ALIASES[sub] || sub];

        if (action !== actions.claim && !ctx.access.isOwner) {
            return message.reply(panel(config.bot.name, ['Access denied.', 'You are not allowed to use this command.']));
        }
        if (!action) {
            return message.reply(
                panel('OWNERS HELP', [
                    `${CMD}  → list owners`,
                    `${CMD} add <number|@mention|reply>`,
                    `${CMD} del <number|@mention>`,
                    `${CMD} creator <user>  → bot account only`,
                    `${CMD} creator del  → bot account only`,
                    `${CMD} reload  → re-read data/owners.json`
                ])
            );
        }
        try {
            await action(sock, message, args.slice(1), ctx);
        } catch (error) {
            await message.reply(panel('OWNERS', [error.message]));
        }
    }
};
