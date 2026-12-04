/**
 * Trainer leaderboard
 */
import { getTrainerLeaderboard } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'pokeboard',
  aliases: ['pokeleaderboard', 'ptrainerboard', 'toptrainers'],
  category: 'games',
  description: 'Top Pokémon trainers leaderboard.',
  scope: 'both',
  async execute(sock, message) {
    const board = await getTrainerLeaderboard();

    if (!board.length) {
      return message.reply(box('Leaderboard', [
        '📭 No trainers ranked yet.',
        '_Catch some Pokémon first!_'
      ]));
    }

    const medals = ['🥇', '🥈', '🥉'];
    const lines = ['🏆 *TOP TRAINERS*', '', 'Score = Unique×150 + Caught×35 + BestLv×10 + AvgLv', ''];

    board.forEach((row, i) => {
      const medal = medals[i] || `*#${i + 1}*`;
      const name = String(row.userKey).slice(0, 12);
      lines.push(
        `${medal} \`${name}\` — *${row.score}* pts`,
        `   Caught ${row.totalCaught} | Unique ${row.uniqueCount} | Best Lv.${row.bestLevel}`
      );
    });

    await message.reply(box('POKÉ BOARD', lines));
  }
};
