/**
 * Monthly Pokémon reward
 * Name is pokemonthly (not monthly) — economy .daily owns alias "monthly"
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimMonthly, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';

export default {
  name: 'pokemonthly',
  aliases: ['pmonthly', 'pmonth'],
  category: 'games',
  description: 'Claim your monthly Pokémon reward.',
  async execute(sock, message, args, ctx) {
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimMonthly(personKey(who));

    if (!result.success) {
      if (result.reason === 'cooldown') {
        return message.reply(box('Monthly Cooldown', [
          `⏳ Come back in *${result.days}d ${result.hours}h ${result.minutes}m*.`
        ]));
      }
      return message.reply(box('Monthly Failed', [`❌ ${result.reason}`]));
    }

    await message.reply(box('MONTHLY REWARD', [
      `✅ Claimed!`,
      `💰 +${result.coinsAwarded.toLocaleString()} PokéCoins`,
      `🔴 +${result.ballsAwarded} Poké Balls`,
      `🔮 +${result.orbsAwarded} Level Orbs`,
      `🎟️ +${result.raidPassAwarded} Raid Passes`,
      `🧭 +${result.compassAwarded} Wishing Compasses`,
      '',
      `💵 Total: ${result.totalCoins.toLocaleString()} coins`
    ]));
  }
};
