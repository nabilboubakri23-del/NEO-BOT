// commands/owner/fake.js
// الأمر: .fake <mention|reply|number> <fakeText> | <yourReply> [--type=...] [--dur=...]
// الصلاحية: owner فما فوق
// تزييف اقتباس رسالة داخل صندوق الاقتباس (نص/صورة/صوت/فيديو/ملصق/مستند)

import crypto from 'node:crypto';
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('fake');
const P = config.bot.prefix;
const CMD = `${P}fake`;

const panel = (title, lines) => box(title, lines);

// ============ أنواع الوسائط المدعومة ============
const QUOTED_TYPES = new Set(['text', 'image', 'audio', 'video', 'sticker', 'doc']);

// ============ أدوات مساعدة ============
const dummyBytes32 = () => crypto.randomBytes(32); // Buffer حقيقي بدل string

/**
 * بناء quotedMessage حسب النوع المطلوب
 */
function buildQuotedMessage(type, text, duration = 0) {
    const mediaMeta = {
        url: 'https://mmg.whatsapp.net/fake',
        fileSha256: dummyBytes32(),
        fileEncSha256: dummyBytes32(),
        mediaKey: dummyBytes32(),
    };

    switch (type) {
        case 'image':
            return {
                imageMessage: {
                    ...mediaMeta,
                    mimetype: 'image/jpeg',
                    caption: text,
                    fileLength: 123456,
                    height: 1080,
                    width: 1920,
                },
            };
        case 'audio':
            return {
                audioMessage: {
                    ...mediaMeta,
                    mimetype: 'audio/ogg; codecs=opus',
                    fileLength: 12345,
                    seconds: Math.max(1, Math.min(3600, Number(duration) || 12)),
                    ptt: true,
                },
            };
        case 'video':
            return {
                videoMessage: {
                    ...mediaMeta,
                    mimetype: 'video/mp4',
                    caption: text,
                    fileLength: 1234567,
                    seconds: Math.max(1, Math.min(3600, Number(duration) || 15)),
                    height: 1080,
                    width: 1920,
                },
            };
        case 'sticker':
            return {
                stickerMessage: {
                    ...mediaMeta,
                    mimetype: 'image/webp',
                    fileLength: 54321,
                    isAnimated: false,
                },
            };
        case 'doc':
            return {
                documentMessage: {
                    ...mediaMeta,
                    mimetype: 'application/pdf',
                    title: text || 'document.pdf',
                    fileName: text || 'document.pdf',
                    fileLength: 98765,
                },
            };
        case 'text':
        default:
            return {
                extendedTextMessage: { text },
            };
    }
}

/**
 * استخراج الخيارات --type و --dur من النص بالكامل (قبل التقسيم على |)
 */
function extractOptions(input) {
    let type = 'text';
    let dur = 0;

    let cleaned = input.replace(/--type=(text|image|audio|video|sticker|doc)\b/gi, (_, v) => {
        type = v.toLowerCase();
        return '';
    });

    cleaned = cleaned.replace(/--dur=(\d+)\b/gi, (_, v) => {
        const n = parseInt(v, 10);
        if (Number.isFinite(n)) dur = n;
        return '';
    });

    cleaned = cleaned.replace(/[ \t]{2,}/g, ' ').trim();
    return { type, dur, text: cleaned };
}

function fakeStanzaId() {
    return '3EB0' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

async function deleteCommandMessage(sock, message) {
    try {
        await sock.sendMessage(message.key.remoteJid, { delete: message.key });
    } catch (err) {
        log.warn({ err: err.message }, 'Could not delete command message (not admin?)');
    }
}

/**
 * تصنيف رقم كـ JID صالح: هاتف دولي أم @lid
 * - أرقام الهواتف الدولية: 10–15 رقم
 * - @lid: يبدأ بـ 15+ رقم أو يبدأ بـ 2 ولا يحتوي على بادئة دولة معروفة
 *   (نترك ذلك لتحديد المستخدم — نتحقق إن كان الرقم موجوداً في الـ store)
 */
function isLikelyLid(num, sock) {
    // لو البوت يعرف lidMapping (Baileys أحياناً يوفره) — نتحقق منه
    const store = sock?.store || sock?.authState?.store;
    if (store?.contacts) {
        for (const [jid, contact] of Object.entries(store.contacts)) {
            if (jid.endsWith('@lid') && contact?.id?.replace(/\D/g, '') === num) return true;
        }
    }
    // بدون خريطة: أرقام فائقة الطول (16+) على الأرجح @lid
    return num.length >= 16;
}

export default {
    name: 'fake',
    aliases: ['fq', 'fakequote', 'fquote'],
    category: 'owner',
    description: 'تزييف سياق الاقتباس مع دعم وسائط وهمية.',
    usage: '<mention|reply|number> <fakeText> | <yourReply> [--type=...] [--dur=seconds]',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        // فحص احتياطي (permission يغطيه لكن نضمنه)
        if (!ctx?.access?.isOwner && !ctx?.access?.isCreator && !ctx?.access?.isRoot) {
            return message.reply(panel('FAKE', ['Access denied.', 'Owner rank or higher required.']));
        }

        // ----- help -----
        if (!args.length || args[0] === 'help' || args[0] === '-h') {
            return message.reply(
                panel('FAKE HELP', [
                    `${CMD} @user fakeText | yourReply`,
                    `${CMD} 2126xxxxxxx fakeText | yourReply`,
                    `(reply) ${CMD} fakeText | yourReply`,
                    '',
                    'Options:',
                    '  --type=text|image|audio|video|sticker|doc',
                    '  --dur=seconds',
                ])
            );
        }

        // ----- استخراج الخيارات من النص الكامل أولاً -----
        const rawWithOpts = args.join(' ');
        const { type, dur, text: raw } = extractOptions(rawWithOpts);

        if (!raw.includes('|')) {
            return message.reply(
                panel('FAKE', [
                    'Missing separator `|`.',
                    `Usage: ${CMD} <target> <fakeText> | <yourReply>`,
                ])
            );
        }

        // ----- تقسيم على | -----
        const pipeIdx = raw.indexOf('|');
        let leftPart = raw.slice(0, pipeIdx).trim();
        const replyText = raw.slice(pipeIdx + 1).trim();

        // ----- استخراج السياق -----
        const contextInfo = message.message?.extendedTextMessage?.contextInfo || {};
        const mentionedJid = contextInfo.mentionedJid?.[0];
        const quotedParticipant = contextInfo.participant;
        const chatJid = message.key.remoteJid;
        const isGroup = chatJid?.endsWith('@g.us');

        let targetJid = null;
        let fakeText = leftPart;

        // ----- تحديد الهدف بالأولوية: mention > number > reply > DM -----
        if (mentionedJid) {
            // 1) منشن
            targetJid = mentionedJid;
            fakeText = fakeText.replace(/@\d+/g, '').trim();
        } else {
            // 2) رقم في بداية النص
            const firstWord = fakeText.split(/\s+/)[0] || '';
            const cleanNumber = firstWord.replace(/[^0-9]/g, '');

            if (cleanNumber.length >= 10 && cleanNumber.length <= 15) {
                // رقم هاتف دولي عادي
                targetJid = `${cleanNumber}@s.whatsapp.net`;
                fakeText = fakeText.slice(firstWord.length).trim();
            } else if (isLikelyLid(cleanNumber, sock)) {
                // @lid
                targetJid = `${cleanNumber}@lid`;
                fakeText = fakeText.slice(firstWord.length).trim();
            } else if (quotedParticipant && isGroup) {
                // 3) رد في مجموعة
                targetJid = quotedParticipant;
            } else if (!isGroup && chatJid) {
                // 4) في الخاص: الطرف الآخر
                targetJid = chatJid;
            }
        }

        // ----- التحقق -----
        if (!targetJid) {
            return message.reply(
                panel('FAKE', [
                    'Could not detect target.',
                    'Use: mention, reply, or full international number.',
                ])
            );
        }
        if (!fakeText) {
            return message.reply(panel('FAKE', ['Fake text is empty.']));
        }
        if (!replyText) {
            return message.reply(panel('FAKE', ['Reply text is empty (after `|`).']));
        }

        // ----- بناء quotedMessage -----
        const quotedMessage = buildQuotedMessage(type, fakeText, dur);

        // ----- إرسال بدون { quoted: message } لتجنب تصادم contextInfo -----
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

            log.warn({ target: targetJid, type, dur, by: message.sender }, 'Fake quote sent');

            // حذف رسالة الأمر (اختياري)
            await deleteCommandMessage(sock, message);
        } catch (err) {
            log.error({ err: err.message }, 'Failed to send fake quote');
            return message.reply(panel('FAKE', [`Send failed: ${err.message}`]));
        }
    },
};