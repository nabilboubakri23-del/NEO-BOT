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
            await message.reply('تعذر إرسال Sonic Dash: لم يتمكن البوت من تحديد المحادثة.');
            return;
        }

        if (typeof sock.relayMessage !== 'function') {
            await message.reply('تعذر إرسال Sonic Dash: الاتصال الحالي لا يحتوي على relayMessage.');
            return;
        }

        let gameMessage;
        try {
            // Decode and validate the rich-response before attempting network delivery.
            gameMessage = createSonicMessage(sock);
            if (!gameMessage?.richResponseMessage?.unifiedResponse?.data) {
                throw new Error('Invalid rich-response payload: unifiedResponse.data is missing.');
            }
        } catch (error) {
            const reason = String(error?.stack || error?.message || error).slice(0, 900);
            await message.reply(`فشل تجهيز لعبة Sonic Dash.\nالسبب التقني:\n${reason}`);
            throw error;
        }

        // Always acknowledge the command first. relayMessage may resolve without
        // proving that WhatsApp actually rendered the rich-response card.
        await message.reply(
            'تم استلام أمر Sonic Dash وتجهيز بيانات اللعبة.\n' +
            'جاري محاولة إرسال البطاقة التفاعلية...'
        );

        const messageId = typeof sock.generateMessageIDV2 === 'function'
            ? sock.generateMessageIDV2(chat)
            : randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase();

        try {
            await sock.relayMessage(chat, gameMessage, { messageId });
            await message.reply(
                'انتهت محاولة الإرسال دون أن تُرجع مكتبة Baileys خطأ.\n' +
                'إذا لم تظهر اللعبة، فهذا يعني غالباً أن WhatsApp تجاهل richResponseMessage أو أن صيغة البروتوكول غير متوافقة؛ ' +
                'نجاح relayMessage وحده لا يؤكد وصول البطاقة.'
            );
        } catch (error) {
            const reason = String(error?.stack || error?.message || error).slice(0, 900);
            await message.reply(`فشل إرسال بطاقة Sonic Dash.\nالسبب التقني:\n${reason}`);
            throw error;
        }
    }
};
