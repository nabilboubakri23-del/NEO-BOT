/**
 * Monthly Pokémon reward
 * Name is pokemonthly (not monthly) — economy .daily owns alias "monthly"
 */
import { personKey, senderOf } from '../../utils/targets.js';
import { claimMonthly, ensureAccount } from '../../systems/economy/economyStore.js';
import { box } from '../../utils/formatter.js';
import { translatorFor } from '../../systems/pokemon/i18n.js';

export default {
  name: 'pokemonthly',
  aliases: ['pmonthly', 'pmonth'],
  category: 'games',
  description: 'Claim your monthly Pokémon reward.',
  async execute(sock, message, args, ctx) {
    const t = translatorFor(message);
    const who = senderOf(message);
    ensureAccount(who, message.pushName);
    const result = await claimMonthly(personKey(who));

    if (!result.success) {
      if (result.reason === 'cooldown') {
        return message.reply(box(t('pokemon.reward.monthly.title'), [t('pokemon.reward.cooldown', { time: `${result.days}d ${result.hours}h ${result.minutes}m` })]));
      }
      return message.reply(box(t('pokemon.reward.monthly.title'), [t('pokemon.reward.failed')]));
    }

    await message.reply(box(t('pokemon.reward.monthly.title'), [
      t('pokemon.reward.claimed'),
      `💰 +${result.coinsAwarded.toLocaleString()} ${t('pokemon.balance.coins')}`,
      `🔴 +${result.ballsAwarded} ${t('pokemon.balance.balls')}`,
      `🔮 +${result.orbsAwarded} Level Orbs`,
      `🎟️ +${result.raidPassAwarded} Raid Passes`,
      `🧭 +${result.compassAwarded} Wishing Compasses`,
      '',
      t('pokemon.reward.total', { amount: result.totalCoins.toLocaleString() })
    ]));
  }
};
