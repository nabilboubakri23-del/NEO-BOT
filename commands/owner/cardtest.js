// commands/owner/cardtest.js
// Diagnostic command: .cardtest
// Sends labeled candidate variants of the "per-viewer profile picture card"
// (SAAD BOT style: round avatar + blue tick + "View details") so the owner can
// see on a real phone which message structure makes the client substitute the
// VIEWER's own profile picture. Owner-only, research tool - delete after use.

import config from '../../config/config.js';
import { child } from '../../core/logger.js';

const log = child('cardtest');
const P = config.bot.prefix;

const WA_SYS = '0@s.whatsapp.net';
const fakeId = (n) => '3EB0CARDTEST' + n + Date.now().toString(16).toUpperCase();

const VCARD = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'FN:SAAD BOT',
    'TEL;type=CELL;waid=0:0',
    'END:VCARD',
].join('\n');

const quotedContact = {
    contactMessage: { displayName: 'SAAD BOT 🌺', vcard: VCARD },
};

const quotedProduct = {
    productMessage: {
        product: { productId: 'CARDTEST1', title: 'SAAD BOT 🌺', description: 'View details' },
        body: 'SAAD BOT - SERVER STATUS',
    },
};

export default {
    name: 'cardtest',
    aliases: ['ct'],
    category: 'owner',
    description: 'Diagnostic: per-viewer profile card candidates (SAAD BOT style).',
    usage: '',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        if (!ctx.access.isOwner && !ctx.access.isCreator && !ctx.access.isRoot) {
            return message.reply('Access denied.');
        }

        const chat =
            message?.key?.remoteJid || message?.chat || message?.from || message?.jid || null;
        if (!chat) return message.reply('No chat JID found.');

        const results = [];
        const send = async (label, fn) => {
            try {
                await fn();
                results.push(`${label}: sent`);
            } catch (e) {
                log.warn({ err: e?.message, label }, 'cardtest variant failed');
                results.push(`${label}: FAILED (${e?.message || 'error'})`);
            }
        };

        // A. Product card, no image, businessOwnerJid = 0@s.whatsapp.net
        await send('A product+ownerJid=0', () =>
            sock.relayMessage(chat, {
                productMessage: {
                    product: { productId: 'CT-A', title: 'SAAD BOT 🌺', description: 'cardtest A' },
                    businessOwnerJid: WA_SYS,
                    body: 'A: product, no image, owner=0',
                },
            }, {})
        );

        // B. Product card, no image, no businessOwnerJid
        await send('B product bare', () =>
            sock.relayMessage(chat, {
                productMessage: {
                    product: { productId: 'CT-B', title: 'SAAD BOT 🌺', description: 'cardtest B' },
                    body: 'B: product, no image, no owner',
                },
            }, {})
        );

        // C. Order message, no thumbnail, sellerJid = 0@s.whatsapp.net
        await send('C order sellerJid=0', () =>
            sock.relayMessage(chat, {
                orderMessage: {
                    orderId: 'CT-C',
                    itemCount: 1,
                    status: 1,
                    surface: 1,
                    orderTitle: 'SAAD BOT 🌺',
                    message: 'C: order, no thumb, seller=0',
                    sellerJid: WA_SYS,
                },
            }, {})
        );

        // D. Order message, no thumbnail, no sellerJid
        await send('D order bare', () =>
            sock.relayMessage(chat, {
                orderMessage: {
                    orderId: 'CT-D',
                    itemCount: 1,
                    status: 1,
                    surface: 1,
                    orderTitle: 'SAAD BOT 🌺',
                    message: 'D: order, no thumb, no seller',
                },
            }, {})
        );

        // E. Fake quote FROM THE VIEWER (fromMe:true) of a contact card
        await send('E quote fromMe+contact', () =>
            sock.sendMessage(chat, { text: 'E: quote fromMe + contact card' }, {
                quoted: {
                    key: { remoteJid: chat, fromMe: true, id: fakeId('E') },
                    message: quotedContact,
                },
            })
        );

        // F. Fake quote from 0@s.whatsapp.net of a contact card
        await send('F quote 0+contact', () =>
            sock.sendMessage(chat, { text: 'F: quote 0@s.whatsapp.net + contact card' }, {
                quoted: {
                    key: { remoteJid: chat, fromMe: false, participant: WA_SYS, id: fakeId('F') },
                    message: quotedContact,
                },
            })
        );

        // G. Fake quote FROM THE VIEWER (fromMe:true) of a product message
        await send('G quote fromMe+product', () =>
            sock.sendMessage(chat, { text: 'G: quote fromMe + product' }, {
                quoted: {
                    key: { remoteJid: chat, fromMe: true, id: fakeId('G') },
                    message: quotedProduct,
                },
            })
        );

        // H. Fake quote from 0@s.whatsapp.net of a product message
        await send('H quote 0+product', () =>
            sock.sendMessage(chat, { text: 'H: quote 0@s.whatsapp.net + product' }, {
                quoted: {
                    key: { remoteJid: chat, fromMe: false, participant: WA_SYS, id: fakeId('H') },
                    message: quotedProduct,
                },
            })
        );

        return message.reply(
            [
                'CARDTEST sent 8 variants (A-H).',
                'Open this chat from TWO different numbers and compare.',
                'The variant whose avatar shows EACH viewer their own profile picture is the SAAD BOT mechanism.',
                '',
                ...results,
            ].join('\n')
        );
    },
};
