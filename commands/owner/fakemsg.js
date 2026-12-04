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

// ============ أدوات آمنة ============
function safeGetChatJid(message, sock, fallbackJid) {
    if (message?.key?.remoteJid) return message.key.remoteJid;
    if (message?.chat) return message.chat;
    if (message?.from) return message.from;
    if (message?.jid) return message.jid;
    if (message?.msg?.key?.remoteJid) return message.msg.key.remoteJid;
    return fallbackJid || null;
}

function safeGetKey(message) {
    return message?.key || message?.msg?.key || null;
}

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

/**
 * استخراج اسم/دفع الاسم لجهة اتصال من الـ store
 * يعيد { name, pushName, pn } أو null
 */
function resolveContactInfo(sock, jid) {
    const store = sock?.store || sock?.authState?.store;
    const contacts = store?.contacts || {};

    // 1) بحث مباشر
    const entry = contacts[jid];
    if (entry) {
        return {
            name: entry.name || entry.verifiedName || null,
            pushName: entry.notify || entry.pushName || null,
            pn: entry.phoneNumber || null,
        };
    }

    // 2) في @lid: نحاول إيجاد الـ phoneNumber المرتبط
    if (jid.endsWith('@lid') && store?.lidMapping) {
        const pn = store.lidMapping[jid.split('@')[0]] || null;
        if (pn) {
            const pnJid = `${pn}@s.whatsapp.net`;
            const pnEntry = contacts[pnJid];
            return {
                name: pnEntry?.name || pnEntry?.verifiedName || null,
                pushName: pnEntry?.notify || pnEntry?.pushName || null,
                pn,
            };
        }
    }

    // 3) في @s.whatsapp.net: نحاول إيجاد @lid المرتبط
    if (jid.endsWith('@s.whatsapp.net') && store?.lidMapping) {
        const pn = jid.split('@')[0];
        for (const [lid, mapped] of Object.entries(store.lidMapping)) {
            if (mapped === pn) {
                const lidJid = `${lid}@lid`;
                const lidEntry = contacts[lidJid];
                if (lidEntry) {
                    return {
                        name: lidEntry.name || lidEntry.verifiedName || null,
                        pushName: lidEntry.notify || lidEntry.pushName || null,
                        pn,
                    };
                }
            }
        }
    }

    return null;
}

/**
 * اختيار أفضل شكل لعرض الهدف:
 *  - إن كان لدينا PN → use @s.whatsapp.net (يظهر كرقم دولي)
 *  - إن كان لدينا اسم/pushName → mentionedJid يظهر الاسم
 *  - وإلا → @lid كما هو
 *
 * في كل الحالات نضيف الـ JID إلى mentionedJid حتى يظهر "منشن" صحيح
 */
function pickDisplayJid(sock, originalJid) {
    const info = resolveContactInfo(sock, originalJid);

    // أفضلية: PN من @lid لجعل واتساب يعرضه كرقم دولي
    if (originalJid.endsWith('@lid') && info?.pn) {
        return {
            jid: `${info.pn}@s.whatsapp.net`,
            info,
            originalLid: originalJid,
        };
    }

    return {
        jid: originalJid,
        info,
        originalLid: originalJid.endsWith('@lid') ? originalJid : null,
    };
}

// ============ بناء quotedMessage ============
function buildQuotedMessage(type, text, duration = 0) {
    const mediaMeta = {
        url: 'https://mmg.whatsapp.net/fake',
        fileSha256: dummyBytes32(),
        fileEncSha256: dummyBytes32(),
        mediaKey: dummyBytes32(),
    };
    switch (type) {
        case 'image':   return { imageMessage: { ...mediaMeta, mimetype: 'image/jpeg', caption: text, fileLength: 123456, height: 1080, width: 1920 } };
        case 'audio':   return { audioMessage: { ...mediaMeta, mimetype: 'audio/ogg; codecs=opus', fileLength: 12345, seconds: Math.max(1, Math.min(3600, Number(duration) || 12)), ptt: true } };
        case 'video':   return { videoMessage: { ...mediaMeta, mimetype: 'video/mp4', caption: text, fileLength: 1234567, seconds: Math.max(1, Math.min(3600, Number(duration) || 15)), height: 1080, width: 1920 } };
        case 'sticker': return { stickerMessage: { ...mediaMeta, mimetype: 'image/webp', fileLength: 54321, isAnimated: false } };
        case 'doc':     return { documentMessage: { ...mediaMeta, mimetype: 'application/pdf', title: text || 'document.pdf', fileName: text || 'document.pdf', fileLength: 98765 } };
        default:        return { extendedTextMessage: { text } };
    }
}

function extractOptions(input) {
    let type = 'text', dur = 0;
    let cleaned = input.replace(/--type=(text|image|audio|video|sticker|doc)\b/gi, (_, v) => { type = v.toLowerCase(); return ''; });
    cleaned = cleaned.replace(/--dur=(\d+)\b/gi, (_, v) => { const n = parseInt(v, 10); if (Number.isFinite(n)) dur = n; return ''; });
    return { type, dur, text: cleaned.replace(/[ \t]{2,}/g, ' ').trim() };
}

function fakeStanzaId() {
    return '3EB0' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

function isLikelyLid(num, sock) {
    const store = sock?.store || sock?.authState?.store;
    if (store?.contacts) {
        for (const jid of Object.keys(store.contacts)) {
            if (jid.endsWith('@lid') && jid.startsWith(num)) return true;
        }
    }
    return num.length >= 16;
}

async function deleteCommandMessage(sock, message, chatJid) {
    try {
        const key = safeGetKey(message);
        if (!key || !chatJid) return;
        await sock.sendMessage(chatJid, { delete: key });
    } catch (err) {
        log.warn({ err: err.message }, 'Could not delete command message');
    }
}

async function safeReply(sock, message, chatJid, text) {
    try {
        if (typeof message?.reply === 'function') return await message.reply(text);
        if (chatJid) return await sock.sendMessage(chatJid, { text }, { quoted: message });
    } catch (err) {
        log.error({ err: err.message }, 'safeReply failed');
    }
}

// ============ الأمر ============
export default {
    name: 'fake',
    aliases: ['fq', 'fakequote', 'fquote'],
    category: 'owner',
    description: 'تزييف سياق الاقتباس مع دعم وسائط وهمية.',
    usage: '<mention|reply|number> <fakeText> | <yourReply> [--type=...] [--dur=seconds]',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        const chatJid = safeGetChatJid(message, sock);
        if (!chatJid) {
            log.error('Cannot resolve chatJid');
            return;
        }

        if (!ctx?.access?.isOwner && !ctx?.access?.isCreator && !ctx?.access?.isRoot) {
            return safeReply(sock, message, chatJid, panel('FAKE', ['Access denied.', 'Owner rank or higher required.']));
        }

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
                targetJid = chatJid;
            }
        }

        if (!targetJid) return safeReply(sock, message, chatJid, panel('FAKE', ['Could not detect target.']));
        if (!fakeText) return safeReply(sock, message, chatJid, panel('FAKE', ['Fake text is empty.']));
        if (!replyText) return safeReply(sock, message, chatJid, panel('FAKE', ['Reply text is empty (after `|`).']));

        // ===== تحديد أفضل JID للعرض (lid → PN إن توفرت) + الاسم =====
        const { jid: displayJid, info, originalLid } = pickDisplayJid(sock, targetJid);

        // اسم العرض للـ log فقط (واتساب لا يقبل name في contextInfo)
        const displayName = info?.name || info?.pushName || displayJid.split('@')[0];
        log.info({ displayJid, displayName, originalLid }, 'Resolved target for display');

        const quotedMessage = buildQuotedMessage(type, fakeText, dur);

        try {
            // ===== بناء mentionedJid بشكل صحيح =====
            // نمرر كلا المعرفين: displayJid + originalLid (إن وجد)
            // هكذا واتساب يستطيع الربط بالاسم من جهات الاتصال
            const mentionList = [displayJid];
            if (originalLid && originalLid !== displayJid) mentionList.push(originalLid);

            await sock.sendMessage(chatJid, {
                text: replyText,
                contextInfo: {
                    stanzaId: fakeStanzaId(),
                    participant: displayJid,          // ← الـ JID الذي سيظهر
                    remoteJid: isGroup ? chatJid : undefined,
                    quotedMessage,
                    mentionedJid: mentionList,        // ← يظهر كـ @اسم
                },
            });

            log.warn({ target: displayJid, type, dur }, 'Fake quote sent');
            await deleteCommandMessage(sock, message, chatJid);
        } catch (err) {
            log.error({ err: err.message }, 'Failed to send fake quote');
            return safeReply(sock, message, chatJid, panel('FAKE', [`Send failed: ${err.message}`]));
        }
    },
};