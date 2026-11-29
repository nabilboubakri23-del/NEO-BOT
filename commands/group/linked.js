import { jidNormalizedUser } from 'baileys';
import { linkedDeviceCounts } from '../../systems/groups/linkedDevices.js';
import { getGroup } from '../../systems/groups/groupCache.js';
import { box } from '../../utils/formatter.js';
import { UserError } from '../../utils/errors.js';
import { mentionJid } from '../../utils/mentions.js';

/**
 * .linked — tags every group member whose number has linked devices
 * (WhatsApp Web / Desktop / a linked bot account).
 * Moderator rank and above, or a group admin.
 */
export default {
    name: 'linked',
    aliases: ['linkeddevices'],
    category: 'group',
    description: 'Tag the members whose number has linked devices.',
    usage: '',
    permission: 'public',
    scope: 'group',
    cooldown: 10,

    async execute(sock, m, args, ctx) {
        if (!ctx.access.atLeast('moderator') && !(await ctx.access.isAdmin())) {
            return m.reply(box('LINKED DEVICES', ['Only moderators and above, or group admins, can use this.']));
        }
        const metadata = await getGroup(sock, m.chat);
        const members = metadata?.participants || [];
        if (!members.length) throw new UserError('No members found.');

        const counts = await linkedDeviceCounts(sock, members.map((p) => p.id));
        const linked = members.filter((p) => (counts.get(jidNormalizedUser(p.id)) || 0) > 0);

        if (!linked.length) {
            return m.reply(box('LINKED DEVICES', [`Checked ${members.length} members.`, 'Nobody has linked devices.']));
        }
        const tags = linked.map((p) => ({ tag: mentionJid(p.id), n: counts.get(jidNormalizedUser(p.id)) }));
        const text = box(metadata.subject || 'LINKED DEVICES', [
            `Members with linked devices: ${linked.length}/${members.length}`,
            '',
            ...tags.map((t, i) => `${i + 1}. ${t.tag.text}  (${t.n} linked)`),
        ]);
        await sock.sendMessage(m.chat, { text, mentions: tags.map((t) => t.tag.jid) }, { quoted: m.raw });
    }
};
