/**
 * Weekly Pokémon reward
 * Name is pokeweekly (not weekly) — economy .daily owns alias "weekly"
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimWeekly, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'pokeweekly',
  aliases: ['pweekly', 'pweek'],
  category: 'games',
  description: 'Claim your weekly Pokémon reward.',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimWeekly(personKey(who));

    if (!result.success) {
      if (result.reason === 'cooldown') {
        return message.reply(box('Weekly Cooldown', [
          `⏳ Come back in *${result.days}d ${result.hours}h ${result.minutes}m*.`
        ]));
      }
      return message.reply(box('Weekly Failed', [`❌ ${result.reason}`]));
    }

    await message.reply(box('WEEKLY REWARD', [
      `✅ Claimed!`,
      `💰 +${result.coinsAwarded.toLocaleString()} PokéCoins`,
      `🔴 +${result.ballsAwarded} Poké Balls`,
      `🔮 +${result.orbsAwarded} Level Orbs`,
      '',
      `💵 Total: ${result.totalCoins.toLocaleString()} coins`
    ]));
  }
};
