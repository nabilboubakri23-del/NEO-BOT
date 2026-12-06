// src/commands/media/rvo.js
import { downloadMediaMessage, getContentType } from '@whiskeysockets/baileys';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('rvo');
const panel = (title, lines) => box(title, lines);

// تفكيك غلاف العرض لمرة واحدة واستخراج الرسالة الفعلية
function unwrapViewOnce(rawMsg) {
    if (!rawMsg) return null;
    // النوع V2 و V2Extension لهما الأولوية
    const inner =
        rawMsg.viewOnceMessageV2Extension?.message ||
        rawMsg.viewOnceMessageV2?.message ||
        rawMsg.viewOnceMessage?.message ||
        rawMsg;
    return inner;
}

function buildPayloadFromType(type, buffer, innerMsg) {
    const media = innerMsg[type];
    if (type === 'imageMessage') {
        return { image: buffer, mimetype: media.mimetype || 'image/jpeg', caption: media.caption || '' };
    }
    if (type === 'videoMessage') {
        return { video: buffer, mimetype: media.mimetype || 'video/mp4', caption: media.caption || '', gifPlayback: media.gifPlayback || false };
    }
    if (type === 'audioMessage') {
        return { audio: buffer, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: media.ptt || false };
    }
    if (type === 'stickerMessage') {
        return { sticker: buffer };
    }
    if (type === 'documentMessage') {
        return { document: buffer, mimetype: media.mimetype, fileName: media.fileName || 'document.file', caption: media.caption || '' };
    }
    throw new Error(`Unsupported media type: ${type}`);
}

export const rvo = {
    name: 'rvo',
    aliases: ['readviewonce', 'viewonce', 'vv'],
    category: 'media',
    description: 'Reveal a view-once media (Image, Video, Audio, Sticker, Document).',
    usage: '(reply to a view-once message)',
    permission: 'vip',
    cooldown: 5,

    async execute(sock, message, args, ctx) {
        // 1. يجب أن يكون رداً على رسالة
        if (!message.quoted) {
            throw new Error('Reply to a view-once message with .rvo.');
        }

        // 2. الحصول على محتوى الرسالة المقتبسة (تحتاج إلى التكيف مع الهيكل الفعلي للرسالة في البوت الخاص بك)
        const quotedRaw = message.quoted.message || message.quoted.msg?.message || message.quoted;
        
        // 3. التحقق من أنها عرض لمرة واحدة وتفكيك الغلاف
        const isVO = quotedRaw.viewOnceMessage || quotedRaw.viewOnceMessageV2 || quotedRaw.viewOnceMessageV2Extension;
        if (!isVO) {
            throw new Error('That message is not view-once.');
        }

        const innerMsg = unwrapViewOnce(quotedRaw);
        if (!innerMsg) {
            throw new Error('Failed to unwrap view-once message.');
        }

        // 4. الحصول على نوع الوسائط
        const messageType = getContentType(innerMsg);
        const supportedTypes = ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage'];
        if (!supportedTypes.includes(messageType)) {
            throw new Error(`Unsupported view-once media type: ${messageType}`);
        }

        // 5. بناء كائن الرسالة الكامل الذي يحتاجه downloadMediaMessage
        // ملاحظة: يجب استخدام الرسالة المقتبسة الأصلية كحامل، مع استبدال message بالمحتوى الداخلي
        const fullMessage = {
            ...message.quoted,
            message: innerMsg
        };

        // 6. التنزيل وفك التشفير - هذه هي النقطة الأساسية
        let buffer;
        try {
            buffer = await downloadMediaMessage(
                fullMessage,
                'buffer',
                {},
                {
                    logger: sock.logger,
                    // آلية إعادة الطلب الأساسية: عند انتهاء صلاحية الوسائط، اطلب من المرسل إعادة الرفع تلقائياً
                    reuploadRequest: sock.updateMediaMessage
                }
            );
            
            if (!buffer || buffer.length === 0) {
                throw new Error('Decrypted buffer is empty.');
            }
        } catch (err) {
            log.error({ err: err.message, messageType }, 'Download/decrypt failed');
            throw new Error(`Decrypt failed: ${err.message}. The media may be too old or was opened on the sender\'s phone.`);
        }

        // 7. الإرسال كرسالة عادية (إزالة علامة viewOnce)
        const payload = buildPayloadFromType(messageType, buffer, innerMsg);
        
        await sock.sendMessage(
            message.chat || message.key?.remoteJid,
            payload,
            { quoted: message.raw || message.msg }
        );

        log.info({ type: messageType, size: buffer.length }, 'View-once media revealed');
    }
};

export default [rvo];