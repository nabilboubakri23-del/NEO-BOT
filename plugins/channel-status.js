// plugins/channel-status.js
// نشر حالات قنوات واتساب (نص / صورة / فيديو / GIF / صوت) — ملف مستقل بالكامل

import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import * as Baileys from 'baileys'
import { child } from '../core/logger.js'
import { downloadMedia, findMedia } from '../utils/media.js'
import config from '../config/config.js'

const {
    proto,
    generateWAMessage,
    generateWAMessageFromContent,
    normalizeMessageContent,
    getBinaryNodeChild,
    getBinaryNodeChildren,
    DEFAULT_CONNECTION_CONFIG = {}
} = Baileys

const encodeNewsletterMsg = Baileys.encodeNewsletterMessage || ((msg) => proto.Message.encode(msg).finish())
const isNewsletterJid = Baileys.isJidNewsletter || ((jid) => typeof jid === 'string' && jid.endsWith('@newsletter'))
const genMsgId = Baileys.generateMessageIDV2 || Baileys.generateMessageID || (() => '3EB0' + crypto.randomBytes(9).toString('hex').toUpperCase())
const SERVER_ACK_STATUS = Baileys.WAMessageStatus?.SERVER_ACK ?? 2
const NEWSLETTER_STATUS_TYPE = proto.StatusAttribution?.Type?.NEWSLETTER_STATUS ?? 9

const NEWSLETTER_MEDIA_PATH_MAP = {
    image: '/newsletter/newsletter-image',
    video: '/newsletter/newsletter-video',
    gif: '/newsletter/newsletter-video',
    audio: '/newsletter/newsletter-audio',
    ptt: '/newsletter/newsletter-audio',
    document: '/newsletter/newsletter-document',
    sticker: '/newsletter/newsletter-image',
    'thumbnail-link': '/newsletter/newsletter-thumbnail-link'
}

const noop = () => {}
const fallbackLogger = {
    level: 'silent',
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => fallbackLogger
}

const safeLogger = typeof DEFAULT_CONNECTION_CONFIG?.logger?.child === 'function'
    ? DEFAULT_CONNECTION_CONFIG.logger
    : child('channel-status')

// ==========================================
// 1. جلب القنوات التي يكون البوت أدمن/مالك فيها
// ==========================================
async function getAdminChannels(conn) {
    const res = await conn.query({
        tag: 'iq',
        attrs: { type: 'get', xmlns: 'w:mex', to: 's.whatsapp.net' },
        content: [{
            tag: 'query',
            attrs: { query_id: '6388546374527196' },
            content: Buffer.from(JSON.stringify({ variables: {} }))
        }]
    })

    const raw = getBinaryNodeChild(res, 'result')?.content?.toString()
    const parsed = JSON.parse(raw || '{}')
    const list = parsed?.data?.xwa2_newsletter_subscribed || []
    if (!Array.isArray(list)) return []

    return list
        .filter((c) => ['ADMIN', 'OWNER'].includes(String(c?.viewer_metadata?.role || '').toUpperCase()))
        .map((c) => ({
            id: c.id,
            name: c.thread_metadata?.name?.text || c.id,
            role: c.viewer_metadata?.role || 'ADMIN'
        }))
}

// ==========================================
// 2. رفع ميديا القنوات مباشرة لسيرفر واتساب للحصول على media_id (handle)
// ==========================================
async function getMediaConn(sock, forceRefresh = false) {
    if (typeof sock.refreshMediaConn === 'function') {
        return sock.refreshMediaConn(forceRefresh)
    }
    const res = await sock.query({
        tag: 'iq',
        attrs: { type: 'set', xmlns: 'w:m', to: 's.whatsapp.net' },
        content: [{ tag: 'media_conn', attrs: {} }]
    })
    const mc = getBinaryNodeChild(res, 'media_conn')
    const hosts = (getBinaryNodeChildren ? getBinaryNodeChildren(mc, 'host') : [])
        .map((h) => ({ hostname: h.attrs?.hostname }))
        .filter((h) => h.hostname)
    return {
        auth: mc?.attrs?.auth,
        hosts
    }
}

function postRawFile(url, fileInput, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
        const isBuffer = Buffer.isBuffer(fileInput)
        let contentLength
        if (isBuffer) {
            contentLength = fileInput.length
        } else if (typeof fileInput === 'string') {
            try { contentLength = fs.statSync(fileInput).size } catch {}
        }

        const headers = {
            'Content-Type': 'application/octet-stream',
            Origin: 'https://web.whatsapp.com',
            ...(contentLength !== undefined ? { 'Content-Length': contentLength } : {})
        }

        const req = https.request(url, { method: 'POST', headers, timeout: timeoutMs }, (res) => {
            const chunks = []
            res.on('data', (chunk) => chunks.push(chunk))
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8')
                try {
                    resolve(JSON.parse(body))
                } catch {
                    resolve(undefined)
                }
            })
        })

        req.on('timeout', () => req.destroy(new Error('انتهى وقت رفع الميديا للسيرفر')))
        req.on('error', reject)

        if (isBuffer) {
            req.end(fileInput)
        } else if (typeof fileInput === 'string') {
            const stream = fs.createReadStream(fileInput)
            stream.on('error', (err) => req.destroy(err))
            stream.pipe(req)
        } else if (fileInput && typeof fileInput.pipe === 'function') {
            fileInput.on('error', (err) => req.destroy(err))
            fileInput.pipe(req)
        } else {
            req.destroy(new Error('تنسيق ملف الميديا غير مدعوم للرفع'))
        }
    })
}

async function uploadNewsletterMedia(sock, fileInput, { mediaType, fileEncSha256B64, timeoutMs }) {
    const mediaPath = NEWSLETTER_MEDIA_PATH_MAP[mediaType]
    if (!mediaPath) throw new Error(`نوع الميديا غير مدعوم للقنوات: ${mediaType}`)

    const token = encodeURIComponent(
        String(fileEncSha256B64 || '').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    )

    let uploadInfo = await getMediaConn(sock, false)
    const hosts = uploadInfo?.hosts || []
    let refreshed = false
    let lastErr

    for (const { hostname } of hosts) {
        if (!/^(?:[a-z0-9-]+\.)*whatsapp\.net$/i.test(hostname || '')) {
            lastErr = new Error('رفض خادم رفع وسائط غير موثوق به من استجابة واتساب')
            continue
        }
        try {
            const auth = encodeURIComponent(uploadInfo.auth)
            const url = `https://${hostname}${mediaPath}/${token}?auth=${auth}&token=${token}&server_thumb_gen=1`
            const result = await postRawFile(url, fileInput, timeoutMs || 45000)

            if (result?.url || result?.direct_path || result?.handle) {
                return {
                    mediaUrl: result.url,
                    directPath: result.direct_path,
                    handle: result.handle ?? result.media_id ?? result.mediaId ?? result.fbid,
                    meta_hmac: result.meta_hmac,
                    fbid: result.fbid,
                    ts: result.ts
                }
            }
            lastErr = new Error(`رد غير متوقع من السيرفر: ${JSON.stringify(result)}`)
            if (!refreshed) {
                uploadInfo = await getMediaConn(sock, true)
                refreshed = true
            }
        } catch (err) {
            lastErr = err
        }
    }

    throw lastErr || new Error('فشل رفع الميديا على جميع سيرفرات واتساب')
}

// ==========================================
// 3. دالة إرسال حالة القناة
// ==========================================
function getStatusMediaType(message) {
    const content = normalizeMessageContent ? normalizeMessageContent(message) : message
    if (content?.imageMessage) return 'image'
    if (content?.videoMessage) return content.videoMessage.gifPlayback ? 'gif' : 'video'
    if (content?.audioMessage) return 'audio'
    return undefined
}

function waitForStatusServerId(sock, { jid, messageId, timeoutMs = 8000 }) {
    let settle
    const promise = new Promise((resolve) => {
        let done = false
        const finish = (value) => {
            if (done) return
            done = true
            clearTimeout(timer)
            sock.ws?.off?.('CB:status', onStatus)
            resolve(value)
        }
        const onStatus = (node) => {
            if (node?.tag !== 'status') return
            const attrs = node.attrs || {}
            if (jid && attrs.from && attrs.from !== jid) return
            if (messageId && attrs.id && attrs.id !== messageId) return
            const sid = attrs.server_id !== undefined ? Number(attrs.server_id) : undefined
            if (Number.isFinite(sid)) finish(sid)
        }
        const timer = setTimeout(() => finish(undefined), timeoutMs)
        sock.ws?.on?.('CB:status', onStatus)
        settle = finish
    })
    promise.cancel = () => settle?.(undefined)
    return promise
}

async function sendNewsletterStatus(sock, jid, content, options = {}) {
    if (!isNewsletterJid(jid)) throw new TypeError('المعرف ليس لقناة واتساب (@newsletter)')
    const userJid = sock.authState?.creds?.me?.id || sock.user?.id
    if (!userJid) throw new Error('البوت غير متصل بشكل صحيح')

    let uploadedMediaHandle
    const upload = async (filePath, uploadOpts) => {
        const result = await uploadNewsletterMedia(sock, filePath, uploadOpts)
        if (result?.handle) uploadedMediaHandle = result.handle
        return result
    }

    const contentWithAttr = {
        ...content,
        contextInfo: {
            statusAttributions: [{ type: NEWSLETTER_STATUS_TYPE }],
            featureEligibilities: { canBeReshared: true },
            ...(content?.contextInfo || {})
        }
    }

    const messageId = options.messageId || genMsgId(userJid)
    const fullMsg = await generateWAMessage(jid, contentWithAttr, {
        logger: safeLogger,
        userJid,
        upload,
        mediaCache: DEFAULT_CONNECTION_CONFIG.mediaCache,
        options: DEFAULT_CONNECTION_CONFIG.options,
        messageId
    })

    const mediaType = getStatusMediaType(fullMsg.message)
    if (mediaType && !uploadedMediaHandle) {
        throw new Error('فشل الحصول على معرف رفع الميديا (media_id) من سيرفر القنوات')
    }

    const attrs = {
        to: jid,
        id: fullMsg.key.id,
        type: mediaType ? 'media' : 'text'
    }
    if (mediaType) attrs.media_id = String(uploadedMediaHandle)

    const node = {
        tag: 'status',
        attrs,
        content: [{
            tag: 'plaintext',
            attrs: mediaType ? { mediatype: mediaType } : {},
            content: encodeNewsletterMsg(fullMsg.message)
        }]
    }

    const echoPromise = waitForStatusServerId(sock, {
        jid,
        messageId: fullMsg.key.id,
        timeoutMs: options.serverIdTimeoutMs ?? 8000
    })

    const ackPromise = sock.waitForMessage(fullMsg.key.id, options.ackTimeoutMs ?? 20000)

    let response
    try {
        await sock.sendNode(node)
        response = await ackPromise
    } catch (err) {
        echoPromise.cancel()
        throw err
    }

    if (!response) {
        echoPromise.cancel()
        throw new Error('انتهى وقت انتظار رد سيرفر واتساب (ACK Timeout)')
    }

    const ackAttrs = response.attrs || {}
    if (ackAttrs.error) {
        echoPromise.cancel()
        const code = String(ackAttrs.error)
        const hint = ['401', '403', 'not-authorized', 'forbidden'].includes(code)
            ? ' — تأكد أن البوت أدمن وأن القناة تدعم حالات القنوات'
            : ''
        throw new Error(`رفض واتساب النشر (${code})${hint}`)
    }

    const echoedServerId = await echoPromise
    const ackServerId = ackAttrs.server_id !== undefined ? Number(ackAttrs.server_id) : undefined
    const serverId = Number.isFinite(ackServerId) ? ackServerId : echoedServerId

    fullMsg.status = SERVER_ACK_STATUS
    fullMsg.newsletterStatusServerId = serverId
    return { fullMsg, serverId, ack: ackAttrs }
}

const SESSION_TTL_MS = 5 * 60 * 1000;
const CHANNELS_PER_PAGE = 8;
const MAX_STATUS_TEXT = 4000;
const pendingSessions = new Map();
const latestUserToken = new Map();

function userSessionKey(chat, sender) {
    return `${chat}:${sender}`;
}

function createSession({ chat, sender, channels, payload, mediaLabel }) {
    const token = crypto.randomBytes(8).toString('hex');
    const userKey = userSessionKey(chat, sender);
    const previousToken = latestUserToken.get(userKey);
    const previous = previousToken ? pendingSessions.get(previousToken) : null;
    if (previous?.timer) clearTimeout(previous.timer);
    if (previousToken) pendingSessions.delete(previousToken);

    const timer = setTimeout(() => {
        pendingSessions.delete(token);
        if (latestUserToken.get(userKey) === token) latestUserToken.delete(userKey);
    }, SESSION_TTL_MS);
    timer.unref?.();

    const session = { token, chat, sender, channels, payload, mediaLabel, busy: false, timer };
    pendingSessions.set(token, session);
    latestUserToken.set(userKey, token);
    return session;
}

function clearSession(session) {
    if (!session) return;
    clearTimeout(session.timer);
    pendingSessions.delete(session.token);
    const userKey = userSessionKey(session.chat, session.sender);
    if (latestUserToken.get(userKey) === session.token) latestUserToken.delete(userKey);
}

function pageCount(session) {
    return Math.max(1, Math.ceil(session.channels.length / CHANNELS_PER_PAGE));
}

async function sendChannelPicker(sock, message, session, prefix, page = 0) {
    const pages = pageCount(session);
    if (!Number.isInteger(page) || page < 0 || page >= pages) {
        return message.reply(`❌ رقم الصفحة غير صحيح. أرسل ${prefix}channelstatus لبدء الاختيار من جديد.`);
    }

    const start = page * CHANNELS_PER_PAGE;
    const visible = session.channels.slice(start, start + CHANNELS_PER_PAGE);
    const rows = visible.map((channel, offset) => {
        const index = start + offset;
        return {
            header: channel.role === 'OWNER' ? 'مالك القناة' : 'مشرف القناة',
            title: String(channel.name || channel.id).slice(0, 40),
            description: channel.id,
            id: `${prefix}channelstatus --pub ${session.token} ${index}`
        };
    });
    if (page > 0) {
        rows.push({ title: '⬅️ الصفحة السابقة', description: `${page}/${pages}`, id: `${prefix}channelstatus --page ${session.token} ${page - 1}` });
    }
    if (page + 1 < pages) {
        rows.push({ title: '➡️ الصفحة التالية', description: `${page + 2}/${pages}`, id: `${prefix}channelstatus --page ${session.token} ${page + 1}` });
    }

    const listText = visible.map((channel, offset) => `${start + offset + 1}. *${channel.name}* (${channel.role === 'OWNER' ? 'مالك' : 'مشرف'})`).join('\n');
    const bodyText = `📢 *اختر القناة لنشر الحالة عليها*\n\n• *النوع:* ${session.mediaLabel}\n• *الصفحة:* ${page + 1}/${pages}\n\n${listText}\n\n_اضغط على زر القناة، أو أرسل ${prefix}channelstatus رقم القناة. تنتهي الجلسة خلال 5 دقائق._`;

    try {
        const nativeFlowButtons = session.channels.length <= 3 && pages === 1
            ? session.channels.map((channel, index) => ({
                name: 'quick_reply',
                buttonParamsJson: JSON.stringify({
                    display_text: `📢 ${String(channel.name).slice(0, 22)}`,
                    id: `${prefix}channelstatus --pub ${session.token} ${index}`
                })
            }))
            : [{
                name: 'single_select',
                buttonParamsJson: JSON.stringify({
                    title: '📢 اختر القناة',
                    sections: [{ title: `قنوات البوت (${page + 1}/${pages})`, rows }]
                })
            }];

        const outgoing = generateWAMessageFromContent(message.chat, {
            viewOnceMessage: {
                message: {
                    messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
                    interactiveMessage: proto.Message.InteractiveMessage.create({
                        header: proto.Message.InteractiveMessage.Header.create({ title: 'نشر حالة قناة', hasMediaAttachment: false }),
                        body: proto.Message.InteractiveMessage.Body.create({ text: bodyText }),
                        footer: proto.Message.InteractiveMessage.Footer.create({ text: 'Channel Status Publisher' }),
                        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({ buttons: nativeFlowButtons })
                    })
                }
            }
        }, { quoted: message.raw });

        await sock.relayMessage(message.chat, outgoing.message, {
            messageId: outgoing.key.id,
            additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }]
        });
    } catch (error) {
        log.warn({ error: error?.message }, 'Interactive channel selector failed; using text fallback.');
        await message.reply(`${bodyText}\n\n${visible.map((channel, offset) => `${prefix}channelstatus ${start + offset + 1} — ${channel.name}`).join('\n')}\n${page + 1 < pages ? `${prefix}channelstatus --page ${session.token} ${page + 1} — الصفحة التالية\n` : ''}${prefix}channelstatus cancel — إلغاء`);
    }
}

async function publishToChannel(sock, message, session, channelIndex) {
    const channel = session.channels[channelIndex];
    if (!channel) return message.reply('❌ رقم القناة غير صحيح.');
    if (session.busy) return;
    session.busy = true;

    // Consume the confirmation token before sending; an ambiguous timeout must not
    // allow the same selection to accidentally publish twice.
    clearSession(session);
    await message.react('⏳').catch(() => {});

    try {
        const { serverId, fullMsg } = await sendNewsletterStatus(sock, channel.id, session.payload);
        await message.react('✅').catch(() => {});
        if (serverId !== undefined) {
            return message.reply(`✅ *تم نشر الحالة في القناة بنجاح*\n\n• *القناة:* ${channel.name}\n• *النوع:* ${session.mediaLabel}\n• *معرف الحالة:* ${serverId}`);
        }
        return message.reply(`⚠️ أُرسل طلب النشر إلى واتساب، لكن لم يصل معرف الحالة.\n\n• *القناة:* ${channel.name}\n• *النوع:* ${session.mediaLabel}\n• *معرف الرسالة:* ${fullMsg?.key?.id || '-'}\n\nإذا لم تظهر الحالة في القناة، فقد لا تكون ميزة حالات القنوات متاحة لهذه القناة بعد.`);
    } catch (error) {
        log.error({ error: error?.message, channel: channel.id }, 'Channel status publish failed.');
        await message.react('❌').catch(() => {});
        return message.reply(`❌ *فشل نشر الحالة في ${channel.name}:*\n${error?.message || 'خطأ غير معروف'}\n\nأعد إرسال الأمر لإنشاء جلسة جديدة. إذا انتهى انتظار رد واتساب، فتحقق أولاً من القناة لاحتمال أن يكون النشر قد تم.`);
    }
}

const command = {
    name: 'channelstatus',
    aliases: ['cstatus'],
    category: 'owner',
    description: 'نشر حالة نصية أو صورة أو فيديو أو صوت في قناة يديرها البوت.',
    usage: '[النص أو ردّ على صورة/فيديو/صوت]، ثم اختيار القناة',
    permission: 'owner',
    cooldown: 5,

    async execute(sock, message, args, ctx) {
        const rawArgs = String(ctx.argsText || '').trim();
        const pubMatch = rawArgs.match(/^--pub\s+([a-f0-9]+)\s+(\d+)$/i);
        if (pubMatch) {
            const session = pendingSessions.get(pubMatch[1]);
            if (!session) return message.reply('⌛ انتهت صلاحية الاختيار؛ أرسل الأمر من جديد.');
            if (session.sender !== message.sender || session.chat !== message.chat) return message.reply('⚠️ هذا الاختيار خاص بمن بدأه وفي هذه المحادثة فقط.');
            return publishToChannel(sock, message, session, Number(pubMatch[2]));
        }

        const pageMatch = rawArgs.match(/^--page\s+([a-f0-9]+)\s+(\d+)$/i);
        if (pageMatch) {
            const session = pendingSessions.get(pageMatch[1]);
            if (!session) return message.reply('⌛ انتهت صلاحية الاختيار؛ أرسل الأمر من جديد.');
            if (session.sender !== message.sender || session.chat !== message.chat) return message.reply('⚠️ هذا الاختيار خاص بمن بدأه وفي هذه المحادثة فقط.');
            return sendChannelPicker(sock, message, session, ctx.prefix, Number(pageMatch[2]));
        }

        const selectionToken = latestUserToken.get(userSessionKey(message.chat, message.sender));
        const activeSession = selectionToken ? pendingSessions.get(selectionToken) : null;
        const firstArg = String(args[0] || '').trim().toLowerCase();
        if (activeSession && (firstArg === 'cancel' || firstArg === 'إلغاء' || firstArg === 'الغاء')) {
            clearSession(activeSession);
            return message.reply('تم إلغاء نشر الحالة.');
        }
        if (/^\d+$/.test(firstArg) && args.length === 1) {
            if (!activeSession) return message.reply('⌛ لا يوجد اختيار قناة نشط. أرسل أمر النشر من جديد.');
            return publishToChannel(sock, message, activeSession, Number(firstArg) - 1);
        }

        const media = findMedia(message, ['image', 'video', 'audio']);
        const textParts = [...args];
        if (ctx.body) textParts.push(String(ctx.body));
        let statusText = textParts.join(' ').trim();
        if (!media && !statusText && message.quoted?.text) statusText = message.quoted.text.trim();

        if (!media && !statusText) {
            return message.reply(`📢 *نشر حالة في قناة واتساب*\n\n• نص: ${ctx.prefix}channelstatus اكتب الحالة\n• صورة/فيديو/صوت: أرسل الأمر رداً على الوسائط، ويمكنك إضافة وصف\n\nسيعرض لك البوت القنوات التي يملك فيها صلاحية الإدارة. الاختيار النهائي ينشر الحالة.`);
        }
        if (statusText.length > MAX_STATUS_TEXT) return message.reply(`❌ النص طويل جداً؛ الحد الأقصى ${MAX_STATUS_TEXT} حرفاً.`);

        await message.react('🔍').catch(() => {});
        try {
            const channels = await getAdminChannels(sock);
            if (!channels.length) {
                await message.react('❌').catch(() => {});
                return message.reply('❌ لم أجد قناة يكون البوت فيها مالكاً أو مشرفاً.');
            }

            let payload;
            let mediaLabel;
            if (media) {
                const buffer = await downloadMedia(sock, media);
                if (!buffer?.length) throw new Error('تعذر تنزيل الوسائط.');
                if (media.kind === 'image') {
                    payload = { image: buffer, caption: statusText };
                    mediaLabel = 'صورة';
                } else if (media.kind === 'video') {
                    const normalized = normalizeMessageContent ? normalizeMessageContent(media.message) : media.message;
                    const isGif = Boolean(normalized?.videoMessage?.gifPlayback);
                    payload = { video: buffer, caption: statusText, ...(isGif ? { gifPlayback: true } : {}) };
                    mediaLabel = isGif ? 'GIF' : 'فيديو';
                } else {
                    payload = { audio: buffer, mimetype: media.mimetype || 'audio/mp4' };
                    mediaLabel = 'صوت';
                }
            } else {
                payload = { text: statusText };
                mediaLabel = 'نص';
            }

            const session = createSession({ chat: message.chat, sender: message.sender, channels, payload, mediaLabel });
            await message.react('📢').catch(() => {});
            return sendChannelPicker(sock, message, session, ctx.prefix, 0);
        } catch (error) {
            log.error({ error: error?.message }, 'Could not prepare channel status.');
            await message.react('❌').catch(() => {});
            return message.reply(`❌ تعذر تجهيز الحالة: ${error?.message || 'خطأ غير معروف'}`);
        }
    }
};

export default {
    name: 'channel-status',
    version: config.bot.version,
    author: 'NEO BOT',
    description: 'Owner-only publishing of text, image, video and audio statuses to WhatsApp channels.',
    commands: [command]
};
