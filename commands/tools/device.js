// src/commands/tools/device.js
// Command: .device [@mention | number | lid | (reply)]
// Detects guessed device type + message type, integrated with identity resolver.

import { getDevice } from 'baileys';
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('device');
const P = config.bot.prefix;
const CMD = `${P}device`;
const panel = (title, lines) => box(title, lines);

// ============================================================
// Safe identity module loader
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
        } catch { /* try next */ }
    }
    log.warn('identity module not found — using internal fallback');
    identityModule = { resolveIdentity: null, resolveMessageTarget: null };
    return identityModule;
}

// ============================================================
// Helpers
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
// Message type labels
// ============================================================
const MESSAGE_TYPE_LABELS = {
    conversation: 'Text 📝',
    extendedTextMessage: 'Text 📝',
    imageMessage: 'Image 🖼️',
    videoMessage: 'Video 🎥',
    audioMessage: 'Audio/Voice 🎙️',
    stickerMessage: 'Sticker 🎨',
    documentMessage: 'Document 📄',
    contactMessage: 'Contact 👤',
    contactsArrayMessage: 'Contacts 👥',
    locationMessage: 'Location 📍',
    liveLocationMessage: 'Live Location 🛰️',
    pollCreationMessage: 'Poll 📊',
    pollCreationMessageV2: 'Poll 📊',
    pollCreationMessageV3: 'Poll 📊',
    reactionMessage: 'Reaction 😀',
    protocolMessage: 'System ⚙️',
    viewOnceMessage: 'View Once 👁️',
    viewOnceMessageV2: 'View Once 👁️',
    ephemeralMessage: 'Ephemeral ⏳',
    buttonsMessage: 'Buttons 🔘',
    templateMessage: 'Template 📋',
    listMessage: 'List 📋',
    interactiveMessage: 'Interactive 💬',
};

function detectMessageType(rawMsg) {
    if (!rawMsg || typeof rawMsg !== 'object') return 'Unknown ❓';

    const inner =
        rawMsg.viewOnceMessage?.message ||
        rawMsg.viewOnceMessageV2?.message ||
        rawMsg.ephemeralMessage?.message ||
        rawMsg.documentWithCaptionMessage?.message ||
        rawMsg;

    for (const key of Object.keys(inner)) {
        if (MESSAGE_TYPE_LABELS[key]) return MESSAGE_TYPE_LABELS[key];
    }

    if (inner.extendedTextMessage?.contextInfo?.quotedMessage) {
        return 'Reply ↩️ (Text)';
    }

    return 'Unknown ❓';
}

// ============================================================
// Find latest message for target (Fallback)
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
// Device label
// ============================================================
function formatDeviceLabel(rawDevice) {
    const d = String(rawDevice || 'unknown').toLowerCase();
    switch (d) {
        case 'android': return '📱 Android (guessed)';
        case 'ios':     return '🍎 iPhone / iOS (guessed)';
        case 'web':     return '🌐 WhatsApp Web (guessed)';
        case 'desktop': return '💻 WhatsApp Desktop (guessed)';
        case 'smb':     return '🏢 SMB / Business (guessed)';
        default:        return `❓ Unknown (${rawDevice || 'unknown'})`;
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
// Command
// ============================================================
export default {
    name: 'device',
    aliases: ['dev', 'os', 'platform', 'devicetype'],
    category: 'tools',
    description: 'Guess the device type of a target from their message ID.',
    usage: '[@mention | number | lid | (reply)]',
    permission: 'owner',

    async execute(sock, message, args) {
        const chatJid = getChatJid(message);
        if (!chatJid) return;

        // ✅ تم إصلاح الشرط هنا: نتحقق من المساعدة فقط إذا كان هناك وسيط فعلي يطلب المساعدة
        if (args.length > 0 && (args[0] === 'help' || args[0] === '-h')) {
            return safeReply(sock, message, chatJid, panel('DEVICE HELP', [
                `${CMD}            (reply to a message)`,
                `${CMD} @user      (mention)`,
                `${CMD} 2126xxxxxx (phone number)`,
                `${CMD} 123456...  (LID)`,
                '',
                'Note: device type is a guess based on message ID.',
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
        let quotedRawMessage = null;

        // 1) Resolve target from mention/number/LID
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

            const found = findLatestMessageForTarget(sock, chatJid, targetIdentity, targetJid);
            if (found) {
                stanzaId = found.id;
                quotedRawMessage = found.item?.message || null;
            }
        }

        // 2) Fall back to reply
        if (!stanzaId) {
            const quotedId = getQuotedStanzaId(message);
            if (quotedId) {
                stanzaId = quotedId;
                sourceMode = 'reply';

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
                'No message ID found to inspect (stanzaId).',
                '',
                'Try:',
                '• Reply directly to a message from that person, or',
                '• Mention a number that has sent a recent message.',
            ]));
        }

        // 3) Get guessed device
        let rawDevice = 'unknown';
        try {
            rawDevice = getDevice(stanzaId) || 'unknown';
        } catch (err) {
            log.warn({ err: err.message, stanzaId }, 'getDevice failed');
        }

        // 4) Detect message type
        const messageType = detectMessageType(quotedRawMessage);

        // 5) Build reply (Maximized with Identity Info)
        const lines = [
            `Mode: ${sourceMode.toUpperCase()}`,
            `Target: ${targetIdentity?.number || targetJid?.split('@')[0] || 'Unknown'}`,
        ];

        // إضافة معلومات الهوية إذا كانت متوفرة من نظامك السابق
        if (targetIdentity?.username) lines.push(`Username: @${targetIdentity.username}`);
        if (targetIdentity?.name) lines.push(`Name: ${targetIdentity.name}`);
        if (targetIdentity?.pushName) lines.push(`PushName: ${targetIdentity.pushName}`);
        if (targetIdentity?.lidJid) lines.push(`LID: ${targetIdentity.lidJid.split('@')[0]}`);

        lines.push('');
        lines.push(`Device: ${formatDeviceLabel(rawDevice)}`);
        lines.push(`Message Type: ${messageType}`);
        lines.push(`Message ID: ${stanzaId}`);
        lines.push('');
        lines.push('Device is a guess from message ID, not real hardware info.');

        log.info(
            { targetJid, rawDevice, messageType, stanzaId, sourceMode },
            'Device detected'
        );

        return safeReply(sock, message, chatJid, panel('DEVICE DETECTOR', lines));
    },
};