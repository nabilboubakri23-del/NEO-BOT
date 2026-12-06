/**
 * .gcard [@user]
 *
 * Sends a real group-invite message with the selected account's profile
 * thumbnail. The thumbnail is static for all group members.
 */
const MAX_THUMBNAIL_BYTES = 256 * 1024;
const PROFILE_TIMEOUT_MS = 5000;
const GROUP_DATA_TIMEOUT_MS = 8000;
const SEND_TIMEOUT_MS = 12000;

function withTimeout(promise, ms, label) {
    let timer;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
        })
    ]).finally(() => clearTimeout(timer));
}

function getTargetJid(message) {
    const mentioned = message?.mentionedJid;
    if (Array.isArray(mentioned) && mentioned.length) return mentioned[0];
    return message?.sender || message?.key?.participant || null;
}

async function getThumbnail(sock, jid) {
    if (!jid) return undefined;

    let url;
    try {
        // Bound profilePictureUrl itself; the previous timeout only covered fetch(),
        // so this request could hold the command open until the socket disconnected.
        url = await withTimeout(
            sock.profilePictureUrl(jid, 'image'),
            PROFILE_TIMEOUT_MS,
            'Profile-picture lookup'
        );
    } catch {
        return undefined;
    }
    if (!url) return undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROFILE_TIMEOUT_MS);
    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) return undefined;
        const bytes = Buffer.from(await response.arrayBuffer());
        return bytes.length > 0 && bytes.length <= MAX_THUMBNAIL_BYTES ? bytes : undefined;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

async function safeReply(message, text) {
    try {
        await message.reply(text);
    } catch {
        // The WhatsApp transport may already be reconnecting; do not turn a
        // handled send failure into a second misleading command exception.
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
            return safeReply(message, 'This command works only in groups.');
        }

        const targetJid = getTargetJid(message);
        if (!targetJid) {
            return safeReply(message, 'Could not resolve the target WhatsApp account.');
        }

        let metadata;
        let inviteCode;
        try {
            [metadata, inviteCode] = await withTimeout(
                Promise.all([
                    sock.groupMetadata(chat),
                    sock.groupInviteCode(chat)
                ]),
                GROUP_DATA_TIMEOUT_MS,
                'Group invite data request'
            );
        } catch (error) {
            const reason = error?.message || String(error);
            console.error('[gcard] Group data request failed:', reason);
            return safeReply(
                message,
                reason.includes('timed out')
                    ? 'WhatsApp did not return the group invite data in time. Try again after the connection is stable.'
                    : 'Could not retrieve the group invite. Check the bot connection and group permissions.'
            );
        }

        if (!inviteCode) {
            return safeReply(message, 'WhatsApp did not return a group invite code.');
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
            // This raoltech Baileys revision does not accept a prebuilt
            // groupInviteMessage through sendMessage(). Its sendMessage API
            // expects the high-level "groupInvite" input; passing the raw proto
            // field is misclassified by the media/content pipeline and throws
            // "Invalid media type". Relay the already-built WA proto message
            // directly instead. relayMessage generates an ID when omitted.
            return await withTimeout(
                sock.relayMessage(chat, { groupInviteMessage: inviteMessage }, {}),
                SEND_TIMEOUT_MS,
                'Group-card relay'
            );
        } catch (error) {
            const reason = error?.message || String(error);
            console.error('[gcard] Send failed:', reason);

            if (/connection closed|socket|timed out/i.test(reason)) {
                return safeReply(
                    message,
                    'The WhatsApp connection closed or timed out while sending. The bot is reconnecting; retry .gcard after it is online.'
                );
            }

            return safeReply(message, `Could not send the group card: ${reason.slice(0, 160)}`);
        }
    }
};
