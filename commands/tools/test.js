/**
 * .test / .تست / .بوت
 *
 * Sends the supplied native-flow interactiveMessage payload.
 * This reproduces the structure of the inspected SAAD BOT status message.
 */

function getChatJid(message) {
    return message?.chat
        || message?.key?.remoteJid
        || message?.raw?.key?.remoteJid
        || null;
}

function getMessageKey(message) {
    return message?.key || message?.raw?.key || null;
}

async function safeReact(sock, message, chat) {
    const key = getMessageKey(message);
    if (!key || !chat) return;

    try {
        await sock.sendMessage(chat, {
            react: { text: '✅', key }
        });
    } catch (error) {
        // The interactive message was already relayed; a failed reaction
        // should not turn a successful send into a command failure.
        console.warn('[test] Success reaction failed:', error?.message || error);
    }
}

export default {
    name: 'test',
    aliases: ['تست', 'بوت'],
    category: 'tools',
    description: 'Sends the SAAD-style native-flow status message.',
    usage: '',
    permission: 'public',
    cooldown: 5,

    async execute(sock, message) {
        const chat = getChatJid(message);
        if (!chat) throw new Error('Unable to determine the destination chat.');

        const messageId = typeof sock.generateMessageIDV2 === 'function'
            ? await sock.generateMessageIDV2(chat)
            : `NEO-TEST-${Date.now().toString(36).toUpperCase()}`;

        await sock.relayMessage(
            chat,
            {
                interactiveMessage: {
                    header: {
                        title: '𝐒𝐀𝐀𝐃 𝐁𝐎𝐓 🌺'
                    },
                    body: {
                        text: '𝐒𝐀𝐀𝐃 𝐁𝐎𝐓 - 𝐒𝐄𝐑𝐕𝐄𝐑 𝐒𝐓𝐀𝐓𝐔𝐒'
                    },
                    footer: {
                        text: '𝐒𝐀𝐀𝐃 𝐁𝐎𝐓'
                    },
                    nativeFlowMessage: {
                        buttons: [
                            {
                                name: 'inapp_signup',
                                buttonParamsJson: JSON.stringify({
                                    source: 'saad-bot'
                                })
                            }
                        ],
                        messageParamsJson: ''
                    },
                    contextInfo: {
                        mentionedJid: []
                    }
                }
            },
            { messageId }
        );

        await safeReact(sock, message, chat);
    }
};
