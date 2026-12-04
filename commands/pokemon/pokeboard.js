/**
 * Trainer leaderboard
 */
import { pokemonStore } from '../../systems/pokemon/pokemonStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'pokeboard',
  aliases: ['trainerboard', 'poketop'],
  category: 'games',
  description: 'Top trainers by collection score.',
  async execute(sock, message, args, ctx) {
    const board = await pokemonStore.getTrainerLeaderboard();
    if (!board?.length) {
      return message.reply(box('Leaderboard', ['_No trainers ranked yet. Catch some Pokémon!_']));
    }

    const lines = board.map((e, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
      const id = String(e.userKey || '').slice(-4);
      return `${medal} ...${id} — ${e.uniqueCount} species · ${e.totalCaught} caught · score ${e.score}`;
    });

    await message.reply(box('TRAINER BOARD', lines));
  }
};
