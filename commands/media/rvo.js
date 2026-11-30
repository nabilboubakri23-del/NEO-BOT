import { downloadMedia, findMedia } from '../../utils/media.js';
import { UsageError } from '../../utils/errors.js';

/**
 * .rvo: reply to a view-once message (image, video or voice note) and the bot
 * sends the media again as a normal message that everyone can open.
 * VIP and above only.
 */

const isViewOnce = (message) => {
    const content = message.quoted?.message || {};
    if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return true;
    const inner = content.ephemeralMessage?.message || content;
    return Boolean(inner.viewOnceMessage || inner.viewOnceMessageV2 || inner.viewOnceMessageV2Extension
        || ['imageMessage', 'videoMessage', 'audioMessage'].some((t) => inner[t]?.viewOnce));
};

export const buildPayload = (media, buffer) => {
    if (media.kind === 'image') return { image: buffer, mimetype: media.mimetype || 'image/jpeg' };
    if (media.kind === 'video') return { video: buffer, mimetype: media.mimetype || 'video/mp4' };
    return { audio: buffer, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: media.ptt };
};

export const rvo = {
    name: 'rvo',
    aliases: ['readviewonce', 'viewonce', 'vv'],
    category: 'media',
    description: 'Reveal a view-once photo, video or voice note so everyone can see it.',
    usage: '(reply to a view-once message)',
    permission: 'vip',
    cooldown: 5,
    async execute(sock, message) {
        if (!message.quoted) throw new UsageError('Reply to a view-once message with .rvo.');
        const media = findMedia({ raw: null, quoted: message.quoted }, ['image', 'video', 'audio']);
        if (!media) throw new UsageError('Reply to a view-once photo, video or voice note.');
        if (!isViewOnce(message)) throw new UsageError('That message is not view-once.');
        const buffer = await downloadMedia(sock, media);
        await sock.sendMessage(message.chat, buildPayload(media, buffer), { quoted: message.raw });
    }
};

export default [rvo];
