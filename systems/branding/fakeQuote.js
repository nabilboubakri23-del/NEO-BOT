// systems/branding/fakeQuote.js
// Shared FakeQ state + payload patch. Lives outside commands/ on purpose: the command loader
// re-imports command files with a version query on every reload, which creates a SECOND copy of
// any module in commands/. State kept there is not shared with the send layer, so `.fakeq on`
// never reached the sender. Both the command and the send layer import this single module.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { child } from '../../core/logger.js';
import { cardQuotedMessage } from './fakeQuoteCard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(__dirname, '../../data/fakeq.json');
const log = child('fakeq');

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

// sendMessage payload shapes a reply can have (Baileys applies contextInfo to all of them).
const SEND_KEYS = ['text', 'image', 'video', 'audio', 'sticker', 'document', 'location', 'contacts', 'poll'];

const newStanzaId = () => '3EB0' + crypto.randomBytes(8).toString('hex').toUpperCase();

function buildDefaultCtx(text, card) {
    return {
        stanzaId: newStanzaId(),
        participant: WA_PARTICIPANT,
        // The info card (small picture + short lines) when given, otherwise the old plain text quote.
        // No mentionedJid anywhere: "@Name" in the card is plain text and notifies nobody.
        quotedMessage: cardQuotedMessage(card) || { conversation: text || '' },
    };
}

function normalizeCtx(ctx, defaultCtx) {
    if (!ctx) return defaultCtx;
    if (ctx.participant === WA_PARTICIPANT || ctx.__skipPatch) return ctx;
    const { stanzaId, participant, ...rest } = ctx;
    return {
        ...rest,
        stanzaId: newStanzaId(),
        participant: WA_PARTICIPANT,
        quotedMessage: ctx.quotedMessage || defaultCtx.quotedMessage,
    };
}

/**
 * استدعِ هذه الدالة قبل كل sock.sendMessage أو relayMessage.
 * @param {object} content - محتوى الرسالة
 * @param {string} text - النص (لتغذية quotedMessage الافتراضي)
 */
export function applyFakeQ(content, text = '', card = null) {
    if (!content || typeof content !== 'object') return content;
    if (content.delete || content.edit || content.react) return content;
    if (!isFakeQEnabled()) return content;

    const defaultCtx = buildDefaultCtx(text, card);

    // مسار sendMessage
    if (content.contextInfo !== undefined || SEND_KEYS.some((k) => content[k] !== undefined)) {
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

