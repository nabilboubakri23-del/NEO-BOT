/**
 * Daily Pokémon reward - coins + pokeballs
 * Name is pokedaily (not daily) to avoid clash with economy .daily
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimDaily, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'pokedaily',
  aliases: ['pdaily', 'pday'],
  category: 'games',
  description: 'Claim your daily Pokémon reward (coins + Poké Balls).',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimDaily(personKey(who));

    if (!result.success) {
      if (result.reason === 'cooldown') {
        return message.reply(box('Daily Cooldown', [
          `⏳ Come back in *${result.hours}h ${result.minutes}m*.`
        ]));
      }
      return message.reply(box('Daily Failed', [`❌ ${result.reason}`]));
    }

    await message.reply(box('DAILY REWARD', [
      `✅ Claimed!`,
      `💰 +${result.coinsAwarded.toLocaleString()} PokéCoins`,
      `🔴 +${result.ballsAwarded} Poké Balls`,
      '',
      `💵 Total: ${result.totalCoins.toLocaleString()} coins`,
      `🔴 Balls: ${result.totalBalls}`
    ]));
  }
};
