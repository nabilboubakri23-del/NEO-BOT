import config from '../../config/config.js';
import { invalidateGroup } from '../../systems/groups/groupCache.js';
import { box, success } from '../../utils/formatter.js';
import { UsageError, UserError } from '../../utils/errors.js';
import { resolveUserTarget, isTargetArg } from '../../utils/targets.js';

/**
 * Join-request acceptance for group admins (the bot must be a group admin):
 *   .accept                 list pending requests with the options
 *   .accept all             accept every pending request
 *   .accept <n>             accept the request number n from the list
 *   .accept random <count>  accept <count> random pending requests
 *   .accept @user|number    accept one specific person (or reply to their message)
 * Every command replies with the outcome for each person it handled.
 */

const P = config.bot.prefix;

const requestJid = (r) => r.phone_number || r.jid;
const digitsOf = (jid) => String(jid || '').split('@')[0].split(':')[0];

const whatsapp = (error) => {
    throw new UserError(`WhatsApp refused to accept: ${error?.message || 'unknown error'}`);
};

/** Shuffles a copy (Fisher–Yates) and takes `count` items. */
const pickRandom = (list, count) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, count);
};

/** Accepts the chosen requests and replies with one line per person. */
const acceptAndReply = async (sock, message, chosen, title) => {
    const result = await sock.groupRequestParticipantsUpdate(message.chat, chosen.map((r) => r.jid), 'approve').catch(whatsapp);
    invalidateGroup(message.chat);
    const statusByJid = new Map((result || []).map((r) => [r.jid, String(r.status)]));
    const lines = chosen.map((r) => {
        const ok = statusByJid.get(r.jid) === '200';
        return `${ok ? '✅' : '❌'} ${digitsOf(requestJid(r)) ? `+${digitsOf(requestJid(r))}` : r.jid}`;
    });
    const okCount = lines.filter((l) => l.startsWith('✅')).length;
    await message.reply(success(title, [`Accepted: ${okCount}/${chosen.length}`, '', ...lines]));
};

const listPending = async (sock, message, pending) => {
    if (!pending.length) return message.reply(box('ACCEPT', ['No pending requests.']));
    const jids = pending.map(requestJid);
    const lines = pending.map((r, i) => `${i + 1}. @${digitsOf(requestJid(r))}`);
    return sock.sendMessage(
        message.chat,
        {
            text: box('ACCEPT', [
                ...lines,
                '',
                `${P}accept all`,
                `${P}accept random <count>`,
                `${P}accept <number>  or  ${P}accept @user`
            ]),
            mentions: jids
        },
        { quoted: message.raw }
    );
};

export default {
    name: 'accept',
    aliases: ['approve', 'joinaccept'],
    category: 'group',
    description: 'Accept join requests: one person, a number of random people, or everyone.',
    usage: '[all | random <count> | <number> | @user]',
    examples: ['', 'all', 'random 5', '3', '@212600000000'],
    permission: 'public',
    scope: 'group',
    requires: ['groupAdmin', 'botAdmin'],
    cooldown: 3,

    async execute(sock, message, args) {
        const pending = (await sock.groupRequestParticipantsList(message.chat).catch(whatsapp)) || [];
        const first = String(args[0] || '').toLowerCase();

        if (!first) return listPending(sock, message, pending);
        if (!pending.length) return message.reply(box('ACCEPT', ['No pending requests.']));

        if (first === 'all') return acceptAndReply(sock, message, pending, 'ACCEPT ALL');

        if (first === 'random') {
            const count = Number.parseInt(args[1], 10);
            if (!(count >= 1)) throw new UsageError('Give how many people: accept random <count>.');
            const chosen = pickRandom(pending, Math.min(count, pending.length));
            return acceptAndReply(sock, message, chosen, 'ACCEPT RANDOM');
        }

        // A list number: .accept 2
        if (/^\d+$/.test(first) && first.length <= 4) {
            const n = Number.parseInt(first, 10);
            if (!(n >= 1 && n <= pending.length)) throw new UsageError(`Pick a number from 1 to ${pending.length}.`);
            return acceptAndReply(sock, message, [pending[n - 1]], 'ACCEPT');
        }

        // A specific person: @mention, a typed number, or a reply.
        if (isTargetArg(args[0]) || message.quoted?.sender || message.mentions?.length) {
            const target = await resolveUserTarget(sock, message, args[0]);
            if (!target) throw new UsageError('Who? Give a number, a @mention, or reply to their message.');
            const match = pending.find((r) => {
                const jid = digitsOf(r.jid);
                const phone = digitsOf(r.phone_number);
                return (target.number && (phone === target.number || jid === target.number)) || (target.lid && jid === target.lid);
            });
            if (!match) throw new UserError('That person has no pending join request.');
            return acceptAndReply(sock, message, [match], 'ACCEPT');
        }

        throw new UsageError();
    }
};
