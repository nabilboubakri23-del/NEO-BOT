/**
 * .gcard [@user]
 *
 * Sends a genuine group-invite message card. The selected user's profile
 * picture is embedded as the card thumbnail; it is static for every viewer.
 * This does NOT make WhatsApp display each recipient's own local avatar and
 * does not create a verified badge.
 */
const MAX_THUMBNAIL_BYTES = 256 * 1024;
const PICTURE_TIMEOUT_MS = 2500;

function getTargetJid(message) {
    const mentioned = message?.mentionedJid;
    if (Array.isArray(mentioned) && mentioned.length) return mentioned[0];
    return message?.sender || message?.key?.participant || null;
}

async function getThumbnail(sock, jid) {
    if (!jid) return undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PICTURE_TIMEOUT_MS);

    try {
        const url = await sock.profilePictureUrl(jid, 'image');
        if (!url) return undefined;

        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) return undefined;

        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_THUMBNAIL_BYTES) return undefined;

        return bytes;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

export default {
    name: 'gcard',
    aliases: ['groupcard'],
    category: 'system',
    description: 'Send a group-invite card with a selected profile thumbnail.',
    usage: '[@user]',
    permission: 'public',
    scope: 'group',
    cooldown: 10,

    async execute(sock, message) {
        const chat = message?.chat || message?.key?.remoteJid;
        if (!chat || !chat.endsWith('@g.us')) {
            return message.reply('This command works only in groups.');
        }

        const targetJid = getTargetJid(message);
        if (!targetJid) {
            return message.reply('Could not resolve the target WhatsApp account.');
        }

        let metadata;
        let inviteCode;

        try {
            [metadata, inviteCode] = await Promise.all([
                sock.groupMetadata(chat),
                sock.groupInviteCode(chat)
            ]);
        } catch {
            return message.reply('Could not retrieve the group invite. The bot may need group-admin permissions.');
        }

        if (!inviteCode) {
            return message.reply('WhatsApp did not return a group invite code.');
        }

        const thumbnail = await getThumbnail(sock, targetJid);
        const targetLabel = targetJid.split('@')[0].split(':')[0];

        const inviteMessage = {
            groupJid: chat,
            inviteCode,
            inviteExpiration: 0,
            groupName: metadata.subject || 'WhatsApp Group',
            caption: `Profile card for @${targetLabel}`,
            ...(thumbnail ? { jpegThumbnail: thumbnail } : {})
        };

        try {
            return await sock.sendMessage(chat, {
                groupInviteMessage: inviteMessage,
                ...(targetJid.includes('@s.whatsapp.net')
                    ? { mentions: [targetJid] }
                    : {})
            });
        } catch (error) {
            return message.reply('Could not send the group card. Check the bot logs for the underlying error.');
        }
    }
};
