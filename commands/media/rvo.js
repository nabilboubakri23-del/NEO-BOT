// src/commands/media/rvo.js
// Command: .rvo (reply to a view-once message)
// Description: Decrypts and re-sends view-once media (Image, Video, Audio, Sticker, Document).
// Permission: vip or higher

import { downloadMedia, findMedia } from '../../utils/media.js';
import { UsageError } from '../../utils/errors.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('rvo');
const panel = (title, lines) => box(title, lines);

// ============================================================
// View-Once Detection
// ============================================================
const isViewOnce = (message) => {
    const content = message.quoted?.message || message?.msg?.message || {};
    
    // Check direct wrappers
    if (
        content.viewOnceMessage || 
        content.viewOnceMessageV2 || 
        content.viewOnceMessageV2Extension
    ) return true;

    // Check inner wrappers (ephemeral)
    const inner = content.ephemeralMessage?.message || content;
    
    // Check if any media type has viewOnce flag
    return Boolean(
        inner.viewOnceMessage || 
        inner.viewOnceMessageV2 || 
        inner.viewOnceMessageV2Extension ||
        ['imageMessage', 'videoMessage', 'audioMessage'].some((t) => inner[t]?.viewOnce)
    );
};

// ============================================================
// Payload Builder (Supports all media types)
// ============================================================
export const buildPayload = (media, buffer) => {
    const base = { mimetype: media.mimetype };
    
    switch (media.kind) {
        case 'image':
            return { ...base, image: buffer, mimetype: media.mimetype || 'image/jpeg' };
        case 'video':
            return { ...base, video: buffer, mimetype: media.mimetype || 'video/mp4', gifPlayback: media.gifPlayback || false };
        case 'audio':
            return { ...base, audio: buffer, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: media.ptt || false };
        case 'sticker':
            return { sticker: buffer, mimetype: media.mimetype || 'image/webp' };
        case 'document':
            return { 
                ...base, 
                document: buffer, 
                mimetype: media.mimetype || 'application/octet-stream',
                fileName: media.fileName || 'document.file',
                caption: media.caption || ''
            };
        default:
            throw new UsageError(`Unsupported media type: ${media.kind}`);
    }
};

// ============================================================
// Command Definition
// ============================================================
export const rvo = {
    name: 'rvo',
    aliases: ['readviewonce', 'viewonce', 'vv'],
    category: 'media',
    description: 'Reveal a view-once media (Image, Video, Audio, Sticker, Document).',
    usage: '(reply to a view-once message)',
    permission: 'vip',
    cooldown: 5,

    async execute(sock, message, args, ctx) {
        // 1) Ensure it's a reply
        if (!message.quoted) {
            throw new UsageError('Reply to a view-once message with .rvo.');
        }

        // 2) Ensure it's actually view-once
        if (!isViewOnce(message)) {
            throw new UsageError('That message is not view-once.');
        }

        // 3) Find the media (Image, Video, Audio, Sticker, Document)
        // Note: findMedia should be robust enough to extract from wrappers
        const media = findMedia({ raw: null, quoted: message.quoted }, ['image', 'video', 'audio', 'sticker', 'document']);
        
        if (!media) {
            throw new UsageError('Could not find any valid media in the view-once message.');
        }

        // 4) Download and Decrypt (Force Decryption)
        let buffer;
        try {
            // Some Baileys versions require explicit decryption options
            buffer = await downloadMedia(sock, media, { force: true });
            
            if (!buffer || buffer.length === 0) {
                throw new Error('Downloaded media buffer is empty (decryption likely failed).');
            }
        } catch (err) {
            log.error({ err: err.message, kind: media.kind }, 'Failed to download/decrypt view-once media');
            throw new UsageError(`Failed to decrypt media: ${err.message}. The message might be too old or corrupted.`);
        }

        // 5) Send as normal message (Not View Once)
        const payload = buildPayload(media, buffer);
        
        try {
            await sock.sendMessage(
                message.chat || message.key?.remoteJid, 
                payload, 
                { quoted: message.raw || message.msg }
            );
            
            log.info({ kind: media.kind, size: buffer.length }, 'View-once media revealed successfully');
        } catch (err) {
            log.error({ err: err.message }, 'Failed to send revealed media');
            throw new UsageError(`Failed to send media: ${err.message}`);
        }
    }
};

export default [rvo];