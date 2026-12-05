import config from '../../config/config.js';
import { chat, isAiEnabled } from '../../systems/ai/aiClient.js';
import { sendButtons } from '../../systems/menus/interactiveMenu.js';
import { personKey, senderOf } from '../../utils/targets.js';
import { UsageError, UserError } from '../../utils/errors.js';

const MAX_INPUT = 1800;
const MAX_OUTPUT = 3800;
const pending = new Set();

const SYSTEM_PROMPT = `You are an expert image-generation prompt writer for tools such as Midjourney, DALL·E, and Stable Diffusion.
Understand the user's idea in whatever language they use, then produce exactly one polished image-generation prompt in English. Keep proper names and character names unchanged.
Include the main subject, scene and background, distinctive visual details, clothing and expression when relevant, lighting, art style or medium, camera/composition, color palette, mood, and rendering quality. Make the details coherent rather than stacking contradictory styles or empty quality buzzwords.
Return only the finished prompt as plain text: no explanation, no heading, no bullet list, and no Markdown fences. The bot will format it for copying.`;

const stripCodeFence = (value) => String(value || '')
    .trim()
    .replace(/^```(?:[\w-]+)?\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/```/g, 'ˋˋˋ')
    .trim()
    .slice(0, MAX_OUTPUT);

export default {
    name: 'prompt',
    aliases: ['aiprompt', 'promptai'],
    category: 'ai',
    description: 'Turn an idea into a detailed English prompt for an AI image generator.',
    usage: '<image idea> (or reply to an idea)',
    examples: ['samurai cyberpunk in the rain', 'astronaut cat on the moon'],
    permission: 'public',
    cooldown: 10,
    async execute(sock, message, _args, ctx) {
        const person = `${message.chat}|${personKey(senderOf(message))}`;
        if (pending.has(person)) throw new UserError('Please wait for your current AI request before starting another.');

        const directInput = [ctx.argsText, ctx.body].filter(Boolean).join('\n').trim();
        const idea = (directInput || message.quoted?.text || '').trim().slice(0, MAX_INPUT);
        if (!idea) throw new UsageError();
        if (!isAiEnabled()) throw new UserError('AI is not configured. The owner must set GROQ_API_KEY or AI_API_KEY on the server.');

        pending.add(person);
        try {
            await sock.sendPresenceUpdate?.('composing', message.chat)?.catch(() => {});
            const result = await chat([{ role: 'user', content: idea }], { systemPrompt: SYSTEM_PROMPT });
            const imagePrompt = stripCodeFence(result);
            if (!imagePrompt) throw new UserError('The AI returned an empty prompt. Try a different idea.');

            const body =
                `🎨 *مولّد وصف الصور بالذكاء الاصطناعي*\n\n` +
                `💡 *فكرتك:* ${idea}\n\n` +
                `✨ *Prompt جاهز للنسخ:*\n\`\`\`\n${imagePrompt}\n\`\`\`\n\n` +
                `_استخدمه في Midjourney أو DALL·E أو Stable Diffusion · ${config.bot.name}_`;
            return sendButtons(sock, message.chat, {
                title: 'AI IMAGE PROMPT',
                body,
                footer: config.bot.footer,
                buttons: [{ type: 'copy', text: '📋 نسخ الـPrompt', code: imagePrompt }]
            }, { quoted: message.raw, fallbackText: body });
        } finally {
            pending.delete(person);
        }
    }
};
