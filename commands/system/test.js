// commands/system/test.js
// .test (alias .card): status card quoted from a verified contact stub.
// Mechanism (confirmed on-device with .cardtest V1/V2): a quoted contactMessage whose vcard
// has waid=<number> shows that number's real profile picture in the stub's avatar slot, and
// participant 0@s.whatsapp.net renders the verified header. The picture is the one of the
// person who ran the command, and every viewer sees that same picture (one static message
// cannot show each viewer their own).

import config from '../../config/config.js';

const WA_SYS = '0@s.whatsapp.net';

const PIC_BUDGET_MS = 1500;
const OK_TTL_MS = 30 * 60 * 1000;
const FAIL_TTL_MS = 2 * 60 * 1000;
const MAX_CACHED = 200;
const MAX_PIC_BYTES = 300 * 1024;
const picCache = new Map(); // number -> { buf|null, until }

const remember = (number, buf) => {
    picCache.set(number, { buf, until: Date.now() + (buf ? OK_TTL_MS : FAIL_TTL_MS) });
    if (picCache.size > MAX_CACHED) picCache.delete(picCache.keys().next().value);
};

/** Profile picture bytes of `number`, or null. Never takes longer than PIC_BUDGET_MS in total. */
export const fetchPicture = async (sock, number, budgetMs = PIC_BUDGET_MS) => {
    if (!number) return null;
    const hit = picCache.get(number);
    if (hit && hit.until > Date.now()) return hit.buf;

    const ctrl = new AbortController();
    let timer;
    const limit = new Promise((resolve) => {
        timer = setTimeout(() => {
            ctrl.abort();
            resolve(null);
        }, budgetMs);
    });
    const load = (async () => {
        const url = await sock.profilePictureUrl(`${number}@s.whatsapp.net`, 'image');
        if (!url) return null;
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        return buf.length && buf.length <= MAX_PIC_BYTES ? buf : null;
    })().catch(() => null);

    const buf = await Promise.race([load, limit]);
    clearTimeout(timer);
    remember(number, buf);
    return buf;
};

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
    name: 'test',
    aliases: ['card'],
    category: 'system',
    description: 'Server status card with your profile picture.',
    usage: '',
    permission: 'public',
    cooldown: 1,

    async execute(sock, message) {
        const chat = message?.chat || message?.key?.remoteJid;
        if (!chat) return message.reply('No chat found.');

        const number = digits(message.senderNumber || message.sender);
        const name = config.bot.name;

        // The picture is optional and capped at 1.5s in total; cached per number afterwards.
        const thumbnail = await fetchPicture(sock, number);

        const up = process.uptime();
        const uptime = `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m`;
        const text = [
            `*${name}*`,
            'Server status',
            '',
            'Status: Online',
            `Uptime: ${uptime}`,
            `Requested by: @${number || 'unknown'}`
        ].join('\n');

        const contextInfo = {
            ...(number ? { mentionedJid: [`${number}@s.whatsapp.net`] } : {}),
            externalAdReply: {
                title: name,
                body: 'Server status',
                mediaType: 1,
                renderLargerThumbnail: false,
                showAdAttribution: false,
                sourceUrl: config.bot.website,
                ...(thumbnail ? { thumbnail } : {})
            }
        };

        return sock.sendMessage(chat, { text, contextInfo }, { quoted: buildCardQuote(chat, number, name) });
    }
};
