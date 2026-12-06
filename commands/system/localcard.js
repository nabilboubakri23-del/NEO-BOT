import config from '../../config/config.js';

const MAX_THUMBNAIL_BYTES = 256 * 1024;
const LOOKUP_TIMEOUT_MS = 2500;
const CACHE_TTL_MS = 10 * 60 * 1000;
const pictureCache = new Map();

async function getOwnProfilePicture(sock, jid) {
    if (!jid || typeof jid !== 'string' || !jid.includes('@')) return null;
    const cached = pictureCache.get(jid);
    if (cached && cached.expiresAt > Date.now()) return cached.buffer;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
    try {
        const url = await sock.profilePictureUrl(jid, 'image');
        if (!url) return null;
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) return null;
        const declaredSize = Number(response.headers.get('content-length') || 0);
        if (declaredSize > MAX_THUMBNAIL_BYTES) return null;
        const buffer = Buffer.from(await response.arrayBuffer());
        if (!buffer.length || buffer.length > MAX_THUMBNAIL_BYTES) return null;

        pictureCache.set(jid, { buffer, expiresAt: Date.now() + CACHE_TTL_MS });
        if (pictureCache.size > 150) pictureCache.delete(pictureCache.keys().next().value);
        return buffer;
    } catch {
        return null;
    } finally {
        clearTimeout(timeout);
    }
}

function getSenderJid(message) {
    const jid = message.sender || message.key?.participant || message.participant;
    return typeof jid === 'string' && jid.includes('@') ? jid : null;
}

export default {
    name: 'localcard',
    aliases: ['mycard'],
    category: 'system',
    description: 'Send a profile-based WhatsApp preview card.',
    usage: '',
    permission: 'public',
    cooldown: 5,

    async execute(sock, message) {
        const chat = message.chat || message.key?.remoteJid;
        if (!chat) return message.reply('Unable to determine this chat.');

        const senderJid = getSenderJid(message);
        const thumbnail = senderJid ? await getOwnProfilePicture(sock, senderJid) : null;
        const displayName = String(
            message.pushName || message.name || message.senderName || 'WhatsApp user'
        ).slice(0, 60);

        const contextInfo = {
            externalAdReply: {
                title: displayName,
                body: 'Personal profile card',
                mediaType: 1,
                renderLargerThumbnail: true,
                showAdAttribution: false,
                ...(config.bot.website ? { sourceUrl: config.bot.website } : {}),
                ...(thumbnail ? { thumbnail } : {})
            }
        };

        const text = [
            `*${displayName}*`,
            '',
            'Personal profile preview',
            thumbnail ? 'Profile picture: loaded' : 'Profile picture: unavailable',
            '',
            'This is a standard WhatsApp preview card.'
        ].join('\n');

        return sock.sendMessage(chat, { text, contextInfo });
    }
};
