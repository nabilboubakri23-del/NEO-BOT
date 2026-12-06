// commands/ai/protocol.js
// Professional protocol command:
//  - exact payload → relayMessage code
//  - AIRich watch (list / get / on / off)
//  - optional AI explanation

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
import {
    isAirichWatchEnabled,
    setAirichWatchEnabled,
    listAirich,
    getAirichById,
    getAirichByIndex,
    storeAirichMessage
} from '../../systems/protocol/airichWatch.js';
import { startProtocolSystem } from '../../systems/protocol/index.js';
import { UsageError, UserError } from '../../utils/errors.js';
import { box } from '../../utils/formatter.js';

// Ensure watch is registered when the command module loads
startProtocolSystem();

const MAX_JSON_CHARS = 12000;

async function sendCode(sock, chat, code, quoted) {
    try {
        await new AIRich(sock).addCode(code, 'javascript').send(chat);
    } catch {
        await sock.sendMessage(chat, { text: '```javascript\n' + code + '\n```' }, { quoted });
    }
}

async function reconstructFromStored(sock, message, entry, { live = false } = {}) {
    const payload = extractPayload(entry.message);
    if (!payload) throw new UserError('تعذر استخراج البنية من الرسالة المخزّنة.');

    const code = buildRelayCode(payload);
    await sendCode(sock, message.chat, code, message.raw || message);

    const unwrapped = deepUnwrap(entry.message);
    const summary = buildSummary(unwrapped);
    const visibleText = extractVisibleText(entry.message);
    const isConfirmation = looksLikeConfirmation(visibleText);

    const lines = [
        `النوع: *${summary.detectedType}*`,
        summary.isRich ? 'AIRich / richResponse' : null,
        `من: ${entry.pushName || entry.sender || '—'}`,
        entry.preview ? `معاينة: ${entry.preview}` : null,
        isConfirmation ? '⚠️ تبدو كرسالة تأكيد' : null
    ].filter(Boolean);

    if (lines.length) {
        await sock.sendMessage(message.chat, { text: lines.join('\n') });
    }

    if (live) {
        try {
            const patched = patchPayloadForLive(payload, message);
            await sock.relayMessage(message.chat, patched, {
                messageId:
                    typeof sock.generateMessageIDV2 === 'function'
                        ? sock.generateMessageIDV2(message.chat)
                        : undefined
            });
        } catch (err) {
            await sock.sendMessage(message.chat, {
                text: box('PROTOCOL LIVE', [`فشل: ${err?.message || err}`])
            });
        }
    }
}

const command = {
    name: 'protocol',
    aliases: ['بروتوكول', 'proto', 'استخرج', 'protocolo'],
    category: 'ai',
    description:
        'استخراج بروتوكول رسالة (رد أو من قائمة AIRich). يدعم airich on/off والقائمة والزر التلقائي.',
    usage: '[live] | airich [on|off|list|<n>|<id>]',
    examples: [
        '.protocol',
        '.protocol live',
        '.protocol airich',
        '.protocol airich on',
        '.protocol airich 3',
        '.protocol airich <id>'
    ],
    permission: 'public',
    enabled: true,
    cooldown: 8,

    // Button / selection: protocol:airich:<id>
    async onSelect(sock, message, parts) {
        const [action, id] = parts;
        if (action === 'airich' && id) {
            const entry = getAirichById(id);
            if (!entry) throw new UserError('انتهت صلاحية هذه الرسالة من الذاكرة (آخر 50 فقط).');
            await reconstructFromStored(sock, message, entry);
            return;
        }
        throw new UsageError('اختيار غير معروف.');
    },

    async execute(sock, message, args, ctx) {
        const rawArgs = args.map(String);
        const sub = (rawArgs[0] || '').toLowerCase();

        // ── Subcommand: airich ─────────────────────────────────────────────
        if (sub === 'airich' || sub === 'rich' || sub === 'اريش') {
            const action = (rawArgs[1] || 'list').toLowerCase();

            if (action === 'on' || action === 'off') {
                const next = action === 'on';
                await setAirichWatchEnabled(next);
                return message.reply(
                    box('AIRICH WATCH', [
                        next ? '✅ مفعّل' : '⏹ متوقف',
                        next
                            ? 'عند وصول رسالة AIRich من بوت آخر سيصلك تنبيه مع زر استخراج البروتوكول.'
                            : 'لن يتم إرسال تنبيهات تلقائية.',
                        '',
                        'القائمة: .protocol airich'
                    ])
                );
            }\n
            if (action === 'status' || action === 'stat') {
                const on = await isAirichWatchEnabled();
                const count = listAirich(50).length;
                return message.reply(
                    box('AIRICH WATCH', [
                        `الحالة: ${on ? 'مفعّل ✅' : 'متوقف ⏹'}`,
                        `رسائل مخزّنة: ${count}/50`
                    ])
                );
            }

            // .protocol airich <n> or <id>
            if (action !== 'list' && action !== 'ls') {
                let entry = getAirichById(action);
                if (!entry && /^\d+$/.test(action)) entry = getAirichByIndex(action);
                if (!entry) throw new UserError('لم يُعثر على هذه الرسالة. استخدم .protocol airich لعرض القائمة.');
                const live = rawArgs.includes('live');
                await reconstructFromStored(sock, message, entry, { live });
                return;
            }

            // List
            const list = listAirich(20);
            if (!list.length) {
                return message.reply(
                    box('AIRICH', [
                        'لا توجد رسائل AIRich مخزّنة بعد.',
                        '',
                        'فعّل المراقبة: .protocol airich on',
                        'ثم انتظر رسالة AIRich من بوت آخر.'
                    ])
                );
            }

            const on = await isAirichWatchEnabled();
            const lines = list.map((e, i) => {
                const when = e.ts ? new Date(e.ts * 1000).toLocaleString('ar') : '';
                const who = e.pushName || e.sender?.split('@')[0] || '?';
                return `${i + 1}. ${who} — ${e.preview || 'AIRich'}${when ? `\n   ${when}` : ''}`;
            });

            return message.reply(
                box('AIRICH LOG', [
                    `المراقبة: ${on ? 'مفعّلة ✅' : 'متوقفة ⏹'}`,
                    '',
                    ...lines,
                    '',
                    'جلب: .protocol airich <رقم>',
                    'أو اضغط زر التنبيه إن وُجد'
                ])
            );
        }

        // ── Normal path: reply to a message ────────────────────────────────
        const quote = findQuoted(message);
        if (!quote?.message) {
            throw new UsageError(
                'رد على رسالة ثم .protocol\nأو استخدم .protocol airich لرسائل AIRich التي لا يمكن الرد عليها'
            );
        }

        // Also store if it happens to be AIRich (user replied somehow)
        try {
            storeAirichMessage({
                ...message,
                fromMe: false,
                raw: { message: quote.message, key: message.quoted?.key || {} },
                chat: message.chat,
                sender: quote.sender,
                pushName: '',
                timestamp: Math.floor(Date.now() / 1000)
            });
        } catch {}

        const instruction = String(ctx?.argsText || args.join(' ') || '').trim();
        const wantLive = /\blive\b/i.test(instruction);

        const payload = extractPayload(quote.message);
        if (!payload) throw new UsageError('تعذر استخراج بنية البروتوكول من الرسالة المقتبسة.');

        const unwrapped = deepUnwrap(quote.message);
        const visibleText =
            (quote.text && String(quote.text).trim()) || extractVisibleText(quote.message);
        const isConfirmation = looksLikeConfirmation(visibleText);
        const summary = buildSummary(unwrapped);

        const exactCode = buildRelayCode(payload);

        if (wantLive) {
            try {
                const patched = patchPayloadForLive(payload, message);
                await sock.relayMessage(message.chat, patched, {
                    messageId:
                        typeof sock.generateMessageIDV2 === 'function'
                            ? sock.generateMessageIDV2(message.chat)
                            : undefined
                });
                await sock
                    .sendMessage(message.chat, {
                        react: { text: '✨', key: message.key || message.raw?.key }
                    })
                    .catch(() => {});
            } catch (err) {
                await sock.sendMessage(message.chat, {
                    text: box('PROTOCOL LIVE', [`فشل: ${err?.message || err}`])
                });
            }
        }

        await sendCode(sock, message.chat, exactCode, message.raw || message);

        const statusLines = [
            `النوع: *${summary.detectedType}*`,
            summary.isRich ? 'AIRich / richResponse' : null,
            summary.isInteractive ? 'Interactive / Native Flow' : null,
            isConfirmation ? '⚠️ تبدو كرسالة تأكيد (العملية السابقة غير مرئية)' : null
        ].filter(Boolean);

        if (statusLines.length) {
            await sock.sendMessage(message.chat, { text: statusLines.join('\n') });
        }

        // Optional AI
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
                if (protocolJson.length > MAX_JSON_CHARS) protocolJson = protocolJson.slice(0, MAX_JSON_CHARS);

                let authorInfo = '';
                if (quote.sender || quote.participantAlt) {
                    try {
                        const author = await resolveIdentity(sock, {
                            jid: quote.sender,
                            participantAlt: quote.participantAlt
                        });
                        if (author?.isResolved) {
                            authorInfo = author.number ? 'مؤلف: رقم معروف' : 'مؤلف: LID';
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
                        await sock.sendMessage(message.chat, { text: enhanced.explanation }, {
                            quoted: message.raw || message
                        });
                    }
                    if (enhanced.notes?.length) {
                        await sock.sendMessage(message.chat, {
                            text: enhanced.notes.map((n) => `• ${n}`).join('\n')
                        });
                    }
                }
            } catch (err) {
                console.error('[protocol] AI explanation failed', err?.message);
            }
        } else if (isConfirmation) {
            await sock.sendMessage(message.chat, {
                text: '• هذه الرسالة تبدو مجرد تأكيد بعد عملية. البروتوكول يرى الرسالة النهائية فقط.'
            });
        }
    },

    async run(sock, message, args, ctx) {
        return this.execute(sock, message, args, ctx);
    }
};

export default command;
