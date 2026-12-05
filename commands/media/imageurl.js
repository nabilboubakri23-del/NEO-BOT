import config from '../../config/config.js';
import { sendButtons } from '../../systems/menus/interactiveMenu.js';
import { downloadMedia, findMedia, MAX_MEDIA_BYTES } from '../../utils/media.js';
import { UserError, UsageError } from '../../utils/errors.js';
import { personKey, senderOf } from '../../utils/targets.js';

const CATBOX_API = 'https://catbox.moe/user/api.php';
const MAX_RESPONSE_BYTES = 2048;
const MAX_CONCURRENT_UPLOADS = 2;
const pending = new Set();

const readSmallResponse = async (response) => {
    const declaredLength = Number(response.headers?.get?.('content-length') || 0);
    if (declaredLength > MAX_RESPONSE_BYTES) throw new UserError('استجابة غير صالحة من خدمة الرفع.');
    if (!response.body?.getReader) {
        const text = String(await response.text());
        if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw new UserError('استجابة غير صالحة من خدمة الرفع.');
        return text.trim();
    }

    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_RESPONSE_BYTES) {
                await reader.cancel().catch(() => {});
                throw new UserError('استجابة غير صالحة من خدمة الرفع.');
            }
            chunks.push(Buffer.from(value));
        }
    } catch (error) {
        if (error?.expose) throw error;
        throw new UserError('تعذر قراءة نتيجة الرفع. حاول لاحقاً. / Could not read the upload result.');
    } finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8').trim();
};

const FORMATS = Object.freeze({
    'image/jpeg': { kind: 'image', extension: 'jpg', contentType: 'image/jpeg' },
    'image/png': { kind: 'image', extension: 'png', contentType: 'image/png' },
    'image/webp': { kind: 'image', extension: 'webp', contentType: 'image/webp' },
    'image/gif': { kind: 'image', extension: 'gif', contentType: 'image/gif' },
    'image/avif': { kind: 'image', extension: 'avif', contentType: 'image/avif' },
    'video/mp4': { kind: 'video', extension: 'mp4', contentType: 'video/mp4' },
    'video/webm': { kind: 'video', extension: 'webm', contentType: 'video/webm' },
    'video/3gpp': { kind: 'video', extension: '3gp', contentType: 'video/3gpp' },
    'video/quicktime': { kind: 'video', extension: 'mov', contentType: 'video/quicktime' },
    'audio/ogg': { kind: 'audio', extension: 'ogg', contentType: 'audio/ogg' },
    'audio/mpeg': { kind: 'audio', extension: 'mp3', contentType: 'audio/mpeg' },
    'audio/mp4': { kind: 'audio', extension: 'm4a', contentType: 'audio/mp4' },
    'audio/aac': { kind: 'audio', extension: 'aac', contentType: 'audio/aac' },
    'audio/wav': { kind: 'audio', extension: 'wav', contentType: 'audio/wav' },
    'audio/amr': { kind: 'audio', extension: 'amr', contentType: 'audio/amr' }
});

const DEFAULT_FORMATS = Object.freeze({
    image: { extension: 'jpg', contentType: 'image/jpeg' },
    video: { extension: 'mp4', contentType: 'video/mp4' },
    audio: { extension: 'ogg', contentType: 'audio/ogg' },
    sticker: { extension: 'webp', contentType: 'image/webp' }
});

const fileFormat = (media) => {
    const mime = String(media.mimetype || '').split(';', 1)[0].trim().toLowerCase();
    if (!mime || mime === 'application/octet-stream') return DEFAULT_FORMATS[media.kind];
    const format = FORMATS[mime];
    const isWebpSticker = media.kind === 'sticker' && mime === 'image/webp';
    if (!format || (format.kind !== media.kind && !isWebpSticker)) {
        throw new UserError('صيغة هذا المرفق غير مدعومة للرفع. / This media format is not supported.');
    }
    return format;
};

export const uploadToCatbox = async (buffer, { filename, contentType }, fetchImpl = fetch) => {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new UserError('تعذر تنزيل الملف المرفق. / Could not download the attachment.');
    if (buffer.length > MAX_MEDIA_BYTES) throw new UserError(`حجم الملف يتجاوز الحد ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MB.`);

    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('fileToUpload', new Blob([buffer], { type: contentType }), filename);

    let response;
    try {
        response = await fetchImpl(CATBOX_API, {
            method: 'POST',
            body: form,
            redirect: 'error',
            signal: AbortSignal.timeout(45_000)
        });
    } catch {
        throw new UserError('تعذر الوصول إلى Catbox الآن. حاول لاحقاً. / Catbox is unavailable right now. Try again later.');
    }

    if (!response.ok) throw new UserError('رفض Catbox عملية الرفع. حاول لاحقاً. / Catbox rejected the upload. Try again later.');
    let result;
    try {
        result = await readSmallResponse(response);
    } catch (error) {
        if (error?.expose) throw error;
        throw new UserError('تعذر قراءة نتيجة الرفع. حاول لاحقاً. / Could not read the upload result.');
    }
    if (!result || Buffer.byteLength(result) > MAX_RESPONSE_BYTES) {
        throw new UserError('أعاد Catbox نتيجة غير صالحة. / Catbox returned an invalid result.');
    }

    let url;
    try {
        url = new URL(result);
    } catch {
        throw new UserError('لم يُرجع Catbox رابطاً صالحاً. / Catbox did not return a valid link.');
    }
    if (url.protocol !== 'https:' || url.origin !== 'https://files.catbox.moe' || url.username || url.password || url.search || url.hash || !url.pathname || url.pathname === '/') {
        throw new UserError('نطاق رابط الرفع غير متوقع؛ تم رفضه. / Unexpected upload-link domain; rejected.');
    }
    return url.href;
};

export default {
    name: 'imageurl',
    aliases: ['image2url', 'image2url2', 'imgurl', 'لرابط', 'لرابط2'],
    category: 'media',
    description: 'Upload a replied image, video, audio, or sticker to Catbox after explicit public-link confirmation.',
    usage: 'reply to media, then add public to confirm',
    examples: ['reply to an image: .imageurl public'],
    permission: 'public',
    cooldown: 30,
    async execute(sock, message, args, ctx) {
        const media = findMedia(message, ['image', 'video', 'audio', 'sticker']);
        if (!media) throw new UsageError('ردّ على صورة أو فيديو أو صوت أو ملصق. / Reply to an image, video, audio, or sticker.');

        const confirmed = args.length === 1 && ['public', 'عام'].includes(String(args[0]).toLowerCase());
        if (!confirmed) {
            const prefix = ctx?.prefix || config.bot.prefix;
            throw new UserError(
                `⚠️ *تأكيد رفع عام مطلوب*\n` +
                `سيُرفع الملف إلى Catbox ويصبح متاحاً عبر رابط عام. الرفع المجهول لا يوفّر حذفاً فورياً، وقد يبقى الملف حتى سنتين من دون زيارات. كما أن البيانات الوصفية للصورة لا تُزال. لا تستخدم الخدمة ضمن عمل تجاري دون موافقة Catbox.\n\n` +
                `إذا كنت موافقاً وتملك حق مشاركة الملف، أعد الأمر مع المرفق نفسه: ${prefix}imageurl public.\n\n` +
                `⚠️ *Public upload confirmation required*\nThe file will be hosted at a public Catbox link; anonymous uploads have no instant deletion, may remain until two years without activity, and image metadata is not stripped.`
            );
        }

        const userKey = `${message.chat}|${personKey(senderOf(message))}`;
        if (pending.has(userKey)) throw new UserError('هناك عملية رفع جارية بالفعل. / An upload is already in progress.');
        if (pending.size >= MAX_CONCURRENT_UPLOADS) throw new UserError('خدمة رفع أخرى مشغولة الآن؛ حاول بعد قليل. / Upload capacity is busy; try again shortly.');
        if (media.size > MAX_MEDIA_BYTES) throw new UserError(`حجم الملف يتجاوز الحد ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)} MB.`);

        pending.add(userKey);
        try {
            await sock.sendPresenceUpdate?.('composing', message.chat)?.catch(() => {});
            const format = fileFormat(media);
            const buffer = await downloadMedia(sock, media);
            const url = await uploadToCatbox(buffer, {
                filename: `neo-bot.${format.extension}`,
                contentType: format.contentType
            });
            const body =
                `🔗 *رابط عام للملف (Catbox)*\n${url}\n\n` +
                `⚠️ يمكن لأي شخص يملك الرابط فتح الملف. لم يزل البوت بيانات EXIF الوصفية، والملف المجهول قد يبقى حتى سنتين دون زيارات. لا تستخدم الخدمة تجارياً دون موافقة Catbox.\n` +
                `_Public link: anyone with it can access the file. Metadata is preserved; anonymous files may remain until two years without activity. Commercial use requires Catbox approval._`;
            return sendButtons(sock, message.chat, {
                title: 'PUBLIC MEDIA LINK',
                body,
                footer: config.bot.footer,
                buttons: [{ type: 'copy', text: '📋 نسخ الرابط / Copy link', code: url }]
            }, { quoted: message.raw, fallbackText: body });
        } finally {
            pending.delete(userKey);
        }
    }
};
