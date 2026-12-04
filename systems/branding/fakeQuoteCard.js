// systems/branding/fakeQuoteCard.js
// Builds the short "info card" shown inside the FakeQ verified quote.
//
// The card is a quoted image message: a tiny thumbnail (sender's profile picture, or one of the
// bot's own thumbs when there is none) plus a 3 line caption:
//     @Name
//     <message type> | <private or group chat>
//     Rank: <rank>
// Formal wording, no emojis. It is only data inside `contextInfo.quotedMessage`. Nothing here
// sets `mentionedJid`, so the "@Name" is plain text and never notifies anyone.

import { getContentType, jidNormalizedUser } from 'baileys';
import config from '../../config/config.js';
import { prepareThumb, jpegSize } from './thumbPrep.js';

const PIC_TTL_MS = 60 * 60 * 1000;
const PIC_MAX = 200;
const PIC_MAX_BYTES = 600 * 1024; // the full-size profile picture is ~640 px
const PIC_TIMEOUT_MS = 2000;
const NAME_MAX = 24;

const picCache = new Map(); // jid -> { buf: Buffer|null, at }

const isJpeg = (buf) => Buffer.isBuffer(buf) && buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8;

// Sharp square thumbnail; the original if processing fails.
const prepCache = new WeakMap(); // source buffer -> prepared result (default thumbs are reused)
const prep = (buf) => {
    if (!buf) return buf;
    let out = prepCache.get(buf);
    if (!out) {
        out = prepareThumb(buf);
        prepCache.set(buf, out);
    }
    return out;
};

// ---------- incoming message type ----------
const TYPE_LABELS = {
    conversation: 'Text message',
    extendedTextMessage: 'Text message',
    imageMessage: 'Image',
    videoMessage: 'Video',
    ptvMessage: 'Video note',
    audioMessage: 'Audio',
    stickerMessage: 'Sticker',
    documentMessage: 'Document',
    documentWithCaptionMessage: 'Document',
    locationMessage: 'Location',
    liveLocationMessage: 'Live location',
    contactMessage: 'Contact',
    contactsArrayMessage: 'Contacts',
    pollCreationMessage: 'Poll',
    pollCreationMessageV2: 'Poll',
    pollCreationMessageV3: 'Poll',
    pollUpdateMessage: 'Poll vote',
    buttonsResponseMessage: 'Button response',
    listResponseMessage: 'List response',
    templateButtonReplyMessage: 'Button response',
    interactiveResponseMessage: 'Button response',
    productMessage: 'Product',
    orderMessage: 'Order',
    eventMessage: 'Event',
    groupInviteMessage: 'Group invite'
};

const unwrap = (m) => {
    let cur = m;
    for (let i = 0; i < 5 && cur; i++) {
        const inner =
            cur.ephemeralMessage?.message ||
            cur.viewOnceMessage?.message ||
            cur.viewOnceMessageV2?.message ||
            cur.viewOnceMessageV2Extension?.message ||
            cur.documentWithCaptionMessage?.message ||
            cur.editedMessage?.message;
        if (!inner) break;
        cur = inner;
    }
    return cur;
};

/** Short label for the type of a raw incoming message ("Image", "Voice note", ...). */
export const describeMessage = (rawMessage) => {
    const content = unwrap(rawMessage);
    if (!content || typeof content !== 'object') return 'Message';
    let type;
    try {
        type = getContentType(content);
    } catch {
        type = Object.keys(content)[0];
    }
    if (type === 'audioMessage') return content.audioMessage?.ptt ? 'Voice note' : 'Audio';
    if (type === 'videoMessage' && content.videoMessage?.gifPlayback) return 'GIF';
    if (type === 'stickerMessage' && content.stickerMessage?.isAnimated) return 'Animated sticker';
    const viewOnce = Boolean(
        rawMessage?.viewOnceMessage || rawMessage?.viewOnceMessageV2 || rawMessage?.viewOnceMessageV2Extension
    );
    const label = TYPE_LABELS[type] || 'Message';
    return viewOnce ? `View once ${label.toLowerCase()}` : label;
};

// ---------- sender ----------
const clean = (s) =>
    String(s || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/@/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, NAME_MAX);

const senderJid = (raw) => {
    const key = raw?.key || {};
    const isGroup = String(key.remoteJid || '').endsWith('@g.us');
    return isGroup ? key.participant || key.participantAlt || '' : key.remoteJid || '';
};

const numberOf = (jid) => (jid && !String(jid).endsWith('@lid') ? String(jid).split('@')[0].split(':')[0] : '');

const rankLabel = async (raw) => {
    try {
        const key = raw.key || {};
        const isGroup = String(key.remoteJid || '').endsWith('@g.us');
        const pnJid = isGroup ? key.participantAlt || key.participant : key.remoteJidAlt || key.remoteJid;
        const lidJid = [key.participant, key.remoteJid, key.participantAlt, key.remoteJidAlt].find((j) =>
            String(j || '').endsWith('@lid')
        );
        const { resolveRank } = await import('../permissions/resolveRank.js');
        const rank = resolveRank({
            senderNumber: numberOf(pnJid),
            senderLid: lidJid ? String(lidJid).split('@')[0] : '',
            fromMe: Boolean(key.fromMe)
        });
        return rank?.label || '';
    } catch {
        return '';
    }
};

const displayName = async (raw) => {
    let name = clean(raw?.pushName);
    if (!name) {
        try {
            const { getUser } = await import('../users/userStore.js');
            const jid = senderJid(raw);
            const user = getUser({ number: numberOf(jid), lid: String(jid).endsWith('@lid') ? jid.split('@')[0] : '' });
            name = clean(user?.name);
        } catch {
            /* ignore */
        }
    }
    // Never a raw number or LID: an unknown person is shown as "User".
    return name || 'User';
};

// ---------- thumbnail ----------
// One picture variant ('image' = full size, 'preview' = 96 px) as a JPEG buffer, or null.
const fetchVariant = async (sock, jid, variant) => {
    try {
        const url = await Promise.race([
            sock.profilePictureUrl(jid, variant),
            new Promise((_, reject) => setTimeout(() => reject(new Error('pp_timeout')), PIC_TIMEOUT_MS).unref?.())
        ]);
        if (!url) return null;
        const res = await fetch(url, { signal: AbortSignal.timeout(PIC_TIMEOUT_MS) });
        if (!res.ok) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        return buf.length && buf.length <= PIC_MAX_BYTES && isJpeg(buf) ? buf : null;
    } catch {
        return null;
    }
};

// Both variants are requested at once (total wait stays about 2 s); the full-size one gives a much
// sharper result, the 96 px preview is the fallback.
const fetchPicture = async (sock, jid) => {
    const [full, small] = await Promise.all([fetchVariant(sock, jid, 'image'), fetchVariant(sock, jid, 'preview')]);
    const src = full || small;
    return src ? prep(src) : null;
};

const profileThumb = async (sock, jid) => {
    if (!jid || typeof sock?.profilePictureUrl !== 'function') return null;
    const id = jidNormalizedUser(jid);
    const hit = picCache.get(id);
    if (hit && Date.now() - hit.at < PIC_TTL_MS) return hit.buf;
    let buf = null;
    try {
        buf = await fetchPicture(sock, id);
    } catch {
        buf = null; // no picture, hidden by privacy, or slow: use the default image
    }
    if (picCache.size >= PIC_MAX) picCache.delete(picCache.keys().next().value);
    picCache.set(id, { buf, at: Date.now() });
    return buf;
};

const defaultThumb = async () => {
    try {
        const { randomThumb } = await import('./thumbnailCard.js');
        for (let i = 0; i < 6; i++) {
            const buf = randomThumb();
            if (isJpeg(buf)) return prep(buf);
        }
    } catch {
        /* ignore */
    }
    return null;
};

/**
 * Card for a command message. `raw` is the incoming WhatsApp message (the `quoted` option of the send).
 * Returns { caption, thumb } or null when nothing sensible can be built. Never throws.
 */
export const buildCard = async (sock, raw) => {
    try {
        if (!raw?.key || !raw.message) return null;
        const isGroup = String(raw.key.remoteJid || '').endsWith('@g.us');
        const [name, rank, pic] = await Promise.all([
            displayName(raw),
            rankLabel(raw),
            profileThumb(sock, senderJid(raw))
        ]);
        const thumb = pic || (await defaultThumb());
        const lines = [`@${name}`, `${describeMessage(raw.message)} | ${isGroup ? 'Group chat' : 'Private chat'}`];
        if (rank) lines.push(`Rank: ${rank}`);
        return { caption: lines.join('\n'), thumb };
    } catch {
        return null;
    }
};

const isGroupJid = (jid) => String(jid || '').endsWith('@g.us');
const isSkippedJid = (jid) => /@newsletter$|^status@broadcast$/.test(String(jid || ''));

/**
 * Card for a message the bot sends on its own (no command message to quote): XP notices,
 * welcome messages, alerts. The person shown is the notification's target: the first mentioned
 * user, or the other side of a private chat. Without a target the card is a neutral bot card.
 * Never shows a raw number. Returns { caption, thumb }; never throws.
 */
export const buildAutoCard = async (sock, chatJid, content = {}) => {
    try {
        const group = isGroupJid(chatJid);
        const mentioned = Array.isArray(content?.mentions) ? content.mentions.find((j) => typeof j === 'string') : null;
        const target = mentioned || (!group && !isSkippedJid(chatJid) ? chatJid : null);
        const where = group ? 'Group chat' : 'Private chat';
        if (!target) {
            return { caption: `${config.bot.name}\nAutomatic notification | ${where}`, thumb: await defaultThumb() };
        }
        const raw = { key: { remoteJid: group ? chatJid : target, participant: group ? target : undefined }, message: {} };
        const [name, rank, pic] = await Promise.all([displayName(raw), rankLabel(raw), profileThumb(sock, target)]);
        const lines = [`@${name}`, `Automatic notification | ${where}`];
        if (rank) lines.push(`Rank: ${rank}`);
        return { caption: lines.join('\n'), thumb: pic || (await defaultThumb()) };
    } catch {
        return null;
    }
};

/**
 * Card for a relayed message (menus, buttons, carousels, sound stickers). When it was built with a
 * `quoted` option its contextInfo still holds the command message: the card is made from that.
 * Otherwise it is an automatic card.
 */
export const buildRelayCard = async (sock, chatJid, ctx) => {
    try {
        if (ctx?.stanzaId && ctx.quotedMessage) {
            const group = isGroupJid(chatJid);
            const raw = {
                key: { remoteJid: chatJid, id: ctx.stanzaId, fromMe: false, ...(group ? { participant: ctx.participant } : {}) },
                message: ctx.quotedMessage
            };
            const c = await buildCard(sock, raw);
            if (c) return c;
        }
    } catch {
        /* fall through */
    }
    return buildAutoCard(sock, chatJid, {});
};

/** Quoted message proto for a card: a small image preview when there is a thumbnail, else plain text. */
export const cardQuotedMessage = (card) => {
    if (!card) return null;
    if (card.thumb) {
        const size = jpegSize(card.thumb) || [96, 96];
        return {
            imageMessage: {
                mimetype: 'image/jpeg',
                caption: card.caption,
                jpegThumbnail: card.thumb,
                width: size[0],
                height: size[1]
            }
        };
    }
    return { conversation: card.caption };
};

export const _clearCache = () => picCache.clear();
