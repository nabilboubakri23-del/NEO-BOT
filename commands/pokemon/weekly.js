/**
 * Weekly Pokémon reward
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimWeekly, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'weekly',
  aliases: ['weeklyreward', 'pokeweekly'],
  category: 'games',
  description: 'Claim weekly reward: coins, balls, Level Orbs.',
  scope: 'both',
  async execute(sock, message) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimWeekly(personKey(who));

    if (!result.success) {
      return message.reply(box('Weekly Cooldown', [
        '⏳ Already claimed this week.',
        `Come back in *${result.days}d ${result.hours}h ${result.minutes}m*.`
      ]));
    }

    await message.reply(box('WEEKLY REWARD', [
      '🎁 Weekly claim successful!',
      `💰 +${result.coinsAwarded.toLocaleString()} PokéCoins`,
      `🔴 +${result.ballsAwarded} Poké Balls`,
      `🔮 +${result.orbsAwarded} Level Orbs`,
      '',
      `💵 Total coins: ${result.totalCoins.toLocaleString()}`,
      `🎯 Total balls: ${result.totalBalls}`
    ]));
  }
};
