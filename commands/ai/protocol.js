// commands/ai/protocol.js
// Professional protocol reverse-engineering command.
// Uses systems/protocol/* for deep analysis, AIRich detection, and robust reconstruction.

import { AIRich } from 'baileys';
import { isAiEnabled } from '../../systems/ai/aiClient.js';
import { resolveIdentity } from '../../systems/identity/identityResolver.js';
import {
    deepUnwrap,
    findQuoted,
    extractVisibleText,
    sanitizeForAI,
    buildSummary,
    looksLikeConfirmation
} from '../../systems/protocol/analyzer.js';
import {
    buildPrompt,
    reconstructWithAI,
    enhanceForConfirmation
} from '../../systems/protocol/reconstruct.js';
import { UsageError, UserError } from '../../utils/errors.js';
import { box } from '../../utils/formatter.js';

const MAX_JSON_CHARS = 13000;

const command = {
    name: 'protocol',
    aliases: ['بروتوكول', 'proto', 'استخرج', 'protocolo'],
    category: 'ai',
    description:
        'تحليل أي رسالة واتساب مقتبسة وإعادة بناء كود Baileys المحتمل (يدعم AIRich، Interactive، Native Flow، وكل الأنواع المغلفة).',
    usage: 'Reply to a message → .protocol [تعليمات إضافية]',
    examples: [
        '.protocol',
        '.protocol استخدم AIRich',
        '.بروتوكول أظهر فقط الجزء التفاعلي',
        '.protocol relayMessage'
    ],
    permission: 'public',
    enabled: true,
    cooldown: 16,

    async execute(sock, message, args, ctx) {
        if (!isAiEnabled()) {
            throw new UserError('الذكاء الاصطناعي غير مفعّل. اضبط GROQ_API_KEY أو AI_API_KEY على السيرفر.');
        }

        const quote = findQuoted(message);
        if (!quote?.message) {
            throw new UsageError('يجب الرد مباشرة على الرسالة المستهدفة ثم كتابة .protocol');
        }

        // ── Analysis ───────────────────────────────────────────────────────
        const unwrapped = deepUnwrap(quote.message);
        const visibleText =
            (quote.text && String(quote.text).trim()) ||
            extractVisibleText(quote.message);

        const isConfirmation = looksLikeConfirmation(visibleText);

        let protocolJson = JSON.stringify(sanitizeForAI(quote.message), null, 0);

        if (protocolJson.length > MAX_JSON_CHARS) {
            // Aggressive second pass
            const shrink = (obj, depth = 0) => {
                if (!obj || typeof obj !== 'object' || depth > 10) return obj;
                if (Array.isArray(obj)) return obj.slice(0, 12).map((x) => shrink(x, depth + 1));
                const o = {};
                for (const [k, v] of Object.entries(obj)) {
                    if (['messageContextInfo', 'deviceListMetadata', 'recipientKeyHash'].includes(k)) continue;
                    o[k] = shrink(v, depth + 1);
                }
                return o;
            };
            protocolJson = JSON.stringify(shrink(sanitizeForAI(quote.message)), null, 0).slice(
                0,
                MAX_JSON_CHARS
            );
        }

        if (!visibleText && protocolJson.length < 40) {
            throw new UsageError('الرسالة المقتبسة لا تحتوي على بيانات بروتوكول قابلة للقراءة.');
        }

        const summary = buildSummary(unwrapped);

        // Author identity (privacy-safe)
        let authorInfo = '';
        if (quote.sender || quote.participantAlt) {
            try {
                const author = await resolveIdentity(sock, {
                    jid: quote.sender,
                    participantAlt: quote.participantAlt
                });
                if (author?.isResolved) {
                    authorInfo = author.number
                        ? 'مؤلف الرسالة المقتبسة: رقم هاتف معروف (لا تُظهره في الكود)'
                        : 'مؤلف الرسالة المقتبسة: LID فقط';
                }
            } catch {
                /* ignore */
            }
        }

        const instruction = String(ctx?.argsText || args.join(' ') || '').trim();

        const prompt = buildPrompt({
            instruction,
            summary,
            visibleText,
            protocolJson,
            authorInfo
        });

        // ── AI reconstruction ──────────────────────────────────────────────
        await sock.sendPresenceUpdate?.('composing', message.chat)?.catch(() => {});

        let raw;
        let parsed;
        try {
            const result = await reconstructWithAI(prompt);
            raw = result.raw;
            parsed = result.parsed;
        } catch (err) {
            console.error('[protocol] AI failed', {
                type: summary.detectedType,
                isRich: summary.isRich,
                jsonLen: protocolJson.length,
                hasText: Boolean(visibleText)
            });
            throw err;
        }

        if (!parsed || (!parsed.explanation && !parsed.code)) {
            console.error('[protocol] parse failed', {
                type: summary.detectedType,
                isRich: summary.isRich,
                jsonLen: protocolJson.length,
                preview: String(raw || '').slice(0, 220)
            });

            // Friendlier diagnostic instead of the old generic error
            const diag = [
                `النوع المكتشف: ${summary.detectedType}`,
                summary.isRich ? 'رسالة AIRich / richResponse' : null,
                summary.isInteractive ? 'رسالة تفاعلية' : null,
                `حجم البيانات المرسلة للنموذج: ${protocolJson.length} حرف`,
                isConfirmation ? 'تبدو كرسالة تأكيد بعد عملية' : null,
                '',
                'جرّب مرة أخرى أو أضف تعليمات أوضح (مثلاً: "استخدم AIRich" أو "أظهر الأزرار فقط").'
            ].filter((l) => l !== null);

            throw new UserError(box('PROTOCOL', diag));
        }

        parsed = enhanceForConfirmation(parsed, isConfirmation);

        // ── Reply ──────────────────────────────────────────────────────────
        if (parsed.explanation) {
            await sock.sendMessage(
                message.chat,
                { text: parsed.explanation },
                { quoted: message.raw || message }
            );
        }

        if (parsed.code) {
            try {
                await new AIRich(sock).addCode(parsed.code, parsed.language || 'javascript').send(message.chat);
            } catch {
                await sock.sendMessage(
                    message.chat,
                    {
                        text: '```' + (parsed.language || 'javascript') + '\n' + parsed.code + '\n```'
                    },
                    { quoted: message.raw || message }
                );
            }
        }

        if (parsed.notes?.length) {
            await sock.sendMessage(message.chat, {
                text: parsed.notes.map((n) => `• ${n}`).join('\n')
            });
        }
    },

    async run(sock, message, args, ctx) {
        return this.execute(sock, message, args, ctx);
    }
};

export default command;
