// systems/protocol/payload.js
// Exact payload extraction & runnable relayMessage code generation
// (inspired by Nour's protocol command, adapted for NEO-BOT / sock style).

import { normalizeMessageContent } from 'baileys';
import { unwrapContent } from '../../utils/media.js';

/**
 * Unwrap common WhatsApp message wrappers to the real content object.
 */
export function unwrapPayload(msg) {
    if (!msg || typeof msg !== 'object') return msg;

    const clean = { ...msg };
    delete clean.key;
    delete clean.messageStubParameters;
    delete clean.messageStubType;
    delete clean.messageTimestamp;
    delete clean.pushName;
    delete clean.status;

    if (clean.message) return unwrapPayload(clean.message);

    const wrappers = [
        'ephemeralMessage',
        'viewOnceMessage',
        'viewOnceMessageV2',
        'viewOnceMessageV2Extension',
        'documentWithCaptionMessage',
        'ptvMessage',
        'editedMessage',
        'associatedChildMessage',
        'groupStatusMessageV2',
        'futureProofMessage',
        'botInvokeMessage',
        'lottieStickerMessage',
        'audioStickerMessage'
    ];

    for (const key of wrappers) {
        if (clean[key]?.message) return unwrapPayload(clean[key].message);
    }

    // botForwardedMessage may hold the rich payload directly
    if (clean.botForwardedMessage?.message) {
        return unwrapPayload(clean.botForwardedMessage.message);
    }

    return clean;
}

/**
 * Convert a captured payload into a pretty, runnable JavaScript object literal.
 * - Buffers → Buffer.from("...", "base64")
 * - contextInfo.stanzaId / participant / remoteJid → live references
 * - Circular references are guarded
 */
export function stringifyPayload(obj, indent = '    ', insideContextInfo = false, seen = new WeakSet()) {
    if (obj === null) return 'null';
    if (obj === undefined) return 'undefined';

    if (typeof obj === 'object') {
        if (seen.has(obj)) return '"[Circular]"';
        seen.add(obj);
    }

    if (Buffer.isBuffer(obj) || obj instanceof Uint8Array) {
        return `Buffer.from("${Buffer.from(obj).toString('base64')}", "base64")`;
    }

    if (typeof obj === 'object') {
        // Serialized Buffer shape { type: 'Buffer', data: [...] }
        if (obj.type === 'Buffer' && Array.isArray(obj.data)) {
            return `Buffer.from("${Buffer.from(obj.data).toString('base64')}", "base64")`;
        }

        if (Array.isArray(obj)) {
            if (obj.length === 0) return '[]';
            const items = obj
                .map((item) => stringifyPayload(item, indent + '    ', insideContextInfo, seen))
                .join(`,\n${indent}    `);
            return `[\n${indent}    ${items}\n${indent}]`;
        }

        const keys = Object.keys(obj).filter(
            (k) => typeof obj[k] !== 'function' && k !== 'm' && k !== 'conn' && k !== 'sock'
        );
        if (keys.length === 0) return '{}';

        const parts = keys.map((k) => {
            const validKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
            const currentCtx = insideContextInfo || k === 'contextInfo';

            // Live references for reply context
            if (currentCtx && k === 'stanzaId') return `${validKey}: message.key.id`;
            if (currentCtx && k === 'participant') return `${validKey}: message.sender`;
            if (currentCtx && k === 'remoteJid') return `${validKey}: message.chat`;

            return `${validKey}: ${stringifyPayload(obj[k], indent + '    ', currentCtx, seen)}`;
        });

        return `{\n${indent}    ${parts.join(`,\n${indent}    `)}\n${indent}}`;
    }

    return typeof obj === 'string' ? JSON.stringify(obj) : String(obj);
}

/**
 * Build a complete, ready-to-run relayMessage snippet from a payload.
 */
export function buildRelayCode(payload) {
    const body = stringifyPayload(payload);
    return `// Reconstructed with NEO protocol engine
try {
    await sock.relayMessage(
        message.chat,
        ${body},
        {
            messageId: (typeof sock.generateMessageIDV2 === 'function')
                ? sock.generateMessageIDV2(message.chat)
                : undefined
        }
    );
} catch (e) {
    console.error(e);
    await sock.sendMessage(message.chat, { text: String(e?.stack || e) }, { quoted: message.raw || message });
}`;
}

/**
 * Patch contextInfo fields so a live relay uses the current message as quote target.
 */
export function patchPayloadForLive(obj, message, seen = new WeakSet()) {
    if (!obj || typeof obj !== 'object') return obj;
    if (Buffer.isBuffer(obj) || obj instanceof Uint8Array) return obj;
    if (seen.has(obj)) return undefined;
    seen.add(obj);

    const cloned = Array.isArray(obj) ? [] : {};

    for (const key of Object.keys(obj)) {
        if (typeof obj[key] === 'function') continue;

        if (key === 'stanzaId') {
            cloned[key] = message?.key?.id || message?.raw?.key?.id;
        } else if (key === 'participant') {
            cloned[key] = message?.sender || message?.key?.participant;
        } else if (key === 'remoteJid') {
            cloned[key] = message?.chat || message?.key?.remoteJid;
        } else if (obj[key] && typeof obj[key] === 'object') {
            if (obj[key].type === 'Buffer' && Array.isArray(obj[key].data)) {
                cloned[key] = Buffer.from(obj[key].data);
            } else {
                cloned[key] = patchPayloadForLive(obj[key], message, seen);
            }
        } else {
            cloned[key] = obj[key];
        }
    }

    return cloned;
}

/**
 * High-level: extract the clean payload from a quoted message object.
 */
export function extractPayload(quotedMessage) {
    if (!quotedMessage) return null;

    // Prefer already-normalized content when available
    let raw = quotedMessage;
    if (quotedMessage.message) raw = quotedMessage.message;

    const unwrapped = unwrapPayload(raw);
    if (!unwrapped || typeof unwrapped !== 'object' || Object.keys(unwrapped).length === 0) {
        return null;
    }
    return unwrapped;
}
