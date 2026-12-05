/**
 * Trainer leaderboard
 */
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'pokeboard',
  aliases: ['trainerboard', 'poketop'],
  category: 'games',
  description: 'Top trainers by collection score.',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const board = await pokemonStore.getTrainerLeaderboard();
    if (!board?.length) {
      return message.reply(box(t('pokemon.leaderboard.title'), [t('pokemon.leaderboard.empty')]));
    }

    const lines = board.map((e, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
      const id = String(e.userKey || '').slice(-4);
      return t('pokemon.leaderboard.row', { medal, id, unique: e.uniqueCount, caught: e.totalCaught, score: e.score });
    });

    await message.reply(box(t('pokemon.leaderboard.title'), lines));
  }
};
