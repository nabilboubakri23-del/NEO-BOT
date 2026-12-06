// systems/protocol/airichWatch.js
// Detects AIRich / richResponse messages from other bots, stores the last N,
// optional auto-notify with a button to extract protocol (no reply needed).

import events from '../../core/events.js';
import { child } from '../../core/logger.js';
import docStore from '../database/docStore.js';
import { normalizeMessageContent, getContentType } from 'baileys';
import { unwrapContent } from '../../utils/media.js';

const log = child('protocol/airich');
const MAX_ENTRIES = 50;
const DOC_NAME = 'airich_watch';

/** @type {{ id: string, chat: string, sender: string, pushName: string, ts: number, preview: string, message: object, key: object }[]} */
let ring = [];
let enabled = false;
let loaded = false;

const ensureDoc = async () => {
    if (loaded) return;
    const doc = await docStore.open(DOC_NAME, () => ({ enabled: false }));
    enabled = Boolean(doc.enabled);
    loaded = true;
};

export const isAirichWatchEnabled = async () => {
    await ensureDoc();
    return enabled;
};

export const setAirichWatchEnabled = async (value) => {
    await ensureDoc();
    enabled = Boolean(value);
    const doc = await docStore.open(DOC_NAME, () => ({ enabled: false }));
    doc.enabled = enabled;
    docStore.touch(DOC_NAME);
    return enabled;
};

/**
 * Detect whether a raw / content object is an AIRich-style message.
 */
export function isAirichPayload(content) {
    if (!content || typeof content !== 'object') return false;
    const c = unwrapContent(normalizeMessageContent(content) || content) || content;

    if (c.richResponseMessage) return true;
    if (c.botForwardedMessage?.message?.richResponseMessage) return true;
    if (c.botForwardedMessage?.message?.message?.richResponseMessage) return true;

    // Some forks put it one level deeper
    const type = getContentType(c);
    if (type === 'botForwardedMessage' || type === 'richResponseMessage') return true;

    return false;
}

function shortPreview(content, max = 80) {
    try {
        const c = unwrapContent(normalizeMessageContent(content) || content) || content;
        const rich =
            c.richResponseMessage ||
            c.botForwardedMessage?.message?.richResponseMessage ||
            c.botForwardedMessage?.message?.message?.richResponseMessage;

        const texts = [];
        const walk = (node, depth = 0) => {
            if (!node || typeof node !== 'object' || depth > 8) return;
            if (typeof node.text === 'string' && node.text.trim()) texts.push(node.text.trim());
            if (typeof node.code === 'string' && node.code.trim()) texts.push('[code]');
            for (const v of Object.values(node)) {
                if (v && typeof v === 'object') walk(v, depth + 1);
            }
        };
        if (rich) walk(rich);
        if (texts.length) return texts.join(' · ').slice(0, max);
        return 'AIRich message';
    } catch {
        return 'AIRich message';
    }
}

function makeId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/**
 * Store an AIRich message (ring buffer).
 * Returns the stored entry or null.
 */
export function storeAirichMessage(message) {
    if (!message?.raw?.message || message.fromMe) return null;
    if (!isAirichPayload(message.raw.message)) return null;

    const entry = {
        id: makeId(),
        chat: message.chat,
        sender: message.sender || '',
        pushName: message.pushName || '',
        ts: message.timestamp || Math.floor(Date.now() / 1000),
        preview: shortPreview(message.raw.message),
        // Keep the full message content for later reconstruction
        message: message.raw.message,
        key: message.raw.key
    };

    ring.unshift(entry);
    if (ring.length > MAX_ENTRIES) ring = ring.slice(0, MAX_ENTRIES);
    return entry;
}

export function listAirich(limit = 20, chatFilter = null) {
    let list = ring;
    if (chatFilter) list = list.filter((e) => e.chat === chatFilter);
    return list.slice(0, Math.min(limit, MAX_ENTRIES));
}

export function getAirichById(id) {
    return ring.find((e) => e.id === id) || null;
}

export function getAirichByIndex(index) {
    const i = Number(index) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= ring.length) return null;
    return ring[i];
}

/**
 * Send a compact notify with a button that triggers protocol extraction.
 */
async function notifyAirich(sock, message, entry) {
    const name = entry.pushName || entry.sender?.split('@')[0] || 'unknown';
    const preview = entry.preview || 'AIRich';

    const text = `✦ *AIRICH DETECTED*\n━━━━━━━━━━━━━━━━━━━━\n\nمن: ${name}\n${preview}\n\nاضغط الزر لجلب البروتوكول (بدون رد).`;

    try {
        // Prefer native-flow quick reply (works as selection)
        await sock.sendMessage(message.chat, {
            text,
            footer: 'NEO Protocol · AIRich Watch',
            interactiveButtons: [
                {
                    name: 'quick_reply',
                    buttonParamsJson: JSON.stringify({
                        display_text: 'استخراج البروتوكول',
                        id: `protocol:airich:${entry.id}`
                    })
                }
            ]
        });
    } catch {
        // Fallback: plain text with id
        await sock.sendMessage(message.chat, {
            text: `${text}\n\n‏.protocol airich ${entry.id}`
        }).catch(() => {});
    }
}

/**
 * Hook into the central message bus. Call once at startup.
 */
export function registerAirichWatch() {
    events.on(
        'message',
        async ({ sock, message }) => {
            try {
                await ensureDoc();
                if (!enabled) return;
                if (message.fromMe) return;

                const entry = storeAirichMessage(message);
                if (!entry) return;

                // Auto-notify only in the same chat (avoid spam in huge groups if desired later)
                await notifyAirich(sock, message, entry);
            } catch (err) {
                log.warn(`airich watch failed: ${err?.message || err}`);
            }
        },
        { tag: 'protocol-airich' }
    );
    log.info('AIRich watch registered');
}
