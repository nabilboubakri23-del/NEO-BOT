import { isJidStatusBroadcast } from 'baileys';
import config from '../config/config.js';
import { UsageError } from '../utils/errors.js';

const DOC = 'state';
const LIKE = '❤️';
const MAX_SEEN = 1000;
const DEFAULTS = () => ({ enabled: false, liked: [] });

const getStatusId = (raw) => {
    const key = raw?.key;
    if (!key || !isJidStatusBroadcast(key.remoteJid) || key.fromMe || !key.id) return null;
    const author = key.participant || key.participantAlt || raw.participant || raw.participantAlt;
    if (!author) return null;
    return `${author}:${key.id}`;
};

async function openState(api) {
    const state = await api.store.open(DOC, DEFAULTS);
    if (typeof state.enabled !== 'boolean') state.enabled = false;
    if (!Array.isArray(state.liked)) state.liked = [];
    return state;
}

async function statusLikeCommand(sock, message, args, ctx) {
    const state = await openState(ctx.api);
    const mode = String(args[0] || 'status').trim().toLowerCase();
    if (mode === 'status') {
        return message.reply(state.enabled
            ? '✅ الإعجاب التلقائي بالحالات مفعّل. أرسل .statuslike off لإيقافه.'
            : '⏸️ الإعجاب التلقائي بالحالات متوقف. أرسل .statuslike on لتفعيله.');
    }
    if (mode !== 'on' && mode !== 'off') throw new UsageError(`${ctx.prefix}statuslike on|off|status`);
    state.enabled = mode === 'on';
    ctx.api.store.touch(DOC);
    return message.reply(mode === 'on'
        ? '✅ تم تفعيل الإعجاب التلقائي بالحالات الجديدة.'
        : '⏸️ تم إيقاف الإعجاب التلقائي بالحالات.');
}

export async function handleStatusUpdate({ sock, raw }, api) {
    const id = getStatusId(raw);
    if (!id || !raw?.message) return false;
    const authorJid = raw.key.participantAlt || raw.key.participant || raw.participantAlt || raw.participant;

    const timestamp = Number(raw.messageTimestamp?.toNumber?.() ?? raw.messageTimestamp ?? 0);
    const now = Math.floor(Date.now() / 1000);
    // Statuses expire after 24 hours; do not react to stale history replayed at startup.
    if (timestamp && (timestamp > now + 300 || now - timestamp > 24 * 60 * 60)) return false;

    const state = await openState(api);
    if (!state.enabled || state.liked.includes(id)) return false;

    // Record before sending so duplicate upserts/reconnects cannot produce repeated reactions.
    state.liked.push(id);
    if (state.liked.length > MAX_SEEN) state.liked.splice(0, state.liked.length - MAX_SEEN);
    api.store.touch(DOC);

    try {
        await sock.sendMessage('status@broadcast', { react: { text: LIKE, key: raw.key } }, { statusJidList: [authorJid] });
        return true;
    } catch (error) {
        api.logger.warn({ statusId: raw.key.id, error: error?.message }, 'Automatic status reaction failed.');
        return false;
    }
}

export default {
    name: 'status-like',
    version: config.bot.version,
    author: 'NEO BOT',
    description: 'Owner-controlled automatic likes for new WhatsApp statuses.',
    commands: [{
        name: 'statuslike',
        aliases: ['autolike'],
        category: 'owner',
        description: 'تشغيل أو إيقاف الإعجاب التلقائي بالحالات الجديدة.',
        usage: 'on|off|status',
        permission: 'owner',
        cooldown: 1,
        execute: statusLikeCommand
    }],
    hooks: {
        'status:update': handleStatusUpdate
    }
};
