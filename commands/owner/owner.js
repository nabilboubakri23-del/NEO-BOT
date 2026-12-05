import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import * as owners from '../../systems/owners/ownerStore.js';
import { limitFor } from '../../systems/permissions/rankLimits.js';
import { changeRank, removeCreator, setCreator } from '../../systems/permissions/rankService.js';
import { rankOfTarget } from '../../systems/permissions/resolveRank.js';
import { box } from '../../utils/formatter.js';
import { resolveUserTarget } from '../../utils/targets.js';

/**
 * .powers — centralized rank administration.
 * Creator: appoint/remove the second creator (two total, including the bot account).
 * Owner: manage ranks below Owner. Only a Creator may grant/revoke Owner rank.
 */

const log = child('powers');
const P = config.bot.prefix;
const CMD = `${P}powers`;
const panel = (title, lines) => box(title, lines);
const describe = (entry) => [entry.number && `+${entry.number}`, entry.lid && `LID ${entry.lid}`].filter(Boolean).join('  ') || 'not set';
const resolveTarget = resolveUserTarget;
const isOwnerManager = (ctx) => ctx.access.isCreator || ctx.access.rank?.name === 'owner';

const actions = {
    async list(sock, message) {
        const data = owners.getOwners();
        const bot = owners.getBotAccount();
        const lines = [
            '[ 🔱 CREATORS ] max 2',
            `1. ${describe(bot)}  (bot account, permanent)`,
            `2. ${data.owner.number || data.owner.lid ? describe(data.owner) : 'empty'}`,
            '',
            `[ 👑 OWNERS ] ${data.admins.length}/${limitFor('owner')}`
        ];
        if (!data.admins.length) lines.push('None yet.');
        data.admins.forEach((a, i) => lines.push(`${i + 1}. ${describe(a)}${a.name ? `  ${a.name}` : ''}`));
        lines.push('', 'Owners can manage ranks below Owner.', 'Only a Creator can grant/revoke Owner rank.', 'Creator rank is controlled only by the linked bot account.');
        await message.reply(panel('POWER REGISTRY', lines));
    },

    async add(sock, message, [arg], ctx) {
        if (!isOwnerManager(ctx)) return message.reply(panel('POWERS', ['Only Owner or Creator can manage Owner rank.']));
        const target = await resolveTarget(sock, message, arg);
        if (!target) return message.reply(panel('POWERS', [`Usage: ${CMD} add <number|@mention|reply>`]));
        const result = await changeRank({ rank: ctx.access.rank, person: message }, target, 'owner');
        log.warn({ target: describe(target), from: result.before.name }, 'Owner rank granted.');
        await message.reply(panel('OWNER GRANTED', [
            describe(target),
            `${result.before.label} → Owner`,
            '',
            'The target now has Owner-level permissions.',
            `Revoke: ${CMD} del ${target.number || target.lid}`
        ]));
    },

    async del(sock, message, [arg], ctx) {
        if (!isOwnerManager(ctx)) return message.reply(panel('POWERS', ['Only Owner or Creator can manage Owner rank.']));
        const target = await resolveTarget(sock, message, arg);
        if (!target) return message.reply(panel('POWERS', [`Usage: ${CMD} del <number|@mention|reply>`]));
        if (rankOfTarget(target).name !== 'owner') return message.reply(panel('POWERS', ['This person does not currently hold Owner rank.']));
        const result = await changeRank({ rank: ctx.access.rank, person: message }, target, 'user');
        log.warn({ target: describe(target), from: result.before.name }, 'Owner rank revoked.');
        await message.reply(panel('OWNER REVOKED', [describe(target), 'Owner permissions have been revoked.']));
    },

    async creator(sock, message, [arg], ctx) {
        if (!ctx.access.isRoot) return message.reply(panel('CREATORS', ['Only the bot account can appoint or remove the second Creator.']));
        const actor = { rank: ctx.access.rank, person: message };
        if (['del', 'remove', 'rm', 'delete'].includes(String(arg || '').toLowerCase())) {
            const removed = await removeCreator(actor);
            log.warn({ target: describe(removed) }, 'Second Creator removed.');
            return message.reply(panel('CREATOR REMOVED', [describe(removed), '', 'They are now a regular user.']));
        }
        const target = await resolveTarget(sock, message, arg);
        if (!target) return message.reply(panel('CREATORS', [
            `Usage: ${CMD} creator <number|@mention|reply>`,
            `Remove: ${CMD} creator del`,
            'Maximum: two Creators, including the linked bot account.'
        ]));
        const { replaced } = await setCreator(actor, target);
        log.warn({ target: describe(target) }, 'Second Creator appointed.');
        await message.reply(panel('CREATOR APPOINTED', [
            describe(target),
            replaced ? `Replaced: ${describe(replaced)}` : null,
            '',
            'Creator slots: linked bot account + one appointed Creator (maximum 2).'
        ].filter((line) => line !== null)));
    },

    async reload(sock, message) {
        owners.loadOwners();
        await actions.list(sock, message);
    }
};

const ALIASES = { ls: 'list', remove: 'del', rm: 'del', delete: 'del' };

export default {
    name: 'powers',
    aliases: ['owner', 'owners', 'sudo'],
    category: 'owner',
    description: 'Secure rank administration: grant/revoke Owner and manage the Creator slot.',
    usage: '[list|add|del|creator|reload] [number|@mention|reply]',
    permission: 'public',

    async execute(sock, message, args, ctx) {
        const sub = String(args[0] || 'list').toLowerCase();
        const action = actions[ALIASES[sub] || sub];

        if (!ctx.access.isOwner) {
            return message.reply(panel(config.bot.name, ['Access denied.', 'Owner rank or higher is required.']));
        }
        if (!action) {
            return message.reply(panel('POWERS HELP', [
                `${CMD} list  → list Creators and Owners`,
                `${CMD} add <user>  → grant Owner (Owner+)`,
                `${CMD} del <user>  → revoke Owner (Owner+)`,
                `${P}rank set <user> <moderator|vip|premium>  → grant lower ranks`,
                `${P}rank del <user>  → remove a lower rank`,
                `${CMD} creator <user>  → appoint second Creator (linked bot account only)`,
                `${CMD} creator del  → remove second Creator (linked bot account only)`,
                `${CMD} reload  → reload local owner data`,
                '',
                'Owner can manage ranks below Owner. Only a Creator can grant or revoke Owner rank.',
                'Targets can be supplied as a number, @mention, or reply.'
            ]));
        }
        try {
            await action(sock, message, args.slice(1), ctx);
        } catch (error) {
            await message.reply(panel('POWERS', [error.message]));
        }
    }
};
