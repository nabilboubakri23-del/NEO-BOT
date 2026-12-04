// commands/owner/fake.js
// الأمر: .fake <هدف> <نص_مزيف> | <ردك> [--type=text|image|audio|video|sticker|doc] [--dur=12]
// الصلاحية: owner فما فوق
// تزييف اقتباس رسالة داخل صندوق الاقتباس (مع دعم أنواع الوسائط)

import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';
import { resolveUserTarget } from '../../utils/targets.js';

const log = child('fake');
const P = config.bot.prefix;
const CMD = `${P}fake`;

const panel = (title, lines) => box(title, lines);

// ============ أنواع الوسائط المدعومة داخل الاقتباس ============
const QUOTED_TYPES = new Set(['text', 'image', 'audio', 'video', 'sticker', 'doc']);

/**
 * بناء quotedMessage حسب النوع المطلوب
 * @param {string} type - text|image|audio|video|sticker|doc
 * @param {string} text - النص المزيف
 * @param {number} duration - مدة وهمية بالثواني (للصوت/الفيديو)
 */
function buildQuotedMessage(type, text, duration = 0) {
    switch (type) {
        case 'image':
            return {
                imageMessage: {
                    url: 'https://mmg.whatsapp.net/fake',
                    mimetype: 'image/jpeg',
                    caption: text,
                    fileSha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                    fileLength: 123456,
                    height: 1080,
                    width: 1920,
                    mediaKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                },
            };
        case 'audio':
            return {
                audioMessage: {
                    url: 'https://mmg.whatsapp.net/fake',
                    mimetype: 'audio/ogg; codecs=opus',
                    fileSha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                    fileLength: 12345,
                    seconds: Math.max(1, Math.min(3600, Number(duration) || 12)),
                    ptt: true, // voice note
                    mediaKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                },
            };
        case 'video':
            return {
                videoMessage: {
                    url: 'https://mmg.whatsapp.net/fake',
                    mimetype: 'video/mp4',
                    caption: text,
                    fileSha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                    fileLength: 1234567,
                    seconds: Math.max(1, Math.min(3600, Number(duration) || 15)),
                    height: 1080,
                    width: 1920,
                    mediaKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                },
            };
        case 'sticker':
            return {
                stickerMessage: {
                    url: 'https://mmg.whatsapp.net/fake',
                    mimetype: 'image/webp',
                    fileSha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                    fileLength: 54321,
                    isAnimated: false,
                    mediaKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                },
            };
        case 'doc':
            return {
                documentMessage: {
                    url: 'https://mmg.whatsapp.net/fake',
                    mimetype: 'application/pdf',
                    title: text || 'document.pdf',
                    fileName: text || 'document.pdf',
                    fileSha256: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                    fileLength: 98765,
                    mediaKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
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
 * استخراج الخيارات (--type=, --dur=) من النص
 */
function extractOptions(text) {
    let type = 'text';
    let dur = 0;

    text = text.replace(/--type=(\w+)/gi, (_, v) => {
        if (QUOTED_TYPES.has(v.toLowerCase())) type = v.toLowerCase();
        return '';
    });
    text = text.replace(/--dur=(\d+)/gi, (_, v) => {
        dur = parseInt(v, 10);
        return '';
    });

    return { type, dur, text: text.replace(/\s{2,}/g, ' ').trim() };
}

/**
 * توليد stanzaId وهمي بصيغة WhatsApp
 */
function fakeStanzaId() {
    return '3EB0' + Math.random().toString(16).slice(2, 14).toUpperCase();
}

/**
 * حذف رسالة الأمر (إن كان البوت مشرفاً — يفشل بصمت)
 */
async function deleteCommandMessage(sock, message) {
    try {
        await sock.sendMessage(message.key.remoteJid, { delete: message.key });
    } catch (err) {
        log.warn({ err: err.message }, 'Could not delete command message (not admin?)');
    }
}

export default {
    name: 'fake',
    aliases: ['fq', 'fakequote', 'fquote'],
    category: 'owner',
    description: 'تزييف سياق الاقتباس (reply/mention/number) مع دعم وسائط وهمية.',
    usage: '<mention|reply|number> <fakeText> | <yourReply> [--type=text|image|audio|video|sticker|doc] [--dur=seconds]',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        // فحص احتياطي
        if (!ctx.access.isOwner && !ctx.access.isCreator && !ctx.access.isRoot) {
            return message.reply(panel('FAKE', ['Access denied.', 'Owner rank or higher required.']));
        }

        // ----- help -----
        if (!args.length || args[0] === 'help' || args[0] === '-h') {
            return message.reply(
                panel('FAKE HELP', [
                    `${CMD} @user fakeText | yourReply`,
                    `${CMD} 2126xxxxxxx fakeText | yourReply`,
                    `(or reply to a message) ${CMD} fakeText | yourReply`,
                    '',
                    'Options:',
                    '  --type=text|image|audio|video|sticker|doc',
                    '  --dur=seconds   (audio/video duration)',
                    '',
                    'Examples:',
                    `  ${CMD} @ali hello there | hi 👋`,
                    `  ${CMD} @ali see this pic | wow --type=image`,
                    `  ${CMD} @ali voice note | lol --type=audio --dur=25`,
                ])
            );
        }

        // ----- دمج args في نص واحد -----
        let raw = args.join(' ');
        if (!raw.includes('|')) {
            return message.reply(
                panel('FAKE', [
                    'Missing separator `|`.',
                    '',
                    'Usage:',
                    `${CMD} <target> <fakeText> | <yourReply>`,
                    `Example: ${CMD} @ali hello | hi`,
                ])
            );
        }

        // ----- تقسيم على | -----
        const pipeIdx = raw.indexOf('|');
        let leftPart = raw.slice(0, pipeIdx).trim();
        const replyText = raw.slice(pipeIdx + 1).trim();

        // ----- استخراج الخيارات من الطرف الأيسر -----
        const { type, dur, text: cleanedLeft } = extractOptions(leftPart);
        leftPart = cleanedLeft;

        // ----- تحديد الهدف (mention / reply / number) -----
        const contextInfo = message.message?.extendedTextMessage?.contextInfo || {};
        const mentionedJid = contextInfo.mentionedJid?.[0];
        const quotedParticipant = contextInfo.participant;

        let targetJid = null;
        let fakeText = leftPart;

        if (mentionedJid) {
            // الحالة 1: منشن
            targetJid = mentionedJid;
            fakeText = fakeText.replace(/@\d+/g, '').trim();
        } else if (quotedParticipant && message.key.remoteJid?.endsWith('@g.us')) {
            // الحالة 2: رد — فقط في المجموعات (في الخاص، quotedParticipant = هوية البوت)
            targetJid = quotedParticipant;
        } else {
            // الحالة 3: رقم في بداية النص
            const firstWord = fakeText.split(/\s+/)[0] || '';
            const cleanNumber = firstWord.replace(/[^0-9]/g, '');
            if (cleanNumber.length >= 7) {
                // دعم @lid إن كان الرقم داخل النطاق الحديث (طويل)
                targetJid = cleanNumber.length >= 15
                    ? `${cleanNumber}@lid`
                    : `${cleanNumber}@s.whatsapp.net`;
                fakeText = fakeText.slice(firstWord.length).trim();
            }
        }

        // ----- التحقق -----
        if (!targetJid) {
            return message.reply(
                panel('FAKE', [
                    'Could not detect target.',
                    'Use: mention, reply, or full number.',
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

        // ----- إرسال الرسالة المزيّفة -----
        try {
            await sock.sendMessage(
                message.key.remoteJid,
                {
                    text: replyText,
                    contextInfo: {
                        stanzaId: fakeStanzaId(),
                        participant: targetJid,
                        remoteJid: message.key.remoteJid.endsWith('@g.us')
                            ? message.key.remoteJid
                            : undefined,
                        quotedMessage,
                        mentionedJid: [targetJid],
                    },
                },
                { quoted: message }
            );

            log.warn(
                { target: targetJid, type, dur, by: message.sender },
                'Fake quote sent'
            );

            // ----- حذف رسالة الأمر (اختياري، يفشل بصمت) -----
            await deleteCommandMessage(sock, message);
        } catch (err) {
            log.error({ err: err.message }, 'Failed to send fake quote');
            return message.reply(panel('FAKE', [`Send failed: ${err.message}`]));
        }
    },
};
