// src/commands/tools/device.js
// الأمر: .device [@mention | number | lid | (reply)]
// كشف نوع الجهاز + نوع الرسالة التي فُحص منها

import { getDevice } from 'baileys';
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('device');
const P = config.bot.prefix;
const CMD = `${P}device`;
const panel = (title, lines) => box(title, lines);

// ============================================================
// تحميل نظام الهوية بأمان (نفس النمط المجرّب)
// ============================================================
let identityModule = null;

async function loadIdentityModule() {
    if (identityModule !== null) return identityModule;

    const paths = [
        '../../../systems/identity/identityResolver.js',
        '../../systems/identity/identityResolver.js',
        '../../utils/identity.js',
        '../../../utils/identity.js',
    ];
    for (const p of paths) {
        try {
            const mod = await import(p);
            const resolveIdentity =
                typeof mod?.resolveIdentity === 'function'
                    ? mod.resolveIdentity
                    : typeof mod?.default === 'function'
                      ? mod.default
                      : null;
            const resolveMessageTarget =
                typeof mod?.resolveMessageTarget === 'function'
                    ? mod.resolveMessageTarget
                    : null;
            if (resolveIdentity || resolveMessageTarget) {
                log.info({ path: p }, 'identity module loaded');
                identityModule = { resolveIdentity, resolveMessageTarget };
                return identityModule;
            }
        } catch { /* next */ }
    }
    log.warn('identity module not found — using internal fallback');
    identityModule = { resolveIdentity: null, resolveMessageTarget: null };
    return identityModule;
}

// ============================================================
// أدوات استخراج
// ============================================================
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

function getQuotedStanzaId(message) {
    if (message?.quoted?.key?.id) return message.quoted.key.id;
    if (message?.quoted?.id) return message.quoted.id;
    const ctx = getContextInfo(message);
    return ctx?.stanzaId || null;
}

// ============================================================
// نوع الرسالة (يُستخرج من الرسالة المقتبسة أو من آخر رسالة للهدف)
// ============================================================
const MESSAGE_TYPE_LABELS = {
    conversation: 'نص 📝',
    extendedTextMessage: 'نص 📝',
    imageMessage: 'صورة 🖼️',
    videoMessage: 'فيديو 🎥',
    audioMessage: 'صوت/فويس 🎙️',
    stickerMessage: 'ملصق 🎨',
    documentMessage: 'مستند 📄',
    contactMessage: 'جهة اتصال 👤',
    contactsArrayMessage: 'جهات اتصال 👥',
    locationMessage: 'موقع 📍',
    liveLocationMessage: 'موقع مباشر 🛰️',
    pollCreationMessage: 'استطلاع 📊',
    pollCreationMessageV2: 'استطلاع 📊',
    pollCreationMessageV3: 'استطلاع 📊',
    reactionMessage: 'تفاعل 😀',
    protocolMessage: 'نظام ⚙️',
    viewOnceMessage: 'عرض مرة واحدة 👁️',
    viewOnceMessageV2: 'عرض مرة واحدة 👁️',
    ephemeralMessage: 'مؤقت ⏳',
    buttonsMessage: 'أزرار 🔘',
    templateMessage: 'قالب 📋',
    listMessage: 'قائمة 📋',
    interactiveMessage: 'تفاعلي 💬',
};

function detectMessageType(rawMsg) {
    if (!rawMsg || typeof rawMsg !== 'object') return 'غير معروف ❓';

    // كشف الرسائل الملتفة
    const inner =
        rawMsg.viewOnceMessage?.message ||
        rawMsg.viewOnceMessageV2?.message ||
        rawMsg.ephemeralMessage?.message ||
        rawMsg.documentWithCaptionMessage?.message ||
        rawMsg;

    for (const key of Object.keys(inner)) {
        if (MESSAGE_TYPE_LABELS[key]) return MESSAGE_TYPE_LABELS[key];
    }

    // لو فيه رد داخل الرسالة
    if (inner.extendedTextMessage?.contextInfo?.quotedMessage) {
        return 'رد على رسالة ↩️ (نص)';
    }

    return 'غير معروف ❓';
}

// ============================================================
// البحث عن آخر رسالة للهدف + استخراج stanzaId ونوعها
// ============================================================
function findLatestMessageForTarget(sock, chatJid, targetIdentity, fallbackJid) {
    const store = sock?.store || sock?.authState?.store;
    const chatMessages = store?.messages?.[chatJid];
    if (!chatMessages) return null;

    const list = Array.isArray(chatMessages)
        ? chatMessages
        : chatMessages instanceof Map
          ? [...chatMessages.values()]
          : typeof chatMessages === 'object'
            ? Object.values(chatMessages)
            : [];

    const allowedJids = new Set(
        [
            fallbackJid,
            targetIdentity?.jid,
            targetIdentity?.pnJid,
            targetIdentity?.lidJid,
        ].filter(Boolean).map(String)
    );

    const allowedUsers = new Set(
        [
            targetIdentity?.number,
            targetIdentity?.lid,
            ...[...allowedJids].map((j) => j.split('@')[0].split(':')[0]),
        ].filter(Boolean).map(String)
    );

    const matchesSender = (item) => {
        const key = item?.key || {};
        const sender = key.participant || item?.participant || item?.sender || '';
        const senderUser = String(sender).split('@')[0].split(':')[0];
        if (!sender && !key.fromMe) return false;
        if (allowedJids.has(sender)) return true;
        if (senderUser && allowedUsers.has(senderUser)) return true;
        return false;
    };

    for (let i = list.length - 1; i >= 0; i--) {
        const item = list[i];
        const id = item?.key?.id || item?.id;
        if (!id || !matchesSender(item)) continue;
        return { id, item };
    }

    return null;
}

// ============================================================
// تنسيق اسم الجهاز
// ============================================================
function formatDeviceLabel(rawDevice) {
    const d = String(rawDevice || 'unknown').toLowerCase();
    switch (d) {
        case 'android': return '📱 Android (أندرويد)';
        case 'ios':     return '🍎 iPhone / iOS (آيفون)';
        case 'web':     return '🌐 WhatsApp Web (متصفح ويب)';
        case 'desktop': return '💻 WhatsApp Desktop (كمبيوتر)';
        case 'smb':     return '🏢 SMB (تطبيق أعمال)';
        default:        return `❓ Unknown / غير محدد (${rawDevice || 'unknown'})`;
    }
}

async function safeReply(sock, message, chatJid, text) {
    try {
        if (typeof message?.reply === 'function') return await message.reply(text);
        if (chatJid) return await sock.sendMessage(chatJid, { text }, { quoted: message });
    } catch (err) {
        log.error({ err: err.message }, 'safeReply failed');
    }
}

// ============================================================
// الأمر
// ============================================================
export default {
    name: 'device',
    aliases: ['dvc', 'os', 'platform', 'devicetype'],
    category: 'tools',
    description: 'كشف نوع جهاز الطرف الآخر + نوع رسالته.',
    usage: '[@mention | number | lid | (reply)]',
    permission: 'owner',

    async execute(sock, message, args) {
        const chatJid = getChatJid(message);
        if (!chatJid) return;

        if (!args.length || args[0] === 'help' || args[0] === '-h') {
            return safeReply(sock, message, chatJid, panel('DEVICE HELP', [
                `${CMD}            (بالرد على رسالة)`,
                `${CMD} @user      (بالمنشن)`,
                `${CMD} 2126xxxxxx (بالرقم)`,
                `${CMD} 123456...  (بـ LID)`,
            ]));
        }

        const { resolveIdentity, resolveMessageTarget } = await loadIdentityModule();
        const contextInfo = getContextInfo(message);
        const mentionedJid = contextInfo.mentionedJid?.[0] || message?.mentions?.[0] || null;
        const firstArg = (args[0] || '').trim();

        let targetIdentity = null;
        let targetJid = null;
        let stanzaId = null;
        let sourceMode = 'reply';
        let quotedRawMessage = null;  // ← الرسالة نفسها (لفحص النوع)

        // ===== 1) تحديد الهدف من منشن/رقم/LID =====
        if (mentionedJid || firstArg) {
            sourceMode = mentionedJid ? 'mention' : 'arg';

            if (typeof resolveMessageTarget === 'function') {
                try {
                    targetIdentity = await resolveMessageTarget(sock, message, firstArg || mentionedJid);
                } catch (err) {
                    log.debug({ err: err.message }, 'resolveMessageTarget failed');
                }
            }

            if (!targetIdentity && mentionedJid) {
                targetIdentity = typeof resolveIdentity === 'function'
                    ? await resolveIdentity(sock, mentionedJid)
                    : { jid: mentionedJid, number: mentionedJid.split('@')[0], isResolved: true };
            }

            if (!targetIdentity && firstArg) {
                const clean = firstArg.replace(/^@/, '');
                const digits = clean.replace(/\D/g, '');
                if (digits.length >= 6) {
                    const guessedJid = clean.endsWith('@lid') || digits.length >= 16
                        ? `${digits}@lid`
                        : `${digits}@s.whatsapp.net`;
                    targetIdentity = typeof resolveIdentity === 'function'
                        ? await resolveIdentity(sock, guessedJid)
                        : { jid: guessedJid, number: digits, isResolved: true };
                }
            }

            targetJid = targetIdentity?.pnJid || targetIdentity?.jid || mentionedJid || null;

            // البحث في المخزن عن رسالة أخيرة للهدف
            const found = findLatestMessageForTarget(sock, chatJid, targetIdentity, targetJid);
            if (found) {
                stanzaId = found.id;
                quotedRawMessage = found.item?.message || null;
            }
        }

        // ===== 2) الاعتماد على الرد =====
        if (!stanzaId) {
            const quotedId = getQuotedStanzaId(message);
            if (quotedId) {
                stanzaId = quotedId;
                sourceMode = 'reply';

                // نجلب محتوى الرسالة المقتبسة لفحص نوعها
                quotedRawMessage =
                    contextInfo?.quotedMessage ||
                    message?.quoted?.message ||
                    null;

                const quotedSender =
                    message?.quoted?.sender ||
                    contextInfo?.participant ||
                    null;

                if (quotedSender && !targetIdentity) {
                    targetIdentity = typeof resolveIdentity === 'function'
                        ? await resolveIdentity(sock, quotedSender, {
                            senderNumber: message?.quoted?.senderNumber,
                            senderLid: message?.quoted?.senderLid,
                            participantAlt: message?.quoted?.participantAlt,
                        })
                        : { jid: quotedSender, isResolved: true };
                    targetJid = targetIdentity?.pnJid || targetIdentity?.jid || quotedSender;
                }
            }
        }

        if (!stanzaId) {
            return safeReply(sock, message, chatJid, panel('DEVICE DETECTOR', [
                'لم يتم العثور على رسالة لفحص معرفها (stanzaId).',
                '',
                'الحل:',
                '• ردّ مباشرة على رسالة الشخص، أو',
                '• استخدم منشن/رقم شخص أرسل رسالة حديثاً.',
            ]));
        }

        // ===== 3) استخراج نوع الجهاز =====
        let rawDevice = 'unknown';
        try {
            rawDevice = getDevice(stanzaId) || 'unknown';
        } catch (err) {
            log.warn({ err: err.message, stanzaId }, 'getDevice failed');
        }

        // ===== 4) استخراج نوع الرسالة =====
        const messageType = detectMessageType(quotedRawMessage);

        // ===== 5) بناء الرد =====
        const displayTarget =
            targetIdentity?.number ||
            targetIdentity?.lid ||
            (targetJid ? targetJid.split('@')[0] : 'غير معروف');

        const lines = [
            `Mode: ${sourceMode}`,
            `Target: ${displayTarget}`,
            ...(targetIdentity?.username ? [`Username: @${targetIdentity.username}`] : []),
            '',
            `Device: ${formatDeviceLabel(rawDevice)}`,
            `Message Type: ${messageType}`,
            `Message ID: ${stanzaId}`,
        ];

        log.info(
            { targetJid, rawDevice, messageType, stanzaId, sourceMode },
            'Device detected'
        );

        return safeReply(sock, message, chatJid, panel('DEVICE DETECTOR', lines));
    },
};