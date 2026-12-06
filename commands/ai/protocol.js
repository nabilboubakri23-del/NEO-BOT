// commands/ai/protocol.js
// Professional protocol command – exact payload reconstruction + optional AI explanation.
// Combines Nour-style relayMessage generation with NEO's AIRich / analysis system.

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
    extractPayload,
    buildRelayCode,
    patchPayloadForLive
} from '../../systems/protocol/payload.js';
import {
    buildPrompt,
    reconstructWithAI,
    enhanceForConfirmation
} from '../../systems/protocol/reconstruct.js';
import { UsageError, UserError } from '../../utils/errors.js';
import { box } from '../../utils/formatter.js';

const MAX_JSON_CHARS = 12000;

const command = {
    name: 'protocol',
    aliases: ['بروتوكول', 'proto', 'استخرج', 'protocolo'],
    category: 'ai',
    description:
        'استخراج بروتوكول أي رسالة مقتبسة وإعادة بناء كود relayMessage جاهز للتشغيل + شرح ذكي (يدعم AIRich و Interactive و كل الأنواع).',
    usage: 'Reply to a message → .protocol [تعليمات] | .protocol live',
    examples: [
        '.protocol',
        '.protocol live',
        '.protocol استخدم AIRich',
        '.بروتوكول'
    ],
    permission: 'public',
    enabled: true,
    cooldown: 12,

    async execute(sock, message, args, ctx) {
        const quote = findQuoted(message);
        if (!quote?.message) {
            throw new UsageError('يجب الرد مباشرة على الرسالة المستهدفة ثم كتابة .protocol');
        }

        const instruction = String(ctx?.argsText || args.join(' ') || '').trim();
        const wantLive = /\blive\b/i.test(instruction) || args.map(String).some((a) => a.toLowerCase() === 'live');

        // ── 1. Exact payload reconstruction (primary path) ─────────────────
        const payload = extractPayload(quote.message);
        if (!payload) {
            throw new UsageError('تعذر استخراج بنية البروتوكول من الرسالة المقتبسة.');
        }

        const unwrapped = deepUnwrap(quote.message);
        const visibleText =
            (quote.text && String(quote.text).trim()) || extractVisibleText(quote.message);
        const isConfirmation = looksLikeConfirmation(visibleText);
        const summary = buildSummary(unwrapped);

        // Generate exact runnable code
        let exactCode = buildRelayCode(payload);

        // Optional live replay
        if (wantLive) {
            try {
                const patched = patchPayloadForLive(payload, message);
                await sock.relayMessage(message.chat, patched, {
                    messageId:
                        typeof sock.generateMessageIDV2 === 'function'
                            ? sock.generateMessageIDV2(message.chat)
                            : undefined
                });
                await sock.sendMessage(message.chat, {
                    react: { text: '✨', key: message.key || message.raw?.key }
                }).catch(() => {});
            } catch (err) {
                await sock.sendMessage(
                    message.chat,
                    { text: box('PROTOCOL LIVE', [`فشل إعادة الإرسال: ${err?.message || err}`]) },
                    { quoted: message.raw || message }
                );
            }
        }

        // Send the exact code first (most valuable output)
        try {
            await new AIRich(sock).addCode(exactCode, 'javascript').send(message.chat);
        } catch {
            await sock.sendMessage(
                message.chat,
                { text: '```javascript\n' + exactCode + '\n```' },
                { quoted: message.raw || message }
            );
        }

        // Short status line
        const statusLines = [
            `النوع: *${summary.detectedType}*`,
            summary.isRich ? 'AIRich / richResponse' : null,
            summary.isInteractive ? 'Interactive / Native Flow' : null,
            isConfirmation ? '⚠️ تبدو كرسالة تأكيد (العملية السابقة غير مرئية في البروتوكول)' : null,
            wantLive ? 'تم طلب إعادة إرسال حية' : null
        ].filter(Boolean);

        if (statusLines.length) {
            await sock.sendMessage(message.chat, {
                text: statusLines.join('\n')
            });
        }

        // ── 2. Optional AI explanation (only if AI is enabled and user asked or complex) ──
        const wantAI =
            isAiEnabled() &&
            (instruction.replace(/\blive\b/gi, '').trim().length > 0 ||
                summary.isRich ||
                summary.isInteractive ||
                /شرح|explain|ai|فسر/i.test(instruction));

        if (wantAI) {
            try {
                await sock.sendPresenceUpdate?.('composing', message.chat)?.catch(() => {});

                let protocolJson = JSON.stringify(sanitizeForAI(quote.message), null, 0);
                if (protocolJson.length > MAX_JSON_CHARS) {
                    protocolJson = protocolJson.slice(0, MAX_JSON_CHARS);
                }

                let authorInfo = '';
                if (quote.sender || quote.participantAlt) {
                    try {
                        const author = await resolveIdentity(sock, {
                            jid: quote.sender,
                            participantAlt: quote.participantAlt
                        });
                        if (author?.isResolved) {
                            authorInfo = author.number
                                ? 'مؤلف الرسالة: رقم معروف (لا تُظهره)'
                                : 'مؤلف الرسالة: LID فقط';
                        }
                    } catch {}
                }

                const prompt = buildPrompt({
                    instruction: instruction.replace(/\blive\b/gi, '').trim(),
                    summary,
                    visibleText,
                    protocolJson,
                    authorInfo
                });

                const { parsed } = await reconstructWithAI(prompt, { maxTokens: 2800 });
                if (parsed) {
                    const enhanced = enhanceForConfirmation(parsed, isConfirmation);
                    if (enhanced.explanation) {
                        await sock.sendMessage(
                            message.chat,
                            { text: enhanced.explanation },
                            { quoted: message.raw || message }
                        );
                    }
                    if (enhanced.notes?.length) {
                        await sock.sendMessage(message.chat, {
                            text: enhanced.notes.map((n) => `• ${n}`).join('\n')
                        });
                    }
                }
            } catch (err) {
                // AI is optional – never fail the whole command because of it
                console.error('[protocol] AI explanation failed', err?.message);
            }
        } else if (isConfirmation) {
            await sock.sendMessage(message.chat, {
                text: '• هذه الرسالة تبدو مجرد تأكيد بعد عملية. البروتوكول يرى الرسالة النهائية فقط ولا يستطيع استخراج استدعاءات الـ API التي سبقتها.'
            });
        }
    },

    async run(sock, message, args, ctx) {
        return this.execute(sock, message, args, ctx);
    }
};

export default command;
