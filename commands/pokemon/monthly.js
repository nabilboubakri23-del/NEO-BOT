/**
 * Monthly Pokémon reward
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimMonthly, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'monthly',
  aliases: ['monthlyreward', 'pokemonthly'],
  category: 'games',
  description: 'Claim monthly reward: coins, balls, orbs, raid passes, compasses.',
  scope: 'both',
  async execute(sock, message) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimMonthly(personKey(who));

    if (!result.success) {
      return message.reply(box('Monthly Cooldown', [
        '⏳ Already claimed this month.',
        `Come back in *${result.days}d ${result.hours}h ${result.minutes}m*.`
      ]));
    }

    await message.reply(box('MONTHLY REWARD', [
      '🎁 Monthly claim successful!',
      `💰 +${result.coinsAwarded.toLocaleString()} PokéCoins`,
      `🔴 +${result.ballsAwarded} Poké Balls`,
      `🔮 +${result.orbsAwarded} Level Orbs`,
      `🎟️ +${result.raidPassAwarded} Raid Passes`,
      `🧭 +${result.compassAwarded} Wishing Compasses`,
      '',
      `💵 Total coins: ${result.totalCoins.toLocaleString()}`,
      `🎯 Total balls: ${result.totalBalls}`
    ]));
  }
};
