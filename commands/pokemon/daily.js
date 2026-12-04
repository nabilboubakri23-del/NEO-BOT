/**
 * Daily Pokémon reward
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimDaily, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'daily',
  aliases: ['dailyreward', 'pokedaily'],
  category: 'games',
  description: 'Claim daily reward: PokéCoins + Poké Balls.',
  scope: 'both',
  async execute(sock, message) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimDaily(personKey(who));

    if (!result.success) {
      return message.reply(box('Daily Cooldown', [
        '⏳ Already claimed today.',
        `Come back in *${result.hours}h ${result.minutes}m*.`
      ]));
    }

    await message.reply(box('DAILY REWARD', [
      '🎁 Daily claim successful!',
      `💰 +${result.coinsAwarded.toLocaleString()} PokéCoins`,
      `🔴 +${result.ballsAwarded} Poké Balls`,
      '',
      `💵 Total coins: ${result.totalCoins.toLocaleString()}`,
      `🎯 Total balls: ${result.totalBalls}`
    ]));
  }
};
