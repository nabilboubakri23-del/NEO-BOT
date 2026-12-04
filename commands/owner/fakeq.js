// commands/owner/fakeq.js
// الأمر: .fakeq [on|off|status]
// الصلاحية: owner فما فوق
// يطبَّق فورياً على كل الرسائل الصادرة عند التفعيل (لا restart)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import config from '../../config/config.js';
import { child } from '../../core/logger.js';
import { box } from '../../utils/formatter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(__dirname, '../../data/fakeq.json');
const log = child('fakeq');

const P = config.bot.prefix;
const CMD = `${P}fakeq`;

const panel = (title, lines) => box(title, lines);

// ============ تخزين الحالة (داخلي، بدون ملفات إضافية) ============
let _state = null;

function load() {
    if (_state) return _state;
    try {
        if (fs.existsSync(FILE)) {
            _state = { enabled: false, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
        } else {
            _state = { enabled: false };
            save();
        }
    } catch (err) {
        log.warn({ err: err.message }, 'fakeq.json read failed, using defaults');
        _state = { enabled: false };
    }
    return _state;
}

function save() {
    try {
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.writeFileSync(FILE, JSON.stringify(_state, null, 2));
    } catch (err) {
        log.error({ err: err.message }, 'fakeq.json write failed');
    }
}

// ============ API عامة (تُستورد من طبقة الإرسال) ============
export function isFakeQEnabled() {
    return load().enabled === true;
}

export function setFakeQ(enabled) {
    load();
    _state.enabled = Boolean(enabled);
    save();
    log.warn({ enabled: _state.enabled }, 'FakeQ state changed');
    return _state.enabled;
}

// ============ تطبيق الاقتباس المزيف على محتوى الرسالة ============
const WA_PARTICIPANT = '0@s.whatsapp.net';

const MSG_TYPES_WITH_CTX = [
    'extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage',
    'stickerMessage', 'documentMessage', 'locationMessage', 'contactMessage',
    'interactiveMessage'
];

function buildDefaultCtx(text) {
    return {
        participant: WA_PARTICIPANT,
        quotedMessage: { conversation: text || '' },
    };
}

function normalizeCtx(ctx, defaultCtx) {
    if (!ctx) return defaultCtx;
    if (ctx.participant === WA_PARTICIPANT || ctx.__skipPatch) return ctx;
    const { stanzaId, participant, ...rest } = ctx;
    return {
        ...rest,
        participant: WA_PARTICIPANT,
        quotedMessage: ctx.quotedMessage || defaultCtx.quotedMessage,
    };
}

/**
 * استدعِ هذه الدالة قبل كل sock.sendMessage أو relayMessage.
 * @param {object} content - محتوى الرسالة
 * @param {string} text - النص (لتغذية quotedMessage الافتراضي)
 */
export function applyFakeQ(content, text = '') {
    if (!content || typeof content !== 'object') return content;
    if (content.delete || content.edit || content.react) return content;
    if (!isFakeQEnabled()) return content;

    const defaultCtx = buildDefaultCtx(text);

    // مسار sendMessage
    if (content.contextInfo !== undefined || content.text !== undefined) {
        return { ...content, contextInfo: normalizeCtx(content.contextInfo, defaultCtx) };
    }

    // مسار relayMessage
    const inner =
        content.viewOnceMessage?.message ||
        content.ephemeralMessage?.message ||
        content;

    for (const type of MSG_TYPES_WITH_CTX) {
        if (!inner[type]) continue;
        inner[type] = {
            ...inner[type],
            contextInfo: normalizeCtx(inner[type].contextInfo, defaultCtx),
        };
        return content;
    }

    if (inner.text !== undefined) {
        inner.contextInfo = normalizeCtx(inner.contextInfo, defaultCtx);
    }
    return content;
}

// ============ الأمر ============
export default {
    name: 'fakeq',
    aliases: ['fq'],
    category: 'owner',
    description: 'تفعيل/إيقاف الاقتباس المزيف (WA verified).',
    usage: '[on|off|status]',
    permission: 'owner',

    async execute(sock, message, args, ctx) {
        // فحص احتياطي إضافي (permission أعلاه يغطيه)
        if (!ctx.access.isOwner && !ctx.access.isCreator && !ctx.access.isRoot) {
            return message.reply(panel('FAKEQ', ['Access denied.', 'Owner rank or higher required.']));
        }

        const sub = (args[0] || 'status').toLowerCase();

        // ----- status -----
        if (sub === 'status') {
            return message.reply(
                panel('FAKEQ STATUS', [
                    `State: *${isFakeQEnabled() ? 'ON ✅' : 'OFF ❌'}*`,
                    '',
                    `Enable : ${CMD} on`,
                    `Disable: ${CMD} off`,
                ])
            );
        }

        // ----- on -----
        if (sub === 'on') {
            if (isFakeQEnabled()) {
                return message.reply(panel('FAKEQ', ['Already ON ✅']));
            }
            setFakeQ(true);
            log.warn({ by: message.sender }, 'FakeQ enabled');
            return message.reply(
                panel('FAKEQ', [
                    'Fake quoted → *ON ✅*',
                    '',
                    'Applied immediately to all outgoing messages.',
                    'No restart required.',
                ])
            );
        }

        // ----- off -----
        if (sub === 'off') {
            if (!isFakeQEnabled()) {
                return message.reply(panel('FAKEQ', ['Already OFF ❌']));
            }
            setFakeQ(false);
            log.warn({ by: message.sender }, 'FakeQ disabled');
            return message.reply(panel('FAKEQ', ['Fake quoted → *OFF ❌*']));
        }

        // ----- help -----
        return message.reply(
            panel('FAKEQ HELP', [
                `${CMD} status  → show current state`,
                `${CMD} on      → enable fake quoted`,
                `${CMD} off     → disable fake quoted`,
                '',
                'Note: applies instantly, no restart needed.',
            ])
        );
    }
};
