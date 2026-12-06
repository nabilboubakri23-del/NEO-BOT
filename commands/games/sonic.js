import { randomUUID } from 'node:crypto';
import { createSonicMessage } from '../../systems/games/sonic.js';

export default {
    name: 'sonic',
    aliases: ['sonicdash', 'dash'],
    category: 'games',
    description: 'لعبة Sonic Dash تفاعلية داخل واتساب.',
    usage: '',
    permission: 'public',
    cooldown: 3,

    async execute(sock, message) {
        const chat = message.chat;
        if (!chat) {
            return message.reply('تعذر تحديد المحادثة التي ستُرسل إليها اللعبة.');
        }

        if (typeof sock.relayMessage !== 'function') {
            return message.reply('مكتبة الاتصال الحالية لا تدعم relayMessage المطلوب لهذه اللعبة.');
        }

        const messageId = typeof sock.generateMessageIDV2 === 'function'
            ? sock.generateMessageIDV2(chat)
            : randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase();

        try {
            await sock.relayMessage(chat, createSonicMessage(sock), { messageId });
        } catch (error) {
            const reason = String(error?.message || error || 'Unknown error').slice(0, 180);
            await message.reply(`تعذر إرسال لعبة Sonic Dash.\nالسبب: ${reason}`).catch(() => {});
            throw error;
        }
    }
};
