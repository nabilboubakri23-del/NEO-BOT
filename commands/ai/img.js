// commands/ai/img.js
// Command: .img
// Permission: everyone
// AI image generation through Pollinations (free, no API key).

import { box } from '../../utils/formatter.js';
import { UsageError, UserError } from '../../utils/errors.js';
import { personKey, senderOf } from '../../utils/targets.js';

const MAX_PROMPT = 500;
const TIMEOUT_MS = 60_000;
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 8_000;
const MAX_BYTES = 10 * 1024 * 1024;
const pending = new Set();

export const imageUrl = (prompt, seed = Math.floor(Math.random() * 1e9)) =>
    `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&seed=${seed}`;

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Download the generated image. Retries busy/timeout answers, returns a Buffer or throws UserError. */
export const generateImage = async (prompt, { fetchImpl = fetch, sleep = sleepMs, attempts = ATTEMPTS } = {}) => {
    const url = imageUrl(prompt);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
            const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
            const type = String(res.headers?.get?.('content-type') || '');
            if (res.ok && type.startsWith('image/')) {
                const buffer = Buffer.from(await res.arrayBuffer());
                if (buffer.length && buffer.length <= MAX_BYTES) return buffer;
                throw new UserError('الصورة خرجات خاوية ولا كبيرة بزاف، عاود جرب.');
            }
            if (res.status === 400 || res.status === 422) throw new UserError('هاد الوصف ما قدرتش نصاوب منو صورة، بدلو وعاود.');
        } catch (error) {
            if (error?.expose) throw error;
        }
        if (attempt < attempts) await sleep(RETRY_DELAY_MS);
    }
    throw new UserError('خدمة الصور مشغولة ولا بطيئة دابا. عاود جرب من بعد شوية.');
};

export default {
    name: 'img',
    aliases: ['aiimg', 'صورة'],
    category: 'ai',
    description: 'Generate an AI image from a text prompt (free, via Pollinations).',
    usage: '<prompt>',
    examples: ['قطة لابسة معطف المطر', 'a cat wearing a raincoat'],
    permission: 'public',
    enabled: true,
    cooldown: 15,

    async execute(sock, message, args, ctx) {
        const prompt = [ctx.argsText, ctx.body].filter(Boolean).join('\n').trim() || (message.quoted?.text || '').trim();
        if (!prompt) throw new UsageError();
        if (prompt.length > MAX_PROMPT) throw new UserError(`الوصف طويل بزاف (الحد ${MAX_PROMPT} حرف).`);
        const person = `${message.chat}|${personKey(senderOf(message))}`;
        if (pending.has(person)) throw new UserError('تسنى الصورة الحالية تكمل قبل ما تطلب وحدة أخرى.');
        pending.add(person);
        try {
            await message.reply(box('AI IMAGE', ['🎨 كنصاوب الصورة... تسنى شوية.']));
            const image = await generateImage(prompt);
            await sock.sendMessage(message.chat, { image, caption: `🎨 *AI Image*\n\n📝 ${prompt}` }, { quoted: message.raw });
        } finally {
            pending.delete(person);
        }
    },

    async run(sock, message, args, ctx) {
        return this.execute(sock, message, args, ctx);
    }
};
