// src/commands/owner/fakemsg.js
// الأمر: .fake <mention|reply|number> <fakeText> | <yourReply> [--type=...] [--dur=...]
// الصلاحية: owner فما فوق

import crypto from 'node:crypto';
import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const log = child('fake');
const P = config.bot.prefix;
const CMD = `${P}fake`;
const panel = (title, lines) => box(title, lines);

const QUOTED_TYPES = new Set(['text', 'image', 'audio', 'video', 'sticker', 'doc']);
const dummyBytes32 = () => crypto.randomBytes(32);

// ============================================================
// تحميل آمن لوحدة الهوية (مرة واحدة عند التحميل)
// ============================================================
let identityModule = null; // { resolveIdentity, resolveMessageTarget }
let identitySourcePath = null;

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
                identitySourcePath = p;
                log.info({ path: p }, 'identity module loaded');
                identityModule = { resolveIdentity, resolveMessageTarget };
                return identityModule;
            }
        } catch {
            // جرّب المسار التالي
        }
    }

    log.warn('identity module not found — using internal fallback resolution');
    identityModule = { resolveIdentity: null, resolveMessageTarget: null };
    return identityModule;
}

// ============================================================
// أدوات آمنة
// ============================================================
function safeGetChatJid(message, sock) {
    return (
        message?.key?.remoteJid ||
        message?.chat ||
        message?.from ||
        message?.jid ||
        message?.msg?.key?.remoteJid ||
        null
    );
}
function safeGetKey(message) {
    return message?.key || message?.msg?.key || null;
}
function safeGetContextInfo(message) {
    const msg = message?.message || message?.msg?.message || {};
    return (
        msg.extendedTextMessage?.contextInfo ||
        msg.imageMessage?.contextInfo ||
        msg.videoMessage?.contextInfo ||
        msg.contextInfo ||
        {}
    );
}

// ============================================================
// البحث الشامل عن PN من LID — يفحص كل المصادر
// ============================================================
async function resolveLidToPn(sock, lidJid) {
    const cleanLid = lidJid.includes('@') ? lidJid : `${lidJid}@lid`;
    const lidUser = cleanLid.split('@')[0];

    const repo = sock?.signalRepository?.lidMapping;
    if (repo) {
        try {
            if (typeof repo.getPNForLID === 'function') {
                const res = await repo.getPNForLID(cleanLid);
                if (res) {
                    const digits = String(res).replace(/[^0-9]/g, '');
                    if (digits.length >= 7 && digits.length <= 15) return digits;
                }
            }
            if (typeof repo.getPN === 'function') {
                const res = await repo.getPN(cleanLid);
                if (res) {
                    const digits = String(res).replace(/[^0-9]/g, '');
                    if (digits.length >= 7 && digits.length <= 15) return digits;
                }
            }
        } catch (err) {
            log.debug({ err: err.message }, 'getPNForLID failed');
        }
    }

    const store = sock?.store || sock?.authState?.store || sock;
    const lm = store?.lidMapping;
    if (lm?.[lidUser]) {
        const digits = String(lm[lidUser]).replace(/[^0-9]/g, '');
        if (digits.length >= 7 && digits.length <= 15) return digits;
    }
    if (lm) {
        for (const [key, val] of Object.entries(lm)) {
            if (String(val) === lidUser || String(val).includes(lidUser)) {
                const digits = String(key).replace(/[^0-9]/g, '');
                if (digits.length >= 7 && digits.length <= 15) return digits;
            }
        }
    }

    const contacts = store?.contacts || {};
    for (const [jid, entry] of Object.entries(contacts)) {
        if (!entry || typeof entry !== 'object') continue;
        const matchesLid =
            jid === cleanLid ||
            entry.lid === cleanLid ||
            entry.lid === lidUser ||
            entry.id === cleanLid;
        if (matchesLid) {
            const candidate =
                entry.phoneNumber ||
                entry.pn ||
                (jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0] : null);
            if (candidate) {
                const digits = String(candidate).replace(/[^0-9]/g, '');
                if (digits.length >= 7 && digits.length <= 15) return digits;
            }
        }
    }
    return null;
}

async function resolveContactInfo(sock, jid) {
    const store = sock?.store || sock?.authState?.store || sock;
    const contacts = store?.contacts || {};
    const pn = jid.endsWith('@lid') ? await resolveLidToPn(sock, jid) : jid.split('@')[0];
    const candidates = [jid];
    if (pn) candidates.push(`${pn}@s.whatsapp.net`);
    for (const key of candidates) {
        const entry = contacts[key];
        if (entry) {
            return {
                name: entry.name || entry.verifiedName || null,
                pushName: entry.notify || entry.pushName || null,
                pn: pn || null,
            };
        }
    }
    return pn ? { name: null, pushName: null, pn } : null;
}

// ============================================================
// قرار العرض النهائي — مع fallback آمن
// ============================================================
async function pickDisplayJid(sock, originalJid, identity = null) {
    const info = await resolveContactInfo(sock, originalJid);
    const resolvedPn = identity?.number || info?.pn || null;
    const resolvedLid = identity?.lidJid || (originalJid.endsWith('@lid') ? originalJid : null);

    // 1) لدينا PN رقمي صالح
    if (resolvedPn && /^[0-9]{7,15}$/.test(resolvedPn)) {
        return {
            jid: `${resolvedPn}@s.whatsapp.net`,
            info: { ...(info || {}), pn: resolvedPn },
            originalLid: resolvedLid,
            username: identity?.username || null,
            mode: 'pn',
        };
    }

    // 2) identity.pnJid موجود وصالح
    if (identity?.pnJid && !identity.pnJid.endsWith('@lid')) {
        return {
            jid: identity.pnJid,
            info: { ...(info || {}), pn: resolvedPn },
            originalLid: resolvedLid,
            username: identity?.username || null,
            mode: 'pnJid',
        };
    }

    // 3) @lid بدون PN → participant آمن (يمنع عرض +رقم_طويل)
    if (originalJid.endsWith('@lid')) {
        return {
            jid: '0@s.whatsapp.net',
            info,
            originalLid: originalJid,
            username: identity?.username || null,
            mode: 'unknown',
            displayName: identity?.username || identity?.name || info?.pushName || info?.name || 'WhatsApp User',
        };
    }

    // 4) @s.whatsapp.net عادي
    return {
        jid: originalJid,
        info: { ...(info || {}), pn: resolvedPn },
        originalLid: resolvedLid,
        username: identity?.username || null,
        mode: 'pn-direct',
    };
}

// ============================================================
// بناء quotedMessage
// ============================================================
function buildQuotedMessage(type, text, duration = 0) {
    const mediaMeta = {
        url: 'https://mmg.whatsapp.net/fake',
        fileSha256: dummyBytes32(),
        fileEncSha256: dummyBytes32(),
        mediaKey: dummyBytes32(),
    };
    switch (type) {
        case 'image':   return { imageMessage: { ...mediaMeta, mimetype: 'image/jpeg', caption: text, fileLength: 123456, height: 1080, width: 1920 } };
        case 'audio':   return { audioMessage: { ...mediaMeta, mimetype: 'audio/ogg; codecs=opus', fileLength: 12345, seconds: Math.max(1, Math.min(3600, Number(duration) || 12)), ptt: true } };
        case 'video':   return { videoMessage: { ...mediaMeta, mimetype: 'video/mp4', caption: text, fileLength: 1234567, seconds: Math.max(1, Math.min(3600, Number(duration) || 15)), height: 1080, width: 1920 } };
        case 'sticker': return { stickerMessage: { ...mediaMeta, mimetype: 'image/webp', fileLength: 54321, isAnimated: false } };
        case 'doc':     return { documentMessage: { ...mediaMeta, mimetype: 'application/pdf', title: text || 'document.pdf', fileName: text || 'document.pdf', fileLength: 98765 } };
        default:        return { extendedTextMessage: { text } };
    }
}

function extractOptions(input) {
    let type = 'text', dur = 0;
    let cleaned = input.replace(/--type=(text|image|audio|video|sticker|doc)\b/gi, (_, v) => { type = v.toLowerCase(); return ''; });
    cleaned = cleaned.replace(/--dur=(\d+)\b/gi, (_, v) => { const n = parseInt(v, 10); if (Number.isFinite(n)) dur = n; return ''; });
    return { type, dur, text: cleaned.replace(/[ \t]{2,}/g, ' ').trim() };
}

function fakeStanzaId() {
    return '3EB0' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

function isLikelyLid(num, sock) {
    const store = sock?.store || sock?.authState?.store || sock;
    if (store?.contacts) {
        for (const jid of Object.keys(store.contacts)) {
            if (jid.endsWith('@lid') && jid.startsWith(num)) return true;
        }
    }
    return num.length >= 16;
}

async function deleteCommandMessage(sock, message, chatJid) {
    try {
        const key = safeGetKey(message);
        if (!key || !chatJid) return;
        await sock.sendMessage(chatJid, { delete: key });
    } catch (err) {
        log.warn({ err: err.message }, 'Could not delete command message');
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
    name: 'fake',
    aliases: ['fk', 'fakequote', 'fquote', 'fakemsg'],
    category: 'owner',
    description: 'تزييف سياق الاقتباس مع دعم وسائط وهمية.',
    usage: '<mention|reply|number> <fakeText> | <yourReply> [--type=...] [--dur=seconds]',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        // حمّل وحدة الهوية عند أول استدعاء
        const { resolveIdentity, resolveMessageTarget } = await loadIdentityModule();

        const chatJid = safeGetChatJid(message, sock);
        if (!chatJid) { log.error('Cannot resolve chatJid'); return; }

        if (!ctx?.access?.isOwner && !ctx?.access?.isCreator && !ctx?.access?.isRoot) {
            return safeReply(sock, message, chatJid, panel('FAKE', ['Access denied.']));
        }

        if (!args.length || args[0] === 'help' || args[0] === '-h') {
            return safeReply(sock, message, chatJid, panel('FAKE HELP', [
                `${CMD} @user fakeText | yourReply`,
                `${CMD} 2126xxxxxxx fakeText | yourReply`,
                `(reply) ${CMD} fakeText | yourReply`,
                '',
                'Options: --type=text|image|audio|video|sticker|doc  --dur=seconds',
            ]));
        }

        const { type, dur, text: raw } = extractOptions(args.join(' '));

        if (!raw.includes('|')) {
            return safeReply(sock, message, chatJid, panel('FAKE', [
                'Missing separator `|`.',
                `Usage: ${CMD} <target> <fakeText> | <yourReply>`,
            ]));
        }

        const pipeIdx = raw.indexOf('|');
        let leftPart = raw.slice(0, pipeIdx).trim();
        const replyText = raw.slice(pipeIdx + 1).trim();

        const contextInfo = safeGetContextInfo(message);
        const mentionedJid = contextInfo.mentionedJid?.[0];
        const quotedParticipant = contextInfo.participant;
        const isGroup = chatJid.endsWith('@g.us');

        let targetJid = null;
        let identity = null;
        let fakeText = leftPart;

        // 1) تحديد عبر resolveMessageTarget (إن وُجد)
        const firstWord = fakeText.split(/\s+/)[0] || '';
        let targetFromIdentity = null;
        if (resolveMessageTarget) {
            try {
                targetFromIdentity = await resolveMessageTarget(sock, message, firstWord);
            } catch (err) {
                log.debug({ err: err.message }, 'resolveMessageTarget failed');
            }
        }

        const resolveIdSafe = async (jid) => {
            if (resolveIdentity) {
                try { return await resolveIdentity(sock, jid); }
                catch (err) { log.debug({ err: err.message }, 'resolveIdentity failed'); }
            }
            return null;
        };

        if (targetFromIdentity?.jid) {
            identity = targetFromIdentity;
            targetJid = targetFromIdentity.jid;

            if (mentionedJid || /^@?[a-z0-9._-]+(?:@(?:s\.whatsapp\.net|c\.us|lid))?$/i.test(firstWord)) {
                fakeText = fakeText.replace(/^@?[a-z0-9._-]+(?:@(?:s\.whatsapp\.net|c\.us|lid))?\s*/i, '').trim();
                fakeText = fakeText.replace(/@\d+\s*/g, '').trim();
            }
        } else if (mentionedJid) {
            targetJid = mentionedJid;
            identity = await resolveIdSafe(targetJid);
            fakeText = fakeText.replace(/@\d+/g, '').trim();
        } else {
            const cleanNumber = firstWord.replace(/[^0-9]/g, '');
            if (cleanNumber.length >= 10 && cleanNumber.length <= 15) {
                targetJid = `${cleanNumber}@s.whatsapp.net`;
                identity = await resolveIdSafe(targetJid);
                fakeText = fakeText.slice(firstWord.length).trim();
            } else if (isLikelyLid(cleanNumber, sock)) {
                targetJid = `${cleanNumber}@lid`;
                identity = await resolveIdSafe(targetJid);
                fakeText = fakeText.slice(firstWord.length).trim();
            } else if (quotedParticipant && isGroup) {
                targetJid = quotedParticipant;
                identity = await resolveIdSafe(targetJid);
            } else if (!isGroup) {
                targetJid = chatJid;
                identity = await resolveIdSafe(targetJid);
            }
        }

        if (!targetJid) return safeReply(sock, message, chatJid, panel('FAKE', ['Could not detect target.']));
        if (!fakeText)  return safeReply(sock, message, chatJid, panel('FAKE', ['Fake text is empty.']));
        if (!replyText) return safeReply(sock, message, chatJid, panel('FAKE', ['Reply text is empty (after `|`).']));

        // ===== قرار العرض =====
        const display = await pickDisplayJid(sock, targetJid, identity);

        const contextPayload = {
            stanzaId: fakeStanzaId(),
            remoteJid: isGroup ? chatJid : undefined,
            quotedMessage: buildQuotedMessage(type, fakeText, dur),
        };

        if (display.mode === 'pn' || display.mode === 'pn-direct' || display.mode === 'pnJid') {
            contextPayload.participant = display.jid;
            if (display.jid.endsWith('@s.whatsapp.net')) {
                contextPayload.mentionedJid = [display.jid];
            }
        } else if (display.mode === 'unknown') {
            contextPayload.participant = display.jid; // 0@s.whatsapp.net
        }

        log.info(
            {
                original: targetJid,
                display: display.jid,
                mode: display.mode,
                username: display.username || null,
                hasPn: !!display.info?.pn,
                participant: contextPayload.participant,
                hasMention: !!contextPayload.mentionedJid,
                identitySource: identitySourcePath,
            },
            'fake target resolved'
        );

        try {
            await sock.sendMessage(chatJid, {
                text: replyText,
                contextInfo: contextPayload,
            });
            log.warn({ target: display.jid, mode: display.mode, type, dur }, 'Fake quote sent');
            await deleteCommandMessage(sock, message, chatJid);
        } catch (err) {
            log.error({ err: err.message }, 'Failed to send fake quote');
            return safeReply(sock, message, chatJid, panel('FAKE', [`Send failed: ${err.message}`]));
        }
    },
};