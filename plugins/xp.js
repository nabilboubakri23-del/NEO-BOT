import config from '../config/config.js';
import { getGroupOption } from '../systems/moderation/groupConfig.js';
import { badge } from '../systems/permissions/ranks.js';
import { awardCommand, awardMessage } from '../systems/xp/xpStore.js';
import { box } from '../utils/formatter.js';
import { mentionOf } from '../utils/mentions.js';
import { senderOf } from '../utils/targets.js';

/**
 * Season XP from using the bot: every command that finished without an error, and chat
 * messages (once a minute, no repeats). All the rules and caps live in systems/xp/.
 * Reaching Premium / VIP is always announced in the group; new tiers only where
 * ".gset levelup on". Disable earning with: .plugins disable xp
 */

const earns = (api, sock, message) => !message.fromMe && api.ranks.of(message).name !== 'banned' && api.allows(sock, message);

const announce = async (sock, message, result) => {
    if (!message.isGroup || (!result.rankUp && !result.tierUp)) return;
    if (!result.rankUp && !getGroupOption(message.chat, 'levelup')) return;
    const tag = mentionOf(message);
    const lines = [
        ...(result.rankUp ? [`🎉 ${tag.text} earned ${badge(result.rankUp)} with XP!`] : []),
        ...(result.tierUp ? [`${result.tierUp.emoji} ${tag.text} reached ${result.tierUp.name}`] : []),
        `${config.bot.prefix}xp for details`
    ];
    await sock.sendMessage(message.chat, { text: box('XP', lines), mentions: [tag.jid] }).catch(() => {});
};

export default {
    name: 'xp',
    version: config.bot.version,
    author: 'NEO BOT',
    description: 'Weekly XP from commands and chat: tiers and XP ranks (up to VIP).',
    hooks: {
        async 'command:after'({ sock, message, command, ctx, succeeded }, api) {
            if (!succeeded || ctx?.source !== 'text' || !earns(api, sock, message)) return;
            const result = awardCommand(senderOf(message), command, { isGroup: message.isGroup, name: message.pushName });
            await announce(sock, message, result);
        },
        async message({ sock, message }, api) {
            if (!message.text || message.text.startsWith(config.bot.prefix) || !earns(api, sock, message)) return;
            const result = awardMessage(senderOf(message), message.text, { isGroup: message.isGroup, name: message.pushName });
            await announce(sock, message, result);
        }
    }
};
