// commands/owner/fake.js
// الأمر: .fake <mention|reply|number> <fakeText> | <yourReply> [--type=...] [--dur=...]
// الصلاحية: owner فما فوق

import crypto from 'node:crypto';
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('fake');
const P = config.bot.prefix;
const CMD = `${P}fake`;

const panel = (title, lines) => box(title, lines);

const QUOTED_TYPES = new Set(['text', 'image', 'audio', 'video', 'sticker', 'doc']);
const dummyBytes32 = () => crypto.randomBytes(32);

// ============ استخراج آمن لـ remoteJid من message ============
function safeGetChatJid(message, sock, fallbackJid) {
    // 1) Baileys الخام
    if (message?.key?.remoteJid) return message.key.remoteJid;

    // 2) wrapper شائع: message.chat / message.from / message.jid
    if (message?.chat) return message.chat;
    if (message?.from) return message.from;
    if (message?.jid) return message.jid;

    // 3) wrapper آخر: message.msg.key.remoteJid
    if (message?.msg?.key?.remoteJid) return message.msg.key.remoteJid;

    // 4) من الـ sock (بعض البوتات تحفظ الجلسة)
    if (sock?.user?.id && fallbackJid) return fallbackJid;

    return fallbackJid || null;
}

// ============ استخراج آمن لـ key (للحذف) ============
function safeGetKey(message) {
    return message?.key || message?.msg?.key || null;
}

// ============ استخراج آمن للسياق ============
function safeGetContextInfo(message) {
    const msg = message?.message || message?.msg?.message || {};
    return (
        msg.extendedTextMessage?.contextInfo ||
        msg.imageMessage?.contextInfo ||
        msg.videoMessage?.contextInfo ||
        msg.contextInfo ||
        {}
    );
}

// ============ بناء quotedMessage حسب النوع ============
function buildQuotedMessage(type, text, duration = 0) {
    const mediaMeta = {
        url: 'https://mmg.whatsapp.net/fake',
        fileSha256: dummyBytes32(),
        fileEncSha256: dummyBytes32(),
        mediaKey: dummyBytes32(),
    };

    switch (type) {
        case 'image':
            return { imageMessage: { ...mediaMeta, mimetype: 'image/jpeg', caption: text, fileLength: 123456, height: 1080, width: 1920 } };
        case 'audio':
            return { audioMessage: { ...mediaMeta, mimetype: 'audio/ogg; codecs=opus', fileLength: 12345, seconds: Math.max(1, Math.min(3600, Number(duration) || 12)), ptt: true } };
        case 'video':
            return { videoMessage: { ...mediaMeta, mimetype: 'video/mp4', caption: text, fileLength: 1234567, seconds: Math.max(1, Math.min(3600, Number(duration) || 15)), height: 1080, width: 1920 } };
        case 'sticker':
            return { stickerMessage: { ...mediaMeta, mimetype: 'image/webp', fileLength: 54321, isAnimated: false } };
        case 'doc':
            return { documentMessage: { ...mediaMeta, mimetype: 'application/pdf', title: text || 'document.pdf', fileName: text || 'document.pdf', fileLength: 98765 } };
        case 'text':
        default:
            return { extendedTextMessage: { text } };
    }
}

// ============ استخراج الخيارات ============
function extractOptions(input) {
    let type = 'text';
    let dur = 0;
    let cleaned = input.replace(/--type=(text|image|audio|video|sticker|doc)\b/gi, (_, v) => { type = v.toLowerCase(); return ''; });
    cleaned = cleaned.replace(/--dur=(\d+)\b/gi, (_, v) => { const n = parseInt(v, 10); if (Number.isFinite(n)) dur = n; return ''; });
    cleaned = cleaned.replace(/[ \t]{2,}/g, ' ').trim();
    return { type, dur, text: cleaned };
}

function fakeStanzaId() {
    return '3EB0' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

function isLikelyLid(num, sock) {
    const store = sock?.store || sock?.authState?.store;
    if (store?.contacts) {
        for (const [jid, contact] of Object.entries(store.contacts)) {
            if (jid.endsWith('@lid') && contact?.id?.replace(/\D/g, '') === num) return true;
        }
    }
    return num.length >= 16;
}

// ============ حذف آمن ============
async function deleteCommandMessage(sock, message, chatJid) {
    try {
        const key = safeGetKey(message);
        if (!key || !chatJid) return; // لا نحاول إن لم يتوفر
        await sock.sendMessage(chatJid, { delete: key });
    } catch (err) {
        log.warn({ err: err.message }, 'Could not delete command message');
    }
}

// ============ رد آمن (يدعم message.reply أو sock.sendMessage) ============
async function safeReply(sock, message, chatJid, text) {
    try {
        if (typeof message?.reply === 'function') {
            return await message.reply(text);
        }
        if (chatJid) {
            return await sock.sendMessage(chatJid, { text }, { quoted: message });
        }
    } catch (err) {
        log.error({ err: err.message }, 'safeReply failed');
    }
}

export default {
    name: 'fake',
    aliases: ['fq', 'fakequote', 'fquote'],
    category: 'owner',
    description: 'تزييف سياق الاقتباس مع دعم وسائط وهمية.',
    usage: '<mention|reply|number> <fakeText> | <yourReply> [--type=...] [--dur=seconds]',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        // ===== استخراج JID بأمان أولاً =====
        const chatJid = safeGetChatJid(message, sock);
        if (!chatJid) {
            log.error({ hasKey: !!message?.key, hasMsg: !!message?.msg }, 'Cannot resolve chatJid');
            return; // لا شيء نرد عليه بأمان
        }

        // ===== فحص صلاحية احتياطي =====
        if (!ctx?.access?.isOwner && !ctx?.access?.isCreator && !ctx?.access?.isRoot) {
            return safeReply(sock, message, chatJid, panel('FAKE', ['Access denied.', 'Owner rank or higher required.']));
        }

        // ===== help =====
        if (!args.length || args[0] === 'help' || args[0] === '-h') {
            return safeReply(sock, message, chatJid, panel('FAKE HELP', [
                `${CMD} @user fakeText | yourReply`,
                `${CMD} 2126xxxxxxx fakeText | yourReply`,
                `(reply) ${CMD} fakeText | yourReply`,
                '',
                'Options:',
                '  --type=text|image|audio|video|sticker|doc',
                '  --dur=seconds',
            ]));
        }

        // ===== استخراج الخيارات من النص الكامل =====
        const rawWithOpts = args.join(' ');
        const { type, dur, text: raw } = extractOptions(rawWithOpts);

        if (!raw.includes('|')) {
            return safeReply(sock, message, chatJid, panel('FAKE', [
                'Missing separator `|`.',
                `Usage: ${CMD} <target> <fakeText> | <yourReply>`,
            ]));
        }

        const pipeIdx = raw.indexOf('|');
        let leftPart = raw.slice(0, pipeIdx).trim();
        const replyText = raw.slice(pipeIdx + 1).trim();

        // ===== السياق =====
        const contextInfo = safeGetContextInfo(message);
        const mentionedJid = contextInfo.mentionedJid?.[0];
        const quotedParticipant = contextInfo.participant;
        const isGroup = chatJid.endsWith('@g.us');

        let targetJid = null;
        let fakeText = leftPart;

        if (mentionedJid) {
            targetJid = mentionedJid;
            fakeText = fakeText.replace(/@\d+/g, '').trim();
        } else {
            const firstWord = fakeText.split(/\s+/)[0] || '';
            const cleanNumber = firstWord.replace(/[^0-9]/g, '');

            if (cleanNumber.length >= 10 && cleanNumber.length <= 15) {
                targetJid = `${cleanNumber}@s.whatsapp.net`;
                fakeText = fakeText.slice(firstWord.length).trim();
            } else if (isLikelyLid(cleanNumber, sock)) {
                targetJid = `${cleanNumber}@lid`;
                fakeText = fakeText.slice(firstWord.length).trim();
            } else if (quotedParticipant && isGroup) {
                targetJid = quotedParticipant;
            } else if (!isGroup) {
                // في الخاص: الطرف الآخر هو نفسه chatJid
                targetJid = chatJid;
            }
        }

        if (!targetJid) {
            return safeReply(sock, message, chatJid, panel('FAKE', ['Could not detect target.']));
        }
        if (!fakeText) {
            return safeReply(sock, message, chatJid, panel('FAKE', ['Fake text is empty.']));
        }
        if (!replyText) {
            return safeReply(sock, message, chatJid, panel('FAKE', ['Reply text is empty (after `|`).']));
        }

        const quotedMessage = buildQuotedMessage(type, fakeText, dur);

        try {
            await sock.sendMessage(chatJid, {
                text: replyText,
                contextInfo: {
                    stanzaId: fakeStanzaId(),
                    participant: targetJid,
                    remoteJid: isGroup ? chatJid : undefined,
                    quotedMessage,
                    mentionedJid: [targetJid],
                },
            });

            log.warn({ target: targetJid, type, dur }, 'Fake quote sent');
            await deleteCommandMessage(sock, message, chatJid);
        } catch (err) {
            log.error({ err: err.message }, 'Failed to send fake quote');
            return safeReply(sock, message, chatJid, panel('FAKE', [`Send failed: ${err.message}`]));
        }
    },
};