// commands/owner/cardtest.js
// Diagnostic command V2: .cardtest
// V1 results (09:07): quote-of-contact renders the CONTACT's avatar (vcard waid=0 -> gray
// placeholder) in a dedicated stub slot; participant 0@s.whatsapp.net renders the native
// verified "WhatsApp" author + tick; fromMe renders "You"; bare orderMessage renders a
// "View details" button. None showed the viewer's own picture.
// V2 tests how the client can be made to resolve the avatar slot to the LOCAL account.
// Owner-only research tool - delete after use.

import config from '../../config/config.js';
import { child } from '../../core/logger.js';

const log = child('cardtest');
const WA_SYS = '0@s.whatsapp.net';
const fakeId = (n) => '3EB0CARDV2' + n + Date.now().toString(16).toUpperCase();

const vcard = (name, telLine) =>
    ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name}`, ...(telLine ? [telLine] : []), 'END:VCARD'].join('\n');

const quotedOrder = {
    orderMessage: {
        orderId: 'V2ORDER',
        itemCount: 1,
        status: 1,
        surface: 1,
        orderTitle: 'SAAD BOT 🌺',
        message: 'quoted order',
    },
};

const quotedPtt = {
    audioMessage: {
        url: '',
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true,
        seconds: 3,
    },
};

export default {
    name: 'cardtest',
    aliases: ['ct'],
    category: 'owner',
    description: 'Diagnostic V2: per-viewer avatar resolution candidates.',
    usage: '',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        if (!ctx.access.isOwner && !ctx.access.isCreator && !ctx.access.isRoot) {
            return message.reply('Access denied.');
        }

        const chat =
            message?.key?.remoteJid || message?.chat || message?.from || message?.jid || null;
        if (!chat) return message.reply('No chat JID found.');

        const senderNum =
            message.senderNumber ||
            String(message.sender || '').replace(/@.*/, '').split(':')[0] ||
            '0';

        const results = [];
        const send = async (label, fn) => {
            try {
                await fn();
                results.push(`${label}: sent`);
            } catch (e) {
                log.warn({ err: e?.message, label }, 'cardtest v2 variant failed');
                results.push(`${label}: FAILED (${e?.message || 'error'})`);
            }
        };
        const quote = (key, msg) => sock.sendMessage(chat, { text: key.label }, { quoted: { key: key.key, message: msg } });
        const k = (n, extra) => ({ remoteJid: chat, id: fakeId(n), ...extra });

        // I. quoted ORDER, fromMe -> if the stub shows the customer avatar, customer = YOU
        await send('I quote order fromMe', () =>
            quote({ label: 'I: quoted order, fromMe', key: k('I', { fromMe: true }) }, quotedOrder)
        );

        // J. quoted ORDER, participant 0@s.whatsapp.net
        await send('J quote order 0', () =>
            quote(
                { label: 'J: quoted order, 0@s.whatsapp.net', key: k('J', { fromMe: false, participant: WA_SYS }) },
                quotedOrder
            )
        );

        // K. quoted VOICE NOTE, fromMe -> voice notes render the author avatar; author = YOU
        await send('K quote ptt fromMe', () =>
            quote({ label: 'K: quoted voice note, fromMe', key: k('K', { fromMe: true }) }, quotedPtt)
        );

        // L. quoted VOICE NOTE, participant 0@s.whatsapp.net
        await send('L quote ptt 0', () =>
            quote(
                { label: 'L: quoted voice note, 0@s.whatsapp.net', key: k('L', { fromMe: false, participant: WA_SYS }) },
                quotedPtt
            )
        );

        // M. quoted CONTACT, vcard with FN only (no TEL/waid) -> fallback probe
        await send('M quote contact noTel', () =>
            quote(
                {
                    label: 'M: quoted contact, no number in vcard',
                    key: k('M', { fromMe: false, participant: WA_SYS }),
                },
                { contactMessage: { displayName: 'SAAD BOT 🌺', vcard: vcard('SAAD BOT 🌺', null) } }
            )
        );

        // N. quoted CONTACT, waid = YOUR number (per-invoker control): everyone should see YOUR pic
        await send('N quote contact waid=sender', () =>
            quote(
                {
                    label: `N: quoted contact, waid=${senderNum} (should show sender pic to ALL)`,
                    key: k('N', { fromMe: false, participant: WA_SYS }),
                },
                {
                    contactMessage: {
                        displayName: 'SAAD BOT 🌺',
                        vcard: vcard('SAAD BOT 🌺', `TEL;type=CELL;waid=${senderNum}:+${senderNum}`),
                    },
                }
            )
        );

        // O. quoted CONTACT, waid = sender AND participant = sender (contact+author both sender)
        await send('O quote contact sender+participant', () =>
            quote(
                {
                    label: 'O: quoted contact waid=sender, participant=sender',
                    key: k('O', { fromMe: false, participant: `${senderNum}@s.whatsapp.net` }),
                },
                {
                    contactMessage: {
                        displayName: 'SAAD BOT 🌺',
                        vcard: vcard('SAAD BOT 🌺', `TEL;type=CELL;waid=${senderNum}:+${senderNum}`),
                    },
                }
            )
        );

        // P. quoted CONTACT, vcard with waid = 0 AND explicit PHOTO absent, FN = viewer-independent,
        //     but participant = the chat itself (group) - group-avatar fallback probe
        await send('P quote contact participant=chat', () =>
            quote(
                {
                    label: 'P: quoted contact, participant = this chat',
                    key: k('P', { fromMe: false, participant: chat }),
                },
                { contactMessage: { displayName: 'SAAD BOT 🌺', vcard: vcard('SAAD BOT 🌺', 'TEL;type=CELL;waid=0:0') } }
            )
        );

        return message.reply(
            [
                'CARDTEST V2 sent 8 variants (I-P).',
                'Open from TWO numbers and compare avatar slots.',
                'Report which letter shows EACH viewer their own profile picture, or the closest.',
                '',
                ...results,
            ].join('\n')
        );
    },
};
