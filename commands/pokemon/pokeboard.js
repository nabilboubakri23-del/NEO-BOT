/**
 * Trainer leaderboard
 */
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { getAccount, loadEconomy } from '../../systems/economy/economyStore.js';
import { getGroup } from '../../systems/groups/groupCache.js';
import { resolveIdentity } from '../../utils/targets.js';
import { mentionTarget } from '../../utils/mentions.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

const digits = (value) => String(value || '').replace(/\D/g, '');

async function collectGroupIdentities(sock, chat) {
  const metadata = await getGroup(sock, chat);
  const participants = metadata?.participants || [];
  const userKeys = new Set();
  const identities = new Map();

  const resolved = await Promise.all(participants.map((participant) =>
    resolveIdentity(sock, participant).catch(() => null)
  ));

  participants.forEach((participant, index) => {
    const identity = resolved[index];
    for (const key of [identity?.number, identity?.lid, digits(participant.phoneNumber), digits(participant.id), digits(participant.lid)]) {
      if (key) {
        userKeys.add(String(key));
        identities.set(String(key), identity || { jid: participant.id || participant.phoneNumber || participant.lid });
      }
    }
  });

  return { userKeys, identities, hasParticipants: participants.length > 0 };
}

export default {
  name: 'pokeboard',
  aliases: ['trainerboard', 'poketop'],
  category: 'games',
  description: 'Top 10 trainers by collection score; optionally limit to this group.',
  usage: '[all|group]',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const mode = String(args[0] || 'all').toLowerCase();
    if (!['all', 'group'].includes(mode)) {
      return message.reply(box(t('pokemon.leaderboard.title'), [t('pokemon.leaderboard.usage', { prefix: ctx.prefix })]));
    }

    let userKeys = null;
    let identities = new Map();
    if (mode === 'group') {
      if (!String(message.chat || '').endsWith('@g.us')) {
        return message.reply(box(t('pokemon.leaderboard.title'), [t('pokemon.leaderboard.group_only')]));
      }
      const group = await collectGroupIdentities(sock, message.chat);
      if (!group.hasParticipants) {
        return message.reply(box(t('pokemon.leaderboard.title'), [t('pokemon.leaderboard.group_unavailable')]));
      }
      userKeys = group.userKeys;
      identities = group.identities;
    }

    const board = await pokemonStore.getTrainerLeaderboard({ limit: 10, userKeys });
    const title = mode === 'group' ? t('pokemon.leaderboard.group_title') : t('pokemon.leaderboard.title');
    if (!board?.length) {
      return message.reply(box(title, [t('pokemon.leaderboard.empty')]));
    }

    await loadEconomy();
    const tags = await Promise.all(board.map(async (entry) => {
      const account = getAccount({ number: entry.userKey });
      const target = identities.get(entry.userKey) || account || { number: entry.userKey };
      const identity = await resolveIdentity(sock, target).catch(() => null);
      return mentionTarget(identity?.jid ? identity : target);
    }));
    const lines = board.flatMap((entry, index) => {
      const medal = index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : '🏅';
      const row = t('pokemon.leaderboard.row', {
        medal,
        rank: index + 1,
        player: tags[index].text,
        unique: entry.uniqueCount,
        caught: entry.totalCaught,
        score: entry.score
      });
      return index < board.length - 1 ? [row, ''] : [row];
    });

    return sock.sendMessage(message.chat, {
      text: box(title, lines),
      mentions: tags.map((tag) => tag.jid)
    }, { quoted: message.raw });
  }
};
