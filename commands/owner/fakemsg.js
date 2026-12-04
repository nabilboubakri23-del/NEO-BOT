// commands/owner/fakemsg.js
// الأمر: .fakemsg <النص الجديد> [--quote]
// الصلاحية: owner فما فوق
// محاولة تعديل رسالة مقتبسة عبر protocolMessage (type 14) أو إرسال اقتباس بديل

import { delay } from 'baileys';
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('fakemsg');
const P = config.bot.prefix;
const CMD = `${P}fakemsg`;
const panel = (title, lines) => box(title, lines);

function getChatJid(message) {
    return (
        message?.key?.remoteJid ||
        message?.chat ||
        message?.from ||
        message?.jid ||
        message?.msg?.key?.remoteJid ||
        null
    );
}

function getContextInfo(message) {
    const msg = message?.message || message?.msg?.message || {};
    return (
        msg.extendedTextMessage?.contextInfo ||
        msg.imageMessage?.contextInfo ||
        msg.videoMessage?.contextInfo ||
        msg.audioMessage?.contextInfo ||
        msg.documentMessage?.contextInfo ||
        msg.contextInfo ||
        {}
    );
}

function extractMessageId(relayResult) {
    if (!relayResult) return null;
    if (typeof relayResult === 'string') return relayResult;
    if (typeof relayResult === 'object') {
        return relayResult?.key?.id || relayResult?.id || relayResult?.message?.key?.id || null;
    }
    return null;
}

function getQuotedTarget(message) {
    const ctx = getContextInfo(message);
    const stanzaId =
        message?.quoted?.key?.id ||
        message?.quoted?.id ||
        ctx?.stanzaId ||
        null;

    const participant =
        message?.quoted?.sender ||
        message?.quoted?.key?.participant ||
        ctx?.participant ||
        null;

    return { stanzaId, participant };
}

function parseArgsAndFlags(args) {
    let useQuoteFallback = false;
    const filtered = [];

    for (const part of args) {
        if (/^--(quote|mode=quote)$/i.test(part)) {
            useQuoteFallback = true;
        } else if (/^--mode=edit$/i.test(part)) {
            useQuoteFallback = false;
        } else {
            filtered.push(part);
        }
    }

    return {
        text: filtered.join(' ').trim(),
        useQuoteFallback,
    };
}

async function safeReply(sock, message, chatJid, text) {
    try {
        if (typeof message?.reply === 'function') return await message.reply(text);
        if (chatJid) return await sock.sendMessage(chatJid, { text }, { quoted: message });
    } catch (err) {
        log.error({ err: err.message }, 'safeReply failed');
    }
}

async function safeReact(sock, message, chatJid, emoji) {
    try {
        const key = message?.key || message?.msg?.key;
        if (!key || !chatJid) return;
        await sock.sendMessage(chatJid, {
            react: { text: emoji, key },
        });
    } catch (err) {
        log.debug({ err: err.message }, 'safeReact skipped');
    }
}

async function cleanupTempMessages(sock, chatJid, ids) {
    const validIds = ids.filter(Boolean);
    if (!validIds.length) return;

    await delay(120);
    await Promise.allSettled(
        validIds.map((id) =>
            sock.sendMessage(chatJid, {
                delete: {
                    remoteJid: chatJid,
                    id,
                    fromMe: true,
                },
            })
        )
    );
}

const fakeMsgCommand = {
    name: 'fakemsg',
    aliases: ['fmsg', 'editfake'],
    category: 'owner',
    description: 'تجربة تعديل رسالة مقتبسة عبر protocolMessage (type 14) أو اقتباس بديل.',
    usage: '(reply) <newText> [--quote]',
    permission: 'owner',
    enabled: true,
    cooldown: 0,

    async execute(sock, message, args, ctx) {
        const chatJid = getChatJid(message);
        if (!chatJid) return;

        if (ctx?.access && !ctx.access.isOwner && !ctx.access.isCreator && !ctx.access.isRoot) {
            return safeReply(sock, message, chatJid, panel('FAKEMSG', ['Access denied.', 'Owner rank required.']));
        }

        const { stanzaId, participant } = getQuotedTarget(message);
        const { text, useQuoteFallback } = parseArgsAndFlags(args);

        if (!stanzaId) {
            return safeReply(
                sock,
                message,
                chatJid,
                panel('FAKEMSG', [
                    'رد على رسالة أولاً ثم اكتب النص الجديد.',
                    `مثال: ${CMD} النص البديل هنا`,
                    `خيار بديل: ${CMD} النص البديل هنا --quote`,
                ])
            );
        }

        if (!text) {
            return safeReply(
                sock,
                message,
                chatJid,
                panel('FAKEMSG', [
                    'اكتب النص البديل بعد الأمر.',
                    `مثال: ${CMD} تم تعديل الرسالة`,
                ])
            );
        }

        // وضع الاقتباس البديل إذا طلب المستخدم --quote
        if (useQuoteFallback) {
            try {
                await sock.sendMessage(chatJid, {
                    text,
                    contextInfo: {
                        stanzaId,
                        participant: participant || chatJid,
                        remoteJid: chatJid.endsWith('@g.us') ? chatJid : undefined,
                        quotedMessage: {
                            extendedTextMessage: { text },
                        },
                    },
                });
                await safeReact(sock, message, chatJid, '✅');
                return;
            } catch (err) {
                log.error({ err: err.message }, 'Quote fallback failed');
                return safeReply(sock, message, chatJid, panel('FAKEMSG', [`❌ ${err.message}`]));
            }
        }

        // وضع التعديل البروتوكولي (protocolMessage type 14)
        let tempId1 = null;
        let tempId2 = null;

        try {
            const res1 = await sock.relayMessage(
                chatJid,
                {
                    extendedTextMessage: {
                        text: '',
                        contextInfo: { isGroupStatus: true },
                    },
                },
                {}
            );
            tempId1 = extractMessageId(res1);

            if (!tempId1) {
                throw new Error('لم يتم الحصول على معرف رسالة مؤقت صالح (tempId).');
            }

            const res2 = await sock.relayMessage(
                chatJid,
                {
                    protocolMessage: {
                        key: {
                            remoteJid: chatJid,
                            fromMe: true,
                            id: tempId1,
                        },
                        type: 14,
                        editedMessage: {
                            extendedTextMessage: {
                                text,
                                contextInfo: { isGroupStatus: false },
                            },
                        },
                    },
                },
                { messageId: stanzaId }
            );
            tempId2 = extractMessageId(res2);

            await cleanupTempMessages(sock, chatJid, [tempId1, tempId2]);
            await safeReact(sock, message, chatJid, '✅');

            log.warn({ chatJid, stanzaId, participant }, 'Attempted protocolMessage edit (type 14)');
        } catch (err) {
            await cleanupTempMessages(sock, chatJid, [tempId1, tempId2]);
            log.error({ err: err.message, stanzaId }, 'fakemsg failed');
            return safeReply(
                sock,
                message,
                chatJid,
                panel('FAKEMSG', [
                    `❌ ${err?.message || err}`,
                    'ملاحظة: التعديل البروتوكولي لرسائل الآخرين قد يُرفض أو يُتجاهل في تحديثات واتساب.',
                ])
            );
        }
    },

    async run(sock, message, args, ctx) {
        return this.execute(sock, message, args, ctx);
    },
};

export default fakeMsgCommand;
