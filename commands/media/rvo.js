import { downloadMediaMessage, getContentType, normalizeMessageContent } from 'baileys'; // أو @aldy11/baileys

export const rvo = {
    name: 'rvo',
    aliases: ['readviewonce', 'viewonce', 'vv'],
    category: 'media',
    description: 'Reveal a view-once media.',
    usage: '(reply to a view-once message)',
    permission: 'vip',

    async execute(sock, message, args, ctx) {
        if (!message.quoted) {
            throw new Error('Reply to a view-once message with .rvo.');
        }

        // محاولة استخدام normalizeMessageContent للكشف بشكل موحد عن جميع أنواع الأغلفة
        const quotedRaw = message.quoted.message || message.quoted.msg?.message || message.quoted;
        const normalized = normalizeMessageContent(quotedRaw);

        // التحقق من علامة viewOnce (بما في ذلك الحالة التي تظهر فيها كـ stub)
        const isVO = 
            quotedRaw?.viewOnceMessage ||
            quotedRaw?.viewOnceMessageV2 ||
            quotedRaw?.viewOnceMessageV2Extension ||
            normalized?.imageMessage?.viewOnce ||
            normalized?.videoMessage?.viewOnce ||
            normalized?.audioMessage?.viewOnce;

        if (!isVO) {
            // التحقق من stub (عندما لا يقوم واتساب بتوزيع الوسائط على هذا الجهاز)
            if (message.quoted?.messageStubParameters?.includes('view_once_unavailable')) {
                throw new Error('View-once is unavailable for this bot device. Switch to an Android-companion Baileys fork.');
            }
            throw new Error('That message is not view-once.');
        }

        const innerMsg = normalized || quotedRaw.viewOnceMessageV2?.message || quotedRaw.viewOnceMessage?.message || quotedRaw;
        const messageType = getContentType(innerMsg);
        const supportedTypes = ['imageMessage', 'videoMessage', 'audioMessage'];

        if (!supportedTypes.includes(messageType)) {
            throw new Error(`Unsupported view-once type: ${messageType}`);
        }

        const fullMessage = { ...message.quoted, message: innerMsg };

        let buffer;
        try {
            buffer = await downloadMediaMessage(fullMessage, 'buffer', {}, {
                logger: sock.logger,
                reuploadRequest: sock.updateMediaMessage
            });
            if (!buffer || buffer.length === 0) throw new Error('Empty buffer.');
        } catch (err) {
            throw new Error(`Decrypt failed: ${err.message}. The media may have expired or been opened elsewhere.`);
        }

        const media = innerMsg[messageType];
        let payload;
        if (messageType === 'imageMessage') payload = { image: buffer, mimetype: media.mimetype || 'image/jpeg', caption: media.caption || '' };
        else if (messageType === 'videoMessage') payload = { video: buffer, mimetype: media.mimetype || 'video/mp4', caption: media.caption || '' };
        else if (messageType === 'audioMessage') payload = { audio: buffer, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: media.ptt || false };

        await sock.sendMessage(message.chat || message.key?.remoteJid, payload, { quoted: message.raw || message.msg });
    }
};

export default [rvo];