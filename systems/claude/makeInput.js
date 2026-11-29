import { findMedia, downloadMedia } from '../../utils/media.js';

/**
 * What a ".claude make" job starts from besides the task text:
 *   - a document or image on the command message or the message it replies to
 *     (sent to the runner, which puts it in ./in for Claude to edit)
 *   - a neo-sites link in the replied message (that live site gets edited in place)
 */

/** Matches links made by ".claude make live": https://<user>.github.io/neo-sites/<slug>/ */
const SITE_LINK = /github\.io\/neo-sites\/([a-z0-9][a-z0-9-]{0,59})/i;

/** Runner accepts 15 MB of attached files in total. */
export const MAX_MAKE_INPUT_BYTES = 15 * 1024 * 1024;

const IMAGE_EXT = Object.freeze({ 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' });

export const siteFromText = (text) => (String(text || '').match(SITE_LINK) || [])[1]?.toLowerCase() || null;

const fileNameOf = (media) => {
    const doc = media.message?.documentMessage;
    if (doc?.fileName) return doc.fileName;
    if (media.kind === 'image') return `image.${IMAGE_EXT[media.mimetype] || 'jpg'}`;
    return 'file';
};

/** → { inputs: [{ name, data }], site } */
export async function collectMakeInput(sock, message, text) {
    const site = siteFromText(text);
    const media = findMedia(message, ['document', 'image']);
    if (!media) return { inputs: [], site };
    const buffer = await downloadMedia(sock, media, { maxBytes: MAX_MAKE_INPUT_BYTES });
    return { inputs: [{ name: fileNameOf(media), data: buffer.toString('base64') }], site };
}
