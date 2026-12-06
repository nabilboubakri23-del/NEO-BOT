// commands/system/card.js
// .card: status card quoted from a verified contact stub.
// Mechanism (confirmed on-device with .cardtest V1/V2): a quoted contactMessage whose vcard
// has waid=<number> shows that number's real profile picture in the stub's avatar slot, and
// participant 0@s.whatsapp.net renders the verified header. The picture is the one of the
// person who ran the command, and every viewer sees that same picture (one static message
// cannot show each viewer their own).

import config from '../../config/config.js';
import { box } from '../../utils/formatter.js';

const WA_SYS = '0@s.whatsapp.net';

const digits = (v) => String(v || '').replace(/@.*/, '').split(':')[0].replace(/\D/g, '');

/** Builds the fake quoted contact. `number` is the invoker's phone number ('' = unknown). */
export const buildCardQuote = (chat, number, name) => {
    const waid = number || '0';
    return {
        key: {
            remoteJid: chat,
            id: '3EB0CARD' + Date.now().toString(16).toUpperCase(),
            fromMe: false,
            participant: WA_SYS
        },
        message: {
            contactMessage: {
                displayName: name,
                vcard: [
                    'BEGIN:VCARD',
                    'VERSION:3.0',
                    `FN:${name}`,
                    `TEL;type=CELL;waid=${waid}:+${waid}`,
                    'END:VCARD'
                ].join('\n'),
                verified: true
            }
        }
    };
};

export default {
    name: 'card',
    aliases: ['statuscard'],
    category: 'system',
    description: 'Status card with your profile picture (verified contact style).',
    usage: '',
    permission: 'public',

    async execute(sock, message) {
        const chat = message?.chat || message?.key?.remoteJid;
        if (!chat) return message.reply('No chat found.');

        const number = digits(message.senderNumber || message.sender);
        const name = config.bot.name;

        // Profile picture is optional: hidden or missing -> the stub shows the gray placeholder.
        let picUrl = null;
        if (number) {
            try {
                picUrl = (await sock.profilePictureUrl(`${number}@s.whatsapp.net`, 'image')) || null;
            } catch {
                picUrl = null;
            }
        }

        const text = box(`${name} - SERVER STATUS`, [
            'Status: Online',
            `Requested by: @${number || 'unknown'}`
        ]);

        const contextInfo = {
            ...(number ? { mentionedJid: [`${number}@s.whatsapp.net`] } : {}),
            externalAdReply: {
                title: name,
                body: 'Server status',
                mediaType: 1,
                renderLargerThumbnail: false,
                showAdAttribution: false,
                sourceUrl: config.bot.website,
                ...(picUrl ? { thumbnailUrl: picUrl } : {})
            }
        };

        return sock.sendMessage(chat, { text, contextInfo }, { quoted: buildCardQuote(chat, number, name) });
    }
};
