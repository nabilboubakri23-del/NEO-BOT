/**
 * .msginspect
 *
 * Deeply inspects the message being replied to. It reports the WhatsApp
 * message envelope, sender/key metadata, protobuf structure, wrappers,
 * contextInfo, interactive payloads and media metadata without exposing
 * media bytes, cryptographic material, or private media URLs.
 */
import { box } from '../../utils/formatter.js';
import { UsageError } from '../../utils/errors.js';

const MAX_TEXT = 900;
const MAX_OUTPUT = 3200;
const SENSITIVE_KEYS = /^(mediaKey|fileEncSha256|fileSha256|thumbnailEncSha256|thumbnailSha256|messageSecret|inviteCode|url|directPath|jpegThumbnail|thumbnail)$/i;
const BINARY_KEYS = /^(media|data|bytes|buffer)$/i;

function clip(value, max = 180) {
    const text = String(value ?? '');
    return text.length > max ? text.slice(0, max) + '…' : text;
}

function safeScalar(key, value) {
    if (SENSITIVE_KEYS.test(key)) return '[redacted]';
    if (BINARY_KEYS.test(key)) {
        if (Buffer.isBuffer(value) || value instanceof Uint8Array) return `[binary ${value.length} bytes]`;
        return '[binary/media omitted]';
    }
    if (typeof value === 'string') return clip(value, 220);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (value === null || value === undefined) return value;
    return undefined;
}

function unwrapMessage(input) {
    let current = input && typeof input === 'object' ? input : {};
    const wrappers = [];
    const seen = new Set();
    const wrapperKeys = [
        'ephemeralMessage',
        'viewOnceMessage',
        'viewOnceMessageV2',
        'viewOnceMessageV2Extension',
        'documentWithCaptionMessage',
        'editedMessage',
        'deviceSentMessage',
        'groupMentionedMessage'
    ];

    while (current && typeof current === 'object' && !seen.has(current)) {
        seen.add(current);
        const key = wrapperKeys.find((name) => current[name]?.message);
        if (!key) break;
        wrappers.push(key);
        current = current[key].message;
    }
    return { content: current || {}, wrappers };
}

function getText(content) {
    if (!content || typeof content !== 'object') return '';
    const candidates = [
        content.conversation,
        content.extendedTextMessage?.text,
        content.imageMessage?.caption,
        content.videoMessage?.caption,
        content.documentMessage?.caption,
        content.buttonsMessage?.contentText,
        content.buttonsMessage?.headerText,
        content.listMessage?.description,
        content.templateMessage?.hydratedTemplate?.hydratedContentText,
        content.interactiveMessage?.body?.text,
        content.interactiveMessage?.header?.title
    ];
    return candidates.find((value) => typeof value === 'string' && value.length) || '';
}

function inspectTree(value, depth = 0, parentKey = '') {
    if (!value || typeof value !== 'object') return safeScalar(parentKey, value);
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return `[binary ${value.length} bytes]`;
    }
    if (depth >= 5) return '[max depth]';
    if (Array.isArray(value)) {
        return value.slice(0, 12).map((item) => inspectTree(item, depth + 1, parentKey));
    }

    const result = {};
    for (const [key, child] of Object.entries(value).slice(0, 55)) {
        if (SENSITIVE_KEYS.test(key)) {
            result[key] = '[redacted]';
        } else if (BINARY_KEYS.test(key)) {
            result[key] = Buffer.isBuffer(child) || child instanceof Uint8Array
                ? `[binary ${child.length} bytes]`
                : '[media omitted]';
        } else if (child && typeof child === 'object') {
            result[key] = inspectTree(child, depth + 1, key);
        } else {
            result[key] = safeScalar(key, child);
        }
    }
    return result;
}

function mediaSummary(content) {
    const mediaTypes = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'];
    const found = [];
    for (const type of mediaTypes) {
        const media = content?.[type];
        if (!media) continue;
        found.push([
            `Type: ${type}`,
            media.mimetype ? `MIME: ${media.mimetype}` : null,
            media.fileLength != null ? `Size: ${media.fileLength} bytes` : null,
            media.width ? `Dimensions: ${media.width}×${media.height || '?'}` : null,
            media.seconds != null ? `Duration: ${media.seconds}s` : null,
            media.ptt != null ? `Voice note: ${media.ptt}` : null,
            media.fileName ? `Filename: ${clip(media.fileName, 100)}` : null,
            media.caption ? `Caption: ${clip(media.caption, 180)}` : null,
            media.viewOnce ? 'View-once flag: true' : null,
            media.gifPlayback ? 'GIF playback: true' : null
        ].filter(Boolean).join(' | '));
    }
    return found;
}

function formatReport(quoted) {
    const raw = quoted?.raw || quoted;
    const key = raw?.key || quoted?.key || {};
    const original = raw?.message || quoted?.message || {};
    const { content, wrappers } = unwrapMessage(original);
    const typeKeys = Object.keys(content || {});
    const primaryType = typeKeys[0] || 'unknown';
    const contextInfo = content?.[primaryType]?.contextInfo
        || content?.extendedTextMessage?.contextInfo
        || content?.imageMessage?.contextInfo
        || content?.videoMessage?.contextInfo
        || content?.documentMessage?.contextInfo
        || null;

    const lines = [
        '[ MESSAGE ENVELOPE ]',
        `Message ID: ${key.id || 'unavailable'}`,
        `Chat JID: ${key.remoteJid || raw?.chat || 'unavailable'}`,
        `Sender JID: ${key.participant || quoted?.sender || 'unavailable'}`,
        `From bot/account: ${Boolean(key.fromMe)}`,
        `Timestamp: ${raw?.messageTimestamp || raw?.timestamp || 'unavailable'}`,
        `Wrapper chain: ${wrappers.length ? wrappers.join(' → ') : 'none'}`,
        `Top-level type(s): ${typeKeys.join(', ') || 'unknown'}`,
        `Primary type: ${primaryType}`,
        '',
        '[ CONTENT ]',
        `Text/caption: ${getText(content) ? clip(getText(content), MAX_TEXT) : '(no plain text found)'}`,
        `Mentions: ${contextInfo?.mentionedJid?.join(', ') || 'none'}`,
        `Quoted stanza: ${contextInfo?.stanzaId || 'none'}`,
        `Quoted participant: ${contextInfo?.participant || 'none'}`,
        `Forwarding score: ${contextInfo?.forwardingScore ?? 0}`,
        `Is forwarded: ${Boolean(contextInfo?.isForwarded)}`,
        `Expiration: ${content?.messageContextInfo?.messageAddOnDurationInSecs ?? content?.ephemeralMessage?.expiration ?? 'not exposed'}`,
        '',
        '[ MEDIA ]',
        ...(mediaSummary(content).length ? mediaSummary(content) : ['No standard media payload detected.']),
        '',
        '[ PROTO STRUCTURE ]',
        JSON.stringify(inspectTree(original), null, 2)
    ];

    return lines.join('\n');
}

function splitText(text, max = MAX_OUTPUT) {
    const chunks = [];
    let remaining = text;
    while (remaining.length > max) {
        let cut = remaining.lastIndexOf('\n', max);
        if (cut < Math.floor(max * 0.55)) cut = max;
        chunks.push(remaining.slice(0, cut));
        remaining = remaining.slice(cut).replace(/^\n+/, '');
    }
    if (remaining) chunks.push(remaining);
    return chunks;
}

export default {
    name: 'msginspect',
    aliases: ['inspectmsg', 'msginfo', 'mraw'],
    category: 'tools',
    description: 'Deeply inspect the WhatsApp structure of a replied message.',
    usage: '(reply to a message)',
    permission: 'public',
    cooldown: 5,

    async execute(sock, message) {
        if (!message.quoted) {
            throw new UsageError('Reply to the message you want to inspect, then send .msginspect.');
        }

        const report = formatReport(message.quoted);
        const chunks = splitText(box('WHATSAPP MESSAGE INSPECTOR', report.split('\n')));
        for (let index = 0; index < chunks.length; index++) {
            await message.reply(chunks[index]);
        }
    }
};
