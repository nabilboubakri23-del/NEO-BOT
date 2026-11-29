import { success, failure, formatDuration, formatBytes } from '../../utils/formatter.js';
import { runner } from './runnerClient.js';

/**
 * "make" jobs (.claude make): Claude builds something outside the bot repo and
 * the runner packages it. This file parses the delivery word and sends the
 * result back to the chat as text, a document (file / html / zip) or a live link.
 */

export const DELIVERY_WORDS = Object.freeze({
    auto: 'auto', تلقائي: 'auto',
    text: 'text', نص: 'text',
    file: 'file', ملف: 'file',
    html: 'html', page: 'html', صفحة: 'html',
    zip: 'zip', folder: 'zip', مجلد: 'zip',
    live: 'live', link: 'live', رابط: 'live'
});

/** "html build a landing page" → { delivery: 'html', task: 'build a landing page' } */
export function parseMake(text) {
    const words = text.trim().split(/\s+/);
    const delivery = DELIVERY_WORDS[(words[0] || '').toLowerCase()];
    return delivery ? { delivery, task: words.slice(1).join(' ').trim() } : { delivery: 'auto', task: text.trim() };
}

const LABEL = { text: 'Text', file: 'File', html: 'HTML page', zip: 'Zip', live: 'Live link', auto: 'Auto' };
export const deliveryLabel = (d) => LABEL[d] || d;

/** Sends a finished make job to the chat. */
export async function deliverMake(sock, message, result) {
    const send = (content) => sock.sendMessage(message.chat, content, { quoted: message.raw });
    const head = [
        `Delivery: ${deliveryLabel(result.delivery)}`,
        ...(result.duration_s ? [`Time: ${formatDuration(result.duration_s * 1000)}`] : [])
    ];
    const summary = result.result ? ['', result.result.slice(0, 2500)] : [];

    if (result.error) return send({ text: failure('CLAUDE MAKE', [...head, `Problem: ${result.error}`, ...summary]) });
    if (result.exit_code !== 0 && !result.artifact && !result.link) {
        return send({ text: failure('CLAUDE MAKE', [...head, `Exit: ${result.exit_code}`, ...summary]) });
    }
    if (result.link) {
        return send({ text: success('CLAUDE MAKE', [...head, '', `🌐 ${result.link}`, '(GitHub Pages can take about a minute to go live.)', ...summary]) });
    }
    if (result.artifact) {
        const file = await runner.artifact();
        await send({ text: success('CLAUDE MAKE', [...head, `File: ${file.name} (${formatBytes(file.buffer.length)})`, ...summary]) });
        return send({ document: file.buffer, fileName: file.name, mimetype: file.mime });
    }
    return send({ text: success('CLAUDE MAKE', [...head, ...summary]) });
}
