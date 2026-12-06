// systems/protocol/analyzer.js
// Core protocol analysis engine for the .protocol command.
// Deep unwrapping, sanitization, AIRich detection, structured summaries.

import { getContentType, normalizeMessageContent } from 'baileys';
import { unwrapContent } from '../../utils/media.js';

const MAX_DEPTH = 14;
const MAX_STRING = 1600;

const WRAPPER_KEYS = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'editedMessage',
    'associatedChildMessage',
    'groupStatusMessageV2',
    'futureProofMessage',
    'botInvokeMessage',
    'lottieStickerMessage',
    'audioStickerMessage',
    'botForwardedMessage'
];

/**
 * Deep unwrap while recording the full path of wrappers.
 */
export function deepUnwrap(raw, maxDepth = MAX_DEPTH) {
    const wrappers = [];
    let current = raw;
    let depth = 0;

    while (current && typeof current === 'object' && depth < maxDepth) {
        const normalized = normalizeMessageContent(current) || current;
        const unwrapped = unwrapContent(normalized) || normalized;

        let found = false;
        for (const key of WRAPPER_KEYS) {
            if (unwrapped?.[key]?.message) {
                wrappers.push(key);
                current = unwrapped[key].message;
                found = true;
                break;
            }
            // botForwardedMessage sometimes holds the rich payload directly
            if (key === 'botForwardedMessage' && unwrapped?.[key] && !unwrapped[key].message) {
                wrappers.push(key);
                current = unwrapped[key];
                found = true;
                break;
            }
        }
        if (found) {
            depth++;
            continue;
        }

        // Prefer interactive / rich structures
        if (unwrapped?.interactiveMessage) {
            return finish(unwrapped, 'interactiveMessage', wrappers);
        }
        if (unwrapped?.richResponseMessage || unwrapped?.botForwardedMessage?.message?.richResponseMessage) {
            return finish(unwrapped, 'richResponseMessage', wrappers);
        }

        const type = getContentType(unwrapped);
        if (type && unwrapped[type]) {
            return finish(unwrapped, type, wrappers);
        }

        // One-level fallthrough
        for (const [k, v] of Object.entries(unwrapped || {})) {
            if (v && typeof v === 'object' && (v.message || k.endsWith('Message'))) {
                wrappers.push(k);
                current = v.message || v;
                found = true;
                break;
            }
        }
        if (!found) break;
        depth++;
    }

    const finalContent = unwrapContent(normalizeMessageContent(current) || current) || current;
    const type = getContentType(finalContent) || 'unknown';
    return finish(finalContent, type, wrappers);
}

function finish(content, type, wrappers) {
    return {
        content,
        type,
        path: wrappers.concat(type),
        wrappers,
        isRich: type === 'richResponseMessage' || Boolean(content?.richResponseMessage) || Boolean(content?.botForwardedMessage),
        isInteractive: type === 'interactiveMessage' || Boolean(content?.interactiveMessage),
        isConfirmationLike: false // filled later by caller if needed
    };
}

/**
 * Locate the quoted message from a serialized NEO message or raw WAMessage.
 */
export function findQuoted(message) {
    if (message?.quoted?.message) {
        return {
            message: message.quoted.message,
            sender: message.quoted.sender || message.quoted.participant || '',
            participantAlt: message.quoted.participantAlt || '',
            stanzaId: message.quoted.id || message.quoted.key?.id || '',
            type: message.quoted.type || null,
            text: message.quoted.text || message.quoted.caption || ''
        };
    }

    const root = message?.raw?.message || message?.message;
    if (!root) return null;

    const seen = new WeakSet();
    const visit = (node, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 16 || seen.has(node)) return null;
        seen.add(node);

        const normalized = normalizeMessageContent(node) || node;
        const content = unwrapContent(normalized) || normalized;

        for (const value of Object.values(content)) {
            if (!value || typeof value !== 'object') continue;
            const ctx = value.contextInfo;
            if (ctx?.quotedMessage) {
                return {
                    message: ctx.quotedMessage,
                    sender: ctx.participant || '',
                    participantAlt: ctx.participantAlt || '',
                    stanzaId: ctx.stanzaId || '',
                    type: null,
                    text: ''
                };
            }
        }

        for (const value of Object.values(node)) {
            const found = visit(value, depth + 1);
            if (found) return found;
        }
        return null;
    };

    return visit(root);
}

/**
 * Extract the best human-readable text from any structure.
 */
export function extractVisibleText(proto, maxLen = 3500) {
    if (!proto || typeof proto !== 'object') return '';

    const { content, type } = deepUnwrap(proto);
    const value = content?.[type] || content || {};

    const candidates = [
        value.text,
        value.caption,
        value.title,
        value.description,
        value.name,
        value.body?.text,
        value.body,
        content.conversation,
        value.hydratedTemplate?.hydratedContentText,
        value.hydratedFourRowTemplate?.hydratedContentText
    ];

    for (const c of candidates) {
        if (typeof c === 'string' && c.trim()) return c.trim().slice(0, maxLen);
    }

    // Native-flow response
    try {
        const params =
            value?.nativeFlowResponseMessage?.paramsJson ||
            content?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
        if (params) {
            const parsed = JSON.parse(params);
            const t = parsed?.title || parsed?.id || parsed?.name || parsed?.display_text;
            if (typeof t === 'string' && t.trim()) return t.trim().slice(0, maxLen);
        }
    } catch {}

    // Rich response – try to collect text blocks
    const rich = content?.richResponseMessage || content?.botForwardedMessage?.message?.richResponseMessage;
    if (rich) {
        const texts = [];
        const walkRich = (node, level = 0) => {
            if (!node || typeof node !== 'object' || level > 10) return;
            if (typeof node.text === 'string' && node.text.trim()) texts.push(node.text.trim());
            if (typeof node.code === 'string' && node.code.trim()) texts.push(node.code.trim().slice(0, 400));
            for (const v of Object.values(node)) {
                if (v && typeof v === 'object') walkRich(v, level + 1);
            }
        };
        walkRich(rich);
        if (texts.length) return [...new Set(texts)].join('\n').slice(0, maxLen);
    }

    // Generic deep harvest
    const chunks = [];
    const walk = (node, level = 0) => {
        if (!node || typeof node !== 'object' || level > 9) return;
        for (const [k, v] of Object.entries(node)) {
            if (
                typeof v === 'string' &&
                ['text', 'caption', 'title', 'description', 'name', 'body', 'contentText'].includes(k) &&
                v.trim()
            ) {
                chunks.push(v.trim());
            } else if (v && typeof v === 'object' && k !== 'contextInfo' && k !== 'messageContextInfo') {
                walk(v, level + 1);
            }
        }
    };
    walk(content);
    return [...new Set(chunks)].join('\n').slice(0, maxLen);
}

/**
 * Remove heavy / binary fields while preserving structure for the AI.
 */
export function sanitizeForAI(obj, depth = 0) {
    if (obj === null || obj === undefined) return obj;
    if (typeof obj !== 'object') {
        if (typeof obj === 'string' && obj.length > MAX_STRING) {
            return obj.slice(0, MAX_STRING) + `…[truncated ${obj.length}]`;
        }
        return obj;
    }
    if (depth > MAX_DEPTH) return '[max-depth]';

    if (Array.isArray(obj)) {
        return obj.slice(0, 35).map((item) => sanitizeForAI(item, depth + 1));
    }

    const HEAVY =
        /mediaKey|fileSha256|fileEncSha256|directPath|jpegThumbnail|thumbnailDirectPath|mediaKeyTimestamp|fileLength|streamingSidecar|firstFrameSidecar|thumbnail|encThumbnail|messageSecret|senderTimestampMs|senderKeyHash|senderTimestamp|messageSecretVersion|deviceListMetadata|recipientKeyHash/i;

    const out = {};
    for (const [key, value] of Object.entries(obj)) {
        if (HEAVY.test(key)) {
            out[key] = `[omitted:${typeof value}]`;
            continue;
        }
        if (key === 'contextInfo' && value && typeof value === 'object') {
            const { quotedMessage, ...rest } = value;
            out[key] = sanitizeForAI(rest, depth + 1);
            if (quotedMessage) out[key]._hasQuotedMessage = true;
            continue;
        }
        // unifiedResponse.data is often a huge Buffer / base64 – keep only a short preview
        if (key === 'data' && (Buffer.isBuffer(value) || (typeof value === 'string' && value.length > 800))) {
            out[key] = `[data:${typeof value === 'string' ? value.length : value.length} bytes]`;
            continue;
        }
        out[key] = sanitizeForAI(value, depth + 1);
    }
    return out;
}

/**
 * Structured summary that the AI can actually use.
 */
export function buildSummary(unwrapped) {
    const { content, type, path, wrappers, isRich, isInteractive } = unwrapped;
    const val = content?.[type] || content || {};

    const summary = {
        detectedType: type,
        path: path.join(' → '),
        wrappers,
        isRich,
        isInteractive,
        keyFields: {}
    };

    // Common text
    for (const f of ['text', 'caption', 'title', 'description', 'name']) {
        if (typeof val[f] === 'string' && val[f].trim()) {
            summary.keyFields[f] = val[f].slice(0, 280);
        }
    }

    // Interactive
    if (isInteractive || content?.interactiveMessage) {
        const inter = content.interactiveMessage || val;
        summary.keyFields.interactive = {
            hasHeader: Boolean(inter.header),
            hasBody: Boolean(inter.body),
            hasFooter: Boolean(inter.footer),
            hasNativeFlow: Boolean(inter.nativeFlowMessage),
            hasCarousel: Boolean(inter.carouselMessage),
            hasShop: Boolean(inter.shopStorefrontMessage)
        };

        if (inter.nativeFlowMessage) {
            const nf = inter.nativeFlowMessage;
            summary.keyFields.nativeFlow = {
                buttonsCount: Array.isArray(nf.buttons) ? nf.buttons.length : 0,
                messageParamsJson: typeof nf.messageParamsJson === 'string' ? nf.messageParamsJson.slice(0, 700) : undefined,
                buttons: Array.isArray(nf.buttons)
                    ? nf.buttons.slice(0, 8).map((b) => ({
                          name: b.name,
                          paramsPreview:
                              typeof b.buttonParamsJson === 'string' ? b.buttonParamsJson.slice(0, 350) : undefined
                      }))
                    : []
            };
        }

        if (inter.body?.text) summary.keyFields.bodyText = inter.body.text.slice(0, 400);
        if (inter.header?.title) summary.keyFields.headerTitle = inter.header.title;
        if (inter.footer?.text) summary.keyFields.footerText = inter.footer.text.slice(0, 200);
    }

    // Classic buttons / list / template
    if (type === 'buttonsMessage' || val.buttons) {
        summary.keyFields.buttons = (val.buttons || []).slice(0, 8).map((b) => ({
            buttonId: b.buttonId,
            displayText: b.buttonText?.displayText || b.displayText
        }));
    }
    if (type === 'listMessage') {
        summary.keyFields.list = {
            title: val.title,
            description: val.description,
            buttonText: val.buttonText,
            sections: Array.isArray(val.sections) ? val.sections.length : 0
        };
    }
    if (type === 'templateMessage' || val.hydratedTemplate || val.hydratedFourRowTemplate) {
        summary.keyFields.template = { hasHydrated: true };
    }

    // AIRich / richResponse
    if (isRich) {
        const rich =
            content?.richResponseMessage ||
            content?.botForwardedMessage?.message?.richResponseMessage ||
            val;
        summary.keyFields.rich = {
            hasSubmessages: Boolean(rich?.submessages?.length),
            hasUnifiedResponse: Boolean(rich?.unifiedResponse),
            messageType: rich?.messageType,
            submessageCount: Array.isArray(rich?.submessages) ? rich.submessages.length : 0
        };
    }

    // Interactive response
    if (type === 'interactiveResponseMessage' || content?.interactiveResponseMessage) {
        const resp = content.interactiveResponseMessage || val;
        summary.keyFields.response = {
            hasNativeFlowResponse: Boolean(resp.nativeFlowResponseMessage),
            paramsPreview: resp.nativeFlowResponseMessage?.paramsJson?.slice(0, 450)
        };
    }

    return summary;
}

/**
 * Heuristic: is this message likely just a confirmation after an action?
 */
export function looksLikeConfirmation(text) {
    if (!text || typeof text !== 'string') return false;
    const t = text.toLowerCase();
    const patterns = [
        /تم (القبول|الرفض|الحذف|التثبيت|الكتم|الفك|الترقية|التخفيض)/,
        /accepted|approved|rejected|deleted|muted|unmuted|promoted|demoted/,
        /✅.*(accept|approve|done|success)/i,
        /accepted:\s*\d+\/\d+/i
    ];
    return patterns.some((re) => re.test(t));
}
