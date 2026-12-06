// commands/system/test.js
// .test / .تست / .بوت
// Sends the native-flow interactive message (each viewer sees their own picture) with NEO BOT info.
// The fake quote (.fakeq) is always applied to this message, whatever the .fakeq switch says.
import config from '../../config/config.js';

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
        console.warn('[test] Success reaction failed:', error?.message || error);
    }
}

const formatUptime = (seconds) => {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${d ? `${d}d ` : ''}${h}h ${m}m`;
};

const botInfoText = () => [
    `${config.bot.name} - SERVER STATUS`,
    '',
    `Version: ${config.bot.version}`,
    `Prefix: ${config.bot.prefix}`,
    `Uptime: ${formatUptime(process.uptime())}`,
    `Status: online`
].join('\n');

export default {
    name: 'test',
    aliases: ['card', 'تست', 'بوت'],
    category: 'system',
    description: 'Sends the NEO BOT native-flow status message.',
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
                        title: `${config.bot.name} 🌺`
                    },
                    body: {
                        text: botInfoText()
                    },
                    footer: {
                        text: config.bot.footer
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
            { messageId, forceFakeQ: true }
        );

        // The status card is the user-visible response; do not hold the chat's message queue
        // while WhatsApp acknowledges this optional, secondary reaction.
        void safeReact(sock, message, chat);
    }
};
